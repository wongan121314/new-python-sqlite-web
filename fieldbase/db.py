# -*- coding: utf-8 -*-
"""SQLite connection management, transaction helpers, and schema discovery."""

import contextlib
import dataclasses
import logging
import os
import re
import sqlite3
import urllib.parse
from typing import Any, Dict, Iterator, List, Optional, Sequence, Tuple

from fieldbase.security import quote_ident


logger = logging.getLogger("fieldbase.db")

_WITHOUT_ROWID_RE = re.compile(r"\bWITHOUT\s+ROWID\b", re.IGNORECASE)
_STRICT_RE = re.compile(r"\bSTRICT\b", re.IGNORECASE)

# SQLite storage classes (the 5 native storage classes in SQLite 3).
STORAGE_CLASSES = ("NULL", "INTEGER", "REAL", "TEXT", "BLOB")


class FieldbaseError(Exception):
    """Base error carrying a safe, user-facing message."""

    def __init__(self, user_message: str, status_code: int = 400):
        super(FieldbaseError, self).__init__(user_message)
        self.user_message = user_message
        self.status_code = status_code


class DatabaseError(FieldbaseError):
    """Raised when SQLite reports an operational, integrity, or schema error."""

    def __init__(self, user_message: str, status_code: int = 500):
        super(DatabaseError, self).__init__(user_message, status_code=status_code)


class ReadOnlyError(FieldbaseError):
    """Raised when a write is attempted in read-only mode or on a view/internal table."""

    def __init__(self, user_message: str):
        super(ReadOnlyError, self).__init__(user_message, status_code=403)


class NotFoundError(FieldbaseError):
    """Raised when a requested table, record, view, form, or attachment does not exist."""

    def __init__(self, user_message: str):
        super(NotFoundError, self).__init__(user_message, status_code=404)


class ValidationError(FieldbaseError):
    """Raised when user input fails validation."""

    def __init__(
        self,
        user_message: str,
        field_errors: Optional[Dict[str, str]] = None,
    ):
        super(ValidationError, self).__init__(user_message, status_code=400)
        self.field_errors = field_errors or {}


@dataclasses.dataclass
class ColumnInfo:
    """Metadata describing a single column of a SQLite table or view."""

    cid: int
    name: str
    declared_type: str
    notnull: bool
    default_value: Optional[str]
    pk_position: int  # 0 if not PK; 1..N ordering for composite PKs
    hidden: int = 0  # 0=normal, 1=hidden, 2=virtual generated, 3=stored generated
    affinity: str = "BLOB"
    is_auto_pk: bool = False

    @property
    def is_pk(self) -> bool:
        return self.pk_position > 0

    @property
    def is_generated(self) -> bool:
        return self.hidden in (2, 3)

    @property
    def is_writable(self) -> bool:
        return not self.is_generated and self.hidden == 0

    @property
    def display_type(self) -> str:
        return self.declared_type if self.declared_type else "(untyped)"


@dataclasses.dataclass
class ForeignKeyInfo:
    """Foreign-key relationship metadata from PRAGMA foreign_key_list."""

    fk_id: int
    seq: int
    from_column: str
    target_table: str
    to_column: str
    on_update: str
    on_delete: str


@dataclasses.dataclass
class IndexInfo:
    """Index metadata from PRAGMA index_list / index_info."""

    name: str
    unique: bool
    origin: str
    partial: bool
    columns: List[str]


