"""Operator-reviewed Fanvue broadcasts. No worker or autonomous send path."""
import base64
from io import BytesIO
import hashlib
import json

import shutil
import time
from datetime import datetime, timezone
from pathlib import Path
from threading import Lock
from typing import Literal
from uuid import UUID, uuid4

import requests
from fastapi import APIRouter, Depends, HTTPException, Request, Response, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field, StrictInt
from PIL import Image, ImageFilter, ImageOps

from app.services import broadcast_audiences as builder
from app.api.content_studio import _current_account_id
from app.api.fanvue_vault import FOLDERS, Vault, folder_path
from app.api.generation_library import GenerationLibraryService, GenerationLibraryFilter, _creator_profile_id
from app.config import settings
from app.services.ppv_inventory import chat_hashes, digest
from app.services.fanvue_media_upload_service import FanvueMediaUploadService
from app.services.global_automation_safety_service import GlobalAutomationSafetyService

FOLDER = "Mass PPV"
FREE_FOLDER = "Free Engagement"
Mode = Literal["paid", "free"]
BASE = "/v1/chats/mass-messages"
LISTS = "/v1/chats/lists/"
KINDS = {"smart": "smartListIds", "custom": "customListUuids", "dynamic": "dynamicSmartListUuids"}
IMAGES = {".jpg", ".jpeg", ".png", ".webp"}
VIDEOS = {".mp4", ".mov", ".webm"}
dispatch = Lock()
SNAPSHOT = "Creator-OS audience - "
RESERVED = "Creator-OS exclusions - "
PROTECTED = (RESERVED, SNAPSHOT)


def require(ok, message, code=409):
    if not ok:
        raise HTTPException(code, message)


def local(request: Request, response: Response):
    response.headers["Cache-Control"] = "private, no-store"
    require(request.url.hostname in {"127.0.0.1", "localhost", "::1"}
            and request.headers.get("sec-fetch-site", "same-origin") in ("same-origin", "none")
            and request.headers.get("origin") in {
                None, str(request.base_url).rstrip("/"), "http://127.0.0.1:5174",
                "http://localhost:5174", "http://127.0.0.1:4173",
            },
            "Use the local Creator-OS studio.", 403)
    if request.method != "GET":
        require(request.headers.get("x-ppv-studio") == "1", "Studio confirmation required.", 403)


router = APIRouter(prefix="/api/v1/mass-ppv", dependencies=[Depends(local)])


def root(account, mode: Mode = "paid"):
    require(account and account == _current_account_id(), "Account changed. Reload the studio.")
    path = Path(settings.CONTENT_ROOT) / (FREE_FOLDER if mode == "free" else FOLDER) / str(account)
    path.mkdir(parents=True, exist_ok=True)
    return path


def guard():
    safety = GlobalAutomationSafetyService()
    if not safety.check_operator_send_safety()["allowed"]:
        return "Creator-OS sends are paused."
    if not safety._module_enabled("mass_ppv_enabled", "MASS_PPV_AUTOMATION_ENABLED"):
        return "Mass PPV is disabled in Operations."
    if not safety._env_enabled("ENABLE_MANUAL_MASS_PPV_SENDS"):
        return "Live Mass PPV transport is disabled. Review and reporting remain available."
    return ""


def pages(v, route, **params):
    seen = set()
    while True:
        result = v.call("GET", route, params=params)
        if isinstance(result, list):
            yield from result
            return
        require(not result.get("unavailable"), "List membership unavailable.")
        yield from result["data"]
        cursor = result.get("nextCursor")
        if not cursor:
            pagination = result.get("pagination") or {}
            if not pagination.get("hasMore"):
                return
            page = params.get("page", 1)
            require(result["data"] and pagination.get("page") == page, "Incomplete Fanvue audience.")
            params["page"] = page + 1
            continue
        require(cursor not in seen, "Incomplete response from Fanvue.")
        seen.add(cursor)
        params["cursor"] = cursor


