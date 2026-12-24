/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo, useState } from 'react';
import { Code2, Eye, ShieldAlert } from 'lucide-react';
import { CellValue, TableObj } from './RecordModals';

export interface CustomFormTemplate {
  html: string;
  css: string;
  published: boolean;
}

const ALLOWED_TAGS = new Set([
  'div', 'section', 'header', 'footer', 'article',
  'h1', 'h2', 'h3', 'h4', 'p', 'span', 'strong', 'b', 'em', 'i',
  'small', 'blockquote', 'code', 'pre', 'hr', 'br',
  'ul', 'ol', 'li', 'dl', 'dt', 'dd',
  'table', 'thead', 'tbody', 'tr', 'th', 'td', 'label',
]);

const ALLOWED_ATTRS = new Set(['class', 'title', 'colspan', 'rowspan', 'aria-label']);
const DROP_TAGS = new Set(['script', 'style', 'iframe', 'object', 'embed', 'svg', 'noscript']);

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeNode(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) {
    return escapeHtml(node.textContent || '');
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return '';
  const el = node as Element;
  const tag = el.tagName.toLowerCase();
  if (DROP_TAGS.has(tag)) return '';
  if (!ALLOWED_TAGS.has(tag)) {
    return Array.from(el.childNodes).map(sanitizeNode).join('');
  }
  const attrs: string[] = [];
  Array.from(el.attributes).forEach((attr) => {
    const k = attr.name.toLowerCase();
    if (k.startsWith('on') || !ALLOWED_ATTRS.has(k)) return;
    const val = k === 'class' ? attr.value.replace(/[^A-Za-z0-9_\- ]+/g, '') : attr.value;
    attrs.push(`${k}="${escapeHtml(val)}"`);
  });
  const attrStr = attrs.length ? ' ' + attrs.join(' ') : '';
  if (tag === 'br' || tag === 'hr') return `<${tag}${attrStr} />`;
  const inner = Array.from(el.childNodes).map(sanitizeNode).join('');
  return `<${tag}${attrStr}>${inner}</${tag}>`;
}

export function renderSafeTemplate(rawHtml: string, record: Record<string, CellValue>): string {
  const parser = new DOMParser();
  const doc = parser.parseFromString(rawHtml || '', 'text/html');
  const clean = Array.from(doc.body.childNodes).map(sanitizeNode).join('');
  return clean.replace(/\{\{\s*record\.([A-Za-z0-9_ -]+?)\s*\}\}/g, (_, col: string) => {
    const val = record[col.trim()];
    if (val === null || val === undefined) return '<span style="color:#8f96a3;font-style:italic">NULL</span>';
    if (typeof val === 'object') return escapeHtml(JSON.stringify(val));
    return escapeHtml(String(val));
  });
}

export function scopeCustomCss(rawCss: string): string {
  if (!rawCss.trim()) return '';
  const blocked = rawCss
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/@(?:import|charset|namespace)\b[^;]*;?/gi, '')
    .replace(/(?:url|expression)\s*\([^)]*\)/gi, 'none')
    .replace(/(behavior\s*:|javascript\s*:|vbscript\s*:)/gi, '');
  const out: string[] = [];
  const blockRe = /([^{}]+)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = blockRe.exec(blocked)) !== null) {
    const sels = m[1].trim();
    const body = m[2].trim();
    if (!sels || !body || sels.startsWith('@')) continue;
    const prefixed = sels
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => `.fb-custom-form-scope ${s}`)
      .join(', ');
    if (prefixed) out.push(`${prefixed} { ${body} }`);
  }
  return out.join('\n');
}

interface FormTemplateEditorProps {
  table: TableObj;
  template: CustomFormTemplate;
  onChange: (next: CustomFormTemplate) => void;
}