@dataclasses.dataclass
class TableSchema:
    """Full schema metadata for a SQLite table or view."""

    name: str
    kind: str  # 'table' or 'view'
    sql: str
    columns: List[ColumnInfo]
    foreign_keys: List[ForeignKeyInfo]
    indexes: List[IndexInfo]
    without_rowid: bool = False
    is_strict: bool = False
    is_internal: bool = False
    is_metadata: bool = False
    has_rowid: bool = True

    @property
    def pk_columns(self) -> List[ColumnInfo]:
        pks = [c for c in self.columns if c.pk_position > 0]
        pks.sort(key=lambda c: c.pk_position)
        return pks

    @property
    def pk_names(self) -> List[str]:
        return [c.name for c in self.pk_columns]

    @property
    def column_names(self) -> List[str]:
        return [c.name for c in self.columns]

    @property
    def column_map(self) -> Dict[str, ColumnInfo]:
        return {c.name: c for c in self.columns}

    @property
    def fk_by_column(self) -> Dict[str, ForeignKeyInfo]:
        mapping = {}  # type: Dict[str, ForeignKeyInfo]
        for fk in self.foreign_keys:
            if fk.from_column not in mapping:
                mapping[fk.from_column] = fk
        return mapping

    @property
    def can_insert(self) -> bool:
        return self.kind == "table" and not self.is_internal and not self.is_metadata

    @property
    def can_address_rows(self) -> bool:
        if self.kind != "table" or self.is_internal:
            return False
        return bool(self.pk_columns) or self.has_rowid

    @property
    def address_mode(self) -> str:
        """Return 'pk', 'rowid', or 'none' indicating how rows can be targeted."""
        if self.kind != "table":
            return "none"
        if self.pk_columns:
            return "pk"
        if self.has_rowid:
            return "rowid"
        return "none"

    @property
    def row_edit_warning(self) -> Optional[str]:
        if self.kind == "view":
            return "This object is a SQLite VIEW and is read-only."
        if self.is_internal:
            return "SQLite internal tables are read-only and never modified by Fieldbase."
        if self.is_metadata:
            return "This is a Fieldbase metadata table managed through the Views, Forms, or Attachments tools."
        if self.without_rowid and not self.pk_columns:
            return "This WITHOUT ROWID table has no primary key; reliable editing or deletion cannot be guaranteed."
        if not self.pk_columns and self.has_rowid:
            return (
                "This table has no explicit primary key. Row edits and deletes use SQLite's "
                "implicit rowid, which can change after VACUUM or table rebuilds."
            )
        return None


@dataclasses.dataclass
class DatabaseSchema:
    """Complete discovered schema for the attached SQLite database."""

    tables: List[TableSchema]
    views: List[TableSchema]
    internal_tables: List[TableSchema]
    metadata_tables: List[TableSchema]

    @property
    def all_objects(self) -> Dict[str, TableSchema]:
        mapping = {}  # type: Dict[str, TableSchema]
        for group in (self.tables, self.views, self.metadata_tables, self.internal_tables):
            for obj in group:
                mapping[obj.name] = obj
        return mapping

    def get(self, name: str) -> Optional[TableSchema]:
        return self.all_objects.get(name)


def infer_sqlite_affinity(declared_type: str) -> str:
    """Determine SQLite column type affinity per SQLite 3 specification rules.

    Note: Affinity is a type hint/preference, NOT a strict constraint in non-STRICT
    SQLite tables. SQLite still stores values in its 5 storage classes.
    """
    if not declared_type:
        return "BLOB"
    upper = declared_type.upper()
    if "INT" in upper:
        return "INTEGER"
    if "CHAR" in upper or "CLOB" in upper or "TEXT" in upper:
        return "TEXT"
    if "BLOB" in upper:
        return "BLOB"
    if "REAL" in upper or "FLOA" in upper or "DOUB" in upper:
        return "REAL"
    return "NUMERIC"


def storage_class_of(value: Any) -> str:
    """Return the exact SQLite storage class name for a Python value."""
    if value is None:
        return "NULL"
    if isinstance(value, bool):
        return "INTEGER"
    if isinstance(value, int):
        return "INTEGER"
    if isinstance(value, float):
        return "REAL"
    if isinstance(value, (bytes, bytearray, memoryview)):
        return "BLOB"
    return "TEXT"


