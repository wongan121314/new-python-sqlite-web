# -*- coding: utf-8 -*-
"""Flask application factory for Fieldbase (Python 3.8.8 compatible).

Flask is imported lazily inside create_app() so CLI validation, schema tools,
and unit tests for core modules work without requiring Flask to be imported
at package initialization time.
"""

import logging
import os
import secrets
from typing import Optional

from fieldbase.config import APP_VERSION, AppConfig
from fieldbase.db import FieldbaseError, format_cell_preview, open_connection, storage_class_of
from fieldbase.security import (
    classify_clickable_value,
    generate_csrf_token,
    verify_csrf_token,
)


def _configure_logging() -> None:
    root = logging.getLogger("fieldbase")
    if not root.handlers:
        handler = logging.StreamHandler()
        formatter = logging.Formatter("[%(asctime)s] %(levelname)s %(name)s: %(message)s", "%Y-%m-%d %H:%M:%S")
        handler.setFormatter(formatter)
        root.addHandler(handler)
    root.setLevel(logging.INFO)


def create_app(config: AppConfig):
    """Create and configure a Fieldbase Flask application instance."""
    from flask import Flask, g, render_template, request, session

    _configure_logging()
    base_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    template_dir = os.path.join(base_dir, "templates")
    static_dir = os.path.join(base_dir, "static")

    app = Flask(
        __name__,
        template_folder=template_dir,
        static_folder=static_dir,
    )

    app.config["FIELDBASE"] = config
    app.config["SECRET_KEY"] = config.secret_key or secrets.token_hex(32)
    app.config["MAX_CONTENT_LENGTH"] = config.max_upload_bytes + (1024 * 1024)
    app.config["SESSION_COOKIE_HTTPONLY"] = True
    app.config["SESSION_COOKIE_SAMESITE"] = "Lax"
    app.config["SESSION_COOKIE_NAME"] = "fieldbase_session"
    app.config["TEMPLATES_AUTO_RELOAD"] = False

    def get_db():
        conn = getattr(g, "_fieldbase_conn", None)
        if conn is None:
            conn = open_connection(
                config.resolved_db_path,
                read_only=config.read_only,
                busy_timeout_ms=config.busy_timeout_ms,
            )
            g._fieldbase_conn = conn
        return conn

    app.get_db = get_db  # type: ignore

    @app.teardown_appcontext
    def close_db(exception: Optional[BaseException] = None) -> None:
        conn = g.pop("_fieldbase_conn", None)
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass

    def get_csrf_token() -> str:
        token = session.get("_csrf_token")
        if not token:
            token = generate_csrf_token()
            session["_csrf_token"] = token
        return token

    @app.before_request
    def enforce_csrf():
        if request.method in ("POST", "PUT", "PATCH", "DELETE"):
            expected = session.get("_csrf_token")
            provided = (
                request.form.get("_csrf_token")
                or request.headers.get("X-CSRF-Token")
            )
            if not verify_csrf_token(expected, provided):
                return render_template(
                    "error.html",
                    title="Invalid security token",
                    message=(
                        "Your form session token was missing or expired. "
                        "Reload the previous page and submit the action again."
                    ),
                    status_code=403,
                ), 403
        return None

    @app.after_request
    def add_security_headers(response):
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "SAMEORIGIN")
        response.headers.setdefault("Referrer-Policy", "same-origin")
        response.headers.setdefault(
            "Content-Security-Policy",
            "default-src 'self'; "
            "img-src 'self' data:; "
            "media-src 'self'; "
            "style-src 'self' 'unsafe-inline'; "
            "script-src 'self'; "
            "object-src 'none'; "
            "base-uri 'self'; "
            "form-action 'self'",
        )
        return response

    @app.context_processor
    def inject_globals():
        return {
            "app_version": APP_VERSION,
            "csrf_token": get_csrf_token,
            "read_only_mode": config.read_only,
            "db_filename": os.path.basename(config.resolved_db_path),
            "attachments_dirname": os.path.basename(config.resolved_attachments_dir),
            "max_upload_mb": config.max_upload_mb,
            "csv_formula_protection": config.csv_formula_protection,
        }

    app.jinja_env.filters["cell_preview"] = format_cell_preview
    app.jinja_env.filters["storage_class"] = storage_class_of
    app.jinja_env.filters["clickable_action"] = classify_clickable_value

    def format_bytes(size: int) -> str:
        try:
            num = float(size)
        except (TypeError, ValueError):
            return "0 B"
        for unit in ("B", "KB", "MB", "GB"):
            if num < 1024.0:
                return ("%.0f %s" % (num, unit)) if unit == "B" else ("%.1f %s" % (num, unit))
            num /= 1024.0
        return "%.1f TB" % num

    app.jinja_env.filters["format_bytes"] = format_bytes

    @app.errorhandler(FieldbaseError)
    def handle_fieldbase_error(exc: FieldbaseError):
        return render_template(
            "error.html",
            title="Request could not be completed",
            message=exc.user_message,
            status_code=exc.status_code,
        ), exc.status_code

    @app.errorhandler(404)
    def handle_404(exc):
        return render_template(
            "error.html",
            title="Page not found",
            message="The requested page or resource does not exist.",
            status_code=404,
        ), 404

    @app.errorhandler(413)
    def handle_413(exc):
        return render_template(
            "error.html",
            title="File too large",
            message="The uploaded file exceeds the configured limit of %d MB." % config.max_upload_mb,
            status_code=413,
        ), 413

    @app.errorhandler(500)
    def handle_500(exc):
        logging.getLogger("fieldbase").error("Unhandled server error: %s", type(exc).__name__)
        return render_template(
            "error.html",
            title="Unexpected error",
            message="An unexpected error occurred while processing the request. Check the local terminal log for details.",
            status_code=500,
        ), 500

    from fieldbase.routes import bp as main_bp

    app.register_blueprint(main_bp)
    return app
