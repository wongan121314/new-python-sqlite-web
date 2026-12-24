# -*- coding: utf-8 -*-
"""Flask routes for Fieldbase database workbench."""

import io
import json
import os
from typing import Any, Dict, List, Optional
import urllib.parse

from flask import (
    Blueprint,
    Response,
    current_app,
    flash,
    jsonify,
    redirect,
    render_template,
    request,
    send_file,
    session,
    url_for,
)

from fieldbase.attachments import (
    delete_attachment,
    get_attachment,
    list_attachments,
    resolve_attachment_file,
    save_attachment_bytes,
)
from fieldbase.db import (
    FieldbaseError,
    NotFoundError,
    ReadOnlyError,
    ValidationError,
    discover_schema,
    require_table,
    row_count,
)
from fieldbase.forms_service import (
    EDITOR_CHOICES,
    build_default_form_config,
    delete_form,
    duplicate_form,
    get_form,
    group_form_fields_by_section,
    list_forms,
    rename_form,
    save_form,
)
from fieldbase.io_service import (
    SUPPORTED_DELIMITERS,
    SUPPORTED_ENCODINGS,
    export_rows_to_csv,
    export_rows_to_json,
    parse_csv_preview,
    validate_and_import_csv,
)
from fieldbase.metadata import (
    build_metadata_ddl,
    check_metadata_status,
    initialize_metadata,
)
from fieldbase.queries import (
    FILTER_OPERATORS,
    QuerySpec,
    execute_grouped_query,
    execute_query,
    fetch_foreign_key_options,
    parse_filters_from_args,
    parse_sorts_from_args,
)
from fieldbase.records import (
    delete_record,
    encode_row_locator,
    get_record,
    infer_default_editor,
    insert_record,
    update_record,
    validate_submission_against_fields,
)
from fieldbase.security import (
    is_safe_inline_mime,
    resolve_confined_path,
    sanitize_display_filename,
    slugify_identifier,
)
from fieldbase.table_prefs import (
    get_locked_tables,
    get_table_field_options,
    migrate_column_dropped,
    migrate_column_renamed,
    migrate_table_deleted,
    migrate_table_renamed,
    set_column_field_options,
    set_table_deletion_lock,
)
from fieldbase.views_service import (
    VIEW_TYPES,
    default_ephemeral_view,
    delete_view,
    duplicate_view,
    get_view,
    list_views,
    rename_view,
    save_view,
    view_filters_to_objects,
)


bp = Blueprint("fieldbase", __name__)


def _cfg():
    return current_app.config["FIELDBASE"]


def _conn():
    return current_app.get_db()


def _schema_and_meta():
    cfg = _cfg()
    conn = _conn()
    meta_status = check_metadata_status(conn, cfg.metadata_tables)
    schema = discover_schema(conn, list(cfg.metadata_tables.values()))
    return schema, meta_status


def _base_context(active_table: Optional[str] = None, active_tab: str = "data") -> Dict[str, Any]:
    schema, meta_status = _schema_and_meta()
    return {
        "schema": schema,
        "meta_status": meta_status,
        "active_table": active_table,
        "active_tab": active_tab,
        "config": _cfg(),
    }


def _csv_stage_dir() -> str:
    cfg = _cfg()
    stage = os.path.join(cfg.resolved_attachments_dir, ".csv_staging")
    os.makedirs(stage, mode=0o700, exist_ok=True)
    return stage


def _build_record_locators(table, result_rows, result_meta) -> List[str]:
    locators = []  # type: List[str]
    for row, meta in zip(result_rows, result_meta):
        locators.append(encode_row_locator(table, row, rowid=meta.get("rowid")))
    return locators


def _fk_options_for_table(conn, schema, table) -> Dict[str, List[Dict[str, str]]]:
    fk_options = {}  # type: Dict[str, List[Dict[str, str]]]
    for fk in table.foreign_keys:
        if fk.from_column not in fk_options:
            fk_options[fk.from_column] = fetch_foreign_key_options(
                conn,
                schema,
                fk.target_table,
                fk.to_column,
                limit=150,
            )
    return fk_options


@bp.route("/")
def index():
    ctx = _base_context()
    conn = _conn()
    counts = {}  # type: Dict[str, Optional[int]]
    for obj in ctx["schema"].tables + ctx["schema"].views:
        try:
            counts[obj.name] = row_count(conn, obj)
        except FieldbaseError:
            counts[obj.name] = None
    ctx["counts"] = counts
    return render_template("index.html", **ctx)


@bp.route("/metadata/init", methods=["GET", "POST"])
def metadata_init():
    cfg = _cfg()
    conn = _conn()
    ctx = _base_context()
    ddl_items = build_metadata_ddl(cfg.metadata_tables)
    ctx["ddl_items"] = ddl_items

    if request.method == "POST":
        if request.form.get("confirm_init") != "yes":
            flash("Check the confirmation box to initialize Fieldbase metadata tables.", "warning")
            return render_template("metadata_init.html", **ctx), 400
        try:
            status = initialize_metadata(
                conn,
                table_names=cfg.metadata_tables,
                read_only=cfg.read_only,
            )
            flash(
                "Initialized Fieldbase metadata tables (%s)."
                % ", ".join(status.existing_tables),
                "success",
            )
            return redirect(url_for("fieldbase.index"))
        except FieldbaseError as exc:
            flash(exc.user_message, "error")
            ctx = _base_context()
            ctx["ddl_items"] = ddl_items
            return render_template("metadata_init.html", **ctx), exc.status_code

    return render_template("metadata_init.html", **ctx)


@bp.route("/t/<table_name>")
def table_data(table_name: str):
    cfg = _cfg()
    conn = _conn()
    ctx = _base_context(active_table=table_name, active_tab="data")
    table = require_table(ctx["schema"], table_name)

    saved_views = list_views(conn, cfg.metadata_tables, target_table=table.name)
    active_view_id = request.args.get("view_id", "").strip()
    active_view = None
    if active_view_id:
        for sv in saved_views:
            if sv["id"] == active_view_id:
                active_view = sv
                break

    vcfg = active_view["config"] if active_view and not active_view.get("config_error") else default_ephemeral_view(table)["config"]
    view_type = (request.args.get("view") or vcfg.get("view_type") or "table").lower()
    if view_type not in VIEW_TYPES:
        view_type = "table"

    has_url_filters = bool(
        request.args.getlist("f_field")
        or request.args.getlist("fg_id")
        or "reset_filters" in request.args
    )
    if has_url_filters:
        filters, filter_groups, group_join_logic = parse_filters_from_args(request.args)
    else:
        filters, filter_groups, _ = view_filters_to_objects(vcfg)
        group_join_logic = vcfg.get("group_join_logic", "AND")

    has_url_sorts = bool(request.args.getlist("s_field") or "reset_filters" in request.args)
    if has_url_sorts:
        sorts = parse_sorts_from_args(request.args)
    else:
        _, _, sorts = view_filters_to_objects(vcfg)

    search = request.args.get("q", "")
    group_by = request.args.get("group_by") or vcfg.get("group_by") or ""
    if view_type == "grouped" and (not group_by or group_by not in table.column_map):
        if table.columns:
            group_by = table.columns[0].name

    try:
        page = max(1, int(request.args.get("page", 1)))
    except ValueError:
        page = 1
    try:
        page_size = int(request.args.get("page_size") or vcfg.get("page_size") or cfg.default_page_size)
    except ValueError:
        page_size = cfg.default_page_size
    page_size = max(1, min(page_size, cfg.max_page_size))

    spec = QuerySpec(
        filters=filters,
        filter_groups=filter_groups,
        group_join_logic=group_join_logic,
        sorts=sorts,
        search=search,
        page=page,
        page_size=page_size,
        group_by=group_by,
    )

    requested_cols = [c for c in request.args.getlist("cols") if c in table.column_map]
    # Deduplicate while preserving schema/user order
    seen_cols = set()
    deduped_requested = []  # type: List[str]
    for c in requested_cols:
        if c not in seen_cols:
            seen_cols.add(c)
            deduped_requested.append(c)

    if deduped_requested:
        visible_cols = deduped_requested
    else:
        visible_cols = [c for c in vcfg.get("visible_columns", table.column_names) if c in table.column_map]
    if not visible_cols:
        visible_cols = list(table.column_names)

    query_error = None
    result = None
    groups = []
    total_groups = 0
    filtered_count = 0
    locators = []
    group_locators = {}

    try:
        if view_type == "grouped" and group_by:
            groups, filtered_count, total_groups = execute_grouped_query(conn, table, spec)
            for idx, grp in enumerate(groups):
                group_locators[idx] = _build_record_locators(table, grp.rows, grp.row_meta)
        else:
            result = execute_query(conn, table, spec, max_page_size=cfg.max_page_size)
            locators = _build_record_locators(table, result.rows, result.row_meta)
            filtered_count = result.filtered_count
    except FieldbaseError as exc:
        query_error = exc.user_message

    forms = list_forms(conn, cfg.metadata_tables, target_table=table.name)

    ctx.update({
        "table": table,
        "saved_views": saved_views,
        "active_view": active_view,
        "view_config": vcfg,
        "view_type": view_type,
        "visible_cols": visible_cols,
        "column_labels": vcfg.get("column_labels", {}),
        "column_widths": vcfg.get("column_widths", {}),
        "filters": filters,
        "filter_groups": filter_groups,
        "group_join_logic": group_join_logic,
        "sorts": sorts,
        "search": search,
        "group_by": group_by,
        "page": result.page if result else page,
        "page_size": page_size,
        "result": result,
        "locators": locators,
        "groups": groups,
        "group_locators": group_locators,
        "total_groups": total_groups,
        "filtered_count": filtered_count,
        "query_error": query_error,
        "operators": FILTER_OPERATORS,
        "forms": forms,
        "current_query_string": request.query_string.decode("utf-8", errors="ignore"),
    })
    return render_template("table_data.html", **ctx)


