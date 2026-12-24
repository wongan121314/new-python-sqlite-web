# -*- coding: utf-8 -*-
"""Configuration and CLI argument parsing for Fieldbase (Python 3.8.8 compatible)."""

import argparse
import dataclasses
import json
import os
import sys
from typing import Any, Dict, List, Optional, Tuple


CONFIG_SCHEMA_VERSION = 1
APP_VERSION = "1.0.0"

DEFAULT_METADATA_TABLES = {
    "meta": "__app_meta",
    "views": "__app_views",
    "forms": "__app_forms",
    "attachments": "__app_attachments",
}

DEFAULT_ALLOWED_IMAGE_MIMES = frozenset([
    "image/png",
    "image/jpeg",
    "image/gif",
    "image/webp",
])

DEFAULT_ALLOWED_AUDIO_MIMES = frozenset([
    "audio/mpeg",
    "audio/wav",
    "audio/ogg",
    "audio/flac",
    "audio/mp4",
])


class ConfigError(Exception):
    """Raised when CLI arguments or configuration files are invalid."""


@dataclasses.dataclass
class AppConfig:
    """Validated runtime configuration for a Fieldbase server instance."""

    db_path: str
    host: str = "127.0.0.1"
    port: int = 5000
    read_only: bool = False
    open_browser: bool = False
    default_page_size: int = 25
    max_page_size: int = 200
    max_upload_mb: int = 10
    csv_formula_protection: bool = True
    busy_timeout_ms: int = 5000
    init_metadata: bool = False
    metadata_tables: Dict[str, str] = dataclasses.field(
        default_factory=lambda: dict(DEFAULT_METADATA_TABLES)
    )
    attachments_dir: Optional[str] = None
    secret_key: Optional[str] = None

    @property
    def resolved_db_path(self) -> str:
        return os.path.realpath(os.path.abspath(self.db_path))

    @property
    def resolved_attachments_dir(self) -> str:
        if self.attachments_dir:
            return os.path.realpath(os.path.abspath(self.attachments_dir))
        db_dir = os.path.dirname(self.resolved_db_path)
        db_stem = os.path.splitext(os.path.basename(self.resolved_db_path))[0]
        if not db_stem:
            db_stem = "database"
        return os.path.realpath(os.path.join(db_dir, "%s_attachments" % db_stem))

    @property
    def max_upload_bytes(self) -> int:
        return max(1, int(self.max_upload_mb)) * 1024 * 1024

    def is_metadata_table(self, name: str) -> bool:
        return name in self.metadata_tables.values()


def _is_safe_table_name(name: str) -> bool:
    if not isinstance(name, str) or not name.strip():
        return False
    if name.lower().startswith("sqlite_"):
        return False
    if len(name) > 64:
        return False
    for ch in name:
        if not (ch.isalnum() or ch == "_"):
            return False
    return True


