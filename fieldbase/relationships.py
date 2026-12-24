# -*- coding: utf-8 -*-
"""Relational schema helpers for SQLite foreign keys and many-to-many junctions.

All identifiers are validated against live SQLite schema metadata and quoted
with quote_ident(). Foreign-key enforcement (PRAGMA foreign_keys = ON) is
checked and maintained during relational DDL operations.
"""

import re
import sqlite3
from typing import Any, Dict, List, Optional, Sequence

from fieldbase.db import (
    DatabaseSchema,
    NotFoundError,
    ReadOnlyError,
    TableSchema,
    ValidationError,
    discover_schema,
    transaction,
    translate_sqlite_error,
)
from fieldbase.schema_ops import _validate_declared_type, validate_new_identifier
from fieldbase.security import quote_ident


def _safe_declared_type(raw_type: str) -> str:
    try:
        return _validate_declared_type(raw_type)
    except ValidationError:
        return "INTEGER"


ALLOWED_ON_DELETE = ("RESTRICT", "CASCADE", "SET NULL", "NO ACTION")
_SAFE_IDENT_FALLBACK_RE = re.compile(r"[^A-Za-z0-9_]+")


def _clean_on_delete(raw: Optional[str]) -> str:
    val = (raw or "RESTRICT").strip().upper()
    if val not in ALLOWED_ON_DELETE:
        raise ValidationError(
            "Unsupported ON DELETE action '%s'. Choose one of: %s."
            % (raw, ", ".join(ALLOWED_ON_DELETE))
        )
    return val


def _assert_user_writable_table(
    schema: DatabaseSchema,
    table_name: str,
    read_only: bool = False,
) -> TableSchema:
    if read_only:
        raise ReadOnlyError("Cannot modify relationships while in read-only mode.")
    table = schema.get(table_name)
    if table is None:
        raise NotFoundError("Table '%s' was not found." % table_name)
    if table.kind != "table" or table.is_internal or table.is_metadata:
        raise ReadOnlyError("Cannot modify relationships on '%s'." % table_name)
    return table


def _assert_valid_target_column(target_table: TableSchema, target_column: str) -> str:
    col = target_table.column_map.get(target_column)
    if col is None:
        raise ValidationError(
            "Target column '%s' does not exist on table '%s'."
            % (target_column, target_table.name)
        )
    # SQLite requires referenced column to be PRIMARY KEY or have a UNIQUE index.
    is_unique = col.is_pk or any(
        idx.unique and len(idx.columns) == 1 and idx.columns[0] == target_column
        for idx in target_table.indexes
    )
    if not is_unique:
        raise ValidationError(
            "Target column '%s.%s' must be a PRIMARY KEY or UNIQUE column so SQLite can enforce a FOREIGN KEY."
            % (target_table.name, target_column)
        )
    return col.declared_type or "INTEGER"


def list_relationships(schema: DatabaseSchema) -> List[Dict[str, Any]]:
    """Return a flat summary of all discovered foreign-key relationships."""
    items = []  # type: List[Dict[str, Any]]
    for tbl in schema.tables:
        for fk in tbl.foreign_keys:
            items.append({
                "source_table": tbl.name,
                "source_column": fk.from_column,
                "target_table": fk.target_table,
                "target_column": fk.to_column,
                "on_delete": fk.on_delete or "NO ACTION",
                "on_update": fk.on_update or "NO ACTION",
                "required": bool(tbl.column_map.get(fk.from_column) and tbl.column_map[fk.from_column].notnull),
                "kind": "many_to_one",
            })
    return items


def check_foreign_key_integrity(conn: sqlite3.Connection) -> List[Dict[str, Any]]:
    """Run PRAGMA foreign_key_check and return any violations."""
    violations = []  # type: List[Dict[str, Any]]
    try:
        rows = conn.execute("PRAGMA foreign_key_check").fetchall()
    except sqlite3.Error as exc:
        raise translate_sqlite_error(exc, action="checking foreign keys")
    for row in rows:
        violations.append({
            "table": str(row[0]),
            "rowid": row[1],
            "parent": str(row[2]),
            "fkid": row[3],
        })
    return violations


