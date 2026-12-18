from datetime import datetime, timezone, timedelta
from io import BytesIO
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image
from app.api import mass_ppv_studio as studio

BASE = "/api/v1/mass-ppv"


@pytest.fixture
def fixture(tmp_path, monkeypatch):
    monkeypatch.setattr(studio, "settings", SimpleNamespace(CONTENT_ROOT=tmp_path))
    monkeypatch.setattr(studio, "_current_account_id", lambda: 2)
    monkeypatch.setattr(studio, "_creator_profile_id", lambda: 2)
    monkeypatch.setattr(studio, "chat_hashes", lambda *_: set())
    monkeypatch.setattr(studio, "guard", lambda: "")
    app = FastAPI()
    app.include_router(studio.router)
    client = TestClient(app, base_url="http://127.0.0.1:5174", headers={"x-ppv-studio": "1"})
    files = []
    for color in ("blue", "green"):
        stream = BytesIO()
        Image.new("RGB", (5,5), color).save(stream, "PNG")
        r = client.post(BASE+"/upload?account=2", files={"file": ("test.png",stream.getvalue())})
        assert r.is_success
        files.append(r.json()["id"])
    v = Mock(account=2, headers={}, base="https://api.fanvue.com")
    monkeypatch.setattr(studio, "Vault", lambda *a:v)
    people = {"smart/subscribers":["a","b","c"], "custom/test":["c","d"], "smart/muted":["b"]}
    def pages(v, route, **kwargs):
        return [{"uuid": u} for u in people[route.removeprefix(studio.LISTS)]]
    monkeypatch.setattr(studio, "pages", pages)
    monkeypatch.setattr(studio, "choices", lambda v: ([{"id": k.replace("/",":"), "name":k} for k in people], ""))
    uploader = Mock()
    ids = [str(uuid4()),str(uuid4())]
    uploader.upload_media_item.side_effect = [dict(media_uuid=u, success=True, folder_success=True) for u in ids]
    monkeypatch.setattr(studio, "FanvueMediaUploadService", lambda **kw:uploader)
    v.call.return_value = {"status":"ready","recommendedPrice":None}
    v.rows.return_value = [{"uuid":u} for u in ids]
    post = Mock()
    monkeypatch.setattr(studio.requests,"post",post)
    post.return_value.status_code = 201
    post.return_value.json.return_value = {"uuid":str(uuid4()),"status":"SENDING"}
    body = dict(name="Demo",account=2,text="Test",price=999,paid=[files[0]],teaser=files[1],
                include=["smart:subscribers","custom:test"],exclude=["smart:muted"])
    return client,body,v,post,people,uploader


def check(client,body):
    r = client.post(BASE+"/review",json=body)
    assert r.is_success, r.text
    assert r.json()["count"] == 3 and r.json()["removed"] == 1
    return BASE+"/confirm/"+r.json()["token"]+"?account=2&approval="


@pytest.mark.parametrize("scheduled",[True,False])
def test_submit_only_after_explicit_approval(fixture,scheduled):
    client,body,v,post,people,uploader = fixture
    if scheduled:
        body["scheduled"] = (datetime.now(timezone.utc)+timedelta(days=1)).isoformat()
    url = check(client,body)
    assert client.post(url+"NO").status_code == 403
    uploader.upload_media_item.assert_not_called()
    url += "SCHEDULE" if scheduled else "SEND"
    assert client.post(url).is_success
    assert client.post(url).is_success
    assert post.call_count == 1
    assert post.call_args.kwargs["headers"]["Idempotency-Key"]
    sent = post.call_args.kwargs["json"]
    assert sent["price"]==999 and len(sent["mediaUuids"])==2
    assert sent["mediaPreviewUuid"] == sent["mediaUuids"][0] != sent["mediaUuids"][1]
    assert sent["includedLists"]=={"smartListIds":["subscribers"],"customListUuids":["test"]}
    assert sent["excludedLists"]=={"smartListIds":["muted"]}
    assert ("scheduledAt" in sent)==scheduled
    for call in uploader.upload_media_item.call_args_list:
        assert call.args[0]["folder_name"]=="Mass PPV" and "price" not in call.args[0]


