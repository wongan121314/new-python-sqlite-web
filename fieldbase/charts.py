# -*- coding: utf-8 -*-
"""Visual chart builder backend, safe aggregation engine, and dashboard storage.

Security model:
- Visual mode validates all table/column identifiers against live SQLite schema
  metadata and quotes identifiers safely with quote_ident(). Filter values use
  parameterized SQL placeholders.
- Optional Custom SQL mode only accepts strictly read-only statements verified
  by fieldbase.sql_workspace.classify_sql() (never mutations, ATTACH, or sqlite_* writes).
- Optional transform script mode uses a tiny line-based DSL with zero eval()/exec().
- Saved charts persist in __app_meta under key 'saved_charts' without altering user tables.
"""

import json
import re
import secrets
import sqlite3
from typing import Any, Dict, List, Optional, Tuple

from fieldbase.db import (
    DatabaseSchema,
    NotFoundError,
    ReadOnlyError,
    ValidationError,
    transaction,
)
from fieldbase.metadata import check_metadata_status, utc_now_iso
from fieldbase.security import quote_ident
from fieldbase.sql_workspace import classify_sql, execute_sql_statement


CHART_TYPES = ("bar", "line", "pie", "area", "scatter")
AGGREGATIONS = ("count", "sum", "avg", "min", "max")
CHART_MODES = ("visual", "sql")
FILTER_OPS = ("eq", "neq", "contains", "gt", "lt", "is_not_empty")
META_KEY_CHARTS = "saved_charts"
MAX_SERIES_POINTS = 250
MAX_SCRIPT_LINES = 20

COLOR_PALETTES = {
    "fieldbase": ["#2c4c86", "#1d6b66", "#c2801a", "#a63a3a", "#6b3e82", "#3a7d52"],
    "ocean": ["#1d4e89", "#007ea7", "#00a896", "#4ea8de", "#5e60ce", "#74c69d"],
    "earth": ["#5f6f52", "#a98467", "#b5654d", "#d4a373", "#6c584c", "#8f9b78"],
    "warm": ["#9e2f2f", "#c95d28", "#d8973c", "#5c4d7d", "#2c4c86", "#3d7a64"],
}

_SAFE_HEX_RE = re.compile(r"^#[0-9a-fA-F]{6}$")
_FILTER_NUM_RE = re.compile(r"^filter_(gt|lt|min|max)\(\s*(-?\d+(?:\.\d+)?)\s*\)\s*;?$")
_SCALE_RE = re.compile(r"^scale\(\s*(-?\d+(?:\.\d+)?)\s*\)\s*;?$")
_ROUND_RE = re.compile(r"^round\(\s*(\d{1,2})\s*\)\s*;?$")
_LIMIT_RE = re.compile(r"^limit\(\s*(\d{1,3})\s*\)\s*;?$")
_SORT_RE = re.compile(r'^sort\(\s*["\'](asc|desc|label)["\']\s*\)\s*;?$')
_LABEL_PREFIX_RE = re.compile(r'^label_prefix\(\s*["\']([^"\']{0,24})["\']\s*\)\s*;?$')
_LABEL_SUFFIX_RE = re.compile(r'^label_suffix\(\s*["\']([^"\']{0,24})["\']\s*\)\s*;?$')


def validate_transform_script(script: str) -> List[str]:
    """Validate safe chart transform DSL lines; returns list of error messages."""
    errors = []  # type: List[str]
    if not script or not script.strip():
        return errors
    lines = [ln.strip() for ln in script.splitlines()]
    if len(lines) > MAX_SCRIPT_LINES:
        return ["Transform script exceeds %d-line limit." % MAX_SCRIPT_LINES]
    for idx, line in enumerate(lines, start=1):
        if not line or line.startswith("//"):
            continue
        if (
            _FILTER_NUM_RE.match(line)
            or _SCALE_RE.match(line)
            or _ROUND_RE.match(line)
            or _LIMIT_RE.match(line)
            or _SORT_RE.match(line)
            or _LABEL_PREFIX_RE.match(line)
            or _LABEL_SUFFIX_RE.match(line)
        ):
            continue
        errors.append("Line %d is not allowed in the chart transform sandbox: %s" % (idx, line[:80]))
    return errors


