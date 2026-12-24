# -*- coding: utf-8 -*-
"""Explicit opt-in initialization and collision checks for Fieldbase metadata tables."""

import dataclasses
import datetime
import json
import sqlite3
from typing import Any, Dict, List, Optional, Tuple

from fieldbase.config import APP_VERSION, CONFIG_SCHEMA_VERSION, DEFAULT_METADATA_TABLES
from fieldbase.db import ReadOnlyError, transaction, translate_sqlite_error
from fieldbase.security import quote_ident


EXPECTED_COLUMNS = {
    "meta": ("key", "value", "updated_at"),
    "views": ("id", "name", "target_table", "config_version", "config_json", "created_at", "updated_at"),
    "forms": ("id", "name", "target_table", "config_version", "config_json", "created_at", "updated_at"),
    "attachments": (
        "id",
        "owner_table",
        "record_locator",
        "field_name",
        "original_filename",
        "stored_filename",
        "mime_type",
        "category",
        "size_bytes",
        "sha256",
        "created_at",
    ),
}


@dataclasses.dataclass
class MetadataStatus:
    """Current initialization state of Fieldbase metadata tables."""

    initialized: bool
    partially_initialized: bool
    existing_tables: List[str]
    missing_tables: List[str]
    collisions: List[Dict[str, Any]]
    schema_version: Optional[int]
    table_names: Dict[str, str]

    @property
    def has_collisions(self) -> bool:
        return bool(self.collisions)


def utc_now_iso() -> str:
    """Return an ISO-8601 UTC timestamp string compatible with Python 3.8."""
    return datetime.datetime.utcnow().replace(microsecond=0).isoformat() + "Z"


def build_metadata_ddl(table_names: Optional[Dict[str, str]] = None) -> List[Tuple[str, str, str]]:
    """Return list of (role, table_name, CREATE TABLE SQL) for explicit display & execution."""
    names = table_names or DEFAULT_METADATA_TABLES
    q_meta = quote_ident(names["meta"])
    q_views = quote_ident(names["views"])
    q_forms = quote_ident(names["forms"])
    q_att = quote_ident(names["attachments"])

    return [
        (
            "meta",
            names["meta"],
            (
                "CREATE TABLE %s (\n"
                "    key TEXT PRIMARY KEY,\n"
                "    value TEXT NOT NULL,\n"
                "    updated_at TEXT NOT NULL\n"
                ")" % q_meta
            ),
        ),
        (
            "views",
            names["views"],
            (
                "CREATE TABLE %s (\n"
                "    id TEXT PRIMARY KEY,\n"
                "    name TEXT NOT NULL,\n"
                "    target_table TEXT NOT NULL,\n"
                "    config_version INTEGER NOT NULL DEFAULT %d,\n"
                "    config_json TEXT NOT NULL,\n"
                "    created_at TEXT NOT NULL,\n"
                "    updated_at TEXT NOT NULL\n"
                ")" % (q_views, CONFIG_SCHEMA_VERSION)
            ),
        ),
        (
            "forms",
            names["forms"],
            (
                "CREATE TABLE %s (\n"
                "    id TEXT PRIMARY KEY,\n"
                "    name TEXT NOT NULL,\n"
                "    target_table TEXT NOT NULL,\n"
                "    config_version INTEGER NOT NULL DEFAULT %d,\n"
                "    config_json TEXT NOT NULL,\n"
                "    created_at TEXT NOT NULL,\n"
                "    updated_at TEXT NOT NULL\n"
                ")" % (q_forms, CONFIG_SCHEMA_VERSION)
            ),
        ),
        (
            "attachments",
            names["attachments"],
            (
                "CREATE TABLE %s (\n"
                "    id TEXT PRIMARY KEY,\n"
                "    owner_table TEXT NOT NULL,\n"
                "    record_locator TEXT NOT NULL,\n"
                "    field_name TEXT NOT NULL,\n"
                "    original_filename TEXT NOT NULL,\n"
                "    stored_filename TEXT NOT NULL,\n"
                "    mime_type TEXT NOT NULL,\n"
                "    category TEXT NOT NULL,\n"
                "    size_bytes INTEGER NOT NULL,\n"
                "    sha256 TEXT NOT NULL,\n"
                "    created_at TEXT NOT NULL\n"
                ")" % q_att
            ),
        ),
    ]


def _get_table_columns(conn: sqlite3.Connection, table_name: str) -> List[str]:
    rows = conn.execute("PRAGMA table_info(%s)" % quote_ident(table_name)).fetchall()
    return [str(row["name"]) for row in rows]


