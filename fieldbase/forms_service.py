# -*- coding: utf-8 -*-
"""Custom Form Builder service stored in __app_forms."""

import json
import re
import sqlite3
import uuid
from typing import Any, Dict, List, Optional

from fieldbase.config import CONFIG_SCHEMA_VERSION
from fieldbase.db import (
    ColumnInfo,
    NotFoundError,
    ReadOnlyError,
    TableSchema,
    ValidationError,
    transaction,
    translate_sqlite_error,
)
from fieldbase.formulas import FormulaError, validate_formula_syntax
from fieldbase.metadata import check_metadata_status, safe_load_json_config, utc_now_iso
from fieldbase.records import infer_default_editor
from fieldbase.security import quote_ident


EDITOR_CHOICES = [
    ("text", "Single-line text"),
    ("textarea", "Multiline text"),
    ("integer", "Number — Integer"),
    ("real", "Number — Decimal / Currency / %"),
    ("range", "Range slider (min/max/step + exact input)"),
    ("duration", "Duration (stored in seconds, H:M:S display)"),
    ("rating", "Rating (configurable scale, e.g. 1–5)"),
    ("checkbox", "Checkbox / Yes–No (0/1, optional NULL)"),
    ("select", "Single choice selector (dropdown or radio)"),
    ("multiselect", "Multiple choice / tags (JSON array)"),
    ("date", "Date picker (ISO YYYY-MM-DD TEXT)"),
    ("time", "Time picker (ISO HH:MM:SS TEXT)"),
    ("datetime", "Date & time picker (ISO 8601 local/UTC TEXT)"),
    ("month", "Month picker (TEXT)"),
    ("week", "Week picker (TEXT)"),
    ("color", "Color picker (#RRGGBB / #RRGGBBAA TEXT)"),
    ("email", "Email address input"),
    ("url", "URL input (http/https only)"),
    ("tel", "Phone number input (TEXT)"),
    ("address", "Address (multiline or structured JSON)"),
    ("contact", "Contact (manual entry + picker fallback)"),
    ("location", "Location (lat/lng JSON + geolocation)"),
    ("json", "JSON / structured data (validated TEXT)"),
    ("file", "File attachment (managed dir / optional BLOB)"),
    ("camera", "Image (file picker + camera capture)"),
    ("audio", "Audio recording / audio file"),
    ("video", "Video recording / video file"),
    ("signature", "Signature / drawing canvas"),
    ("foreign_key", "Related record (foreign key selector)"),
    ("formula", "Calculated / formula (safe expression)"),
    ("blob", "BLOB download / info (read-only)"),
    ("unknown", "Raw text (unknown declared type)"),
    ("readonly", "Read-only display"),
]

VALID_EDITORS = frozenset(k for k, _ in EDITOR_CHOICES)


def build_default_form_config(table: TableSchema) -> Dict[str, Any]:
    """Generate a sensible default form config from live table schema."""
    fk_map = table.fk_by_column
    fields = []  # type: List[Dict[str, Any]]
    for idx, col in enumerate(table.columns):
        editor = infer_default_editor(col, has_fk=(col.name in fk_map))
        warnings = column_edit_warnings(col, table)
        fields.append({
            "column": col.name,
            "label": col.name.replace("_", " ").replace("-", " ").title(),
            "section": "General",
            "order": idx + 1,
            "editor": editor,
            "help_text": "",
            "required": bool(col.notnull and col.default_value is None and not col.is_auto_pk),
            "readonly": bool(not col.is_writable or col.is_auto_pk),
            "options": {},
            "warnings": warnings,
        })

    return {
        "version": CONFIG_SCHEMA_VERSION,
        "description": "",
        "fields": fields,
        "attachment_fields": [],
    }


def column_edit_warnings(col: ColumnInfo, table: TableSchema) -> List[str]:
    """Explain clearly when a column is generated, PK, hidden, or BLOB."""
    warnings = []  # type: List[str]
    if col.is_generated:
        warnings.append("Generated column (computed by SQLite; not writable).")
    elif col.hidden != 0:
        warnings.append("Hidden column (not directly writable).")
    if col.is_pk:
        if col.is_auto_pk:
            warnings.append("Auto-assigned primary key (leave blank on create).")
        elif table.without_rowid:
            warnings.append("Primary key column in a WITHOUT ROWID table; changing it updates row identity.")
        else:
            warnings.append("Primary key column; must remain unique.")
    if col.affinity == "BLOB":
        warnings.append("SQLite BLOB column: binary bytes are preserved and offered for download, not edited as text.")
    return warnings


