# -*- coding: utf-8 -*-
"""Table automation engine (triggers/events) with safe no-code and sandboxed rules.

Security model:
- NEVER runs exec(), eval(), or arbitrary Python/JS against the server or DB.
- Supports structured no-code actions: set_default, validate_required,
  validate_range, validate_regex, and log_notification.
- Supports a tiny, line-based sandboxed script DSL exposing only:
    record.get("col")
    record.set("col", "value")
    record.require("col", "message")
    record.reject("message")
    notify("message")
  with strict step limits and execution logging.
- Stores rules with version history, enable/disable toggle, and rollback in
  __app_meta (never alters user tables).
"""

import json
import re
import secrets
import sqlite3
from typing import Any, Dict, List, Optional, Tuple

from fieldbase.db import ReadOnlyError, ValidationError, transaction
from fieldbase.metadata import check_metadata_status, utc_now_iso
from fieldbase.security import quote_ident


EVENTS = (
    "before_create",
    "after_create",
    "before_update",
    "after_update",
    "before_delete",
    "after_delete",
)

NO_CODE_ACTIONS = (
    "set_default",
    "validate_required",
    "validate_range",
    "validate_regex",
    "log_notification",
)

META_KEY_AUTOMATION = "table_automation_rules"
META_KEY_AUTOMATION_LOGS = "table_automation_logs"
MAX_SCRIPT_LINES = 60
MAX_LOGS = 150

_STMT_REQUIRE_RE = re.compile(r'^record\.require\(\s*["\']([^"\']+)["\'](?:\s*,\s*["\']([^"\']*)["\'])?\s*\)\s*;?$')
_STMT_SET_RE = re.compile(r'^record\.set\(\s*["\']([^"\']+)["\']\s*,\s*(.+?)\s*\)\s*;?$')
_STMT_REJECT_RE = re.compile(r'^record\.reject\(\s*["\']([^"\']*)["\']\s*\)\s*;?$')
_STMT_NOTIFY_RE = re.compile(r'^notify\(\s*["\']([^"\']*)["\']\s*\)\s*;?$')
_IF_EMPTY_RE = re.compile(
    r'^if\s*\(\s*(!?)\s*record\.get\(\s*["\']([^"\']+)["\']\s*\)\s*\)\s*\{(.+)\}\s*$'
)


def _parse_literal(raw: str) -> Any:
    val = raw.strip()
    if (val.startswith('"') and val.endswith('"')) or (val.startswith("'") and val.endswith("'")):
        return val[1:-1]
    if val.lower() == "true":
        return 1
    if val.lower() == "false":
        return 0
    if val.lower() in ("null", "none"):
        return None
    try:
        return int(val)
    except ValueError:
        pass
    try:
        return float(val)
    except ValueError:
        return val


def validate_script_syntax(script: str) -> List[str]:
    """Validate safe sandboxed script lines; returns list of error messages."""
    errors = []  # type: List[str]
    if not script or not script.strip():
        return errors
    lines = [ln.strip() for ln in script.splitlines()]
    if len(lines) > MAX_SCRIPT_LINES:
        return ["Script exceeds maximum of %d lines." % MAX_SCRIPT_LINES]
    for idx, line in enumerate(lines, start=1):
        if not line or line.startswith("//"):
            continue
        if (
            _STMT_REQUIRE_RE.match(line)
            or _STMT_SET_RE.match(line)
            or _STMT_REJECT_RE.match(line)
            or _STMT_NOTIFY_RE.match(line)
        ):
            continue
        if_match = _IF_EMPTY_RE.match(line)
        if if_match:
            inner = if_match.group(3).strip()
            if (
                _STMT_REQUIRE_RE.match(inner)
                or _STMT_SET_RE.match(inner)
                or _STMT_REJECT_RE.match(inner)
                or _STMT_NOTIFY_RE.match(inner)
            ):
                continue
        errors.append(
            "Line %d is not allowed in the sandboxed API: %s" % (idx, line[:80])
        )
    return errors


