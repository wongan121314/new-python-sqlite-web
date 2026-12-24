# -*- coding: utf-8 -*-
"""CRUD and validation for saved Data Views stored in __app_views."""

import json
import sqlite3
import uuid
from typing import Any, Dict, List, Optional, Tuple

from fieldbase.config import CONFIG_SCHEMA_VERSION
from fieldbase.db import (
    NotFoundError,
    ReadOnlyError,
    TableSchema,
    ValidationError,
    transaction,
    translate_sqlite_error,
)
from fieldbase.metadata import check_metadata_status, safe_load_json_config, utc_now_iso
from fieldbase.queries import FilterClause, FilterGroup, SortRule, VALID_OPERATOR_KEYS
from fieldbase.security import quote_ident


VIEW_TYPES = ("table", "list", "grid", "grouped")


def _default_view_config(table: TableSchema) -> Dict[str, Any]:
    cols = table.column_names
    return {
        "version": CONFIG_SCHEMA_VERSION,
        "view_type": "table",
        "visible_columns": list(cols),
        "column_labels": {},
        "column_widths": {},
        "filters": [],
        "filter_groups": [],
        "group_join_logic": "AND",
        "sorts": [],
        "group_by": "",
        "page_size": 25,
        "card_title_column": cols[0] if cols else "",
        "card_subtitle_column": cols[1] if len(cols) > 1 else "",
        "card_columns": cols[:5],
    }


