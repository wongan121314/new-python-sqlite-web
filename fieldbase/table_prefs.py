# -*- coding: utf-8 -*-
"""Per-table column field options & deletion-lock preferences.

Persistence strategy:
- Never modifies SQLite schema or creates files at startup / while browsing.
- Uses __app_meta (key 'table_prefs') when App Metadata is initialized.
- Falls back to a sibling JSON file '<db_stem>_field_options.json' only when the
  user explicitly saves column options (range min/max/step/unit, single/multi
  choice options, file MIME types) or toggles a table deletion lock before
  initializing App Metadata.
"""

import json
import os
import re
import sqlite3
from typing import Any, Dict, List, Optional, Set

from fieldbase.db import ReadOnlyError, ValidationError, transaction
from fieldbase.metadata import check_metadata_status, utc_now_iso
from fieldbase.security import quote_ident


META_KEY_PREFS = "table_prefs"
_SAFE_MIME_RE = re.compile(r"^[a-z0-9][a-z0-9!#$&^_.+-]*/(\*|[a-z0-9][a-z0-9!#$&^_.+-]*)$")


def resolve_prefs_path(db_path: str) -> str:
    base_dir = os.path.dirname(os.path.abspath(db_path))
    stem = os.path.splitext(os.path.basename(db_path))[0] or "fieldbase"
    return os.path.join(base_dir, "%s_field_options.json" % stem)


def parse_mime_types(raw_mimes: Any) -> List[str]:
    """Validate and normalize a comma-separated string or list of MIME types."""
    if isinstance(raw_mimes, str):
        items = [m.strip().lower() for m in raw_mimes.split(",") if m.strip()]
    elif isinstance(raw_mimes, list):
        items = [str(m).strip().lower() for m in raw_mimes if str(m).strip()]
    else:
        return []
    out = []  # type: List[str]
    seen = set()  # type: Set[str]
    for item in items:
        if item == "*/*":
            val = item
        elif _SAFE_MIME_RE.match(item):
            val = item
        else:
            continue
        if val not in seen:
            seen.add(val)
            out.append(val)
        if len(out) >= 40:
            break
    return out


def parse_choices(raw_choices: Any) -> List[str]:
    if isinstance(raw_choices, str):
        items = [c.strip() for c in raw_choices.split(",") if c.strip()]
    elif isinstance(raw_choices, list):
        items = [str(c).strip() for c in raw_choices if str(c).strip()]
    else:
        return []
    out = []  # type: List[str]
    seen = set()  # type: Set[str]
    for c in items:
        if c not in seen:
            seen.add(c)
            out.append(c)
        if len(out) >= 100:
            break
    return out


def normalize_column_options(editor: str, raw_opts: Dict[str, Any]) -> Dict[str, Any]:
    """Normalize per-column UI options for range, select, multiselect, and media/file."""
    opts = {}  # type: Dict[str, Any]
    if not isinstance(raw_opts, dict):
        return opts

    if editor == "range":
        try:
            r_min = float(raw_opts.get("min", 0))
            r_max = float(raw_opts.get("max", 100))
            r_step = float(raw_opts.get("step", 1))
        except (TypeError, ValueError):
            raise ValidationError("Range min, max, and step/stage must be valid numbers.")
        if r_max <= r_min:
            raise ValidationError("Range max must be greater than min.")
        if r_step <= 0:
            raise ValidationError("Range step/stage must be greater than 0.")
        opts["min"] = int(r_min) if r_min.is_integer() else r_min
        opts["max"] = int(r_max) if r_max.is_integer() else r_max
        opts["step"] = int(r_step) if r_step.is_integer() else r_step
        unit = str(raw_opts.get("unit", "") or "").strip()[:16]
        if unit:
            opts["unit"] = unit
        if raw_opts.get("default_value") not in (None, ""):
            try:
                dv = float(raw_opts["default_value"])
                opts["default_value"] = int(dv) if dv.is_integer() else dv
            except (TypeError, ValueError):
                pass
        opts["show_value"] = bool(raw_opts.get("show_value", True))
        opts["show_number_input"] = bool(raw_opts.get("show_number_input", True))
        return opts

    if editor in ("select", "multiselect"):
        opts["choices"] = parse_choices(raw_opts.get("choices", []))
        if editor == "select":
            dm = str(raw_opts.get("display_mode", "dropdown") or "dropdown").strip().lower()
            opts["display_mode"] = "radio" if dm == "radio" else "dropdown"
        return opts

    if editor in ("file", "camera", "audio", "video", "signature"):
        mimes = parse_mime_types(raw_opts.get("allowed_mime_types", []))
        if mimes:
            opts["allowed_mime_types"] = mimes
        raw_exts = raw_opts.get("allowed_extensions", [])
        if isinstance(raw_exts, str):
            raw_exts = [e.strip().lower() for e in raw_exts.split(",") if e.strip()]
        elif isinstance(raw_exts, list):
            raw_exts = [str(e).strip().lower() for e in raw_exts if str(e).strip()]
        else:
            raw_exts = []
        norm_exts = [e if e.startswith(".") else "." + e for e in raw_exts if len(e) <= 12]
        if norm_exts:
            opts["allowed_extensions"] = norm_exts[:30]
        opts["multiple"] = bool(raw_opts.get("multiple", False))
        storage_mode = str(raw_opts.get("storage_mode", "managed") or "managed").strip().lower()
        opts["storage_mode"] = "blob" if storage_mode == "blob" else "managed"
        try:
            mb = float(raw_opts.get("max_file_size_mb", 25))
            opts["max_file_size_mb"] = max(0.5, min(500.0, mb))
        except (TypeError, ValueError):
            opts["max_file_size_mb"] = 25.0
        return opts

    return opts


