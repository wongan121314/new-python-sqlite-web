# -*- coding: utf-8 -*-
"""Tests for explicit metadata initialization, collision safety, views, forms, and malformed configs."""

import os
import tempfile
import unittest

from fieldbase.config import DEFAULT_METADATA_TABLES
from fieldbase.db import ReadOnlyError, ValidationError, discover_schema, open_connection, require_table
from fieldbase.forms_service import duplicate_form, list_forms, rename_form, save_form
from fieldbase.metadata import check_metadata_status, initialize_metadata, safe_load_json_config
from fieldbase.views_service import delete_view, duplicate_view, list_views, rename_view, save_view
from scripts.create_sample_db import create_sample_database


class TestMetadataViewsForms(unittest.TestCase):
    def setUp(self):
        self.tmpdir = tempfile.TemporaryDirectory()
        self.db_path = os.path.join(self.tmpdir.name, "sample.sqlite")
        create_sample_database(self.db_path)
        self.conn = open_connection(self.db_path, read_only=False)
        self.schema = discover_schema(self.conn)
        self.tasks = require_table(self.schema, "tasks")

    def tearDown(self):
        self.conn.close()
        self.tmpdir.cleanup()

    def test_metadata_not_created_on_open_and_requires_init(self):
        status = check_metadata_status(self.conn, DEFAULT_METADATA_TABLES)
        self.assertFalse(status.initialized)
        self.assertEqual(len(status.missing_tables), 4)

        with self.assertRaises(ReadOnlyError):
            save_view(self.conn, DEFAULT_METADATA_TABLES, "V1", self.tasks, {"view_type": "table"})

    def test_explicit_init_creates_versioned_metadata(self):
        status = initialize_metadata(self.conn, DEFAULT_METADATA_TABLES)
        self.assertTrue(status.initialized)
        self.assertEqual(status.schema_version, 1)

    def test_collision_detection_never_overwrites_existing_table(self):
        self.conn.execute("CREATE TABLE __app_views (custom_id INTEGER PRIMARY KEY, secret TEXT)")
        self.conn.execute("INSERT INTO __app_views VALUES (1, 'preserve-me')")

        status = check_metadata_status(self.conn, DEFAULT_METADATA_TABLES)
        self.assertTrue(status.has_collisions)

        with self.assertRaises(ReadOnlyError):
            initialize_metadata(self.conn, DEFAULT_METADATA_TABLES)

        # Ensure original user table is intact.
        row = self.conn.execute("SELECT secret FROM __app_views WHERE custom_id=1").fetchone()
        self.assertEqual(row["secret"], "preserve-me")

    def test_views_and_forms_crud_and_malformed_json_resilience(self):
        initialize_metadata(self.conn, DEFAULT_METADATA_TABLES)

        vid = save_view(
            self.conn,
            DEFAULT_METADATA_TABLES,
            name="Open Tasks",
            table=self.tasks,
            raw_config={
                "view_type": "grid",
                "visible_columns": ["title", "status", "priority"],
                "filters": [{"field": "status", "op": "eq", "value": "Open"}],
                "sorts": [{"field": "priority", "direction": "ASC"}],
            },
        )
        dup_vid = duplicate_view(self.conn, DEFAULT_METADATA_TABLES, vid)
        rename_view(self.conn, DEFAULT_METADATA_TABLES, dup_vid, "Open Tasks Copy")
        views = list_views(self.conn, DEFAULT_METADATA_TABLES, "tasks")
        self.assertEqual(len(views), 2)
        delete_view(self.conn, DEFAULT_METADATA_TABLES, dup_vid)

        fid = save_form(
            self.conn,
            DEFAULT_METADATA_TABLES,
            name="Task Entry",
            table=self.tasks,
            raw_config={
                "description": "Quick entry",
                "fields": [
                    {"column": "title", "label": "Title", "section": "Core", "editor": "text", "required": True},
                    {"column": "priority", "label": "Priority", "section": "Core", "editor": "integer"},
                ],
                "attachment_fields": [{"name": "specs", "label": "Spec Files", "multiple": True}],
            },
        )
        dup_fid = duplicate_form(self.conn, DEFAULT_METADATA_TABLES, fid)
        rename_form(self.conn, DEFAULT_METADATA_TABLES, dup_fid, "Task Entry v2")
        forms = list_forms(self.conn, DEFAULT_METADATA_TABLES, "tasks")
        self.assertEqual(len(forms), 2)

        # Inject a malformed JSON row and verify list_views does not crash.
        self.conn.execute(
            "INSERT INTO __app_views (id, name, target_table, config_version, config_json, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            ("badjson", "Corrupt View", "tasks", 1, "{not valid json", "2026-01-01", "2026-01-01"),
        )
        views_after = list_views(self.conn, DEFAULT_METADATA_TABLES, "tasks")
        corrupt = [v for v in views_after if v["id"] == "badjson"][0]
        self.assertIsNotNone(corrupt["config_error"])

        cfg, err = safe_load_json_config('{"version": 99}')
        self.assertIsNone(cfg)
        self.assertIn("newer", err)

    def test_invalid_form_editor_rejected(self):
        initialize_metadata(self.conn, DEFAULT_METADATA_TABLES)
        with self.assertRaises(ValidationError):
            save_form(
                self.conn,
                DEFAULT_METADATA_TABLES,
                name="Bad Form",
                table=self.tasks,
                raw_config={"fields": [{"column": "title", "editor": "script_eval"}]},
            )


if __name__ == "__main__":
    unittest.main()