def apply_transform_script(
    points: List[Dict[str, Any]],
    script: str,
) -> Tuple[List[Dict[str, Any]], Optional[str]]:
    """Apply safe sandboxed transforms to aggregated [{label, value, ...}] points."""
    if not script or not script.strip():
        return points, None
    errs = validate_transform_script(script)
    if errs:
        return points, errs[0]

    out = [dict(p) for p in points]
    for raw_line in script.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("//"):
            continue
        m_f = _FILTER_NUM_RE.match(line)
        if m_f:
            op = m_f.group(1)
            thresh = float(m_f.group(2))
            if op == "gt":
                out = [p for p in out if float(p.get("value", 0)) > thresh]
            elif op == "lt":
                out = [p for p in out if float(p.get("value", 0)) < thresh]
            elif op == "min":
                out = [p for p in out if float(p.get("value", 0)) >= thresh]
            elif op == "max":
                out = [p for p in out if float(p.get("value", 0)) <= thresh]
            continue
        m_sc = _SCALE_RE.match(line)
        if m_sc:
            factor = float(m_sc.group(1))
            for p in out:
                if isinstance(p.get("value"), (int, float)):
                    p["value"] = p["value"] * factor
            continue
        m_rd = _ROUND_RE.match(line)
        if m_rd:
            dec = min(6, int(m_rd.group(1)))
            for p in out:
                if isinstance(p.get("value"), (int, float)):
                    p["value"] = round(float(p["value"]), dec)
            continue
        m_lim = _LIMIT_RE.match(line)
        if m_lim:
            lim = max(1, min(MAX_SERIES_POINTS, int(m_lim.group(1))))
            out = out[:lim]
            continue
        m_sort = _SORT_RE.match(line)
        if m_sort:
            direction = m_sort.group(1)
            if direction == "asc":
                out.sort(key=lambda p: float(p.get("value", 0)))
            elif direction == "desc":
                out.sort(key=lambda p: float(p.get("value", 0)), reverse=True)
            else:
                out.sort(key=lambda p: str(p.get("label", "")))
            continue
        m_pre = _LABEL_PREFIX_RE.match(line)
        if m_pre:
            prefix = m_pre.group(1)
            for p in out:
                p["label"] = prefix + str(p.get("label", ""))
            continue
        m_suf = _LABEL_SUFFIX_RE.match(line)
        if m_suf:
            suffix = m_suf.group(1)
            for p in out:
                p["label"] = str(p.get("label", "")) + suffix
            continue
    return out, None