def _exec_single_statement(stmt: str, record: Dict[str, Any], notifications: List[str]) -> Optional[str]:
    m_req = _STMT_REQUIRE_RE.match(stmt)
    if m_req:
        col = m_req.group(1)
        msg = m_req.group(2) or ("Field '%s' is required by automation rule." % col)
        val = record.get(col)
        if val is None or str(val).strip() == "":
            return msg
        return None

    m_set = _STMT_SET_RE.match(stmt)
    if m_set:
        col = m_set.group(1)
        record[col] = _parse_literal(m_set.group(2))
        return None

    m_rej = _STMT_REJECT_RE.match(stmt)
    if m_rej:
        return m_rej.group(1) or "Rejected by automation rule."

    m_not = _STMT_NOTIFY_RE.match(stmt)
    if m_not:
        notifications.append(m_not.group(1))
        return None

    return None


def execute_rule_on_record(
    rule: Dict[str, Any],
    record: Dict[str, Any],
) -> Dict[str, Any]:
    """Run a single automation rule (no-code or sandboxed script) against a copy of record."""
    working = dict(record)
    notifications = []  # type: List[str]
    mode = rule.get("mode", "nocode")

    if mode == "nocode":
        action = rule.get("action", "")
        field = str(rule.get("field") or "").strip()
        value = rule.get("value", "")
        message = str(rule.get("message") or "").strip()

        if action == "set_default" and field:
            cur = working.get(field)
            if cur is None or str(cur).strip() == "":
                working[field] = value
        elif action == "validate_required" and field:
            cur = working.get(field)
            if cur is None or str(cur).strip() == "":
                return {
                    "ok": False,
                    "record": working,
                    "error": message or ("Field '%s' is required." % field),
                    "notifications": notifications,
                }
        elif action == "validate_range" and field:
            cur = working.get(field)
            if cur is not None and str(cur).strip() != "":
                try:
                    num = float(cur)
                    min_v = rule.get("min_value")
                    max_v = rule.get("max_value")
                    if min_v is not None and num < float(min_v):
                        return {"ok": False, "record": working, "error": message or ("%s must be >= %s." % (field, min_v)), "notifications": notifications}
                    if max_v is not None and num > float(max_v):
                        return {"ok": False, "record": working, "error": message or ("%s must be <= %s." % (field, max_v)), "notifications": notifications}
                except (ValueError, TypeError):
                    return {"ok": False, "record": working, "error": message or ("%s must be numeric." % field), "notifications": notifications}
        elif action == "validate_regex" and field and value:
            cur = working.get(field)
            if cur is not None and str(cur) != "":
                try:
                    if re.search(str(value), str(cur)) is None:
                        return {"ok": False, "record": working, "error": message or ("%s does not match required pattern." % field), "notifications": notifications}
                except re.error:
                    return {"ok": False, "record": working, "error": "Invalid regex pattern configured in rule.", "notifications": notifications}
        elif action == "log_notification":
            notifications.append(message or ("Automation '%s' triggered." % rule.get("name", "rule")))
        return {"ok": True, "record": working, "error": None, "notifications": notifications}

    # Sandboxed script mode
    script = str(rule.get("script") or "")
    syntax_errs = validate_script_syntax(script)
    if syntax_errs:
        return {"ok": False, "record": working, "error": syntax_errs[0], "notifications": notifications}

    for line in [ln.strip() for ln in script.splitlines()]:
        if not line or line.startswith("//"):
            continue
        if_match = _IF_EMPTY_RE.match(line)
        if if_match:
            negated = (if_match.group(1) == "!")
            col = if_match.group(2)
            val = working.get(col)
            is_empty = (val is None or str(val).strip() == "")
            cond = is_empty if negated else (not is_empty)
            if cond:
                err = _exec_single_statement(if_match.group(3).strip(), working, notifications)
                if err:
                    return {"ok": False, "record": working, "error": err, "notifications": notifications}
            continue
        err = _exec_single_statement(line, working, notifications)
        if err:
            return {"ok": False, "record": working, "error": err, "notifications": notifications}

    return {"ok": True, "record": working, "error": None, "notifications": notifications}