def validate_form_config(raw_config: Dict[str, Any], table: TableSchema) -> Dict[str, Any]:
    """Validate and normalize a custom form definition against the target table."""
    if not isinstance(raw_config, dict):
        raise ValidationError("Form configuration must be a JSON object.")

    col_map = table.column_map
    description = str(raw_config.get("description", "") or "").strip()[:400]
    raw_fields = raw_config.get("fields")
    if not isinstance(raw_fields, list):
        raise ValidationError("Form 'fields' must be a list.")

    seen_cols = set()
    fields = []  # type: List[Dict[str, Any]]
    for idx, item in enumerate(raw_fields):
        if not isinstance(item, dict):
            continue
        col_name = str(item.get("column", "")).strip()
        if not col_name or col_name not in col_map or col_name in seen_cols:
            continue
        seen_cols.add(col_name)
        col = col_map[col_name]

        editor = str(item.get("editor", infer_default_editor(col, col_name in table.fk_by_column))).strip()
        if editor not in VALID_EDITORS:
            raise ValidationError("Unsupported editor '%s' for column '%s'." % (editor, col_name))
        if not col.is_writable:
            editor = "readonly"

        label = str(item.get("label", col_name) or col_name).strip()[:100]
        section = str(item.get("section", "General") or "General").strip()[:80]
        help_text = str(item.get("help_text", "") or "").strip()[:300]
        required = bool(item.get("required", False))
        readonly = bool(item.get("readonly", False)) or (not col.is_writable) or (editor in ("readonly", "blob"))

        try:
            order_num = int(item.get("order", idx + 1))
        except (TypeError, ValueError):
            order_num = idx + 1

        if editor == "formula":
            readonly = True

        options = {}  # type: Dict[str, Any]
        raw_opts = item.get("options") if isinstance(item.get("options"), dict) else {}
        if editor in ("text", "textarea"):
            if raw_opts.get("min_length") not in (None, ""):
                try:
                    options["min_length"] = max(0, int(raw_opts["min_length"]))
                except (TypeError, ValueError):
                    raise ValidationError("Invalid min_length for '%s'." % col_name)
            if raw_opts.get("max_length") not in (None, ""):
                try:
                    options["max_length"] = max(1, int(raw_opts["max_length"]))
                except (TypeError, ValueError):
                    raise ValidationError("Invalid max_length for '%s'." % col_name)
            pattern = str(raw_opts.get("pattern", "") or "").strip()
            if pattern:
                try:
                    re.compile(pattern)
                except re.error:
                    raise ValidationError("Invalid regex pattern for '%s'." % col_name)
                options["pattern"] = pattern[:200]
        elif editor in ("integer", "real"):
            fmt = str(raw_opts.get("display_format", "plain") or "plain").strip().lower()
            if fmt not in ("plain", "currency", "percent"):
                fmt = "plain"
            options["display_format"] = fmt
            if fmt == "currency":
                options["currency_symbol"] = str(raw_opts.get("currency_symbol", "$") or "$").strip()[:4]
            if raw_opts.get("min_value") not in (None, ""):
                try:
                    options["min_value"] = float(raw_opts["min_value"])
                except (TypeError, ValueError):
                    raise ValidationError("Invalid min_value for '%s'." % col_name)
            if raw_opts.get("max_value") not in (None, ""):
                try:
                    options["max_value"] = float(raw_opts["max_value"])
                except (TypeError, ValueError):
                    raise ValidationError("Invalid max_value for '%s'." % col_name)
        elif editor == "range":
            try:
                r_min = float(raw_opts.get("min", 0))
                r_max = float(raw_opts.get("max", 100))
                r_step = float(raw_opts.get("step", 1))
            except (TypeError, ValueError):
                raise ValidationError("Range slider settings min/max/step must be numeric for '%s'." % col_name)
            if r_max <= r_min:
                raise ValidationError("Range slider max must be greater than min for '%s'." % col_name)
            if r_step <= 0:
                raise ValidationError("Range slider step must be positive for '%s'." % col_name)
            options["min"] = r_min
            options["max"] = r_max
            options["step"] = r_step
            options["show_value"] = bool(raw_opts.get("show_value", True))
            options["show_number_input"] = bool(raw_opts.get("show_number_input", True))
            unit = str(raw_opts.get("unit", "") or "").strip()[:16]
            if unit:
                options["unit"] = unit
            if raw_opts.get("default_value") not in (None, ""):
                try:
                    options["default_value"] = float(raw_opts["default_value"])
                except (TypeError, ValueError):
                    pass
        elif editor == "rating":
            try:
                rt_min = float(raw_opts.get("min", 1))
                rt_max = float(raw_opts.get("max", 5))
            except (TypeError, ValueError):
                raise ValidationError("Rating scale min/max must be numeric for '%s'." % col_name)
            if rt_max <= rt_min or rt_max > 100:
                raise ValidationError("Rating max must be greater than min and at most 100 for '%s'." % col_name)
            options["min"] = rt_min
            options["max"] = rt_max
            options["allow_half"] = bool(raw_opts.get("allow_half", False))
        elif editor == "checkbox":
            t_val = raw_opts.get("true_value", 1)
            f_val = raw_opts.get("false_value", 0)
            options["true_value"] = t_val
            options["false_value"] = f_val
            options["allow_null"] = bool(raw_opts.get("allow_null", False))
        elif editor in ("select", "multiselect"):
            choices = raw_opts.get("choices", [])
            if isinstance(choices, str):
                choices = [c.strip() for c in choices.split(",") if c.strip()]
            elif isinstance(choices, list):
                choices = [str(c).strip() for c in choices if str(c).strip()]
            else:
                choices = []
            options["choices"] = choices[:100]
            if editor == "select":
                dm = str(raw_opts.get("display_mode", "dropdown") or "dropdown").strip().lower()
                options["display_mode"] = "radio" if dm == "radio" else "dropdown"
        elif editor in ("date", "time", "datetime"):
            default_fmt = "YYYY-MM-DD" if editor == "date" else ("HH:MM:SS" if editor == "time" else "YYYY-MM-DD HH:MM")
            fmt = str(raw_opts.get("format_hint", default_fmt)).strip()
            options["format_hint"] = fmt[:40]
            if editor == "datetime":
                tz_mode = str(raw_opts.get("timezone_mode", "local") or "local").strip().lower()
                options["timezone_mode"] = "utc" if tz_mode == "utc" else "local"
        elif editor == "duration":
            options["unit"] = "seconds"
        elif editor == "color":
            options["allow_alpha"] = bool(raw_opts.get("allow_alpha", False))
        elif editor == "address":
            mode_val = str(raw_opts.get("mode", "multiline") or "multiline").strip().lower()
            options["mode"] = "structured" if mode_val == "structured" else "multiline"
        elif editor in ("file", "camera", "audio", "video", "signature"):
            from fieldbase.table_prefs import parse_mime_types

            options["multiple"] = bool(raw_opts.get("multiple", False))
            storage_mode = str(raw_opts.get("storage_mode", "managed") or "managed").strip().lower()
            options["storage_mode"] = "blob" if storage_mode == "blob" else "managed"
            mimes = parse_mime_types(raw_opts.get("allowed_mime_types", []))
            if mimes:
                options["allowed_mime_types"] = mimes
            raw_exts = raw_opts.get("allowed_extensions", [])
            if isinstance(raw_exts, str):
                raw_exts = [e.strip().lower() for e in raw_exts.split(",") if e.strip()]
            elif isinstance(raw_exts, list):
                raw_exts = [str(e).strip().lower() for e in raw_exts if str(e).strip()]
            else:
                raw_exts = []
            norm_exts = [e if e.startswith(".") else "." + e for e in raw_exts if len(e) <= 12]
            options["allowed_extensions"] = norm_exts[:30]
            raw_mb = raw_opts.get("max_file_size_mb", 25)
            try:
                mb = float(raw_mb)
                options["max_file_size_mb"] = max(0.5, min(500.0, mb))
            except (TypeError, ValueError):
                options["max_file_size_mb"] = 25.0
        elif editor == "formula":
            expr = str(raw_opts.get("expression", "") or "").strip()
            if expr:
                try:
                    validate_formula_syntax(expr)
                except FormulaError as exc:
                    raise ValidationError("Invalid formula for '%s': %s" % (col_name, exc))
            options["expression"] = expr

        fields.append({
            "column": col_name,
            "label": label,
            "section": section,
            "order": order_num,
            "editor": editor,
            "help_text": help_text,
            "required": required,
            "readonly": readonly,
            "options": options,
        })

    fields.sort(key=lambda f: (f["order"], f["column"]))
    for idx, f in enumerate(fields):
        f["order"] = idx + 1

    # Validate attachment virtual fields (application-level feature, not SQLite columns).
    attachment_fields = []  # type: List[Dict[str, Any]]
    raw_att = raw_config.get("attachment_fields", [])
    if isinstance(raw_att, list):
        seen_att = set()
        for item in raw_att[:20]:
            if not isinstance(item, dict):
                continue
            key = str(item.get("name", "")).strip()
            clean_key = "".join(ch for ch in key if ch.isalnum() or ch in ("_", "-"))[:60]
            if not clean_key or clean_key in seen_att:
                continue
            seen_att.add(clean_key)
            attachment_fields.append({
                "name": clean_key,
                "label": str(item.get("label", clean_key)).strip()[:80] or clean_key,
                "section": str(item.get("section", "Attachments")).strip()[:80] or "Attachments",
                "multiple": bool(item.get("multiple", True)),
                "help_text": str(item.get("help_text", "") or "").strip()[:240],
            })

    if not fields and not attachment_fields:
        raise ValidationError("A form must include at least one field.")

    return {
        "version": CONFIG_SCHEMA_VERSION,
        "description": description,
        "fields": fields,
        "attachment_fields": attachment_fields,
    }


