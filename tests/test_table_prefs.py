# -*- coding: utf-8 -*-
"""Unit tests for per-table field options (range, choices, MIME types) & deletion locks."""

import ast
import os
import sqlite3
import tempfile
import unittest

from fieldbase.db import ReadOnlyError, ValidationError
from fieldbase.metadata import initialize_metadata
from fieldbase.table_prefs import (
    build_accept_attr,
    get_locked_tables,
    get_table_field_options,
    load_table_prefs,
    migrate_column_dropped,
    migrate_column_renamed,
    migrate_table_deleted,
    migrate_table_renamed,
    normalize_column_options,
    parse_choices,
    parse_mime_types,
    resolve_prefs_path,
    set_column_field_options,
    set_table_deletion_lock,
)

META_TABLES = {
    "meta": "__app_meta",
    "views": "__app_views",
    "forms": "__app_forms",
    "attachments": "__app_attachments",
}


class TestTablePrefs(unittest.TestCase):
    def setUp(self):
        self.tmpdir = tempfile.TemporaryDirectory()
        self.db_path = os.path.join(self.tmpdir.name, "test.sqlite")
        self.conn = sqlite3.connect(self.db_path)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("CREATE TABLE items (id INTEGER PRIMARY KEY, score RANGE, status SINGLE_CHOICE, doc FILE);")
        self.conn.commit()

    def tearDown(self):
        self.conn.close()
        self.tmpdir.cleanup()

    def test_parse_mime_types_valid_and_filters_invalid(self):
        raw = "Application/PDF, image/*, audio/mp4, not a mime, ../evil, */*, image/*"
        parsed = parse_mime_types(raw)
        self.assertEqual(parsed, ["application/pdf", "image/*", "audio/mp4", "*/*"])

    def test_parse_choices_dedupes_and_trims(self):
        self.assertEqual(parse_choices(" Low , Medium, Low, High , "), ["Low", "Medium", "High"])

    def test_build_accept_attr_combines_mime_and_extensions(self):
        accept = build_accept_attr(
            "file",
            {
                "allowed_mime_types": ["application/pdf", "image/png"],
                "allowed_extensions": [".pdf", ".png"],
            },
        )
        self.assertEqual(accept, "application/pdf,image/png,.pdf,.png")
        self.assertEqual(build_accept_attr("camera", {}), "image/*")
        self.assertEqual(build_accept_attr("audio", {}), "audio/*")
        self.assertEqual(build_accept_attr("video", {}), "video/*")
        self.assertEqual(build_accept_attr("file", {}), "*/*")

    def test_normalize_column_options_range_and_validation(self):
        opts = normalize_column_options(
            "range",
            {"min": "10", "max": "50", "step": "5", "unit": "kg", "show_value": True, "show_number_input": False},
        )
        self.assertEqual(opts["min"], 10)
        self.assertEqual(opts["max"], 50)
        self.assertEqual(opts["step"], 5)
        self.assertEqual(opts["unit"], "kg")
        self.assertTrue(opts["show_value"])
        self.assertFalse(opts["show_number_input"])

        with self.assertRaises(ValidationError):
            normalize_column_options("range", {"min": 20, "max": 10, "step": 1})
        with self.assertRaises(ValidationError):
            normalize_column_options("range", {"min": 0, "max": 10, "step": 0})

    def test_normalize_column_options_select_multiselect_and_file(self):
        sel_opts = normalize_column_options("select", {"choices": "Open, Closed", "display_mode": "radio"})
        self.assertEqual(sel_opts, {"choices": ["Open", "Closed"], "display_mode": "radio"})

        multi_opts = normalize_column_options("multiselect", {"choices": ["A", "B", "A"]})
        self.assertEqual(multi_opts, {"choices": ["A", "B"]})

        file_opts = normalize_column_options(
            "file",
            {
                "allowed_mime_types": "application/pdf, image/*",
                "allowed_extensions": "pdf, .png",
                "max_file_size_mb": 10,
                "multiple": True,
                "storage_mode": "blob",
            },
        )
        self.assertEqual(file_opts["allowed_mime_types"], ["application/pdf", "image/*"])
        self.assertEqual(file_opts["allowed_extensions"], [".pdf", ".png"])
        self.assertEqual(file_opts["max_file_size_mb"], 10.0)
        self.assertTrue(file_opts["multiple"])
        self.assertEqual(file_opts["storage_mode"], "blob")

    def test_read_does_not_create_sidecar_before_metadata_init(self):
        sidecar = resolve_prefs_path(self.db_path)
        self.assertFalse(os.path.exists(sidecar))
        prefs = load_table_prefs(self.conn, META_TABLES, db_path=self.db_path)
        self.assertEqual(prefs, {"field_options": {}, "locked_tables": []})
        self.assertFalse(os.path.exists(sidecar))

    def test_sidecar_persistence_and_migrations_without_metadata(self):
        set_column_field_options(
            self.conn,
            META_TABLES,
            "items",
            "score",
            "range",
            {"min": 0, "max": 20, "step": 2, "unit": "pts"},
            db_path=self.db_path,
        )
        set_table_deletion_lock(self.conn, META_TABLES, "items", True, db_path=self.db_path)
        self.assertIn("items", get_locked_tables(self.conn, META_TABLES, db_path=self.db_path))

        migrate_column_renamed(self.conn, META_TABLES, "items", "score", "rating_score", db_path=self.db_path)
        opts = get_table_field_options(self.conn, META_TABLES, "items", db_path=self.db_path)
        self.assertIn("rating_score", opts)
        self.assertNotIn("score", opts)

        migrate_table_renamed(self.conn, META_TABLES, "items", "records", db_path=self.db_path)
        self.assertIn("records", get_locked_tables(self.conn, META_TABLES, db_path=self.db_path))
        self.assertIn("rating_score", get_table_field_options(self.conn, META_TABLES, "records", db_path=self.db_path))

        migrate_column_dropped(self.conn, META_TABLES, "records", "rating_score", db_path=self.db_path)
        self.assertEqual(get_table_field_options(self.conn, META_TABLES, "records", db_path=self.db_path), {})

        migrate_table_deleted(self.conn, META_TABLES, "records", db_path=self.db_path)
        self.assertNotIn("records", get_locked_tables(self.conn, META_TABLES, db_path=self.db_path))

    def test_app_meta_persistence_and_readonly_guard(self):
        initialize_metadata(self.conn, META_TABLES, read_only=False)
        with self.assertRaises(ReadOnlyError):
            set_table_deletion_lock(self.conn, META_TABLES, "items", True, db_path=self.db_path, read_only=True)
        with self.assertRaises(ReadOnlyError):
            set_column_field_options(
                self.conn, META_TABLES, "items", "doc", "file", {"allowed_mime_types": "application/pdf"}, db_path=self.db_path, read_only=True
            )

        set_column_field_options(
            self.conn,
            META_TABLES,
            "items",
            "doc",
            "file",
            {"allowed_mime_types": "application/pdf, text/plain"},
            db_path=self.db_path,
        )
        set_table_deletion_lock(self.conn, META_TABLES, "items", True, db_path=self.db_path)
        self.assertIn("items", get_locked_tables(self.conn, META_TABLES, db_path=self.db_path))
        self.assertEqual(
            get_table_field_options(self.conn, META_TABLES, "items", db_path=self.db_path)["doc"]["allowed_mime_types"],
            ["application/pdf", "text/plain"],
        )

    def test_python38_ast_compatibility(self):
        path = os.path.join(os.path.dirname(os.path.dirname(__file__)), "fieldbase", "table_prefs.py")
        with open(path, "r", encoding="utf-8") as fh:
            ast.parse(fh.read(), filename=path, feature_version=(3, 8))


if __name__ == "__main__":
    unittest.main()
