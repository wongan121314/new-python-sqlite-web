# -*- coding: utf-8 -*-
"""CSV import/export (formula-safe), JSON export, and BLOB-safe serialization."""

import base64
import csv
import io
import json
import sqlite3
from typing import Any, Dict, List, Optional, Sequence, Tuple

from fieldbase.db import (
    ReadOnlyError,
    TableSchema,
    ValidationError,
    transaction,
    translate_sqlite_error,
)
from fieldbase.security import escape_csv_cell, quote_ident


SUPPORTED_ENCODINGS = ("utf-8-sig", "utf-8", "latin-1", "cp1252")
SUPPORTED_DELIMITERS = (",", ";", "\t", "|")


def parse_csv_preview(
    raw_bytes: bytes,
    encoding: str = "utf-8-sig",
    delimiter: str = ",",
    has_header: bool = True,
    preview_limit: int = 12,
) -> Tuple[List[str], List[List[str]], int]:
    """Decode CSV bytes safely and return (headers, preview_rows, total_data_rows)."""
    if encoding not in SUPPORTED_ENCODINGS:
        raise ValidationError("Unsupported CSV encoding: %s" % encoding)
    if delimiter not in SUPPORTED_DELIMITERS:
        raise ValidationError("Unsupported CSV delimiter.")

    try:
        text = raw_bytes.decode(encoding)
    except UnicodeDecodeError:
        raise ValidationError(
            "Could not decode CSV using '%s'. Try selecting utf-8-sig, latin-1, or cp1252."
            % encoding
        )

    stream = io.StringIO(text, newline="")
    reader = csv.reader(stream, delimiter=delimiter)
    all_rows = []  # type: List[List[str]]
    for row in reader:
        all_rows.append(row)

    if not all_rows:
        return [], [], 0

    if has_header:
        headers = [str(cell).strip() or ("column_%d" % (i + 1)) for i, cell in enumerate(all_rows[0])]
        data_rows = all_rows[1:]
    else:
        max_cols = max(len(r) for r in all_rows)
        headers = ["column_%d" % (i + 1) for i in range(max_cols)]
        data_rows = all_rows

    return headers, data_rows[:preview_limit], len(data_rows)


def _coerce_import_value(raw_val: str, affinity: str) -> Any:
    if raw_val == "":
        return None
    if affinity == "INTEGER":
        try:
            return int(raw_val.strip())
        except ValueError:
            raise ValueError("Expected an integer, got %r." % raw_val[:40])
    if affinity == "REAL":
        try:
            num = float(raw_val.strip())
            if num != num or num in (float("inf"), float("-inf")):
                raise ValueError("Non-finite number.")
            return num
        except ValueError:
            raise ValueError("Expected a decimal number, got %r." % raw_val[:40])
    if affinity == "NUMERIC":
        stripped = raw_val.strip()
        try:
            if "." in stripped or "e" in stripped.lower():
                return float(stripped)
            return int(stripped)
        except ValueError:
            return raw_val
    return raw_val


