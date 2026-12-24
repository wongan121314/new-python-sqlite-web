# -*- coding: utf-8 -*-
"""Advanced SQL workspace, safety classifier, SQL dump export, and activity log."""

import json
import re
import sqlite3
from typing import Any, Dict, List, Optional, Sequence, Tuple

from fieldbase.db import (
    DatabaseSchema,
    FieldbaseError,
    ReadOnlyError,
    ValidationError,
    transaction,
    translate_sqlite_error,
)
from fieldbase.metadata import check_metadata_status, utc_now_iso
from fieldbase.security import quote_ident


_COMMENT_LINE_RE = re.compile(r"--[^\n]*")
_COMMENT_BLOCK_RE = re.compile(r"/\*.*?\*/", re.DOTALL)
_BLOCKED_KEYWORDS_RE = re.compile(
    r"\b(ATTACH|DETACH|LOAD_EXTENSION)\b",
    re.IGNORECASE,
)
_SQLITE_INTERNAL_WRITE_RE = re.compile(
    r"\b(INSERT|UPDATE|DELETE|ALTER|DROP|REPLACE)\b.*\bsqlite_\w+",
    re.IGNORECASE | re.DOTALL,
)
_MUTATION_KEYWORDS_RE = re.compile(
    r"^\s*(INSERT|UPDATE|DELETE|REPLACE|CREATE|ALTER|DROP|VACUUM|REINDEX|ANALYZE)\b",
    re.IGNORECASE,
)
_READ_KEYWORDS_RE = re.compile(
    r"^\s*(SELECT|WITH|EXPLAIN|VALUES|PRAGMA)\b",
    re.IGNORECASE,
)

MAX_SQL_LENGTH = 20000
DEFAULT_ROW_LIMIT = 100
MAX_ROW_LIMIT = 1000
MAX_ACTIVITY_ENTRIES = 200
META_KEY_ACTIVITY = "sql_activity_log"


def _strip_comments(sql: str) -> str:
    no_block = _COMMENT_BLOCK_RE.sub(" ", sql)
    no_line = _COMMENT_LINE_RE.sub(" ", no_block)
    return no_line.strip()


def classify_sql(raw_sql: str) -> Dict[str, Any]:
    """Classify a SQL statement as 'read', 'mutation', or 'blocked'.

    Rejects empty input, multi-statement batches, ATTACH/DETACH/LOAD_EXTENSION,
    and writes targeting SQLite internal tables.
    """
    sql = (raw_sql or "").strip()
    if not sql:
        return {"kind": "blocked", "reason": "Enter a SQL statement first.", "sql": ""}
    if len(sql) > MAX_SQL_LENGTH:
        return {
            "kind": "blocked",
            "reason": "SQL statement exceeds the %d character safety limit." % MAX_SQL_LENGTH,
            "sql": sql,
        }

    stripped = _strip_comments(sql)
    # Remove single trailing semicolon for single-statement check.
    body = stripped[:-1].strip() if stripped.endswith(";") else stripped
    if not body:
        return {"kind": "blocked", "reason": "SQL statement is empty after removing comments.", "sql": sql}

    # Block multiple statements outside string literals.
    in_single = False
    in_double = False
    for ch in body:
        if ch == "'" and not in_double:
            in_single = not in_single
        elif ch == '"' and not in_single:
            in_double = not in_double
        elif ch == ";" and not in_single and not in_double:
            return {
                "kind": "blocked",
                "reason": "Only one SQL statement may be executed at a time.",
                "sql": sql,
            }

    if _BLOCKED_KEYWORDS_RE.search(body):
        return {
            "kind": "blocked",
            "reason": "ATTACH, DETACH, and LOAD_EXTENSION are blocked for security.",
            "sql": sql,
        }

    if _SQLITE_INTERNAL_WRITE_RE.search(body):
        return {
            "kind": "blocked",
            "reason": "Modifying SQLite internal tables (sqlite_*) is prohibited.",
            "sql": sql,
        }

    # PRAGMA with assignment '=' changes database settings; treat as mutation.
    if re.match(r"^\s*PRAGMA\b", body, re.IGNORECASE) and "=" in body:
        return {
            "kind": "mutation",
            "reason": "PRAGMA assignment changes SQLite settings or database behavior.",
            "sql": body,
        }

    if _MUTATION_KEYWORDS_RE.match(body):
        return {
            "kind": "mutation",
            "reason": "This query may modify data or database schema.",
            "sql": body,
        }

    if _READ_KEYWORDS_RE.match(body):
        return {
            "kind": "read",
            "reason": "Read-only query.",
            "sql": body,
        }

    return {
        "kind": "blocked",
        "reason": "Unsupported SQL statement type. Start with SELECT, WITH, EXPLAIN, PRAGMA, INSERT, UPDATE, DELETE, CREATE, ALTER, or DROP.",
        "sql": body,
    }


