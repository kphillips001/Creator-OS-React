"""Live, account-scoped Fanvue vault. Never persist signed media URLs."""
from urllib.parse import quote, urlsplit
from uuid import UUID

import requests
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field

from app.api.content_studio import _current_account_id
from app.services.fanvue_api_service import FanvueAPIService


def local_only(request: Request):
    origin = request.headers.get("origin")
    if (request.url.hostname not in {"127.0.0.1", "localhost", "::1"}
            or (origin and urlsplit(origin).netloc != request.headers.get("host"))
            or request.headers.get("x-creator-vault") != "1"):
        raise HTTPException(403, "Open the vault from local Creator_OS.")


router = APIRouter(prefix="/api/v1/fanvue-vault", dependencies=[Depends(local_only)])
FOLDERS = "/vault/folders"


def folder_path(name: str):
    if not name.strip() or name in {".", ".."} or "/" in name or "\\" in name:
        raise HTTPException(422, "Use a folder name without slashes or path segments.")
    return f"{FOLDERS}/{quote(name, safe='')}/media"


class Vault:
    def __init__(self, expected=None):
        self.account = _current_account_id()
        if not self.account or (expected is not None and expected != self.account):
            raise HTTPException(409, "Check the selected Fanvue account and refresh.")
        service = FanvueAPIService(self.account)
        self.base = service.base_url.rstrip("/")
        try:
            self.headers = service._headers()
        except Exception:
            raise HTTPException(503, "Reconnect the selected Fanvue account.") from None

    def call(self, method, path, *, read_json=False, **kwargs):
        try:
            r = requests.request(method, self.base + path, headers=self.headers,
                                 timeout=(5, 25), allow_redirects=False, **kwargs)
            if r.status_code in (401, 403):
                raise HTTPException(403, "Check this account’s Fanvue media permissions.")
            if r.status_code == 429:
                raise HTTPException(429, "Fanvue rate limit reached. Retry in a minute.")
            if not 200 <= r.status_code < 300:
                raise HTTPException(502, f"Fanvue returned {r.status_code}. Refresh to check the vault.")
            if method == "GET" or read_json:
                return r.json()
        except requests.RequestException:
            raise HTTPException(502, "Fanvue did not respond correctly. Refresh before retrying.") from None

    def rows(self, path, **params):
        page = 1
        while True:
            data = self.call("GET", path, params=dict(params, page=page, size=50))
            yield from data["data"]
            if not data["pagination"]["hasMore"]:
                return
            if not data["data"] or data["pagination"]["page"] != page:
                raise HTTPException(502, "Incomplete vault response. Refresh to retry.")
            page += 1


def card(row):
    urls = {v["variantType"]: v["url"] for v in row.get("variants") or []
            if (v.get("url") or "").startswith("https://")}
    return dict(id=row["uuid"], status=row["status"], kind=row.get("mediaType") or "media",
                name=row.get("name") or row.get("caption") or row["uuid"][:8],
                date=row.get("createdAt"), url=urls.get("main"),
                thumb=urls.get("thumbnail_gallery") or urls.get("thumbnail"))


@router.get("")
def inventory(response: Response):
    response.headers["Cache-Control"] = "private, no-store"
    v = Vault()
    folders = [r["name"] for r in v.rows(FOLDERS)]
    items = {r["uuid"]: card(r) for r in v.rows("/media", variants="main,thumbnail,thumbnail_gallery")}
    return dict(account=v.account, folders=folders, items=list(items.values()))


@router.get("/folder")
def folder(response: Response, account: int, name: str):
    response.headers["Cache-Control"] = "private, no-store"
    return [r["uuid"] for r in Vault(account).rows(folder_path(name))]


class Folder(BaseModel):
    account: int
    name: str = Field(min_length=1, max_length=255)


class Transfer(Folder):
    source: str | None = None


@router.post("/folders")
def create_folder(body: Folder):
    folder_path(body.name)
    Vault(body.account).call("POST", FOLDERS, json={"name": body.name})


@router.post("/items/{item}/move")
def move(item: UUID, body: Transfer):
    v = Vault(body.account)
    target = folder_path(body.name)
    source = folder_path(body.source) if body.source is not None else None
    if source == target:
        raise HTTPException(422, "Choose a different destination.")
    uid = str(item)
    if not any(r["uuid"] == uid for r in v.rows(target)):
        v.call("POST", target, json={"mediaUuids": [uid]})
        if not any(r["uuid"] == uid for r in v.rows(target)):
            raise HTTPException(409, "Destination unconfirmed. Original folder left intact.")
    if source:
        try:
            v.call("DELETE", f"{source}/{uid}")
        except HTTPException:
            raise HTTPException(502, "Added to destination. Check the original folder before retrying.") from None


@router.delete("/items/{item}")
def delete_media(item: UUID, account: int, confirm: UUID):
    if item != confirm:
        raise HTTPException(422, "Confirm the selected item.")
    Vault(account).call("DELETE", f"/media/{item}")
