# -*- coding: utf-8 -*-
"""Validated record CRUD operations with transactions, BLOB safety, and row identity handling."""

import json
import re
import sqlite3
from typing import Any, Dict, List, Optional, Sequence, Tuple

from fieldbase.db import (
    ColumnInfo,
    DatabaseSchema,
    NotFoundError,
    ReadOnlyError,
    TableSchema,
    ValidationError,
    storage_class_of,
    transaction,
    translate_sqlite_error,
)
from fieldbase.security import quote_ident


def encode_row_locator(table: TableSchema, row: Dict[str, Any], rowid: Optional[int] = None) -> str:
    """Encode a row's primary key or rowid into a compact JSON string for URL params."""
    if table.pk_columns:
        pk_map = {}  # type: Dict[str, Any]
        for col in table.pk_columns:
            val = row.get(col.name)
            if isinstance(val, (bytes, bytearray, memoryview)):
                return ""
            pk_map[col.name] = val
        return json.dumps({"mode": "pk", "values": pk_map}, separators=(",", ":"))
    if table.has_rowid and rowid is not None:
        return json.dumps({"mode": "rowid", "value": int(rowid)}, separators=(",", ":"))
    return ""


def decode_row_locator(locator_str: str, table: TableSchema) -> Tuple[str, List[Any], str]:
    """Validate a URL row locator and return (where_sql, params, mode)."""
    if not locator_str:
        raise ValidationError("Missing record identifier.")
    try:
        payload = json.loads(locator_str)
    except ValueError:
        raise ValidationError("Invalid record identifier format.")
    if not isinstance(payload, dict):
        raise ValidationError("Invalid record identifier format.")

    mode = payload.get("mode")
    if mode == "pk":
        if not table.pk_columns:
            raise ValidationError("This table does not have a primary key.")
        values = payload.get("values")
        if not isinstance(values, dict):
            raise ValidationError("Invalid primary key payload.")
        parts = []  # type: List[str]
        params = []  # type: List[Any]
        for col in table.pk_columns:
            if col.name not in values:
                raise ValidationError("Missing primary key column '%s'." % col.name)
            val = values[col.name]
            if val is None:
                parts.append("%s IS NULL" % quote_ident(col.name))
            else:
                parts.append("%s = ?" % quote_ident(col.name))
                params.append(val)
        return " AND ".join(parts), params, "pk"

    if mode == "rowid":
        if not table.has_rowid or table.without_rowid:
            raise ValidationError("This table does not support rowid addressing.")
        raw_rowid = payload.get("value")
        if not isinstance(raw_rowid, int) or isinstance(raw_rowid, bool):
            raise ValidationError("Invalid rowid value.")
        return "rowid = ?", [raw_rowid], "rowid"

    raise ValidationError("Unsupported record identifier mode.")