def load_config_file(config_path: str) -> Dict[str, Any]:
    """Load and validate an optional JSON configuration file."""
    resolved = os.path.abspath(config_path)
    if not os.path.isfile(resolved):
        raise ConfigError("Configuration file not found: %s" % resolved)
    try:
        with open(resolved, "r", encoding="utf-8") as handle:
            data = json.load(handle)
    except OSError as exc:
        raise ConfigError("Unable to read configuration file: %s" % exc)
    except ValueError as exc:
        raise ConfigError("Configuration file is not valid JSON: %s" % exc)

    if not isinstance(data, dict):
        raise ConfigError("Configuration file must contain a JSON object.")

    version = data.get("version", CONFIG_SCHEMA_VERSION)
    if version != CONFIG_SCHEMA_VERSION:
        raise ConfigError(
            "Unsupported configuration version %r (expected %d)."
            % (version, CONFIG_SCHEMA_VERSION)
        )

    cleaned = {}  # type: Dict[str, Any]
    if "host" in data:
        if not isinstance(data["host"], str) or not data["host"].strip():
            raise ConfigError("Config 'host' must be a non-empty string.")
        cleaned["host"] = data["host"].strip()

    if "port" in data:
        if not isinstance(data["port"], int) or isinstance(data["port"], bool):
            raise ConfigError("Config 'port' must be an integer between 1 and 65535.")
        if not (1 <= data["port"] <= 65535):
            raise ConfigError("Config 'port' must be between 1 and 65535.")
        cleaned["port"] = data["port"]

    if "read_only" in data:
        if not isinstance(data["read_only"], bool):
            raise ConfigError("Config 'read_only' must be a boolean.")
        cleaned["read_only"] = data["read_only"]

    if "csv_formula_protection" in data:
        if not isinstance(data["csv_formula_protection"], bool):
            raise ConfigError("Config 'csv_formula_protection' must be a boolean.")
        cleaned["csv_formula_protection"] = data["csv_formula_protection"]

    for int_key, min_val, max_val in (
        ("default_page_size", 1, 500),
        ("max_page_size", 1, 1000),
        ("max_upload_mb", 1, 512),
        ("busy_timeout_ms", 0, 60000),
    ):
        if int_key in data:
            val = data[int_key]
            if not isinstance(val, int) or isinstance(val, bool):
                raise ConfigError("Config '%s' must be an integer." % int_key)
            if not (min_val <= val <= max_val):
                raise ConfigError(
                    "Config '%s' must be between %d and %d."
                    % (int_key, min_val, max_val)
                )
            cleaned[int_key] = val

    if "metadata_tables" in data:
        raw_meta = data["metadata_tables"]
        if not isinstance(raw_meta, dict):
            raise ConfigError("Config 'metadata_tables' must be an object.")
        merged = dict(DEFAULT_METADATA_TABLES)
        for key in ("meta", "views", "forms", "attachments"):
            if key in raw_meta:
                table_name = raw_meta[key]
                if not _is_safe_table_name(table_name):
                    raise ConfigError(
                        "Invalid metadata table name for '%s': %r" % (key, table_name)
                    )
                merged[key] = table_name
        if len(set(merged.values())) != 4:
            raise ConfigError("All metadata table names must be unique.")
        cleaned["metadata_tables"] = merged

    return cleaned


def validate_database_path(path_arg: str, allow_create: bool = True) -> str:
    """Validate the supplied SQLite database path.

    Supports existing SQLite 3 databases, empty 0-byte files, and (when
    allow_create is True) new file paths whose parent directory exists.
    """
    if not path_arg or not path_arg.strip():
        raise ConfigError("Database path cannot be empty.")

    resolved = os.path.realpath(os.path.abspath(path_arg))
    if not os.path.exists(resolved):
        if not allow_create:
            raise ConfigError(
                "Database file does not exist: %s\n"
                "Fieldbase cannot create a new database while --read-only is enabled." % resolved
            )
        parent = os.path.dirname(resolved)
        if not parent or not os.path.isdir(parent):
            raise ConfigError(
                "Parent directory does not exist for database path: %s" % resolved
            )
        if not os.access(parent, os.W_OK):
            raise ConfigError(
                "Parent directory is not writable (cannot create database): %s" % parent
            )
        return resolved

    if os.path.isdir(resolved):
        raise ConfigError(
            "Expected a SQLite database file, but found a directory: %s" % resolved
        )
    if not os.access(resolved, os.R_OK):
        raise ConfigError("Database file is not readable (check permissions): %s" % resolved)

    # Check SQLite header for non-empty files without modifying anything.
    try:
        file_size = os.path.getsize(resolved)
        if file_size > 0:
            with open(resolved, "rb") as handle:
                header = handle.read(16)
            if len(header) < 16 or header != b"SQLite format 3\x00":
                raise ConfigError(
                    "File does not appear to be a valid SQLite 3 database: %s\n"
                    "Expected SQLite format 3 header." % resolved
                )
    except OSError as exc:
        raise ConfigError("Unable to inspect database file %s: %s" % (resolved, exc))

    return resolved