@bp.route("/t/<table_name>/schema")
def table_schema(table_name: str):
    from fieldbase.schema_ops import ALLOWED_DECLARED_TYPES

    cfg = _cfg()
    conn = _conn()
    ctx = _base_context(active_table=table_name, active_tab="schema")
    table = require_table(ctx["schema"], table_name)
    field_opts = get_table_field_options(conn, cfg.metadata_tables, table.name, db_path=cfg.resolved_db_path)
    editor_map = {c.name: infer_default_editor(c, c.name in table.fk_by_column) for c in table.columns}
    locked_tables = get_locked_tables(conn, cfg.metadata_tables, db_path=cfg.resolved_db_path)
    ctx.update({
        "table": table,
        "total_rows": row_count(conn, table),
        "declared_types": ALLOWED_DECLARED_TYPES,
        "field_options": field_opts,
        "editor_map": editor_map,
        "is_locked": table.name in locked_tables,
    })
    return render_template("table_schema.html", **ctx)


# ---------- Saved Views ----------

@bp.route("/t/<table_name>/views")
def table_views(table_name: str):
    cfg = _cfg()
    conn = _conn()
    ctx = _base_context(active_table=table_name, active_tab="views")
    table = require_table(ctx["schema"], table_name)
    ctx["table"] = table
    ctx["views"] = list_views(conn, cfg.metadata_tables, target_table=table.name)
    return render_template("table_views.html", **ctx)


@bp.route("/t/<table_name>/views/new", methods=["GET", "POST"])
@bp.route("/t/<table_name>/views/<view_id>/edit", methods=["GET", "POST"])
def view_editor(table_name: str, view_id: Optional[str] = None):
    cfg = _cfg()
    conn = _conn()
    ctx = _base_context(active_table=table_name, active_tab="views")
    table = require_table(ctx["schema"], table_name)

    existing = get_view(conn, cfg.metadata_tables, view_id) if view_id else None
    if existing and existing["target_table"] != table.name:
        raise NotFoundError("Saved view does not belong to this table.")

    if request.method == "POST":
        name = request.form.get("name", "")
        raw_visible = request.form.getlist("visible_columns")
        # Optional explicit ordering via comma-separated JSON array.
        order_json = request.form.get("column_order_json", "").strip()
        if order_json:
            try:
                ordered = json.loads(order_json)
                if isinstance(ordered, list):
                    raw_visible = [c for c in ordered if c in raw_visible] + [
                        c for c in raw_visible if c not in ordered
                    ]
            except ValueError:
                pass

        column_labels = {}  # type: Dict[str, str]
        column_widths = {}  # type: Dict[str, str]
        for col in table.columns:
            lbl = request.form.get("label_%s" % col.name, "").strip()
            wid = request.form.get("width_%s" % col.name, "").strip()
            if lbl:
                column_labels[col.name] = lbl
            if wid:
                column_widths[col.name] = wid

        filters, filter_groups, group_join_logic = parse_filters_from_args(request.form)
        sorts = parse_sorts_from_args(request.form)

        raw_cfg = {
            "view_type": request.form.get("view_type", "table"),
            "visible_columns": raw_visible,
            "column_labels": column_labels,
            "column_widths": column_widths,
            "filters": [f.to_dict() for f in filters],
            "filter_groups": [g.to_dict() for g in filter_groups],
            "group_join_logic": group_join_logic,
            "sorts": [s.to_dict() for s in sorts],
            "group_by": request.form.get("group_by", ""),
            "page_size": request.form.get("page_size", cfg.default_page_size),
            "card_title_column": request.form.get("card_title_column", ""),
            "card_subtitle_column": request.form.get("card_subtitle_column", ""),
            "card_columns": request.form.getlist("card_columns"),
        }
        try:
            saved_id = save_view(
                conn,
                cfg.metadata_tables,
                name=name,
                table=table,
                raw_config=raw_cfg,
                view_id=view_id,
                read_only=cfg.read_only,
                max_page_size=cfg.max_page_size,
            )
            flash("Saved view '%s'." % name.strip(), "success")
            return redirect(url_for("fieldbase.table_data", table_name=table.name, view_id=saved_id))
        except FieldbaseError as exc:
            flash(exc.user_message, "error")

    vcfg = (
        existing["config"]
        if existing and not existing.get("config_error")
        else default_ephemeral_view(table)["config"]
    )
    ctx.update({
        "table": table,
        "view": existing,
        "vcfg": vcfg,
        "view_types": VIEW_TYPES,
        "operators": FILTER_OPERATORS,
    })
    return render_template("view_editor.html", **ctx)


@bp.route("/t/<table_name>/views/<view_id>/duplicate", methods=["POST"])
def view_duplicate(table_name: str, view_id: str):
    cfg = _cfg()
    duplicate_view(_conn(), cfg.metadata_tables, view_id, read_only=cfg.read_only)
    flash("View duplicated.", "success")
    return redirect(url_for("fieldbase.table_views", table_name=table_name))


@bp.route("/t/<table_name>/views/<view_id>/rename", methods=["POST"])
def view_rename(table_name: str, view_id: str):
    cfg = _cfg()
    new_name = request.form.get("new_name", "")
    rename_view(_conn(), cfg.metadata_tables, view_id, new_name, read_only=cfg.read_only)
    flash("View renamed.", "success")
    return redirect(url_for("fieldbase.table_views", table_name=table_name))


@bp.route("/t/<table_name>/views/<view_id>/delete", methods=["POST"])
def view_delete(table_name: str, view_id: str):
    cfg = _cfg()
    delete_view(_conn(), cfg.metadata_tables, view_id, read_only=cfg.read_only)
    flash("Saved view deleted.", "success")
    return redirect(url_for("fieldbase.table_views", table_name=table_name))


# ---------- Form Builder ----------

@bp.route("/t/<table_name>/forms")
def table_forms(table_name: str):
    cfg = _cfg()
    conn = _conn()
    ctx = _base_context(active_table=table_name, active_tab="forms")
    table = require_table(ctx["schema"], table_name)
    ctx["table"] = table
    ctx["forms"] = list_forms(conn, cfg.metadata_tables, target_table=table.name)
    return render_template("table_forms.html", **ctx)


@bp.route("/t/<table_name>/forms/new", methods=["GET", "POST"])
@bp.route("/t/<table_name>/forms/<form_id>/edit", methods=["GET", "POST"])
def form_builder(table_name: str, form_id: Optional[str] = None):
    cfg = _cfg()
    conn = _conn()
    ctx = _base_context(active_table=table_name, active_tab="forms")
    table = require_table(ctx["schema"], table_name)

    existing = get_form(conn, cfg.metadata_tables, form_id) if form_id else None
    if existing and existing["target_table"] != table.name:
        raise NotFoundError("Form does not belong to this table.")

    if request.method == "POST":
        name = request.form.get("name", "")
        description = request.form.get("description", "")
        fields_json = request.form.get("fields_json", "")
        att_fields_json = request.form.get("attachment_fields_json", "[]")
        action = request.form.get("action", "save")

        try:
            if fields_json:
                raw_fields = json.loads(fields_json)
            else:
                raw_fields = []
            raw_att = json.loads(att_fields_json) if att_fields_json.strip() else []
        except ValueError:
            raise ValidationError("Form builder payload was invalid JSON.")

        raw_cfg = {
            "description": description,
            "fields": raw_fields,
            "attachment_fields": raw_att,
        }

        if action == "preview":
            from fieldbase.forms_service import validate_form_config
            validated = validate_form_config(raw_cfg, table)
            sections = group_form_fields_by_section(validated, table)
            ctx.update({
                "table": table,
                "form_name": name or "Untitled Form Preview",
                "form_config": validated,
                "sections": sections,
                "fk_options": _fk_options_for_table(conn, ctx["schema"], table),
                "is_preview": True,
                "raw_fields_json": json.dumps(validated["fields"]),
                "raw_att_json": json.dumps(validated["attachment_fields"]),
            })
            return render_template("form_preview.html", **ctx)

        try:
            saved_id = save_form(
                conn,
                cfg.metadata_tables,
                name=name,
                table=table,
                raw_config=raw_cfg,
                form_id=form_id,
                read_only=cfg.read_only,
            )
            flash("Saved form '%s'." % name.strip(), "success")
            return redirect(url_for("fieldbase.table_forms", table_name=table.name))
        except FieldbaseError as exc:
            flash(exc.user_message, "error")

    default_cfg = build_default_form_config(table)
    table_opts = get_table_field_options(conn, cfg.metadata_tables, table.name, db_path=cfg.resolved_db_path)
    fcfg = existing["config"] if existing and not existing.get("config_error") else default_cfg
    fcfg = _merge_table_field_options(fcfg, table_opts)
    # Include unmapped columns so user can easily add them back.
    included_cols = {f.get("column") for f in fcfg.get("fields", [])}
    available_cols = [c for c in table.columns if c.name not in included_cols]

    ctx.update({
        "table": table,
        "form": existing,
        "fcfg": fcfg,
        "available_cols": available_cols,
        "editor_choices": EDITOR_CHOICES,
        "schema_columns_json": json.dumps([
            {
                "name": c.name,
                "declared_type": c.display_type,
                "affinity": c.affinity,
                "notnull": c.notnull,
                "is_pk": c.is_pk,
                "is_auto_pk": c.is_auto_pk,
                "is_writable": c.is_writable,
                "is_generated": c.is_generated,
                "default_editor": infer_default_editor(c, c.name in table.fk_by_column),
            }
            for c in table.columns
        ]),
    })
    return render_template("form_builder.html", **ctx)


