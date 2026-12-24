# -*- coding: utf-8 -*-
"""Security helpers for Fieldbase: quoting, CSRF, path safety, MIME sniffing, CSV safety."""

import hmac
import os
import re
import secrets
import urllib.parse
from typing import Optional, Tuple


# Formula-triggering prefixes in Excel, LibreOffice Calc, and Google Sheets.
_CSV_FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")

# Windows reserved filenames that must never be used as stored names.
_WINDOWS_RESERVED = frozenset([
    "CON", "PRN", "AUX", "NUL",
    "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
    "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
])

_SAFE_FILENAME_RE = re.compile(r"[^A-Za-z0-9._-]+")
_SAFE_EXT_RE = re.compile(r"^\.[a-z0-9]{1,10}$")

# Safe MIME types permitted for inline preview.
# SVG and HTML are intentionally excluded because they can execute scripts.
SAFE_INLINE_IMAGE_MIMES = frozenset([
    "image/png",
    "image/jpeg",
    "image/gif",
    "image/webp",
])

SAFE_INLINE_AUDIO_MIMES = frozenset([
    "audio/mpeg",
    "audio/wav",
    "audio/ogg",
    "audio/flac",
    "audio/mp4",
])

# Dangerous executable/script extensions that we never preview and mark clearly.
BLOCKED_UPLOAD_EXTENSIONS = frozenset([
    ".exe", ".dll", ".bat", ".cmd", ".sh", ".ps1", ".msi", ".scr",
    ".vbs", ".js", ".jse", ".wsf", ".wsh", ".hta", ".com", ".pif",
])


def quote_ident(identifier: str) -> str:
    """Safely double-quote a verified SQLite identifier.

    Always validate identifiers against live SQLite schema metadata BEFORE
    calling this function. This only provides syntactically safe quoting.
    """
    if not isinstance(identifier, str) or "\x00" in identifier:
        raise ValueError("Invalid SQLite identifier.")
    return '"' + identifier.replace('"', '""') + '"'


def generate_csrf_token() -> str:
    """Generate a cryptographically random CSRF token."""
    return secrets.token_urlsafe(32)


def verify_csrf_token(expected: Optional[str], provided: Optional[str]) -> bool:
    """Constant-time CSRF token verification."""
    if not expected or not provided:
        return False
    if not isinstance(expected, str) or not isinstance(provided, str):
        return False
    return hmac.compare_digest(expected.encode("utf-8"), provided.encode("utf-8"))


def is_safe_redirect_url(target: Optional[str]) -> bool:
    """Allow only relative same-origin redirect targets."""
    if not target or not isinstance(target, str):
        return False
    # Reject protocol-relative URLs and control characters.
    if target.startswith("//") or "\\" in target or "\r" in target or "\n" in target:
        return False
    parsed = urllib.parse.urlsplit(target)
    if parsed.scheme or parsed.netloc:
        return False
    return target.startswith("/")


def sanitize_display_filename(raw_name: Optional[str]) -> str:
    """Return a clean filename stripped of directory components and control chars."""
    if not raw_name or not isinstance(raw_name, str):
        return "upload.bin"
    # Replace Windows and POSIX separators, then take only basename.
    normalized = raw_name.replace("\\", "/").replace("\x00", "")
    base = normalized.split("/")[-1].strip()
    # Strip control characters and header-breaking quotes.
    base = "".join(ch for ch in base if ord(ch) >= 32 and ch != "\x7f" and ch != '"')
    # Remove leading dots/spaces to avoid hidden files or traversal tokens.
    base = base.lstrip(". ")
    if not base or base in (".", ".."):
        return "upload.bin"
    if len(base) > 180:
        stem, ext = os.path.splitext(base)
        ext = ext[:20]
        base = stem[: 180 - len(ext)] + ext
    stem_upper = os.path.splitext(base)[0].upper()
    if stem_upper in _WINDOWS_RESERVED:
        base = "file_" + base
    return base


def build_stored_filename(attachment_id: str, original_name: str) -> str:
    """Generate a non-user-controlled filename for disk storage."""
    clean_id = re.sub(r"[^A-Za-z0-9_-]", "", attachment_id or "")
    if not clean_id:
        clean_id = secrets.token_hex(12)
    sanitized = sanitize_display_filename(original_name)
    _, ext = os.path.splitext(sanitized)
    ext = ext.lower()
    if not _SAFE_EXT_RE.match(ext):
        ext = ".bin"
    if ext in BLOCKED_UPLOAD_EXTENSIONS:
        ext = ".bin"
    return "%s%s" % (clean_id, ext)


