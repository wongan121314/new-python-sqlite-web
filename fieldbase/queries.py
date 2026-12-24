# -*- coding: utf-8 -*-
"""Safe, parameterized filtering, multi-column sorting, pagination, and grouping."""

import dataclasses
import sqlite3
from typing import Any, Dict, List, Optional, Sequence, Tuple

from fieldbase.db import (
    ColumnInfo,
    DatabaseSchema,
    TableSchema,
    ValidationError,
    coerce_filter_value,
    storage_class_of,
    translate_sqlite_error,
)
from fieldbase.security import escape_like_pattern, quote_ident


FILTER_OPERATORS = [
    ("eq", "equals"),
    ("neq", "does not equal"),
    ("contains", "contains"),
    ("starts_with", "starts with"),
    ("ends_with", "ends with"),
    ("gt", "greater than"),
    ("gte", "greater or equal"),
    ("lt", "less than"),
    ("lte", "less or equal"),
    ("between", "between"),
    ("is_empty", "is empty / NULL"),
    ("is_not_empty", "is not empty / NULL"),
]

VALID_OPERATOR_KEYS = frozenset(k for k, _ in FILTER_OPERATORS)
UNARY_OPERATORS = frozenset(["is_empty", "is_not_empty"])
TEXT_LIKE_OPERATORS = frozenset(["contains", "starts_with", "ends_with"])
RANGE_OPERATORS = frozenset(["gt", "gte", "lt", "lte", "between"])


@dataclasses.dataclass
class FilterClause:
    """A single validated filter condition."""

    field: str
    op: str
    value: str = ""
    value2: str = ""

    def to_dict(self) -> Dict[str, str]:
        return {
            "field": self.field,
            "op": self.op,
            "value": self.value,
            "value2": self.value2,
        }


@dataclasses.dataclass
class FilterGroup:
    """A parenthesized group of FilterClause items joined with AND or OR."""

    logic: str  # 'AND' or 'OR'
    clauses: List[FilterClause]

    def to_dict(self) -> Dict[str, Any]:
        return {
            "logic": self.logic,
            "clauses": [c.to_dict() for c in self.clauses],
        }


@dataclasses.dataclass
class SortRule:
    """A validated ORDER BY rule."""

    field: str
    direction: str = "ASC"

    def to_dict(self) -> Dict[str, str]:
        return {"field": self.field, "direction": self.direction}


@dataclasses.dataclass
class QuerySpec:
    """Full validated specification for browsing a table or view."""

    filters: List[FilterClause] = dataclasses.field(default_factory=list)
    filter_groups: List[FilterGroup] = dataclasses.field(default_factory=list)
    group_join_logic: str = "AND"
    sorts: List[SortRule] = dataclasses.field(default_factory=list)
    search: str = ""
    page: int = 1
    page_size: int = 25
    group_by: Optional[str] = None


@dataclasses.dataclass
class QueryResult:
    """Paginated records and metadata returned by execute_query."""

    columns: List[str]
    rows: List[Dict[str, Any]]
    row_meta: List[Dict[str, Any]]
    total_count: int
    filtered_count: int
    page: int
    page_size: int
    total_pages: int
    include_rowid: bool


@dataclasses.dataclass
class GroupBucket:
    """Aggregated group count and sample rows for grouped views."""

    group_value: Any
    display_label: str
    is_null: bool
    count: int
    rows: List[Dict[str, Any]]
    row_meta: List[Dict[str, Any]]


def operators_for_column(column: ColumnInfo) -> List[Tuple[str, str]]:
    """Return sensible operators for a column while preserving SQLite flexibility."""
    if column.affinity == "BLOB":
        return [
            ("is_empty", "is empty / NULL"),
            ("is_not_empty", "is not empty / NULL"),
        ]
    return list(FILTER_OPERATORS)


