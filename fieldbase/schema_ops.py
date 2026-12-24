# -*- coding: utf-8 -*-
"""Validated SQLite table DDL operations (create, rename, add/rename/drop column, drop table).

All table and column identifiers are strictly validated against naming rules
and live SQLite metadata before quoting. Arbitrary SQL/DDL from the browser is
never accepted. All mutations run inside an explicit transaction.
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
    transaction,
    translate_sqlite_error,
)
from fieldbase.security import quote_ident


_ALLOWED_DECLARED_TYPES = (
    "TEXT",
    "INTEGER",
    "REAL",
    "NUMERIC",
    "RANGE",
    "DURATION",
    "RATING",
    "BLOB",
    "DATE",
    "TIME",
    "DATETIME",
    "MONTH",
    "WEEK",
    "COLOR",
    "URL",
    "EMAIL",
    "PHONE",
    "ADDRESS",
    "CONTACT",
    "LOCATION",
    "SELECT",
    "SINGLE_CHOICE",
    "MULTISELECT",
    "JSON",
    "FILE",
    "IMAGE",
    "AUDIO",
    "VIDEO",
    "SIGNATURE",
    "BOOLEAN",
    "FORMULA",
)

_SAFE_DEFAULT_RE = re.compile(r"^-?\d+(\.\d+)?$")
_IDENT_FORBIDDEN_CHARS = ("\x00", "\r", "\n")


def validate_new_identifier(name: str, kind: str = "identifier") -> str:
    """Validate a user-supplied table or column name cleanly."""
    clean = (name or "").strip()
    if not clean:
        raise ValidationError("%s name is required." % kind.capitalize())
    if len(clean) > 64:
        raise ValidationError("%s name must be 64 characters or fewer." % kind.capitalize())
    for ch in _IDENT_FORBIDDEN_CHARS:
        if ch in clean:
            raise ValidationError("%s name contains invalid control characters." % kind.capitalize())
    if kind == "table" and clean.lower().startswith("sqlite_"):
        raise ValidationError("Table names cannot start with 'sqlite_'.")
    return clean


def _validate_declared_type(raw_type: str) -> str:
    clean = (raw_type or "TEXT").strip().upper()
    if not clean:
        return "TEXT"
    # SELECT is a reserved SQLite keyword and causes syntax errors as an unquoted column type.
    if clean == "SELECT":
        return "SINGLE_CHOICE"
    if len(clean) > 32:
        raise ValidationError("Declared column type is too long.")
    if not re.match(r"^[A-Z][A-Z0-9_ ]*$", clean):
        raise ValidationError("Declared column type '%s' contains unsupported characters." % raw_type)
    return clean


def _format_default_sql(raw_default: Optional[str]) -> Optional[str]:
    if raw_default is None:
        return None
    clean = str(raw_default).strip()
    if clean == "":
        return None
    if clean.upper() == "CURRENT_TIMESTAMP":
        return "CURRENT_TIMESTAMP"
    if clean.upper() == "NULL":
        return "NULL"
    if _SAFE_DEFAULT_RE.match(clean):
        return clean
    escaped = clean.replace("'", "''")
    return "'%s'" % escaped


def _assert_user_table_writable(
    table: TableSchema,
    read_only: bool,
    metadata_table_names: Sequence[str] = (),
) -> None:
    if read_only:
        raise ReadOnlyError("Cannot modify schema while Fieldbase is in read-only mode.")
    if table.kind != "table":
        raise ReadOnlyError("SQLite views cannot be altered as tables.")
    if table.is_internal or table.name.lower().startswith("sqlite_"):
        raise ReadOnlyError("SQLite internal tables cannot be modified or deleted.")
    if table.is_metadata or table.name in metadata_table_names:
        raise ReadOnlyError("Fieldbase metadata tables cannot be altered or deleted here.")


def create_table(
    conn: sqlite3.Connection,
    schema: DatabaseSchema,
    table_name: str,
    columns: Sequence[Dict[str, Any]],
    metadata_table_names: Sequence[str] = (),
    read_only: bool = False,
) -> str:
    """Create a new SQLite table from structured column definitions."""
    if read_only:
        raise ReadOnlyError("Cannot create tables while Fieldbase is in read-only mode.")

    clean_name = validate_new_identifier(table_name, kind="table")
    if clean_name in metadata_table_names:
        raise ValidationError("Table name '%s' is reserved for Fieldbase metadata." % clean_name)
    if schema.get(clean_name) is not None:
        raise ValidationError("A table or view named '%s' already exists." % clean_name)

    if not columns:
        raise ValidationError("Define at least one column for the new table.")

    col_defs = []  # type: List[str]
    seen_lower = set()
    pk_cols = []  # type: List[str]

    for item in columns:
        if not isinstance(item, dict):
            continue
        col_name = validate_new_identifier(str(item.get("name", "")), kind="column")
        lower_col = col_name.lower()
        if lower_col in seen_lower:
            raise ValidationError("Duplicate column name: '%s'." % col_name)
        seen_lower.add(lower_col)

        declared_type = _validate_declared_type(str(item.get("declared_type", "TEXT")))
        is_pk = bool(item.get("primary_key", False))
        is_auto = bool(item.get("autoincrement", False)) and is_pk
        is_notnull = bool(item.get("notnull", False))
        default_sql = _format_default_sql(item.get("default_value"))

        parts = [quote_ident(col_name), declared_type]
        if is_pk:
            pk_cols.append(col_name)
        if is_notnull and not is_pk:
            parts.append("NOT NULL")
        if default_sql is not None and not is_auto:
            parts.append("DEFAULT %s" % default_sql)
        if is_auto and declared_type == "INTEGER" and len(pk_cols) == 1:
            parts.append("PRIMARY KEY AUTOINCREMENT")
        col_defs.append(" ".join(parts))

    if not col_defs:
        raise ValidationError("Define at least one valid column for the new table.")

    # Add table-level PRIMARY KEY when not already emitted inline as AUTOINCREMENT.
    has_inline_pk = any("PRIMARY KEY AUTOINCREMENT" in d for d in col_defs)
    if pk_cols and not has_inline_pk:
        col_defs.append("PRIMARY KEY (%s)" % ", ".join(quote_ident(c) for c in pk_cols))
    elif len(pk_cols) > 1 and has_inline_pk:
        raise ValidationError("AUTOINCREMENT can only be used with a single INTEGER primary key column.")

    sql = "CREATE TABLE %s (\n    %s\n)" % (quote_ident(clean_name), ",\n    ".join(col_defs))
    try:
        with transaction(conn):
            conn.execute(sql)
    except sqlite3.Error as exc:
        raise translate_sqlite_error(exc, action="creating table '%s'" % clean_name)

    return clean_name


def rename_table(
    conn: sqlite3.Connection,
    schema: DatabaseSchema,
    table: TableSchema,
    new_name: str,
    metadata_table_names: Sequence[str] = (),
    read_only: bool = False,
) -> str:
    """Rename an existing user table safely."""
    _assert_user_table_writable(table, read_only, metadata_table_names)
    clean_new = validate_new_identifier(new_name, kind="table")
    if clean_new == table.name:
        return table.name
    if clean_new in metadata_table_names:
        raise ValidationError("Table name '%s' is reserved for Fieldbase metadata." % clean_new)
    if schema.get(clean_new) is not None:
        raise ValidationError("A table or view named '%s' already exists." % clean_new)

    sql = "ALTER TABLE %s RENAME TO %s" % (quote_ident(table.name), quote_ident(clean_new))
    try:
        with transaction(conn):
            conn.execute(sql)
    except sqlite3.Error as exc:
        raise translate_sqlite_error(exc, action="renaming table '%s'" % table.name)
    return clean_new


def add_column(
    conn: sqlite3.Connection,
    table: TableSchema,
    column_name: str,
    declared_type: str = "TEXT",
    notnull: bool = False,
    default_value: Optional[str] = None,
    metadata_table_names: Sequence[str] = (),
    read_only: bool = False,
) -> str:
    """Add a new column to an existing user table."""
    _assert_user_table_writable(table, read_only, metadata_table_names)
    clean_col = validate_new_identifier(column_name, kind="column")
    if any(c.name.lower() == clean_col.lower() for c in table.columns):
        raise ValidationError("Column '%s' already exists in '%s'." % (clean_col, table.name))

    clean_type = _validate_declared_type(declared_type)
    default_sql = _format_default_sql(default_value)
    if notnull and default_sql is None:
        raise ValidationError(
            "Adding a NOT NULL column to an existing SQLite table requires a default value."
        )

    parts = [quote_ident(clean_col), clean_type]
    if notnull:
        parts.append("NOT NULL")
    if default_sql is not None:
        parts.append("DEFAULT %s" % default_sql)

    sql = "ALTER TABLE %s ADD COLUMN %s" % (quote_ident(table.name), " ".join(parts))
    try:
        with transaction(conn):
            conn.execute(sql)
    except sqlite3.Error as exc:
        raise translate_sqlite_error(exc, action="adding column '%s'" % clean_col)
    return clean_col


def rename_column(
    conn: sqlite3.Connection,
    table: TableSchema,
    old_name: str,
    new_name: str,
    metadata_table_names: Sequence[str] = (),
    read_only: bool = False,
) -> str:
    """Rename an existing column (requires SQLite 3.25.0+)."""
    _assert_user_table_writable(table, read_only, metadata_table_names)
    if old_name not in table.column_map:
        raise NotFoundError("Column '%s' does not exist in '%s'." % (old_name, table.name))
    clean_new = validate_new_identifier(new_name, kind="column")
    if clean_new == old_name:
        return old_name
    if any(c.name.lower() == clean_new.lower() and c.name != old_name for c in table.columns):
        raise ValidationError("Column '%s' already exists in '%s'." % (clean_new, table.name))

    sql = "ALTER TABLE %s RENAME COLUMN %s TO %s" % (
        quote_ident(table.name),
        quote_ident(old_name),
        quote_ident(clean_new),
    )
    try:
        with transaction(conn):
            conn.execute(sql)
    except sqlite3.Error as exc:
        raise translate_sqlite_error(exc, action="renaming column '%s'" % old_name)
    return clean_new


def drop_column(
    conn: sqlite3.Connection,
    table: TableSchema,
    column_name: str,
    metadata_table_names: Sequence[str] = (),
    read_only: bool = False,
) -> None:
    """Drop a column from an existing user table (requires SQLite 3.35.0+)."""
    _assert_user_table_writable(table, read_only, metadata_table_names)
    if column_name not in table.column_map:
        raise NotFoundError("Column '%s' does not exist in '%s'." % (column_name, table.name))
    if len(table.columns) <= 1:
        raise ValidationError("Cannot drop the last remaining column from a table.")
    if table.column_map[column_name].is_pk:
        raise ValidationError("Primary key column '%s' cannot be dropped directly." % column_name)

    if sqlite3.sqlite_version_info < (3, 35, 0):
        raise ValidationError(
            "This Python environment uses SQLite %s. Native ALTER TABLE DROP COLUMN requires SQLite 3.35.0 or newer."
            % sqlite3.sqlite_version
        )

    sql = "ALTER TABLE %s DROP COLUMN %s" % (quote_ident(table.name), quote_ident(column_name))
    try:
        with transaction(conn):
            conn.execute(sql)
    except sqlite3.Error as exc:
        raise translate_sqlite_error(exc, action="dropping column '%s'" % column_name)


def drop_table(
    conn: sqlite3.Connection,
    table: TableSchema,
    metadata_table_names: Sequence[str] = (),
    read_only: bool = False,
) -> None:
    """Delete an existing user table permanently inside a transaction."""
    _assert_user_table_writable(table, read_only, metadata_table_names)
    sql = "DROP TABLE %s" % quote_ident(table.name)
    try:
        with transaction(conn):
            conn.execute(sql)
    except sqlite3.Error as exc:
        raise translate_sqlite_error(exc, action="deleting table '%s'" % table.name)


ALLOWED_DECLARED_TYPES = _ALLOWED_DECLARED_TYPES
