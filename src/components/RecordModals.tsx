/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo, useState } from 'react';
import { X, AlertTriangle, Calculator } from 'lucide-react';
import {
  AudioRecorderField,
  CameraCaptureField,
  FilePickerField,
  MediaAsset,
  VideoRecorderField,
  isMediaAsset,
} from './MediaPickers';
import {
  AddressField,
  CalculatorModal,
  ContactField,
  DurationField,
  JsonField,
  LocationField,
  MultiSelectField,
  RatingField,
  SignaturePadField,
} from './CustomFieldEditors';
import { evaluateSafeFormula } from '../utils/safeFormula';

export type { MediaAsset };
export { isMediaAsset };

export type CellValue = string | number | null | { __blob__: true; bytes: number } | MediaAsset;

export interface FieldOptions {
  min?: number;
  max?: number;
  step?: number;
  default_value?: number | string;
  show_value?: boolean;
  show_number_input?: boolean;
  unit?: string;
  choices?: string[];
  display_mode?: 'dropdown' | 'radio';
  display_format?: 'plain' | 'currency' | 'percent';
  currency_symbol?: string;
  min_length?: number;
  max_length?: number;
  pattern?: string;
  allow_null?: boolean;
  allow_alpha?: boolean;
  timezone_mode?: 'local' | 'utc';
  mode?: 'multiline' | 'structured';
  multiple?: boolean;
  allowed_mime_types?: string[];
  allowed_extensions?: string[];
  max_file_size_mb?: number;
  storage_mode?: 'managed' | 'blob';
  expression?: string;
}

export interface ColumnMeta {
  cid: number;
  name: string;
  declared_type: string;
  affinity: string;
  notnull: boolean;
  default_value: string | null;
  pk_position: number;
  is_auto_pk: boolean;
}

export interface ForeignKeyMeta {
  from_column: string;
  target_table: string;
  to_column: string;
  on_delete: string;
}

export interface TableObj {
  name: string;
  kind: 'table' | 'view';
  without_rowid: boolean;
  has_rowid: boolean;
  pk_names: string[];
  warning: string | null;
  sql: string;
  columns: ColumnMeta[];
  foreign_keys: ForeignKeyMeta[];
  rows: Record<string, CellValue>[];
}

export interface FormFieldDraft {
  column: string;
  label: string;
  section: string;
  editor: string;
  required: boolean;
  readonly: boolean;
  options?: FieldOptions;
}

function isBlob(val: CellValue): val is { __blob__: true; bytes: number } {
  return typeof val === 'object' && val !== null && '__blob__' in val;
}

function buildFkOptions(
  targetTable: TableObj | undefined,
  targetColumn: string
): Array<{ value: string; label: string }> {
  if (!targetTable) return [];
  const valCol =
    targetColumn ||
    targetTable.pk_names[0] ||
    targetTable.columns[0]?.name ||
    '';
  if (!valCol) return [];

  const preferred = ['name', 'title', 'full_name', 'label', 'email', 'code'];
  const dispCol =
    targetTable.columns.find(
      (c) => c.name !== valCol && c.affinity === 'TEXT' && preferred.includes(c.name.toLowerCase())
    )?.name ||
    targetTable.columns.find((c) => c.name !== valCol && c.affinity === 'TEXT')?.name ||
    '';

  return targetTable.rows
    .map((r) => {
      const rv = r[valCol];
      if (rv === null || rv === undefined || isBlob(rv) || isMediaAsset(rv)) return null;
      const valStr = String(rv);
      const dv = dispCol ? r[dispCol] : null;
      const label =
        dispCol && dv !== null && dv !== undefined && !isBlob(dv) && !isMediaAsset(dv) && String(dv) !== valStr
          ? `${dv} (#${valStr})`
          : valStr;
      return { value: valStr, label };
    })
    .filter((item): item is { value: string; label: string } => item !== null);
}

interface RecordFormModalProps {
  mode: 'create' | 'edit';
  table: TableObj;
  allTables: TableObj[];
  fields: FormFieldDraft[];
  initialRecord?: Record<string, CellValue>;
  existingRows: Record<string, CellValue>[];
  editingIndex?: number;
  onSave: (record: Record<string, CellValue>) => void;
  onClose: () => void;
}

