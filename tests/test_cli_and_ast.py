# -*- coding: utf-8 -*-
"""Tests for Python 3.8.8 AST compatibility and CLI argument parsing."""

import ast
import os
import tempfile
import unittest

from fieldbase.config import ConfigError, load_config_file, parse_cli_args, validate_database_path
from scripts.create_sample_db import create_sample_database


PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class TestPython38Compatibility(unittest.TestCase):
    def test_all_python_files_parse_under_python_38(self):
        checked = 0
        for dirpath, dirnames, filenames in os.walk(PROJECT_ROOT):
            dirnames[:] = [d for d in dirnames if d not in ("node_modules", ".git", "dist", "__pycache__")]
            for fname in filenames:
                if not fname.endswith(".py"):
                    continue
                fpath = os.path.join(dirpath, fname)
                with open(fpath, "r", encoding="utf-8") as handle:
                    source = handle.read()
                ast.parse(source, filename=fpath, feature_version=(3, 8))
                checked += 1
        self.assertGreater(checked, 10)


class TestCLIParsing(unittest.TestCase):
    def setUp(self):
        self.tmpdir = tempfile.TemporaryDirectory()
        self.db_path = os.path.join(self.tmpdir.name, "test.sqlite")
        create_sample_database(self.db_path)

    def tearDown(self):
        self.tmpdir.cleanup()

    def test_defaults_bind_localhost(self):
        cfg, warnings = parse_cli_args([self.db_path])
        self.assertEqual(cfg.host, "127.0.0.1")
        self.assertEqual(cfg.port, 5000)
        self.assertFalse(cfg.read_only)
        self.assertFalse(cfg.open_browser)
        self.assertEqual(cfg.resolved_db_path, os.path.realpath(self.db_path))
        self.assertEqual(warnings, [])

    def test_read_only_and_open_browser_flags(self):
        cfg, _ = parse_cli_args([
            self.db_path,
            "--read-only",
            "--port", "5055",
            "--open-browser",
            "--max-upload-mb", "4",
        ])
        self.assertTrue(cfg.read_only)
        self.assertEqual(cfg.port, 5055)
        self.assertTrue(cfg.open_browser)
        self.assertEqual(cfg.max_upload_mb, 4)

    def test_non_localhost_emits_warning(self):
        cfg, warnings = parse_cli_args([self.db_path, "--host", "0.0.0.0"])
        self.assertEqual(cfg.host, "0.0.0.0")
        self.assertTrue(any("WARNING" in w for w in warnings))

    def test_missing_database_allowed_when_create_enabled(self):
        new_db = os.path.join(self.tmpdir.name, "new_empty.sql")
        resolved = validate_database_path(new_db, allow_create=True)
        self.assertEqual(resolved, os.path.realpath(new_db))
        self.assertFalse(os.path.exists(new_db))
        cfg, warnings = parse_cli_args([new_db])
        self.assertEqual(cfg.resolved_db_path, os.path.realpath(new_db))
        self.assertTrue(any("empty SQLite database" in w for w in warnings))

    def test_missing_database_rejected_in_read_only_mode(self):
        missing = os.path.join(self.tmpdir.name, "does_not_exist.db")
        with self.assertRaises(ConfigError) as ctx:
            parse_cli_args([missing, "--read-only"])
        self.assertIn("does not exist", str(ctx.exception))
        self.assertFalse(os.path.exists(missing))

    def test_missing_parent_directory_rejected(self):
        missing_dir = os.path.join(self.tmpdir.name, "no_such_dir", "test.sql")
        with self.assertRaises(ConfigError) as ctx:
            validate_database_path(missing_dir, allow_create=True)
        self.assertIn("Parent directory does not exist", str(ctx.exception))

    def test_empty_zero_byte_database_accepted(self):
        empty_db = os.path.join(self.tmpdir.name, "empty.sql")
        open(empty_db, "wb").close()
        resolved = validate_database_path(empty_db)
        self.assertEqual(resolved, os.path.realpath(empty_db))

    def test_non_sqlite_file_rejected(self):
        bad = os.path.join(self.tmpdir.name, "not_db.txt")
        with open(bad, "w", encoding="utf-8") as handle:
            handle.write("definitely not a sqlite database header")
        with self.assertRaises(ConfigError) as ctx:
            validate_database_path(bad)
        self.assertIn("valid SQLite 3 database", str(ctx.exception))

    def test_sample_config_loads_cleanly(self):
        cfg_path = os.path.join(PROJECT_ROOT, "sample_config.json")
        loaded = load_config_file(cfg_path)
        self.assertEqual(loaded["host"], "127.0.0.1")
        self.assertTrue(loaded["csv_formula_protection"])

    def test_invalid_port_rejected(self):
        with self.assertRaises(ConfigError):
            parse_cli_args([self.db_path, "--port", "99999"])


class TestClickableValues(unittest.TestCase):
    def test_classifies_email_phone_url_and_geo_safely(self):
        from fieldbase.security import classify_clickable_value

        email = classify_clickable_value("alice@example.com", "email", "TEXT")
        self.assertEqual(email["kind"], "email")
        self.assertTrue(email["href"].startswith("mailto:alice@example.com"))

        phone = classify_clickable_value("+1 (555) 123-4567", "phone", "TEXT")
        self.assertEqual(phone["kind"], "phone")
        self.assertEqual(phone["href"], "tel:+15551234567")

        url = classify_clickable_value("https://example.org/docs", "website", "TEXT")
        self.assertEqual(url["kind"], "url")
        self.assertEqual(url["href"], "https://example.org/docs")
        self.assertTrue(url["external"])

        geo = classify_clickable_value('{"latitude": -13.9626, "longitude": 33.7741}', "location", "LOCATION")
        self.assertEqual(geo["kind"], "geo")
        self.assertTrue(geo["href"].startswith("geo:-13.962600,33.774100"))

    def test_rejects_unsafe_schemes_and_plain_numbers(self):
        from fieldbase.security import classify_clickable_value

        self.assertIsNone(classify_clickable_value("javascript:alert(1)", "url", "URL"))
        self.assertIsNone(classify_clickable_value("data:text/html,<script>alert(1)</script>", "url", "URL"))
        self.assertIsNone(classify_clickable_value("2026-12-22", "created_date", "DATE"))
        self.assertIsNone(classify_clickable_value("12345678", "order_id", "TEXT"))


if __name__ == "__main__":
    unittest.main()
