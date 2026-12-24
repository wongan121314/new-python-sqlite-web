# -*- coding: utf-8 -*-
"""Flask route integration tests (automatically skipped if Flask is not installed)."""

import os
import tempfile
import unittest

try:
    import flask  # noqa: F401
    HAS_FLASK = True
except ImportError:
    HAS_FLASK = False

from fieldbase.config import AppConfig
from scripts.create_sample_db import create_sample_database


@unittest.skipUnless(HAS_FLASK, "Flask is not installed in the current Python interpreter")
class TestFlaskRoutes(unittest.TestCase):
    def setUp(self):
        from fieldbase import create_app

        self.tmpdir = tempfile.TemporaryDirectory()
        self.db_path = os.path.join(self.tmpdir.name, "sample.sqlite")
        create_sample_database(self.db_path)
        self.cfg = AppConfig(db_path=self.db_path, read_only=False)
        self.app = create_app(self.cfg)
        self.client = self.app.test_client()

    def tearDown(self):
        self.tmpdir.cleanup()

    def _csrf(self):
        with self.client.session_transaction() as sess:
            token = sess.get("_csrf_token")
        if not token:
            self.client.get("/")
            with self.client.session_transaction() as sess:
                token = sess.get("_csrf_token")
        return token

    def test_index_and_table_views_render(self):
        r = self.client.get("/")
        self.assertEqual(r.status_code, 200)
        self.assertIn(b"organizations", r.data)

        for vt in ("table", "list", "grid", "grouped"):
            resp = self.client.get("/t/tasks?view=%s" % vt)
            self.assertEqual(resp.status_code, 200)

    def test_csrf_required_on_post(self):
        resp = self.client.post("/metadata/init", data={"confirm_init": "yes"})
        self.assertEqual(resp.status_code, 403)

    def test_explicit_metadata_init_and_csv_export(self):
        token = self._csrf()
        resp = self.client.post(
            "/metadata/init",
            data={"_csrf_token": token, "confirm_init": "yes"},
            follow_redirects=True,
        )
        self.assertEqual(resp.status_code, 200)
        self.assertIn(b"Initialized Fieldbase metadata tables", resp.data)

        csv_resp = self.client.get("/t/tasks/export/csv?scope=all")
        self.assertEqual(csv_resp.status_code, 200)
        self.assertIn("text/csv", csv_resp.headers["Content-Type"])
        self.assertEqual(csv_resp.headers["X-Content-Type-Options"], "nosniff")

    def test_missing_table_returns_clean_404_without_traceback(self):
        resp = self.client.get("/t/nonexistent_table_xyz")
        self.assertEqual(resp.status_code, 404)
        self.assertNotIn(b"Traceback", resp.data)


if __name__ == "__main__":
    unittest.main()
