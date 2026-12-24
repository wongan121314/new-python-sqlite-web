# -*- coding: utf-8 -*-
"""CLI entry point for Fieldbase.

Usage:
    python main.py ./data.db
    python main.py ./data.db --host 127.0.0.1 --port 5000 --read-only
    python main.py --help
"""

import os
import sys
import threading
import webbrowser
from typing import List, Optional

from fieldbase.config import ConfigError, parse_cli_args


def _open_browser_later(url: str, delay_seconds: float = 0.8) -> None:
    def _open() -> None:
        try:
            webbrowser.open(url)
        except Exception:
            pass

    timer = threading.Timer(delay_seconds, _open)
    timer.daemon = True
    timer.start()


def main(argv: Optional[List[str]] = None) -> int:
    """Validate CLI options, verify the SQLite database, and start Flask."""
    if sys.version_info < (3, 8):
        sys.stderr.write(
            "Error: Fieldbase requires Python 3.8.0 or newer (found %s).\n"
            % sys.version.split()[0]
        )
        return 2

    try:
        config, warnings = parse_cli_args(argv)
    except ConfigError as exc:
        sys.stderr.write("Startup error: %s\n" % exc)
        return 2

    # Defer Flask import until after CLI parsing so --help and validation errors
    # stay snappy and clear even before checking web server dependencies.
    try:
        from fieldbase import create_app
        from fieldbase.db import DatabaseError, open_connection
    except ImportError as exc:
        sys.stderr.write(
            "Missing required dependency: %s\n"
            "Install dependencies for Python 3.8.8 with:\n"
            "  pip install -r requirements.txt\n" % exc
        )
        return 1

    # Verify the database can actually be opened without changing its schema.
    # If the file does not exist yet and --read-only is not set, create an empty
    # SQLite database file (with zero tables).
    conn = None
    is_new_db = not os.path.exists(config.resolved_db_path)
    try:
        if is_new_db and not config.read_only:
            conn = open_connection(
                config.resolved_db_path,
                read_only=False,
                busy_timeout_ms=config.busy_timeout_ms,
                allow_create=True,
            )
            conn.execute("SELECT name FROM sqlite_master LIMIT 1").fetchall()
        else:
            conn = open_connection(
                config.resolved_db_path,
                read_only=True,
                busy_timeout_ms=config.busy_timeout_ms,
            )
            conn.execute("SELECT name FROM sqlite_master LIMIT 1").fetchall()
    except DatabaseError as exc:
        sys.stderr.write("Database error: %s\n" % exc.user_message)
        return 1
    except Exception as exc:
        sys.stderr.write("Failed to inspect database: %s\n" % exc)
        return 1
    finally:
        if conn is not None:
            conn.close()

    try:
        app = create_app(config)
    except Exception as exc:
        sys.stderr.write("Failed to initialize application: %s\n" % exc)
        return 1

    display_host = config.host
    if display_host == "0.0.0.0":
        url_host = "127.0.0.1"
    elif ":" in display_host and not display_host.startswith("["):
        url_host = "[%s]" % display_host
    else:
        url_host = display_host
    url = "http://%s:%d/" % (url_host, config.port)

    sys.stdout.write("\n")
    sys.stdout.write("Fieldbase SQLite Workbench\n")
    sys.stdout.write("--------------------------\n")
    sys.stdout.write("Database    : %s%s\n" % (config.resolved_db_path, " (new empty database)" if is_new_db else ""))
    sys.stdout.write(
        "Mode        : %s\n" % ("READ-ONLY" if config.read_only else "Read/Write (schema untouched until opt-in)")
    )
    sys.stdout.write("Attachments : %s\n" % config.resolved_attachments_dir)
    sys.stdout.write("URL         : %s\n" % url)
    for warning in warnings:
        sys.stdout.write("Notice      : %s\n" % warning)
    sys.stdout.write(
        "\nNote: Flask's built-in development server is for local desktop use only.\n"
        "Do not deploy it directly to the public internet.\n\n"
    )
    sys.stdout.flush()

    if config.open_browser:
        _open_browser_later(url)

    try:
        app.run(
            host=config.host,
            port=config.port,
            debug=False,
            use_reloader=False,
            threaded=True,
        )
    except OSError as exc:
        sys.stderr.write(
            "Server error: Could not bind to %s:%d (%s)\n"
            % (config.host, config.port, exc)
        )
        return 1
    except KeyboardInterrupt:
        sys.stdout.write("\nFieldbase stopped.\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
