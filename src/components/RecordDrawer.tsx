/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  Calculator,
  ChevronLeft,
  ChevronRight,
  Copy,
  ExternalLink,
  Link2,
  Mail,
  Phone,
  Plus,
  Printer,
  RotateCcw,
  Save,
  Trash2,
  X,
} from 'lucide-react';
import {
  CHOICE_DOT_COLORS,
  CellValue,
  FieldDef,
  LibraryDef,
  RecordRow,
  getChoicesForField,
  isMediaAsset,
  isSafeHttpUrl,
  summarizeRecordTitle,
} from '../types/database';
import { evaluateSafeFormula } from '../utils/safeFormula';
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
import {
  AudioRecorderField,
  CameraCaptureField,
  FilePickerField,
  MediaAsset,
  VideoRecorderField,
} from './MediaPickers';
import { LibraryIcon } from './LibraryIcon';

interface RecordDrawerProps {
  library: LibraryDef;
  record: RecordRow | null;
  isNew: boolean;
  initialPreset?: Record<string, CellValue>;
  siblingIds: string[];
  allLibraries: LibraryDef[];
  allRecords: Record<string, RecordRow[]>;
  onClose: () => void;
  onSave: (draft: Record<string, CellValue>, isNew: boolean, existingId?: string) => string | null | void;
  onDelete: (recordId: string) => void;
  onDuplicate: (row: RecordRow) => void;
  onNavigateRecord: (recordId: string) => void;
  onJumpToRecord: (libraryId: string, recordId: string) => void;
  onAddLinkedChild: (childLibraryId: string, fkFieldKey: string, parentRecordId: string) => void;
}

const INPUT_BASE =
  'w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-2 text-[13.5px] text-[var(--text-primary)] placeholder:text-[var(--text-faint)] outline-none focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent-soft)] transition-colors disabled:opacity-60';

function buildInitialDraft(
  library: LibraryDef,
  record: RecordRow | null,
  isNew: boolean,
  initialPreset?: Record<string, CellValue>
): Record<string, CellValue> {
  const draft: Record<string, CellValue> = {};
  library.fields.forEach((f) => {
    if (!isNew && record && record[f.key] !== undefined) {
      draft[f.key] = record[f.key] ?? '';
    } else if (initialPreset && initialPreset[f.key] !== undefined) {
      draft[f.key] = initialPreset[f.key];
    } else if (f.options?.defaultValue !== undefined) {
      draft[f.key] = f.options.defaultValue;
    } else if (f.type === 'range') {
      draft[f.key] = f.options?.min ?? 0;
    } else if (f.type === 'checkbox' && !f.options?.allowNull) {
      draft[f.key] = 0;
    } else {
      draft[f.key] = '';
    }
  });
  return draft;
}

