# -*- coding: utf-8 -*-
"""Comprehensive tests for Fieldbase advanced features:
- Table relationships (1:N foreign keys, N:M junction tables, integrity checks)
- Backup & restore (checksum, integrity verification, tamper detection, safety backup)
- JSON import (preview, dry-run validation, commit, transactional rollback)
- SQL workspace (classifier, blocked queries, mutation confirmation, row limit, SQL export, activity log)
- Table automation (no-code rules, sandboxed script DSL, negation, security rejection, version history)
- Safe form HTML/CSS customization (allowlist sanitizer, CSS scoping, escaped bindings)
"""

import json
import os
import sqlite3
import tempfile
import unittest

from fieldbase.automation import (
    execute_rule_on_record,
    load_rules,
    save_rule,
    validate_script_syntax,
)
from fieldbase.backup import (
    create_backup,
    list_backups,
    restore_from_backup,
    verify_sqlite_backup,
)
from fieldbase.db import ValidationError, discover_schema
from fieldbase.form_templates import (
    render_safe_form_template,
    sanitize_form_html,
    scope_form_css,
)
from fieldbase.io_service import parse_json_preview, validate_and_import_json
from fieldbase.config import DEFAULT_METADATA_TABLES
from fieldbase.metadata import initialize_metadata
from fieldbase.relationships import (
    add_foreign_key_column,
    check_foreign_key_integrity,
    create_many_to_many_junction,
    fetch_junction_links_count,
    list_relationships,
)
from fieldbase.sql_workspace import (
    append_activity_log,
    classify_sql,
    execute_sql_statement,
    export_table_to_sql,
    load_activity_log,
)


class RelationshipsTests(unittest.TestCase):
    def setUp(self):
        self.conn = sqlite3.connect(":memory:")
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA foreign_keys = ON")
        self.conn.execute(
            "CREATE TABLE orgs (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, note TEXT)"
        )
        self.conn.execute(
            "CREATE TABLE projects (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL)"
        )
        self.conn.execute(
            "CREATE TABLE tags (id INTEGER PRIMARY KEY AUTOINCREMENT, label TEXT UNIQUE NOT NULL)"
        )
        self.conn.execute("INSERT INTO orgs (name, note) VALUES ('Acme', 'Main')")
        self.conn.commit()

    def tearDown(self):
        self.conn.close()

    def test_add_one_to_many_fk_and_integrity_check(self):
        schema = discover_schema(self.conn)
        res = add_foreign_key_column(
            self.conn,
            schema,
            source_table_name="projects",
            column_name="org_id",
            target_table_name="orgs",
            target_column_name="id",
            required=False,
            on_delete="SET NULL",
        )
        self.assertEqual(res["on_delete"], "SET NULL")
        updated_schema = discover_schema(self.conn)
        rels = list_relationships(updated_schema)
        self.assertEqual(len(rels), 1)
        self.assertEqual(rels[0]["source_table"], "projects")
        self.assertEqual(rels[0]["target_table"], "orgs")
        self.assertEqual(check_foreign_key_integrity(self.conn), [])

    def test_rejects_not_null_with_set_null(self):
        schema = discover_schema(self.conn)
        with self.assertRaises(ValidationError):
            add_foreign_key_column(
                self.conn,
                schema,
                source_table_name="projects",
                column_name="org_id",
                target_table_name="orgs",
                target_column_name="id",
                required=True,
                on_delete="SET NULL",
            )

    def test_rejects_non_unique_target_column(self):
        schema = discover_schema(self.conn)
        with self.assertRaises(ValidationError):
            add_foreign_key_column(
                self.conn,
                schema,
                source_table_name="projects",
                column_name="org_note",
                target_table_name="orgs",
                target_column_name="note",
                required=False,
                on_delete="RESTRICT",
            )

    def test_create_many_to_many_junction(self):
        schema = discover_schema(self.conn)
        res = create_many_to_many_junction(
            self.conn,
            schema,
            table_a_name="projects",
            col_a_name="id",
            table_b_name="tags",
            col_b_name="id",
            on_delete_a="CASCADE",
            on_delete_b="CASCADE",
        )
        jname = res["junction_table"]
        self.assertEqual(jname, "projects_tags_link")
        updated_schema = discover_schema(self.conn)
        counts = fetch_junction_links_count(self.conn, updated_schema)
        self.assertIn(jname, counts)
        self.assertEqual(counts[jname], 0)