def validate_chart_config(raw: Dict[str, Any], schema: DatabaseSchema) -> Dict[str, Any]:
    """Validate and normalize a chart configuration dict."""
    title = str(raw.get("title") or "").strip()[:120]
    if not title:
        raise ValidationError("Chart title is required.")

    mode = str(raw.get("mode") or "visual").strip().lower()
    if mode not in CHART_MODES:
        raise ValidationError("Chart mode must be 'visual' or 'sql'.")

    chart_type = str(raw.get("chart_type") or "bar").strip().lower()
    if chart_type not in CHART_TYPES:
        raise ValidationError("Unsupported chart type '%s'." % chart_type)

    palette = str(raw.get("color_palette") or "fieldbase").strip().lower()
    if palette not in COLOR_PALETTES:
        palette = "fieldbase"

    custom_color = str(raw.get("custom_color") or "").strip()
    if custom_color and not _SAFE_HEX_RE.match(custom_color):
        custom_color = ""

    transform_script = str(raw.get("transform_script") or "")
    script_errs = validate_transform_script(transform_script)
    if script_errs:
        raise ValidationError(script_errs[0])

    x_label = str(raw.get("x_label") or "").strip()[:80]
    y_label = str(raw.get("y_label") or "").strip()[:80]
    show_legend = bool(raw.get("show_legend", True))
    show_values = bool(raw.get("show_values", False))
    on_dashboard = bool(raw.get("on_dashboard", False))

    if mode == "sql":
        sql_query = str(raw.get("sql_query") or "").strip()
        cls = classify_sql(sql_query)
        if cls["kind"] != "read":
            raise ValidationError(
                "Custom chart SQL must be strictly read-only (SELECT/WITH/VALUES). %s" % cls["reason"]
            )
        return {
            "id": str(raw.get("id") or "").strip(),
            "title": title,
            "mode": "sql",
            "sql_query": cls["sql"],
            "source_table": str(raw.get("source_table") or ""),
            "chart_type": chart_type,
            "x_field": str(raw.get("x_field") or "").strip(),
            "y_field": str(raw.get("y_field") or "").strip(),
            "group_field": str(raw.get("group_field") or "").strip(),
            "aggregation": "count",
            "filters": [],
            "x_label": x_label,
            "y_label": y_label,
            "color_palette": palette,
            "custom_color": custom_color,
            "show_legend": show_legend,
            "show_values": show_values,
            "transform_script": transform_script,
            "on_dashboard": on_dashboard,
        }

    # Visual mode
    source_table = str(raw.get("source_table") or "").strip()
    table = schema.get(source_table)
    if table is None or table.is_internal:
        raise ValidationError("Source table or view '%s' was not found." % source_table)

    x_field = str(raw.get("x_field") or "").strip()
    if x_field not in table.column_map:
        raise ValidationError("X-axis field '%s' does not exist on '%s'." % (x_field, source_table))

    aggregation = str(raw.get("aggregation") or "count").strip().lower()
    if aggregation not in AGGREGATIONS:
        raise ValidationError("Unsupported aggregation '%s'." % aggregation)

    y_field = str(raw.get("y_field") or "").strip()
    if aggregation != "count" or chart_type == "scatter":
        if not y_field or y_field not in table.column_map:
            raise ValidationError(
                "Select a valid value (Y-axis) column for '%s' aggregation." % aggregation
            )
    elif y_field and y_field not in table.column_map:
        y_field = ""

    group_field = str(raw.get("group_field") or "").strip()
    if group_field and group_field not in table.column_map:
        raise ValidationError("Grouping field '%s' does not exist on '%s'." % (group_field, source_table))

    cleaned_filters = []  # type: List[Dict[str, str]]
    raw_filters = raw.get("filters") or []
    if isinstance(raw_filters, list):
        for f in raw_filters[:10]:
            if not isinstance(f, dict):
                continue
            fcol = str(f.get("field") or "").strip()
            fop = str(f.get("op") or "eq").strip().lower()
            fval = str(f.get("value") if f.get("value") is not None else "")
            if not fcol or fcol not in table.column_map or fop not in FILTER_OPS:
                continue
            cleaned_filters.append({"field": fcol, "op": fop, "value": fval})

    return {
        "id": str(raw.get("id") or "").strip(),
        "title": title,
        "mode": "visual",
        "sql_query": "",
        "source_table": table.name,
        "chart_type": chart_type,
        "x_field": x_field,
        "y_field": y_field,
        "group_field": group_field,
        "aggregation": aggregation,
        "filters": cleaned_filters,
        "x_label": x_label or x_field,
        "y_label": y_label or (
            ("%s(%s)" % (aggregation.upper(), y_field)) if y_field and aggregation != "count" else "Count"
        ),
        "color_palette": palette,
        "custom_color": custom_color,
        "show_legend": show_legend,
        "show_values": show_values,
        "transform_script": transform_script,
        "on_dashboard": on_dashboard,
    }


def _build_where_clause(filters: List[Dict[str, str]]) -> Tuple[str, List[Any]]:
    clauses = []  # type: List[str]
    params = []  # type: List[Any]
    for f in filters:
        q_col = quote_ident(f["field"])
        op = f["op"]
        val = f["value"]
        if op == "is_not_empty":
            clauses.append("(%s IS NOT NULL AND CAST(%s AS TEXT) != '')" % (q_col, q_col))
        elif op == "eq":
            clauses.append("CAST(%s AS TEXT) = ?" % q_col)
            params.append(val)
        elif op == "neq":
            clauses.append("(%s IS NULL OR CAST(%s AS TEXT) != ?)" % (q_col, q_col))
            params.append(val)
        elif op == "contains":
            escaped = val.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
            clauses.append("CAST(%s AS TEXT) LIKE ? ESCAPE '\\'" % q_col)
            params.append("%" + escaped + "%")
        elif op == "gt":
            try:
                params.append(float(val))
                clauses.append("CAST(%s AS REAL) > ?" % q_col)
            except ValueError:
                continue
        elif op == "lt":
            try:
                params.append(float(val))
                clauses.append("CAST(%s AS REAL) < ?" % q_col)
            except ValueError:
                continue
    if not clauses:
        return "", params
    return "WHERE " + " AND ".join(clauses), params


