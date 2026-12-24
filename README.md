# Fieldbase — Local-First SQLite Database Workbench (Python 3.8.8 + Flask)

Fieldbase is an independent, local-first SQLite database browser, custom view manager, form builder, attachment manager, and CSV/JSON import-export workbench built with **Python 3.8.8**, **Flask**, server-rendered Jinja2 templates, and minimal vanilla JavaScript.

It is inspired by the general workflows of personal and team database tools, with its own clean implementation, UI, and storage design.

---

## Key Safeguards

- **Non-destructive startup**: Opens your existing SQLite file without modifying its schema or records. Missing files exit with an explicit error and are never auto-created.
- **Opt-in metadata initialization**: Saved views, forms, and attachment records are only stored after you explicitly confirm creating `__app_meta`, `__app_views`, `__app_forms`, and `__app_attachments`. Existing tables with those names are never overwritten.
- **Strict localhost binding**: Binds to `127.0.0.1:5000` by default. Flask's development server is intended for local desktop use only—not production deployment.
- **Parameterized SQL & identifier verification**: All values are bound as SQL parameters. Dynamic table/column names are validated against live SQLite metadata and quoted safely. Arbitrary SQL / `WHERE` clauses from the browser are never accepted.
- **Security hardening**: Constant-time CSRF verification, CSP headers, `X-Content-Type-Options: nosniff`, sanitized filenames, strict path confinement for attachments, magic-byte MIME detection (blocking inline SVG/HTML rendering), and spreadsheet formula-injection protection on CSV exports.

---

## Requirements & Installation (Python 3.8.8)

Create a virtual environment using Python 3.8.8 and install pinned dependencies:

```bash
python3.8 -m venv .venv
source .venv/bin/activate        # Windows: .venv\Scripts\activate
pip install -r requirements.txt
```

Pinned packages in `requirements.txt`:

- `Flask==2.2.5`
- `Werkzeug==2.2.3`
- `Jinja2==3.1.2`
- `MarkupSafe==2.1.3`
- `itsdangerous==2.1.2`
- `click==8.1.7`
- `importlib-metadata==6.7.0`
- `zipp==3.15.0`

---

## Quick Start

Create an optional sample database to explore all features (tables, views, foreign keys, `WITHOUT ROWID`, no-PK table, unusual identifiers, custom declared types, and BLOB column):

```bash
python scripts/create_sample_db.py sample.sqlite
python main.py sample.sqlite
```

Then open `http://127.0.0.1:5000/`.

### CLI Options

```text
python main.py <database> [options]

  database              Path to an existing SQLite database file
  --host HOST           Bind interface (default: 127.0.0.1)
  --port PORT           TCP port (default: 5000)
  --read-only           Open SQLite in strict read-only URI mode (?mode=ro)
  --open-browser        Open the default browser automatically on startup
  --config PATH         Load optional JSON config (see sample_config.json)
  --max-upload-mb N     Attachment/CSV upload size limit in MB (default: 10)
  --version             Show Fieldbase and Python version
  --help                Show CLI help and exit
```

---

## CSV Formula-Injection Protection

By default (`"csv_formula_protection": true`), CSV exports prefix any string cell beginning with `=`, `+`, `-`, `@`, tab (`\t`), or carriage return (`\r`) with a single quote (`'`). This prevents spreadsheet tools (Excel, LibreOffice Calc, Google Sheets) from executing exported cell contents as formulas. An explicit unescaped export link is provided on the Import / Export tab if you need raw values for non-spreadsheet pipelines.

---

## Backup & Restore

Fieldbase stores uploaded attachment files **outside** SQLite in a sibling directory named `<database-stem>_attachments/` (for example, `sample_attachments/` next to `sample.sqlite`), while storing attachment metadata in `__app_attachments`.

- Always back up **both** the SQLite database file **and** its `<database-stem>_attachments/` directory together.
- Stop Fieldbase before copying the database file (or use `sqlite3 source.db ".backup dest.db"`).
- **Important**: CSV and JSON exports export **database records only**; they do not bundle uploaded attachment files.

---

## Running Automated Tests

```bash
python3 -m unittest discover -s tests -v
```