@pytest.mark.parametrize("reason",["priced","audience","folder","paused","timeout","processing"])
def test_fail_closed(fixture,reason,monkeypatch):
    client,body,v,post,people,uploader = fixture
    url = check(client,body)+"SEND"
    if reason=="priced":v.call.return_value["recommendedPrice"]=1000
    if reason=="audience":people["custom/test"].append("extra")
    if reason=="folder":v.rows.return_value=[]
    if reason=="paused":monkeypatch.setattr(studio,"guard",lambda:"paused")
    if reason=="processing":v.call.return_value["status"]="processing"
    if reason=="timeout":post.side_effect=studio.requests.Timeout()
    assert not client.post(url).is_success
    if reason=="timeout":
        assert not client.post(url).is_success
        assert post.call_count==1
    else:post.assert_not_called()


def test_invalid_campaign(fixture):
    client,body,v,post,people,uploader = fixture
    for patch in [{"price":0},{"paid":[]},{"include":[]},{"exclude":body["include"]},
                  {"teaser":body["paid"][0]},{"paid":["../test.jpg"]},{"account":1}]:
        assert not client.post(BASE+"/review",json={**body,**patch}).is_success
    assert client.post(BASE+"/review",json=body,headers={"origin":"https://foreign.example"}).status_code==403
    post.assert_not_called()


def test_local_proxy_origin_and_stale_duplicate_review(fixture):
    client,body,v,post,people,uploader = fixture
    headers={"origin":"http://127.0.0.1:5174","host":"127.0.0.1:8001","sec-fetch-site":"same-origin"}
    first=client.post(BASE+"/review",json=body,headers=headers)
    assert first.is_success
    second=check(client,body)+"SEND"
    assert client.post(BASE+"/confirm/"+first.json()["token"]+"?account=2&approval=SEND",headers=headers).is_success
    assert client.post(second).status_code==409
    assert post.call_count==1


@pytest.mark.parametrize("case",["success","sent","rescheduled","imminent","missing","approval"])
def test_cancel_only_future_schedule(fixture, monkeypatch, case):
    client, _, vault, post, *_ = fixture
    key = str(uuid4())
    when = datetime.now(timezone.utc) + timedelta(seconds=20 if case=="imminent" else 3600)
    row = dict(uuid=key, scheduledAt=when.isoformat(), status="SENT" if case=="sent" else "SCHEDULED")
    monkeypatch.setattr(studio, "pages", lambda *a,**kw: iter([] if case=="missing" else [row]))
    if case=="rescheduled":
        when += timedelta(hours=1)
    r = client.post(BASE+"/cancel/"+key,json=dict(account=2,scheduledAt=when.isoformat(),
                    approval="NO" if case=="approval" else "CANCEL"))
    if case=="success":
        assert r.is_success
        vault.call.assert_called_once_with("DELETE", studio.BASE+"/"+key)
    else:
        assert r.status_code in (409,403)
        vault.call.assert_not_called()
    post.assert_not_called()



@pytest.mark.parametrize("case", ["custom","renamed","missing","account","smart","dynamic"])
def test_delete_custom_list_only(fixture,monkeypatch,case):
    client,_,vault,post,*_=fixture
    uid=str(uuid4())
    def custom_pages(v,route,**kw):
        assert route=="/v1/chats/lists/custom"
        return [] if case=="missing" else [{"uuid":uid,"name":"Example"}]
    monkeypatch.setattr(studio,"pages",custom_pages)
    key=case+":"+uid if case in ("smart","dynamic") else uid
    response=client.post(BASE+"/custom-lists/"+key+"/delete",
                         json={"account":1 if case=="account" else 2,"name":"Old" if case=="renamed" else "Example"})
    if case=="custom":
        assert response.is_success
        vault.call.assert_called_once_with("DELETE","/v1/chats/lists/custom/"+uid)
    else:
        assert response.status_code in (409,422)
        vault.call.assert_not_called()
    post.assert_not_called()