@bp.route("/t/<table_name>/forms/<form_id>/preview")
def form_preview(table_name: str, form_id: str):
    cfg = _cfg()
    conn = _conn()
    ctx = _base_context(active_table=table_name, active_tab="forms")
    table = require_table(ctx["schema"], table_name)
    form = get_form(conn, cfg.metadata_tables, form_id)
    if form["target_table"] != table.name:
        raise NotFoundError("Form does not belong to this table.")
    sections = group_form_fields_by_section(form["config"], table)
    ctx.update({
        "table": table,
        "form_name": form["name"],
        "form_id": form["id"],
        "form_config": form["config"],
        "sections": sections,
        "fk_options": _fk_options_for_table(conn, ctx["schema"], table),
        "is_preview": False,
    })
    return render_template("form_preview.html", **ctx)


@bp.route("/t/<table_name>/forms/<form_id>/duplicate", methods=["POST"])
def form_duplicate(table_name: str, form_id: str):
    duplicate_form(_conn(), _cfg().metadata_tables, form_id, read_only=_cfg().read_only)
    flash("Form duplicated.", "success")
    return redirect(url_for("fieldbase.table_forms", table_name=table_name))


@bp.route("/t/<table_name>/forms/<form_id>/rename", methods=["POST"])
def form_rename(table_name: str, form_id: str):
    rename_form(
        _conn(),
        _cfg().metadata_tables,
        form_id,
        request.form.get("new_name", ""),
        read_only=_cfg().read_only,
    )
    flash("Form renamed.", "success")
    return redirect(url_for("fieldbase.table_forms", table_name=table_name))


@bp.route("/t/<table_name>/forms/<form_id>/delete", methods=["POST"])
def form_delete(table_name: str, form_id: str):
    delete_form(_conn(), _cfg().metadata_tables, form_id, read_only=_cfg().read_only)
    flash("Form deleted.", "success")
    return redirect(url_for("fieldbase.table_forms", table_name=table_name))


# ---------- Record CRUD ----------

def _merge_table_field_options(fcfg: Dict[str, Any], table_opts: Dict[str, Dict[str, Any]]) -> Dict[str, Any]:
    if not table_opts or not isinstance(fcfg, dict):
        return fcfg
    merged_fields = []  # type: List[Dict[str, Any]]
    for field in fcfg.get("fields", []):
        cname = field.get("column", "")
        tbl_o = table_opts.get(cname)
        if isinstance(tbl_o, dict) and tbl_o:
            cur_o = dict(field.get("options") or {})
            for k, v in tbl_o.items():
                if k not in cur_o or cur_o[k] in (None, "", []):
                    cur_o[k] = v
            nf = dict(field)
            nf["options"] = cur_o
            merged_fields.append(nf)
        else:
            merged_fields.append(field)
    out = dict(fcfg)
    out["fields"] = merged_fields
    return out


def _extract_inline_options_from_form(editor: str, form_data, prefix: str = "", suffix: str = "") -> Dict[str, Any]:
    raw = {}  # type: Dict[str, Any]
    if editor == "range":
        r_min = form_data.get("%srange_min%s" % (prefix, suffix), "").strip()
        r_max = form_data.get("%srange_max%s" % (prefix, suffix), "").strip()
        r_step = form_data.get("%srange_step%s" % (prefix, suffix), "").strip()
        r_unit = form_data.get("%srange_unit%s" % (prefix, suffix), "").strip()
        if r_min != "" or r_max != "" or r_step != "" or r_unit != "":
            raw["min"] = r_min if r_min != "" else 0
            raw["max"] = r_max if r_max != "" else 100
            raw["step"] = r_step if r_step != "" else 1
            raw["unit"] = r_unit
            sv_key = "%srange_show_value%s" % (prefix, suffix)
            si_key = "%srange_show_input%s" % (prefix, suffix)
            raw["show_value"] = (form_data.get(sv_key) in ("1", "on", "true", "yes"))
            raw["show_number_input"] = (form_data.get(si_key) in ("1", "on", "true", "yes"))
    elif editor in ("select", "multiselect"):
        ch = form_data.get("%schoices%s" % (prefix, suffix), "").strip()
        if ch:
            raw["choices"] = ch
        if editor == "select":
            dm = form_data.get("%sdisplay_mode%s" % (prefix, suffix), "dropdown").strip()
            if dm or ch:
                raw["display_mode"] = dm
    elif editor in ("file", "camera", "audio", "video", "signature"):
        mt = form_data.get("%smime_types%s" % (prefix, suffix), "").strip()
        exts = form_data.get("%sallowed_exts%s" % (prefix, suffix), "").strip()
        max_mb = form_data.get("%smax_mb%s" % (prefix, suffix), "").strip()
        mult = form_data.get("%smultiple%s" % (prefix, suffix)) in ("1", "on", "true", "yes")
        sm = form_data.get("%sstorage_mode%s" % (prefix, suffix), "managed").strip()
        if mt or exts or max_mb or mult or sm == "blob":
            raw["allowed_mime_types"] = mt
            raw["allowed_extensions"] = exts
            raw["max_file_size_mb"] = max_mb if max_mb != "" else 25
            raw["multiple"] = mult
            raw["storage_mode"] = sm
    return raw


def _read_submitted_field_values(form_data, fields: List[Dict[str, Any]]) -> Dict[str, str]:
    vals = {}  # type: Dict[str, str]
    for field in fields:
        col_name = field["column"]
        editor = field.get("editor", "")
        if editor == "multiselect":
            cb_list = form_data.getlist("%s__choice" % col_name)
            if cb_list:
                vals[col_name] = json.dumps(cb_list)
                continue
        if col_name in form_data:
            vals[col_name] = form_data.get(col_name, "")
    return vals


def _resolve_active_form_config(conn, meta_tables, table, form_id: Optional[str], db_path: str = ""):
    table_opts = get_table_field_options(conn, meta_tables, table.name, db_path=db_path)
    if form_id:
        form = get_form(conn, meta_tables, form_id)
        if form["target_table"] == table.name and not form.get("config_error"):
            return form, _merge_table_field_options(form["config"], table_opts)
    return None, _merge_table_field_options(build_default_form_config(table), table_opts)


@bp.route("/t/<table_name>/records/new", methods=["GET", "POST"])
def record_new(table_name: str):
    cfg = _cfg()
    conn = _conn()
    ctx = _base_context(active_table=table_name, active_tab="data")
    table = require_table(ctx["schema"], table_name, allow_internal=False, allow_metadata=False)

    if cfg.read_only:
        raise ReadOnlyError("Cannot create records while Fieldbase is in read-only mode.")
    if not table.can_insert:
        raise ReadOnlyError("This database object does not support creating records.")

    form_id = request.values.get("form_id", "").strip() or None
    active_form, fcfg = _resolve_active_form_config(conn, cfg.metadata_tables, table, form_id, db_path=cfg.resolved_db_path)
    sections = group_form_fields_by_section(fcfg, table)
    forms = list_forms(conn, cfg.metadata_tables, target_table=table.name)
    fk_options = _fk_options_for_table(conn, ctx["schema"], table)

    submitted_vals = {}  # type: Dict[str, str]
    field_errors = {}  # type: Dict[str, str]

    if request.method == "POST":
        submitted_vals = _read_submitted_field_values(request.form, fcfg.get("fields", []))
        submitted_nulls = request.form.getlist("null_field")

        cleaned, field_errors = validate_submission_against_fields(
            table,
            fcfg.get("fields", []),
            submitted_vals,
            submitted_nulls,
            submitted_present=request.form.getlist("present_field") or None,
            is_edit=False,
        )
        if not field_errors:
            try:
                insert_record(conn, table, cleaned, read_only=cfg.read_only)
                flash("Record created in '%s'." % table.name, "success")
                return redirect(url_for("fieldbase.table_data", table_name=table.name))
            except FieldbaseError as exc:
                flash(exc.user_message, "error")

    ctx.update({
        "table": table,
        "mode": "create",
        "forms": forms,
        "active_form": active_form,
        "form_config": fcfg,
        "sections": sections,
        "fk_options": fk_options,
        "record": submitted_vals,
        "record_types": {},
        "locator": "",
        "field_errors": field_errors,
        "attachments_by_field": {},
    })
    return render_template("record_form.html", **ctx)