def check_metadata_status(
    conn: sqlite3.Connection,
    table_names: Optional[Dict[str, str]] = None,
) -> MetadataStatus:
    """Inspect metadata tables without creating or altering anything."""
    names = table_names or DEFAULT_METADATA_TABLES
    existing_objects = {}  # type: Dict[str, str]
    try:
        rows = conn.execute(
            "SELECT name, type FROM sqlite_master WHERE type IN ('table', 'view')"
        ).fetchall()
        for row in rows:
            existing_objects[str(row["name"])] = str(row["type"])
    except sqlite3.Error as exc:
        raise translate_sqlite_error(exc, action="checking metadata status")

    existing_tables = []  # type: List[str]
    missing_tables = []  # type: List[str]
    collisions = []  # type: List[Dict[str, Any]]
    schema_version = None  # type: Optional[int]

    for role in ("meta", "views", "forms", "attachments"):
        tname = names[role]
        if tname not in existing_objects:
            missing_tables.append(tname)
            continue

        obj_type = existing_objects[tname]
        if obj_type != "table":
            collisions.append({
                "role": role,
                "table_name": tname,
                "reason": "An existing SQLite %s already uses this name." % obj_type,
                "columns": [],
            })
            continue

        cols = _get_table_columns(conn, tname)
        expected = set(EXPECTED_COLUMNS[role])
        if not expected.issubset(set(cols)):
            collisions.append({
                "role": role,
                "table_name": tname,
                "reason": (
                    "An existing table already uses this name with different columns "
                    "(found: %s; expected: %s)."
                    % (", ".join(cols) or "none", ", ".join(EXPECTED_COLUMNS[role]))
                ),
                "columns": cols,
            })
        else:
            existing_tables.append(tname)

    if names["meta"] in existing_tables:
        try:
            row = conn.execute(
                "SELECT value FROM %s WHERE key = ?" % quote_ident(names["meta"]),
                ("schema_version",),
            ).fetchone()
            if row is not None:
                schema_version = int(row["value"])
        except (sqlite3.Error, ValueError):
            schema_version = None

    initialized = (len(missing_tables) == 0 and len(collisions) == 0)
    partially = (len(existing_tables) > 0 and not initialized)
    return MetadataStatus(
        initialized=initialized,
        partially_initialized=partially,
        existing_tables=existing_tables,
        missing_tables=missing_tables,
        collisions=collisions,
        schema_version=schema_version,
        table_names=dict(names),
    )


def initialize_metadata(
    conn: sqlite3.Connection,
    table_names: Optional[Dict[str, str]] = None,
    read_only: bool = False,
) -> MetadataStatus:
    """Explicitly create missing Fieldbase metadata tables inside a transaction.

    Refuses to proceed if any table name collides with a non-Fieldbase table/view.
    Never overwrites or drops existing tables.
    """
    if read_only:
        raise ReadOnlyError(
            "Cannot initialize Fieldbase metadata tables while in read-only mode."
        )

    names = table_names or DEFAULT_METADATA_TABLES
    status = check_metadata_status(conn, names)
    if status.has_collisions:
        collision_names = ", ".join(c["table_name"] for c in status.collisions)
        raise ReadOnlyError(
            "Metadata initialization aborted to avoid overwriting existing database objects: %s. "
            "Configure alternate names under 'metadata_tables' in a JSON config file."
            % collision_names
        )

    if status.initialized:
        return status

    ddl_items = build_metadata_ddl(names)
    now = utc_now_iso()
    try:
        with transaction(conn):
            for _, tname, ddl in ddl_items:
                if tname in status.missing_tables:
                    conn.execute(ddl)
            # Ensure metadata marker rows exist.
            q_meta = quote_ident(names["meta"])
            conn.execute(
                "INSERT OR REPLACE INTO %s (key, value, updated_at) VALUES (?, ?, ?)" % q_meta,
                ("schema_version", str(CONFIG_SCHEMA_VERSION), now),
            )
            conn.execute(
                "INSERT OR IGNORE INTO %s (key, value, updated_at) VALUES (?, ?, ?)" % q_meta,
                ("created_by", "Fieldbase %s" % APP_VERSION, now),
            )
            conn.execute(
                "INSERT OR IGNORE INTO %s (key, value, updated_at) VALUES (?, ?, ?)" % q_meta,
                ("initialized_at", now, now),
            )
    except sqlite3.Error as exc:
        raise translate_sqlite_error(exc, action="initializing metadata tables")

    return check_metadata_status(conn, names)


def safe_load_json_config(raw_json: str, expected_version: int = CONFIG_SCHEMA_VERSION) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
    """Safely parse versioned JSON configuration without crashing on corrupt data."""
    if not raw_json or not isinstance(raw_json, str):
        return None, "Stored configuration is empty."
    try:
        parsed = json.loads(raw_json)
    except ValueError:
        return None, "Stored configuration is malformed JSON and could not be loaded."
    if not isinstance(parsed, dict):
        return None, "Stored configuration must be a JSON object."
    version = parsed.get("version", expected_version)
    if not isinstance(version, int) or version > expected_version:
        return (
            None,
            "Configuration version %r is newer than supported version %d."
            % (version, expected_version),
        )
    return parsed, None