class BackupAndRestoreTests(unittest.TestCase):
    def setUp(self):
        self.tmpdir = tempfile.TemporaryDirectory()
        self.db_path = os.path.join(self.tmpdir.name, "app.sqlite")
        self.backups_dir = os.path.join(self.tmpdir.name, "app_backups")
        conn = sqlite3.connect(self.db_path)
        conn.execute("CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT NOT NULL)")
        conn.execute("INSERT INTO items (id, name) VALUES (1, 'Alpha')")
        conn.commit()
        conn.close()

    def tearDown(self):
        self.tmpdir.cleanup()

    def test_backup_verify_tamper_and_restore_with_safety_backup(self):
        conn = sqlite3.connect(self.db_path)
        meta = create_backup(conn, self.backups_dir, label="initial")
        conn.close()
        self.assertTrue(meta["verified"])
        self.assertEqual(meta["table_count"], 1)

        backup_path = os.path.join(self.backups_dir, meta["filename"])
        ok_check = verify_sqlite_backup(backup_path, expected_sha256=meta["sha256"])
        self.assertTrue(ok_check["valid"])

        bad_check = verify_sqlite_backup(backup_path, expected_sha256="0" * 64)
        self.assertFalse(bad_check["valid"])
        self.assertFalse(bad_check["checksum_ok"])

        # Modify live DB, then restore from backup and verify safety backup exists.
        conn = sqlite3.connect(self.db_path)
        conn.execute("INSERT INTO items (id, name) VALUES (2, 'Beta')")
        conn.commit()
        conn.close()

        result = restore_from_backup(self.db_path, self.backups_dir, meta["filename"])
        self.assertIsNotNone(result["safety_backup"])
        self.assertTrue(result["verification"]["sqlite_ok"])

        conn = sqlite3.connect(self.db_path)
        rows = conn.execute("SELECT name FROM items ORDER BY id").fetchall()
        conn.close()
        self.assertEqual(rows, [("Alpha",)])

        all_backups = list_backups(self.backups_dir)
        self.assertEqual(len(all_backups), 2)
        labels = [b["label"] for b in all_backups]
        self.assertIn("pre_restore_safety", labels)


class JsonImportTests(unittest.TestCase):
    def setUp(self):
        self.conn = sqlite3.connect(":memory:")
        self.conn.row_factory = sqlite3.Row
        self.conn.execute(
            "CREATE TABLE contacts (id INTEGER PRIMARY KEY AUTOINCREMENT, full_name TEXT NOT NULL, age INTEGER)"
        )
        self.conn.commit()
        self.schema = discover_schema(self.conn)
        self.table = self.schema.get("contacts")

    def tearDown(self):
        self.conn.close()

    def test_preview_and_import_json_envelope(self):
        payload = {
            "format": "fieldbase_export",
            "records": [
                {"name": "Ada", "years": 36},
                {"name": "Grace", "years": 42},
            ],
        }
        raw = json.dumps(payload).encode("utf-8")
        keys, preview, total = parse_json_preview(raw)
        self.assertEqual(keys, ["name", "years"])
        self.assertEqual(total, 2)
        self.assertEqual(len(preview), 2)

        dry = validate_and_import_json(
            self.conn, self.table, raw, {"name": "full_name", "years": "age"}, dry_run=True
        )
        self.assertEqual(dry["valid_rows"], 2)
        self.assertEqual(dry["inserted_rows"], 0)
        self.assertEqual(self.conn.execute("SELECT COUNT(*) FROM contacts").fetchone()[0], 0)

        live = validate_and_import_json(
            self.conn, self.table, raw, {"name": "full_name", "years": "age"}, dry_run=False
        )
        self.assertEqual(live["inserted_rows"], 2)
        self.assertEqual(self.conn.execute("SELECT COUNT(*) FROM contacts").fetchone()[0], 2)

    def test_import_rollback_on_constraint_error(self):
        self.conn.execute("CREATE UNIQUE INDEX idx_contacts_name ON contacts(full_name)")
        self.conn.commit()
        table = discover_schema(self.conn).get("contacts")
        raw = json.dumps([
            {"name": "Dup", "age": 20},
            {"name": "Dup", "age": 21},
        ]).encode("utf-8")
        res = validate_and_import_json(
            self.conn, table, raw, {"name": "full_name", "age": "age"}, dry_run=False
        )
        self.assertEqual(res["inserted_rows"], 0)
        self.assertGreater(res["error_count"], 0)
        self.assertEqual(self.conn.execute("SELECT COUNT(*) FROM contacts").fetchone()[0], 0)