@bp.route("/t/<table_name>/records/view")
def record_detail(table_name: str):
    cfg = _cfg()
    conn = _conn()
    ctx = _base_context(active_table=table_name, active_tab="data")
    table = require_table(ctx["schema"], table_name)
    locator = request.args.get("pk", "")
    record, record_types, rowid_val = get_record(conn, table, locator)

    attachments = list_attachments(
        conn,
        cfg.metadata_tables,
        owner_table=table.name,
        record_locator=locator,
    )
    forms = list_forms(conn, cfg.metadata_tables, target_table=table.name)

    ctx.update({
        "table": table,
        "record": record,
        "record_types": record_types,
        "locator": locator,
        "rowid_val": rowid_val,
        "attachments": attachments,
        "forms": forms,
    })
    return render_template("record_detail.html", **ctx)


@bp.route("/t/<table_name>/records/edit", methods=["GET", "POST"])
def record_edit(table_name: str):
    cfg = _cfg()
    conn = _conn()
    ctx = _base_context(active_table=table_name, active_tab="data")
    table = require_table(ctx["schema"], table_name, allow_internal=False, allow_metadata=False)

    if cfg.read_only:
        raise ReadOnlyError("Cannot edit records while Fieldbase is in read-only mode.")
    if not table.can_address_rows:
        raise ReadOnlyError(
            "This table has no reliable row identifier (primary key or rowid), so editing is disabled."
        )

    locator = request.values.get("pk", "")
    record, record_types, rowid_val = get_record(conn, table, locator)
    form_id = request.values.get("form_id", "").strip() or None
    active_form, fcfg = _resolve_active_form_config(conn, cfg.metadata_tables, table, form_id, db_path=cfg.resolved_db_path)
    sections = group_form_fields_by_section(fcfg, table)
    forms = list_forms(conn, cfg.metadata_tables, target_table=table.name)
    fk_options = _fk_options_for_table(conn, ctx["schema"], table)

    field_errors = {}  # type: Dict[str, str]
    display_record = dict(record)

    if request.method == "POST":
        submitted_vals = _read_submitted_field_values(request.form, fcfg.get("fields", []))
        for k, v in submitted_vals.items():
            display_record[k] = v
        submitted_nulls = request.form.getlist("null_field")
        present_fields = request.form.getlist("present_field")

        cleaned, field_errors = validate_submission_against_fields(
            table,
            fcfg.get("fields", []),
            submitted_vals,
            submitted_nulls,
            submitted_present=present_fields,
            is_edit=True,
        )
        if not field_errors:
            try:
                update_record(conn, table, locator, cleaned, read_only=cfg.read_only)
                # Compute updated locator in case a PK column was changed.
                merged = dict(record)
                merged.update(cleaned)
                new_locator = encode_row_locator(table, merged, rowid=rowid_val) or locator
                flash("Record updated.", "success")
                return redirect(url_for("fieldbase.record_detail", table_name=table.name, pk=new_locator))
            except FieldbaseError as exc:
                flash(exc.user_message, "error")

    all_atts = list_attachments(conn, cfg.metadata_tables, owner_table=table.name, record_locator=locator)
    atts_by_field = {}  # type: Dict[str, List[Dict[str, Any]]]
    for att in all_atts:
        atts_by_field.setdefault(att["field_name"], []).append(att)

    ctx.update({
        "table": table,
        "mode": "edit",
        "forms": forms,
        "active_form": active_form,
        "form_config": fcfg,
        "sections": sections,
        "fk_options": fk_options,
        "record": display_record,
        "record_types": record_types,
        "locator": locator,
        "field_errors": field_errors,
        "attachments_by_field": atts_by_field,
    })
    return render_template("record_form.html", **ctx)


@bp.route("/t/<table_name>/records/delete", methods=["POST"])
def record_delete(table_name: str):
    cfg = _cfg()
    conn = _conn()
    schema, _ = _schema_and_meta()
    table = require_table(schema, table_name, allow_internal=False, allow_metadata=False)
    locator = request.form.get("pk", "")
    delete_record(conn, table, locator, read_only=cfg.read_only)
    flash("Record deleted.", "success")
    return redirect(url_for("fieldbase.table_data", table_name=table.name))


@bp.route("/t/<table_name>/records/blob")
def record_blob_download(table_name: str):
    conn = _conn()
    schema, _ = _schema_and_meta()
    table = require_table(schema, table_name)
    locator = request.args.get("pk", "")
    col_name = request.args.get("col", "")
    if col_name not in table.column_map:
        raise NotFoundError("Column not found.")

    record, _, _ = get_record(conn, table, locator)
    val = record.get(col_name)
    if not isinstance(val, (bytes, bytearray, memoryview)):
        raise NotFoundError("This cell does not contain binary BLOB data.")

    data = bytes(val)
    download_name = "%s_%s.bin" % (slugify_identifier(table.name), slugify_identifier(col_name))
    resp = send_file(
        io.BytesIO(data),
        mimetype="application/octet-stream",
        as_attachment=True,
        download_name=download_name,
    )
    resp.headers["X-Content-Type-Options"] = "nosniff"
    resp.headers["Cache-Control"] = "no-store"
    return resp


# ---------- Print Views ----------

@bp.route("/t/<table_name>/records/print")
def record_print(table_name: str):
    cfg = _cfg()
    conn = _conn()
    schema, _ = _schema_and_meta()
    table = require_table(schema, table_name)
    locator = request.args.get("pk", "")
    record, record_types, _ = get_record(conn, table, locator)
    attachments = list_attachments(conn, cfg.metadata_tables, owner_table=table.name, record_locator=locator)
    return render_template(
        "record_print.html",
        table=table,
        record=record,
        record_types=record_types,
        attachments=attachments,
    )


@bp.route("/t/<table_name>/print")
def table_print(table_name: str):
    cfg = _cfg()
    conn = _conn()
    schema, _ = _schema_and_meta()
    table = require_table(schema, table_name)
    filters, filter_groups, group_join_logic = parse_filters_from_args(request.args)
    sorts = parse_sorts_from_args(request.args)
    spec = QuerySpec(
        filters=filters,
        filter_groups=filter_groups,
        group_join_logic=group_join_logic,
        sorts=sorts,
        search=request.args.get("q", ""),
        page=1,
        page_size=cfg.max_page_size,
    )
    result = execute_query(conn, table, spec, max_page_size=cfg.max_page_size, fetch_all=False)
    return render_template("table_print.html", table=table, result=result)


# ---------- Attachments ----------

@bp.route("/t/<table_name>/attachments/upload", methods=["POST"])
def attachment_upload(table_name: str):
    cfg = _cfg()
    conn = _conn()
    schema, _ = _schema_and_meta()
    table = require_table(schema, table_name, allow_internal=False, allow_metadata=False)

    locator = request.form.get("pk", "").strip()
    field_name = request.form.get("field_name", "attachments").strip() or "attachments"
    allow_multiple = request.form.get("allow_multiple", "1") != "0"

    if not locator:
        raise ValidationError("Save the record before uploading attachments.")
    # Verify owning record actually exists.
    get_record(conn, table, locator)

    uploaded = request.files.get("file")
    if uploaded is None or not uploaded.filename:
        flash("Select a file to upload.", "warning")
        return redirect(url_for("fieldbase.record_detail", table_name=table.name, pk=locator))

    data = uploaded.read(cfg.max_upload_bytes + 1)
    if len(data) > cfg.max_upload_bytes:
        raise ValidationError("File exceeds the configured %d MB upload limit." % cfg.max_upload_mb)

    att = save_attachment_bytes(
        conn,
        cfg.metadata_tables,
        storage_dir=cfg.resolved_attachments_dir,
        owner_table=table.name,
        record_locator=locator,
        field_name=field_name,
        original_filename=uploaded.filename,
        data=data,
        max_bytes=cfg.max_upload_bytes,
        allow_multiple=allow_multiple,
        read_only=cfg.read_only,
    )
    flash("Uploaded attachment '%s' (%s)." % (att["original_filename"], att["mime_type"]), "success")
    return redirect(url_for("fieldbase.record_detail", table_name=table.name, pk=locator))


@bp.route("/attachments/<attachment_id>/download")
def attachment_download(attachment_id: str):
    cfg = _cfg()
    att = get_attachment(_conn(), cfg.metadata_tables, attachment_id)
    file_path, safe_name = resolve_attachment_file(cfg.resolved_attachments_dir, att)
    resp = send_file(
        file_path,
        mimetype="application/octet-stream",
        as_attachment=True,
        download_name=safe_name,
    )
    resp.headers["X-Content-Type-Options"] = "nosniff"
    resp.headers["Cache-Control"] = "no-store"
    return resp


@bp.route("/attachments/<attachment_id>/preview")
def attachment_preview(attachment_id: str):
    cfg = _cfg()
    att = get_attachment(_conn(), cfg.metadata_tables, attachment_id)
    if not is_safe_inline_mime(att["mime_type"]):
        return attachment_download(attachment_id)
    file_path, safe_name = resolve_attachment_file(cfg.resolved_attachments_dir, att)
    resp = send_file(
        file_path,
        mimetype=att["mime_type"],
        as_attachment=False,
        download_name=safe_name,
    )
    resp.headers["X-Content-Type-Options"] = "nosniff"
    resp.headers["Cache-Control"] = "no-store"
    return resp