def infer_default_editor(column: ColumnInfo, has_fk: bool = False) -> str:
    """Suggest a sensible form editor from declared type and column name hints.

    SQLite has no native boolean, date, image, or audio types. These suggestions
    are purely UI editor hints; stored values are preserved faithfully.
    """
    if not column.is_writable:
        return "readonly"
    if has_fk:
        return "foreign_key"

    declared = (column.declared_type or "").upper()
    name_lower = column.name.lower()

    if "BLOB" in declared or "BINARY" in declared or "BYTEA" in declared:
        return "blob"
    if "DURATION" in declared or name_lower in ("duration", "duration_sec", "duration_seconds"):
        return "duration"
    if "RATING" in declared or name_lower in ("rating", "stars", "score_rating"):
        return "rating"
    if "RANGE" in declared or "SLIDER" in declared:
        return "range"
    if "MULTISELECT" in declared or name_lower in ("tags", "labels", "categories"):
        return "multiselect"
    if any(tok in declared for tok in ("SINGLE_CHOICE", "SELECT", "CHOICE", "ENUM")):
        return "select"
    if "BOOL" in declared or name_lower.startswith("is_") or name_lower.startswith("has_"):
        return "checkbox"
    if "INT" in declared:
        return "integer"
    if any(tok in declared for tok in ("REAL", "FLOA", "DOUB", "NUM", "DEC", "CURR")):
        return "real"
    if "SIGNATURE" in declared or "DRAWING" in declared or "signature" in name_lower:
        return "signature"
    if "COLOR" in declared or "COLOUR" in declared or name_lower in ("color", "colour", "hex_color", "accent"):
        return "color"
    if "LOCATION" in declared or "GPS" in declared or name_lower in ("location", "coordinates", "latlng"):
        return "location"
    if "CONTACT" in declared or name_lower == "contact":
        return "contact"
    if "ADDRESS" in declared or "address" in name_lower:
        return "address"
    if "JSON" in declared or name_lower.endswith("_json") or name_lower == "metadata":
        return "json"
    if "FORMULA" in declared:
        return "formula"
    if "AUDIO" in declared or name_lower in ("audio", "voice_note", "recording"):
        return "audio"
    if "VIDEO" in declared or name_lower in ("video", "clip"):
        return "video"
    if "IMAGE" in declared or "PHOTO" in declared or name_lower in ("photo", "camera", "snapshot"):
        return "camera"
    if "FILE" in declared or name_lower.endswith("_file") or name_lower == "attachment":
        return "file"
    if "EMAIL" in declared or "email" in name_lower:
        return "email"
    if "URL" in declared or name_lower in ("url", "website", "link", "href"):
        return "url"
    if "PHONE" in declared or name_lower in ("phone", "tel", "mobile"):
        return "tel"
    if "TIME" in declared and "DATE" not in declared and "STAMP" not in declared:
        return "time"
    if "DATETIME" in declared or "TIMESTAMP" in declared or name_lower.endswith("_at"):
        return "datetime"
    if "DATE" in declared or name_lower.endswith("_date") or name_lower.endswith("_on"):
        return "date"
    if "MONTH" in declared:
        return "month"
    if "WEEK" in declared:
        return "week"
    if any(tok in name_lower for tok in ("notes", "details", "description", "body", "comment", "message", "bio", "payload")):
        return "textarea"
    if declared and not any(tok in declared for tok in ("TEXT", "CHAR", "CLOB")):
        return "unknown"
    return "text"