def build_chart_series(
    conn: sqlite3.Connection,
    schema: DatabaseSchema,
    raw_config: Dict[str, Any],
    row_limit: int = MAX_SERIES_POINTS,
) -> Dict[str, Any]:
    """Execute a validated chart config safely and return normalized chart data."""
    cfg = validate_chart_config(raw_config, schema)
    limit = max(1, min(int(row_limit or MAX_SERIES_POINTS), MAX_SERIES_POINTS))

    if cfg["mode"] == "sql":
        res = execute_sql_statement(conn, cfg["sql_query"], row_limit=limit, confirm_mutation=False, read_only=True)
        cols = res["columns"]
        rows = res["rows"]
        if len(cols) < 2:
            raise ValidationError("Custom chart SQL should return at least 2 columns (label, value).")
        points = []  # type: List[Dict[str, Any]]
        for r in rows:
            lbl = "(NULL)" if r[0] is None else str(r[0])
            try:
                val = float(r[1]) if r[1] is not None else 0.0
            except (ValueError, TypeError):
                val = 0.0
            grp = str(r[2]) if len(r) > 2 and r[2] is not None else "Series 1"
            points.append({"label": lbl, "value": val, "group": grp})
        points, script_err = apply_transform_script(points, cfg["transform_script"])
        if script_err:
            raise ValidationError(script_err)
        return {
            "config": cfg,
            "points": points,
            "scatter_points": [],
            "series_names": sorted(list(set(p["group"] for p in points))) or ["Series 1"],
            "total_points": len(points),
        }

    # Visual mode
    q_table = quote_ident(cfg["source_table"])
    q_x = quote_ident(cfg["x_field"])
    where_sql, params = _build_where_clause(cfg["filters"])

    if cfg["chart_type"] == "scatter":
        q_y = quote_ident(cfg["y_field"])
        if cfg["group_field"]:
            q_g = quote_ident(cfg["group_field"])
            sql = "SELECT %s, %s, %s FROM %s %s LIMIT ?" % (q_x, q_y, q_g, q_table, where_sql)
        else:
            sql = "SELECT %s, %s, NULL FROM %s %s LIMIT ?" % (q_x, q_y, q_table, where_sql)
        raw_rows = conn.execute(sql, tuple(params) + (limit,)).fetchall()
        scatter = []  # type: List[Dict[str, Any]]
        for r in raw_rows:
            try:
                xv = float(r[0])
                yv = float(r[1])
            except (TypeError, ValueError):
                continue
            grp = str(r[2]) if r[2] is not None else cfg["y_field"]
            scatter.append({"x": xv, "y": yv, "label": "%s, %s" % (xv, yv), "group": grp})
        return {
            "config": cfg,
            "points": [],
            "scatter_points": scatter,
            "series_names": sorted(list(set(p["group"] for p in scatter))) or [cfg["y_field"]],
            "total_points": len(scatter),
        }

    agg = cfg["aggregation"]
    if agg == "count":
        agg_expr = "COUNT(*)"
    else:
        q_y = quote_ident(cfg["y_field"])
        agg_expr = "%s(CAST(%s AS REAL))" % (agg.upper(), q_y)

    if cfg["group_field"]:
        q_g = quote_ident(cfg["group_field"])
        sql = "SELECT %s, %s, %s FROM %s %s GROUP BY %s, %s ORDER BY %s ASC LIMIT ?" % (
            q_x, agg_expr, q_g, q_table, where_sql, q_x, q_g, q_x,
        )
    else:
        sql = "SELECT %s, %s, NULL FROM %s %s GROUP BY %s ORDER BY %s ASC LIMIT ?" % (
            q_x, agg_expr, q_table, where_sql, q_x, q_x,
        )

    raw_rows = conn.execute(sql, tuple(params) + (limit,)).fetchall()
    points = []  # type: List[Dict[str, Any]]
    for r in raw_rows:
        lbl = "(NULL)" if r[0] is None else str(r[0])
        val = round(float(r[1]), 4) if r[1] is not None else 0.0
        default_series = cfg["y_field"] if cfg["y_field"] and agg != "count" else "Count"
        grp = str(r[2]) if r[2] is not None else default_series
        points.append({"label": lbl, "value": val, "group": grp})

    points, script_err = apply_transform_script(points, cfg["transform_script"])
    if script_err:
        raise ValidationError(script_err)

    series_names = sorted(list(set(p["group"] for p in points)))
    if not series_names:
        series_names = [cfg["y_field"] or "Count"]

    return {
        "config": cfg,
        "points": points,
        "scatter_points": [],
        "series_names": series_names,
        "total_points": len(points),
    }


