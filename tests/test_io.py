# -*- coding: utf-8 -*-
"""Tests for CSV import validation, transaction rollback, formula-safe export, and JSON export."""

import json
import os
import tempfile
import unittest

from fieldbase.db import discover_schema, open_connection, require_table
from fieldbase.io_service import (
    export_rows_to_csv,
    export_rows_to_json,
    parse_csv_preview,
    validate_and_import_csv,
)
from fieldbase.security import escape_csv_cell
from scripts.create_sample_db import create_sample_database


class TestImportExport(unittest.TestCase):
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

    def test_csv_formula_injection_protection(self):
        self.assertEqual(escape_csv_cell("=CMD|' /C calc'!A0"), "'=CMD|' /C calc'!A0")
        self.assertEqual(escape_csv_cell("+1+1"), "'+1+1")
        self.assertEqual(escape_csv_cell("-2+3"), "'-2+3")
        self.assertEqual(escape_csv_cell("@SUM(A1:A2)"), "'@SUM(A1:A2)")
        self.assertEqual(escape_csv_cell("normal text"), "normal text")

        csv_out = export_rows_to_csv(
            ["title", "note"],
            [{"title": "=1+1", "note": "safe"}],
            protect_formulas=True,
        )
        self.assertIn("'=1+1", csv_out)

    def test_csv_import_validation_and_rollback(self):
        bad_csv = (
            "title,status,priority\n"
            "Good Row,Open,1\n"
            "Bad Priority,Open,not_an_int\n"
        ).encode("utf-8")

        headers, preview, total = parse_csv_preview(bad_csv)
        self.assertEqual(headers, ["title", "status", "priority"])
        self.assertEqual(total, 2)
        self.assertEqual(len(preview), 2)

        report = validate_and_import_csv(
            self.conn,
            self.tasks,
            raw_bytes=bad_csv,
            column_mapping={0: "title", 1: "status", 2: "priority"},
            dry_run=False,
        )
        self.assertEqual(report["inserted_rows"], 0)
        self.assertEqual(len(report["errors"]), 1)
        self.assertEqual(report["errors"][0]["row"], 3)
        self.assertEqual(report["errors"][0]["column"], "priority")

    def test_csv_import_never_executes_sql_and_commits_cleanly(self):
        sql_like_csv = (
            "title,status,priority\n"
            "\"DROP TABLE tasks; --\",Open,2\n"
            "\"Second valid row\",In Progress,3\n"
        ).encode("utf-8-sig")

        report = validate_and_import_csv(
            self.conn,
            self.tasks,
            raw_bytes=sql_like_csv,
            column_mapping={0: "title", 1: "status", 2: "priority"},
            dry_run=False,
        )
        self.assertEqual(report["inserted_rows"], 2)
        self.assertEqual(report["errors"], [])

        row = self.conn.execute(
            "SELECT title FROM tasks WHERE title = ?", ("DROP TABLE tasks; --",)
        ).fetchone()
        self.assertIsNotNone(row)

    def test_json_export_handles_blobs_safely(self):
        raw = export_rows_to_json(
            "contacts",
            ["id", "full_name", "avatar_blob"],
            [{"id": 1, "full_name": "Elena", "avatar_blob": b"\x89PNG"}],
            include_blob_base64=True,
        )
        parsed = json.loads(raw)
        self.assertEqual(parsed["format"], "fieldbase_export")
        self.assertEqual(parsed["records"][0]["avatar_blob"]["__sqlite_type__"], "BLOB")
        self.assertIn("base64", parsed["records"][0]["avatar_blob"])


if __name__ == "__main__":
    unittest.main()