def validate_and_import_csv(
    conn: sqlite3.Connection,
    table: TableSchema,
    raw_bytes: bytes,
    column_mapping: Dict[int, str],
    encoding: str = "utf-8-sig",
    delimiter: str = ",",
    has_header: bool = True,
    dry_run: bool = False,
    read_only: bool = False,
) -> Dict[str, Any]:
    """Validate mapped CSV rows and optionally insert them inside one transaction.

    CSV cell contents are bound strictly as SQL parameters and NEVER executed as SQL.
    If any row fails validation or insertion, the transaction rolls back completely.
    """
    if not dry_run and read_only:
        raise ReadOnlyError("Cannot import CSV records while in read-only mode.")
    if not dry_run and not table.can_insert:
        raise ReadOnlyError("Cannot import records into '%s'." % table.name)
    if encoding not in SUPPORTED_ENCODINGS:
        raise ValidationError("Unsupported CSV encoding: %s" % encoding)
    if delimiter not in SUPPORTED_DELIMITERS:
        raise ValidationError("Unsupported CSV delimiter.")

    col_map = table.column_map
    clean_mapping = {}  # type: Dict[int, str]
    for csv_idx, target_col in column_mapping.items():
        if not target_col:
            continue
        if target_col not in col_map:
            raise ValidationError("Invalid destination column: '%s'." % target_col)
        col = col_map[target_col]
        if not col.is_writable:
            raise ValidationError("Column '%s' is generated or hidden and cannot be imported." % target_col)
        if col.affinity == "BLOB":
            raise ValidationError("BLOB column '%s' cannot be populated from CSV text." % target_col)
        clean_mapping[int(csv_idx)] = target_col

    if not clean_mapping:
        raise ValidationError("Map at least one CSV column to a table column before importing.")

    # Reject duplicate mappings to the same target column.
    mapped_targets = list(clean_mapping.values())
    if len(mapped_targets) != len(set(mapped_targets)):
        raise ValidationError("Each target table column can only be mapped once.")

    try:
        text = raw_bytes.decode(encoding)
    except UnicodeDecodeError:
        raise ValidationError("Could not decode CSV file with encoding '%s'." % encoding)

    reader = csv.reader(io.StringIO(text, newline=""), delimiter=delimiter)
    raw_rows = list(reader)
    start_row_num = 2 if has_header else 1
    data_rows = raw_rows[1:] if has_header else raw_rows

    if not data_rows:
        return {
            "total_rows": 0,
            "valid_rows": 0,
            "inserted_rows": 0,
            "errors": [],
            "dry_run": dry_run,
        }

    # Check required NOT NULL columns without defaults are either mapped or auto PK.
    required_missing = []  # type: List[str]
    for col in table.columns:
        if col.notnull and col.default_value is None and not col.is_auto_pk and col.is_writable:
            if col.name not in clean_mapping.values():
                required_missing.append(col.name)
    if required_missing:
        raise ValidationError(
            "Required column(s) without defaults are not mapped: %s"
            % ", ".join(required_missing)
        )

    errors = []  # type: List[Dict[str, Any]]
    prepared_rows = []  # type: List[Tuple[int, List[Any]]]
    ordered_csv_indices = sorted(clean_mapping.keys())
    target_cols = [clean_mapping[i] for i in ordered_csv_indices]

    for offset, row in enumerate(data_rows):
        row_num = start_row_num + offset
        values = []  # type: List[Any]
        row_has_error = False
        for csv_idx in ordered_csv_indices:
            target_col = clean_mapping[csv_idx]
            col_info = col_map[target_col]
            raw_cell = row[csv_idx] if csv_idx < len(row) else ""
            if raw_cell == "" and col_info.notnull and col_info.default_value is None and not col_info.is_auto_pk:
                errors.append({
                    "row": row_num,
                    "column": target_col,
                    "message": "Required column cannot be empty.",
                })
                row_has_error = True
                continue
            try:
                coerced = _coerce_import_value(raw_cell, col_info.affinity)
                values.append(coerced)
            except ValueError as exc:
                errors.append({
                    "row": row_num,
                    "column": target_col,
                    "message": str(exc),
                })
                row_has_error = True
        if not row_has_error:
            prepared_rows.append((row_num, values))

    inserted = 0
    if not dry_run and not errors:
        q_table = quote_ident(table.name)
        q_cols = ", ".join(quote_ident(c) for c in target_cols)
        placeholders = ", ".join(["?"] * len(target_cols))
        sql = "INSERT INTO %s (%s) VALUES (%s)" % (q_table, q_cols, placeholders)
        current_row_num = start_row_num
        try:
            with transaction(conn):
                for row_num, values in prepared_rows:
                    current_row_num = row_num
                    conn.execute(sql, values)
                    inserted += 1
        except sqlite3.Error as exc:
            friendly = translate_sqlite_error(exc, action="importing CSV row %d" % current_row_num)
            errors.append({
                "row": current_row_num,
                "column": "*",
                "message": friendly.user_message + " (Entire import was rolled back.)",
            })
            inserted = 0

    return {
        "total_rows": len(data_rows),
        "valid_rows": len(prepared_rows),
        "inserted_rows": inserted,
        "errors": errors[:200],
        "error_count": len(errors),
        "dry_run": dry_run,
    }