def load_charts(conn: sqlite3.Connection, meta_tables: Dict[str, str]) -> List[Dict[str, Any]]:
    status = check_metadata_status(conn, meta_tables)
    if not status.initialized:
        return []
    q_meta = quote_ident(meta_tables["meta"])
    row = conn.execute("SELECT value FROM %s WHERE key = ?" % q_meta, (META_KEY_CHARTS,)).fetchone()
    if not row:
        return []
    try:
        parsed = json.loads(row[0])
        return parsed if isinstance(parsed, list) else []
    except ValueError:
        return []


def _write_charts(conn: sqlite3.Connection, meta_tables: Dict[str, str], charts: List[Dict[str, Any]]) -> None:
    q_meta = quote_ident(meta_tables["meta"])
    now = utc_now_iso()
    with transaction(conn):
        conn.execute(
            "INSERT INTO %s (key, value, updated_at) VALUES (?, ?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at"
            % q_meta,
            (META_KEY_CHARTS, json.dumps(charts), now),
        )


def save_chart(
    conn: sqlite3.Connection,
    meta_tables: Dict[str, str],
    schema: DatabaseSchema,
    raw_config: Dict[str, Any],
    read_only: bool = False,
) -> Dict[str, Any]:
    if read_only:
        raise ReadOnlyError("Cannot save charts in read-only mode.")
    status = check_metadata_status(conn, meta_tables)
    if not status.initialized:
        raise ValidationError("Initialize App Metadata before saving charts.")

    cfg = validate_chart_config(raw_config, schema)
    charts = load_charts(conn, meta_tables)
    chart_id = cfg["id"] or ("cht_" + secrets.token_hex(6))
    cfg["id"] = chart_id
    cfg["updated_at"] = utc_now_iso()

    replaced = False
    for idx, existing in enumerate(charts):
        if existing.get("id") == chart_id:
            charts[idx] = cfg
            replaced = True
            break
    if not replaced:
        charts.insert(0, cfg)
    _write_charts(conn, meta_tables, charts[:100])
    return cfg


def toggle_dashboard_chart(
    conn: sqlite3.Connection,
    meta_tables: Dict[str, str],
    chart_id: str,
    read_only: bool = False,
) -> Dict[str, Any]:
    if read_only:
        raise ReadOnlyError("Cannot update dashboard in read-only mode.")
    charts = load_charts(conn, meta_tables)
    for item in charts:
        if item.get("id") == chart_id:
            item["on_dashboard"] = not bool(item.get("on_dashboard", False))
            item["updated_at"] = utc_now_iso()
            _write_charts(conn, meta_tables, charts)
            return item
    raise NotFoundError("Chart '%s' was not found." % chart_id)


def delete_chart(
    conn: sqlite3.Connection,
    meta_tables: Dict[str, str],
    chart_id: str,
    read_only: bool = False,
) -> None:
    if read_only:
        raise ReadOnlyError("Cannot delete charts in read-only mode.")
    charts = load_charts(conn, meta_tables)
    next_charts = [c for c in charts if c.get("id") != chart_id]
    if len(next_charts) == len(charts):
        raise NotFoundError("Chart '%s' was not found." % chart_id)
    _write_charts(conn, meta_tables, next_charts)
