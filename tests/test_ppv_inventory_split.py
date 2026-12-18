from io import BytesIO
from types import SimpleNamespace
from pathlib import Path

import pytest
from fastapi import HTTPException
from PIL import Image

from app.api import mass_ppv_studio as studio
from app.services import ppv_inventory as inventory
from app.services.generation_library_service import GenerationLibraryService


@pytest.fixture
def setup(tmp_path, monkeypatch):
    config = SimpleNamespace(CONTENT_ROOT=tmp_path)
    monkeypatch.setattr(inventory, "settings", config)
    monkeypatch.setattr(studio, "settings", config)
    monkeypatch.setattr(studio, "_current_account_id", lambda: 2)
    monkeypatch.setattr(studio, "_creator_profile_id", lambda: 2)
    monkeypatch.setattr(studio, "chat_hashes", lambda *_: set())
    library = GenerationLibraryService(storage_dir=tmp_path/"generated")
    monkeypatch.setattr(studio, "GenerationLibraryService", lambda: library)
    stream = BytesIO()
    Image.new("RGB", (12,20), "green").save(stream, format="PNG")
    record = library.upload_to_posting_library(stream.getvalue(), creator_profile_id=2, library="ppv")
    return library, record.image_id, stream.getvalue()


def test_stage_and_return(setup):
    library, key, content = setup
    with pytest.raises(HTTPException):
        studio.move_from_generation(key)
    original = library.set_posting_stage(key, staged=False, library="ppv")
    studio.move_from_generation(key)
    staged = library.get(key)
    assert staged.status == "staged_mass_ppv"
    assert not Path(original.output_reference).exists()
    assert Path(staged.output_reference).read_bytes() == content
    assert studio.inventory()["media"][0]["origin"] == key
    with pytest.raises(ValueError):
        inventory.check_chat(2, inventory.digest(staged.output_reference))
    with pytest.raises(ValueError):
        library.set_posting_stage(key, staged=True, library="ppv")
    studio.return_to_generation(2, key)
    assert library.get(key).status == "active"
    assert Path(original.output_reference).read_bytes() == content
    assert not studio.inventory()["media"]


def test_published_mass_is_locked(setup):
    library, key, _ = setup
    library.set_posting_stage(key, staged=False, library="ppv")
    studio.move_from_generation(key)
    path = Path(library.get(key).output_reference)
    path.with_suffix(".remote").write_text("uploaded")
    with pytest.raises(HTTPException):
        studio.return_to_generation(2, key)
    assert path.is_file()


def test_duplicate_upload_and_assignment(setup,monkeypatch):
    library,key,content = setup
    record = library.set_posting_stage(key, staged=False, library="ppv")
    fingerprint = inventory.digest(record.output_reference)
    monkeypatch.setattr(studio, "chat_hashes", lambda *_:{fingerprint})
    with pytest.raises(HTTPException):
        studio.stage(studio.root(2),"renamed.png",BytesIO(content))
    with pytest.raises(HTTPException):
        studio.move_from_generation(key)
    assert Path(record.output_reference).exists()
    assert not studio.inventory()["media"]