@pytest.mark.parametrize("scheduled", [False, True])
@pytest.mark.parametrize("attachment", [False, True])
def test_free_message(fixture, scheduled, attachment):
    client, body, v, post, people, uploader = fixture
    for key in ("paid", "price", "teaser"):
        del body[key]
    body.update(mode="free", freeMedia=[])
    if scheduled:
        body["scheduled"] = (datetime.now(timezone.utc)+timedelta(days=1)).isoformat()
    if attachment:
        stream = BytesIO()
        Image.new("RGB", (5,5), "red").save(stream, "PNG")
        files = {"file": ("free.png", stream.getvalue())}
        result = client.post(BASE+"/upload?account=2&mode=free", files=files)
        body["freeMedia"] = [result.json()["id"]]
        assert client.post(BASE+"/upload?account=2", files=files).status_code == 409
        media_rows = v.rows.return_value
        v.rows.side_effect = lambda route: [] if route == studio.FOLDERS else media_rows
    url = check(client, body)
    assert client.post(url+("SCHEDULE" if scheduled else "SEND")).is_success
    sent = post.call_args.kwargs["json"]
    assert sent["text"] == "Test" and "price" not in sent and "mediaPreviewUuid" not in sent
    assert ("scheduledAt" in sent) == scheduled
    assert bool(sent.get("mediaUuids")) == attachment
    if attachment:
        assert uploader.upload_media_item.call_args.args[0]["folder_name"] == "Free Engagement"
        v.call.assert_any_call("POST", studio.FOLDERS, json={"name":"Free Engagement"})
    else:
        uploader.upload_media_item.assert_not_called()
        v.rows.assert_not_called()


def test_cannot_mix_paid_and_free(fixture):
    client, body, _, post, _, uploader = fixture
    free = dict(body, mode="free", price=None, paid=[], teaser=None)
    for bad in (dict(free, price=500), dict(free, paid=body["paid"]), dict(free, teaser=body["teaser"]),
                dict(free, freeMedia=body["paid"]), dict(body, freeMedia=body["paid"]), dict(body, price=None)):
        assert not client.post(BASE+"/review", json=bad).is_success
    post.assert_not_called()
    uploader.upload_media_item.assert_not_called()


def test_numbered_pages():
    v = Mock()
    v.call.side_effect = [
        {"data":[1],"pagination":{"page":1,"hasMore":True}},
        {"data":[2],"pagination":{"page":2,"hasMore":False}},
    ]
    assert list(studio.pages(v,"/test")) == [1,2]


@pytest.mark.parametrize("scheduled", [False, True])
@pytest.mark.parametrize("mismatch", [False, True])
def test_individual_exclusions(fixture, monkeypatch, scheduled, mismatch):
    client, body, v, post, people, uploader = fixture
    one, always, uid = [str(uuid4()) for _ in range(3)]
    people["smart/subscribers"] += [one, always]
    people["custom/test"].append(always)
    fan = dict(uuid=always,displayName="Example",handle="example")
    change = dict(account=2, fan=fan, enabled=True)
    assert client.post(BASE+"/always-exclude",json=change).json()==[fan]
    assert len(client.post(BASE+"/recipients", json=dict(account=2,include=body["include"])).json())==6
    body.update(skip=[one],expectedAlways=[always])
    if scheduled:
        body.update(scheduled=(datetime.now(timezone.utc)+timedelta(days=1)).isoformat(),
                    mode="free",price=None,paid=[],teaser=None)
    result = client.post(BASE+"/review",json=body)
    assert result.json()["count"]==3 and result.json()["removed"]==3
    original = studio.pages
    def pages(v, route, **params):
        if route == studio.LISTS+"custom":
            return [{"uuid":uid,"name":call.kwargs["json"]["name"]} for call in v.call.call_args_list
                    if call.args==("POST",route)]
        if route == studio.LISTS+"custom/"+uid:
            return [{"uuid":one}] if mismatch else [{"uuid":one},{"uuid":always}]
        return original(v,route,**params)
    monkeypatch.setattr(studio,"pages",pages)
    url = BASE+"/confirm/"+result.json()["token"]+"?account=2&approval="+("SCHEDULE" if scheduled else "SEND")
    response=client.post(url)
    if mismatch:
        assert response.status_code==409
        post.assert_not_called()
    else:
        assert response.is_success
        assert post.call_args.kwargs["json"]["excludedLists"]=={"smartListIds":["muted"],"customListUuids":[uid]}
        assert studio.exclusion_snapshot(v,sorted([one,always]))==uid
        assert sum(c.args[0]=="POST" for c in v.call.call_args_list)==2
    assert client.post(BASE+"/always-exclude",json=dict(change,enabled=False)).json()==[]
    assert client.post(BASE+"/review",json=body).status_code==409