def coerce_field_input(
    raw_value: Optional[str],
    column: ColumnInfo,
    editor: str,
    set_null: bool = False,
    required: bool = False,
    editor_options: Optional[Dict[str, Any]] = None,
) -> Any:
    """Validate and convert a submitted form value while respecting SQLite semantics."""
    opts = editor_options or {}
    if set_null:
        if column.notnull or required:
            raise ValidationError(
                "Field '%s' is required and cannot be set to NULL." % column.name,
                field_errors={column.name: "This field is required."},
            )
        return None

    value = "" if raw_value is None else raw_value

    if editor == "checkbox":
        true_val = opts.get("true_value", 1)
        false_val = opts.get("false_value", 0)
        allow_null = bool(opts.get("allow_null", False))
        if isinstance(value, str):
            lowered = value.strip().lower()
            if allow_null and lowered in ("", "null", "unknown", "none"):
                return None
            if lowered in ("1", "true", "on", "yes", str(true_val).lower()):
                return true_val
            if lowered in ("0", "false", "off", "no", "", str(false_val).lower()):
                return false_val
        return true_val if value else false_val

    stripped = value.strip()
    if stripped == "":
        if required or (column.notnull and column.default_value is None and not column.is_auto_pk):
            raise ValidationError(
                "Field '%s' is required." % column.name,
                field_errors={column.name: "This field is required."},
            )
        if column.affinity in ("INTEGER", "REAL", "NUMERIC", "BLOB"):
            return None
        return "" if column.notnull else None

    if editor in ("text", "textarea"):
        min_len = opts.get("min_length")
        max_len = opts.get("max_length")
        pattern = opts.get("pattern")
        if isinstance(min_len, int) and len(value) < min_len:
            raise ValidationError(
                "Field '%s' is too short." % column.name,
                field_errors={column.name: "Must be at least %d characters." % min_len},
            )
        if isinstance(max_len, int) and len(value) > max_len:
            raise ValidationError(
                "Field '%s' is too long." % column.name,
                field_errors={column.name: "Must be at most %d characters." % max_len},
            )
        if isinstance(pattern, str) and pattern:
            try:
                if not re.search(pattern, value):
                    raise ValidationError(
                        "Field '%s' does not match required format." % column.name,
                        field_errors={column.name: "Value does not match the required pattern."},
                    )
            except re.error:
                pass
        return value

    if editor == "integer":
        try:
            int_val = int(stripped)
        except ValueError:
            raise ValidationError(
                "Field '%s' must be a whole number." % column.name,
                field_errors={column.name: "Enter a valid integer value."},
            )
        min_v = opts.get("min_value")
        max_v = opts.get("max_value")
        if min_v is not None and int_val < float(min_v):
            raise ValidationError(
                "Field '%s' is below minimum." % column.name,
                field_errors={column.name: "Value must be at least %s." % min_v},
            )
        if max_v is not None and int_val > float(max_v):
            raise ValidationError(
                "Field '%s' exceeds maximum." % column.name,
                field_errors={column.name: "Value must be at most %s." % max_v},
            )
        return int_val

    if editor == "real":
        try:
            num = float(stripped)
            if num != num or num in (float("inf"), float("-inf")):
                raise ValueError("Non-finite float")
        except ValueError:
            raise ValidationError(
                "Field '%s' must be a valid number." % column.name,
                field_errors={column.name: "Enter a valid numeric value."},
            )
        min_v = opts.get("min_value")
        max_v = opts.get("max_value")
        if min_v is not None and num < float(min_v):
            raise ValidationError(
                "Field '%s' is below minimum." % column.name,
                field_errors={column.name: "Value must be at least %s." % min_v},
            )
        if max_v is not None and num > float(max_v):
            raise ValidationError(
                "Field '%s' exceeds maximum." % column.name,
                field_errors={column.name: "Value must be at most %s." % max_v},
            )
        return num

    if editor in ("range", "rating"):
        try:
            num = float(stripped)
            if num != num or num in (float("inf"), float("-inf")):
                raise ValueError("Non-finite float")
        except ValueError:
            raise ValidationError(
                "Field '%s' must be a valid number." % column.name,
                field_errors={column.name: "Enter a valid numeric value."},
            )
        bound_min = opts.get("min", 1 if editor == "rating" else 0)
        bound_max = opts.get("max", 5 if editor == "rating" else 100)
        if bound_min is not None and num < float(bound_min):
            raise ValidationError(
                "Field '%s' is below minimum." % column.name,
                field_errors={column.name: "Value must be at least %s." % bound_min},
            )
        if bound_max is not None and num > float(bound_max):
            raise ValidationError(
                "Field '%s' exceeds maximum." % column.name,
                field_errors={column.name: "Value must be at most %s." % bound_max},
            )
        if column.affinity == "INTEGER" and num.is_integer():
            return int(num)
        return num

    if editor == "duration":
        if ":" in stripped:
            parts = stripped.split(":")
            if len(parts) not in (2, 3):
                raise ValidationError(
                    "Invalid duration format for '%s'." % column.name,
                    field_errors={column.name: "Use seconds or HH:MM:SS / MM:SS."},
                )
            try:
                nums = [int(p.strip()) for p in parts]
            except ValueError:
                raise ValidationError(
                    "Invalid duration format for '%s'." % column.name,
                    field_errors={column.name: "Duration components must be whole numbers."},
                )
            if any(n < 0 for n in nums):
                raise ValidationError(
                    "Duration cannot be negative.",
                    field_errors={column.name: "Enter a non-negative duration."},
                )
            if len(nums) == 2:
                return nums[0] * 60 + nums[1]
            return nums[0] * 3600 + nums[1] * 60 + nums[2]
        try:
            secs = int(stripped)
        except ValueError:
            raise ValidationError(
                "Field '%s' must be integer seconds or HH:MM:SS." % column.name,
                field_errors={column.name: "Enter seconds or HH:MM:SS."},
            )
        if secs < 0:
            raise ValidationError(
                "Duration cannot be negative.",
                field_errors={column.name: "Enter a non-negative duration."},
            )
        return secs

    if editor == "color":
        allow_alpha = bool(opts.get("allow_alpha", False))
        valid_len = (7, 9) if allow_alpha else (7,)
        if len(stripped) not in valid_len or not stripped.startswith("#") or not all(
            ch in "0123456789abcdefABCDEF" for ch in stripped[1:]
        ):
            hint = "#RRGGBB or #RRGGBBAA" if allow_alpha else "#RRGGBB"
            raise ValidationError(
                "Field '%s' must be a hex color (%s)." % (column.name, hint),
                field_errors={column.name: "Choose a valid %s hex color." % hint},
            )
        return stripped.lower()

    if editor == "url":
        lower_url = stripped.lower()
        if not (lower_url.startswith("http://") or lower_url.startswith("https://")):
            raise ValidationError(
                "Field '%s' must start with http:// or https://." % column.name,
                field_errors={column.name: "URLs must use http:// or https://."},
            )
        return stripped

    if editor == "email":
        if "@" not in stripped or "." not in stripped.split("@")[-1]:
            raise ValidationError(
                "Field '%s' must be a valid email address." % column.name,
                field_errors={column.name: "Enter a valid email address."},
            )
        return stripped

    if editor == "multiselect":
        items = []  # type: List[str]
        if stripped.startswith("["):
            try:
                parsed = json.loads(stripped)
                if not isinstance(parsed, list):
                    raise ValueError("Not a JSON array")
                items = [str(x).strip() for x in parsed if str(x).strip()]
            except ValueError:
                raise ValidationError(
                    "Field '%s' must be a valid JSON array." % column.name,
                    field_errors={column.name: "Enter a valid JSON array of choices."},
                )
        else:
            items = [x.strip() for x in stripped.split(",") if x.strip()]
        return json.dumps(items)

    if editor == "json":
        try:
            parsed = json.loads(stripped)
        except ValueError:
            raise ValidationError(
                "Field '%s' must contain valid JSON." % column.name,
                field_errors={column.name: "Enter valid JSON data."},
            )
        return json.dumps(parsed, sort_keys=True)

    if editor == "contact":
        try:
            parsed = json.loads(stripped)
            if not isinstance(parsed, dict):
                raise ValueError("Must be object")
        except ValueError:
            raise ValidationError(
                "Field '%s' must be a JSON contact object." % column.name,
                field_errors={column.name: "Contact must be a JSON object."},
            )
        return json.dumps(parsed, sort_keys=True)

    if editor == "location":
        try:
            parsed = json.loads(stripped)
            if not isinstance(parsed, dict):
                raise ValueError("Must be object")
            lat = float(parsed["latitude"])
            lng = float(parsed["longitude"])
            if not (-90.0 <= lat <= 90.0) or not (-180.0 <= lng <= 180.0):
                raise ValueError("Out of bounds")
        except (ValueError, KeyError, TypeError):
            raise ValidationError(
                "Field '%s' must contain valid latitude (-90..90) and longitude (-180..180)." % column.name,
                field_errors={column.name: "Provide valid latitude and longitude values."},
            )
        return json.dumps(parsed, sort_keys=True)

    if editor == "select":
        allowed = opts.get("choices")
        if isinstance(allowed, list) and allowed:
            allowed_strs = [str(item) for item in allowed]
            if value not in allowed_strs:
                raise ValidationError(
                    "Invalid choice for '%s'." % column.name,
                    field_errors={column.name: "Select one of the configured options."},
                )
        return value

    if editor == "foreign_key" and column.affinity == "INTEGER":
        try:
            return int(stripped)
        except ValueError:
            return value

    return value