def export_rows_to_csv(
    columns: Sequence[str],
    rows: Sequence[Dict[str, Any]],
    protect_formulas: bool = True,
) -> str:
    """Serialize rows to CSV with spreadsheet formula-injection protection.

    Any string starting with '=', '+', '-', '@', tab, or carriage return is
    prefixed with a single quote (') when protect_formulas is True.
    """
    buf = io.StringIO()
    writer = csv.writer(buf, lineterminator="\r\n")
    writer.writerow([escape_csv_cell(str(c), protect_formulas=protect_formulas) for c in columns])

    for row in rows:
        out_row = []  # type: List[str]
        for col in columns:
            val = row.get(col)
            if val is None:
                out_row.append("")
            elif isinstance(val, (bytes, bytearray, memoryview)):
                out_row.append("[BLOB: %d bytes]" % len(bytes(val)))
            else:
                out_row.append(escape_csv_cell(str(val), protect_formulas=protect_formulas))
        writer.writerow(out_row)

    return buf.getvalue()


def export_rows_to_json(
    table_name: str,
    columns: Sequence[str],
    rows: Sequence[Dict[str, Any]],
    include_blob_base64: bool = False,
) -> str:
    """Serialize records cleanly to JSON, representing BLOBs safely."""
    serialized = []  # type: List[Dict[str, Any]]
    for row in rows:
        item = {}  # type: Dict[str, Any]
        for col in columns:
            val = row.get(col)
            if isinstance(val, (bytes, bytearray, memoryview)):
                raw = bytes(val)
                desc = {"__sqlite_type__": "BLOB", "size_bytes": len(raw)}  # type: Dict[str, Any]
                if include_blob_base64 and len(raw) <= 1024 * 1024:
                    desc["base64"] = base64.b64encode(raw).decode("ascii")
                item[col] = desc
            else:
                item[col] = val
        serialized.append(item)

    envelope = {
        "format": "fieldbase_export",
        "version": 1,
        "table": table_name,
        "columns": list(columns),
        "record_count": len(serialized),
        "note": "Exports database records only. Uploaded attachment files reside in <database>_attachments/ and must be backed up separately.",
        "records": serialized,
    }
    return json.dumps(envelope, indent=2, ensure_ascii=False)


def _extract_json_records(raw_bytes: bytes) -> List[Dict[str, Any]]:
    try:
        text = raw_bytes.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise ValidationError("JSON import file must be UTF-8 encoded.")
    try:
        payload = json.loads(text)
    except ValueError as exc:
        raise ValidationError("Invalid JSON file: %s" % exc)

    if isinstance(payload, dict) and isinstance(payload.get("records"), list):
        records = payload["records"]
    elif isinstance(payload, list):
        records = payload
    else:
        raise ValidationError(
            "JSON file must contain an array of objects ([{...}, ...]) or a Fieldbase export object with a 'records' array."
        )

    cleaned = []  # type: List[Dict[str, Any]]
    for idx, item in enumerate(records, start=1):
        if not isinstance(item, dict):
            raise ValidationError("Record #%d in JSON file is not a JSON object." % idx)
        cleaned.append(item)
    return cleaned


def parse_json_preview(
    raw_bytes: bytes,
    preview_limit: int = 12,
) -> Tuple[List[str], List[Dict[str, Any]], int]:
    """Parse JSON bytes and return (detected_keys, preview_records, total_count)."""
    records = _extract_json_records(raw_bytes)
    keys = []  # type: List[str]
    seen = set()
    for rec in records[:200]:
        for k in rec.keys():
            ks = str(k)
            if ks not in seen:
                seen.add(ks)
                keys.append(ks)
    return keys, records[:preview_limit], len(records)


