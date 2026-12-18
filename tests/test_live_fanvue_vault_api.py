from unittest.mock import patch
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api import fanvue_vault as vault

URL = "/api/v1/fanvue-vault"
EMPTY = {"data": [], "pagination": {"hasMore": False}}


@pytest.fixture
def api():
    app = FastAPI()
    app.include_router(vault.router)
    with (patch.object(vault, "_current_account_id", return_value=1),
          patch.object(vault, "FanvueAPIService"),
          patch.object(vault.Vault, "call") as call,
          TestClient(app, base_url="http://127.0.0.1:5174",
                     headers={"X-Creator-Vault": "1"}) as client):
        yield client, call


def test_delete_requires_origin_current_account_and_matching_confirmation(api):
    client, call = api
    uid = str(uuid4())
    path = f"{URL}/items/{uid}"
    params = {"account": 1, "confirm": uid}
    assert client.delete(path, params={**params, "account": 2}).status_code == 409
    assert client.delete(path, params={**params, "confirm": str(uuid4())}).status_code == 422
    assert client.delete(path, params=params, headers={"origin": "https://example.org"}).status_code == 403
    call.assert_not_called()
    assert client.delete(path, params=params).is_success
    call.assert_called_once_with("DELETE", "/media/" + uid)


def test_move_verifies_target_before_detaching(api):
    client, call = api
    uid = str(uuid4())
    path = f"{URL}/items/{uid}/move"
    body = {"account": 1, "name": "My Folder", "source": "Old"}
    call.side_effect = [EMPTY, None, EMPTY]
    assert client.post(path, json=body).status_code == 409
    assert all(c.args[0] != "DELETE" for c in call.call_args_list)
    call.side_effect = [EMPTY, None, dict(EMPTY, data=[{"uuid": uid}]), None]
    assert client.post(path, json=body).is_success
    call.assert_called_with("DELETE", "/vault/folders/Old/media/" + uid)


def test_create_and_add_from_all_media(api):
    client, call = api
    uid = str(uuid4())
    body = {"account": 1, "name": "My Folder"}
    assert client.post(URL + "/folders", json=body).is_success
    call.assert_called_with("POST", "/vault/folders", json={"name": "My Folder"})
    call.side_effect = [EMPTY, None, dict(EMPTY, data=[{"uuid": uid}])]
    assert client.post(f"{URL}/items/{uid}/move", json=body).is_success
    assert call.call_args_list[-2].args == ("POST", "/vault/folders/My%20Folder/media")
    assert all(c.args[0] != "DELETE" for c in call.call_args_list)


def test_inventory_includes_unfinished_items_and_all_pages(api):
    client, call = api
    call.side_effect = [EMPTY, {"data": [{"uuid": "first", "status": "created"}],
                                "pagination": {"hasMore": True, "page": 1}},
                        dict(EMPTY, data=[{"uuid": "second", "status": "processing"}])]
    response = client.get(URL)
    assert [x["id"] for x in response.json()["items"]] == ["first", "second"]
    assert "no-store" in response.headers["cache-control"]