def translate_sqlite_error(exc: Exception, action: str = "database operation") -> DatabaseError:
    """Convert sqlite3 exceptions into clear, actionable user-facing messages."""
    msg = str(exc)
    lower = msg.lower()
    if "database is locked" in lower or "database table is locked" in lower or "busy" in lower:
        return DatabaseError(
            "The database is currently locked by another process. Wait a moment and try again.",
            status_code=503,
        )
    if "readonly" in lower or "read-only" in lower:
        return DatabaseError(
            "The database is read-only. Check file permissions or relaunch without --read-only.",
            status_code=403,
        )
    if "malformed" in lower or "not a database" in lower or "corrupt" in lower:
        return DatabaseError(
            "SQLite reported that the database file appears malformed or corrupted. "
            "Make a backup copy before running recovery tools.",
            status_code=500,
        )
    if "foreign key constraint failed" in lower:
        return DatabaseError(
            "Operation rejected by a foreign key constraint. Verify the referenced record exists.",
            status_code=400,
        )
    if "unique constraint failed" in lower:
        return DatabaseError(
            "Operation rejected because a unique value already exists (%s)." % msg,
            status_code=400,
        )
    if "not null constraint failed" in lower:
        return DatabaseError(
            "Operation rejected because a required column cannot be NULL (%s)." % msg,
            status_code=400,
        )
    if "check constraint failed" in lower:
        return DatabaseError(
            "Operation rejected by a database CHECK constraint (%s)." % msg,
            status_code=400,
        )
    if "unable to open database" in lower or "permission denied" in lower:
        return DatabaseError(
            "Unable to open the database file. Check that the path exists and has proper permissions.",
            status_code=500,
        )
    if "no such table" in lower:
        return DatabaseError("The requested table does not exist in this database.", status_code=404)
    if "no such column" in lower:
        return DatabaseError("A referenced column does not exist in this table.", status_code=400)
    logger.warning("SQLite error during %s: %s", action, exc)
    return DatabaseError("Could not complete %s due to a SQLite error: %s" % (action, msg), status_code=500)


def open_connection(
    db_path: str,
    read_only: bool = False,
    busy_timeout_ms: int = 5000,
    allow_create: bool = False,
) -> sqlite3.Connection:
    """Open a SQLite connection with explicit read-only URI mode when requested."""
    resolved = os.path.realpath(os.path.abspath(db_path))
    if not os.path.exists(resolved) and (read_only or not allow_create):
        raise DatabaseError("Database file does not exist: %s" % resolved, status_code=500)

    try:
        if read_only:
            quoted_path = urllib.parse.quote(resolved, safe="/:")
            uri = "file:%s?mode=ro" % quoted_path
            conn = sqlite3.connect(
                uri,
                uri=True,
                timeout=max(0.1, busy_timeout_ms / 1000.0),
                isolation_level=None,
            )
            conn.execute("PRAGMA query_only = ON")
        else:
            conn = sqlite3.connect(
                resolved,
                timeout=max(0.1, busy_timeout_ms / 1000.0),
                isolation_level=None,
            )
            conn.execute("PRAGMA foreign_keys = ON")

        if busy_timeout_ms > 0:
            conn.execute("PRAGMA busy_timeout = %d" % int(busy_timeout_ms))
        conn.row_factory = sqlite3.Row
        return conn
    except (sqlite3.Error, OSError) as exc:
        raise translate_sqlite_error(exc, action="opening database")


@contextlib.contextmanager
def transaction(conn: sqlite3.Connection) -> Iterator[sqlite3.Connection]:
    """Run a multi-step SQLite write inside an explicit transaction with rollback."""
    already_in_tx = conn.in_transaction
    if not already_in_tx:
        conn.execute("BEGIN IMMEDIATE")
    try:
        yield conn
        if not already_in_tx:
            conn.execute("COMMIT")
    except Exception:
        if not already_in_tx and conn.in_transaction:
            try:
                conn.execute("ROLLBACK")
            except sqlite3.Error:
                pass
        raise


def _check_without_rowid(create_sql: str) -> bool:
    if not create_sql:
        return False
    # Check trailing table options outside parentheses.
    depth = 0
    in_single = False
    in_double = False
    last_close = -1
    for idx, ch in enumerate(create_sql):
        if ch == "'" and not in_double:
            in_single = not in_single
        elif ch == '"' and not in_single:
            in_double = not in_double
        elif not in_single and not in_double:
            if ch == "(":
                depth += 1
            elif ch == ")":
                depth = max(0, depth - 1)
                if depth == 0:
                    last_close = idx
    tail = create_sql[last_close + 1 :] if last_close >= 0 else ""
    return bool(_WITHOUT_ROWID_RE.search(tail))