def add_foreign_key_column(
    conn: sqlite3.Connection,
    schema: DatabaseSchema,
    source_table_name: str,
    column_name: str,
    target_table_name: str,
    target_column_name: str,
    required: bool = False,
    on_delete: str = "RESTRICT",
    read_only: bool = False,
) -> Dict[str, Any]:
    """Add a new foreign-key relationship column (one-to-many / many-to-one) to an existing table.

    Uses SQLite's ALTER TABLE ... ADD COLUMN with an inline REFERENCES clause.
    Note: SQLite disallows adding a NOT NULL column with no default to a table
    that already contains rows; we surface a clear ValidationError in that case.
    """
    src = _assert_user_writable_table(schema, source_table_name, read_only=read_only)
    target = schema.get(target_table_name)
    if target is None or target.kind != "table" or target.is_internal or target.is_metadata:
        raise ValidationError("Target table '%s' is not a valid user table." % target_table_name)

    clean_col = validate_new_identifier(column_name, "column")
    if clean_col in src.column_map:
        raise ValidationError("Column '%s' already exists on table '%s'." % (clean_col, src.name))

    on_del = _clean_on_delete(on_delete)
    if required and on_del == "SET NULL":
        raise ValidationError("Cannot combine Required (NOT NULL) with ON DELETE SET NULL.")

    ref_type = _assert_valid_target_column(target, target_column_name)
    col_type = _safe_declared_type(ref_type)

    if required:
        cnt_row = conn.execute("SELECT COUNT(*) FROM %s" % quote_ident(src.name)).fetchone()
        if cnt_row and int(cnt_row[0]) > 0:
            raise ValidationError(
                "Table '%s' already has %d row(s). SQLite cannot add a required (NOT NULL) "
                "relationship column without a default value to a non-empty table. "
                "Create it as optional first, populate values, or add it on an empty table."
                % (src.name, int(cnt_row[0]))
            )

    null_sql = " NOT NULL" if required else ""
    ddl = "ALTER TABLE %s ADD COLUMN %s %s%s REFERENCES %s(%s) ON DELETE %s" % (
        quote_ident(src.name),
        quote_ident(clean_col),
        col_type,
        null_sql,
        quote_ident(target.name),
        quote_ident(target_column_name),
        on_del,
    )

    try:
        conn.execute("PRAGMA foreign_keys = ON")
        with transaction(conn):
            conn.execute(ddl)
    except sqlite3.Error as exc:
        raise translate_sqlite_error(exc, action="adding relationship column")

    return {
        "source_table": src.name,
        "source_column": clean_col,
        "target_table": target.name,
        "target_column": target_column_name,
        "required": bool(required),
        "on_delete": on_del,
        "sql": ddl,
    }


def _default_junction_name(table_a: str, table_b: str) -> str:
    left = _SAFE_IDENT_FALLBACK_RE.sub("_", table_a.strip().lower()).strip("_") or "a"
    right = _SAFE_IDENT_FALLBACK_RE.sub("_", table_b.strip().lower()).strip("_") or "b"
    ordered = sorted([left, right])
    return "%s_%s_link" % (ordered[0], ordered[1])