@bp.route("/attachments/<attachment_id>/delete", methods=["POST"])
def attachment_delete(attachment_id: str):
    cfg = _cfg()
    att = delete_attachment(
        _conn(),
        cfg.metadata_tables,
        storage_dir=cfg.resolved_attachments_dir,
        attachment_id=attachment_id,
        read_only=cfg.read_only,
    )
    flash("Removed attachment '%s'." % att["original_filename"], "success")
    return redirect(
        url_for(
            "fieldbase.record_detail",
            table_name=att["owner_table"],
            pk=att["record_locator"],
        )
    )


# ---------- Import / Export ----------

@bp.route("/t/<table_name>/io")
def table_io(table_name: str):
    ctx = _base_context(active_table=table_name, active_tab="io")
    table = require_table(ctx["schema"], table_name)
    ctx.update({
        "table": table,
        "encodings": SUPPORTED_ENCODINGS,
        "delimiters": [(",", "Comma (,)"), (";", "Semicolon (;)"), ("\t", "Tab"), ("|", "Pipe (|)")],
        "current_query_string": request.query_string.decode("utf-8", errors="ignore"),
    })
    return render_template("import_export.html", **ctx)


@bp.route("/t/<table_name>/import", methods=["GET", "POST"])
def import_csv(table_name: str):
    cfg = _cfg()
    conn = _conn()
    ctx = _base_context(active_table=table_name, active_tab="io")
    table = require_table(ctx["schema"], table_name, allow_internal=False, allow_metadata=False)

    if request.method == "GET":
        return redirect(url_for("fieldbase.table_io", table_name=table.name))

    step = request.form.get("step", "preview")
    encoding = request.form.get("encoding", "utf-8-sig")
    delimiter = request.form.get("delimiter", ",")
    if delimiter == "\\t":
        delimiter = "\t"
    has_header = request.form.get("has_header", "1") == "1"

    if step == "preview":
        uploaded = request.files.get("csv_file")
        if uploaded is None or not uploaded.filename:
            flash("Choose a CSV file to preview.", "warning")
            return redirect(url_for("fieldbase.table_io", table_name=table.name))

        raw_bytes = uploaded.read(cfg.max_upload_bytes + 1)
        if len(raw_bytes) > cfg.max_upload_bytes:
            raise ValidationError("CSV file exceeds the %d MB upload limit." % cfg.max_upload_mb)

        headers, preview_rows, total_rows = parse_csv_preview(
            raw_bytes, encoding=encoding, delimiter=delimiter, has_header=has_header
        )
        # Save in a private staging file referenced by random token in session.
        import secrets
        token = secrets.token_hex(16)
        stage_path = resolve_confined_path(_csv_stage_dir(), "%s.csv" % token)
        fd = os.open(stage_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        try:
            os.write(fd, raw_bytes)
        finally:
            os.close(fd)
        session["_csv_stage_token"] = token
        session["_csv_stage_table"] = table.name

        # Auto-suggest matching columns (case-insensitive).
        col_lookup = {c.name.lower(): c.name for c in table.columns if c.is_writable and c.affinity != "BLOB"}
        suggested = {}  # type: Dict[int, str]
        for idx, h in enumerate(headers):
            if h.lower() in col_lookup:
                suggested[idx] = col_lookup[h.lower()]

        ctx.update({
            "table": table,
            "headers": headers,
            "preview_rows": preview_rows,
            "total_rows": total_rows,
            "encoding": encoding,
            "delimiter": delimiter,
            "has_header": has_header,
            "suggested_mapping": suggested,
            "writable_columns": [c for c in table.columns if c.is_writable and c.affinity != "BLOB"],
            "report": None,
        })
        return render_template("import_csv_preview.html", **ctx)

    # Step 2: Validate or Commit
    token = session.get("_csv_stage_token")
    if not token or session.get("_csv_stage_table") != table.name:
        flash("Your staged CSV expired. Upload the CSV file again.", "warning")
        return redirect(url_for("fieldbase.table_io", table_name=table.name))

    clean_token = "".join(ch for ch in token if ch.isalnum())
    stage_path = resolve_confined_path(_csv_stage_dir(), "%s.csv" % clean_token)
    if not os.path.isfile(stage_path):
        flash("Staged CSV file is no longer available. Please upload it again.", "warning")
        return redirect(url_for("fieldbase.table_io", table_name=table.name))

    with open(stage_path, "rb") as handle:
        raw_bytes = handle.read()

    headers, preview_rows, total_rows = parse_csv_preview(
        raw_bytes, encoding=encoding, delimiter=delimiter, has_header=has_header
    )
    mapping = {}  # type: Dict[int, str]
    for idx in range(len(headers)):
        target = request.form.get("map_%d" % idx, "").strip()
        if target:
            mapping[idx] = target

    dry_run = (request.form.get("action", "validate") != "commit")
    report = None
    try:
        report = validate_and_import_csv(
            conn,
            table,
            raw_bytes=raw_bytes,
            column_mapping=mapping,
            encoding=encoding,
            delimiter=delimiter,
            has_header=has_header,
            dry_run=dry_run,
            read_only=cfg.read_only,
        )
        if not dry_run and not report.get("errors"):
            try:
                os.remove(stage_path)
            except OSError:
                pass
            session.pop("_csv_stage_token", None)
            session.pop("_csv_stage_table", None)
            flash("Imported %d rows into '%s'." % (report["inserted_rows"], table.name), "success")
            return redirect(url_for("fieldbase.table_data", table_name=table.name))
    except FieldbaseError as exc:
        flash(exc.user_message, "error")

    ctx.update({
        "table": table,
        "headers": headers,
        "preview_rows": preview_rows,
        "total_rows": total_rows,
        "encoding": encoding,
        "delimiter": delimiter,
        "has_header": has_header,
        "suggested_mapping": mapping,
        "writable_columns": [c for c in table.columns if c.is_writable and c.affinity != "BLOB"],
        "report": report,
    })
    return render_template("import_csv_preview.html", **ctx)


@bp.route("/t/<table_name>/export/csv")
def export_csv(table_name: str):
    cfg = _cfg()
    conn = _conn()
    schema, _ = _schema_and_meta()
    table = require_table(schema, table_name)

    scope = request.args.get("scope", "view")
    protect = cfg.csv_formula_protection
    if request.args.get("protect") == "0":
        protect = False

    if scope == "all":
        spec = QuerySpec(page=1, page_size=cfg.max_page_size)
        result = execute_query(conn, table, spec, max_page_size=cfg.max_page_size, fetch_all=True)
    else:
        filters, filter_groups, group_join_logic = parse_filters_from_args(request.args)
        sorts = parse_sorts_from_args(request.args)
        spec = QuerySpec(
            filters=filters,
            filter_groups=filter_groups,
            group_join_logic=group_join_logic,
            sorts=sorts,
            search=request.args.get("q", ""),
            page=1,
            page_size=cfg.max_page_size,
        )
        result = execute_query(conn, table, spec, max_page_size=cfg.max_page_size, fetch_all=True)

    csv_text = export_rows_to_csv(table.column_names, result.rows, protect_formulas=protect)
    filename = "%s_export.csv" % slugify_identifier(table.name)
    return Response(
        csv_text.encode("utf-8-sig"),
        mimetype="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": 'attachment; filename="%s"' % sanitize_display_filename(filename),
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store",
        },
    )


@bp.route("/t/<table_name>/export/json", methods=["GET", "POST"])
def export_json(table_name: str):
    cfg = _cfg()
    conn = _conn()
    schema, _ = _schema_and_meta()
    table = require_table(schema, table_name)

    selected_locators = request.values.getlist("pk")
    include_blob_b64 = request.values.get("include_blobs", "0") == "1"

    rows = []  # type: List[Dict[str, Any]]
    if selected_locators:
        for loc in selected_locators:
            rec, _, _ = get_record(conn, table, loc)
            rows.append(rec)
    else:
        filters, filter_groups, group_join_logic = parse_filters_from_args(request.values)
        sorts = parse_sorts_from_args(request.values)
        spec = QuerySpec(
            filters=filters,
            filter_groups=filter_groups,
            group_join_logic=group_join_logic,
            sorts=sorts,
            search=request.values.get("q", ""),
            page=1,
            page_size=cfg.max_page_size,
        )
        result = execute_query(conn, table, spec, max_page_size=cfg.max_page_size, fetch_all=True)
        rows = result.rows

    payload = export_rows_to_json(table.name, table.column_names, rows, include_blob_base64=include_blob_b64)
    filename = "%s_export.json" % slugify_identifier(table.name)
    return Response(
        payload.encode("utf-8"),
        mimetype="application/json; charset=utf-8",
        headers={
            "Content-Disposition": 'attachment; filename="%s"' % sanitize_display_filename(filename),
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store",
        },
    )


# ---------- Small JSON API for Searchable Foreign Key Selectors ----------