def _validate_clause(clause: FilterClause, col_map: Dict[str, ColumnInfo]) -> Tuple[str, List[Any]]:
    if clause.field not in col_map:
        raise ValidationError("Unknown filter column: '%s'." % clause.field)
    if clause.op not in VALID_OPERATOR_KEYS:
        raise ValidationError("Unsupported filter operator: '%s'." % clause.op)

    col = col_map[clause.field]
    quoted_col = quote_ident(col.name)
    op = clause.op

    if op == "is_empty":
        if col.affinity == "BLOB":
            return "(%s IS NULL OR length(%s) = 0)" % (quoted_col, quoted_col), []
        return "(%s IS NULL OR CAST(%s AS TEXT) = '')" % (quoted_col, quoted_col), []

    if op == "is_not_empty":
        if col.affinity == "BLOB":
            return "(%s IS NOT NULL AND length(%s) > 0)" % (quoted_col, quoted_col), []
        return "(%s IS NOT NULL AND CAST(%s AS TEXT) != '')" % (quoted_col, quoted_col), []

    if col.affinity == "BLOB":
        raise ValidationError(
            "Column '%s' is a BLOB column; only 'is empty' and 'is not empty' filters are supported."
            % col.name
        )

    if op == "eq":
        val = coerce_filter_value(clause.value, col.affinity)
        return "%s = ?" % quoted_col, [val]

    if op == "neq":
        val = coerce_filter_value(clause.value, col.affinity)
        return "(%s IS NULL OR %s != ?)" % (quoted_col, quoted_col), [val]

    if op in TEXT_LIKE_OPERATORS:
        escaped = escape_like_pattern(clause.value)
        if op == "contains":
            pattern = "%%%s%%" % escaped
        elif op == "starts_with":
            pattern = "%s%%" % escaped
        else:
            pattern = "%%%s" % escaped
        return "CAST(%s AS TEXT) LIKE ? ESCAPE '\\'" % quoted_col, [pattern]

    if op in ("gt", "gte", "lt", "lte"):
        sql_op = {"gt": ">", "gte": ">=", "lt": "<", "lte": "<="}[op]
        val = coerce_filter_value(clause.value, col.affinity)
        return "%s %s ?" % (quoted_col, sql_op), [val]

    if op == "between":
        if clause.value == "" or clause.value2 == "":
            raise ValidationError(
                "The 'between' filter on '%s' requires both start and end values." % col.name
            )
        low = coerce_filter_value(clause.value, col.affinity)
        high = coerce_filter_value(clause.value2, col.affinity)
        return "%s BETWEEN ? AND ?" % quoted_col, [low, high]

    raise ValidationError("Unsupported filter operator: '%s'." % op)


def build_where_clause(
    table: TableSchema,
    filters: Sequence[FilterClause],
    filter_groups: Optional[Sequence[FilterGroup]] = None,
    group_join_logic: str = "AND",
    search: str = "",
) -> Tuple[str, List[Any]]:
    """Build a strictly parameterized WHERE clause from validated rules."""
    col_map = table.column_map
    top_parts = []  # type: List[str]
    params = []  # type: List[Any]

    for clause in filters:
        if not clause.field and not clause.op:
            continue
        if clause.op not in UNARY_OPERATORS and clause.op != "between" and clause.value == "":
            continue
        sql_part, part_params = _validate_clause(clause, col_map)
        top_parts.append(sql_part)
        params.extend(part_params)

    group_parts = []  # type: List[str]
    for group in (filter_groups or ()):
        logic = "OR" if str(group.logic).upper() == "OR" else "AND"
        sub_parts = []  # type: List[str]
        sub_params = []  # type: List[Any]
        for clause in group.clauses:
            if not clause.field and not clause.op:
                continue
            if clause.op not in UNARY_OPERATORS and clause.op != "between" and clause.value == "":
                continue
            sql_part, part_params = _validate_clause(clause, col_map)
            sub_parts.append(sql_part)
            sub_params.extend(part_params)
        if sub_parts:
            joiner = " %s " % logic
            group_parts.append("(%s)" % joiner.join(sub_parts))
            params.extend(sub_params)

    if group_parts:
        outer_logic = "OR" if str(group_join_logic).upper() == "OR" else "AND"
        outer_joiner = " %s " % outer_logic
        if len(group_parts) > 1:
            top_parts.append("(%s)" % outer_joiner.join(group_parts))
        else:
            top_parts.append(group_parts[0])

    if search and search.strip():
        searchable_cols = [c for c in table.columns if c.affinity != "BLOB"]
        if searchable_cols:
            escaped = escape_like_pattern(search.strip())
            pattern = "%%%s%%" % escaped
            or_parts = []  # type: List[str]
            for col in searchable_cols:
                or_parts.append("CAST(%s AS TEXT) LIKE ? ESCAPE '\\'" % quote_ident(col.name))
                params.append(pattern)
            top_parts.append("(%s)" % " OR ".join(or_parts))

    if not top_parts:
        return "", []
    return "WHERE " + " AND ".join(top_parts), params


