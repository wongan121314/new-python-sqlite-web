# -*- coding: utf-8 -*-
"""Tests for SQLite schema discovery, unusual names, WITHOUT ROWID, no-PK, and errors."""

import os
import sqlite3
import tempfile
import unittest

from fieldbase.db import (
    DatabaseError,
    ReadOnlyError,
    discover_schema,
    open_connection,
    require_table,
    storage_class_of,
)
from scripts.create_sample_db import create_sample_database


class TestSchemaAndDB(unittest.TestCase):
    def setUp(self):
        self.tmpdir = tempfile.TemporaryDirectory()
        self.db_path = os.path.join(self.tmpdir.name, "sample.sqlite")
        create_sample_database(self.db_path)

    def tearDown(self):
        self.tmpdir.cleanup()

    def test_discovers_tables_views_unusual_names_and_special_flags(self):
        conn = open_connection(self.db_path, read_only=True)
        try:
            schema = discover_schema(conn)
            table_names = [t.name for t in schema.tables]
            view_names = [v.name for v in schema.views]

            self.assertIn("organizations", table_names)
            self.assertIn("contacts", table_names)
            self.assertIn("kv_settings", table_names)
            self.assertIn("audit_notes", table_names)
            self.assertIn('Project "Alpha" Metrics', table_names)
            self.assertIn("v_contact_directory", view_names)

            kv = require_table(schema, "kv_settings")
            self.assertTrue(kv.without_rowid)
            self.assertFalse(kv.has_rowid)
            self.assertEqual(kv.pk_names, ["namespace", "key"])
            self.assertEqual(kv.address_mode, "pk")

            audit = require_table(schema, "audit_notes")
            self.assertEqual(audit.pk_columns, [])
            self.assertTrue(audit.has_rowid)
            self.assertEqual(audit.address_mode, "rowid")
            self.assertIn("implicit rowid", audit.row_edit_warning)

            weird = require_table(schema, 'Project "Alpha" Metrics')
            self.assertIn("metric-id", weird.column_names)
            self.assertIn("order", weird.column_names)
            self.assertIn("metric label", weird.column_names)
            self.assertEqual(weird.column_map["payload"].declared_type, "JSON_PAYLOAD")

            contacts = require_table(schema, "contacts")
            self.assertIn("organization_id", contacts.fk_by_column)
            self.assertEqual(contacts.fk_by_column["organization_id"].target_table, "organizations")

            view = require_table(schema, "v_contact_directory")
            self.assertEqual(view.kind, "view")
            self.assertFalse(view.can_insert)
        finally:
            conn.close()

    def test_read_only_connection_blocks_writes(self):
        conn = open_connection(self.db_path, read_only=True)
        try:
            with self.assertRaises(sqlite3.OperationalError):
                conn.execute("CREATE TABLE should_fail (id INTEGER)")
        finally:
            conn.close()

    def test_internal_tables_are_protected(self):
        conn = open_connection(self.db_path, read_only=True)
        try:
            schema = discover_schema(conn)
            internal_names = [t.name for t in schema.internal_tables]
            self.assertIn("sqlite_sequence", internal_names)
            with self.assertRaises(ReadOnlyError):
                require_table(schema, "sqlite_sequence", allow_internal=False)
        finally:
            conn.close()

    def test_storage_classes(self):
        self.assertEqual(storage_class_of(None), "NULL")
        self.assertEqual(storage_class_of(42), "INTEGER")
        self.assertEqual(storage_class_of(3.14), "REAL")
        self.assertEqual(storage_class_of("hello"), "TEXT")
        self.assertEqual(storage_class_of(b"\x01\x02"), "BLOB")

    def test_corrupt_database_produces_actionable_error(self):
        corrupt = os.path.join(self.tmpdir.name, "corrupt.sqlite")
        with open(corrupt, "wb") as handle:
            handle.write(b"SQLite format 3\x00" + b"\xff" * 4096)
        conn = open_connection(corrupt, read_only=True)
        try:
            with self.assertRaises(DatabaseError) as ctx:
                discover_schema(conn)
            msg = ctx.exception.user_message.lower()
            self.assertTrue("malformed" in msg or "corrupt" in msg or "sqlite error" in msg)
        finally:
            conn.close()


if __name__ == "__main__":
    unittest.main()