class SqlWorkspaceTests(unittest.TestCase):
    def setUp(self):
        self.conn = sqlite3.connect(":memory:")
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT)")
        self.conn.executemany(
            "INSERT INTO notes (body) VALUES (?)",
            [("First",), ("Second",), ("Third",)],
        )
        self.conn.commit()
        self.meta_tables = dict(DEFAULT_METADATA_TABLES)
        initialize_metadata(self.conn, self.meta_tables)

    def tearDown(self):
        self.conn.close()

    def test_classifier_and_security_blocks(self):
        self.assertEqual(classify_sql("SELECT * FROM notes")["kind"], "read")
        self.assertEqual(classify_sql("DELETE FROM notes WHERE id = 1")["kind"], "mutation")
        self.assertEqual(classify_sql("ATTACH DATABASE 'x.db' AS x")["kind"], "blocked")
        self.assertEqual(classify_sql("SELECT load_extension('evil')")["kind"], "blocked")
        self.assertEqual(classify_sql("DELETE FROM sqlite_master")["kind"], "blocked")
        self.assertEqual(classify_sql("SELECT 1; DROP TABLE notes;")["kind"], "blocked")

    def test_mutation_requires_confirmation_and_row_limit(self):
        with self.assertRaises(ValidationError):
            execute_sql_statement(
                self.conn, "INSERT INTO notes (body) VALUES ('NoConfirm')", confirm_mutation=False
            )

        res = execute_sql_statement(self.conn, "SELECT * FROM notes ORDER BY id", row_limit=2)
        self.assertEqual(res["row_count"], 2)
        self.assertTrue(res["truncated"])

        mut = execute_sql_statement(
            self.conn, "INSERT INTO notes (body) VALUES ('Confirmed')", confirm_mutation=True
        )
        self.assertEqual(mut["row_count"], 1)

    def test_sql_export_and_activity_log(self):
        schema = discover_schema(self.conn, metadata_table_names=list(self.meta_tables.values()))
        dump = export_table_to_sql(self.conn, schema, ["notes"], include_schema=True, row_limit=10)
        self.assertIn("CREATE TABLE", dump)
        self.assertIn("INSERT INTO", dump)
        self.assertIn("'First'", dump)

        append_activity_log(self.conn, self.meta_tables, "sql_read", "SELECT * FROM notes", "ok", 3)
        logs = load_activity_log(self.conn, self.meta_tables)
        self.assertEqual(len(logs), 1)
        self.assertEqual(logs[0]["action"], "sql_read")