def choices(v):
    lists = []
    for kind in KINDS:
        try:
            rows = list(pages(v, LISTS + kind))
        except HTTPException:
            if kind != "dynamic":
                raise
            # Native dynamic lists are optional. Local rules still work.
            continue
        for r in rows:
            if kind == "custom" and r["name"].startswith(PROTECTED):
                continue
            lists.append(dict(id=kind + ":" + r["uuid"], name=r["name"],
                              count=r.get("membersCount", r.get("count"))))
    lists.extend(saved_rules(v.account).values())
    return lists, ""


def origins(path):
    profile = _creator_profile_id()
    require(profile, "Select a creator profile.")
    service = GenerationLibraryService()
    result = {}
    page = 1
    while True:
        records, total, *_ = service.browse_page(
            GenerationLibraryFilter(status="staged_mass_ppv", creator_profile_id=profile), page=page, page_size=50)
        for record in records:
            if record.creator_profile_id == profile and Path(record.output_reference).resolve().parent == path.resolve():
                result[Path(record.output_reference).name] = record.image_id
        if not records or page * 50 >= total:
            return result
        page += 1


def media(path):
    return [{"id": f.name, "video": f.suffix in VIDEOS} for f in
            sorted(path.iterdir(), key=lambda p: p.stat().st_mtime, reverse=True)
            if f.suffix in IMAGES | VIDEOS and f.is_file() and f.resolve().parent == path.resolve()]


@router.get("")
def load():
    v = Vault()
    path = root(v.account)
    lists, warning = choices(v)
    return dict(account=v.account, always=permanent(v.account), lists=lists, warning=warning, blocked=guard(),
                media=media(path), freeMedia=media(root(v.account, "free")), folder=str(path))


def asset(path, name):
    f = path / name
    require(f.resolve().parent == path.resolve() and f.name == name and f.suffix in IMAGES | VIDEOS
            and f.is_file(), "Staged file missing.", 404)
    return f


class TeaserMask(BaseModel):
    account: int
    source: str
    maskData: str = Field(max_length=6000000)
    blurStrength: StrictInt = Field(ge=1, le=80)


@router.post("/teaser")
def render_teaser(data: TeaserMask):
    path = root(data.account)
    source = asset(path, data.source)
    require(source.suffix in IMAGES and digest(source) == source.stem, "Select an unchanged paid image.")
    ensure_separate(path, [source.stem])
    prefix = "data:image/png;base64,"
    require(data.maskData.startswith(prefix), "Invalid mask.", 422)
    try:
        raw = base64.b64decode(data.maskData[len(prefix):], validate=True)
        with Image.open(BytesIO(raw), formats=["PNG"]) as mask:
            require(max(mask.size) <= 1024 and "A" in mask.getbands(), "Invalid mask dimensions or alpha.", 422)
            alpha = mask.getchannel("A")
        with Image.open(source) as original:
            image = ImageOps.exif_transpose(original).convert("RGB")
    except (ValueError, OSError, Image.DecompressionBombError):
        raise HTTPException(422, "Unable to read image or mask.") from None
    scale = min(1, 1024 / max(image.size))
    size = tuple(max(1, int(side * scale + .5)) for side in image.size)
    require(alpha.size == size and alpha.getbbox(), "Paint an area to blur on this image.", 422)
    image = image.resize(size, Image.Resampling.LANCZOS)
    result = Image.composite(image.filter(ImageFilter.GaussianBlur(data.blurStrength)), image, alpha)
    require(result.tobytes() != image.tobytes(), "Blur did not change this image.", 422)
    buffer = BytesIO()
    result.info.clear()
    result.save(buffer, "JPEG", quality=92)
    content = buffer.getvalue()
    key = hashlib.sha256(content).hexdigest()
    ensure_separate(path, [key])
    folder = path / ".teasers"
    folder.mkdir(exist_ok=True)
    target = folder / (key + ".jpg")
    temp = folder / (uuid4().hex + ".part")
    try:
        temp.write_bytes(content)
        temp.replace(target)
    finally:
        temp.unlink(missing_ok=True)
    return {"id": target.name}