export function FormTemplateEditor({ table, template, onChange }: FormTemplateEditorProps) {
  const [sampleIdx, setSampleIdx] = useState(0);
  const sampleRow = table.rows[sampleIdx] || {};

  const safeHtml = useMemo(() => renderSafeTemplate(template.html, sampleRow), [template.html, sampleRow]);
  const scopedCss = useMemo(() => scopeCustomCss(template.css), [template.css]);

  const insertStarter = () => {
    const rowsHtml = table.columns
      .slice(0, 6)
      .map((c) => `  <div class="fb-row"><strong>${c.name}</strong><span>{{record.${c.name}}}</span></div>`)
      .join('\n');
    onChange({
      ...template,
      html: `<section class="fb-card">\n  <h3>${table.name} Record</h3>\n${rowsHtml}\n</section>`,
      css: `.fb-card { padding: 14px; border: 1px solid #d7d2c8; border-radius: 6px; background: #ffffff; }\n.fb-card h3 { margin: 0 0 10px; font-size: 15px; color: #2c4c86; }\n.fb-row { display: flex; justify-content: space-between; gap: 12px; padding: 4px 0; border-bottom: 1px solid #eeeae2; font-size: 12px; }`,
    });
  };

  return (
    <div className="bg-white border border-[#e1ded7] rounded-md p-4 space-y-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold inline-flex items-center gap-1.5">
            <Code2 className="w-4 h-4 text-[#2c4c86]" />
            Advanced HTML/CSS Form View (Sanitized &amp; Scoped)
          </h3>
          <p className="text-[#5b6270] mt-0.5">
            Bind fields safely using <code className="font-mono">&#123;&#123;record.column_name&#125;&#125;</code>. Scripts, iframes, SVGs, event handlers, and external CSS URLs are automatically stripped.
          </p>
        </div>
        <button
          type="button"
          onClick={insertStarter}
          className="px-2.5 py-1 rounded border border-[#cbc6bc] hover:bg-[#f0eee8] cursor-pointer"
        >
          Insert Starter Layout
        </button>
      </div>

      <div className="grid md:grid-cols-2 gap-3">
        <div>
          <label className="block font-semibold text-[#5b6270] mb-1">HTML Template</label>
          <textarea
            value={template.html}
            onChange={(e) => onChange({ ...template, html: e.target.value })}
            rows={7}
            className="w-full px-2.5 py-2 border border-[#cbc6bc] rounded font-mono text-xs"
            placeholder="<div>{{record.name}}</div>"
          />
        </div>
        <div>
          <label className="block font-semibold text-[#5b6270] mb-1">Scoped CSS</label>
          <textarea
            value={template.css}
            onChange={(e) => onChange({ ...template, css: e.target.value })}
            rows={7}
            className="w-full px-2.5 py-2 border border-[#cbc6bc] rounded font-mono text-xs"
            placeholder=".fb-card { padding: 12px; }"
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#e1ded7]">
        <div className="flex items-center gap-2">
          <Eye className="w-3.5 h-3.5 text-[#2c4c86]" />
          <span className="font-semibold">Live Preview</span>
          {table.rows.length > 1 && (
            <select
              value={sampleIdx}
              onChange={(e) => setSampleIdx(Number(e.target.value))}
              className="px-2 py-1 border border-[#cbc6bc] rounded bg-white font-mono"
            >
              {table.rows.slice(0, 10).map((_, idx) => (
                <option key={idx} value={idx}>
                  Sample row #{idx + 1}
                </option>
              ))}
            </select>
          )}
        </div>
        <div className="inline-flex items-center gap-1.5 text-[11px] text-[#5b6270]">
          <ShieldAlert className="w-3.5 h-3.5 text-[#1d6b66]" />
          Sanitized &amp; scoped to <code className="font-mono">.fb-custom-form-scope</code>
        </div>
      </div>

      <div className="p-3 rounded border border-dashed border-[#cbc6bc] bg-[#faf9f5] fb-custom-form-scope">
        {scopedCss && <style>{scopedCss}</style>}
        {safeHtml ? (
          <div dangerouslySetInnerHTML={{ __html: safeHtml }} />
        ) : (
          <p className="text-[#5b6270] text-center py-4">Click &quot;Insert Starter Layout&quot; or write HTML above to preview.</p>
        )}
      </div>
    </div>
  );
}