export function RecordFormModal({
  mode,
  table,
  allTables,
  fields,
  initialRecord,
  existingRows,
  editingIndex,
  onSave,
  onClose,
}: RecordFormModalProps) {
  const [values, setValues] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {};
    table.columns.forEach((col) => {
      if (mode === 'edit' && initialRecord) {
        const v = initialRecord[col.name];
        init[col.name] =
          v === null || v === undefined || isBlob(v) || isMediaAsset(v) ? '' : String(v);
      } else {
        if (col.default_value && col.default_value !== 'CURRENT_TIMESTAMP') {
          init[col.name] = col.default_value.replace(/^'|'$/g, '');
        } else {
          init[col.name] = '';
        }
      }
    });
    return init;
  });

  const [mediaValues, setMediaValues] = useState<Record<string, MediaAsset | null>>(() => {
    const init: Record<string, MediaAsset | null> = {};
    table.columns.forEach((col) => {
      if (mode === 'edit' && initialRecord && isMediaAsset(initialRecord[col.name])) {
        init[col.name] = initialRecord[col.name] as MediaAsset;
      } else {
        init[col.name] = null;
      }
    });
    return init;
  });

  const [nullFlags, setNullFlags] = useState<Record<string, boolean>>(() => {
    const init: Record<string, boolean> = {};
    table.columns.forEach((col) => {
      if (mode === 'edit' && initialRecord) {
        init[col.name] = initialRecord[col.name] === null || initialRecord[col.name] === undefined;
      } else {
        init[col.name] = false;
      }
    });
    return init;
  });

  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formBanner, setFormBanner] = useState<string | null>(null);
  const [calcCol, setCalcCol] = useState<{ name: string; isInteger: boolean } | null>(null);

  const colMap = useMemo(() => {
    const m = new Map<string, ColumnMeta>();
    table.columns.forEach((c) => m.set(c.name, c));
    return m;
  }, [table]);

  const fkMap = useMemo(() => {
    const m = new Map<string, ForeignKeyMeta>();
    table.foreign_keys.forEach((fk) => m.set(fk.from_column, fk));
    return m;
  }, [table]);

  const sections = useMemo(() => {
    const order: string[] = [];
    const grouped = new Map<string, FormFieldDraft[]>();
    fields.forEach((f) => {
      if (!colMap.has(f.column)) return;
      const sec = f.section.trim() || 'General';
      if (!grouped.has(sec)) {
        grouped.set(sec, []);
        order.push(sec);
      }
      grouped.get(sec)!.push(f);
    });
    return order.map((name) => ({ name, items: grouped.get(name)! }));
  }, [fields, colMap]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const fieldErrors: Record<string, string> = {};
    const nextRecord: Record<string, CellValue> =
      mode === 'edit' && initialRecord ? { ...initialRecord } : {};

    // Ensure every column has an explicit initial value on create.
    if (mode === 'create') {
      table.columns.forEach((c) => {
        if (!(c.name in nextRecord)) nextRecord[c.name] = null;
      });
    }

    fields.forEach((f) => {
      const col = colMap.get(f.column);
      if (!col) return;
      const isRo =
        f.readonly ||
        f.editor === 'readonly' ||
        f.editor === 'blob' ||
        f.editor === 'formula' ||
        col.affinity === 'BLOB';

      if (mode === 'create' && col.is_auto_pk) {
        const maxPk = existingRows.reduce((max, r) => {
          const val = r[col.name];
          return typeof val === 'number' && val > max ? val : max;
        }, 0);
        nextRecord[col.name] = maxPk + 1;
        return;
      }

      if (isRo) {
        return;
      }

      const opts = f.options || {};
      const isNull = !!nullFlags[col.name];
      const raw = values[col.name] ?? '';
      const trimmed = raw.trim();

      if (isNull) {
        if (f.required || col.notnull) {
          fieldErrors[col.name] = 'This field is required and cannot be NULL.';
        } else {
          nextRecord[col.name] = null;
        }
        return;
      }

      if (f.editor === 'checkbox') {
        const lower = trimmed.toLowerCase();
        if (opts.allow_null && (lower === '' || lower === 'null' || lower === 'unknown')) {
          nextRecord[col.name] = null;
        } else {
          nextRecord[col.name] =
            lower === '1' || lower === 'true' || lower === 'yes' || lower === 'on' ? 1 : 0;
        }
        return;
      }

      if (
        f.editor === 'file' ||
        f.editor === 'camera' ||
        f.editor === 'audio' ||
        f.editor === 'video' ||
        f.editor === 'signature'
      ) {
        const asset = mediaValues[col.name] || null;
        if (!asset) {
          if (f.required || (col.notnull && col.default_value === null)) {
            fieldErrors[col.name] = 'Please select or capture media for this field.';
          } else {
            nextRecord[col.name] = null;
          }
        } else {
          nextRecord[col.name] = asset;
        }
        return;
      }

      if (trimmed === '') {
        if (f.required || (col.notnull && col.default_value === null && !col.is_auto_pk)) {
          fieldErrors[col.name] = 'This field is required.';
        } else if (col.affinity === 'INTEGER' || col.affinity === 'REAL' || col.affinity === 'NUMERIC') {
          nextRecord[col.name] = null;
        } else {
          nextRecord[col.name] = col.notnull ? '' : null;
        }
        return;
      }

      if (f.editor === 'text' || f.editor === 'textarea') {
        if (typeof opts.min_length === 'number' && raw.length < opts.min_length) {
          fieldErrors[col.name] = `Must be at least ${opts.min_length} characters.`;
          return;
        }
        if (typeof opts.max_length === 'number' && raw.length > opts.max_length) {
          fieldErrors[col.name] = `Must be at most ${opts.max_length} characters.`;
          return;
        }
        if (opts.pattern) {
          try {
            if (!new RegExp(opts.pattern).test(raw)) {
              fieldErrors[col.name] = 'Value does not match required pattern.';
              return;
            }
          } catch {
            // Ignore malformed regex pattern
          }
        }
        nextRecord[col.name] = raw;
        return;
      }

      if (f.editor === 'integer' || (f.editor === 'foreign_key' && col.affinity === 'INTEGER')) {
        if (!/^-?\d+$/.test(trimmed)) {
          fieldErrors[col.name] = 'Enter a valid whole number.';
          return;
        }
        nextRecord[col.name] = parseInt(trimmed, 10);
        return;
      }

      if (f.editor === 'real') {
        const num = Number(trimmed);
        if (!Number.isFinite(num)) {
          fieldErrors[col.name] = 'Enter a valid numeric value.';
          return;
        }
        nextRecord[col.name] = num;
        return;
      }

      if (f.editor === 'range' || f.editor === 'rating') {
        const num = Number(trimmed);
        if (!Number.isFinite(num)) {
          fieldErrors[col.name] = 'Enter a valid numeric value.';
          return;
        }
        const bMin = opts.min ?? (f.editor === 'rating' ? 1 : 0);
        const bMax = opts.max ?? (f.editor === 'rating' ? 5 : 100);
        if (num < bMin || num > bMax) {
          fieldErrors[col.name] = `Value must be between ${bMin} and ${bMax}.`;
          return;
        }
        nextRecord[col.name] = col.affinity === 'INTEGER' && Number.isInteger(num) ? Math.trunc(num) : num;
        return;
      }

      if (f.editor === 'duration') {
        if (!/^\d+$/.test(trimmed)) {
          fieldErrors[col.name] = 'Duration must be a non-negative number of seconds.';
          return;
        }
        nextRecord[col.name] = parseInt(trimmed, 10);
        return;
      }

      if (f.editor === 'color') {
        const re = opts.allow_alpha ? /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/ : /^#[0-9a-fA-F]{6}$/;
        if (!re.test(trimmed)) {
          fieldErrors[col.name] = opts.allow_alpha
            ? 'Enter a valid hex color (#RRGGBB or #RRGGBBAA).'
            : 'Enter a valid 6-digit hex color (#RRGGBB).';
          return;
        }
        nextRecord[col.name] = trimmed.toLowerCase();
        return;
      }

      if (f.editor === 'url') {
        if (!/^https?:\/\/\S+$/i.test(trimmed)) {
          fieldErrors[col.name] = 'URL must start with http:// or https://.';
          return;
        }
        nextRecord[col.name] = trimmed;
        return;
      }

      if (f.editor === 'email') {
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
          fieldErrors[col.name] = 'Enter a valid email address.';
          return;
        }
        nextRecord[col.name] = trimmed;
        return;
      }

      if (f.editor === 'json') {
        try {
          nextRecord[col.name] = JSON.stringify(JSON.parse(trimmed));
        } catch {
          fieldErrors[col.name] = 'Enter valid JSON syntax.';
        }
        return;
      }

      if (f.editor === 'location') {
        try {
          const parsed = JSON.parse(trimmed);
          const lat = Number(parsed.latitude);
          const lng = Number(parsed.longitude);
          if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
            throw new Error('bounds');
          }
          nextRecord[col.name] = JSON.stringify(parsed);
        } catch {
          fieldErrors[col.name] = 'Latitude must be -90..90 and longitude -180..180.';
        }
        return;
      }

      nextRecord[col.name] = raw;
    });

    // Check required columns that may have been omitted from custom form config.
    if (mode === 'create') {
      table.columns.forEach((col) => {
        if (col.is_auto_pk && nextRecord[col.name] === null) {
          const maxPk = existingRows.reduce((max, r) => {
            const val = r[col.name];
            return typeof val === 'number' && val > max ? val : max;
          }, 0);
          nextRecord[col.name] = maxPk + 1;
        }
        if (
          col.notnull &&
          col.default_value === null &&
          !col.is_auto_pk &&
          (nextRecord[col.name] === null || nextRecord[col.name] === '')
        ) {
          if (!fieldErrors[col.name]) {
            fieldErrors[col.name] = 'Required column cannot be empty.';
          }
        }
      });
    }

    // Validate PK uniqueness (single or composite PKs).
    if (table.pk_names.length > 0 && Object.keys(fieldErrors).length === 0) {
      const collision = existingRows.some((r, idx) => {
        if (mode === 'edit' && idx === editingIndex) return false;
        return table.pk_names.every((pkCol) => String(r[pkCol] ?? '') === String(nextRecord[pkCol] ?? ''));
      });
      if (collision) {
        setFormBanner(
          `A record with the same primary key (${table.pk_names.join(', ')}) already exists.`
        );
        return;
      }
    }

    // Validate organizations.name UNIQUE constraint when present.
    if (table.name === 'organizations' && Object.keys(fieldErrors).length === 0) {
      const dupName = existingRows.some((r, idx) => {
        if (mode === 'edit' && idx === editingIndex) return false;
        return String(r.name ?? '').toLowerCase() === String(nextRecord.name ?? '').toLowerCase();
      });
      if (dupName) {
        fieldErrors.name = 'Organization name must be unique.';
      }
    }

    if (Object.keys(fieldErrors).length > 0) {
      setErrors(fieldErrors);
      setFormBanner('Please correct the highlighted fields below.');
      return;
    }

    setErrors({});
    setFormBanner(null);
    onSave(nextRecord);
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="record-modal-title"
    >
      <div className="bg-white border border-[#e1ded7] rounded-md shadow-xl w-full max-w-2xl max-h-[90vh] flex flex-col">
        <div className="px-5 py-3.5 border-b border-[#e1ded7] flex items-center justify-between">
          <div>
            <h2 id="record-modal-title" className="text-base font-semibold">
              {mode === 'edit' ? 'Edit Record' : 'Add New Record'}
            </h2>
            <p className="text-xs text-[#5b6270] font-mono">{table.name}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded hover:bg-[#f0eee8] text-[#5b6270] cursor-pointer"
            aria-label="Close dialog"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col min-h-0 flex-1">
          <div className="p-5 overflow-y-auto space-y-4">
            {formBanner && (
              <div className="px-3 py-2 rounded bg-[#fbeaea] border border-[#e4b5b5] text-[#9e2f2f] text-xs font-medium">
                {formBanner}
              </div>
            )}

            {sections.map((sec) => (
              <div key={sec.name} className="space-y-3">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[#5b6270] border-b border-[#e1ded7] pb-1">
                  {sec.name}
                </h3>
                <div className="grid sm:grid-cols-2 gap-3">
                  {sec.items.map((f) => {
                    const col = colMap.get(f.column)!;
                    const fk = fkMap.get(col.name);
                    const opts = f.options || {};
                    const isRo =
                      f.readonly ||
                      f.editor === 'readonly' ||
                      f.editor === 'blob' ||
                      f.editor === 'formula' ||
                      col.affinity === 'BLOB';
                    const isNull = !!nullFlags[col.name];
                    const err = errors[col.name];
                    const inputId = `rf-${col.name}`;

                    const fkOptions =
                      f.editor === 'foreign_key' && fk
                        ? buildFkOptions(
                            allTables.find((t) => t.name === fk.target_table),
                            fk.to_column
                          )
                        : [];

                    const isMediaEditor =
                      f.editor === 'file' ||
                      f.editor === 'camera' ||
                      f.editor === 'audio' ||
                      f.editor === 'video' ||
                      f.editor === 'signature';
                    const isWide =
                      f.editor === 'textarea' ||
                      f.editor === 'address' ||
                      f.editor === 'contact' ||
                      f.editor === 'location' ||
                      f.editor === 'json' ||
                      f.editor === 'multiselect' ||
                      isMediaEditor;

                    const formulaEval =
                      f.editor === 'formula'
                        ? evaluateSafeFormula(opts.expression || '', values)
                        : null;

                    return (
                      <div
                        key={col.name}
                        className={isWide ? 'sm:col-span-2 space-y-1' : 'space-y-1'}
                      >
                        <label htmlFor={inputId} className="block text-xs font-semibold">
                          {f.label}{' '}
                          {(f.required || (col.notnull && !col.is_auto_pk && col.default_value === null)) && (
                            <span className="text-[#9e2f2f]">*</span>
                          )}{' '}
                          <span className="font-mono font-normal text-[11px] text-[#5b6270]">
                            {col.declared_type}
                          </span>
                        </label>

                        {f.editor === 'blob' || col.affinity === 'BLOB' ? (
                          <div className="px-2.5 py-1.5 rounded border border-[#e1ded7] bg-[#f6f5f1] text-xs font-mono text-[#5b6270]">
                            {mode === 'edit' && initialRecord && isBlob(initialRecord[col.name])
                              ? `[BLOB: ${(initialRecord[col.name] as { __blob__: true; bytes: number }).bytes} bytes — preserved unchanged]`
                              : '[Binary BLOB — preserved unchanged]'}
                          </div>
                        ) : f.editor === 'formula' ? (
                          <div className="px-2.5 py-1.5 rounded border border-[#e1ded7] bg-[#f0eee8] text-xs font-mono">
                            {formulaEval?.error ? (
                              <span className="text-[#9e2f2f]">{formulaEval.error}</span>
                            ) : (
                              <span className="text-[#1d6b66] font-semibold">
                                {formulaEval?.value === null || formulaEval?.value === undefined
                                  ? 'NULL'
                                  : String(formulaEval.value)}
                              </span>
                            )}
                            <span className="ml-2 text-[10px] text-[#5b6270]">
                              ({opts.expression || 'no formula set'})
                            </span>
                          </div>
                        ) : isRo ? (
                          <input
                            id={inputId}
                            type="text"
                            readOnly
                            value={
                              mode === 'create' && col.is_auto_pk
                                ? '(auto-assigned)'
                                : values[col.name] || ''
                            }
                            className="w-full px-2.5 py-1.5 text-xs font-mono border border-[#e1ded7] rounded bg-[#f0eee8] text-[#5b6270]"
                          />
                        ) : f.editor === 'file' ? (
                          <div className="space-y-1">
                            <FilePickerField
                              value={mediaValues[col.name] || null}
                              disabled={isNull}
                              allowedMimeTypes={opts.allowed_mime_types}
                              allowedExtensions={opts.allowed_extensions}
                              multiple={opts.multiple}
                              onChange={(asset) => setMediaValues((p) => ({ ...p, [col.name]: asset }))}
                            />
                            {(opts.allowed_mime_types?.length || opts.allowed_extensions?.length || opts.max_file_size_mb || opts.storage_mode) && (
                              <p className="text-[11px] text-[#5b6270]">
                                Storage: {opts.storage_mode === 'blob' ? 'BLOB (optional)' : 'managed folder'}
                                {opts.allowed_mime_types?.length ? ` · MIME: ${opts.allowed_mime_types.join(', ')}` : ''}
                                {opts.allowed_extensions?.length ? ` · Allowed: ${opts.allowed_extensions.join(', ')}` : ''}
                                {opts.max_file_size_mb ? ` · Max: ${opts.max_file_size_mb} MB` : ''}
                                {opts.multiple ? ' · Multiple allowed on server' : ''}
                              </p>
                            )}
                          </div>
                        ) : f.editor === 'camera' ? (
                          <CameraCaptureField
                            value={mediaValues[col.name] || null}
                            disabled={isNull}
                            allowedMimeTypes={opts.allowed_mime_types}
                            allowedExtensions={opts.allowed_extensions}
                            onChange={(asset) => setMediaValues((p) => ({ ...p, [col.name]: asset }))}
                          />
                        ) : f.editor === 'audio' ? (
                          <AudioRecorderField
                            value={mediaValues[col.name] || null}
                            disabled={isNull}
                            allowedMimeTypes={opts.allowed_mime_types}
                            allowedExtensions={opts.allowed_extensions}
                            onChange={(asset) => setMediaValues((p) => ({ ...p, [col.name]: asset }))}
                          />
                        ) : f.editor === 'video' ? (
                          <VideoRecorderField
                            value={mediaValues[col.name] || null}
                            disabled={isNull}
                            allowedMimeTypes={opts.allowed_mime_types}
                            allowedExtensions={opts.allowed_extensions}
                            onChange={(asset) => setMediaValues((p) => ({ ...p, [col.name]: asset }))}
                          />
                        ) : f.editor === 'signature' ? (
                          <SignaturePadField
                            value={mediaValues[col.name] || null}
                            disabled={isNull}
                            onChange={(asset) => setMediaValues((p) => ({ ...p, [col.name]: asset }))}
                          />
                        ) : f.editor === 'duration' ? (
                          <DurationField
                            value={values[col.name] ?? ''}
                            disabled={isNull}
                            onChange={(next) => setValues((p) => ({ ...p, [col.name]: next }))}
                          />
                        ) : f.editor === 'rating' ? (
                          <RatingField
                            value={values[col.name] ?? ''}
                            min={opts.min ?? 1}
                            max={opts.max ?? 5}
                            disabled={isNull}
                            onChange={(next) => setValues((p) => ({ ...p, [col.name]: next }))}
                          />
                        ) : f.editor === 'multiselect' ? (
                          <MultiSelectField
                            value={values[col.name] ?? ''}
                            choices={opts.choices || []}
                            disabled={isNull}
                            onChange={(next) => setValues((p) => ({ ...p, [col.name]: next }))}
                          />
                        ) : f.editor === 'address' ? (
                          <AddressField
                            value={values[col.name] ?? ''}
                            mode={opts.mode || 'multiline'}
                            disabled={isNull}
                            onChange={(next) => setValues((p) => ({ ...p, [col.name]: next }))}
                          />
                        ) : f.editor === 'contact' ? (
                          <ContactField
                            value={values[col.name] ?? ''}
                            disabled={isNull}
                            onChange={(next) => setValues((p) => ({ ...p, [col.name]: next }))}
                          />
                        ) : f.editor === 'location' ? (
                          <LocationField
                            value={values[col.name] ?? ''}
                            disabled={isNull}
                            onChange={(next) => setValues((p) => ({ ...p, [col.name]: next }))}
                          />
                        ) : f.editor === 'json' ? (
                          <JsonField
                            value={values[col.name] ?? ''}
                            disabled={isNull}
                            onChange={(next) => setValues((p) => ({ ...p, [col.name]: next }))}
                          />
                        ) : f.editor === 'textarea' ? (
                          <textarea
                            id={inputId}
                            disabled={isNull}
                            value={values[col.name] ?? ''}
                            onChange={(e) => setValues((p) => ({ ...p, [col.name]: e.target.value }))}
                            rows={3}
                            className="w-full px-2.5 py-1.5 text-xs border border-[#cbc6bc] rounded bg-white disabled:bg-[#f0eee8]"
                          />
                        ) : f.editor === 'checkbox' ? (
                          <select
                            id={inputId}
                            disabled={isNull}
                            value={values[col.name] ?? (opts.allow_null ? '' : '0')}
                            onChange={(e) => setValues((p) => ({ ...p, [col.name]: e.target.value }))}
                            className="w-full px-2.5 py-1.5 text-xs border border-[#cbc6bc] rounded bg-white disabled:bg-[#f0eee8]"
                          >
                            {opts.allow_null && <option value="">Unknown (NULL)</option>}
                            <option value="0">False / No (0)</option>
                            <option value="1">True / Yes (1)</option>
                          </select>
                        ) : f.editor === 'select' ? (
                          opts.display_mode === 'radio' && (opts.choices || []).length > 0 ? (
                            <div
                              role="radiogroup"
                              aria-label={f.label}
                              className="flex flex-wrap gap-1.5"
                            >
                              {!col.notnull && !f.required && (
                                <label className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs rounded border border-[#cbc6bc] bg-white cursor-pointer hover:bg-[#f0eee8]">
                                  <input
                                    type="radio"
                                    name={inputId}
                                    disabled={isNull}
                                    checked={(values[col.name] ?? '') === ''}
                                    onChange={() => setValues((p) => ({ ...p, [col.name]: '' }))}
                                  />
                                  <span className="text-[#5b6270]">None</span>
                                </label>
                              )}
                              {(opts.choices || []).map((ch) => (
                                <label
                                  key={ch}
                                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs rounded border cursor-pointer ${
                                    values[col.name] === ch
                                      ? 'border-[#2c4c86] bg-[#eef3fb] text-[#2c4c86] font-medium'
                                      : 'border-[#cbc6bc] bg-white hover:bg-[#f0eee8]'
                                  }`}
                                >
                                  <input
                                    type="radio"
                                    name={inputId}
                                    disabled={isNull}
                                    checked={values[col.name] === ch}
                                    onChange={() => setValues((p) => ({ ...p, [col.name]: ch }))}
                                  />
                                  <span>{ch}</span>
                                </label>
                              ))}
                            </div>
                          ) : (
                            <select
                              id={inputId}
                              disabled={isNull}
                              value={values[col.name] ?? ''}
                              onChange={(e) => setValues((p) => ({ ...p, [col.name]: e.target.value }))}
                              className="w-full px-2.5 py-1.5 text-xs border border-[#cbc6bc] rounded bg-white disabled:bg-[#f0eee8]"
                            >
                              <option value="">— Select —</option>
                              {(opts.choices || []).map((ch) => (
                                <option key={ch} value={ch}>
                                  {ch}
                                </option>
                              ))}
                            </select>
                          )
                        ) : f.editor === 'color' ? (
                          <div className="flex items-center gap-2">
                            <input
                              id={inputId}
                              type="color"
                              disabled={isNull}
                              value={
                                /^#[0-9a-fA-F]{6}/.test(values[col.name] || '')
                                  ? (values[col.name] || '').slice(0, 7)
                                  : '#2c4c86'
                              }
                              onChange={(e) => setValues((p) => ({ ...p, [col.name]: e.target.value }))}
                              className="w-10 h-8 p-0.5 border border-[#cbc6bc] rounded bg-white cursor-pointer disabled:opacity-50"
                            />
                            <input
                              type="text"
                              disabled={isNull}
                              value={values[col.name] ?? ''}
                              onChange={(e) => setValues((p) => ({ ...p, [col.name]: e.target.value }))}
                              placeholder={opts.allow_alpha ? '#2c4c86ff' : '#2c4c86'}
                              aria-label={`${f.label} hex value`}
                              className="flex-1 px-2.5 py-1.5 text-xs font-mono border border-[#cbc6bc] rounded bg-white disabled:bg-[#f0eee8]"
                            />
                          </div>
                        ) : f.editor === 'range' ? (
                          <div className="space-y-1">
                            <div className="flex items-center gap-2">
                              <span className="font-mono text-[10.5px] text-[#5b6270] tabular-nums min-w-[20px]">
                                {opts.min ?? 0}
                              </span>
                              <input
                                id={inputId}
                                type="range"
                                min={opts.min ?? 0}
                                max={opts.max ?? 100}
                                step={opts.step ?? 1}
                                disabled={isNull}
                                value={
                                  values[col.name] !== ''
                                    ? values[col.name]
                                    : String(opts.default_value ?? opts.min ?? 0)
                                }
                                onChange={(e) => setValues((p) => ({ ...p, [col.name]: e.target.value }))}
                                className="flex-1 accent-[#2c4c86]"
                              />
                              <span className="font-mono text-[10.5px] text-[#5b6270] tabular-nums min-w-[20px] text-right">
                                {opts.max ?? 100}
                              </span>
                              {opts.show_value !== false && (
                                <output
                                  htmlFor={inputId}
                                  className="font-mono text-xs font-semibold px-2 py-0.5 rounded border border-[#cbc6bc] bg-[#f4f2ec] text-[#181c23] min-w-[44px] text-center tabular-nums"
                                >
                                  {isNull
                                    ? 'NULL'
                                    : `${
                                        values[col.name] !== ''
                                          ? values[col.name]
                                          : String(opts.default_value ?? opts.min ?? 0)
                                      }${opts.unit || ''}`}
                                </output>
                              )}
                              {opts.show_number_input !== false && (
                                <input
                                  type="number"
                                  min={opts.min ?? 0}
                                  max={opts.max ?? 100}
                                  step={opts.step ?? 1}
                                  disabled={isNull}
                                  value={values[col.name] ?? ''}
                                  onChange={(e) => setValues((p) => ({ ...p, [col.name]: e.target.value }))}
                                  aria-label={`${f.label} exact value`}
                                  className="w-20 px-2 py-1 text-xs font-mono border border-[#cbc6bc] rounded bg-white disabled:bg-[#f0eee8] text-right tabular-nums"
                                />
                              )}
                            </div>
                            <div className="text-[10.5px] text-[#5b6270] font-mono">
                              Min {opts.min ?? 0} · Max {opts.max ?? 100} · Step/stage {opts.step ?? 1}
                              {opts.unit ? ` · Unit ${opts.unit}` : ''}
                            </div>
                          </div>
                        ) : f.editor === 'integer' || f.editor === 'real' ? (
                          <div className="flex items-center gap-1.5">
                            <input
                              id={inputId}
                              disabled={isNull}
                              type="number"
                              step={f.editor === 'integer' ? '1' : 'any'}
                              value={values[col.name] ?? ''}
                              onChange={(e) => setValues((p) => ({ ...p, [col.name]: e.target.value }))}
                              className="flex-1 px-2.5 py-1.5 text-xs font-mono border border-[#cbc6bc] rounded bg-white disabled:bg-[#f0eee8]"
                            />
                            <button
                              type="button"
                              disabled={isNull}
                              onClick={() => setCalcCol({ name: col.name, isInteger: f.editor === 'integer' })}
                              title="Open calculator"
                              aria-label={`Open calculator for ${f.label}`}
                              className="px-2 py-1.5 rounded border border-[#cbc6bc] bg-white hover:bg-[#f0eee8] text-[#2c4c86] cursor-pointer disabled:opacity-40"
                            >
                              <Calculator className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ) : f.editor === 'foreign_key' && fkOptions.length > 0 ? (
                          <select
                            id={inputId}
                            disabled={isNull}
                            value={values[col.name] ?? ''}
                            onChange={(e) => setValues((p) => ({ ...p, [col.name]: e.target.value }))}
                            className="w-full px-2.5 py-1.5 text-xs border border-[#cbc6bc] rounded bg-white disabled:bg-[#f0eee8]"
                          >
                            <option value="">— Select referenced record —</option>
                            {fkOptions.map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <input
                            id={inputId}
                            disabled={isNull}
                            type={
                              f.editor === 'date'
                                ? 'date'
                                : f.editor === 'time'
                                  ? 'time'
                                  : f.editor === 'datetime'
                                    ? 'datetime-local'
                                    : f.editor === 'month'
                                      ? 'month'
                                      : f.editor === 'week'
                                        ? 'week'
                                        : f.editor === 'email'
                                          ? 'email'
                                          : f.editor === 'url'
                                            ? 'url'
                                            : f.editor === 'tel'
                                              ? 'tel'
                                              : 'text'
                            }
                            step={f.editor === 'time' ? '1' : undefined}
                            placeholder={
                              f.editor === 'url'
                                ? 'https://example.com'
                                : f.editor === 'email'
                                  ? 'name@example.com'
                                  : f.editor === 'tel'
                                    ? '+1 555 0100'
                                    : undefined
                            }
                            value={values[col.name] ?? ''}
                            onChange={(e) => setValues((p) => ({ ...p, [col.name]: e.target.value }))}
                            className="w-full px-2.5 py-1.5 text-xs border border-[#cbc6bc] rounded bg-white disabled:bg-[#f0eee8]"
                          />
                        )}

                        {f.editor === 'datetime' && opts.timezone_mode === 'utc' && (
                          <p className="text-[11px] text-[#5b6270]">Stored as ISO 8601 UTC timestamp.</p>
                        )}

                        {!isRo && !col.notnull && !f.required && (
                          <label className="inline-flex items-center gap-1.5 text-[11px] text-[#5b6270] cursor-pointer">
                            <input
                              type="checkbox"
                              checked={isNull}
                              onChange={(e) =>
                                setNullFlags((p) => ({ ...p, [col.name]: e.target.checked }))
                              }
                            />
                            Store as SQLite NULL
                          </label>
                        )}

                        {err && <p className="text-[11px] font-medium text-[#9e2f2f]">{err}</p>}
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>

          <div className="px-5 py-3 border-t border-[#e1ded7] bg-[#faf9f6] flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded border border-[#cbc6bc] bg-white hover:bg-[#f0eee8] text-xs font-medium cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-3.5 py-1.5 rounded bg-[#2c4c86] hover:bg-[#223c6c] text-white text-xs font-medium cursor-pointer"
            >
              {mode === 'edit' ? 'Save Changes' : 'Create Record'}
            </button>
          </div>
        </form>
      </div>

      {calcCol && (
        <CalculatorModal
          initialValue={values[calcCol.name] ?? ''}
          isInteger={calcCol.isInteger}
          onUseValue={(nextVal) => setValues((p) => ({ ...p, [calcCol.name]: nextVal }))}
          onClose={() => setCalcCol(null)}
        />
      )}
    </div>
  );
}

interface DeleteConfirmModalProps {
  tableName: string;
  summary: string;
  title?: string;
  description?: string;
  confirmLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
}

export function DeleteConfirmModal({
  tableName,
  summary,
  title,
  description,
  confirmLabel,
  onConfirm,
  onCancel,
}: DeleteConfirmModalProps) {
  return (
    <div
      className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="delete-modal-title"
    >
      <div className="bg-white border border-[#e1ded7] rounded-md shadow-xl w-full max-w-md p-5 space-y-4">
        <div className="flex items-start gap-3">
          <AlertTriangle className="w-5 h-5 text-[#9e2f2f] shrink-0 mt-0.5" />
          <div>
            <h2 id="delete-modal-title" className="text-sm font-semibold">
              {title ? (
                title
              ) : (
                <>
                  Delete record from <span className="font-mono">{tableName}</span>?
                </>
              )}
            </h2>
            <p className="text-xs text-[#5b6270] mt-1">
              {description ? (
                description
              ) : (
                <>
                  This will remove <strong className="text-[#181c23]">{summary}</strong> from the current
                  browser dataset. This action cannot be undone unless you reset sample data.
                </>
              )}
            </p>
          </div>
        </div>
        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="px-3 py-1.5 rounded border border-[#cbc6bc] bg-white hover:bg-[#f0eee8] text-xs font-medium cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="px-3 py-1.5 rounded bg-[#9e2f2f] hover:bg-[#822424] text-white text-xs font-medium cursor-pointer"
          >
            {confirmLabel || 'Delete Record'}
          </button>
        </div>
      </div>
    </div>
  );
}
