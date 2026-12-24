# -*- coding: utf-8 -*-
"""Online SQLite backup, integrity verification, and safe confirmed restore."""

import datetime
import hashlib
import json
import os
import re
import shutil
import sqlite3
from typing import Any, Dict, List, Optional, Tuple

from fieldbase.db import NotFoundError, ReadOnlyError, ValidationError, translate_sqlite_error
from fieldbase.security import resolve_confined_path


_SAFE_LABEL_RE = re.compile(r"[^A-Za-z0-9_-]+")
_BACKUP_EXT = ".sqlite"
_META_SUFFIX = ".meta.json"


def _utc_stamp() -> str:
    return datetime.datetime.utcnow().strftime("%Y%m%dT%H%M%SZ")


def _sha256_file(path: str) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        while True:
            chunk = handle.read(65536)
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest()


def resolve_backups_dir(db_path: str) -> str:
    """Return the managed sibling backups directory for a database file."""
    resolved = os.path.realpath(os.path.abspath(db_path))
    parent = os.path.dirname(resolved)
    stem = os.path.splitext(os.path.basename(resolved))[0] or "database"
    return os.path.realpath(os.path.join(parent, "%s_backups" % stem))


def _ensure_backups_dir(backups_dir: str) -> None:
    os.makedirs(backups_dir, mode=0o700, exist_ok=True)


def verify_sqlite_backup(backup_path: str, expected_sha256: Optional[str] = None) -> Dict[str, Any]:
    """Verify file readability, optional SHA-256 checksum, and SQLite PRAGMA integrity_check."""
    if not os.path.isfile(backup_path):
        raise NotFoundError("Backup file not found.")

    size_bytes = os.path.getsize(backup_path)
    actual_sha = _sha256_file(backup_path)
    checksum_ok = True
    if expected_sha256:
        checksum_ok = (actual_sha.lower() == expected_sha256.strip().lower())

    integrity_messages = []  # type: List[str]
    table_count = 0
    sqlite_ok = False

    if size_bytes == 0:
        sqlite_ok = True
        integrity_messages = ["Empty 0-byte SQLite file"]
    else:
        conn = None
        try:
            conn = sqlite3.connect("file:%s?mode=ro" % backup_path, uri=True)
            rows = conn.execute("PRAGMA integrity_check").fetchall()
            integrity_messages = [str(r[0]) for r in rows]
            sqlite_ok = (len(integrity_messages) == 1 and integrity_messages[0].lower() == "ok")
            trow = conn.execute(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
            ).fetchone()
            table_count = int(trow[0]) if trow else 0
        except sqlite3.Error as exc:
            integrity_messages = ["SQLite check failed: %s" % exc]
            sqlite_ok = False
        finally:
            if conn is not None:
                conn.close()

    return {
        "valid": bool(checksum_ok and sqlite_ok),
        "checksum_ok": checksum_ok,
        "sqlite_ok": sqlite_ok,
        "sha256": actual_sha,
        "expected_sha256": expected_sha256,
        "size_bytes": size_bytes,
        "table_count": table_count,
        "messages": integrity_messages[:20],
    }


def create_backup(
    source_conn: sqlite3.Connection,
    backups_dir: str,
    label: str = "manual",
) -> Dict[str, Any]:
    """Create a consistent SQLite backup using Python's online backup API."""
    _ensure_backups_dir(backups_dir)
    clean_label = _SAFE_LABEL_RE.sub("_", (label or "manual").strip().lower()).strip("_")[:32] or "manual"
    filename = "backup_%s_%s%s" % (_utc_stamp(), clean_label, _BACKUP_EXT)
    target_path = resolve_confined_path(backups_dir, filename)

    # Ensure uniqueness if two backups are triggered within the same second.
    counter = 1
    while os.path.exists(target_path):
        filename = "backup_%s_%s_%d%s" % (_utc_stamp(), clean_label, counter, _BACKUP_EXT)
        target_path = resolve_confined_path(backups_dir, filename)
        counter += 1

    dest_conn = None
    try:
        dest_conn = sqlite3.connect(target_path)
        source_conn.backup(dest_conn)
        dest_conn.commit()
    except sqlite3.Error as exc:
        if dest_conn is not None:
            dest_conn.close()
            dest_conn = None
        if os.path.exists(target_path):
            try:
                os.remove(target_path)
            except OSError:
                pass
        raise translate_sqlite_error(exc, action="creating database backup")
    finally:
        if dest_conn is not None:
            dest_conn.close()

    verification = verify_sqlite_backup(target_path)
    meta = {
        "filename": filename,
        "label": clean_label,
        "created_at": datetime.datetime.utcnow().replace(microsecond=0).isoformat() + "Z",
        "size_bytes": verification["size_bytes"],
        "sha256": verification["sha256"],
        "table_count": verification["table_count"],
        "verified": verification["valid"],
    }
    meta_path = resolve_confined_path(backups_dir, filename + _META_SUFFIX)
    with open(meta_path, "w", encoding="utf-8") as handle:
        json.dump(meta, handle, indent=2)
    return meta


