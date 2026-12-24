# -*- coding: utf-8 -*-
"""Tests for CRUD transactions, rollback, partial updates, WITHOUT ROWID, and no-PK tables."""

import os
import tempfile
import unittest

from fieldbase.db import (
    DatabaseError,
    ReadOnlyError,
    discover_schema,
    open_connection,
    require_table,
    transaction,
)
from fieldbase.records import (
    delete_record,
    encode_row_locator,
    get_record,
    insert_record,
    update_record,
    validate_submission_against_fields,
)
from scripts.create_sample_db import create_sample_database


class TestRecordsAndTransactions(unittest.TestCase):
    def setUp(self):
        self.tmpdir = tempfile.TemporaryDirectory()
        self.db_path = os.path.join(self.tmpdir.name, "sample.sqlite")
        create_sample_database(self.db_path)
        self.conn = open_connection(self.db_path, read_only=False)
        self.schema = discover_schema(self.conn)

    def tearDown(self):
        self.conn.close()
        self.tmpdir.cleanup()

    def test_partial_edit_preserves_omitted_fields_and_blobs(self):
        contacts = require_table(self.schema, "contacts")
        locator = encode_row_locator(contacts, {"id": 1})
        orig_rec, _, _ = get_record(self.conn, contacts, locator)
        self.assertIsInstance(orig_rec["avatar_blob"], bytes)

        # Only update 'role'; 'notes', 'email', and 'avatar_blob' must remain untouched.
        update_record(self.conn, contacts, locator, {"role": "Principal Director"})
        updated_rec, _, _ = get_record(self.conn, contacts, locator)
        self.assertEqual(updated_rec["role"], "Principal Director")
        self.assertEqual(updated_rec["notes"], orig_rec["notes"])
        self.assertEqual(updated_rec["avatar_blob"], orig_rec["avatar_blob"])

    def test_composite_pk_without_rowid_crud(self):
        kv = require_table(self.schema, "kv_settings")
        insert_record(
            self.conn,
            kv,
            {"namespace": "sync", "key": "mode", "value": "manual", "updated_at": "2026-12-21"},
        )
        loc = encode_row_locator(kv, {"namespace": "sync", "key": "mode"})
        rec, _, _ = get_record(self.conn, kv, loc)
        self.assertEqual(rec["value"], "manual")

        update_record(self.conn, kv, loc, {"value": "verified"})
        rec2, _, _ = get_record(self.conn, kv, loc)
        self.assertEqual(rec2["value"], "verified")

        delete_record(self.conn, kv, loc)
        self.assertIsNone(self.conn.execute("SELECT 1 FROM kv_settings WHERE namespace='sync'").fetchone())

    def test_no_pk_table_uses_implicit_rowid(self):
        audit = require_table(self.schema, "audit_notes")
        rowid = insert_record(
            self.conn,
            audit,
            {"event_time": "2026-12-21 12:00", "author": "Tester", "message": "Hello rowid"},
        )
        self.assertIsNotNone(rowid)
        loc = encode_row_locator(audit, {}, rowid=rowid)
        update_record(self.conn, audit, loc, {"message": "Updated via rowid"})
        rec, _, _ = get_record(self.conn, audit, loc)
        self.assertEqual(rec["message"], "Updated via rowid")
        delete_record(self.conn, audit, loc)

    def test_transaction_rolls_back_on_error(self):
        before = self.conn.execute("SELECT COUNT(*) AS c FROM organizations").fetchone()["c"]
        with self.assertRaises(Exception):
            with transaction(self.conn):
                self.conn.execute(
                    "INSERT INTO organizations (name, sector) VALUES (?, ?)",
                    ("Rollback Test Org", "Test"),
                )
                # Duplicate UNIQUE name triggers rollback
                self.conn.execute(
                    "INSERT INTO organizations (name, sector) VALUES (?, ?)",
                    ("Northwind Field Lab", "Dup"),
                )
        after = self.conn.execute("SELECT COUNT(*) AS c FROM organizations").fetchone()["c"]
        self.assertEqual(before, after)

    def test_read_only_flag_blocks_crud(self):
        tasks = require_table(self.schema, "tasks")
        with self.assertRaises(ReadOnlyError):
            insert_record(self.conn, tasks, {"title": "Blocked"}, read_only=True)
        with self.assertRaises(ReadOnlyError):
            delete_record(self.conn, tasks, encode_row_locator(tasks, {"id": 1}), read_only=True)

    def test_fk_constraint_translated_to_friendly_error(self):
        tasks = require_table(self.schema, "tasks")
        with self.assertRaises(DatabaseError) as ctx:
            insert_record(self.conn, tasks, {"title": "Bad FK", "owner_id": 999999})
        self.assertIn("foreign key", ctx.exception.user_message.lower())

    def test_server_side_form_validation_preserves_omitted_fields(self):
        tasks = require_table(self.schema, "tasks")
        fields = [
            {"column": "title", "editor": "text", "required": True},
            {"column": "priority", "editor": "integer", "required": True},
            {"column": "details", "editor": "textarea", "required": False},
        ]
        cleaned, errors = validate_submission_against_fields(
            tasks,
            fields,
            submitted_values={"priority": "not-a-number"},
            submitted_nulls=[],
            submitted_present=["priority"],
            is_edit=True,
        )
        self.assertIn("priority", errors)
        self.assertNotIn("title", cleaned)
        self.assertNotIn("details", cleaned)


if __name__ == "__main__":
    unittest.main()