def validate_and_import_json(
    conn: sqlite3.Connection,
    table: TableSchema,
    raw_bytes: bytes,
    column_mapping: Dict[str, str],
    dry_run: bool = False,
    read_only: bool = False,
) -> Dict[str, Any]:
    """Validate mapped JSON records and insert inside a single transaction."""
    if not dry_run and read_only:
        raise ReadOnlyError("Cannot import JSON records while in read-only mode.")
    if not dry_run and not table.can_insert:
        raise ReadOnlyError("Cannot import records into '%s'." % table.name)

    records = _extract_json_records(raw_bytes)
    col_map = table.column_map
    clean_mapping = {}  # type: Dict[str, str]
    for src_key, target_col in column_mapping.items():
        target_col = (target_col or "").strip()
        if not target_col:
            continue
        col_info = col_map.get(target_col)
        if col_info is None:
            raise ValidationError("Mapped target column '%s' does not exist." % target_col)
        if not col_info.is_writable:
            raise ValidationError("Column '%s' is generated or read-only and cannot be imported." % target_col)
        if col_info.affinity == "BLOB":
            raise ValidationError("Column '%s' is BLOB and cannot be imported via JSON text mapping." % target_col)
        if target_col in clean_mapping.values():
            raise ValidationError("Column '%s' is mapped more than once." % target_col)
        clean_mapping[str(src_key)] = target_col

    if not clean_mapping:
        raise ValidationError("Map at least one JSON field to a table column before importing.")

    src_keys = list(clean_mapping.keys())
    target_cols = [clean_mapping[k] for k in src_keys]
    errors = []  # type: List[Dict[str, Any]]
    prepared_rows = []  # type: List[Tuple[int, List[Any]]]

    for row_num, rec in enumerate(records, start=1):
        values = []  # type: List[Any]
        row_has_error = False
        for src_key, target_col in zip(src_keys, target_cols):
            col_info = col_map[target_col]
            raw_val = rec.get(src_key)
            if raw_val is None or raw_val == "":
                if col_info.notnull and col_info.default_value is None and not col_info.is_auto_pk:
                    errors.append({
                        "row": row_num,
                        "column": target_col,
                        "message": "Required column cannot be empty/NULL.",
                    })
                    row_has_error = True
                    continue
                values.append(None)
                continue
            if isinstance(raw_val, (dict, list)):
                if "__sqlite_type__" in raw_val and raw_val.get("__sqlite_type__") == "BLOB":
                    values.append(None)
                    continue
                values.append(json.dumps(raw_val, ensure_ascii=False))
                continue
            try:
                coerced = _coerce_import_value(str(raw_val), col_info.affinity)
                values.append(coerced)
            except ValueError as exc:
                errors.append({"row": row_num, "column": target_col, "message": str(exc)})
                row_has_error = True
        if not row_has_error:
            prepared_rows.append((row_num, values))

    inserted = 0
    if not dry_run and not errors:
        q_table = quote_ident(table.name)
        q_cols = ", ".join(quote_ident(c) for c in target_cols)
        placeholders = ", ".join(["?"] * len(target_cols))
        sql = "INSERT INTO %s (%s) VALUES (%s)" % (q_table, q_cols, placeholders)
        current_row_num = 1
        try:
            with transaction(conn):
                for row_num, values in prepared_rows:
                    current_row_num = row_num
                    conn.execute(sql, values)
                    inserted += 1
        except sqlite3.Error as exc:
            friendly = translate_sqlite_error(exc, action="importing JSON row %d" % current_row_num)
            errors.append({
                "row": current_row_num,
                "column": "*",
                "message": friendly.user_message + " (Entire import was rolled back.)",
            })
            inserted = 0

    return {
        "total_rows": len(records),
        "valid_rows": len(prepared_rows),
        "inserted_rows": inserted,
        "errors": errors[:200],
        "error_count": len(errors),
        "dry_run": dry_run,
    }