def attachment(path, name):
    if path.parent.name == FOLDER and not (path / name).exists():
        return asset(path / ".teasers", name)
    return asset(path, name)


@router.get("/media/{name}")
def view(account: int, name: str, mode: Mode = "paid"):
    return FileResponse(attachment(root(account, mode), name), headers={"Cache-Control": "private, no-store"})


def stage(path, name, stream):
    ext = Path(name).suffix.lower()
    require(ext in IMAGES | VIDEOS, "Unsupported image or video.", 422)
    temp = path / (uuid4().hex + ".part")
    try:
        with temp.open("xb") as out:
            shutil.copyfileobj(stream, out, 1024 * 1024)
        require(0 < temp.stat().st_size <= 1610612736, "Empty file or over 1.5 GiB.", 422)
        if ext in IMAGES:
            try:
                with Image.open(temp) as im:
                    im.verify()
            except Exception:
                raise HTTPException(422, "Unreadable image.") from None
        else:
            with temp.open("rb") as f:
                head = f.read(16)
            require(head[4:8] in (b"ftyp", b"moov", b"mdat", b"wide") or head.startswith(bytes.fromhex("1a45dfa3")),
                    "Unreadable video header.", 422)
        with temp.open("rb") as f:
            key = hashlib.file_digest(f, "sha256").hexdigest()
        ensure_separate(path, [key])
        target = path / (key + ext)
        if not target.exists():
            temp.replace(target)
        return dict(id=target.name, video=ext in VIDEOS)
    finally:
        temp.unlink(missing_ok=True)


@router.post("/upload")
def upload(account: int, file: UploadFile, mode: Mode = "paid"):
    with GenerationLibraryService._posting_stage_lock:
        return stage(root(account, mode), file.filename or "", file.file)


def ensure_separate(path, keys):
    if not keys:
        return
    account = int(path.name)
    other = FOLDER if path.parent.name == FREE_FOLDER else FREE_FOLDER
    directory = path.parent.parent / other / path.name
    require(not any(any(directory.glob(k + ".*")) for k in keys),
            f"This file already belongs to {other}.")

    if set(keys) & chat_hashes(account, _creator_profile_id()):
        raise HTTPException(409, "This file is in Chat PPV or has already been uploaded through the regular Fanvue pipeline.")


@router.get("/library")
def inventory(mode: Mode = "paid"):
    account = _current_account_id()
    path = root(account, mode)
    linked = origins(path)
    items = media(path)
    for item in items:
        file = path / item["id"]
        item["origin"] = linked.get(file.name)
        item["locked"] = file.with_suffix(".remote").exists()
        item["date"] = datetime.fromtimestamp(file.stat().st_mtime, timezone.utc).isoformat()
    return dict(account=account, folder=str(path), media=items)


@router.post("/from-generation/{image_id}")
def move_from_generation(image_id: str, mode: Mode = "paid"):
    account = _current_account_id()
    path = root(account, mode)
    library = GenerationLibraryService()
    with library._posting_stage_lock:
        try:
            record = library.get(image_id)
            require(record.creator_profile_id == _creator_profile_id() and record.status == "active",
                    "Select an active Generation Library item.")
            source = Path(record.output_reference).resolve()
            require(source.is_file() and source.suffix.lower() in IMAGES, "Choose a local image.")
            key = digest(source)
            ensure_separate(path, [key])
            require(not any(path.glob(key + ".*")), f"Already in {path.parent.name} Library.")
            library.set_posting_stage(image_id, staged=True, library="mass_ppv",
                                      mass_target=path / (key + source.suffix.lower()))
        except (ValueError, KeyError, OSError) as exc:
            raise HTTPException(409, str(exc)) from None
    return {"success": True}


