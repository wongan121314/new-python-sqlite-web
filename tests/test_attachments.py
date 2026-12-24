# -*- coding: utf-8 -*-
"""Tests for attachment filename safety, path confinement, magic bytes, size limits, and CRUD."""

import os
import tempfile
import unittest

from fieldbase.attachments import (
    delete_attachment,
    list_attachments,
    resolve_attachment_file,
    save_attachment_bytes,
)
from fieldbase.config import DEFAULT_METADATA_TABLES
from fieldbase.db import ReadOnlyError, ValidationError, open_connection
from fieldbase.metadata import initialize_metadata
from fieldbase.security import (
    build_stored_filename,
    detect_content_type,
    is_safe_inline_mime,
    resolve_confined_path,
    sanitize_display_filename,
)
from scripts.create_sample_db import create_sample_database


_PNG_HEADER = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDRfakebytes"


class TestAttachments(unittest.TestCase):
    def setUp(self):
        self.tmpdir = tempfile.TemporaryDirectory()
        self.db_path = os.path.join(self.tmpdir.name, "sample.sqlite")
        self.att_dir = os.path.join(self.tmpdir.name, "sample_attachments")
        create_sample_database(self.db_path)
        self.conn = open_connection(self.db_path, read_only=False)

    def tearDown(self):
        self.conn.close()
        self.tmpdir.cleanup()

    def test_filename_sanitization_and_traversal_blocking(self):
        self.assertEqual(sanitize_display_filename("../../etc/passwd"), "passwd")
        self.assertEqual(sanitize_display_filename("..\\..\\secret.txt"), "secret.txt")
        self.assertTrue(sanitize_display_filename("CON.txt").startswith("file_"))
        self.assertTrue(build_stored_filename("abc123", "run.exe").endswith(".bin"))

        with self.assertRaises(ValueError):
            resolve_confined_path(self.att_dir, "../outside.txt")
        with self.assertRaises(ValueError):
            resolve_confined_path(self.att_dir, "/etc/passwd")

    def test_content_inspection_blocks_svg_and_html_inline(self):
        mime, cat = detect_content_type(_PNG_HEADER, "photo.txt")
        self.assertEqual(mime, "image/png")
        self.assertEqual(cat, "image")
        self.assertTrue(is_safe_inline_mime(mime))

        svg_bytes = b"<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>"
        mime_svg, cat_svg = detect_content_type(svg_bytes, "pic.svg")
        self.assertEqual(mime_svg, "application/octet-stream")
        self.assertFalse(is_safe_inline_mime(mime_svg))

        html_bytes = b"<!DOCTYPE html><html><script>alert(1)</script></html>"
        mime_html, _ = detect_content_type(html_bytes, "fake.png")
        self.assertEqual(mime_html, "application/octet-stream")
        self.assertFalse(is_safe_inline_mime(mime_html))

    def test_upload_requires_initialized_metadata(self):
        with self.assertRaises(ReadOnlyError):
            save_attachment_bytes(
                self.conn,
                DEFAULT_METADATA_TABLES,
                self.att_dir,
                owner_table="tasks",
                record_locator='{"mode":"pk","values":{"id":1}}',
                field_name="files",
                original_filename="test.png",
                data=_PNG_HEADER,
                max_bytes=1024 * 1024,
            )

    def test_upload_size_limit_single_replace_and_delete(self):
        initialize_metadata(self.conn, DEFAULT_METADATA_TABLES)
        loc = '{"mode":"pk","values":{"id":1}}'

        with self.assertRaises(ValidationError):
            save_attachment_bytes(
                self.conn,
                DEFAULT_METADATA_TABLES,
                self.att_dir,
                owner_table="tasks",
                record_locator=loc,
                field_name="cover",
                original_filename="huge.bin",
                data=b"A" * 2048,
                max_bytes=1024,
            )

        att1 = save_attachment_bytes(
            self.conn,
            DEFAULT_METADATA_TABLES,
            self.att_dir,
            owner_table="tasks",
            record_locator=loc,
            field_name="cover",
            original_filename="../../evil.png",
            data=_PNG_HEADER,
            max_bytes=1024 * 1024,
            allow_multiple=False,
        )
        self.assertEqual(att1["original_filename"], "evil.png")
        self.assertEqual(att1["mime_type"], "image/png")
        self.assertEqual(len(att1["sha256"]), 64)

        fpath, safe_name = resolve_attachment_file(self.att_dir, att1)
        self.assertTrue(os.path.isfile(fpath))
        self.assertEqual(safe_name, "evil.png")

        # Uploading again with allow_multiple=False replaces old entry & file.
        att2 = save_attachment_bytes(
            self.conn,
            DEFAULT_METADATA_TABLES,
            self.att_dir,
            owner_table="tasks",
            record_locator=loc,
            field_name="cover",
            original_filename="replacement.png",
            data=_PNG_HEADER + b"v2",
            max_bytes=1024 * 1024,
            allow_multiple=False,
        )
        listed = list_attachments(self.conn, DEFAULT_METADATA_TABLES, "tasks", loc, "cover")
        self.assertEqual(len(listed), 1)
        self.assertEqual(listed[0]["id"], att2["id"])
        self.assertFalse(os.path.exists(fpath))

        delete_attachment(self.conn, DEFAULT_METADATA_TABLES, self.att_dir, att2["id"])
        self.assertEqual(list_attachments(self.conn, DEFAULT_METADATA_TABLES, "tasks", loc, "cover"), [])


if __name__ == "__main__":
    unittest.main()