@bp.route("/api/t/<table_name>/fk-options")
def api_fk_options(table_name: str):
    conn = _conn()
    schema, _ = _schema_and_meta()
    table = require_table(schema, table_name)
    col_name = request.args.get("column", "").strip()
    search = request.args.get("q", "").strip()
    fk = table.fk_by_column.get(col_name)
    if fk is None:
        return jsonify({"options": []})
    options = fetch_foreign_key_options(
        conn, schema, fk.target_table, fk.to_column, search=search, limit=50
    )
    return jsonify({"options": options})


# ---------- Table Schema Management (Create / Edit / Delete) ----------

@bp.route("/tables/new", methods=["GET", "POST"])
def table_new():
    from fieldbase.schema_ops import ALLOWED_DECLARED_TYPES, create_table

    cfg = _cfg()
    conn = _conn()
    ctx = _base_context()
    if cfg.read_only:
        raise ReadOnlyError("Cannot create tables while Fieldbase is in read-only mode.")

    if request.method == "POST":
        table_name = request.form.get("table_name", "")
        names = request.form.getlist("col_name")
        types = request.form.getlist("col_type")
        defaults = request.form.getlist("col_default")
        pk_set = set(request.form.getlist("col_pk"))
        auto_set = set(request.form.getlist("col_auto"))
        nn_set = set(request.form.getlist("col_notnull"))

        cols = []  # type: List[Dict[str, Any]]
        col_inline_opts = []  # type: List[Dict[str, Any]]
        for idx, raw_name in enumerate(names):
            cname = raw_name.strip()
            if not cname:
                continue
            idx_str = str(idx)
            declared_t = types[idx] if idx < len(types) else "TEXT"
            cols.append({
                "name": cname,
                "declared_type": declared_t,
                "default_value": defaults[idx] if idx < len(defaults) else None,
                "primary_key": idx_str in pk_set,
                "autoincrement": idx_str in auto_set,
                "notnull": idx_str in nn_set,
            })
            col_inline_opts.append({"name": cname, "type": declared_t, "idx": idx})

        try:
            created = create_table(
                conn,
                ctx["schema"],
                table_name=table_name,
                columns=cols,
                metadata_table_names=list(cfg.metadata_tables.values()),
                read_only=cfg.read_only,
            )
            fresh_schema, _ = _schema_and_meta()
            fresh_table = fresh_schema.get(created)
            if fresh_table is not None:
                for entry in col_inline_opts:
                    col_obj = fresh_table.column_map.get(entry["name"])
                    if col_obj is None:
                        continue
                    ed = infer_default_editor(col_obj, col_obj.name in fresh_table.fk_by_column)
                    raw_o = _extract_inline_options_from_form(ed, request.form, prefix="col_", suffix="_%d" % entry["idx"])
                    if raw_o:
                        set_column_field_options(
                            conn,
                            cfg.metadata_tables,
                            created,
                            entry["name"],
                            ed,
                            raw_o,
                            db_path=cfg.resolved_db_path,
                            read_only=cfg.read_only,
                        )
            flash("Created table '%s'." % created, "success")
            return redirect(url_for("fieldbase.table_data", table_name=created))
        except FieldbaseError as exc:
            flash(exc.user_message, "error")

    ctx["declared_types"] = ALLOWED_DECLARED_TYPES
    return render_template("table_new.html", **ctx)


@bp.route("/t/<table_name>/schema/rename", methods=["POST"])
def table_rename_route(table_name: str):
    from fieldbase.schema_ops import rename_table

    cfg = _cfg()
    conn = _conn()
    schema, _ = _schema_and_meta()
    table = require_table(schema, table_name, allow_internal=False, allow_metadata=False)
    new_name = rename_table(
        conn,
        schema,
        table,
        request.form.get("new_name", ""),
        metadata_table_names=list(cfg.metadata_tables.values()),
        read_only=cfg.read_only,
    )
    migrate_table_renamed(conn, cfg.metadata_tables, table.name, new_name, db_path=cfg.resolved_db_path, read_only=cfg.read_only)
    flash("Renamed table to '%s'." % new_name, "success")
    return redirect(url_for("fieldbase.table_schema", table_name=new_name))


@bp.route("/t/<table_name>/schema/columns/add", methods=["POST"])
def column_add_route(table_name: str):
    from fieldbase.schema_ops import add_column

    cfg = _cfg()
    conn = _conn()
    schema, _ = _schema_and_meta()
    table = require_table(schema, table_name, allow_internal=False, allow_metadata=False)
    col_name = add_column(
        conn,
        table,
        column_name=request.form.get("column_name", ""),
        declared_type=request.form.get("declared_type", "TEXT"),
        notnull=(request.form.get("notnull") == "1"),
        default_value=request.form.get("default_value"),
        metadata_table_names=list(cfg.metadata_tables.values()),
        read_only=cfg.read_only,
    )
    fresh_schema, _ = _schema_and_meta()
    fresh_table = fresh_schema.get(table.name)
    if fresh_table is not None and col_name in fresh_table.column_map:
        col_obj = fresh_table.column_map[col_name]
        ed = infer_default_editor(col_obj, col_obj.name in fresh_table.fk_by_column)
        raw_o = _extract_inline_options_from_form(ed, request.form)
        if raw_o:
            try:
                set_column_field_options(
                    conn,
                    cfg.metadata_tables,
                    table.name,
                    col_name,
                    ed,
                    raw_o,
                    db_path=cfg.resolved_db_path,
                    read_only=cfg.read_only,
                )
            except FieldbaseError as exc:
                flash(exc.user_message, "warning")
    flash("Added column '%s'." % col_name, "success")
    return redirect(url_for("fieldbase.table_schema", table_name=table.name))


@bp.route("/t/<table_name>/schema/columns/options", methods=["POST"])
def column_options_route(table_name: str):
    cfg = _cfg()
    conn = _conn()
    schema, _ = _schema_and_meta()
    table = require_table(schema, table_name, allow_internal=False, allow_metadata=False)
    col_name = request.form.get("column_name", "").strip()
    if col_name not in table.column_map:
        raise NotFoundError("Column '%s' not found in table '%s'." % (col_name, table.name))
    col_obj = table.column_map[col_name]
    editor = request.form.get("editor", "").strip() or infer_default_editor(col_obj, col_obj.name in table.fk_by_column)
    raw_o = _extract_inline_options_from_form(editor, request.form)
    try:
        set_column_field_options(
            conn,
            cfg.metadata_tables,
            table.name,
            col_name,
            editor,
            raw_o,
            db_path=cfg.resolved_db_path,
            read_only=cfg.read_only,
        )
        flash("Saved field options for '%s.%s'." % (table.name, col_name), "success")
    except FieldbaseError as exc:
        flash(exc.user_message, "error")
    return redirect(url_for("fieldbase.table_schema", table_name=table.name))


@bp.route("/t/<table_name>/schema/columns/rename", methods=["POST"])
def column_rename_route(table_name: str):
    from fieldbase.schema_ops import rename_column

    cfg = _cfg()
    conn = _conn()
    schema, _ = _schema_and_meta()
    table = require_table(schema, table_name, allow_internal=False, allow_metadata=False)
    old_name = request.form.get("old_name", "")
    new_col = rename_column(
        conn,
        table,
        old_name=old_name,
        new_name=request.form.get("new_name", ""),
        metadata_table_names=list(cfg.metadata_tables.values()),
        read_only=cfg.read_only,
    )
    migrate_column_renamed(conn, cfg.metadata_tables, table.name, old_name, new_col, db_path=cfg.resolved_db_path, read_only=cfg.read_only)
    flash("Renamed column to '%s'." % new_col, "success")
    return redirect(url_for("fieldbase.table_schema", table_name=table.name))


@bp.route("/t/<table_name>/schema/columns/drop", methods=["POST"])
def column_drop_route(table_name: str):
    from fieldbase.schema_ops import drop_column

    cfg = _cfg()
    conn = _conn()
    schema, _ = _schema_and_meta()
    table = require_table(schema, table_name, allow_internal=False, allow_metadata=False)
    col_name = request.form.get("column_name", "")
    drop_column(
        conn,
        table,
        column_name=col_name,
        metadata_table_names=list(cfg.metadata_tables.values()),
        read_only=cfg.read_only,
    )
    migrate_column_dropped(conn, cfg.metadata_tables, table.name, col_name, db_path=cfg.resolved_db_path, read_only=cfg.read_only)
    flash("Dropped column '%s'." % col_name, "success")
    return redirect(url_for("fieldbase.table_schema", table_name=table.name))


