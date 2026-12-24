# -*- coding: utf-8 -*-
"""Tests for validated table creation, renaming, column add/rename/drop, and table deletion."""

import os
import sqlite3
import tempfile
import unittest

from fieldbase.db import ReadOnlyError, ValidationError, discover_schema, open_connection, require_table
from fieldbase.schema_ops import (
    add_column,
    create_table,
    drop_column,
    drop_table,
    rename_column,
    rename_table,
)
from scripts.create_sample_db import create_sample_database


class TestSchemaOps(unittest.TestCase):
    def setUp(self):
        self.tmpdir = tempfile.TemporaryDirectory()
        self.db_path = os.path.join(self.tmpdir.name, "sample.sqlite")
        create_sample_database(self.db_path)
        self.conn = open_connection(self.db_path, read_only=False)

    def tearDown(self):
        self.conn.close()
        self.tmpdir.cleanup()

    def test_create_rename_alter_and_drop_table(self):
        schema = discover_schema(self.conn)
        created = create_table(
            self.conn,
            schema,
            table_name="field captures",
            columns=[
                {"name": "id", "declared_type": "INTEGER", "primary_key": True, "autoincrement": True},
                {"name": "color_hex", "declared_type": "COLOR", "default_value": "#2c4c86"},
                {"name": "captured_on", "declared_type": "DATE"},
                {"name": "voice_clip", "declared_type": "AUDIO"},
            ],
        )
        self.assertEqual(created, "field captures")

        schema = discover_schema(self.conn)
        tbl = require_table(schema, "field captures")
        self.assertIn("color_hex", tbl.column_names)

        renamed = rename_table(self.conn, schema, tbl, "media_logs")
        self.assertEqual(renamed, "media_logs")

        schema = discover_schema(self.conn)
        tbl = require_table(schema, "media_logs")
        add_column(self.conn, tbl, "video_clip", "VIDEO")

        schema = discover_schema(self.conn)
        tbl = require_table(schema, "media_logs")
        self.assertIn("video_clip", tbl.column_names)

        if sqlite3.sqlite_version_info >= (3, 25, 0):
            rename_column(self.conn, tbl, "video_clip", "clip_ref")
            schema = discover_schema(self.conn)
            tbl = require_table(schema, "media_logs")
            self.assertIn("clip_ref", tbl.column_names)

        if sqlite3.sqlite_version_info >= (3, 35, 0):
            drop_column(self.conn, tbl, "clip_ref")
            schema = discover_schema(self.conn)
            tbl = require_table(schema, "media_logs")
            self.assertNotIn("clip_ref", tbl.column_names)

        drop_table(self.conn, tbl)
        schema = discover_schema(self.conn)
        self.assertIsNone(schema.get("media_logs"))

    def test_guards_internal_metadata_readonly_and_invalid_types(self):
        schema = discover_schema(self.conn, metadata_table_names=["__app_views"])
        with self.assertRaises(ValidationError):
            create_table(self.conn, schema, "sqlite_evil", [{"name": "id", "declared_type": "INTEGER"}])
        with self.assertRaises(ValidationError):
            create_table(self.conn, schema, "bad_type", [{"name": "a", "declared_type": "TEXT); DROP TABLE tasks;--"}])
        with self.assertRaises(ReadOnlyError):
            create_table(self.conn, schema, "ro_tbl", [{"name": "id", "declared_type": "INTEGER"}], read_only=True)


if __name__ == "__main__":
    unittest.main()