@router.post("/return/{image_id}")
def return_to_generation(account: int, image_id: str, mode: Mode = "paid"):
    path = root(account, mode)
    library = GenerationLibraryService()
    with dispatch, library._posting_stage_lock:
        try:
            record = library.get(image_id)
            require(record.creator_profile_id == _creator_profile_id() and record.status == "staged_mass_ppv",
                    "Broadcast image not found.")
            source = Path(record.output_reference).resolve()
            require(source.parent == path.resolve() and source.is_file(), "Missing broadcast file.")
            require(not source.with_suffix(".remote").exists(), "Uploaded media stays in its broadcast library.")
            library.set_posting_stage(image_id, staged=False, library="mass_ppv", mass_target=source)
        except (ValueError, KeyError, OSError) as exc:
            raise HTTPException(409, str(exc)) from None
    return {"success": True}


class Campaign(BaseModel):
    account: int
    name: str = Field(min_length=1, max_length=120)
    text: str = Field(min_length=1, max_length=5000)
    mode: Mode = "paid"
    price: StrictInt | None = Field(default=None, ge=300)
    paid: list[str] = Field(default_factory=list, max_length=2000)
    freeMedia: list[str] = Field(default_factory=list, max_length=2000)
    teaser: str | None = None
    include: list[str] = Field(min_length=1)
    exclude: list[str]
    skip: list[UUID] = Field(default_factory=list)
    expectedFans: list[UUID] | None = None
    expectedAlways: list[UUID] | None = None
    scheduled: datetime | None = None


def validate(c, path):
    require(c.name.strip() and c.text.strip(), "Enter a campaign name and message.", 422)
    if c.scheduled:
        require(c.scheduled.tzinfo and c.scheduled > datetime.now(timezone.utc), "Choose a future time.", 422)
    if c.mode == "free":
        require(c.price is None and not c.paid and c.teaser is None, "Free messages cannot include paid content.", 422)
        files = c.freeMedia
    else:
        require(c.price is not None and c.paid and not c.freeMedia, "Choose paid media and an unlock price.", 422)
        files = c.paid + ([c.teaser] if c.teaser else [])
    require(len(files) <= 2000, "The preview counts toward the 2,000 attachment limit.", 422)
    keys = [asset(path, x).stem for x in (c.freeMedia if c.mode == "free" else c.paid)]
    if c.teaser:
        keys.append(attachment(path, c.teaser).stem)
    require(len(set(keys)) == len(files), "Choose distinct attachments.")
    require(not c.teaser or Path(c.teaser).suffix in IMAGES, "Select an image as the free preview.")
    ensure_separate(path, [Path(x).stem for x in files])
    return files


class Fan(BaseModel):
    uuid: UUID
    displayName: str
    handle: str


def permanent(account):
    file = root(account) / "always-exclude.json"
    if not file.exists():
        return []
    return [Fan.model_validate(row).model_dump(mode="json") for row in json.loads(file.read_text(encoding="utf8"))]


class Change(BaseModel):
    account: int
    fan: Fan
    enabled: bool


@router.post("/always-exclude")
def change_exclusion(body: Change):
    with dispatch:
        rows = {r["uuid"]: r for r in permanent(body.account)}
        uid = str(body.fan.uuid)
        if body.enabled:
            rows[uid] = body.fan.model_dump(mode="json")
        else:
            rows.pop(uid, None)
        write(root(body.account) / "always-exclude.json", list(rows.values()))
        return list(rows.values())


def members(v, keys):
    people = {}
    for key in dict.fromkeys(keys):
        if key.startswith("rule:"):
            entry = saved_rules(v.account).get(key)
            require(entry, "Dynamic list changed. Refresh the audience.")
            people.update(resolve(v, builder.Rules(**entry["rules"])))
            continue
        kind, uid = key.split(":", 1)
        endpoint = LISTS + kind + "/" + uid + ("/members" if kind == "dynamic" else "")
        for row in pages(v, endpoint, size=50):
            people[row["uuid"]] = dict(uuid=row["uuid"], displayName=row.get("displayName") or "",
                                       handle=row.get("handle") or "")
    return people


class Selection(BaseModel):
    account: int
    include: list[str] = Field(min_length=1)


@router.post("/recipients")
def recipients(body: Selection):
    v = Vault(body.account)
    options, _ = choices(v)
    require(set(body.include) <= {x["id"] for x in options}, "Refresh the audience lists.")
    return list(members(v, body.include).values())