def create_many_to_many_junction(
    conn: sqlite3.Connection,
    schema: DatabaseSchema,
    table_a_name: str,
    col_a_name: str,
    table_b_name: str,
    col_b_name: str,
    junction_table_name: Optional[str] = None,
    on_delete_a: str = "CASCADE",
    on_delete_b: str = "CASCADE",
    metadata_table_names: Optional[Sequence[str]] = None,
    read_only: bool = False,
) -> Dict[str, Any]:
    """Create a normalized junction table linking two user tables (many-to-many)."""
    if read_only:
        raise ReadOnlyError("Cannot create junction tables while in read-only mode.")
    tbl_a = schema.get(table_a_name)
    tbl_b = schema.get(table_b_name)
    if tbl_a is None or tbl_a.kind != "table" or tbl_a.is_internal or tbl_a.is_metadata:
        raise ValidationError("First table '%s' is not a valid user table." % table_a_name)
    if tbl_b is None or tbl_b.kind != "table" or tbl_b.is_internal or tbl_b.is_metadata:
        raise ValidationError("Second table '%s' is not a valid user table." % table_b_name)

    type_a = _safe_declared_type(_assert_valid_target_column(tbl_a, col_a_name))
    type_b = _safe_declared_type(_assert_valid_target_column(tbl_b, col_b_name))

    on_del_a = _clean_on_delete(on_delete_a)
    on_del_b = _clean_on_delete(on_delete_b)
    if on_del_a == "SET NULL" or on_del_b == "SET NULL":
        raise ValidationError(
            "Junction table primary-key links cannot use ON DELETE SET NULL. Choose CASCADE or RESTRICT."
        )

    raw_jname = (junction_table_name or "").strip() or _default_junction_name(tbl_a.name, tbl_b.name)
    jname = validate_new_identifier(raw_jname, "table")
    meta_set = set(metadata_table_names or ())
    if jname.lower().startswith("sqlite_") or jname in meta_set:
        raise ValidationError("Junction table name '%s' is reserved." % jname)
    if schema.get(jname) is not None:
        raise ValidationError("A table or view named '%s' already exists." % jname)

    fk_col_a = validate_new_identifier("%s_%s" % (tbl_a.name, col_a_name), "column")
    fk_col_b = validate_new_identifier("%s_%s" % (tbl_b.name, col_b_name), "column")
    if fk_col_a.lower() == fk_col_b.lower():
        fk_col_a = validate_new_identifier("left_%s" % fk_col_a, "column")
        fk_col_b = validate_new_identifier("right_%s" % fk_col_b, "column")

    ddl = (
        "CREATE TABLE %s (\n"
        "    %s %s NOT NULL,\n"
        "    %s %s NOT NULL,\n"
        "    PRIMARY KEY (%s, %s),\n"
        "    FOREIGN KEY (%s) REFERENCES %s(%s) ON DELETE %s,\n"
        "    FOREIGN KEY (%s) REFERENCES %s(%s) ON DELETE %s\n"
        ")"
        % (
            quote_ident(jname),
            quote_ident(fk_col_a), type_a,
            quote_ident(fk_col_b), type_b,
            quote_ident(fk_col_a), quote_ident(fk_col_b),
            quote_ident(fk_col_a), quote_ident(tbl_a.name), quote_ident(col_a_name), on_del_a,
            quote_ident(fk_col_b), quote_ident(tbl_b.name), quote_ident(col_b_name), on_del_b,
        )
    )

    try:
        conn.execute("PRAGMA foreign_keys = ON")
        with transaction(conn):
            conn.execute(ddl)
    except sqlite3.Error as exc:
        raise translate_sqlite_error(exc, action="creating many-to-many junction table")

    return {
        "junction_table": jname,
        "left": {"table": tbl_a.name, "column": col_a_name, "fk_column": fk_col_a, "on_delete": on_del_a},
        "right": {"table": tbl_b.name, "column": col_b_name, "fk_column": fk_col_b, "on_delete": on_del_b},
        "sql": ddl,
    }


def fetch_junction_links_count(conn: sqlite3.Connection, schema: DatabaseSchema) -> Dict[str, int]:
    """Return row counts for user tables that look like 2-FK junction tables."""
    counts = {}  # type: Dict[str, int]
    for tbl in schema.tables:
        if len(tbl.foreign_keys) >= 2 and len(tbl.pk_columns) >= 2:
            try:
                row = conn.execute("SELECT COUNT(*) FROM %s" % quote_ident(tbl.name)).fetchone()
                counts[tbl.name] = int(row[0]) if row else 0
            except sqlite3.Error:
                continue
    return counts