def resolve_confined_path(base_dir: str, relative_name: str) -> str:
    """Resolve a filename strictly inside base_dir, raising ValueError on escape."""
    if not relative_name or not isinstance(relative_name, str):
        raise ValueError("Missing filename.")
    if "\x00" in relative_name or "/" in relative_name or "\\" in relative_name:
        raise ValueError("Unsafe path segment in filename.")
    if relative_name in (".", "..") or os.path.isabs(relative_name):
        raise ValueError("Invalid filename.")

    real_base = os.path.realpath(os.path.abspath(base_dir))
    candidate = os.path.realpath(os.path.join(real_base, relative_name))
    base_prefix = real_base if real_base.endswith(os.sep) else real_base + os.sep
    if not candidate.startswith(base_prefix):
        raise ValueError("Resolved path escapes the managed storage directory.")
    return candidate


def detect_content_type(header_bytes: bytes, filename: str = "") -> Tuple[str, str]:
    """Inspect magic bytes to detect MIME type and preview category.

    Returns (mime_type, category) where category is one of:
    'image', 'audio', 'pdf', 'text', 'archive', 'binary'.

    MIME detection is advisory and intentionally conservative: HTML/SVG/XML
    are never labeled as inline images or rendered inline.
    """
    data = header_bytes or b""
    ext = os.path.splitext(sanitize_display_filename(filename))[1].lower()

    # PNG
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png", "image"
    # JPEG
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg", "image"
    # GIF
    if data.startswith(b"GIF87a") or data.startswith(b"GIF89a"):
        return "image/gif", "image"
    # WEBP (RIFF....WEBP)
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp", "image"
    # WAV (RIFF....WAVE)
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WAVE":
        return "audio/wav", "audio"
    # OGG
    if data.startswith(b"OggS"):
        return "audio/ogg", "audio"
    # FLAC
    if data.startswith(b"fLaC"):
        return "audio/flac", "audio"
    # MP3 (ID3 tag or MPEG audio frame sync)
    if data.startswith(b"ID3"):
        return "audio/mpeg", "audio"
    if len(data) >= 2 and data[0] == 0xFF and (data[1] & 0xE0) == 0xE0:
        return "audio/mpeg", "audio"
    # MP4 / M4A (ftyp box)
    if len(data) >= 12 and data[4:8] == b"ftyp":
        brand = data[8:12]
        if brand in (b"M4A ", b"M4B ", b"M4P "):
            return "audio/mp4", "audio"
        return "video/mp4", "binary"
    # PDF
    if data.startswith(b"%PDF-"):
        return "application/pdf", "pdf"
    # ZIP
    if data.startswith(b"PK\x03\x04") or data.startswith(b"PK\x05\x06"):
        return "application/zip", "archive"

    # Reject HTML/SVG/script content from inline image/text categorization.
    stripped = data.lstrip()[:64].lower()
    if stripped.startswith(b"<!doctype html") or stripped.startswith(b"<html") or stripped.startswith(b"<script"):
        return "application/octet-stream", "binary"
    if b"<svg" in data[:512].lower():
        return "application/octet-stream", "binary"

    # Check plain UTF-8 text (no NUL bytes, mostly printable).
    if data and b"\x00" not in data:
        try:
            text_sample = data[:512].decode("utf-8")
            printable = sum(1 for ch in text_sample if ch.isprintable() or ch in "\r\n\t")
            if text_sample and (printable / float(len(text_sample))) > 0.9:
                if ext == ".csv":
                    return "text/csv", "text"
                if ext == ".json":
                    return "application/json", "text"
                return "text/plain", "text"
        except UnicodeDecodeError:
            pass

    return "application/octet-stream", "binary"


def is_safe_inline_mime(mime_type: str) -> bool:
    """Return True only for raster image and audio MIME types safe for inline serving."""
    return mime_type in SAFE_INLINE_IMAGE_MIMES or mime_type in SAFE_INLINE_AUDIO_MIMES