export function RecordDrawer({
  library,
  record,
  isNew,
  initialPreset,
  siblingIds,
  allLibraries,
  allRecords,
  onClose,
  onSave,
  onDelete,
  onDuplicate,
  onNavigateRecord,
  onJumpToRecord,
  onAddLinkedChild,
}: RecordDrawerProps) {
  const [draft, setDraft] = useState<Record<string, CellValue>>(() =>
    buildInitialDraft(library, record, isNew, initialPreset)
  );
  const [dirty, setDirty] = useState(isNew);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [calcFieldKey, setCalcFieldKey] = useState<string | null>(null);

  useEffect(() => {
    setDraft(buildInitialDraft(library, record, isNew, initialPreset));
    setDirty(isNew);
    setError(null);
    setConfirmDelete(false);
  }, [library, record?.__id, isNew, initialPreset]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !calcFieldKey) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, calcFieldKey]);

  const setVal = (key: string, value: CellValue) => {
    setDraft((prev) => ({ ...prev, [key]: value }));
    setDirty(true);
    setError(null);
  };

  // Group fields by section preserving order
  const sections = useMemo(() => {
    const map = new Map<string, FieldDef[]>();
    library.fields.forEach((f) => {
      const sec = f.section?.trim() || 'Details';
      if (!map.has(sec)) map.set(sec, []);
      map.get(sec)!.push(f);
    });
    return Array.from(map.entries());
  }, [library.fields]);

  // Discover child libraries pointing to this library via a relation field
  const linkedChildren = useMemo(() => {
    if (isNew || !record) return [];
    const results: Array<{
      childLib: LibraryDef;
      fkField: FieldDef;
      rows: RecordRow[];
    }> = [];
    allLibraries.forEach((otherLib) => {
      otherLib.fields.forEach((f) => {
        if (f.type === 'relation' && f.options?.targetLibraryId === library.id) {
          const rows = (allRecords[otherLib.id] || []).filter(
            (r) => String(r[f.key] ?? '') === record.__id
          );
          results.push({ childLib: otherLib, fkField: f, rows });
        }
      });
    });
    return results;
  }, [allLibraries, allRecords, library.id, record, isNew]);

  const currentIdx = record ? siblingIds.indexOf(record.__id) : -1;
  const hasPrev = !isNew && currentIdx > 0;
  const hasNext = !isNew && currentIdx >= 0 && currentIdx < siblingIds.length - 1;

  const handleSave = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    for (const f of library.fields) {
      if (f.type === 'formula' || f.readonly) continue;
      if (f.required) {
        const v = draft[f.key];
        const empty =
          v === null ||
          v === undefined ||
          (typeof v === 'string' && v.trim() === '');
        if (empty) {
          setError(`"${f.label}" is required.`);
          return;
        }
      }
      if (f.type === 'json' && typeof draft[f.key] === 'string' && (draft[f.key] as string).trim()) {
        try {
          JSON.parse(draft[f.key] as string);
        } catch {
          setError(`"${f.label}" contains invalid JSON.`);
          return;
        }
      }
      if (f.type === 'url' && typeof draft[f.key] === 'string' && (draft[f.key] as string).trim()) {
        if (!isSafeHttpUrl((draft[f.key] as string).trim())) {
          setError(`"${f.label}" must start with http:// or https://.`);
          return;
        }
      }
    }
    const blocked = onSave(draft, isNew, record?.__id);
    if (typeof blocked === 'string' && blocked) {
      setError(blocked);
      return;
    }
    setDirty(false);
  };

  const titleText = isNew
    ? `New ${library.singularName}`
    : summarizeRecordTitle(library, { ...(record || { __id: '', __createdAt: '', __updatedAt: '' }), ...draft });

  const calcField = calcFieldKey ? library.fields.find((f) => f.key === calcFieldKey) : null;

  return (
    <>
      {/* Subtle backdrop */}
      <div
        className="fixed inset-0 z-40 bg-black/25 backdrop-blur-[1px] lg:bg-black/10"
        onClick={onClose}
      />

      {/* Slide-over inspector drawer */}
      <aside
        role="dialog"
        aria-label={titleText}
        className="fixed inset-y-0 right-0 z-50 w-full max-w-[620px] bg-[var(--bg-surface)] border-l border-[var(--border-default)] shadow-2xl flex flex-col"
      >
        {/* Header bar */}
        <div className="px-4 sm:px-5 py-3 border-b border-[var(--border-default)] flex items-center gap-2 shrink-0 bg-[var(--bg-surface)]">
          <div
            className="w-7 h-7 rounded-lg flex items-center justify-center text-white shrink-0"
            style={{ backgroundColor: library.color }}
          >
            <LibraryIcon name={library.icon} className="w-3.5 h-3.5" />
          </div>

          <div className="min-w-0 flex-1">
            <div className="text-[11px] font-medium text-[var(--text-muted)] truncate">
              {library.name}
            </div>
            <h2 className="text-[15px] font-bold text-[var(--text-primary)] truncate leading-tight">
              {titleText}
            </h2>
          </div>

          {!isNew && record && (
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                disabled={!hasPrev}
                onClick={() => hasPrev && onNavigateRecord(siblingIds[currentIdx - 1])}
                className="w-8 h-8 rounded-lg hover:bg-[var(--bg-hover)] disabled:opacity-30 flex items-center justify-center text-[var(--text-secondary)]"
                title="Previous record"
                aria-label="Previous record"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                disabled={!hasNext}
                onClick={() => hasNext && onNavigateRecord(siblingIds[currentIdx + 1])}
                className="w-8 h-8 rounded-lg hover:bg-[var(--bg-hover)] disabled:opacity-30 flex items-center justify-center text-[var(--text-secondary)]"
                title="Next record"
                aria-label="Next record"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
              <div className="w-px h-5 bg-[var(--border-subtle)] mx-0.5" />
              <button
                type="button"
                onClick={() => onDuplicate(record)}
                className="w-8 h-8 rounded-lg hover:bg-[var(--bg-hover)] flex items-center justify-center text-[var(--text-secondary)]"
                title="Duplicate record"
                aria-label="Duplicate record"
              >
                <Copy className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="w-8 h-8 rounded-lg hover:bg-[var(--bg-hover)] flex items-center justify-center text-[var(--text-secondary)] hidden sm:flex"
                title="Print record"
                aria-label="Print record"
              >
                <Printer className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setConfirmDelete((c) => !c)}
                className={`w-8 h-8 rounded-lg flex items-center justify-center transition-colors ${
                  confirmDelete
                    ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
                    : 'hover:bg-[var(--danger-soft)] text-[var(--text-secondary)] hover:text-[var(--danger)]'
                }`}
                title="Delete record"
                aria-label="Delete record"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-lg hover:bg-[var(--bg-hover)] flex items-center justify-center text-[var(--text-secondary)] shrink-0 ml-1"
            aria-label="Close inspector"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Inline delete confirmation */}
        {confirmDelete && record && !isNew && (
          <div className="px-5 py-3 bg-[var(--danger-soft)] border-b border-[var(--danger)]/20 flex items-center justify-between gap-3 shrink-0">
            <span className="text-[13px] font-medium text-[var(--danger)]">
              Delete this {library.singularName.toLowerCase()} permanently?
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                className="h-7 px-3 rounded-md text-[12px] font-medium bg-[var(--bg-surface)] border border-[var(--border-default)] text-[var(--text-primary)]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => onDelete(record.__id)}
                className="h-7 px-3 rounded-md text-[12px] font-medium bg-[var(--danger)] text-white hover:opacity-90"
              >
                Delete
              </button>
            </div>
          </div>
        )}

        {/* Scrollable form body */}
        <form onSubmit={handleSave} className="flex-1 overflow-y-auto px-5 py-5 space-y-6">
          {error && (
            <div className="px-3.5 py-2.5 rounded-lg bg-[var(--danger-soft)] border border-[var(--danger)]/25 text-[13px] text-[var(--danger)]">
              {error}
            </div>
          )}

          {sections.map(([sectionName, fields]) => (
            <section key={sectionName} className="space-y-3.5">
              <h3 className="text-[11.5px] font-semibold uppercase tracking-[0.06em] text-[var(--text-muted)] pb-1.5 border-b border-[var(--border-subtle)]">
                {sectionName}
              </h3>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {fields.map((field) => {
                  const isFull =
                    field.width === 'full' ||
                    [
                      'textarea',
                      'range',
                      'multiselect',
                      'address',
                      'location',
                      'contact',
                      'json',
                      'file',
                      'camera',
                      'audio',
                      'video',
                      'signature',
                    ].includes(field.type);

                  return (
                    <div
                      key={field.id}
                      className={isFull ? 'sm:col-span-2' : 'sm:col-span-1'}
                    >
                      <label className="flex items-center justify-between gap-2 mb-1.5">
                        <span className="text-[12.5px] font-medium text-[var(--text-secondary)]">
                          {field.label}
                          {field.required && (
                            <span className="text-[var(--danger)] ml-0.5">*</span>
                          )}
                        </span>
                        {field.type === 'formula' && (
                          <span className="font-mono text-[10.5px] text-[var(--text-faint)]">
                            fx
                          </span>
                        )}
                      </label>

                      <FieldControl
                        field={field}
                        value={draft[field.key]}
                        draft={draft}
                        allLibraries={allLibraries}
                        allRecords={allRecords}
                        onChange={(v) => setVal(field.key, v)}
                        onOpenCalc={() => setCalcFieldKey(field.key)}
                        onJumpToRecord={onJumpToRecord}
                      />

                      {field.helpText && (
                        <p className="mt-1 text-[11.5px] text-[var(--text-faint)]">
                          {field.helpText}
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          ))}

          {/* Ninox-style linked child sub-tables */}
          {!isNew && record && linkedChildren.length > 0 && (
            <section className="space-y-4 pt-2">
              {linkedChildren.map(({ childLib, fkField, rows }) => (
                <div
                  key={`${childLib.id}-${fkField.id}`}
                  className="rounded-xl border border-[var(--border-default)] bg-[var(--bg-canvas)] overflow-hidden"
                >
                  <div className="px-3.5 py-2.5 border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <LibraryIcon
                        name={childLib.icon}
                        className="w-4 h-4 shrink-0"
                        style={{ color: childLib.color }}
                      />
                      <span className="text-[13px] font-semibold text-[var(--text-primary)] truncate">
                        {childLib.name}
                      </span>
                      <span className="font-mono text-[11.5px] tabular-nums text-[var(--text-muted)]">
                        {rows.length}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => onAddLinkedChild(childLib.id, fkField.key, record.__id)}
                      className="h-7 px-2.5 rounded-md text-[12px] font-medium text-[var(--accent)] hover:bg-[var(--accent-soft)] inline-flex items-center gap-1"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Add {childLib.singularName}
                    </button>
                  </div>

                  {rows.length === 0 ? (
                    <div className="px-3.5 py-4 text-[12.5px] text-[var(--text-muted)]">
                      No linked {childLib.name.toLowerCase()} yet.
                    </div>
                  ) : (
                    <div className="divide-y divide-[var(--border-subtle)] bg-[var(--bg-surface)]">
                      {rows.map((childRow) => {
                        const statusField = childLib.fields.find((f) => f.type === 'select');
                        const statusVal = statusField ? String(childRow[statusField.key] ?? '') : '';
                        return (
                          <button
                            key={childRow.__id}
                            type="button"
                            onClick={() => onJumpToRecord(childLib.id, childRow.__id)}
                            className="w-full px-3.5 py-2.5 flex items-center justify-between gap-3 text-left hover:bg-[var(--bg-hover)] transition-colors"
                          >
                            <span className="text-[13px] font-medium text-[var(--text-primary)] truncate">
                              {summarizeRecordTitle(childLib, childRow)}
                            </span>
                            {statusVal && (
                              <span className="inline-flex items-center gap-1.5 text-[12px] text-[var(--text-secondary)] shrink-0">
                                <span
                                  className="w-2 h-2 rounded-full"
                                  style={{
                                    backgroundColor:
                                      CHOICE_DOT_COLORS[statusVal] || '#667085',
                                  }}
                                />
                                {statusVal}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              ))}
            </section>
          )}

          {/* Metadata timestamps */}
          {!isNew && record && (
            <div className="pt-3 border-t border-[var(--border-subtle)] flex flex-wrap gap-x-4 gap-y-1 text-[11px] font-mono text-[var(--text-faint)]">
              <span>ID: {record.__id.slice(-8)}</span>
              <span>Created: {new Date(record.__createdAt).toLocaleString()}</span>
              <span>Updated: {new Date(record.__updatedAt).toLocaleString()}</span>
            </div>
          )}
        </form>

        {/* Footer actions */}
        <div className="px-4 sm:px-5 py-3 pb-safe border-t border-[var(--border-default)] bg-[var(--bg-surface)] flex flex-wrap items-center justify-between gap-2.5 shrink-0">
          <div className="text-[12px] text-[var(--text-muted)]">
            {dirty ? 'Unsaved changes' : 'All changes saved'}
          </div>
          <div className="flex items-center gap-2 ml-auto">
            {dirty && !isNew && (
              <button
                type="button"
                onClick={() => {
                  setDraft(buildInitialDraft(library, record, false));
                  setDirty(false);
                  setError(null);
                }}
                className="h-10 sm:h-9 px-3 rounded-lg border border-[var(--border-default)] text-[13px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] inline-flex items-center gap-1.5"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Discard
              </button>
            )}
            <button
              type="button"
              onClick={() => handleSave()}
              disabled={!dirty && !isNew}
              className="h-10 sm:h-9 px-4 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-45 text-white text-[13px] font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
            >
              <Save className="w-3.5 h-3.5" />
              {isNew ? `Create ${library.singularName}` : 'Save Record'}
            </button>
          </div>
        </div>
      </aside>

      {calcField && (
        <CalculatorModal
          initialValue={String(draft[calcField.key] ?? '')}
          isInteger={calcField.type === 'integer'}
          onUseValue={(val) => {
            setVal(calcField.key, val);
            setCalcFieldKey(null);
          }}
          onClose={() => setCalcFieldKey(null)}
        />
      )}
    </>
  );
}

/* -------------------------------------------------------------------------- */
/* Individual Field Control Renderer                                          */
/* -------------------------------------------------------------------------- */

function FieldControl({
  field,
  value,
  draft,
  allLibraries,
  allRecords,
  onChange,
  onOpenCalc,
  onJumpToRecord,
}: {
  field: FieldDef;
  value: CellValue | undefined;
  draft: Record<string, CellValue>;
  allLibraries: LibraryDef[];
  allRecords: Record<string, RecordRow[]>;
  onChange: (next: CellValue) => void;
  onOpenCalc: () => void;
  onJumpToRecord: (libraryId: string, recordId: string) => void;
}) {
  const strVal =
    value === null || value === undefined || typeof value === 'object' ? '' : String(value);
  const disabled = Boolean(field.readonly);
  const mediaVal: MediaAsset | null = isMediaAsset(value) ? value : null;

  switch (field.type) {
    case 'textarea':
      return (
        <textarea
          rows={3}
          value={strVal}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          placeholder={field.options?.placeholder || `Enter ${field.label.toLowerCase()}...`}
          className={`${INPUT_BASE} resize-y min-h-[82px]`}
        />
      );

    case 'integer':
    case 'real':
      return (
        <div className="flex items-center gap-1.5">
          <input
            type="number"
            step={field.type === 'integer' ? '1' : 'any'}
            value={strVal}
            disabled={disabled}
            onChange={(e) => onChange(e.target.value)}
            placeholder={field.options?.placeholder || '0'}
            className={`${INPUT_BASE} font-mono tabular-nums`}
          />
          {!disabled && (
            <button
              type="button"
              onClick={onOpenCalc}
              className="h-[38px] w-[38px] rounded-lg border border-[var(--border-default)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] flex items-center justify-center shrink-0"
              title="Open calculator"
              aria-label="Open calculator"
            >
              <Calculator className="w-4 h-4" />
            </button>
          )}
        </div>
      );

    case 'range': {
      const min = field.options?.min ?? 0;
      const max = field.options?.max ?? 100;
      const step = field.options?.step && field.options.step > 0 ? field.options.step : 1;
      const unit = field.options?.unit ?? '';
      const showVal = field.options?.showValue !== false;
      const showNum = field.options?.showNumberInput !== false;
      const numVal = strVal !== '' && Number.isFinite(Number(strVal)) ? Number(strVal) : min;
      return (
        <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3.5 py-3 space-y-2">
          <div className="flex items-center gap-3">
            <input
              type="range"
              min={min}
              max={max}
              step={step}
              disabled={disabled}
              value={numVal}
              onChange={(e) => onChange(Number(e.target.value))}
              className="flex-1 accent-[var(--accent)] cursor-pointer"
            />
            {showVal && (
              <span className="font-mono text-[13px] font-semibold tabular-nums text-[var(--accent)] min-w-[52px] text-right">
                {numVal}
                {unit}
              </span>
            )}
            {showNum && (
              <input
                type="number"
                min={min}
                max={max}
                step={step}
                disabled={disabled}
                value={numVal}
                onChange={(e) => onChange(e.target.value === '' ? '' : Number(e.target.value))}
                className="w-20 h-8 px-2 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] font-mono text-[12.5px] tabular-nums text-right text-[var(--text-primary)]"
              />
            )}
          </div>
          <div className="flex justify-between text-[11px] font-mono tabular-nums text-[var(--text-faint)]">
            <span>
              Min {min}
              {unit}
            </span>
            <span>
              Step {step}
              {unit}
            </span>
            <span>
              Max {max}
              {unit}
            </span>
          </div>
        </div>
      );
    }

    case 'checkbox': {
      const checked = strVal === '1' || strVal === 'true';
      return (
        <div className="flex items-center gap-3 min-h-[38px]">
          <button
            type="button"
            role="switch"
            aria-checked={checked}
            disabled={disabled}
            onClick={() => onChange(checked ? 0 : 1)}
            className={`relative w-11 h-6 rounded-full transition-colors shrink-0 ${
              checked ? 'bg-[var(--accent)]' : 'bg-[var(--border-strong)]'
            }`}
          >
            <span
              className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow transition-transform ${
                checked ? 'translate-x-5' : 'translate-x-0'
              }`}
            />
          </button>
          <span className="text-[13px] text-[var(--text-primary)] font-medium">
            {field.options?.allowNull && strVal === '' ? 'Unknown' : checked ? 'Yes' : 'No'}
          </span>
          {field.options?.allowNull && !disabled && (
            <button
              type="button"
              onClick={() => onChange('')}
              className="text-[11.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)] ml-auto"
            >
              Clear
            </button>
          )}
        </div>
      );
    }

    case 'select': {
      const choices = getChoicesForField(field);
      if (field.options?.displayMode === 'radio') {
        return (
          <div className="flex flex-wrap gap-2">
            {choices.map((opt) => {
              const active = strVal === opt;
              return (
                <button
                  key={opt}
                  type="button"
                  disabled={disabled}
                  onClick={() => onChange(active && !field.required ? '' : opt)}
                  className={`px-3 py-1.5 rounded-lg border text-[12.5px] font-medium inline-flex items-center gap-2 transition-colors ${
                    active
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                      : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                  }`}
                >
                  <span
                    className={`w-3 h-3 rounded-full border flex items-center justify-center ${
                      active ? 'border-[var(--accent)]' : 'border-[var(--border-strong)]'
                    }`}
                  >
                    {active && <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)]" />}
                  </span>
                  {opt}
                </button>
              );
            })}
          </div>
        );
      }
      return (
        <select
          value={strVal}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          className={INPUT_BASE}
        >
          <option value="">— Select —</option>
          {choices.map((opt) => (
            <option key={opt} value={opt}>
              {opt}
            </option>
          ))}
          {strVal && !choices.includes(strVal) && (
            <option value={strVal}>{strVal} (custom)</option>
          )}
        </select>
      );
    }

    case 'date':
      return (
        <input
          type="date"
          value={strVal}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          className={`${INPUT_BASE} font-mono`}
        />
      );

    case 'time':
      return (
        <input
          type="time"
          step="1"
          value={strVal}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          className={`${INPUT_BASE} font-mono`}
        />
      );

    case 'datetime':
      return (
        <input
          type="datetime-local"
          value={strVal.replace(' ', 'T').slice(0, 16)}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          className={`${INPUT_BASE} font-mono`}
        />
      );

    case 'month':
      return (
        <input
          type="month"
          value={strVal}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          className={`${INPUT_BASE} font-mono`}
        />
      );

    case 'week':
      return (
        <input
          type="week"
          value={strVal}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          className={`${INPUT_BASE} font-mono`}
        />
      );

    case 'color': {
      const safeHex = /^#[0-9a-fA-F]{6}$/.test(strVal) ? strVal : '#1d5ce0';
      return (
        <div className="flex items-center gap-2">
          <input
            type="color"
            disabled={disabled}
            value={safeHex}
            onChange={(e) => onChange(e.target.value)}
            className="w-10 h-[38px] p-0.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] cursor-pointer shrink-0"
          />
          <input
            type="text"
            disabled={disabled}
            value={strVal}
            onChange={(e) => onChange(e.target.value)}
            placeholder="#1d5ce0"
            className={`${INPUT_BASE} font-mono`}
          />
        </div>
      );
    }

    case 'email':
      return (
        <div className="flex items-center gap-1.5">
          <input
            type="email"
            disabled={disabled}
            value={strVal}
            onChange={(e) => onChange(e.target.value)}
            placeholder="name@company.com"
            className={INPUT_BASE}
          />
          {strVal.trim() && (
            <a
              href={`mailto:${encodeURIComponent(strVal.trim())}`}
              className="h-[38px] w-[38px] rounded-lg border border-[var(--border-default)] hover:bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center shrink-0"
              title="Open emailer"
            >
              <Mail className="w-4 h-4" />
            </a>
          )}
        </div>
      );

    case 'tel':
      return (
        <div className="flex items-center gap-1.5">
          <input
            type="tel"
            disabled={disabled}
            value={strVal}
            onChange={(e) => onChange(e.target.value)}
            placeholder="+1 (555) 000-0000"
            className={`${INPUT_BASE} font-mono`}
          />
          {strVal.trim() && (
            <a
              href={`tel:${strVal.replace(/[^\d+]/g, '')}`}
              className="h-[38px] w-[38px] rounded-lg border border-[var(--border-default)] hover:bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center shrink-0"
              title="Call number"
            >
              <Phone className="w-4 h-4" />
            </a>
          )}
        </div>
      );

    case 'url':
      return (
        <div className="flex items-center gap-1.5">
          <input
            type="url"
            disabled={disabled}
            value={strVal}
            onChange={(e) => onChange(e.target.value)}
            placeholder="https://example.com"
            className={INPUT_BASE}
          />
          {isSafeHttpUrl(strVal.trim()) && (
            <a
              href={strVal.trim()}
              target="_blank"
              rel="noopener noreferrer"
              className="h-[38px] w-[38px] rounded-lg border border-[var(--border-default)] hover:bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center shrink-0"
              title="Open link"
            >
              <ExternalLink className="w-4 h-4" />
            </a>
          )}
        </div>
      );

    case 'relation': {
      const targetId = field.options?.targetLibraryId;
      const targetLib = allLibraries.find((l) => l.id === targetId);
      const targetRows = targetId ? allRecords[targetId] || [] : [];
      return (
        <div className="flex items-center gap-1.5">
          <select
            value={strVal}
            disabled={disabled || !targetLib}
            onChange={(e) => onChange(e.target.value)}
            className={INPUT_BASE}
          >
            <option value="">
              {targetLib ? `— Link ${targetLib.singularName} —` : 'No target library set'}
            </option>
            {targetRows.map((r) => (
              <option key={r.__id} value={r.__id}>
                {targetLib ? summarizeRecordTitle(targetLib, r) : r.__id}
              </option>
            ))}
          </select>
          {targetLib && strVal && (
            <button
              type="button"
              onClick={() => onJumpToRecord(targetLib.id, strVal)}
              className="h-[38px] w-[38px] rounded-lg border border-[var(--border-default)] hover:bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center shrink-0"
              title={`Open linked ${targetLib.singularName}`}
            >
              <Link2 className="w-4 h-4" />
            </button>
          )}
        </div>
      );
    }

    case 'formula': {
      const res = evaluateSafeFormula(
        field.options?.expression || '',
        draft as Record<string, unknown>
      );
      return (
        <div className="px-3 py-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] font-mono text-[13.5px] tabular-nums">
          {res.error ? (
            <span className="text-[var(--danger)] text-[12px]">{res.error}</span>
          ) : res.value === null || res.value === undefined ? (
            <span className="text-[var(--text-faint)]">—</span>
          ) : (
            <span className="text-[var(--text-primary)] font-medium">{String(res.value)}</span>
          )}
        </div>
      );
    }

    /* Legacy rich editors wrapped in clean light-surface panels for crisp dark-mode contrast */
    case 'rating':
      return (
        <div className="rounded-lg border border-[var(--border-default)] bg-white p-2.5 text-[#1f2937]">
          <RatingField
            value={strVal}
            min={field.options?.min ?? 1}
            max={field.options?.max ?? 5}
            disabled={disabled}
            onChange={(next) => onChange(next)}
          />
        </div>
      );

    case 'duration':
      return (
        <div className="rounded-lg border border-[var(--border-default)] bg-white p-2.5 text-[#1f2937]">
          <DurationField
            value={strVal}
            disabled={disabled}
            onChange={(next) => onChange(next)}
          />
        </div>
      );

    case 'multiselect':
      return (
        <div className="rounded-lg border border-[var(--border-default)] bg-white p-2.5 text-[#1f2937]">
          <MultiSelectField
            value={strVal}
            choices={getChoicesForField(field)}
            disabled={disabled}
            onChange={(next) => onChange(next)}
          />
        </div>
      );

    case 'address':
      return (
        <div className="rounded-lg border border-[var(--border-default)] bg-white p-2.5 text-[#1f2937]">
          <AddressField
            value={strVal}
            disabled={disabled}
            onChange={(next) => onChange(next)}
          />
        </div>
      );

    case 'contact':
      return (
        <div className="rounded-lg border border-[var(--border-default)] bg-white p-2.5 text-[#1f2937]">
          <ContactField
            value={strVal}
            disabled={disabled}
            onChange={(next) => onChange(next)}
          />
        </div>
      );

    case 'location':
      return (
        <div className="rounded-lg border border-[var(--border-default)] bg-white p-2.5 text-[#1f2937]">
          <LocationField
            value={strVal}
            disabled={disabled}
            onChange={(next) => onChange(next)}
          />
        </div>
      );

    case 'json':
      return (
        <div className="rounded-lg border border-[var(--border-default)] bg-white p-2.5 text-[#1f2937]">
          <JsonField
            value={strVal}
            disabled={disabled}
            onChange={(next) => onChange(next)}
          />
        </div>
      );

    case 'file':
      return (
        <div className="rounded-lg border border-[var(--border-default)] bg-white p-2.5 text-[#1f2937]">
          <FilePickerField
            value={mediaVal}
            disabled={disabled}
            allowedMimeTypes={field.options?.allowedMimeTypes}
            allowedExtensions={field.options?.allowedExtensions}
            multiple={field.options?.multiple}
            onChange={(next) => onChange(next)}
          />
        </div>
      );

    case 'camera':
      return (
        <div className="rounded-lg border border-[var(--border-default)] bg-white p-2.5 text-[#1f2937]">
          <CameraCaptureField
            value={mediaVal}
            disabled={disabled}
            allowedMimeTypes={field.options?.allowedMimeTypes}
            allowedExtensions={field.options?.allowedExtensions}
            onChange={(next) => onChange(next)}
          />
        </div>
      );

    case 'audio':
      return (
        <div className="rounded-lg border border-[var(--border-default)] bg-white p-2.5 text-[#1f2937]">
          <AudioRecorderField
            value={mediaVal}
            disabled={disabled}
            allowedMimeTypes={field.options?.allowedMimeTypes}
            allowedExtensions={field.options?.allowedExtensions}
            onChange={(next) => onChange(next)}
          />
        </div>
      );

    case 'video':
      return (
        <div className="rounded-lg border border-[var(--border-default)] bg-white p-2.5 text-[#1f2937]">
          <VideoRecorderField
            value={mediaVal}
            disabled={disabled}
            allowedMimeTypes={field.options?.allowedMimeTypes}
            allowedExtensions={field.options?.allowedExtensions}
            onChange={(next) => onChange(next)}
          />
        </div>
      );

    case 'signature':
      return (
        <div className="rounded-lg border border-[var(--border-default)] bg-white p-2.5 text-[#1f2937]">
          <SignaturePadField
            value={mediaVal}
            disabled={disabled}
            onChange={(next) => onChange(next)}
          />
        </div>
      );

    default:
      return (
        <input
          type="text"
          value={strVal}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          placeholder={field.options?.placeholder || `Enter ${field.label.toLowerCase()}...`}
          className={INPUT_BASE}
        />
      );
  }
}