def build_arg_parser() -> argparse.ArgumentParser:
    """Construct the CLI argument parser."""
    parser = argparse.ArgumentParser(
        prog="python main.py",
        description=(
            "Fieldbase: local-first SQLite database browser, custom view manager, "
            "form builder, attachment manager, and CSV/JSON import-export workbench."
        ),
        epilog=(
            "Example:\n"
            "  python main.py ./data.db\n"
            "  python main.py ./data.db --read-only --port 5050\n"
            "  python main.py ./data.db --config sample_config.json --open-browser\n\n"
            "Note: Binds to 127.0.0.1 by default. Flask's development server is "
            "intended for local use only, not production exposure."
        ),
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument(
        "database",
        help="Path to an existing, empty, or new SQLite database file (created if missing unless --read-only).",
    )
    parser.add_argument(
        "--host",
        default=None,
        help="Host interface to bind to (default: 127.0.0.1). Avoid 0.0.0.0 unless intended.",
    )
    parser.add_argument(
        "--port",
        type=int,
        default=None,
        help="TCP port to listen on (default: 5000).",
    )
    parser.add_argument(
        "--read-only",
        action="store_true",
        default=False,
        help="Open the SQLite database in strict read-only mode.",
    )
    parser.add_argument(
        "--open-browser",
        action="store_true",
        default=False,
        help="Open the local web URL in your default browser after startup.",
    )
    parser.add_argument(
        "--config",
        default=None,
        help="Optional path to a JSON configuration file (see sample_config.json).",
    )
    parser.add_argument(
        "--max-upload-mb",
        type=int,
        default=None,
        help="Maximum allowed attachment upload size in megabytes (default: 10).",
    )
    parser.add_argument(
        "--version",
        action="version",
        version="Fieldbase %s (Python %s)"
        % (APP_VERSION, ".".join(str(x) for x in sys.version_info[:3])),
    )
    return parser


def parse_cli_args(argv: Optional[List[str]] = None) -> Tuple[AppConfig, List[str]]:
    """Parse CLI args and optional JSON config into an AppConfig plus warnings."""
    parser = build_arg_parser()
    args = parser.parse_args(argv)
    warnings = []  # type: List[str]

    file_cfg = {}  # type: Dict[str, Any]
    if args.config:
        file_cfg = load_config_file(args.config)

    read_only = bool(args.read_only or file_cfg.get("read_only", False))
    resolved_db = validate_database_path(args.database, allow_create=not read_only)

    host = args.host if args.host is not None else file_cfg.get("host", "127.0.0.1")
    port = args.port if args.port is not None else file_cfg.get("port", 5000)
    if not (1 <= port <= 65535):
        raise ConfigError("Port must be between 1 and 65535 (got %d)." % port)

    max_upload_mb = (
        args.max_upload_mb
        if args.max_upload_mb is not None
        else file_cfg.get("max_upload_mb", 10)
    )
    if max_upload_mb < 1 or max_upload_mb > 512:
        raise ConfigError("--max-upload-mb must be between 1 and 512.")

    if not os.path.exists(resolved_db):
        warnings.append(
            "New empty SQLite database file will be created at %s (no tables added)."
            % resolved_db
        )
    elif not read_only and not os.access(resolved_db, os.W_OK):
        warnings.append(
            "Database file is not writable by the current user; continuing in read-only mode."
        )
        read_only = True

    if host not in ("127.0.0.1", "localhost", "::1"):
        warnings.append(
            "WARNING: Binding to %s exposes the database interface beyond localhost. "
            "Fieldbase has no built-in multi-user authentication; do not expose to untrusted networks."
            % host
        )

    default_page_size = file_cfg.get("default_page_size", 25)
    max_page_size = file_cfg.get("max_page_size", 200)
    if default_page_size > max_page_size:
        default_page_size = max_page_size

    secret_key = os.environ.get("FIELDBASE_SECRET_KEY") or None

    config = AppConfig(
        db_path=resolved_db,
        host=host,
        port=port,
        read_only=read_only,
        open_browser=bool(args.open_browser),
        default_page_size=default_page_size,
        max_page_size=max_page_size,
        max_upload_mb=max_upload_mb,
        csv_formula_protection=bool(file_cfg.get("csv_formula_protection", True)),
        busy_timeout_ms=int(file_cfg.get("busy_timeout_ms", 5000)),
        metadata_tables=file_cfg.get("metadata_tables", dict(DEFAULT_METADATA_TABLES)),
        secret_key=secret_key,
    )
    return config, warnings