def escape_csv_cell(value: str, protect_formulas: bool = True) -> str:
    """Protect a string CSV cell from spreadsheet formula injection.

    Values starting with '=', '+', '-', '@', tab, or carriage return are
    prefixed with a single quote (') so spreadsheet tools treat them as text.
    """
    if not protect_formulas or not value:
        return value
    if value[0] in _CSV_FORMULA_PREFIXES:
        return "'" + value
    return value


def escape_like_pattern(value: str) -> str:
    """Escape SQLite LIKE wildcard characters (%, _, and backslash)."""
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def slugify_identifier(text: str, fallback: str = "item") -> str:
    """Create a simple lowercase slug safe for UI labels/filenames."""
    cleaned = _SAFE_FILENAME_RE.sub("_", (text or "").strip().lower()).strip("._-")
    return cleaned or fallback


_EMAIL_RE = re.compile(r"^[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,24}$")
_PHONE_HINT_RE = re.compile(r"(phone|tel|mobile|cell|fax|whatsapp|call)", re.IGNORECASE)
_PHONE_CHARS_RE = re.compile(r"^\+?[\d\s().\-]{7,25}$")
_HTTP_URL_RE = re.compile(r"^https?://[^\s<>\"']+$", re.IGNORECASE)


def classify_clickable_value(value, col_name: str = "", declared_type: str = "") -> Optional[dict]:
    """Return a safe clickable link descriptor for email, phone, URL, or geo JSON.

    Only permits http:, https:, mailto:, tel:, and geo: schemes. Rejects any
    control characters, whitespace in URLs/emails, or javascript:/data: schemes.
    """
    if value is None or isinstance(value, (bytes, bytearray, memoryview, bool, int, float)):
        return None
    text = str(value).strip()
    if not text or len(text) > 2048:
        return None
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in text):
        return None

    col_lower = (col_name or "").lower()
    type_upper = (declared_type or "").upper()

    # HTTP / HTTPS web URL
    if _HTTP_URL_RE.match(text):
        parsed = urllib.parse.urlsplit(text)
        if parsed.scheme.lower() in ("http", "https") and parsed.netloc:
            return {
                "kind": "url",
                "href": text,
                "label": text,
                "external": True,
                "title": "Open link in new tab",
            }

    # Email address -> mailto:
    if _EMAIL_RE.match(text):
        return {
            "kind": "email",
            "href": "mailto:" + urllib.parse.quote(text, safe="@._+-"),
            "label": text,
            "external": False,
            "title": "Send email",
        }

    # Location JSON -> geo:lat,lng
    if text.startswith("{") and ("LOCATION" in type_upper or "GPS" in type_upper or "location" in col_lower or "coord" in col_lower or "latitude" in text):
        try:
            import json
            obj = json.loads(text)
            if isinstance(obj, dict) and "latitude" in obj and "longitude" in obj:
                lat = float(obj["latitude"])
                lng = float(obj["longitude"])
                if -90.0 <= lat <= 90.0 and -180.0 <= lng <= 180.0:
                    label = "%.6g, %.6g" % (lat, lng)
                    return {
                        "kind": "geo",
                        "href": "geo:%.6f,%.6f" % (lat, lng),
                        "label": label,
                        "external": False,
                        "title": "Open coordinates",
                    }
        except (ValueError, TypeError):
            pass

    # Phone number -> tel: (never match ISO dates like 2026-12-22)
    is_iso_date = bool(re.match(r"^\d{4}-\d{2}-\d{2}$", text))
    is_date_col = "DATE" in type_upper or "TIME" in type_upper or "date" in col_lower
    has_phone_hint = bool(_PHONE_HINT_RE.search(col_lower) or _PHONE_HINT_RE.search(type_upper))
    if not is_iso_date and not (is_date_col and not has_phone_hint) and _PHONE_CHARS_RE.match(text):
        digits = "".join(ch for ch in text if ch.isdigit())
        has_phone_format = (
            text.startswith("+")
            or "(" in text
            or ")" in text
            or text.count("-") >= 2
            or text.count(" ") >= 2
        )
        if (has_phone_hint and 7 <= len(digits) <= 20) or (has_phone_format and 7 <= len(digits) <= 15):
            normalized = ("+" if text.startswith("+") else "") + digits
            return {
                "kind": "phone",
                "href": "tel:" + normalized,
                "label": text,
                "external": False,
                "title": "Call number",
            }

    return None
