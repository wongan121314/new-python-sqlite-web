/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { FieldOptions, FormFieldDraft } from './RecordModals';

interface FieldOptionsPanelProps {
  field: FormFieldDraft;
  onChange: (nextOptions: FieldOptions) => void;
}

export function FieldOptionsPanel({ field, onChange }: FieldOptionsPanelProps) {
  const opts = field.options || {};
  const set = (patch: Partial<FieldOptions>) => onChange({ ...opts, ...patch });

  if (field.editor === 'range') {
    return (
      <div className="mt-2 pt-2 border-t border-[#e1ded7] grid sm:grid-cols-5 gap-2 text-[11px]">
        <label className="text-[#5b6270]">
          Min
          <input
            type="number"
            step="any"
            value={opts.min ?? 0}
            onChange={(e) => set({ min: Number(e.target.value) })}
            className="mt-0.5 w-full px-2 py-1 font-mono border border-[#cbc6bc] rounded bg-white"
          />
        </label>
        <label className="text-[#5b6270]">
          Max
          <input
            type="number"
            step="any"
            value={opts.max ?? 100}
            onChange={(e) => set({ max: Number(e.target.value) })}
            className="mt-0.5 w-full px-2 py-1 font-mono border border-[#cbc6bc] rounded bg-white"
          />
        </label>
        <label className="text-[#5b6270]">
          Step (stage)
          <input
            type="number"
            step="any"
            min="0.0001"
            value={opts.step ?? 1}
            onChange={(e) => set({ step: Math.max(0.0001, Number(e.target.value) || 1) })}
            className="mt-0.5 w-full px-2 py-1 font-mono border border-[#cbc6bc] rounded bg-white"
          />
        </label>
        <label className="text-[#5b6270]">
          Default
          <input
            type="number"
            step="any"
            value={opts.default_value ?? ''}
            placeholder={String(opts.min ?? 0)}
            onChange={(e) => set({ default_value: e.target.value === '' ? undefined : Number(e.target.value) })}
            className="mt-0.5 w-full px-2 py-1 font-mono border border-[#cbc6bc] rounded bg-white"
          />
        </label>
        <label className="text-[#5b6270]">
          Unit
          <input
            type="text"
            maxLength={16}
            value={opts.unit ?? ''}
            placeholder="%, kg"
            onChange={(e) => set({ unit: e.target.value || undefined })}
            className="mt-0.5 w-full px-2 py-1 font-mono border border-[#cbc6bc] rounded bg-white"
          />
        </label>
        <label className="sm:col-span-2 inline-flex items-center gap-1.5 cursor-pointer">
          <input
            type="checkbox"
            checked={opts.show_value !== false}
            onChange={(e) => set({ show_value: e.target.checked })}
          />
          Show live value badge
        </label>
        <label className="sm:col-span-3 inline-flex items-center gap-1.5 cursor-pointer">
          <input
            type="checkbox"
            checked={opts.show_number_input !== false}
            onChange={(e) => set({ show_number_input: e.target.checked })}
          />
          Show paired exact number input
        </label>
      </div>
    );
  }

  if (field.editor === 'rating') {
    return (
      <div className="mt-2 pt-2 border-t border-[#e1ded7] grid sm:grid-cols-2 gap-2 text-[11px]">
        <label className="text-[#5b6270]">
          Min rating
          <input
            type="number"
            step="1"
            value={opts.min ?? 1}
            onChange={(e) => set({ min: Number(e.target.value) })}
            className="mt-0.5 w-full px-2 py-1 font-mono border border-[#cbc6bc] rounded bg-white"
          />
        </label>
        <label className="text-[#5b6270]">
          Max rating (up to 10 for stars)
          <input
            type="number"
            step="1"
            min="2"
            max="100"
            value={opts.max ?? 5}
            onChange={(e) => set({ max: Math.max(2, Number(e.target.value) || 5) })}
            className="mt-0.5 w-full px-2 py-1 font-mono border border-[#cbc6bc] rounded bg-white"
          />
        </label>
      </div>
    );
  }

  if (field.editor === 'select' || field.editor === 'multiselect') {
    return (
      <div className="mt-2 pt-2 border-t border-[#e1ded7] grid sm:grid-cols-3 gap-2 text-[11px]">
        <label className={`block text-[#5b6270] ${field.editor === 'select' ? 'sm:col-span-2' : 'sm:col-span-3'}`}>
          Choices (comma-separated)
          <input
            type="text"
            value={(opts.choices || []).join(', ')}
            onChange={(e) =>
              set({
                choices: e.target.value
                  .split(',')
                  .map((s) => s.trim())
                  .filter(Boolean),
              })
            }
            placeholder="Open, In Progress, Done"
            className="mt-0.5 w-full px-2 py-1 border border-[#cbc6bc] rounded bg-white"
          />
        </label>
        {field.editor === 'select' && (
          <label className="block text-[#5b6270]">
            Selector style
            <select
              value={opts.display_mode || 'dropdown'}
              onChange={(e) =>
                set({ display_mode: e.target.value === 'radio' ? 'radio' : 'dropdown' })
              }
              className="mt-0.5 w-full px-2 py-1 border border-[#cbc6bc] rounded bg-white"
            >
              <option value="dropdown">Dropdown menu</option>
              <option value="radio">Radio buttons</option>
            </select>
          </label>
        )}
      </div>
    );
  }

  if (field.editor === 'checkbox') {
    return (
      <div className="mt-2 pt-2 border-t border-[#e1ded7] text-[11px]">
        <label className="inline-flex items-center gap-1.5 cursor-pointer">
          <input
            type="checkbox"
            checked={Boolean(opts.allow_null)}
            onChange={(e) => set({ allow_null: e.target.checked })}
          />
          Allow third &ldquo;Unknown&rdquo; (NULL) state
        </label>
      </div>
    );
  }

  if (field.editor === 'integer' || field.editor === 'real') {
    return (
      <div className="mt-2 pt-2 border-t border-[#e1ded7] grid sm:grid-cols-2 gap-2 text-[11px]">
        <label className="text-[#5b6270]">
          Display format
          <select
            value={opts.display_format || 'plain'}
            onChange={(e) =>
              set({ display_format: e.target.value as 'plain' | 'currency' | 'percent' })
            }
            className="mt-0.5 w-full px-2 py-1 border border-[#cbc6bc] rounded bg-white"
          >
            <option value="plain">Plain number</option>
            <option value="currency">Currency</option>
            <option value="percent">Percentage (%)</option>
          </select>
        </label>
        {opts.display_format === 'currency' && (
          <label className="text-[#5b6270]">
            Symbol
            <input
              type="text"
              maxLength={4}
              value={opts.currency_symbol || '$'}
              onChange={(e) => set({ currency_symbol: e.target.value })}
              className="mt-0.5 w-full px-2 py-1 font-mono border border-[#cbc6bc] rounded bg-white"
            />
          </label>
        )}
      </div>
    );
  }

  if (field.editor === 'text' || field.editor === 'textarea') {
    return (
      <div className="mt-2 pt-2 border-t border-[#e1ded7] grid sm:grid-cols-3 gap-2 text-[11px]">
        <label className="text-[#5b6270]">
          Min length
          <input
            type="number"
            min="0"
            value={opts.min_length ?? ''}
            onChange={(e) =>
              set({ min_length: e.target.value === '' ? undefined : Number(e.target.value) })
            }
            className="mt-0.5 w-full px-2 py-1 font-mono border border-[#cbc6bc] rounded bg-white"
          />
        </label>
        <label className="text-[#5b6270]">
          Max length
          <input
            type="number"
            min="1"
            value={opts.max_length ?? ''}
            onChange={(e) =>
              set({ max_length: e.target.value === '' ? undefined : Number(e.target.value) })
            }
            className="mt-0.5 w-full px-2 py-1 font-mono border border-[#cbc6bc] rounded bg-white"
          />
        </label>
        <label className="text-[#5b6270]">
          Regex pattern
          <input
            type="text"
            value={opts.pattern || ''}
            onChange={(e) => set({ pattern: e.target.value || undefined })}
            placeholder="^[A-Z0-9-]+$"
            className="mt-0.5 w-full px-2 py-1 font-mono border border-[#cbc6bc] rounded bg-white"
          />
        </label>
      </div>
    );
  }

  if (field.editor === 'color') {
    return (
      <div className="mt-2 pt-2 border-t border-[#e1ded7] text-[11px]">
        <label className="inline-flex items-center gap-1.5 cursor-pointer">
          <input
            type="checkbox"
            checked={Boolean(opts.allow_alpha)}
            onChange={(e) => set({ allow_alpha: e.target.checked })}
          />
          Allow alpha transparency (#RRGGBBAA)
        </label>
      </div>
    );
  }

  if (field.editor === 'datetime') {
    return (
      <div className="mt-2 pt-2 border-t border-[#e1ded7] text-[11px]">
        <label className="text-[#5b6270] inline-flex items-center gap-2">
          Timestamp mode:
          <select
            value={opts.timezone_mode || 'local'}
            onChange={(e) => set({ timezone_mode: e.target.value === 'utc' ? 'utc' : 'local' })}
            className="px-2 py-1 border border-[#cbc6bc] rounded bg-white"
          >
            <option value="local">Local time</option>
            <option value="utc">UTC</option>
          </select>
        </label>
      </div>
    );
  }

  if (field.editor === 'address') {
    return (
      <div className="mt-2 pt-2 border-t border-[#e1ded7] text-[11px]">
        <label className="text-[#5b6270] inline-flex items-center gap-2">
          Entry format:
          <select
            value={opts.mode || 'multiline'}
            onChange={(e) => set({ mode: e.target.value === 'structured' ? 'structured' : 'multiline' })}
            className="px-2 py-1 border border-[#cbc6bc] rounded bg-white"
          >
            <option value="multiline">Multiline text</option>
            <option value="structured">Structured JSON (street/city/postal/country)</option>
          </select>
        </label>
      </div>
    );
  }

  if (['file', 'camera', 'audio', 'video', 'signature'].includes(field.editor)) {
    return (
      <div className="mt-2 pt-2 border-t border-[#e1ded7] grid sm:grid-cols-4 gap-2 text-[11px]">
        <label className="text-[#5b6270] sm:col-span-2">
          Allowed MIME types
          <input
            type="text"
            value={(opts.allowed_mime_types || []).join(', ')}
            onChange={(e) =>
              set({
                allowed_mime_types: e.target.value
                  .split(',')
                  .map((s) => s.trim().toLowerCase())
                  .filter(Boolean),
              })
            }
            placeholder="application/pdf, image/*, audio/*"
            className="mt-0.5 w-full px-2 py-1 font-mono border border-[#cbc6bc] rounded bg-white"
          />
        </label>
        <label className="text-[#5b6270]">
          Allowed extensions
          <input
            type="text"
            value={(opts.allowed_extensions || []).join(', ')}
            onChange={(e) =>
              set({
                allowed_extensions: e.target.value
                  .split(',')
                  .map((s) => s.trim())
                  .filter(Boolean),
              })
            }
            placeholder=".png, .jpg, .mp3, .webm"
            className="mt-0.5 w-full px-2 py-1 font-mono border border-[#cbc6bc] rounded bg-white"
          />
        </label>
        <label className="text-[#5b6270]">
          Max size (MB)
          <input
            type="number"
            min="0.5"
            max="500"
            step="0.5"
            value={opts.max_file_size_mb ?? 25}
            onChange={(e) => set({ max_file_size_mb: Number(e.target.value) || 25 })}
            className="mt-0.5 w-full px-2 py-1 font-mono border border-[#cbc6bc] rounded bg-white"
          />
        </label>
        <label className="text-[#5b6270]">
          Storage mode
          <select
            value={opts.storage_mode || 'managed'}
            onChange={(e) => set({ storage_mode: e.target.value === 'blob' ? 'blob' : 'managed' })}
            className="mt-0.5 w-full px-2 py-1 border border-[#cbc6bc] rounded bg-white"
          >
            <option value="managed">Managed dir (recommended)</option>
            <option value="blob">SQLite BLOB (optional)</option>
          </select>
        </label>
        <label className="sm:col-span-3 inline-flex items-center gap-1.5 cursor-pointer">
          <input
            type="checkbox"
            checked={Boolean(opts.multiple)}
            onChange={(e) => set({ multiple: e.target.checked })}
          />
          Allow multiple files per record field
        </label>
      </div>
    );
  }

  if (field.editor === 'formula') {
    return (
      <div className="mt-2 pt-2 border-t border-[#e1ded7] text-[11px] space-y-1">
        <label className="block text-[#5b6270]">
          Safe formula expression (no Python/SQL execution)
          <input
            type="text"
            value={opts.expression || ''}
            onChange={(e) => set({ expression: e.target.value })}
            placeholder="ROUND({qty} * {price}, 2) or IF({score} >= 80, 'Pass', 'Retry')"
            className="mt-0.5 w-full px-2 py-1 font-mono border border-[#cbc6bc] rounded bg-white"
          />
        </label>
        <div className="text-[10.5px] text-[#5b6270]">
          Functions: ROUND, ABS, MIN, MAX, SUM, AVG, UPPER, LOWER, LEN, CONCAT, IF
        </div>
      </div>
    );
  }

  return null;
}