def build_accept_attr(editor: str, options: Optional[Dict[str, Any]]) -> str:
    """Build a safe HTML file input accept attribute from MIME types and extensions."""
    parts = []  # type: List[str]
    if isinstance(options, dict):
        for m in parse_mime_types(options.get("allowed_mime_types", [])):
            parts.append(m)
        raw_exts = options.get("allowed_extensions", [])
        if isinstance(raw_exts, list):
            for ext in raw_exts:
                clean = str(ext).strip().lower()
                if clean and clean.startswith(".") and len(clean) <= 12:
                    parts.append(clean)
    if parts:
        return ",".join(parts)
    if editor in ("camera", "signature"):
        return "image/*"
    if editor == "audio":
        return "audio/*"
    if editor == "video":
        return "video/*"
    return "*/*"


def _empty_prefs() -> Dict[str, Any]:
    return {"field_options": {}, "locked_tables": []}


def _read_sidecar(path: str) -> Dict[str, Any]:
    if not path or not os.path.exists(path):
        return _empty_prefs()
    try:
        with open(path, "r", encoding="utf-8") as fh:
            data = json.load(fh)
        if not isinstance(data, dict):
            return _empty_prefs()
        return {
            "field_options": data.get("field_options") if isinstance(data.get("field_options"), dict) else {},
            "locked_tables": [str(x) for x in (data.get("locked_tables") or []) if isinstance(x, str)],
        }
    except (OSError, ValueError):
        return _empty_prefs()


def _write_sidecar(path: str, prefs: Dict[str, Any]) -> None:
    tmp_path = path + ".tmp"
    with open(tmp_path, "w", encoding="utf-8") as fh:
        json.dump(prefs, fh, indent=2, sort_keys=True)
    os.replace(tmp_path, path)


def load_table_prefs(
    conn: sqlite3.Connection,
    meta_tables: Dict[str, str],
    db_path: str = "",
) -> Dict[str, Any]:
    """Load preferences from __app_meta when initialized, else sidecar JSON."""
    status = check_metadata_status(conn, meta_tables)
    if status.initialized:
        q_meta = quote_ident(meta_tables["meta"])
        row = conn.execute("SELECT value FROM %s WHERE key = ?" % q_meta, (META_KEY_PREFS,)).fetchone()
        if row and row[0]:
            try:
                parsed = json.loads(row[0])
                if isinstance(parsed, dict):
                    return {
                        "field_options": parsed.get("field_options") if isinstance(parsed.get("field_options"), dict) else {},
                        "locked_tables": [str(x) for x in (parsed.get("locked_tables") or []) if isinstance(x, str)],
                    }
            except ValueError:
                pass
    if db_path:
        return _read_sidecar(resolve_prefs_path(db_path))
    return _empty_prefs()


def save_table_prefs(
    conn: sqlite3.Connection,
    meta_tables: Dict[str, str],
    prefs: Dict[str, Any],
    db_path: str = "",
    read_only: bool = False,
) -> None:
    if read_only:
        raise ReadOnlyError("Cannot save table preferences in read-only mode.")
    payload = {
        "field_options": prefs.get("field_options") if isinstance(prefs.get("field_options"), dict) else {},
        "locked_tables": sorted(list(set(str(x) for x in (prefs.get("locked_tables") or [])))),
    }
    status = check_metadata_status(conn, meta_tables)
    if status.initialized:
        q_meta = quote_ident(meta_tables["meta"])
        with transaction(conn):
            conn.execute(
                "INSERT INTO %s (key, value, updated_at) VALUES (?, ?, ?) "
                "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at"
                % q_meta,
                (META_KEY_PREFS, json.dumps(payload), utc_now_iso()),
            )
    elif db_path:
        _write_sidecar(resolve_prefs_path(db_path), payload)


