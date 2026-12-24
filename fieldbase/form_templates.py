# -*- coding: utf-8 -*-
"""Safe HTML/CSS customization sanitizer and {{record.field}} binding renderer.

Enforces strict allowlists:
- Strips <script>, <iframe>, <object>, <embed>, <svg>, <style>, <link>, <meta>.
- Strips all on* event handlers and unsafe URL schemes.
- Scopes CSS rules inside .fb-custom-form-scope and blocks @import / expression() / external url().
- Escapes all {{record.field}} substitutions strictly as plain HTML text.
"""

from html import escape as html_escape
from html.parser import HTMLParser
import re
from typing import Any, Dict, List, Optional, Tuple


ALLOWED_TAGS = frozenset([
    "div", "section", "header", "footer", "article",
    "h1", "h2", "h3", "h4", "p", "span", "strong", "b", "em", "i",
    "small", "blockquote", "code", "pre", "hr", "br",
    "ul", "ol", "li", "dl", "dt", "dd",
    "table", "thead", "tbody", "tr", "th", "td", "label",
])

VOID_TAGS = frozenset(["br", "hr"])
DROP_CONTENT_TAGS = frozenset(["script", "style", "iframe", "object", "embed", "svg", "noscript"])
ALLOWED_ATTRS = frozenset(["class", "title", "colspan", "rowspan", "aria-label"])

_BINDING_RE = re.compile(r"\{\{\s*record\.([A-Za-z0-9_ \-]+?)\s*\}\}")
_CSS_AT_RULE_RE = re.compile(r"@(?:import|charset|namespace)\b[^;]*;?", re.IGNORECASE)
_CSS_DANGEROUS_CALL_RE = re.compile(r"(?:url|expression)\s*\([^)]*\)", re.IGNORECASE)
_CSS_DANGEROUS_RE = re.compile(r"(behavior\s*:|javascript\s*:|vbscript\s*:)", re.IGNORECASE)
_CSS_BLOCK_RE = re.compile(r"([^{}]+)\{([^{}]*)\}")
_SAFE_CLASS_RE = re.compile(r"[^A-Za-z0-9_\- ]+")


class _SafeHTMLSanitizer(HTMLParser):
    def __init__(self):
        super(_SafeHTMLSanitizer, self).__init__(convert_charrefs=True)
        self.parts = []  # type: List[str]
        self._drop_depth = 0
        self._stack = []  # type: List[str]

    def handle_starttag(self, tag: str, attrs: List[Tuple[str, Optional[str]]]) -> None:
        t = tag.lower()
        if t in DROP_CONTENT_TAGS:
            self._drop_depth += 1
            return
        if self._drop_depth > 0 or t not in ALLOWED_TAGS:
            return
        attr_strs = []  # type: List[str]
        for k, v in attrs:
            kl = (k or "").lower()
            if kl.startswith("on") or kl not in ALLOWED_ATTRS or v is None:
                continue
            val = _SAFE_CLASS_RE.sub("", str(v)) if kl == "class" else str(v)
            attr_strs.append('%s="%s"' % (kl, html_escape(val, quote=True)))
        joined = (" " + " ".join(attr_strs)) if attr_strs else ""
        if t in VOID_TAGS:
            self.parts.append("<%s%s />" % (t, joined))
        else:
            self.parts.append("<%s%s>" % (t, joined))
            self._stack.append(t)

    def handle_endtag(self, tag: str) -> None:
        t = tag.lower()
        if t in DROP_CONTENT_TAGS:
            if self._drop_depth > 0:
                self._drop_depth -= 1
            return
        if self._drop_depth > 0 or t not in ALLOWED_TAGS or t in VOID_TAGS:
            return
        if t in self._stack:
            while self._stack:
                popped = self._stack.pop()
                self.parts.append("</%s>" % popped)
                if popped == t:
                    break

    def handle_data(self, data: str) -> None:
        if self._drop_depth > 0:
            return
        self.parts.append(html_escape(data, quote=False))

    def get_html(self) -> str:
        while self._stack:
            self.parts.append("</%s>" % self._stack.pop())
        return "".join(self.parts)


def sanitize_form_html(raw_html: str) -> str:
    """Sanitize custom form markup using an explicit safe layout tag allowlist."""
    parser = _SafeHTMLSanitizer()
    parser.feed(raw_html or "")
    parser.close()
    return parser.get_html()


def scope_form_css(raw_css: str, scope_class: str = "fb-custom-form-scope") -> str:
    """Scope custom CSS rules inside a container class and strip dangerous directives."""
    if not raw_css or not raw_css.strip():
        return ""
    # Strip block comments first, then drop full dangerous at-rules and function calls.
    cleaned = re.sub(r"/\*.*?\*/", "", raw_css, flags=re.DOTALL)
    cleaned = _CSS_AT_RULE_RE.sub("", cleaned)
    cleaned = _CSS_DANGEROUS_CALL_RE.sub("none", cleaned)
    cleaned = _CSS_DANGEROUS_RE.sub("", cleaned)
    scoped_blocks = []  # type: List[str]
    for match in _CSS_BLOCK_RE.finditer(cleaned):
        raw_selectors = match.group(1).strip()
        body = match.group(2).strip()
        if not raw_selectors or not body or raw_selectors.startswith("@"):
            continue
        prefixed = []  # type: List[str]
        for sel in raw_selectors.split(","):
            s = sel.strip()
            if not s:
                continue
            prefixed.append(".%s %s" % (scope_class, s))
        if prefixed:
            scoped_blocks.append("%s { %s }" % (", ".join(prefixed), body))
    return "\n".join(scoped_blocks)


def render_safe_form_template(
    raw_html: str,
    record: Dict[str, Any],
) -> str:
    """Sanitize HTML first, then substitute {{record.col}} bindings as escaped text."""
    safe_markup = sanitize_form_html(raw_html)

    def _replace(match: Any) -> str:
        col = match.group(1).strip()
        val = record.get(col)
        if val is None:
            return '<span class="null-val">NULL</span>'
        if isinstance(val, (bytes, bytearray, memoryview)):
            return "[BLOB: %d bytes]" % len(bytes(val))
        return html_escape(str(val), quote=True)

    return _BINDING_RE.sub(_replace, safe_markup)
