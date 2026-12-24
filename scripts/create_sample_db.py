# -*- coding: utf-8 -*-
"""Create a rich sample SQLite database for exploring Fieldbase.

Usage:
    python scripts/create_sample_db.py [output_path]
"""

import base64
import os
import sqlite3
import sys


# Minimal valid 1x1 teal PNG for demonstrating safe BLOB handling.
_TINY_PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk"
    "+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
)


def create_sample_database(db_path: str) -> str:
    """Create sample tables, foreign keys, views, WITHOUT ROWID, and no-PK tables."""
    resolved = os.path.abspath(db_path)
    if os.path.exists(resolved):
        raise FileExistsError(
            "Refusing to overwrite existing file: %s" % resolved
        )

    conn = sqlite3.connect(resolved)
    try:
        conn.execute("PRAGMA foreign_keys = ON")
        with conn:
            conn.executescript(
                """
                CREATE TABLE organizations (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL UNIQUE,
                    sector TEXT,
                    active INTEGER NOT NULL DEFAULT 1,
                    annual_budget CURRENCY_USD,
                    website TEXT,
                    founded_on TEXT
                );

                CREATE TABLE contacts (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    full_name TEXT NOT NULL,
                    email TEXT,
                    role TEXT,
                    organization_id INTEGER REFERENCES organizations(id) ON DELETE SET NULL,
                    is_primary INTEGER DEFAULT 0,
                    score REAL,
                    avatar_blob BLOB,
                    notes TEXT,
                    created_at TEXT DEFAULT CURRENT_TIMESTAMP
                );

                CREATE TABLE tasks (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    title TEXT NOT NULL,
                    status TEXT NOT NULL DEFAULT 'Open',
                    priority INTEGER NOT NULL DEFAULT 2,
                    due_date TEXT,
                    owner_id INTEGER REFERENCES contacts(id) ON DELETE SET NULL,
                    estimated_hours REAL,
                    tags TAGS_LIST,
                    details TEXT
                );

                -- Composite primary key + WITHOUT ROWID table
                CREATE TABLE kv_settings (
                    namespace TEXT NOT NULL,
                    key TEXT NOT NULL,
                    value TEXT,
                    updated_at TEXT,
                    PRIMARY KEY (namespace, key)
                ) WITHOUT ROWID;

                -- Table without an explicit primary key (uses implicit rowid)
                CREATE TABLE audit_notes (
                    event_time TEXT,
                    author TEXT,
                    message TEXT
                );

                -- Unusual identifiers with spaces, hyphens, and SQL keywords
                CREATE TABLE "Project ""Alpha"" Metrics" (
                    "metric-id" INTEGER PRIMARY KEY,
                    "order" INTEGER NOT NULL,
                    "metric label" TEXT NOT NULL,
                    "recorded_value" REAL,
                    "payload" JSON_PAYLOAD
                );

                CREATE VIEW v_contact_directory AS
                SELECT
                    c.id AS contact_id,
                    c.full_name,
                    c.email,
                    c.role,
                    o.name AS organization_name,
                    o.sector
                FROM contacts c
                LEFT JOIN organizations o ON c.organization_id = o.id;
                """
            )

            orgs = [
                ("Northwind Field Lab", "Environmental", 1, 145000.00, "https://northwind.example", "2018-04-12"),
                ("Harbor Archive Trust", "Culture", 1, 82500.50, "https://harbor-archive.example", "2015-09-01"),
                ("Redwood Cooperative", "Agriculture", 1, 210000.00, "https://redwood-coop.example", "2020-02-19"),
                ("Civic Sound Project", "Media", 0, 41200.00, "https://civicsound.example", "2019-11-03"),
            ]
            conn.executemany(
                "INSERT INTO organizations (name, sector, active, annual_budget, website, founded_on) "
                "VALUES (?, ?, ?, ?, ?, ?)",
                orgs,
            )

            contacts = [
                ("Elena Ortiz", "elena@northwind.example", "Field Director", 1, 1, 9.4, _TINY_PNG, "Leads watershed sampling across three basins."),
                ("Marcus Chen", "marcus@northwind.example", "Data Archivist", 1, 0, 8.7, None, "Maintains sensor calibration tables."),
                ("Priya Nair", "priya@harbor-archive.example", "Curator", 2, 1, 9.8, _TINY_PNG, "Oversees oral history digitization."),
                ("David Kowalski", "david@redwood-coop.example", "Operations Lead", 3, 1, 8.2, None, "Coordinates quarterly harvest inventory."),
                ("Sora Takahashi", "sora@civicsound.example", "Audio Engineer", 4, 1, 9.1, None, "Manages field recorder catalog."),
                ("Hannah Brooks", "hannah@harbor-archive.example", "Researcher", 2, 0, 7.9, None, "Checks metadata consistency for legacy collections."),
            ]
            conn.executemany(
                "INSERT INTO contacts (full_name, email, role, organization_id, is_primary, score, avatar_blob, notes) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                contacts,
            )

            tasks = [
                ("Calibrate river gauge #14", "In Progress", 1, "2026-12-28", 1, 3.5, "field,hardware", "Replace battery pack and verify CSV export."),
                ("Catalog 1978 dockworker tapes", "Open", 2, "2027-01-09", 3, 12.0, "audio,archive", "Attach MP3 review clips once metadata is initialized."),
                ("Verify winter seed lot counts", "Completed", 2, "2026-12-18", 4, 4.0, "inventory", "Cross-checked with barn ledger."),
                ("Audit foreign key constraints", "In Progress", 1, "2026-12-24", 2, 2.5, "sqlite,qa", "Ensure orphan contact records are avoided."),
                ("Prepare board summary PDF", "Open", 3, "2027-01-15", 6, 5.0, "reporting", "Use print-friendly view for table snapshot."),
                ("Inspect microphone windshields", "Blocked", 2, "2026-12-30", 5, 1.5, "audio,gear", "Waiting on replacement foam covers."),
                ("Backup database and attachments", "Open", 1, "2026-12-22", 2, 1.0, "backup,ops", "Copy both sample.sqlite and sample_attachments/ together."),
                ("Tag coastal marsh photos", "In Progress", 3, "2027-01-05", 1, 6.0, "images,field", "Keep original filenames sanitized."),
            ]
            conn.executemany(
                "INSERT INTO tasks (title, status, priority, due_date, owner_id, estimated_hours, tags, details) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                tasks,
            )

            settings = [
                ("ui", "default_theme", "paper", "2026-12-01"),
                ("ui", "date_format", "YYYY-MM-DD", "2026-12-01"),
                ("backup", "cadence_days", "7", "2026-12-10"),
                ("export", "protect_formulas", "true", "2026-12-15"),
            ]
            conn.executemany(
                "INSERT INTO kv_settings (namespace, key, value, updated_at) VALUES (?, ?, ?, ?)",
                settings,
            )

            audit_rows = [
                ("2026-12-18 09:15", "Elena", "Initial field notes imported."),
                ("2026-12-19 14:40", "Marcus", "Verified SQLite integrity_check = ok."),
                ("2026-12-20 11:05", "Priya", "Reviewed archive naming conventions."),
            ]
            conn.executemany(
                "INSERT INTO audit_notes (event_time, author, message) VALUES (?, ?, ?)",
                audit_rows,
            )

            metrics = [
                (1, 10, "Baseline Flow", 12.45, '{"unit":"m3/s","verified":true}'),
                (2, 20, "Turbidity Index", 3.80, '{"unit":"NTU","verified":false}'),
                (3, 30, "Dissolved Oxygen", 8.92, '{"unit":"mg/L","verified":true}'),
            ]
            conn.executemany(
                'INSERT INTO "Project ""Alpha"" Metrics" ("metric-id", "order", "metric label", "recorded_value", "payload") '
                "VALUES (?, ?, ?, ?, ?)",
                metrics,
            )
    finally:
        conn.close()

    return resolved


def main(argv) -> int:
    target = argv[0] if argv else "sample.sqlite"
    try:
        out = create_sample_database(target)
    except Exception as exc:
        sys.stderr.write("Error: %s\n" % exc)
        return 1
    sys.stdout.write("Created sample SQLite database: %s\n" % out)
    sys.stdout.write("Launch with: python main.py %s\n" % out)
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