def audience(v, c):
    options, _ = choices(v)
    names = {x["id"]: x["name"] for x in options}
    require(not any(k.startswith("rule:") for k in c.exclude), "Use individual exclusions.", 422)
    require(set(c.include).isdisjoint(c.exclude) and set(c.include+c.exclude) <= names.keys(),
            "Lists changed or overlap. Refresh the studio.")
    included = set(members(v, c.include))
    always = {row["uuid"] for row in permanent(c.account)}
    require(c.expectedAlways is None or always == set(map(str, c.expectedAlways)),
            "Always exclude changed. Refresh before sending.")
    skipped = always | set(map(str, c.skip))
    final = included - set(members(v, c.exclude)) - skipped
    require(final, "No recipients remain after exclusions.", 422)
    if c.expectedFans is not None:
        require(final == set(map(str, c.expectedFans)), "Audience changed. Refresh before sending.")
    return dict(snapshot=sorted(final) if any(k.startswith("rule:") for k in c.include) else [],
                skipped=sorted(skipped), count=len(final), removed=len(included)-len(final),
                fingerprint=hashlib.sha256(json.dumps(sorted(final)).encode()).hexdigest(),
                include=[names[k] for k in c.include], exclude=[names[k] for k in c.exclude])


def saved_rules(account):
    file = root(account) / "audience-rules.json"
    return json.loads(file.read_text(encoding="utf8")) if file.exists() else {}


def resolve(v, rules):
    return builder.evaluate(v, rules, pages, members)


class Turn(BaseModel):
    role: Literal["user", "assistant"]
    text: str = Field(max_length=2000)


class Ask(BaseModel):
    history: list[Turn] = Field(default_factory=list, max_length=12)
    prompt: str = Field(min_length=1, max_length=1500)
    rules: builder.Rules | None = None


@router.post("/builder/ask")
def ask(body: Ask):
    return builder.interpret(body.prompt, body.rules, [turn.model_dump() for turn in body.history])


class Preview(BaseModel):
    account: int
    rules: builder.Rules


@router.post("/builder/preview")
def preview(body: Preview):
    return list(resolve(Vault(body.account), body.rules).values())


class SaveAudience(Preview):
    name: str = Field(min_length=1, max_length=80)
    dynamic: bool
    key: str | None = None
    expected: list[UUID]


@router.post("/builder/save")
def save_audience(body: SaveAudience):
    with dispatch:
        v = Vault(body.account)
        options, _ = choices(v)
        name = body.name.strip()
        require(name and not name.startswith(PROTECTED), "Choose a different list name.", 422)
        if not body.dynamic:
            require(not body.key, "Save a new static list instead.")
            name = datetime.now().date().isoformat() + " - " + name
        require(not any(x["name"].casefold()==name.casefold() and x["id"]!=body.key for x in options),
                "That list name already exists.")
        fans = sorted(resolve(v, body.rules))
        require(fans == sorted(map(str, body.expected)), "Membership changed. Preview again before saving.")
        root(body.account)
        if body.dynamic:
            rules = saved_rules(body.account)
            require(body.key is None or body.key in rules, "List no longer exists.")
            key = body.key or "rule:" + str(uuid4())
            rules[key] = dict(id=key, name=name, count=len(fans), rules=body.rules.model_dump())
            write(root(body.account) / "audience-rules.json", rules)
            return rules[key]
        require(fans, "No matches for this static list.", 422)
        route = LISTS + "custom"
        created = v.call("POST", route, json={"name":name}, read_json=True)
        uid = str(UUID(created["uuid"]))
        try:
            for start in range(0, len(fans), 100):
                v.call("POST", f"{route}/{uid}/members", json={"userUuids":fans[start:start+100]})
            require(set(members(v, ["custom:"+uid])) == set(fans), "Membership mismatch.")
        except HTTPException:
            raise HTTPException(502, "Fanvue created the list but membership is unverified. Check it before use.") from None
        return dict(id="custom:"+uid, name=name, count=len(fans))