def _check_strict(create_sql: str) -> bool:
    if not create_sql:
        return False
    depth = 0
    last_close = -1
    in_single = False
    in_double = False
    for idx, ch in enumerate(create_sql):
        if ch == "'" and not in_double:
            in_single = not in_single
        elif ch == '"' and not in_single:
            in_double = not in_double
        elif not in_single and not in_double:
            if ch == "(":
                depth += 1
            elif ch == ")":
                depth = max(0, depth - 1)
                if depth == 0:
                    last_close = idx
    tail = create_sql[last_close + 1 :] if last_close >= 0 else ""
    return bool(_STRICT_RE.search(tail))


def _probe_has_rowid(conn: sqlite3.Connection, table_name: str, without_rowid: bool) -> bool:
    if without_rowid:
        return False
    try:
        conn.execute(
            "SELECT rowid FROM %s LIMIT 0" % quote_ident(table_name)
        ).fetchall()
        return True
    except sqlite3.Error:
        return False


def _discover_columns(
    conn: sqlite3.Connection,
    table_name: str,
    create_sql: str,
) -> List[ColumnInfo]:
    quoted = quote_ident(table_name)
    rows = []
    use_xinfo = True
    try:
        rows = conn.execute("PRAGMA table_xinfo(%s)" % quoted).fetchall()
    except sqlite3.Error:
        use_xinfo = False
        rows = conn.execute("PRAGMA table_info(%s)" % quoted).fetchall()

    columns = []  # type: List[ColumnInfo]
    pk_count = 0
    for row in rows:
        if int(row["pk"]) > 0:
            pk_count += 1

    has_autoincrement = "AUTOINCREMENT" in (create_sql or "").upper()
    for row in rows:
        declared = (row["type"] or "").strip()
        pk_pos = int(row["pk"] or 0)
        hidden = int(row["hidden"]) if use_xinfo and "hidden" in row.keys() else 0
        # In SQLite, an INTEGER PRIMARY KEY column aliases rowid.
        is_int_pk = pk_pos == 1 and pk_count == 1 and declared.upper() == "INTEGER"
        is_auto_pk = is_int_pk or (pk_pos == 1 and pk_count == 1 and has_autoincrement)
        columns.append(
            ColumnInfo(
                cid=int(row["cid"]),
                name=str(row["name"]),
                declared_type=declared,
                notnull=bool(row["notnull"]),
                default_value=row["dflt_value"],
                pk_position=pk_pos,
                hidden=hidden,
                affinity=infer_sqlite_affinity(declared),
                is_auto_pk=is_auto_pk,
            )
        )
    return columns


def _discover_foreign_keys(conn: sqlite3.Connection, table_name: str) -> List[ForeignKeyInfo]:
    fks = []  # type: List[ForeignKeyInfo]
    try:
        rows = conn.execute("PRAGMA foreign_key_list(%s)" % quote_ident(table_name)).fetchall()
    except sqlite3.Error:
        return fks
    for row in rows:
        fks.append(
            ForeignKeyInfo(
                fk_id=int(row["id"]),
                seq=int(row["seq"]),
                from_column=str(row["from"]),
                target_table=str(row["table"]),
                to_column=str(row["to"]) if row["to"] is not None else "",
                on_update=str(row["on_update"] or ""),
                on_delete=str(row["on_delete"] or ""),
            )
        )
    return fks


def _discover_indexes(conn: sqlite3.Connection, table_name: str) -> List[IndexInfo]:
    indexes = []  # type: List[IndexInfo]
    try:
        rows = conn.execute("PRAGMA index_list(%s)" % quote_ident(table_name)).fetchall()
    except sqlite3.Error:
        return indexes
    for row in rows:
        idx_name = str(row["name"])
        idx_cols = []  # type: List[str]
        try:
            col_rows = conn.execute("PRAGMA index_info(%s)" % quote_ident(idx_name)).fetchall()
            for col_row in col_rows:
                idx_cols.append(str(col_row["name"]) if col_row["name"] is not None else "(expr)")
        except sqlite3.Error:
            pass
        indexes.append(
            IndexInfo(
                name=idx_name,
                unique=bool(row["unique"]),
                origin=str(row["origin"] or ""),
                partial=bool(row["partial"]) if "partial" in row.keys() else False,
                columns=idx_cols,
            )
        )
    return indexes