RULES = dict(group="current", activity="inactive", days=7, excludeTrials=False,
             spend="any", dollars=0, ppvDays=0, joinedDays=0)


@pytest.mark.parametrize("activity,expected", [
    ("inactive", {"quiet","never"}), ("previous", {"quiet"}), ("never", {"never"}),
    ("recent", {"recent"}), ("ever", {"quiet","recent"})])
def test_activity_uses_incoming_and_older_pages(activity,expected):
    v=Mock()
    now=datetime.now(timezone.utc)
    def msg(uid,days):
        return dict(uuid="msg",sender=dict(uuid=uid),sentAt=(now-timedelta(days=days)).isoformat())
    v.call.side_effect = [
        {"byChat":{"quiet":dict(messages=[msg("me",0)],hasMore=True),
                   "recent":dict(messages=[msg("recent",1)],hasMore=False),
                   "never":dict(messages=[msg("me",0)],hasMore=False)}},
        dict(data=[msg("quiet",15)],pagination=dict(hasMore=False))]
    rules=studio.builder.Rules(**dict(RULES, activity=activity))
    fans={k:{} for k in ["quiet","recent","never"]}
    assert set(studio.builder.evaluate(v,rules,None,lambda *_:fans))==expected
    assert v.call.call_args.kwargs["params"]["markAsRead"]=="false"


def test_builder_snapshot_and_stale_membership(fixture,monkeypatch):
    client,body,v,post,people,uploader=fixture
    uid,other,remote=map(str,[uuid4(),uuid4(),uuid4()])
    group={uid:dict(uuid=uid,handle="demo",displayName="Demo")}
    monkeypatch.setattr(studio,"resolve",lambda *_:group)
    save=dict(account=2,rules=RULES,expected=[uid],dynamic=True,name="Inactive 7 days")
    assert client.post(BASE+"/builder/preview",json=dict(account=2,rules=RULES)).json()==list(group.values())
    row=client.post(BASE+"/builder/save",json=save).json()
    v.call.assert_not_called()
    action=dict(account=2,key=row["id"])
    assert client.post(BASE+"/builder/refresh",json=action).json()["count"]==1
    assert client.post(BASE+"/builder/save",json=dict(save,key=row["id"],name="Quiet")).json()["name"]=="Quiet"
    monkeypatch.setattr(studio,"choices",lambda v:([row],""))
    body.update(include=[row["id"]],exclude=[],expectedFans=[uid],mode="free",paid=[],price=None,
                teaser=None,scheduled=(datetime.now(timezone.utc)+timedelta(hours=1)).isoformat())
    group[other]=group.pop(uid)
    assert client.post(BASE+"/review",json=body).status_code==409
    group[uid]=group.pop(other)
    result=client.post(BASE+"/review",json=body)
    snapshot=Mock(return_value=remote)
    monkeypatch.setattr(studio,"exclusion_snapshot",snapshot)
    url=BASE+"/confirm/"+result.json()["token"]+"?account=2&approval=SCHEDULE"
    assert client.post(url).is_success
    snapshot.assert_called_once_with(v,[uid],studio.SNAPSHOT)
    assert post.call_args.kwargs["json"]["includedLists"]=={"customListUuids":[remote]}
    assert client.post(BASE+"/builder/delete",json=action).is_success
    assert not studio.saved_rules(2)