class RuleAction(BaseModel):
    account: int
    key: str


@router.post("/builder/{action}")
def update_rule(action: Literal["delete", "refresh"], body: RuleAction):
    with dispatch:
        rules = saved_rules(body.account)
        entry = rules.get(body.key)
        require(entry, "Refresh the audience lists.")
        if action == "delete":
            del rules[body.key]
        else:
            entry["count"] = len(resolve(Vault(body.account), builder.Rules(**entry["rules"])))
        write(root(body.account) / "audience-rules.json", rules)
        return entry


def write(file, data):
    temp = file.with_suffix("." + uuid4().hex + ".tmp")
    temp.write_text(json.dumps(data), encoding="utf8")
    temp.replace(file)


@router.post("/review")
def review(c: Campaign):
    path = root(c.account)
    validate(c, root(c.account, c.mode))
    for previous in path.glob("review-*.json"):
        saved = json.loads(previous.read_text())
        if saved["state"] == "pending" and Campaign(**saved["campaign"]) == c:
            raise HTTPException(409, "Unconfirmed submission. Check Fanvue history before creating another broadcast.")
    summary = audience(Vault(c.account), c)
    token = uuid4()
    write(path / f"review-{token}.json", dict(campaign=c.model_dump(mode="json"), summary=summary,
                                            created=time.time(), state="review"))
    return dict(token=str(token), count=summary["count"], removed=summary["removed"], blocked=guard())


def lists(keys):
    out = {}
    for key in keys:
        kind, uid = key.split(":", 1)
        out.setdefault(KINDS[kind], []).append(uid)
    return out


def payload(c, mapped, snapshot=None):
    require(len(set(mapped.values())) == len(mapped), "Duplicate remote media.")
    out = dict(text=c.text, includedLists=lists(["custom:"+snapshot] if snapshot else c.include))
    if c.mode == "paid":
        out["price"] = c.price
    attachments = c.freeMedia if c.mode == "free" else c.paid
    if attachments:
        out["mediaUuids"] = [mapped[x] for x in attachments]
    if c.exclude:
        out["excludedLists"] = lists(c.exclude)
    if c.teaser:
        out["mediaUuids"].insert(0, mapped[c.teaser])
        out["mediaPreviewUuid"] = mapped[c.teaser]
    if c.scheduled:
        out["scheduledAt"] = c.scheduled.astimezone(timezone.utc).isoformat()
    return out


def prepare(v, path, files):
    if not files:
        return {}
    folder = path.parent.name
    if folder == FREE_FOLDER and not any(r["name"] == folder for r in v.rows(FOLDERS)):
        v.call("POST", FOLDERS, json={"name": folder})
    service = FanvueMediaUploadService(fanvue_account_id=v.account)
    mapped = {}
    for name in files:
        f = attachment(path, name)
        with f.open("rb") as stream:
            require(hashlib.file_digest(stream, "sha256").hexdigest() == f.stem,
                    "File changed. Import it again before sending.")
        index = path / (f.stem + ".remote")
        if not index.exists():
            result = service.upload_media_item({"file_path": str(f), "folder_name": folder,
                                                "classification": "FREE_ENGAGEMENT" if folder == FREE_FOLDER else "MASS_PPV"})
            uid = result.get("media_uuid")
            if uid and result.get("success"):
                write(index, str(UUID(uid)))
            require(uid and result.get("success") and result.get("folder_success"),
                    "Upload or folder assignment incomplete. No broadcast submitted.")
        uid = json.loads(index.read_text())
        detail = v.call("GET", "/v1/media/" + uid)
        require(detail.get("status") == "ready" and "recommendedPrice" in detail
                and detail["recommendedPrice"] is None,
                "Fanvue media is processing or has a vault price. No broadcast submitted.")
        mapped[name] = uid
    present = {r["uuid"] for r in v.rows(folder_path(folder))}
    require(set(mapped.values()) <= present, f"Media missing from {folder} folder. Check Fanvue.")
    return mapped