def build_order_by_clause(
    table: TableSchema,
    sorts: Sequence[SortRule],
) -> str:
    """Build a safe ORDER BY clause using verified schema columns only."""
    col_map = table.column_map
    parts = []  # type: List[str]
    for rule in sorts:
        if not rule.field:
            continue
        if rule.field not in col_map:
            raise ValidationError("Unknown sort column: '%s'." % rule.field)
        direction = "DESC" if str(rule.direction).upper() == "DESC" else "ASC"
        parts.append("%s %s" % (quote_ident(rule.field), direction))

    if not parts:
        # Provide a deterministic fallback order when possible.
        if table.pk_columns:
            parts = ["%s ASC" % quote_ident(c.name) for c in table.pk_columns]
        elif table.has_rowid:
            parts = ["rowid ASC"]
    return ("ORDER BY " + ", ".join(parts)) if parts else ""


def _build_row_dict_and_meta(
    row: sqlite3.Row,
    table: TableSchema,
    include_rowid: bool,
) -> Tuple[Dict[str, Any], Dict[str, Any]]:
    data = {}  # type: Dict[str, Any]
    types = {}  # type: Dict[str, str]
    for col in table.columns:
        val = row[col.name]
        data[col.name] = val
        types[col.name] = storage_class_of(val)

    rowid_val = None
    if include_rowid and "__fb_rowid" in row.keys():
        rowid_val = row["__fb_rowid"]

    pk_payload = None  # type: Optional[Dict[str, Any]]
    if table.pk_columns:
        pk_payload = {}
        for col in table.pk_columns:
            val = data[col.name]
            if isinstance(val, (bytes, bytearray, memoryview)):
                pk_payload[col.name] = None
            else:
                pk_payload[col.name] = val

    meta = {
        "types": types,
        "rowid": rowid_val,
        "pk": pk_payload,
        "address_mode": table.address_mode,
    }
    return data, meta