class AutomationTests(unittest.TestCase):
    def setUp(self):
        self.conn = sqlite3.connect(":memory:")
        self.conn.row_factory = sqlite3.Row
        self.meta_tables = dict(DEFAULT_METADATA_TABLES)
        initialize_metadata(self.conn, self.meta_tables)

    def tearDown(self):
        self.conn.close()

    def test_nocode_actions(self):
        res_def = execute_rule_on_record(
            {"mode": "nocode", "action": "set_default", "field": "status", "value": "open"},
            {"status": ""},
        )
        self.assertTrue(res_def["ok"])
        self.assertEqual(res_def["record"]["status"], "open")

        res_req = execute_rule_on_record(
            {"mode": "nocode", "action": "validate_required", "field": "title", "message": "Title needed"},
            {"title": "  "},
        )
        self.assertFalse(res_req["ok"])
        self.assertEqual(res_req["error"], "Title needed")

        res_rng = execute_rule_on_record(
            {"mode": "nocode", "action": "validate_range", "field": "score", "min_value": 1, "max_value": 10},
            {"score": 15},
        )
        self.assertFalse(res_rng["ok"])

        res_rx = execute_rule_on_record(
            {"mode": "nocode", "action": "validate_regex", "field": "code", "value": r"^PRJ-\d+$"},
            {"code": "BAD"},
        )
        self.assertFalse(res_rx["ok"])

        res_not = execute_rule_on_record(
            {"mode": "nocode", "action": "log_notification", "message": "Created item"},
            {},
        )
        self.assertEqual(res_not["notifications"], ["Created item"])

    def test_sandboxed_script_dsl_and_blocks(self):
        self.assertTrue(len(validate_script_syntax("import os")) > 0)
        self.assertTrue(len(validate_script_syntax("eval('1+1')")) > 0)
        self.assertTrue(len(validate_script_syntax("fetch('https://evil.example')")) > 0)

        script = (
            'if (!record.get("status")) { record.set("status", "pending") }\n'
            'if (!record.get("title")) { record.reject("Missing title") }\n'
            'notify("Rule ran")\n'
        )
        self.assertEqual(validate_script_syntax(script), [])

        ok_res = execute_rule_on_record({"mode": "script", "script": script}, {"title": "Ship it", "status": ""})
        self.assertTrue(ok_res["ok"])
        self.assertEqual(ok_res["record"]["status"], "pending")
        self.assertEqual(ok_res["notifications"], ["Rule ran"])

        bad_res = execute_rule_on_record({"mode": "script", "script": script}, {"title": ""})
        self.assertFalse(bad_res["ok"])
        self.assertEqual(bad_res["error"], "Missing title")

    def test_save_rule_version_history(self):
        v1 = save_rule(
            self.conn,
            self.meta_tables,
            {
                "name": "Require Title",
                "target_table": "tasks",
                "event": "before_create",
                "mode": "nocode",
                "action": "validate_required",
                "field": "title",
            },
        )
        self.assertEqual(v1["version"], 1)
        v2 = save_rule(
            self.conn,
            self.meta_tables,
            {
                "id": v1["id"],
                "name": "Require Title v2",
                "target_table": "tasks",
                "event": "before_update",
                "mode": "nocode",
                "action": "validate_required",
                "field": "title",
            },
        )
        self.assertEqual(v2["version"], 2)
        self.assertEqual(len(v2["history"]), 1)
        self.assertEqual(v2["history"][0]["version"], 1)
        loaded = load_rules(self.conn, self.meta_tables, table_name="tasks")
        self.assertEqual(len(loaded), 1)


class FormTemplatesTests(unittest.TestCase):
    def test_html_sanitizer_strips_xss_and_escapes_bindings(self):
        dirty = (
            '<div class="card" onclick="alert(1)">'
            '<h3>{{record.title}}</h3>'
            '<script>alert("xss")</script>'
            '<svg onload="alert(2)"></svg>'
            '<iframe src="https://evil.example"></iframe>'
            '</div>'
        )
        clean = sanitize_form_html(dirty)
        self.assertNotIn("<script", clean.lower())
        self.assertNotIn("<svg", clean.lower())
        self.assertNotIn("<iframe", clean.lower())
        self.assertNotIn("onclick", clean.lower())

        rendered = render_safe_form_template(dirty, {"title": '<img src=x onerror=alert(9)>'})
        self.assertNotIn("<img", rendered)
        self.assertIn("&lt;img src=x onerror=alert(9)&gt;", rendered)

    def test_css_scoping_and_blocking(self):
        raw_css = (
            "@import url('https://evil.example/a.css');\n"
            ".box, p { color: #222; background: url('https://evil.example/b.png'); }"
        )
        scoped = scope_form_css(raw_css)
        self.assertNotIn("@import", scoped.lower())
        self.assertNotIn("url(", scoped.lower())
        self.assertIn(".fb-custom-form-scope .box, .fb-custom-form-scope p", scoped)


if __name__ == "__main__":
    unittest.main()