def validate_view_config(
    raw_config: Dict[str, Any],
    table: TableSchema,
    max_page_size: int = 200,
) -> Dict[str, Any]:
    """Validate and normalize a saved view configuration against live schema."""
    if not isinstance(raw_config, dict):
        raise ValidationError("View configuration must be a valid object.")

    col_set = set(table.column_names)
    view_type = str(raw_config.get("view_type", "table")).strip().lower()
    if view_type not in VIEW_TYPES:
        raise ValidationError("Unsupported view type '%s'." % view_type)

    raw_visible = raw_config.get("visible_columns")
    visible_columns = []  # type: List[str]
    if isinstance(raw_visible, list):
        for col in raw_visible:
            if isinstance(col, str) and col in col_set and col not in visible_columns:
                visible_columns.append(col)
    if not visible_columns:
        visible_columns = list(table.column_names)

    column_labels = {}  # type: Dict[str, str]
    raw_labels = raw_config.get("column_labels")
    if isinstance(raw_labels, dict):
        for col, label in raw_labels.items():
            if col in col_set and isinstance(label, str) and label.strip():
                column_labels[col] = label.strip()[:80]

    column_widths = {}  # type: Dict[str, str]
    raw_widths = raw_config.get("column_widths")
    if isinstance(raw_widths, dict):
        for col, width in raw_widths.items():
            if col in col_set and width not in (None, ""):
                try:
                    px = int(str(width).replace("px", "").strip())
                    if 48 <= px <= 800:
                        column_widths[col] = "%dpx" % px
                except ValueError:
                    pass

    filters = []  # type: List[Dict[str, str]]
    for item in raw_config.get("filters", []) if isinstance(raw_config.get("filters"), list) else []:
        if not isinstance(item, dict):
            continue
        field = str(item.get("field", "")).strip()
        op = str(item.get("op", "eq")).strip()
        if field in col_set and op in VALID_OPERATOR_KEYS:
            filters.append({
                "field": field,
                "op": op,
                "value": str(item.get("value", "")),
                "value2": str(item.get("value2", "")),
            })

    filter_groups = []  # type: List[Dict[str, Any]]
    raw_groups = raw_config.get("filter_groups", [])
    if isinstance(raw_groups, list):
        for grp in raw_groups[:10]:
            if not isinstance(grp, dict):
                continue
            logic = "OR" if str(grp.get("logic", "OR")).upper() == "OR" else "AND"
            g_clauses = []  # type: List[Dict[str, str]]
            for item in grp.get("clauses", []) if isinstance(grp.get("clauses"), list) else []:
                if not isinstance(item, dict):
                    continue
                field = str(item.get("field", "")).strip()
                op = str(item.get("op", "eq")).strip()
                if field in col_set and op in VALID_OPERATOR_KEYS:
                    g_clauses.append({
                        "field": field,
                        "op": op,
                        "value": str(item.get("value", "")),
                        "value2": str(item.get("value2", "")),
                    })
            if g_clauses:
                filter_groups.append({"logic": logic, "clauses": g_clauses})

    group_join_logic = "OR" if str(raw_config.get("group_join_logic", "AND")).upper() == "OR" else "AND"

    sorts = []  # type: List[Dict[str, str]]
    for item in raw_config.get("sorts", []) if isinstance(raw_config.get("sorts"), list) else []:
        if not isinstance(item, dict):
            continue
        field = str(item.get("field", "")).strip()
        direction = "DESC" if str(item.get("direction", "ASC")).upper() == "DESC" else "ASC"
        if field in col_set:
            sorts.append({"field": field, "direction": direction})

    group_by = str(raw_config.get("group_by", "") or "").strip()
    if group_by and group_by not in col_set:
        group_by = ""
    if view_type == "grouped" and not group_by and table.columns:
        group_by = table.columns[0].name

    try:
        page_size = int(raw_config.get("page_size", 25))
    except (TypeError, ValueError):
        page_size = 25
    page_size = max(1, min(page_size, max_page_size))

    card_title = str(raw_config.get("card_title_column", "") or "").strip()
    if card_title not in col_set:
        card_title = visible_columns[0] if visible_columns else ""
    card_subtitle = str(raw_config.get("card_subtitle_column", "") or "").strip()
    if card_subtitle not in col_set:
        card_subtitle = visible_columns[1] if len(visible_columns) > 1 else ""

    raw_card_cols = raw_config.get("card_columns")
    card_columns = []  # type: List[str]
    if isinstance(raw_card_cols, list):
        for col in raw_card_cols:
            if isinstance(col, str) and col in col_set and col not in card_columns:
                card_columns.append(col)
    if not card_columns:
        card_columns = visible_columns[:5]

    return {
        "version": CONFIG_SCHEMA_VERSION,
        "view_type": view_type,
        "visible_columns": visible_columns,
        "column_labels": column_labels,
        "column_widths": column_widths,
        "filters": filters,
        "filter_groups": filter_groups,
        "group_join_logic": group_join_logic,
        "sorts": sorts,
        "group_by": group_by,
        "page_size": page_size,
        "card_title_column": card_title,
        "card_subtitle_column": card_subtitle,
        "card_columns": card_columns,
    }