def group_form_fields_by_section(
    form_config: Dict[str, Any],
    table: TableSchema,
) -> List[Dict[str, Any]]:
    """Organize form fields into ordered sections with attached schema metadata."""
    col_map = table.column_map
    sections = []  # type: List[Dict[str, Any]]
    section_index = {}  # type: Dict[str, int]

    for field in form_config.get("fields", []):
        col_name = field.get("column", "")
        if col_name not in col_map:
            continue
        col = col_map[col_name]
        sec_name = field.get("section") or "General"
        if sec_name not in section_index:
            section_index[sec_name] = len(sections)
            sections.append({"name": sec_name, "fields": []})
        enriched = dict(field)
        from fieldbase.table_prefs import build_accept_attr
        enriched["accept_attr"] = build_accept_attr(
            str(enriched.get("editor", "") or ""),
            enriched.get("options") if isinstance(enriched.get("options"), dict) else {},
        )
        enriched["column_info"] = col
        enriched["fk_info"] = table.fk_by_column.get(col_name)
        enriched["warnings"] = column_edit_warnings(col, table)
        sections[section_index[sec_name]]["fields"].append(enriched)

    return sections


def list_forms(
    conn: sqlite3.Connection,
    meta_tables: Dict[str, str],
    target_table: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """List saved forms, tolerating malformed JSON configurations safely."""
    status = check_metadata_status(conn, meta_tables)
    if not status.initialized:
        return []

    q_forms = quote_ident(meta_tables["forms"])
    try:
        if target_table:
            rows = conn.execute(
                "SELECT id, name, target_table, config_version, config_json, created_at, updated_at "
                "FROM %s WHERE target_table = ? ORDER BY lower(name), name" % q_forms,
                (target_table,),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT id, name, target_table, config_version, config_json, created_at, updated_at "
                "FROM %s ORDER BY target_table, lower(name), name" % q_forms
            ).fetchall()
    except sqlite3.Error as exc:
        raise translate_sqlite_error(exc, action="listing saved forms")

    forms = []  # type: List[Dict[str, Any]]
    for row in rows:
        cfg, err = safe_load_json_config(row["config_json"])
        forms.append({
            "id": str(row["id"]),
            "name": str(row["name"]),
            "target_table": str(row["target_table"]),
            "config_version": int(row["config_version"]),
            "config": cfg or {"fields": [], "attachment_fields": []},
            "config_error": err,
            "created_at": str(row["created_at"]),
            "updated_at": str(row["updated_at"]),
        })
    return forms


def get_form(
    conn: sqlite3.Connection,
    meta_tables: Dict[str, str],
    form_id: str,
) -> Dict[str, Any]:
    """Retrieve a single form definition by ID."""
    status = check_metadata_status(conn, meta_tables)
    if not status.initialized:
        raise NotFoundError("Saved forms require Fieldbase metadata initialization.")

    q_forms = quote_ident(meta_tables["forms"])
    try:
        row = conn.execute(
            "SELECT id, name, target_table, config_version, config_json, created_at, updated_at "
            "FROM %s WHERE id = ?" % q_forms,
            (form_id,),
        ).fetchone()
    except sqlite3.Error as exc:
        raise translate_sqlite_error(exc, action="loading form")

    if row is None:
        raise NotFoundError("Saved form not found.")

    cfg, err = safe_load_json_config(row["config_json"])
    return {
        "id": str(row["id"]),
        "name": str(row["name"]),
        "target_table": str(row["target_table"]),
        "config_version": int(row["config_version"]),
        "config": cfg or {"fields": [], "attachment_fields": []},
        "config_error": err,
        "created_at": str(row["created_at"]),
        "updated_at": str(row["updated_at"]),
    }


def save_form(
    conn: sqlite3.Connection,
    meta_tables: Dict[str, str],
    name: str,
    table: TableSchema,
    raw_config: Dict[str, Any],
    form_id: Optional[str] = None,
    read_only: bool = False,
) -> str:
    """Create or update a custom form definition in a transaction."""
    if read_only:
        raise ReadOnlyError("Cannot save forms in read-only mode.")
    status = check_metadata_status(conn, meta_tables)
    if not status.initialized:
        raise ReadOnlyError(
            "Initialize Fieldbase metadata tables before saving custom forms."
        )

    clean_name = (name or "").strip()
    if not clean_name:
        raise ValidationError("Form name is required.", field_errors={"name": "Enter a name for this form."})
    if len(clean_name) > 100:
        raise ValidationError("Form name must be 100 characters or fewer.")

    cfg = validate_form_config(raw_config, table)
    payload = json.dumps(cfg, sort_keys=True)
    now = utc_now_iso()
    q_forms = quote_ident(meta_tables["forms"])

    try:
        with transaction(conn):
            if form_id:
                cursor = conn.execute(
                    "UPDATE %s SET name = ?, config_version = ?, config_json = ?, updated_at = ? "
                    "WHERE id = ? AND target_table = ?" % q_forms,
                    (clean_name, CONFIG_SCHEMA_VERSION, payload, now, form_id, table.name),
                )
                if cursor.rowcount == 0:
                    raise NotFoundError("Saved form not found for this table.")
                return form_id
            new_id = uuid.uuid4().hex
            conn.execute(
                "INSERT INTO %s (id, name, target_table, config_version, config_json, created_at, updated_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?)" % q_forms,
                (new_id, clean_name, table.name, CONFIG_SCHEMA_VERSION, payload, now, now),
            )
            return new_id
    except (NotFoundError, ValidationError, ReadOnlyError):
        raise
    except sqlite3.Error as exc:
        raise translate_sqlite_error(exc, action="saving form")


def rename_form(
    conn: sqlite3.Connection,
    meta_tables: Dict[str, str],
    form_id: str,
    new_name: str,
    read_only: bool = False,
) -> None:
    if read_only:
        raise ReadOnlyError("Cannot rename forms in read-only mode.")
    clean_name = (new_name or "").strip()
    if not clean_name:
        raise ValidationError("Form name cannot be empty.")
    q_forms = quote_ident(meta_tables["forms"])
    try:
        with transaction(conn):
            cursor = conn.execute(
                "UPDATE %s SET name = ?, updated_at = ? WHERE id = ?" % q_forms,
                (clean_name[:100], utc_now_iso(), form_id),
            )
            if cursor.rowcount == 0:
                raise NotFoundError("Saved form not found.")
    except (NotFoundError, ValidationError, ReadOnlyError):
        raise
    except sqlite3.Error as exc:
        raise translate_sqlite_error(exc, action="renaming form")


def duplicate_form(
    conn: sqlite3.Connection,
    meta_tables: Dict[str, str],
    form_id: str,
    read_only: bool = False,
) -> str:
    if read_only:
        raise ReadOnlyError("Cannot duplicate forms in read-only mode.")
    existing = get_form(conn, meta_tables, form_id)
    new_id = uuid.uuid4().hex
    now = utc_now_iso()
    copy_name = ("%s (Copy)" % existing["name"])[:100]
    q_forms = quote_ident(meta_tables["forms"])
    payload = json.dumps(existing["config"] or {}, sort_keys=True)
    try:
        with transaction(conn):
            conn.execute(
                "INSERT INTO %s (id, name, target_table, config_version, config_json, created_at, updated_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?)" % q_forms,
                (new_id, copy_name, existing["target_table"], existing["config_version"], payload, now, now),
            )
            return new_id
    except sqlite3.Error as exc:
        raise translate_sqlite_error(exc, action="duplicating form")


def delete_form(
    conn: sqlite3.Connection,
    meta_tables: Dict[str, str],
    form_id: str,
    read_only: bool = False,
) -> None:
    if read_only:
        raise ReadOnlyError("Cannot delete forms in read-only mode.")
    q_forms = quote_ident(meta_tables["forms"])
    try:
        with transaction(conn):
            cursor = conn.execute("DELETE FROM %s WHERE id = ?" % q_forms, (form_id,))
            if cursor.rowcount == 0:
                raise NotFoundError("Saved form not found.")
    except (NotFoundError, ReadOnlyError):
        raise
    except sqlite3.Error as exc:
        raise translate_sqlite_error(exc, action="deleting form")