Tests verify:
1. Python 3.8.8 AST compatibility across every `.py` file.
2. CLI argument parsing, missing database errors, non-SQLite rejection, and localhost default.
3. Schema discovery for tables, views, unusual names with spaces/hyphens/quotes, foreign keys, `WITHOUT ROWID`, tables without PKs, and internal table protection.
4. Parameterized filtering, LIKE wildcard escaping (`%`, `_`, `\`), AND/OR filter groups, multi-column sorting, grouped counts, and SQL-injection rejection.
5. CRUD with transactions, rollback on constraint violations, partial edits preserving omitted fields/BLOBs, composite PK, and implicit `rowid` handling.
6. Explicit metadata initialization, collision detection (never overwriting existing user tables), saved views/forms CRUD, and malformed JSON resilience.
7. Attachment filename sanitization, path traversal blocking, size limits, magic-byte inspection (blocking SVG/HTML inline rendering), checksums, and single-file replacement.
8. CSV preview/mapping/validation/rollback, non-execution of SQL-like cells, formula-safe CSV export, and BLOB-safe JSON export.
9. Flask route integration tests with CSRF enforcement and security headers (run automatically when Flask is installed).

---

## Troubleshooting

- **Database file does not exist**: Fieldbase never creates a blank DB on typo. Verify the path passed to `python main.py <path>`.
- **Database is locked**: Close other SQLite editors/writers, or adjust `"busy_timeout_ms"` in your JSON config.
- **Metadata table collision**: If your database already has a table named `__app_views`, `__app_forms`, `__app_attachments`, or `__app_meta`, copy `sample_config.json`, pick unused names under `"metadata_tables"`, and launch with `--config my_config.json`.
- **File is read-only**: Check OS permissions or launch with `--read-only` to browse safely.
- **CSV decoding errors**: Switch the encoding selector between `utf-8-sig`, `utf-8`, `latin-1`, and `cp1252`.

---

## Feature Checklist

### Implemented
- CLI startup with path validation, `--help`, `--host`, `--port`, `--read-only`, `--open-browser`, `--config`, `--max-upload-mb`, and `--version`
- Schema discovery for tables, views, columns, declared types, affinity hints, nullability, defaults, PKs (single/composite), foreign keys, indexes, `WITHOUT ROWID`, generated columns, and internal tables
- Data views: Table, List, Grid/Card, and Grouped (with counts and collapsible groups)
- Saved views (create, edit, duplicate, rename, delete, column visibility/labels/widths, filters, sorts, page size, card settings)
- Filtering: `eq`, `neq`, `contains`, `starts_with`, `ends_with`, `gt`, `gte`, `lt`, `lte`, `between`, `is_empty`, `is_not_empty`, AND clauses, grouped AND/OR clauses, literal LIKE wildcard escaping
- Multi-column sorting (ASC/DESC) and pagination
- Form Builder (create, edit, rename, duplicate, delete, sections, field order, labels, help text, required/read-only flags, editor hints, preview, virtual attachment fields)
- Server-side validated CRUD inside transactions with rollback and partial-update field preservation
- Attachments stored in `<db>_attachments/` with metadata in `__app_attachments`, magic-byte sniffing, SHA-256 checksum, size limit, image/audio inline previews for safe MIME types, and safe downloads
- CSV import (preview, encoding/delimiter/header options, column mapping, dry-run validation, transactional commit, row/column error report)
- CSV export (current view or all rows, formula-injection protection)
- JSON export (view, all rows, or selected records, safe BLOB descriptor/base64 option)
- Print-friendly HTML views for individual records and table views
- Security controls: CSRF tokens, CSP headers, `nosniff`, safe identifier quoting, path confinement, no tracebacks exposed in UI
- Automated `unittest` suite

### Partial
- Column drag-and-drop in the Form Builder is implemented via accessible keyboard-friendly Up/Down reorder buttons rather than pointer drag-and-drop.
- Saved view column ordering edits visibility, labels, widths, and card fields; full visual drag-reordering of table columns is simplified to keep vanilla JS minimal.
- `WITHOUT ROWID` tables **without** any primary key cannot exist in SQLite itself, and any unaddressable object (such as views) is clearly surfaced as read-only.

### Deferred (Clearly Out of Scope for v1)
- Unrestricted raw SQL execution console (intentionally excluded for safety)
- Built-in multi-user authentication / network production deployment
- Exporting attachments bundled together with records as a single ZIP archive
- Editing binary BLOB payloads inline in the browser (offered as safe download only)
- Editing SQLite table DDL (ALTER/DROP TABLE) directly from the UI