def execute_query(
    conn: sqlite3.Connection,
    table: TableSchema,
    spec: QuerySpec,
    max_page_size: int = 200,
    fetch_all: bool = False,
) -> QueryResult:
    """Execute a validated SELECT query against a table or view."""
    quoted_table = quote_ident(table.name)
    include_rowid = table.kind == "table" and table.has_rowid and not table.without_rowid
    # Guard against user columns literally named '__fb_rowid' by selecting cleanly.
    select_parts = [quote_ident(c.name) for c in table.columns]
    if include_rowid:
        select_parts.append("rowid AS __fb_rowid")
    select_sql = ", ".join(select_parts) if select_parts else "*"

    where_sql, where_params = build_where_clause(
        table,
        filters=spec.filters,
        filter_groups=spec.filter_groups,
        group_join_logic=spec.group_join_logic,
        search=spec.search,
    )
    order_sql = build_order_by_clause(table, spec.sorts)

    try:
        total_row = conn.execute("SELECT COUNT(*) AS cnt FROM %s" % quoted_table).fetchone()
        total_count = int(total_row["cnt"]) if total_row else 0

        if where_sql:
            filtered_row = conn.execute(
                "SELECT COUNT(*) AS cnt FROM %s %s" % (quoted_table, where_sql),
                where_params,
            ).fetchone()
            filtered_count = int(filtered_row["cnt"]) if filtered_row else 0
        else:
            filtered_count = total_count

        page_size = max(1, min(int(spec.page_size or 25), max_page_size))
        total_pages = max(1, (filtered_count + page_size - 1) // page_size) if filtered_count > 0 else 1
        page = max(1, min(int(spec.page or 1), total_pages))

        if fetch_all:
            sql = "SELECT %s FROM %s %s %s" % (select_sql, quoted_table, where_sql, order_sql)
            raw_rows = conn.execute(sql, where_params).fetchall()
        else:
            offset = (page - 1) * page_size
            sql = "SELECT %s FROM %s %s %s LIMIT ? OFFSET ?" % (
                select_sql,
                quoted_table,
                where_sql,
                order_sql,
            )
            raw_rows = conn.execute(sql, list(where_params) + [page_size, offset]).fetchall()
    except sqlite3.Error as exc:
        raise translate_sqlite_error(exc, action="querying '%s'" % table.name)

    rows = []  # type: List[Dict[str, Any]]
    row_meta = []  # type: List[Dict[str, Any]]
    for raw in raw_rows:
        data, meta = _build_row_dict_and_meta(raw, table, include_rowid)
        rows.append(data)
        row_meta.append(meta)

    return QueryResult(
        columns=table.column_names,
        rows=rows,
        row_meta=row_meta,
        total_count=total_count,
        filtered_count=filtered_count,
        page=page,
        page_size=page_size,
        total_pages=total_pages,
        include_rowid=include_rowid,
    )


def execute_grouped_query(
    conn: sqlite3.Connection,
    table: TableSchema,
    spec: QuerySpec,
    max_groups: int = 50,
    rows_per_group: int = 25,
) -> Tuple[List[GroupBucket], int, int]:
    """Group records by a verified column with counts and bounded row previews."""
    group_col_name = spec.group_by
    if not group_col_name or group_col_name not in table.column_map:
        raise ValidationError("Choose a valid column to group records by.")

    group_col = table.column_map[group_col_name]
    quoted_table = quote_ident(table.name)
    quoted_group = quote_ident(group_col.name)
    include_rowid = table.kind == "table" and table.has_rowid and not table.without_rowid
    select_parts = [quote_ident(c.name) for c in table.columns]
    if include_rowid:
        select_parts.append("rowid AS __fb_rowid")
    select_sql = ", ".join(select_parts)

    base_where_sql, base_params = build_where_clause(
        table,
        filters=spec.filters,
        filter_groups=spec.filter_groups,
        group_join_logic=spec.group_join_logic,
        search=spec.search,
    )
    order_sql = build_order_by_clause(table, spec.sorts)

    try:
        total_row = conn.execute(
            "SELECT COUNT(*) AS cnt FROM %s %s" % (quoted_table, base_where_sql),
            base_params,
        ).fetchone()
        filtered_count = int(total_row["cnt"]) if total_row else 0

        group_sql = (
            "SELECT %s AS __grp_val, COUNT(*) AS __grp_cnt "
            "FROM %s %s GROUP BY %s "
            "ORDER BY (__grp_val IS NULL) ASC, __grp_cnt DESC, __grp_val ASC "
            "LIMIT ?"
        ) % (quoted_group, quoted_table, base_where_sql, quoted_group)
        group_rows = conn.execute(group_sql, list(base_params) + [max_groups]).fetchall()

        total_groups_row = conn.execute(
            "SELECT COUNT(*) AS gcnt FROM (SELECT 1 FROM %s %s GROUP BY %s)"
            % (quoted_table, base_where_sql, quoted_group),
            base_params,
        ).fetchone()
        total_groups = int(total_groups_row["gcnt"]) if total_groups_row else len(group_rows)

        buckets = []  # type: List[GroupBucket]
        for grow in group_rows:
            gval = grow["__grp_val"]
            gcnt = int(grow["__grp_cnt"])
            is_null = gval is None
            if is_null:
                cond = "%s IS NULL" % quoted_group
                cond_params = []  # type: List[Any]
                label = "(NULL / Empty)"
            else:
                cond = "%s IS ?" % quoted_group
                cond_params = [gval]
                if isinstance(gval, (bytes, bytearray, memoryview)):
                    label = "[BLOB: %d bytes]" % len(bytes(gval))
                else:
                    label = str(gval) if str(gval) != "" else "(Empty String)"

            if base_where_sql:
                item_where = "%s AND (%s)" % (base_where_sql, cond)
            else:
                item_where = "WHERE %s" % cond
            item_sql = "SELECT %s FROM %s %s %s LIMIT ?" % (
                select_sql,
                quoted_table,
                item_where,
                order_sql,
            )
            raw_items = conn.execute(
                item_sql, list(base_params) + cond_params + [rows_per_group]
            ).fetchall()

            b_rows = []  # type: List[Dict[str, Any]]
            b_meta = []  # type: List[Dict[str, Any]]
            for raw in raw_items:
                data, meta = _build_row_dict_and_meta(raw, table, include_rowid)
                b_rows.append(data)
                b_meta.append(meta)

            buckets.append(
                GroupBucket(
                    group_value=gval,
                    display_label=label,
                    is_null=is_null,
                    count=gcnt,
                    rows=b_rows,
                    row_meta=b_meta,
                )
            )
    except sqlite3.Error as exc:
        raise translate_sqlite_error(exc, action="grouping '%s'" % table.name)

    return buckets, filtered_count, total_groups


def fetch_foreign_key_options(
    conn: sqlite3.Connection,
    schema: DatabaseSchema,
    target_table_name: str,
    target_column_name: str,
    search: str = "",
    limit: int = 100,
) -> List[Dict[str, str]]:
    """Fetch safe dropdown options for a foreign key column."""
    target_table = schema.get(target_table_name)
    if target_table is None:
        return []

    if not target_column_name:
        if len(target_table.pk_columns) == 1:
            target_column_name = target_table.pk_columns[0].name
        elif target_table.columns:
            target_column_name = target_table.columns[0].name
        else:
            return []

    if target_column_name not in target_table.column_map:
        return []

    # Pick a human-readable display column if one exists.
    preferred_names = ("name", "title", "full_name", "label", "email", "username", "code")
    display_col = None  # type: Optional[str]
    for col in target_table.columns:
        if col.name == target_column_name:
            continue
        if col.affinity == "TEXT" and col.name.lower() in preferred_names:
            display_col = col.name
            break
    if display_col is None:
        for col in target_table.columns:
            if col.name != target_column_name and col.affinity == "TEXT":
                display_col = col.name
                break

    q_table = quote_ident(target_table.name)
    q_val = quote_ident(target_column_name)
    if display_col:
        q_disp = quote_ident(display_col)
        select_expr = "%s AS __fk_val, %s AS __fk_label" % (q_val, q_disp)
    else:
        select_expr = "%s AS __fk_val, %s AS __fk_label" % (q_val, q_val)

    params = []  # type: List[Any]
    where_sql = ""
    if search and search.strip():
        escaped = escape_like_pattern(search.strip())
        pattern = "%%%s%%" % escaped
        if display_col:
            where_sql = "WHERE CAST(%s AS TEXT) LIKE ? ESCAPE '\\' OR CAST(%s AS TEXT) LIKE ? ESCAPE '\\'" % (
                q_val,
                quote_ident(display_col),
            )
            params.extend([pattern, pattern])
        else:
            where_sql = "WHERE CAST(%s AS TEXT) LIKE ? ESCAPE '\\'" % q_val
            params.append(pattern)

    sql = "SELECT %s FROM %s %s ORDER BY __fk_label ASC LIMIT ?" % (
        select_expr,
        q_table,
        where_sql,
    )
    params.append(max(1, min(limit, 500)))

    try:
        rows = conn.execute(sql, params).fetchall()
    except sqlite3.Error:
        return []

    options = []  # type: List[Dict[str, str]]
    for row in rows:
        raw_val = row["__fk_val"]
        if raw_val is None or isinstance(raw_val, (bytes, bytearray, memoryview)):
            continue
        raw_label = row["__fk_label"]
        val_str = str(raw_val)
        if display_col and raw_label is not None and str(raw_label) != val_str:
            label_str = "%s (#%s)" % (raw_label, val_str)
        else:
            label_str = val_str
        options.append({"value": val_str, "label": label_str})
    return options


def parse_filters_from_args(args: Any) -> Tuple[List[FilterClause], List[FilterGroup], str]:
    """Extract filter clauses and optional AND/OR groups from Flask request.args."""
    fields = args.getlist("f_field")
    ops = args.getlist("f_op")
    vals = args.getlist("f_val")
    vals2 = args.getlist("f_val2")

    filters = []  # type: List[FilterClause]
    for idx in range(max(len(fields), len(ops))):
        field = (fields[idx] if idx < len(fields) else "").strip()
        op = (ops[idx] if idx < len(ops) else "eq").strip()
        val = vals[idx] if idx < len(vals) else ""
        val2 = vals2[idx] if idx < len(vals2) else ""
        if field:
            filters.append(FilterClause(field=field, op=op, value=val, value2=val2))

    # Optional grouped clauses: fg_group[], fg_logic_<id>, fg_field_<id>[], etc.
    filter_groups = []  # type: List[FilterGroup]
    group_ids = args.getlist("fg_id")
    seen_ids = []  # type: List[str]
    for gid in group_ids:
        if gid and gid not in seen_ids:
            seen_ids.append(gid)
    for gid in seen_ids[:10]:
        logic = args.get("fg_logic_%s" % gid, "OR").upper()
        if logic not in ("AND", "OR"):
            logic = "OR"
        g_fields = args.getlist("fg_field_%s" % gid)
        g_ops = args.getlist("fg_op_%s" % gid)
        g_vals = args.getlist("fg_val_%s" % gid)
        g_vals2 = args.getlist("fg_val2_%s" % gid)
        g_clauses = []  # type: List[FilterClause]
        for idx in range(len(g_fields)):
            f_name = g_fields[idx].strip()
            f_op = (g_ops[idx] if idx < len(g_ops) else "eq").strip()
            f_val = g_vals[idx] if idx < len(g_vals) else ""
            f_val2 = g_vals2[idx] if idx < len(g_vals2) else ""
            if f_name:
                g_clauses.append(FilterClause(field=f_name, op=f_op, value=f_val, value2=f_val2))
        if g_clauses:
            filter_groups.append(FilterGroup(logic=logic, clauses=g_clauses))

    group_join_logic = args.get("fg_join", "AND").upper()
    if group_join_logic not in ("AND", "OR"):
        group_join_logic = "AND"

    return filters, filter_groups, group_join_logic


def parse_sorts_from_args(args: Any) -> List[SortRule]:
    """Extract multi-column sort rules from Flask request.args."""
    fields = args.getlist("s_field")
    dirs = args.getlist("s_dir")
    sorts = []  # type: List[SortRule]
    for idx in range(len(fields)):
        field = fields[idx].strip()
        if not field:
            continue
        direction = (dirs[idx] if idx < len(dirs) else "ASC").strip().upper()
        if direction not in ("ASC", "DESC"):
            direction = "ASC"
        sorts.append(SortRule(field=field, direction=direction))
    return sorts