@bp.route("/t/<table_name>/schema/delete", methods=["POST"])
def table_delete_route(table_name: str):
    from fieldbase.schema_ops import drop_table
    from fieldbase.sql_workspace import append_activity_log

    cfg = _cfg()
    conn = _conn()
    schema, _ = _schema_and_meta()
    table = require_table(schema, table_name, allow_internal=False, allow_metadata=False)
    return_to_settings = request.form.get("next") == "settings"
    fallback_url = url_for("fieldbase.settings_hub") if return_to_settings else url_for("fieldbase.table_schema", table_name=table.name)

    locked = get_locked_tables(conn, cfg.metadata_tables, db_path=cfg.resolved_db_path)
    if table.name in locked:
        flash("Table '%s' is locked against deletion. Unlock it in Settings first." % table.name, "error")
        return redirect(fallback_url)
    if request.form.get("confirm_delete") != "yes":
        flash("Check the confirmation box before deleting a table.", "warning")
        return redirect(fallback_url)
    drop_table(
        conn,
        table,
        metadata_table_names=list(cfg.metadata_tables.values()),
        read_only=cfg.read_only,
    )
    migrate_table_deleted(conn, cfg.metadata_tables, table.name, db_path=cfg.resolved_db_path, read_only=cfg.read_only)
    append_activity_log(conn, cfg.metadata_tables, "table_delete", table.name, "ok", 0, cfg.read_only)
    flash("Deleted table '%s'." % table.name, "success")
    return redirect(url_for("fieldbase.settings_hub") if return_to_settings else url_for("fieldbase.index"))


# ---------- Relationships (1:N Foreign Keys & N:M Junction Tables) ----------

@bp.route("/t/<table_name>/relationships", methods=["GET", "POST"])
def table_relationships(table_name: str):
    from fieldbase.relationships import (
        ALLOWED_ON_DELETE,
        add_foreign_key_column,
        check_foreign_key_integrity,
        create_many_to_many_junction,
    )

    cfg = _cfg()
    conn = _conn()
    ctx = _base_context(active_table=table_name, active_tab="schema")
    table = require_table(ctx["schema"], table_name, allow_internal=False, allow_metadata=False)

    if request.method == "POST":
        rel_kind = request.form.get("rel_kind", "one_to_many")
        try:
            if rel_kind == "many_to_many":
                res = create_many_to_many_junction(
                    conn,
                    ctx["schema"],
                    table_a_name=table.name,
                    col_a_name=request.form.get("col_a", ""),
                    table_b_name=request.form.get("table_b", ""),
                    col_b_name=request.form.get("col_b", ""),
                    junction_table_name=request.form.get("junction_name", ""),
                    on_delete_a=request.form.get("on_delete_a", "CASCADE"),
                    on_delete_b=request.form.get("on_delete_b", "CASCADE"),
                    metadata_table_names=list(cfg.metadata_tables.values()),
                    read_only=cfg.read_only,
                )
                flash("Created many-to-many junction table '%s'." % res["junction_table"], "success")
            else:
                res = add_foreign_key_column(
                    conn,
                    ctx["schema"],
                    source_table_name=table.name,
                    column_name=request.form.get("column_name", ""),
                    target_table_name=request.form.get("target_table", ""),
                    target_column_name=request.form.get("target_column", ""),
                    required=(request.form.get("required") == "1"),
                    on_delete=request.form.get("on_delete", "RESTRICT"),
                    read_only=cfg.read_only,
                )
                flash(
                    "Added relationship '%s.%s' -> '%s.%s' (ON DELETE %s)."
                    % (res["source_table"], res["source_column"], res["target_table"], res["target_column"], res["on_delete"]),
                    "success",
                )
            return redirect(url_for("fieldbase.table_relationships", table_name=table.name))
        except FieldbaseError as exc:
            flash(exc.user_message, "error")

    ctx.update({
        "table": table,
        "on_delete_options": ALLOWED_ON_DELETE,
        "fk_violations": check_foreign_key_integrity(conn),
    })
    return render_template("table_relationships.html", **ctx)


# ---------- JSON Import ----------

@bp.route("/t/<table_name>/import-json", methods=["POST"])
def import_json_route(table_name: str):
    from fieldbase.io_service import parse_json_preview, validate_and_import_json

    cfg = _cfg()
    conn = _conn()
    schema, _ = _schema_and_meta()
    table = require_table(schema, table_name, allow_internal=False, allow_metadata=False)

    uploaded = request.files.get("json_file")
    if uploaded is None or not uploaded.filename:
        flash("Select a JSON file to import.", "warning")
        return redirect(url_for("fieldbase.table_io", table_name=table.name))

    raw_bytes = uploaded.read(cfg.max_upload_bytes + 1)
    if len(raw_bytes) > cfg.max_upload_bytes:
        raise ValidationError("JSON file exceeds the %d MB upload limit." % cfg.max_upload_mb)

    keys, _, total_rows = parse_json_preview(raw_bytes)
    col_lookup = {c.name.lower(): c.name for c in table.columns if c.is_writable and c.affinity != "BLOB"}
    mapping = {}  # type: Dict[str, str]
    for key in keys:
        if key.lower() in col_lookup:
            mapping[key] = col_lookup[key.lower()]

    dry_run = (request.form.get("action", "validate") != "commit")
    report = validate_and_import_json(
        conn,
        table,
        raw_bytes=raw_bytes,
        column_mapping=mapping,
        dry_run=dry_run,
        read_only=cfg.read_only,
    )
    if report["errors"]:
        flash(
            "JSON validation found %d error(s). No records were imported." % report["error_count"],
            "error",
        )
    elif dry_run:
        flash("JSON dry-run passed: %d valid record(s) ready to import." % report["valid_rows"], "success")
    else:
        flash("Imported %d JSON record(s) into '%s'." % (report["inserted_rows"], table.name), "success")
        return redirect(url_for("fieldbase.table_data", table_name=table.name))
    return redirect(url_for("fieldbase.table_io", table_name=table.name))


# ---------- Settings: Backup & Restore + SQL & Export ----------

@bp.route("/settings")
def settings_hub():
    from fieldbase.backup import list_backups, resolve_backups_dir
    from fieldbase.relationships import list_relationships
    from fieldbase.sql_workspace import load_activity_log

    cfg = _cfg()
    conn = _conn()
    ctx = _base_context()
    backups_dir = resolve_backups_dir(cfg.resolved_db_path)
    locked_tables = get_locked_tables(conn, cfg.metadata_tables, db_path=cfg.resolved_db_path)
    table_row_counts = {t.name: row_count(conn, t) for t in ctx["schema"].tables}
    ctx.update({
        "backups": list_backups(backups_dir),
        "backups_dirname": os.path.basename(backups_dir),
        "relationships": list_relationships(ctx["schema"]),
        "activity_log": load_activity_log(conn, cfg.metadata_tables),
        "locked_tables": locked_tables,
        "table_row_counts": table_row_counts,
        "sql_text": "",
        "sql_result": None,
        "sql_error": None,
        "sql_classification": None,
    })
    return render_template("settings.html", **ctx)


@bp.route("/settings/tables/<table_name>/lock", methods=["POST"])
def settings_table_lock_route(table_name: str):
    from fieldbase.sql_workspace import append_activity_log

    cfg = _cfg()
    conn = _conn()
    schema, _ = _schema_and_meta()
    table = require_table(schema, table_name, allow_internal=False, allow_metadata=False)
    action = request.form.get("lock_action", "toggle").strip().lower()
    locked_now = table.name in get_locked_tables(conn, cfg.metadata_tables, db_path=cfg.resolved_db_path)
    new_state = (not locked_now) if action == "toggle" else (action == "lock")
    set_table_deletion_lock(
        conn,
        cfg.metadata_tables,
        table.name,
        new_state,
        db_path=cfg.resolved_db_path,
        read_only=cfg.read_only,
    )
    append_activity_log(
        conn,
        cfg.metadata_tables,
        "table_lock" if new_state else "table_unlock",
        table.name,
        "ok",
        0,
        cfg.read_only,
    )
    flash(
        "Table '%s' is now %s." % (table.name, "locked against deletion" if new_state else "unlocked and can be deleted"),
        "success",
    )
    return redirect(url_for("fieldbase.settings_hub"))


@bp.route("/settings/backup/create", methods=["POST"])
def backup_create_route():
    from fieldbase.backup import create_backup, resolve_backups_dir
    from fieldbase.sql_workspace import append_activity_log

    cfg = _cfg()
    conn = _conn()
    backups_dir = resolve_backups_dir(cfg.resolved_db_path)
    label = request.form.get("label", "manual")
    meta = create_backup(conn, backups_dir, label=label)
    append_activity_log(conn, cfg.metadata_tables, "backup_create", meta["filename"], "ok", 0, cfg.read_only)
    flash("Created verified backup '%s' (SHA-256: %s...)." % (meta["filename"], meta["sha256"][:12]), "success")
    return redirect(url_for("fieldbase.settings_hub"))


@bp.route("/settings/backup/<filename>/verify", methods=["POST"])
def backup_verify_route(filename: str):
    from fieldbase.backup import get_backup_file_and_meta, resolve_backups_dir, verify_sqlite_backup

    cfg = _cfg()
    backups_dir = resolve_backups_dir(cfg.resolved_db_path)
    path, meta = get_backup_file_and_meta(backups_dir, filename)
    check = verify_sqlite_backup(path, expected_sha256=meta.get("sha256") or None)
    if check["valid"]:
        flash("Backup '%s' verified OK (%d table(s), SHA-256 matched)." % (filename, check["table_count"]), "success")
    else:
        flash("Backup '%s' failed verification: %s" % (filename, "; ".join(check["messages"])), "error")
    return redirect(url_for("fieldbase.settings_hub"))