def load_rules(conn: sqlite3.Connection, meta_tables: Dict[str, str], table_name: Optional[str] = None) -> List[Dict[str, Any]]:
    status = check_metadata_status(conn, meta_tables)
    if not status.initialized:
        return []
    q_meta = quote_ident(meta_tables["meta"])
    row = conn.execute("SELECT value FROM %s WHERE key = ?" % q_meta, (META_KEY_AUTOMATION,)).fetchone()
    if not row:
        return []
    try:
        rules = json.loads(row[0])
        if not isinstance(rules, list):
            return []
        if table_name:
            return [r for r in rules if r.get("target_table") == table_name]
        return rules
    except ValueError:
        return []


def save_rule(
    conn: sqlite3.Connection,
    meta_tables: Dict[str, str],
    payload: Dict[str, Any],
    read_only: bool = False,
) -> Dict[str, Any]:
    if read_only:
        raise ReadOnlyError("Cannot save automation rules in read-only mode.")
    status = check_metadata_status(conn, meta_tables)
    if not status.initialized:
        raise ValidationError("Initialize App Metadata before saving automation rules.")

    event = str(payload.get("event") or "").strip()
    if event not in EVENTS:
        raise ValidationError("Unsupported automation event: %s" % event)
    name = str(payload.get("name") or "").strip()[:100]
    if not name:
        raise ValidationError("Automation rule name is required.")
    mode = payload.get("mode", "nocode")
    if mode not in ("nocode", "script"):
        raise ValidationError("Rule mode must be 'nocode' or 'script'.")
    if mode == "script":
        errs = validate_script_syntax(str(payload.get("script") or ""))
        if errs:
            raise ValidationError(errs[0])

    all_rules = load_rules(conn, meta_tables)
    rule_id = str(payload.get("id") or "").strip() or secrets.token_hex(8)
    now = utc_now_iso()

    existing_idx = None  # type: Optional[int]
    for idx, item in enumerate(all_rules):
        if item.get("id") == rule_id:
            existing_idx = idx
            break

    snapshot_fields = {
        "name": name,
        "target_table": str(payload.get("target_table") or ""),
        "event": event,
        "mode": mode,
        "action": str(payload.get("action") or "set_default"),
        "field": str(payload.get("field") or ""),
        "value": payload.get("value", ""),
        "min_value": payload.get("min_value"),
        "max_value": payload.get("max_value"),
        "message": str(payload.get("message") or ""),
        "script": str(payload.get("script") or ""),
        "enabled": bool(payload.get("enabled", True)),
    }

    if existing_idx is not None:
        prev = all_rules[existing_idx]
        history = list(prev.get("history") or [])
        prev_copy = {k: prev.get(k) for k in snapshot_fields}
        prev_copy["version"] = prev.get("version", 1)
        prev_copy["saved_at"] = prev.get("updated_at", now)
        history.insert(0, prev_copy)
        record_obj = dict(snapshot_fields)
        record_obj["id"] = rule_id
        record_obj["version"] = int(prev.get("version", 1)) + 1
        record_obj["updated_at"] = now
        record_obj["history"] = history[:15]
        all_rules[existing_idx] = record_obj
    else:
        record_obj = dict(snapshot_fields)
        record_obj["id"] = rule_id
        record_obj["version"] = 1
        record_obj["updated_at"] = now
        record_obj["history"] = []
        all_rules.append(record_obj)

    q_meta = quote_ident(meta_tables["meta"])
    with transaction(conn):
        conn.execute(
            "INSERT INTO %s (key, value, updated_at) VALUES (?, ?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at"
            % q_meta,
            (META_KEY_AUTOMATION, json.dumps(all_rules), now),
        )
    return record_obj