def discover_schema(
    conn: sqlite3.Connection,
    metadata_table_names: Optional[Sequence[str]] = None,
) -> DatabaseSchema:
    """Discover all tables, views, columns, FKs, indexes, and special table flags."""
    meta_set = set(metadata_table_names or ())
    try:
        objects = conn.execute(
            "SELECT name, type, sql FROM sqlite_master "
            "WHERE type IN ('table', 'view') ORDER BY lower(name), name"
        ).fetchall()
    except sqlite3.Error as exc:
        raise translate_sqlite_error(exc, action="reading database schema")

    tables = []  # type: List[TableSchema]
    views = []  # type: List[TableSchema]
    internal_tables = []  # type: List[TableSchema]
    metadata_tables = []  # type: List[TableSchema]

    for obj in objects:
        name = str(obj["name"])
        kind = str(obj["type"])
        create_sql = str(obj["sql"] or "")
        is_internal = name.lower().startswith("sqlite_")
        is_metadata = name in meta_set and kind == "table"

        without_rowid = _check_without_rowid(create_sql) if kind == "table" else False
        is_strict = _check_strict(create_sql) if kind == "table" else False
        columns = _discover_columns(conn, name, create_sql)
        fks = _discover_foreign_keys(conn, name) if kind == "table" else []
        indexes = _discover_indexes(conn, name) if kind == "table" else []
        has_rowid = _probe_has_rowid(conn, name, without_rowid) if kind == "table" else False

        schema = TableSchema(
            name=name,
            kind=kind,
            sql=create_sql,
            columns=columns,
            foreign_keys=fks,
            indexes=indexes,
            without_rowid=without_rowid,
            is_strict=is_strict,
            is_internal=is_internal,
            is_metadata=is_metadata,
            has_rowid=has_rowid,
        )

        if is_internal:
            internal_tables.append(schema)
        elif is_metadata:
            metadata_tables.append(schema)
        elif kind == "view":
            views.append(schema)
        else:
            tables.append(schema)

    return DatabaseSchema(
        tables=tables,
        views=views,
        internal_tables=internal_tables,
        metadata_tables=metadata_tables,
    )


def require_table(
    schema: DatabaseSchema,
    table_name: str,
    allow_internal: bool = True,
    allow_metadata: bool = True,
) -> TableSchema:
    """Validate table_name against live discovered schema and return TableSchema."""
    table = schema.get(table_name)
    if table is None:
        raise NotFoundError("Table or view '%s' was not found in this database." % table_name)
    if table.is_internal and not allow_internal:
        raise ReadOnlyError("Access to SQLite internal table '%s' is not allowed." % table_name)
    if table.is_metadata and not allow_metadata:
        raise ReadOnlyError("Direct modification of metadata table '%s' is not allowed." % table_name)
    return table


def format_cell_preview(value: Any, max_len: int = 120) -> str:
    """Produce a safe, readable text preview of a SQLite cell value."""
    if value is None:
        return ""
    if isinstance(value, (bytes, bytearray, memoryview)):
        return "[BLOB: %d bytes]" % len(bytes(value))
    text = str(value)
    if len(text) > max_len:
        return text[:max_len] + "..."
    return text


def coerce_filter_value(raw_value: str, affinity: str) -> Any:
    """Coerce a text filter input conservatively based on column affinity."""
    if raw_value is None:
        return ""
    if affinity == "INTEGER":
        try:
            return int(raw_value.strip())
        except ValueError:
            return raw_value
    if affinity in ("REAL", "NUMERIC"):
        try:
            if "." in raw_value or "e" in raw_value.lower():
                return float(raw_value.strip())
            return int(raw_value.strip())
        except ValueError:
            return raw_value
    return raw_value


def row_count(conn: sqlite3.Connection, table: TableSchema) -> int:
    """Return total row count for a verified table or view."""
    try:
        res = conn.execute("SELECT COUNT(*) AS cnt FROM %s" % quote_ident(table.name)).fetchone()
        return int(res["cnt"]) if res else 0
    except sqlite3.Error as exc:
        raise translate_sqlite_error(exc, action="counting rows")