def list_backups(backups_dir: str) -> List[Dict[str, Any]]:
    """Return available backup entries sorted newest-first."""
    if not os.path.isdir(backups_dir):
        return []
    entries = []  # type: List[Dict[str, Any]]
    for name in sorted(os.listdir(backups_dir), reverse=True):
        if not name.endswith(_BACKUP_EXT):
            continue
        try:
            fpath = resolve_confined_path(backups_dir, name)
        except ValueError:
            continue
        if not os.path.isfile(fpath):
            continue
        meta = {}  # type: Dict[str, Any]
        meta_path = fpath + _META_SUFFIX
        if os.path.isfile(meta_path):
            try:
                with open(meta_path, "r", encoding="utf-8") as handle:
                    loaded = json.load(handle)
                if isinstance(loaded, dict):
                    meta = loaded
            except (OSError, ValueError):
                meta = {}
        entries.append({
            "filename": name,
            "label": meta.get("label", "backup"),
            "created_at": meta.get("created_at", ""),
            "size_bytes": os.path.getsize(fpath),
            "sha256": meta.get("sha256", ""),
            "table_count": meta.get("table_count"),
            "verified": bool(meta.get("verified", False)),
        })
    return entries


def get_backup_file_and_meta(backups_dir: str, filename: str) -> Tuple[str, Dict[str, Any]]:
    """Resolve a backup filename safely inside backups_dir and load its metadata."""
    if not filename or not filename.endswith(_BACKUP_EXT):
        raise ValidationError("Invalid backup filename.")
    path = resolve_confined_path(backups_dir, filename)
    if not os.path.isfile(path):
        raise NotFoundError("Backup '%s' was not found." % filename)
    meta = {}  # type: Dict[str, Any]
    meta_path = path + _META_SUFFIX
    if os.path.isfile(meta_path):
        try:
            with open(meta_path, "r", encoding="utf-8") as handle:
                loaded = json.load(handle)
            if isinstance(loaded, dict):
                meta = loaded
        except (OSError, ValueError):
            pass
    return path, meta


def restore_from_backup(
    db_path: str,
    backups_dir: str,
    filename: str,
    read_only: bool = False,
) -> Dict[str, Any]:
    """Verify a backup, take an automatic pre-restore safety backup, and restore into db_path."""
    if read_only:
        raise ReadOnlyError("Cannot restore a database backup while in read-only mode.")

    backup_path, meta = get_backup_file_and_meta(backups_dir, filename)
    check = verify_sqlite_backup(backup_path, expected_sha256=meta.get("sha256") or None)
    if not check["valid"]:
        raise ValidationError(
            "Backup verification failed and restore was aborted: %s"
            % "; ".join(check["messages"] or ["checksum mismatch"])
        )

    resolved_db = os.path.realpath(os.path.abspath(db_path))
    safety_backup = None  # type: Optional[Dict[str, Any]]
    if os.path.isfile(resolved_db):
        live_conn = sqlite3.connect(resolved_db)
        try:
            safety_backup = create_backup(live_conn, backups_dir, label="pre_restore_safety")
        finally:
            live_conn.close()

    # Copy atomically via temp file in same directory, then replace.
    tmp_path = resolved_db + ".restore_tmp"
    shutil.copy2(backup_path, tmp_path)
    post_check = verify_sqlite_backup(tmp_path)
    if not post_check["sqlite_ok"]:
        try:
            os.remove(tmp_path)
        except OSError:
            pass
        raise ValidationError("Restored copy failed integrity check. Original database left untouched.")

    os.replace(tmp_path, resolved_db)
    return {
        "restored_from": filename,
        "safety_backup": safety_backup["filename"] if safety_backup else None,
        "verification": post_check,
    }