def get_record(
    conn: sqlite3.Connection,
    table: TableSchema,
    locator_str: str,
) -> Tuple[Dict[str, Any], Dict[str, str], Optional[int]]:
    """Fetch a single record by verified PK or rowid locator."""
    where_sql, params, mode = decode_row_locator(locator_str, table)
    include_rowid = table.kind == "table" and table.has_rowid and not table.without_rowid
    select_parts = [quote_ident(c.name) for c in table.columns]
    if include_rowid:
        select_parts.append("rowid AS __fb_rowid")

    sql = "SELECT %s FROM %s WHERE %s LIMIT 1" % (
        ", ".join(select_parts),
        quote_ident(table.name),
        where_sql,
    )
    try:
        row = conn.execute(sql, params).fetchone()
    except sqlite3.Error as exc:
        raise translate_sqlite_error(exc, action="reading record")

    if row is None:
        raise NotFoundError("The requested record could not be found.")

    record = {}  # type: Dict[str, Any]
    types = {}  # type: Dict[str, str]
    for col in table.columns:
        val = row[col.name]
        record[col.name] = val
        types[col.name] = storage_class_of(val)
    rowid_val = int(row["__fb_rowid"]) if include_rowid and "__fb_rowid" in row.keys() else None
    return record, types, rowid_val