def execute_sql_statement(
    conn: sqlite3.Connection,
    raw_sql: str,
    row_limit: int = DEFAULT_ROW_LIMIT,
    confirm_mutation: bool = False,
    read_only: bool = False,
) -> Dict[str, Any]:
    """Execute a single classified SQL statement with safety checks and row limits."""
    limit = max(1, min(int(row_limit or DEFAULT_ROW_LIMIT), MAX_ROW_LIMIT))
    info = classify_sql(raw_sql)
    kind = info["kind"]

    if kind == "blocked":
        raise ValidationError(info["reason"])

    if kind == "mutation":
        if read_only:
            raise ReadOnlyError("Data-changing SQL is disabled in read-only mode.")
        if not confirm_mutation:
            raise ValidationError(
                "Confirmation required: this SQL statement modifies data or schema. "
                "Check the confirmation box before running."
            )
        try:
            with transaction(conn):
                cursor = conn.execute(info["sql"])
                affected = cursor.rowcount if cursor.rowcount is not None and cursor.rowcount >= 0 else 0
            return {
                "kind": "mutation",
                "columns": [],
                "rows": [],
                "row_count": affected,
                "truncated": False,
                "message": "Statement executed successfully (%d row(s) affected)." % affected,
            }
        except sqlite3.Error as exc:
            raise translate_sqlite_error(exc, action="running SQL statement")

    # Read query
    try:
        cursor = conn.execute(info["sql"])
        col_names = [desc[0] for desc in (cursor.description or ())]
        fetched = cursor.fetchmany(limit + 1)
        truncated = len(fetched) > limit
        rows = []  # type: List[List[Any]]
        for row in fetched[:limit]:
            out = []  # type: List[Any]
            for val in row:
                if isinstance(val, (bytes, bytearray, memoryview)):
                    out.append("[BLOB: %d bytes]" % len(bytes(val)))
                else:
                    out.append(val)
            rows.append(out)
        return {
            "kind": "read",
            "columns": col_names,
            "rows": rows,
            "row_count": len(rows),
            "truncated": truncated,
            "message": "Returned %d row(s)%s." % (len(rows), " (limited to %d)" % limit if truncated else ""),
        }
    except sqlite3.Error as exc:
        raise translate_sqlite_error(exc, action="running SQL query")


def _sql_literal(value: Any) -> str:
    if value is None:
        return "NULL"
    if isinstance(value, bool):
        return "1" if value else "0"
    if isinstance(value, (int, float)):
        return str(value)
    if isinstance(value, (bytes, bytearray, memoryview)):
        return "X'%s'" % bytes(value).hex().upper()
    return "'" + str(value).replace("'", "''") + "'"


def export_table_to_sql(
    conn: sqlite3.Connection,
    schema: DatabaseSchema,
    table_names: Sequence[str],
    include_schema: bool = True,
    row_limit: int = MAX_ROW_LIMIT,
) -> str:
    """Generate a clean, portable SQLite SQL export for selected user tables."""
    limit = max(1, min(int(row_limit or MAX_ROW_LIMIT), 50000))
    lines = [
        "-- Fieldbase SQL Export",
        "-- Generated at: %s" % utc_now_iso(),
        "PRAGMA foreign_keys = OFF;",
        "BEGIN TRANSACTION;",
        "",
    ]  # type: List[str]

    for tname in table_names:
        tbl = schema.get(tname)
        if tbl is None or tbl.is_internal:
            continue
        lines.append("-- Object: %s (%s)" % (tbl.name, tbl.kind))
        if include_schema and tbl.sql:
            lines.append(tbl.sql.rstrip(";") + ";")
        if tbl.kind == "table":
            col_names = tbl.column_names
            q_table = quote_ident(tbl.name)
            q_cols = ", ".join(quote_ident(c) for c in col_names)
            try:
                rows = conn.execute(
                    "SELECT %s FROM %s LIMIT ?" % (q_cols, q_table),
                    (limit,),
                ).fetchall()
                for row in rows:
                    vals = ", ".join(_sql_literal(v) for v in row)
                    lines.append("INSERT INTO %s (%s) VALUES (%s);" % (q_table, q_cols, vals))
            except sqlite3.Error as exc:
                lines.append("-- Error reading rows for %s: %s" % (tbl.name, exc))
        lines.append("")

    lines.append("COMMIT;")
    lines.append("PRAGMA foreign_keys = ON;")
    return "\n".join(lines) + "\n"


def load_activity_log(conn: sqlite3.Connection, meta_tables: Dict[str, str]) -> List[Dict[str, Any]]:
    """Read logged SQL & export activity from __app_meta when initialized."""
    status = check_metadata_status(conn, meta_tables)
    if not status.initialized:
        return []
    q_meta = quote_ident(meta_tables["meta"])
    row = conn.execute("SELECT value FROM %s WHERE key = ?" % q_meta, (META_KEY_ACTIVITY,)).fetchone()
    if not row:
        return []
    try:
        parsed = json.loads(row[0])
        return parsed if isinstance(parsed, list) else []
    except ValueError:
        return []


def append_activity_log(
    conn: sqlite3.Connection,
    meta_tables: Dict[str, str],
    action: str,
    detail: str,
    status_label: str = "ok",
    row_count: int = 0,
    read_only: bool = False,
) -> None:
    """Append an audit log entry to __app_meta if metadata is initialized and writable."""
    if read_only:
        return
    status = check_metadata_status(conn, meta_tables)
    if not status.initialized:
        return
    entries = load_activity_log(conn, meta_tables)
    entries.insert(0, {
        "timestamp": utc_now_iso(),
        "action": str(action)[:40],
        "status": str(status_label)[:20],
        "row_count": int(row_count),
        "detail": str(detail)[:300],
    })
    entries = entries[:MAX_ACTIVITY_ENTRIES]
    q_meta = quote_ident(meta_tables["meta"])
    try:
        with transaction(conn):
            conn.execute(
                "INSERT INTO %s (key, value, updated_at) VALUES (?, ?, ?) "
                "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at"
                % q_meta,
                (META_KEY_ACTIVITY, json.dumps(entries), utc_now_iso()),
            )
    except sqlite3.Error:
        pass
