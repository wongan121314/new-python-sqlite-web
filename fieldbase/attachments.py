# -*- coding: utf-8 -*-
"""Managed attachment storage with path confinement, content sniffing, and checksums."""

import hashlib
import os
import sqlite3
import uuid
from typing import Any, Dict, List, Optional, Tuple

from fieldbase.db import (
    NotFoundError,
    ReadOnlyError,
    ValidationError,
    transaction,
    translate_sqlite_error,
)
from fieldbase.metadata import check_metadata_status, utc_now_iso
from fieldbase.security import (
    build_stored_filename,
    detect_content_type,
    is_safe_inline_mime,
    quote_ident,
    resolve_confined_path,
    sanitize_display_filename,
)


def _ensure_storage_dir(storage_dir: str) -> str:
    real_dir = os.path.realpath(os.path.abspath(storage_dir))
    os.makedirs(real_dir, mode=0o700, exist_ok=True)
    return real_dir


def list_attachments(
    conn: sqlite3.Connection,
    meta_tables: Dict[str, str],
    owner_table: Optional[str] = None,
    record_locator: Optional[str] = None,
    field_name: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """List attachment metadata records without reading file bytes."""
    status = check_metadata_status(conn, meta_tables)
    if not status.initialized:
        return []

    q_att = quote_ident(meta_tables["attachments"])
    conditions = []  # type: List[str]
    params = []  # type: List[Any]
    if owner_table is not None:
        conditions.append("owner_table = ?")
        params.append(owner_table)
    if record_locator is not None:
        conditions.append("record_locator = ?")
        params.append(record_locator)
    if field_name is not None:
        conditions.append("field_name = ?")
        params.append(field_name)

    where_sql = ("WHERE " + " AND ".join(conditions)) if conditions else ""
    sql = (
        "SELECT id, owner_table, record_locator, field_name, original_filename, "
        "stored_filename, mime_type, category, size_bytes, sha256, created_at "
        "FROM %s %s ORDER BY created_at DESC" % (q_att, where_sql)
    )
    try:
        rows = conn.execute(sql, params).fetchall()
    except sqlite3.Error as exc:
        raise translate_sqlite_error(exc, action="listing attachments")

    items = []  # type: List[Dict[str, Any]]
    for row in rows:
        mime = str(row["mime_type"])
        items.append({
            "id": str(row["id"]),
            "owner_table": str(row["owner_table"]),
            "record_locator": str(row["record_locator"]),
            "field_name": str(row["field_name"]),
            "original_filename": str(row["original_filename"]),
            "stored_filename": str(row["stored_filename"]),
            "mime_type": mime,
            "category": str(row["category"]),
            "size_bytes": int(row["size_bytes"]),
            "sha256": str(row["sha256"]),
            "created_at": str(row["created_at"]),
            "can_preview_inline": is_safe_inline_mime(mime),
        })
    return items


def get_attachment(
    conn: sqlite3.Connection,
    meta_tables: Dict[str, str],
    attachment_id: str,
) -> Dict[str, Any]:
    """Fetch metadata for a single attachment by ID."""
    status = check_metadata_status(conn, meta_tables)
    if not status.initialized:
        raise NotFoundError("Attachment metadata has not been initialized.")

    q_att = quote_ident(meta_tables["attachments"])
    try:
        row = conn.execute(
            "SELECT id, owner_table, record_locator, field_name, original_filename, "
            "stored_filename, mime_type, category, size_bytes, sha256, created_at "
            "FROM %s WHERE id = ?" % q_att,
            (attachment_id,),
        ).fetchone()
    except sqlite3.Error as exc:
        raise translate_sqlite_error(exc, action="loading attachment")

    if row is None:
        raise NotFoundError("Attachment not found.")

    mime = str(row["mime_type"])
    return {
        "id": str(row["id"]),
        "owner_table": str(row["owner_table"]),
        "record_locator": str(row["record_locator"]),
        "field_name": str(row["field_name"]),
        "original_filename": str(row["original_filename"]),
        "stored_filename": str(row["stored_filename"]),
        "mime_type": mime,
        "category": str(row["category"]),
        "size_bytes": int(row["size_bytes"]),
        "sha256": str(row["sha256"]),
        "created_at": str(row["created_at"]),
        "can_preview_inline": is_safe_inline_mime(mime),
    }


def save_attachment_bytes(
    conn: sqlite3.Connection,
    meta_tables: Dict[str, str],
    storage_dir: str,
    owner_table: str,
    record_locator: str,
    field_name: str,
    original_filename: str,
    data: bytes,
    max_bytes: int,
    allow_multiple: bool = True,
    read_only: bool = False,
) -> Dict[str, Any]:
    """Validate, persist to managed disk storage, and record attachment metadata."""
    if read_only:
        raise ReadOnlyError("Cannot upload attachments in read-only mode.")
    status = check_metadata_status(conn, meta_tables)
    if not status.initialized:
        raise ReadOnlyError(
            "Attachments require Fieldbase metadata initialization. "
            "Use the explicit Initialize Metadata action first."
        )

    if not owner_table or not record_locator:
        raise ValidationError("A valid owning table and record are required for attachments.")

    clean_field = "".join(ch for ch in (field_name or "attachments") if ch.isalnum() or ch in ("_", "-"))[:60]
    if not clean_field:
        clean_field = "attachments"

    size_bytes = len(data)
    if size_bytes == 0:
        raise ValidationError("Uploaded file is empty.")
    if size_bytes > max_bytes:
        raise ValidationError(
            "File exceeds the maximum allowed size of %.1f MB."
            % (max_bytes / (1024.0 * 1024.0))
        )

    display_name = sanitize_display_filename(original_filename)
    att_id = uuid.uuid4().hex
    stored_name = build_stored_filename(att_id, display_name)
    mime_type, category = detect_content_type(data[:1024], filename=display_name)
    sha256 = hashlib.sha256(data).hexdigest()
    now = utc_now_iso()

    real_dir = _ensure_storage_dir(storage_dir)
    target_path = resolve_confined_path(real_dir, stored_name)

    old_files_to_remove = []  # type: List[str]
    q_att = quote_ident(meta_tables["attachments"])

    # Write file first with restrictive permissions; clean up if DB transaction fails.
    try:
        fd = os.open(target_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        try:
            os.write(fd, data)
        finally:
            os.close(fd)
    except OSError as exc:
        raise ValidationError("Could not store uploaded file safely: %s" % exc)

    try:
        with transaction(conn):
            if not allow_multiple:
                existing = conn.execute(
                    "SELECT id, stored_filename FROM %s "
                    "WHERE owner_table = ? AND record_locator = ? AND field_name = ?" % q_att,
                    (owner_table, record_locator, clean_field),
                ).fetchall()
                for row in existing:
                    old_files_to_remove.append(str(row["stored_filename"]))
                    conn.execute("DELETE FROM %s WHERE id = ?" % q_att, (str(row["id"]),))

            conn.execute(
                "INSERT INTO %s (id, owner_table, record_locator, field_name, "
                "original_filename, stored_filename, mime_type, category, size_bytes, sha256, created_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)" % q_att,
                (
                    att_id,
                    owner_table,
                    record_locator,
                    clean_field,
                    display_name,
                    stored_name,
                    mime_type,
                    category,
                    size_bytes,
                    sha256,
                    now,
                ),
            )
    except Exception:
        # Remove newly written file if the DB write failed.
        try:
            if os.path.exists(target_path):
                os.remove(target_path)
        except OSError:
            pass
        raise

    # Best-effort cleanup of replaced single-file attachments after commit.
    for old_name in old_files_to_remove:
        try:
            old_path = resolve_confined_path(real_dir, old_name)
            if os.path.isfile(old_path):
                os.remove(old_path)
        except (ValueError, OSError):
            pass

    return {
        "id": att_id,
        "owner_table": owner_table,
        "record_locator": record_locator,
        "field_name": clean_field,
        "original_filename": display_name,
        "stored_filename": stored_name,
        "mime_type": mime_type,
        "category": category,
        "size_bytes": size_bytes,
        "sha256": sha256,
        "created_at": now,
        "can_preview_inline": is_safe_inline_mime(mime_type),
    }


def resolve_attachment_file(
    storage_dir: str,
    attachment: Dict[str, Any],
) -> Tuple[str, str]:
    """Return (confined_path, safe_download_name) for serving an attachment."""
    try:
        file_path = resolve_confined_path(storage_dir, attachment["stored_filename"])
    except ValueError:
        raise NotFoundError("Attachment file path is invalid.")
    if not os.path.isfile(file_path):
        raise NotFoundError("Attachment file is missing from the managed attachments directory.")
    return file_path, sanitize_display_filename(attachment["original_filename"])


def delete_attachment(
    conn: sqlite3.Connection,
    meta_tables: Dict[str, str],
    storage_dir: str,
    attachment_id: str,
    read_only: bool = False,
) -> Dict[str, Any]:
    """Remove attachment metadata and delete its stored file safely."""
    if read_only:
        raise ReadOnlyError("Cannot delete attachments in read-only mode.")
    att = get_attachment(conn, meta_tables, attachment_id)
    q_att = quote_ident(meta_tables["attachments"])
    try:
        with transaction(conn):
            conn.execute("DELETE FROM %s WHERE id = ?" % q_att, (attachment_id,))
    except sqlite3.Error as exc:
        raise translate_sqlite_error(exc, action="deleting attachment metadata")

    try:
        file_path = resolve_confined_path(storage_dir, att["stored_filename"])
        if os.path.isfile(file_path):
            os.remove(file_path)
    except (ValueError, OSError):
        pass
    return att