def get_table_field_options(
    conn: sqlite3.Connection,
    meta_tables: Dict[str, str],
    table_name: str,
    db_path: str = "",
) -> Dict[str, Dict[str, Any]]:
    prefs = load_table_prefs(conn, meta_tables, db_path=db_path)
    tbl_opts = prefs["field_options"].get(table_name)
    return tbl_opts if isinstance(tbl_opts, dict) else {}


def set_column_field_options(
    conn: sqlite3.Connection,
    meta_tables: Dict[str, str],
    table_name: str,
    column_name: str,
    editor: str,
    raw_options: Dict[str, Any],
    db_path: str = "",
    read_only: bool = False,
) -> Dict[str, Any]:
    opts = normalize_column_options(editor, raw_options)
    prefs = load_table_prefs(conn, meta_tables, db_path=db_path)
    tbl_opts = dict(prefs["field_options"].get(table_name) or {})
    if opts:
        tbl_opts[column_name] = opts
    else:
        tbl_opts.pop(column_name, None)
    prefs["field_options"][table_name] = tbl_opts
    save_table_prefs(conn, meta_tables, prefs, db_path=db_path, read_only=read_only)
    return opts


def get_locked_tables(
    conn: sqlite3.Connection,
    meta_tables: Dict[str, str],
    db_path: str = "",
) -> Set[str]:
    prefs = load_table_prefs(conn, meta_tables, db_path=db_path)
    return set(prefs.get("locked_tables") or [])


def set_table_deletion_lock(
    conn: sqlite3.Connection,
    meta_tables: Dict[str, str],
    table_name: str,
    locked: bool,
    db_path: str = "",
    read_only: bool = False,
) -> bool:
    if read_only:
        raise ReadOnlyError("Cannot modify deletion locks in read-only mode.")
    prefs = load_table_prefs(conn, meta_tables, db_path=db_path)
    lock_set = set(prefs.get("locked_tables") or [])
    if locked:
        lock_set.add(table_name)
    else:
        lock_set.discard(table_name)
    prefs["locked_tables"] = sorted(list(lock_set))
    save_table_prefs(conn, meta_tables, prefs, db_path=db_path, read_only=read_only)
    return locked


def migrate_table_renamed(
    conn: sqlite3.Connection,
    meta_tables: Dict[str, str],
    old_name: str,
    new_name: str,
    db_path: str = "",
    read_only: bool = False,
) -> None:
    if read_only or old_name == new_name:
        return
    prefs = load_table_prefs(conn, meta_tables, db_path=db_path)
    changed = False
    if old_name in prefs["field_options"]:
        prefs["field_options"][new_name] = prefs["field_options"].pop(old_name)
        changed = True
    lock_set = set(prefs.get("locked_tables") or [])
    if old_name in lock_set:
        lock_set.discard(old_name)
        lock_set.add(new_name)
        prefs["locked_tables"] = sorted(list(lock_set))
        changed = True
    if changed:
        save_table_prefs(conn, meta_tables, prefs, db_path=db_path, read_only=read_only)


def migrate_table_deleted(
    conn: sqlite3.Connection,
    meta_tables: Dict[str, str],
    table_name: str,
    db_path: str = "",
    read_only: bool = False,
) -> None:
    if read_only:
        return
    prefs = load_table_prefs(conn, meta_tables, db_path=db_path)
    changed = False
    if table_name in prefs["field_options"]:
        prefs["field_options"].pop(table_name, None)
        changed = True
    lock_set = set(prefs.get("locked_tables") or [])
    if table_name in lock_set:
        lock_set.discard(table_name)
        prefs["locked_tables"] = sorted(list(lock_set))
        changed = True
    if changed:
        save_table_prefs(conn, meta_tables, prefs, db_path=db_path, read_only=read_only)


def migrate_column_renamed(
    conn: sqlite3.Connection,
    meta_tables: Dict[str, str],
    table_name: str,
    old_col: str,
    new_col: str,
    db_path: str = "",
    read_only: bool = False,
) -> None:
    if read_only or old_col == new_col:
        return
    prefs = load_table_prefs(conn, meta_tables, db_path=db_path)
    tbl_opts = prefs["field_options"].get(table_name)
    if isinstance(tbl_opts, dict) and old_col in tbl_opts:
        tbl_opts[new_col] = tbl_opts.pop(old_col)
        save_table_prefs(conn, meta_tables, prefs, db_path=db_path, read_only=read_only)


def migrate_column_dropped(
    conn: sqlite3.Connection,
    meta_tables: Dict[str, str],
    table_name: str,
    col_name: str,
    db_path: str = "",
    read_only: bool = False,
) -> None:
    if read_only:
        return
    prefs = load_table_prefs(conn, meta_tables, db_path=db_path)
    tbl_opts = prefs["field_options"].get(table_name)
    if isinstance(tbl_opts, dict) and col_name in tbl_opts:
        tbl_opts.pop(col_name, None)
        save_table_prefs(conn, meta_tables, prefs, db_path=db_path, read_only=read_only)