def insert_record(
    conn: sqlite3.Connection,
    table: TableSchema,
    values: Dict[str, Any],
    read_only: bool = False,
) -> Optional[int]:
    """Insert a single validated record inside a transaction."""
    if read_only:
        raise ReadOnlyError("Cannot create records while Fieldbase is in read-only mode.")
    if not table.can_insert:
        raise ReadOnlyError("Cannot insert records into '%s'." % table.name)

    col_map = table.column_map
    insert_cols = []  # type: List[str]
    insert_vals = []  # type: List[Any]
    for col_name, val in values.items():
        if col_name not in col_map:
            raise ValidationError("Unknown column: '%s'." % col_name)
        col = col_map[col_name]
        if not col.is_writable:
            continue
        insert_cols.append(quote_ident(col_name))
        insert_vals.append(val)

    try:
        with transaction(conn):
            if insert_cols:
                placeholders = ", ".join(["?"] * len(insert_cols))
                sql = "INSERT INTO %s (%s) VALUES (%s)" % (
                    quote_ident(table.name),
                    ", ".join(insert_cols),
                    placeholders,
                )
                cursor = conn.execute(sql, insert_vals)
            else:
                sql = "INSERT INTO %s DEFAULT VALUES" % quote_ident(table.name)
                cursor = conn.execute(sql)
            return cursor.lastrowid if table.has_rowid and not table.without_rowid else None
    except sqlite3.Error as exc:
        raise translate_sqlite_error(exc, action="creating record in '%s'" % table.name)


def update_record(
    conn: sqlite3.Connection,
    table: TableSchema,
    locator_str: str,
    updates: Dict[str, Any],
    read_only: bool = False,
) -> int:
    """Update only the explicitly submitted fields of a record inside a transaction.

    Fields omitted from `updates` are intentionally left untouched in SQLite so
    partial form submissions never wipe unchanged columns or BLOB data.
    """
    if read_only:
        raise ReadOnlyError("Cannot update records while Fieldbase is in read-only mode.")
    if table.kind != "table" or table.is_internal or table.is_metadata:
        raise ReadOnlyError("Records in '%s' cannot be edited directly." % table.name)
    if not table.can_address_rows:
        raise ReadOnlyError(
            "Reliable row editing is unavailable because '%s' has neither a primary key nor a rowid."
            % table.name
        )

    where_sql, where_params, _ = decode_row_locator(locator_str, table)
    col_map = table.column_map

    set_parts = []  # type: List[str]
    set_vals = []  # type: List[Any]
    for col_name, val in updates.items():
        if col_name not in col_map:
            raise ValidationError("Unknown column: '%s'." % col_name)
        col = col_map[col_name]
        if not col.is_writable:
            continue
        set_parts.append("%s = ?" % quote_ident(col_name))
        set_vals.append(val)

    if not set_parts:
        return 0

    sql = "UPDATE %s SET %s WHERE %s" % (
        quote_ident(table.name),
        ", ".join(set_parts),
        where_sql,
    )
    try:
        with transaction(conn):
            cursor = conn.execute(sql, set_vals + where_params)
            if cursor.rowcount == 0:
                raise NotFoundError("No matching record found to update.")
            return int(cursor.rowcount)
    except (NotFoundError, ValidationError, ReadOnlyError):
        raise
    except sqlite3.Error as exc:
        raise translate_sqlite_error(exc, action="updating record in '%s'" % table.name)