@bp.route("/settings/backup/<filename>/download")
def backup_download_route(filename: str):
    from fieldbase.backup import get_backup_file_and_meta, resolve_backups_dir

    cfg = _cfg()
    backups_dir = resolve_backups_dir(cfg.resolved_db_path)
    path, _ = get_backup_file_and_meta(backups_dir, filename)
    resp = send_file(path, mimetype="application/octet-stream", as_attachment=True, download_name=sanitize_display_filename(filename))
    resp.headers["X-Content-Type-Options"] = "nosniff"
    return resp


@bp.route("/settings/backup/<filename>/restore", methods=["POST"])
def backup_restore_route(filename: str):
    from fieldbase.backup import resolve_backups_dir, restore_from_backup

    cfg = _cfg()
    if request.form.get("confirm_restore") != "yes":
        flash("Check the confirmation box before restoring from a backup.", "warning")
        return redirect(url_for("fieldbase.settings_hub"))
    backups_dir = resolve_backups_dir(cfg.resolved_db_path)
    res = restore_from_backup(cfg.resolved_db_path, backups_dir, filename, read_only=cfg.read_only)
    flash(
        "Restored database from '%s'. Safety backup saved as '%s'."
        % (res["restored_from"], res["safety_backup"] or "none"),
        "success",
    )
    return redirect(url_for("fieldbase.settings_hub"))


@bp.route("/settings/sql", methods=["POST"])
def settings_sql_run():
    from fieldbase.backup import list_backups, resolve_backups_dir
    from fieldbase.relationships import list_relationships
    from fieldbase.sql_workspace import (
        append_activity_log,
        classify_sql,
        execute_sql_statement,
        load_activity_log,
    )

    cfg = _cfg()
    conn = _conn()
    sql_text = request.form.get("sql_text", "")
    row_limit = request.form.get("row_limit", "100")
    confirm_mutation = request.form.get("confirm_mutation") == "yes"
    classification = classify_sql(sql_text)
    sql_result = None
    sql_error = None

    try:
        limit_int = int(row_limit)
    except ValueError:
        limit_int = 100

    try:
        sql_result = execute_sql_statement(
            conn,
            sql_text,
            row_limit=limit_int,
            confirm_mutation=confirm_mutation,
            read_only=cfg.read_only,
        )
        append_activity_log(
            conn,
            cfg.metadata_tables,
            "sql_%s" % sql_result["kind"],
            sql_text[:180],
            "ok",
            sql_result["row_count"],
            cfg.read_only,
        )
    except FieldbaseError as exc:
        sql_error = exc.user_message
        append_activity_log(conn, cfg.metadata_tables, "sql_error", sql_text[:180], "error", 0, cfg.read_only)

    ctx = _base_context()
    backups_dir = resolve_backups_dir(cfg.resolved_db_path)
    ctx.update({
        "backups": list_backups(backups_dir),
        "backups_dirname": os.path.basename(backups_dir),
        "relationships": list_relationships(ctx["schema"]),
        "activity_log": load_activity_log(conn, cfg.metadata_tables),
        "locked_tables": get_locked_tables(conn, cfg.metadata_tables, db_path=cfg.resolved_db_path),
        "table_row_counts": {t.name: row_count(conn, t) for t in ctx["schema"].tables},
        "sql_text": sql_text,
        "sql_result": sql_result,
        "sql_error": sql_error,
        "sql_classification": classification,
    })
    return render_template("settings.html", **ctx)


@bp.route("/settings/export/sql", methods=["GET", "POST"])
def settings_export_sql():
    from fieldbase.sql_workspace import append_activity_log, export_table_to_sql

    cfg = _cfg()
    conn = _conn()
    schema, _ = _schema_and_meta()
    selected = request.values.getlist("tables")
    if not selected:
        selected = [t.name for t in schema.tables]
    else:
        selected = [t for t in selected if schema.get(t) is not None]

    sql_dump = export_table_to_sql(conn, schema, selected, include_schema=True, row_limit=5000)
    append_activity_log(
        conn,
        cfg.metadata_tables,
        "export_sql",
        "Tables: " + ", ".join(selected),
        "ok",
        len(selected),
        cfg.read_only,
    )
    return Response(
        sql_dump.encode("utf-8"),
        mimetype="application/sql; charset=utf-8",
        headers={
            "Content-Disposition": 'attachment; filename="fieldbase_export.sql"',
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store",
        },
    )


# ---------- Charts & Dashboard ----------

@bp.route("/charts")
def charts_hub():
    from fieldbase.charts import build_chart_series, load_charts

    cfg = _cfg()
    conn = _conn()
    ctx = _base_context()
    schema = ctx["schema"]
    charts = load_charts(conn, cfg.metadata_tables)

    edit_id = request.args.get("edit", "").strip()
    table_param = request.args.get("table", "").strip()
    default_tbl = schema.tables[0].name if schema.tables else (schema.views[0].name if schema.views else "")
    chosen_tbl_name = table_param if (table_param and schema.get(table_param)) else default_tbl
    chosen_tbl = schema.get(chosen_tbl_name) if chosen_tbl_name else None

    draft = {
        "id": "",
        "title": ("%s overview" % chosen_tbl.name) if chosen_tbl else "New Chart",
        "mode": "visual",
        "source_table": chosen_tbl.name if chosen_tbl else "",
        "chart_type": "bar",
        "x_field": chosen_tbl.columns[0].name if (chosen_tbl and chosen_tbl.columns) else "",
        "y_field": "",
        "group_field": "",
        "aggregation": "count",
        "x_label": "",
        "y_label": "",
        "color_palette": "fieldbase",
        "custom_color": "#2c4c86",
        "show_legend": True,
        "show_values": False,
        "sql_query": "",
        "transform_script": "",
        "on_dashboard": True,
    }
    if edit_id:
        for item in charts:
            if item.get("id") == edit_id:
                draft = dict(item)
                break

    preview_data = None
    chart_error = None
    if edit_id or table_param:
        try:
            preview_data = build_chart_series(conn, schema, draft)
        except FieldbaseError as exc:
            chart_error = exc.user_message

    ctx.update({
        "charts": charts,
        "draft": draft,
        "preview_data": preview_data,
        "chart_error": chart_error,
    })
    return render_template("charts.html", **ctx)


@bp.route("/charts/save", methods=["POST"])
def charts_save():
    from fieldbase.charts import build_chart_series, load_charts, save_chart

    cfg = _cfg()
    conn = _conn()
    ctx = _base_context()
    schema = ctx["schema"]

    payload = {
        "id": request.form.get("id", "").strip(),
        "title": request.form.get("title", "").strip(),
        "mode": request.form.get("mode", "visual").strip(),
        "source_table": request.form.get("source_table", "").strip(),
        "chart_type": request.form.get("chart_type", "bar").strip(),
        "x_field": request.form.get("x_field", "").strip(),
        "y_field": request.form.get("y_field", "").strip(),
        "group_field": request.form.get("group_field", "").strip(),
        "aggregation": request.form.get("aggregation", "count").strip(),
        "x_label": request.form.get("x_label", "").strip(),
        "y_label": request.form.get("y_label", "").strip(),
        "color_palette": request.form.get("color_palette", "fieldbase").strip(),
        "custom_color": request.form.get("custom_color", "").strip(),
        "show_legend": request.form.get("show_legend") == "1",
        "show_values": request.form.get("show_values") == "1",
        "sql_query": request.form.get("sql_query", "").strip(),
        "transform_script": request.form.get("transform_script", "").strip(),
        "on_dashboard": request.form.get("on_dashboard") == "1",
    }
    action = request.form.get("action", "preview")
    preview_data = None
    chart_error = None
    try:
        preview_data = build_chart_series(conn, schema, payload)
        if action == "save":
            saved = save_chart(conn, cfg.metadata_tables, schema, payload, read_only=cfg.read_only)
            flash("Saved chart '%s'." % saved["title"], "success")
            return redirect(url_for("fieldbase.charts_hub", edit=saved["id"]))
    except FieldbaseError as exc:
        chart_error = exc.user_message

    ctx.update({
        "charts": load_charts(conn, cfg.metadata_tables),
        "draft": payload,
        "preview_data": preview_data,
        "chart_error": chart_error,
    })
    return render_template("charts.html", **ctx)


@bp.route("/charts/<chart_id>/dashboard", methods=["POST"])
def charts_toggle_dashboard(chart_id: str):
    from fieldbase.charts import toggle_dashboard_chart

    cfg = _cfg()
    conn = _conn()
    try:
        updated = toggle_dashboard_chart(conn, cfg.metadata_tables, chart_id, read_only=cfg.read_only)
        msg = "Pinned to dashboard." if updated.get("on_dashboard") else "Removed from dashboard."
        flash(msg, "success")
    except FieldbaseError as exc:
        flash(exc.user_message, "error")
    return redirect(url_for("fieldbase.charts_hub"))


@bp.route("/charts/<chart_id>/delete", methods=["POST"])
def charts_delete(chart_id: str):
    from fieldbase.charts import delete_chart

    cfg = _cfg()
    conn = _conn()
    try:
        delete_chart(conn, cfg.metadata_tables, chart_id, read_only=cfg.read_only)
        flash("Chart deleted.", "success")
    except FieldbaseError as exc:
        flash(exc.user_message, "error")
    return redirect(url_for("fieldbase.charts_hub"))