def test_static_is_dated_and_checked(fixture,monkeypatch):
    client,body,v,post,people,uploader=fixture
    uid,remote=str(uuid4()),str(uuid4())
    monkeypatch.setattr(studio,"resolve",lambda *_:{uid:{}})
    v.call.return_value={"uuid":remote}
    people["custom/"+remote]=[uid]
    save=dict(account=2,rules=RULES,expected=[uid],dynamic=False,name="Inactive")
    assert client.post(BASE+"/builder/save",json=dict(save,expected=[])).status_code==409
    v.call.assert_not_called()
    row=client.post(BASE+"/builder/save",json=save).json()
    assert row==dict(id="custom:"+remote,name=datetime.now().date().isoformat()+" - Inactive",count=1)
    assert v.call.call_args.kwargs["json"]["userUuids"]==[uid]
    post.assert_not_called()


def test_incomplete_data_blocks_preview(fixture):
    client,body,v,post,*_=fixture
    v.call.return_value={"byChat":{}}
    assert client.post(BASE+"/builder/preview",json=dict(account=2,rules=RULES)).status_code==502
    post.assert_not_called()


@pytest.mark.parametrize("prompt,days", [
    ("How many of my current subscribers haven't chatted with me in the last 7 days?", 7),
    ("How many subscribers haven\u2019t replied in two weeks?", 14),
    ("How many current subscribers have not messaged me in the past month?", 30),
])
def test_count_question_reaches_live_preview_logic(fixture, prompt, days):
    client, _, v, post, *_ = fixture
    result = client.post(BASE+"/builder/ask",json={"prompt":prompt, "rules":None})
    answer = result.json()
    assert answer["clarification"] == "" and answer["rules"] == dict(RULES,days=days)
    v.call.return_value = {"byChat":{
        "a":{"messages":[],"hasMore":False},
        "b":{"messages":[dict(sender={"uuid":"b"},sentAt=datetime.now(timezone.utc).isoformat())],"hasMore":False},
        "c":{"messages":[dict(sender={"uuid":"me"},sentAt=datetime.now(timezone.utc).isoformat())],"hasMore":False}}}
    preview = client.post(BASE+"/builder/preview",json={"account":2,"rules":answer["rules"]})
    assert {f["uuid"] for f in preview.json()} == {"a","c"}
    post.assert_not_called()


def test_simple_count_does_not_drop_other_filters():
    assert studio.builder.inactivity_count(
        "How many subscribers haven't chatted in the last 7 days and spent over $100?") is None

@pytest.mark.parametrize("full", [True, False])
def test_teaser_image(fixture, full):
    import base64
    client, body, v, post, _, uploader = fixture
    image = Image.new("RGB", (100, 100), "black")
    image.paste("white", (40, 0, 60, 100))
    stream = BytesIO()
    image.save(stream, "PNG")
    source = client.post(BASE+"/upload?account=2", files={"file": ("paid.png",stream.getvalue())}).json()["id"]
    data = dict(source=source, account=2, blurStrength=20)
    mask = Image.new("RGBA", image.size)
    def apply():
        buffer = BytesIO()
        mask.save(buffer, "PNG")
        data["maskData"] = "data:image/png;base64," + base64.b64encode(buffer.getvalue()).decode()
        return client.post(BASE+"/teaser", json=data)
    assert apply().status_code == 422
    mask.paste("white", (0,0,100,100 if full else 50))
    preview = apply().json()["id"]
    assert preview != source
    rendered = Image.open(BytesIO(client.get(BASE+"/media/"+preview+"?account=2").content))
    assert rendered.getpixel((50,20))[0] < 200
    assert (rendered.getpixel((50,80))[0] < 200) == full
    assert client.get(BASE+"/media/"+source+"?account=2").content == stream.getvalue()
    uploader.upload_media_item.assert_not_called()
    url = check(client, dict(body, paid=[source], teaser=preview))
    assert client.post(url+"SEND").is_success
    sent = post.call_args.kwargs["json"]
    assert sent["mediaPreviewUuid"] == v.rows.return_value[1]["uuid"]
    assert sent["mediaUuids"] == [sent["mediaPreviewUuid"], v.rows.return_value[0]["uuid"]]