def exclusion_snapshot(v, skipped, prefix=RESERVED):
    # Reuse only an exact match. Never edit a list used by a scheduled broadcast.
    name = prefix + hashlib.sha256(json.dumps(skipped).encode()).hexdigest()[:24]
    route = LISTS + "custom"
    def lookup():
        return next((r["uuid"] for r in pages(v, route, size=50) if r["name"] == name), None)
    uid = lookup()
    if not uid:
        v.call("POST", route, json={"name": name})
        uid = lookup()
        require(uid, "Could not verify the Fanvue list. Broadcast stopped.")
        for start in range(0, len(skipped), 100):
            v.call("POST", f"{route}/{uid}/members", json={"userUuids": skipped[start:start+100]})
    actual = {row["uuid"] for row in pages(v, f"{route}/{uid}", size=50)}
    require(actual == set(skipped), "Fanvue list members do not match. Broadcast stopped.")
    return uid


def live():
    reason = guard()
    require(not reason, reason, 403)


@router.post("/confirm/{token}")
def confirm(token: UUID, account: int, approval: str):
    path = root(account)
    file = path / f"review-{token}.json"
    require(file.exists(), "Review this campaign first.")
    require(dispatch.acquire(blocking=False), "Another campaign is in progress.")
    try:
        record = json.loads(file.read_text())
        if record.get("receipt"):
            return record["receipt"]
        require(record["state"] == "review", "Already submitted. Check campaign history before taking action.")
        require(time.time()-record["created"] < 900, "Review expired. Review the audience again.")
        c = Campaign(**record["campaign"])
        require(c.account == account and approval == ("SCHEDULE" if c.scheduled else "SEND"),
                "Explicit campaign confirmation required.", 403)
        live()
        for prior in path.glob("review-*.json"):
            if prior == file:
                continue
            previous = json.loads(prior.read_text())
            if Campaign(**previous["campaign"]) == c and (
                previous["state"] == "pending" or previous.get("submitted", 0) > record["created"]
                and previous["state"] == "submitted"
            ):
                raise HTTPException(409, "Matching broadcast already submitted. Check history.")
        v = Vault(account)
        media_path = root(account, c.mode)
        files = validate(c, media_path)
        require(record["summary"] == audience(v, c), "Audience changed. Review the new counts.")
        mapped = prepare(v, media_path, files)
        require(record["summary"] == audience(v, c), "Audience changed during upload. Review again.")
        validate(c, media_path)
        root(account)
        live()
        selected = record["summary"].get("snapshot")
        snapshot = exclusion_snapshot(v, selected, SNAPSHOT) if selected else None
        if snapshot:
            record["audienceList"] = snapshot
            root(account)
            live()
        body = payload(c, mapped, snapshot)
        skipped = record["summary"].get("skipped", [])
        if skipped:
            uid = exclusion_snapshot(v, skipped)
            body.setdefault("excludedLists", {}).setdefault("customListUuids", []).append(uid)
            record["exclusionList"] = uid
            root(account)
            live()
        record.update(state="pending", submitted=time.time(), media=mapped)
        write(file, record)
        try:
            result = requests.post(v.base + BASE, headers={**v.headers, "Idempotency-Key": str(token)},
                                   json=body, timeout=(5, 90), allow_redirects=False)
            if result.status_code in (400, 401, 403, 410, 429):
                record.update(state="rejected", error=result.status_code)
                write(file, record)
                raise HTTPException(502, f"Fanvue rejected the broadcast ({result.status_code}). Review before retrying.")
            require(result.status_code == 201, "Delivery uncertain. Check history before resending.")
            receipt = result.json()
            require(receipt.get("uuid"), "No receipt. Check history before resending.")
        except (requests.RequestException, ValueError):
            raise HTTPException(502, "Delivery uncertain. Check history before resending.") from None
        record.update(state="submitted", receipt=receipt)
        write(file, record)
        return receipt
    finally:
        dispatch.release()