def list_views(
    conn: sqlite3.Connection,
    meta_tables: Dict[str, str],
    target_table: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """Return saved views, tolerating malformed JSON rows safely."""
    status = check_metadata_status(conn, meta_tables)
    if not status.initialized:
        return []

    q_views = quote_ident(meta_tables["views"])
    try:
        if target_table:
            rows = conn.execute(
                "SELECT id, name, target_table, config_version, config_json, created_at, updated_at "
                "FROM %s WHERE target_table = ? ORDER BY lower(name), name" % q_views,
                (target_table,),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT id, name, target_table, config_version, config_json, created_at, updated_at "
                "FROM %s ORDER BY target_table, lower(name), name" % q_views
            ).fetchall()
    except sqlite3.Error as exc:
        raise translate_sqlite_error(exc, action="listing saved views")

    results = []  # type: List[Dict[str, Any]]
    for row in rows:
        cfg, err = safe_load_json_config(row["config_json"])
        results.append({
            "id": str(row["id"]),
            "name": str(row["name"]),
            "target_table": str(row["target_table"]),
            "config_version": int(row["config_version"]),
            "config": cfg or {},
            "config_error": err,
            "created_at": str(row["created_at"]),
            "updated_at": str(row["updated_at"]),
        })
    return results


def get_view(
    conn: sqlite3.Connection,
    meta_tables: Dict[str, str],
    view_id: str,
) -> Dict[str, Any]:
    """Fetch a single saved view by ID."""
    status = check_metadata_status(conn, meta_tables)
    if not status.initialized:
        raise NotFoundError("Saved views require Fieldbase metadata initialization.")

    q_views = quote_ident(meta_tables["views"])
    try:
        row = conn.execute(
            "SELECT id, name, target_table, config_version, config_json, created_at, updated_at "
            "FROM %s WHERE id = ?" % q_views,
            (view_id,),
        ).fetchone()
    except sqlite3.Error as exc:
        raise translate_sqlite_error(exc, action="loading saved view")

    if row is None:
        raise NotFoundError("Saved view not found.")

    cfg, err = safe_load_json_config(row["config_json"])
    return {
        "id": str(row["id"]),
        "name": str(row["name"]),
        "target_table": str(row["target_table"]),
        "config_version": int(row["config_version"]),
        "config": cfg or {},
        "config_error": err,
        "created_at": str(row["created_at"]),
        "updated_at": str(row["updated_at"]),
    }


def save_view(
    conn: sqlite3.Connection,
    meta_tables: Dict[str, str],
    name: str,
    table: TableSchema,
    raw_config: Dict[str, Any],
    view_id: Optional[str] = None,
    read_only: bool = False,
    max_page_size: int = 200,
) -> str:
    """Create or update a saved view configuration inside a transaction."""
    if read_only:
        raise ReadOnlyError("Cannot save views in read-only mode.")
    status = check_metadata_status(conn, meta_tables)
    if not status.initialized:
        raise ReadOnlyError(
            "Initialize Fieldbase metadata tables before saving custom views."
        )

    clean_name = (name or "").strip()
    if not clean_name:
        raise ValidationError("View name is required.", field_errors={"name": "Enter a name for this view."})
    if len(clean_name) > 100:
        raise ValidationError("View name must be 100 characters or fewer.")

    cfg = validate_view_config(raw_config, table, max_page_size=max_page_size)
    now = utc_now_iso()
    q_views = quote_ident(meta_tables["views"])
    payload = json.dumps(cfg, sort_keys=True)

    try:
        with transaction(conn):
            if view_id:
                cursor = conn.execute(
                    "UPDATE %s SET name = ?, config_version = ?, config_json = ?, updated_at = ? "
                    "WHERE id = ? AND target_table = ?" % q_views,
                    (clean_name, CONFIG_SCHEMA_VERSION, payload, now, view_id, table.name),
                )
                if cursor.rowcount == 0:
                    raise NotFoundError("Saved view not found for this table.")
                return view_id
            new_id = uuid.uuid4().hex
            conn.execute(
                "INSERT INTO %s (id, name, target_table, config_version, config_json, created_at, updated_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?)" % q_views,
                (new_id, clean_name, table.name, CONFIG_SCHEMA_VERSION, payload, now, now),
            )
            return new_id
    except (NotFoundError, ValidationError, ReadOnlyError):
        raise
    except sqlite3.Error as exc:
        raise translate_sqlite_error(exc, action="saving view")


def rename_view(
    conn: sqlite3.Connection,
    meta_tables: Dict[str, str],
    view_id: str,
    new_name: str,
    read_only: bool = False,
) -> None:
    if read_only:
        raise ReadOnlyError("Cannot rename views in read-only mode.")
    clean_name = (new_name or "").strip()
    if not clean_name:
        raise ValidationError("View name cannot be empty.")
    q_views = quote_ident(meta_tables["views"])
    try:
        with transaction(conn):
            cursor = conn.execute(
                "UPDATE %s SET name = ?, updated_at = ? WHERE id = ?" % q_views,
                (clean_name[:100], utc_now_iso(), view_id),
            )
            if cursor.rowcount == 0:
                raise NotFoundError("Saved view not found.")
    except (NotFoundError, ValidationError, ReadOnlyError):
        raise
    except sqlite3.Error as exc:
        raise translate_sqlite_error(exc, action="renaming view")


def duplicate_view(
    conn: sqlite3.Connection,
    meta_tables: Dict[str, str],
    view_id: str,
    read_only: bool = False,
) -> str:
    if read_only:
        raise ReadOnlyError("Cannot duplicate views in read-only mode.")
    existing = get_view(conn, meta_tables, view_id)
    new_id = uuid.uuid4().hex
    now = utc_now_iso()
    copy_name = ("%s (Copy)" % existing["name"])[:100]
    q_views = quote_ident(meta_tables["views"])
    payload = json.dumps(existing["config"] or {}, sort_keys=True)
    try:
        with transaction(conn):
            conn.execute(
                "INSERT INTO %s (id, name, target_table, config_version, config_json, created_at, updated_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?)" % q_views,
                (new_id, copy_name, existing["target_table"], existing["config_version"], payload, now, now),
            )
            return new_id
    except sqlite3.Error as exc:
        raise translate_sqlite_error(exc, action="duplicating view")


def delete_view(
    conn: sqlite3.Connection,
    meta_tables: Dict[str, str],
    view_id: str,
    read_only: bool = False,
) -> None:
    if read_only:
        raise ReadOnlyError("Cannot delete views in read-only mode.")
    q_views = quote_ident(meta_tables["views"])
    try:
        with transaction(conn):
            cursor = conn.execute("DELETE FROM %s WHERE id = ?" % q_views, (view_id,))
            if cursor.rowcount == 0:
                raise NotFoundError("Saved view not found.")
    except (NotFoundError, ReadOnlyError):
        raise
    except sqlite3.Error as exc:
        raise translate_sqlite_error(exc, action="deleting view")


def view_filters_to_objects(cfg: Dict[str, Any]) -> Tuple[List[FilterClause], List[FilterGroup], List[SortRule]]:
    """Convert stored JSON view filters/sorts into query dataclass objects."""
    filters = [
        FilterClause(
            field=str(item.get("field", "")),
            op=str(item.get("op", "eq")),
            value=str(item.get("value", "")),
            value2=str(item.get("value2", "")),
        )
        for item in cfg.get("filters", [])
        if isinstance(item, dict) and item.get("field")
    ]
    filter_groups = []  # type: List[FilterGroup]
    for grp in cfg.get("filter_groups", []):
        if not isinstance(grp, dict):
            continue
        clauses = [
            FilterClause(
                field=str(item.get("field", "")),
                op=str(item.get("op", "eq")),
                value=str(item.get("value", "")),
                value2=str(item.get("value2", "")),
            )
            for item in grp.get("clauses", [])
            if isinstance(item, dict) and item.get("field")
        ]
        if clauses:
            filter_groups.append(
                FilterGroup(
                    logic="OR" if str(grp.get("logic", "OR")).upper() == "OR" else "AND",
                    clauses=clauses,
                )
            )
    sorts = [
        SortRule(
            field=str(item.get("field", "")),
            direction="DESC" if str(item.get("direction", "ASC")).upper() == "DESC" else "ASC",
        )
        for item in cfg.get("sorts", [])
        if isinstance(item, dict) and item.get("field")
    ]
    return filters, filter_groups, sorts


def default_ephemeral_view(table: TableSchema) -> Dict[str, Any]:
    """Build an unsaved default view configuration for any table."""
    return {
        "id": "",
        "name": "All records",
        "target_table": table.name,
        "config_version": CONFIG_SCHEMA_VERSION,
        "config": _default_view_config(table),
        "config_error": None,
    }
