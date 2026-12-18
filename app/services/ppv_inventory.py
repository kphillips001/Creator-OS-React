"""Content checks shared by the broadcast and chat libraries."""
import hashlib
from pathlib import Path

from app.config import settings
from app.database import get_db_connection


def digest(path):
    with Path(path).open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def check_chat(account, key):
    for folder in ("Mass PPV", "Free Engagement"):
        directory = Path(settings.CONTENT_ROOT) / folder / str(account)
        if any(directory.glob(key + ".*")):
            raise ValueError(f"This file belongs to {folder}. Return unpublished media to Generation Library first.")


def chat_hashes(account, profile):
    with get_db_connection() as conn, conn.cursor() as cur:
        cur.execute("""SELECT checkpoint->'media_upload'->>'source_hash' AS fingerprint
                       FROM generation_fanvue_publications WHERE fanvue_account_id=%s
                       AND checkpoint->'media_upload'->>'source_hash' IS NOT NULL""", (account,))
        keys = {row["fingerprint"] for row in cur.fetchall()}
        cur.execute("""SELECT record_payload->>'output_reference' AS path
                       FROM generation_library_records
                       WHERE status='active' AND record_payload->>'creator_profile_id'=%s
                       AND record_payload->'generation_metadata'->>'ppv_library_original_path' IS NOT NULL""",
                    (str(profile),))
        for row in cur.fetchall():
            if row["path"] and Path(row["path"]).is_file():
                keys.add(digest(row["path"]))
    return keys