@router.get("/history")
def history(account: int):
    path = root(account)
    records = {}
    pending = []
    for file in path.glob("review-*.json"):
        row = json.loads(file.read_text())
        if row.get("state") == "cancelled":
            continue
        if row.get("receipt"):
            records[row["receipt"]["uuid"]] = row
        elif row.get("state") == "pending":
            pending.append(row["campaign"]["name"])
    rows = []
    v = Vault(account)
    for item in pages(v, BASE, size=50):
        local_record = records.pop(item["uuid"], {})
        item["mode"] = local_record.get("campaign", {}).get("mode", "paid" if item.get("price") else "free")
        item["name"] = local_record.get("campaign", {}).get("name")
        item["audience"] = local_record.get("summary", {}).get("include")
        item["files"] = list(local_record.get("media", {}))
        if item["status"] == "SCHEDULED" and not item["files"]:
            item["thumbnails"] = scheduled_thumbnails(v, item)
        rows.append(item)
    for record in records.values():
        if record["receipt"].get("status") == "SCHEDULED":
            # A canceled schedule disappears from Fanvue's list.
            continue
        c = record["campaign"]
        rows.append({**record["receipt"], "name": c["name"], "text": c["text"], "price": c.get("price"), "mode": c.get("mode", "paid"),
                     "status": record["receipt"].get("status") or "SUBMITTED", "scheduledAt": c["scheduled"],
                     "files": list(record["media"]), "audience": record["summary"]["include"]})
    return dict(items=rows, pending=pending)



class Cancellation(BaseModel):
    account: int
    scheduledAt: datetime
    approval: str


@router.post("/cancel/{message_id}")
def cancel_scheduled(message_id: UUID, body: Cancellation):
    require(body.approval == "CANCEL" and body.scheduledAt.tzinfo,
            "Confirm the scheduled broadcast.", 403)
    path = root(body.account)
    with dispatch:
        v = Vault(body.account)
        current = next((item for item in pages(v, BASE, size=50)
                        if item["uuid"] == str(message_id)), None)
        require(current and current.get("status") == "SCHEDULED" and current.get("scheduledAt")
                and not current.get("publishedAt"), "No longer scheduled. Refresh the list.")
        when = datetime.fromisoformat(current["scheduledAt"].replace("Z", "+00:00"))
        require(when == body.scheduledAt, "Delivery time changed. Refresh the list.")
        # Fanvue's DELETE would unsend a delivered message. Never retry automatically.
        require((when - datetime.now(timezone.utc)).total_seconds() > 60,
                "Too close to delivery to cancel safely. Refresh the list.")
        root(body.account)
        v.call("DELETE", f"{BASE}/{message_id}")
        for file in path.glob("review-*.json"):
            record = json.loads(file.read_text())
            if record.get("receipt", {}).get("uuid") == str(message_id):
                record["state"] = "cancelled"
                write(file, record)
                break
    return {"cancelled": True}


def scheduled_thumbnails(v, item):
    urls = []
    for uid in (item.get("mediaUuids") or [])[:4]:
        try:
            detail = v.call("GET", f"/v1/media/{UUID(uid)}", params={"variants": "thumbnail_gallery,thumbnail"})
            url = next((x["url"] for x in detail.get("variants") or []
                        if (x.get("url") or "").startswith("https://")), None)
            if url:
                urls.append(url)
        except (HTTPException, ValueError):
            continue
    return urls



class DeleteCustomList(BaseModel):
    account: int
    name: str = Field(min_length=1)


@router.post("/custom-lists/{list_id}/delete")
def delete_custom_list(list_id: UUID, body: DeleteCustomList):
    with dispatch:
        root(body.account)
        v = Vault(body.account)
        route = LISTS + "custom"
        current = next((row for row in pages(v, route, size=50)
                        if row["uuid"] == str(list_id)), None)
        require(current and not current["name"].startswith(PROTECTED) and current["name"] == body.name,
                "Custom list changed or unavailable. Refresh the audience lists.")
        root(body.account)
        try:
            v.call("DELETE", f"{route}/{list_id}")
        except HTTPException as exc:
            raise HTTPException(exc.status_code, "Could not confirm deletion. Refresh the audience lists before retrying.") from None
        return {"deleted": str(list_id)}