def delete_record(
    conn: sqlite3.Connection,
    table: TableSchema,
    locator_str: str,
    read_only: bool = False,
) -> int:
    """Delete a single record by verified PK or rowid inside a transaction."""
    if read_only:
        raise ReadOnlyError("Cannot delete records while Fieldbase is in read-only mode.")
    if table.kind != "table" or table.is_internal or table.is_metadata:
        raise ReadOnlyError("Records in '%s' cannot be deleted directly." % table.name)
    if not table.can_address_rows:
        raise ReadOnlyError(
            "Reliable row deletion is unavailable because '%s' has neither a primary key nor a rowid."
            % table.name
        )

    where_sql, where_params, _ = decode_row_locator(locator_str, table)
    sql = "DELETE FROM %s WHERE %s" % (quote_ident(table.name), where_sql)
    try:
        with transaction(conn):
            cursor = conn.execute(sql, where_params)
            if cursor.rowcount == 0:
                raise NotFoundError("No matching record found to delete.")
            return int(cursor.rowcount)
    except (NotFoundError, ValidationError, ReadOnlyError):
        raise
    except sqlite3.Error as exc:
        raise translate_sqlite_error(exc, action="deleting record in '%s'" % table.name)


def validate_submission_against_fields(
    table: TableSchema,
    form_fields: Sequence[Dict[str, Any]],
    submitted_values: Dict[str, str],
    submitted_nulls: Sequence[str],
    submitted_present: Optional[Sequence[str]] = None,
    is_edit: bool = False,
) -> Tuple[Dict[str, Any], Dict[str, str]]:
    """Validate submitted form inputs server-side against form config and SQLite schema.

    When `is_edit` is True and `submitted_present` is provided, any field omitted
    from `submitted_present` is skipped so existing database values are preserved.
    """
    col_map = table.column_map
    null_set = set(submitted_nulls or ())
    present_set = set(submitted_present) if submitted_present is not None else None

    cleaned = {}  # type: Dict[str, Any]
    errors = {}  # type: Dict[str, str]

    for field_cfg in form_fields:
        col_name = field_cfg.get("column", "")
        if not col_name or col_name not in col_map:
            continue
        col = col_map[col_name]
        editor = field_cfg.get("editor", infer_default_editor(col))
        if not col.is_writable or field_cfg.get("readonly") or editor in ("readonly", "blob", "formula"):
            continue
        # If editing and the field wasn't present in the submitted form, preserve existing DB value.
        if is_edit and present_set is not None and col_name not in present_set:
            continue

        raw_val = submitted_values.get(col_name)
        set_null = col_name in null_set
        is_required = bool(field_cfg.get("required"))
        opts = field_cfg.get("options") if isinstance(field_cfg.get("options"), dict) else {}

        # Leave auto-generated PK blank on insert so SQLite assigns it.
        if not is_edit and col.is_auto_pk and (raw_val is None or raw_val.strip() == ""):
            continue

        try:
            coerced = coerce_field_input(
                raw_val,
                col,
                editor=editor,
                set_null=set_null,
                required=is_required,
                editor_options=opts,
            )
            cleaned[col_name] = coerced
        except ValidationError as exc:
            if exc.field_errors:
                errors.update(exc.field_errors)
            else:
                errors[col_name] = exc.user_message

    return cleaned, errors
