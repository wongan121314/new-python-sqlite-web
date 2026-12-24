/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  ChevronLeft,
  ChevronRight,
  Columns3,
  ExternalLink,
  FileText,
  Filter,
  Image as ImageIcon,
  Mail,
  Mic,
  PenLine,
  Phone,
  Plus,
  Search,
  SlidersHorizontal,
  Star,
  Video,
  X,
} from 'lucide-react';
import {
  CHOICE_DOT_COLORS,
  CellValue,
  FieldDef,
  FilterCondition,
  LibraryDef,
  RecordRow,
  SortRule,
  formatNumberDisplay,
  getChoicesForField,
  getTitleField,
  isIsoDateLike,
  isMediaAsset,
  isSafeHttpUrl,
  parseMultiValues,
  summarizeRecordTitle,
  uid,
} from '../types/database';
import { evaluateSafeFormula, formatDuration } from '../utils/safeFormula';
import { LibraryIcon } from './LibraryIcon';

export interface SharedViewProps {
  library: LibraryDef;
  records: RecordRow[];
  allLibraries: LibraryDef[];
  allRecords: Record<string, RecordRow[]>;
  activeRecordId: string | null;
  onSelectRecord: (row: RecordRow) => void;
  onNewRecord: (preset?: Record<string, CellValue>) => void;
  onUpdateRecordField: (rowId: string, fieldKey: string, value: CellValue) => void;
  onJumpToRecord?: (libraryId: string, recordId: string) => void;
}

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

export function resolveFieldDisplayValue(
  field: FieldDef,
  row: RecordRow,
  allLibraries: LibraryDef[],
  allRecords: Record<string, RecordRow[]>
): CellValue {
  if (field.type === 'formula') {
    const expr = field.options?.expression || '';
    if (!expr.trim()) return '';
    const res = evaluateSafeFormula(expr, row as Record<string, unknown>);
    if (res.error) return `#ERR`;
    if (typeof res.value === 'boolean') return res.value ? 1 : 0;
    return res.value ?? '';
  }
  const raw = row[field.key];
  if (field.type === 'relation' && raw && typeof raw === 'string') {
    const targetId = field.options?.targetLibraryId;
    if (!targetId) return raw;
    const targetLib = allLibraries.find((l) => l.id === targetId);
    const targetRows = allRecords[targetId] || [];
    const targetRow = targetRows.find((r) => r.__id === raw);
    if (targetLib && targetRow) {
      const displayKey = field.options?.displayField;
      if (displayKey && targetRow[displayKey] !== undefined && targetRow[displayKey] !== null && targetRow[displayKey] !== '') {
        return String(targetRow[displayKey]);
      }
      return summarizeRecordTitle(targetLib, targetRow);
    }
    return raw;
  }
  return raw ?? '';
}

function getChoiceDotColor(field: FieldDef, value: string): string {
  return (
    field.options?.choiceColors?.[value] ||
    CHOICE_DOT_COLORS[value] ||
    '#667085'
  );
}

function getStringForSearch(
  field: FieldDef,
  row: RecordRow,
  allLibraries: LibraryDef[],
  allRecords: Record<string, RecordRow[]>
): string {
  const val = resolveFieldDisplayValue(field, row, allLibraries, allRecords);
  if (val === null || val === undefined) return '';
  if (isMediaAsset(val)) return val.name || '';
  if (typeof val === 'object') return JSON.stringify(val);
  return String(val);
}

function applyFiltersAndSort(
  records: RecordRow[],
  library: LibraryDef,
  search: string,
  filters: FilterCondition[],
  sort: SortRule | null,
  allLibraries: LibraryDef[],
  allRecords: Record<string, RecordRow[]>
): RecordRow[] {
  const q = search.trim().toLowerCase();
  let list = records.filter((row) => {
    if (q) {
      const matched = library.fields.some((f) =>
        getStringForSearch(f, row, allLibraries, allRecords).toLowerCase().includes(q)
      );
      if (!matched) return false;
    }
    for (const flt of filters) {
      const field = library.fields.find((f) => f.key === flt.fieldKey);
      if (!field) continue;
      const textVal = getStringForSearch(field, row, allLibraries, allRecords);
      const raw = row[field.key];
      const empty = raw === null || raw === undefined || raw === '';
      if (flt.op === 'is_empty') {
        if (!empty) return false;
        continue;
      }
      if (flt.op === 'is_not_empty') {
        if (empty) return false;
        continue;
      }
      if (!flt.value.trim()) continue;
      const needle = flt.value.trim().toLowerCase();
      if (flt.op === 'contains') {
        if (!textVal.toLowerCase().includes(needle)) return false;
      } else if (flt.op === 'eq') {
        if (textVal.toLowerCase() !== needle) return false;
      } else if (flt.op === 'neq') {
        if (textVal.toLowerCase() === needle) return false;
      } else if (flt.op === 'gt') {
        const a = Number(raw);
        const b = Number(flt.value);
        if (Number.isFinite(a) && Number.isFinite(b)) {
          if (!(a > b)) return false;
        } else if (!(textVal > flt.value)) {
          return false;
        }
      } else if (flt.op === 'lt') {
        const a = Number(raw);
        const b = Number(flt.value);
        if (Number.isFinite(a) && Number.isFinite(b)) {
          if (!(a < b)) return false;
        } else if (!(textVal < flt.value)) {
          return false;
        }
      }
    }
    return true;
  });

  if (sort) {
    const field = library.fields.find((f) => f.key === sort.fieldKey);
    if (field) {
      list = [...list].sort((a, b) => {
        const va = resolveFieldDisplayValue(field, a, allLibraries, allRecords);
        const vb = resolveFieldDisplayValue(field, b, allLibraries, allRecords);
        const emptyA = va === null || va === undefined || va === '';
        const emptyB = vb === null || vb === undefined || vb === '';
        if (emptyA && emptyB) return 0;
        if (emptyA) return 1;
        if (emptyB) return -1;
        let cmp = 0;
        if (
          ['integer', 'real', 'range', 'rating', 'duration', 'checkbox', 'formula'].includes(
            field.type
          ) &&
          Number.isFinite(Number(va)) &&
          Number.isFinite(Number(vb))
        ) {
          cmp = Number(va) - Number(vb);
        } else {
          cmp = String(va).localeCompare(String(vb), undefined, {
            numeric: true,
            sensitivity: 'base',
          });
        }
        return sort.dir === 'asc' ? cmp : -cmp;
      });
    }
  }
  return list;
}

/* -------------------------------------------------------------------------- */
/* Compact Cell Renderer                                                      */
/* -------------------------------------------------------------------------- */

function CompactCell({
  field,
  row,
  allLibraries,
  allRecords,
  onJumpToRecord,
  isTitle,
}: {
  field: FieldDef;
  row: RecordRow;
  allLibraries: LibraryDef[];
  allRecords: Record<string, RecordRow[]>;
  onJumpToRecord?: (libraryId: string, recordId: string) => void;
  isTitle?: boolean;
}) {
  const raw = row[field.key];
  const display = resolveFieldDisplayValue(field, row, allLibraries, allRecords);

  if (field.type === 'formula') {
    if (display === '' || display === null || display === undefined) {
      return <span className="text-[var(--text-faint)]">—</span>;
    }
    const isErr = display === '#ERR';
    return (
      <span
        className={`font-mono text-[12.5px] tabular-nums ${
          isErr ? 'text-[var(--danger)]' : 'text-[var(--text-primary)] font-medium'
        }`}
      >
        {typeof display === 'number' ? formatNumberDisplay(display, field.options) : String(display)}
      </span>
    );
  }

  if (raw === null || raw === undefined || raw === '') {
    return <span className="text-[var(--text-faint)]">—</span>;
  }

  if (field.type === 'checkbox') {
    const checked = Number(raw) === 1 || raw === '1' || raw === 'true';
    return checked ? (
      <span className="inline-flex items-center gap-1 text-[var(--success)] font-medium text-[12.5px]">
        <Check className="w-3.5 h-3.5" /> Yes
      </span>
    ) : (
      <span className="text-[var(--text-muted)] text-[12.5px]">No</span>
    );
  }

  if (field.type === 'select') {
    const text = String(raw);
    const dot = getChoiceDotColor(field, text);
    return (
      <span className="inline-flex items-center gap-2 text-[13px] text-[var(--text-primary)] whitespace-nowrap">
        <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: dot }} />
        <span className="truncate">{text}</span>
      </span>
    );
  }

  if (field.type === 'multiselect') {
    const items = parseMultiValues(raw);
    if (items.length === 0) return <span className="text-[var(--text-faint)]">—</span>;
    return (
      <span className="text-[12.5px] text-[var(--text-secondary)] truncate block max-w-[240px]">
        {items.join(' · ')}
      </span>
    );
  }

  if (field.type === 'range') {
    const min = field.options?.min ?? 0;
    const max = field.options?.max ?? 100;
    const unit = field.options?.unit ?? '';
    const num = Number(raw);
    const pct = Number.isFinite(num) && max > min ? Math.max(0, Math.min(100, ((num - min) / (max - min)) * 100)) : 0;
    return (
      <div className="flex items-center gap-2.5 min-w-[120px] max-w-[160px]">
        <div className="flex-1 h-1.5 rounded-full bg-[var(--bg-subtle)] overflow-hidden">
          <div
            className="h-full rounded-full bg-[var(--accent)] transition-all"
            style={{ width: `${pct}%` }}
          />
        </div>
        <span className="font-mono text-[12px] tabular-nums text-[var(--text-primary)] w-11 text-right shrink-0">
          {Number.isFinite(num) ? `${num}${unit}` : String(raw)}
        </span>
      </div>
    );
  }

  if (field.type === 'rating') {
    const num = Math.max(0, Math.round(Number(raw) || 0));
    const max = field.options?.max ?? 5;
    return (
      <span className="inline-flex items-center gap-0.5 text-[12.5px]" title={`${num} / ${max}`}>
        {Array.from({ length: Math.min(max, 5) }).map((_, i) => (
          <Star
            key={i}
            className={`w-3.5 h-3.5 ${
              i < num ? 'fill-amber-400 text-amber-400' : 'text-[var(--border-strong)]'
            }`}
          />
        ))}
        {max > 5 && (
          <span className="ml-1 font-mono text-[11.5px] tabular-nums text-[var(--text-muted)]">
            {num}/{max}
          </span>
        )}
      </span>
    );
  }

  if (field.type === 'duration') {
    return (
      <span className="font-mono text-[12.5px] tabular-nums text-[var(--text-primary)]">
        {formatDuration(raw as string | number)}
      </span>
    );
  }

  if (field.type === 'integer' || field.type === 'real') {
    return (
      <span className="font-mono text-[12.5px] tabular-nums text-[var(--text-primary)]">
        {formatNumberDisplay(raw, field.options)}
      </span>
    );
  }

  if (field.type === 'color') {
    const hex = String(raw);
    return (
      <span className="inline-flex items-center gap-2 font-mono text-[12px] text-[var(--text-secondary)]">
        <span
          className="w-3.5 h-3.5 rounded-[4px] border border-[var(--border-default)] shrink-0"
          style={{ backgroundColor: /^#[0-9a-fA-F]{3,8}$/.test(hex) ? hex : '#ccc' }}
        />
        {hex}
      </span>
    );
  }

  if (field.type === 'email') {
    const email = String(raw).trim();
    return (
      <a
        href={`mailto:${encodeURIComponent(email)}`}
        onClick={(e) => e.stopPropagation()}
        className="inline-flex items-center gap-1.5 text-[var(--accent)] hover:underline truncate max-w-[220px]"
      >
        <Mail className="w-3.5 h-3.5 shrink-0 opacity-75" />
        <span className="truncate">{email}</span>
      </a>
    );
  }

  if (field.type === 'tel') {
    const tel = String(raw).trim();
    const cleaned = tel.replace(/[^\d+]/g, '');
    return (
      <a
        href={`tel:${cleaned}`}
        onClick={(e) => e.stopPropagation()}
        className="inline-flex items-center gap-1.5 font-mono text-[12.5px] text-[var(--accent)] hover:underline whitespace-nowrap"
      >
        <Phone className="w-3.5 h-3.5 shrink-0 opacity-75" />
        <span>{tel}</span>
      </a>
    );
  }

  if (field.type === 'url') {
    const href = String(raw).trim();
    if (isSafeHttpUrl(href)) {
      const label = href.replace(/^https?:\/\//i, '').replace(/\/$/, '');
      return (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          className="inline-flex items-center gap-1.5 text-[var(--accent)] hover:underline truncate max-w-[220px]"
        >
          <ExternalLink className="w-3.5 h-3.5 shrink-0 opacity-75" />
          <span className="truncate">{label}</span>
        </a>
      );
    }
    return <span className="truncate max-w-[200px] block">{href}</span>;
  }

  if (field.type === 'relation') {
    const targetId = field.options?.targetLibraryId;
    const label = String(display || raw);
    if (targetId && typeof raw === 'string' && onJumpToRecord) {
      return (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onJumpToRecord(targetId, raw);
          }}
          className="text-left text-[13px] font-medium text-[var(--accent)] hover:underline truncate max-w-[200px]"
        >
          {label}
        </button>
      );
    }
    return <span className="truncate max-w-[200px] block font-medium text-[var(--text-primary)]">{label}</span>;
  }

  if (isMediaAsset(raw)) {
    const Icon =
      field.type === 'camera'
        ? ImageIcon
        : field.type === 'audio'
        ? Mic
        : field.type === 'video'
        ? Video
        : field.type === 'signature'
        ? PenLine
        : FileText;
    return (
      <span className="inline-flex items-center gap-1.5 text-[12.5px] text-[var(--text-secondary)] truncate max-w-[180px]">
        {field.type === 'camera' && raw.dataUrl ? (
          <img
            src={raw.dataUrl}
            alt={raw.name}
            className="w-6 h-6 rounded object-cover border border-[var(--border-default)] shrink-0"
          />
        ) : (
          <Icon className="w-3.5 h-3.5 shrink-0 text-[var(--text-muted)]" />
        )}
        <span className="truncate">{raw.name || 'Attached'}</span>
      </span>
    );
  }

  if (typeof raw === 'object' && '__blob__' in raw) {
    return (
      <span className="font-mono text-[12px] text-[var(--text-muted)]">
        BLOB ({raw.bytes} B)
      </span>
    );
  }

  if (field.type === 'date' || field.type === 'datetime' || field.type === 'time') {
    return (
      <span className="font-mono text-[12.5px] tabular-nums text-[var(--text-secondary)] whitespace-nowrap">
        {String(raw)}
      </span>
    );
  }

  if (field.type === 'location' && typeof raw === 'string' && raw.startsWith('{')) {
    try {
      const p = JSON.parse(raw) as { latitude?: number; longitude?: number };
      if (p.latitude !== undefined && p.longitude !== undefined) {
        return (
          <span className="font-mono text-[12px] tabular-nums text-[var(--text-secondary)] whitespace-nowrap">
            {Number(p.latitude).toFixed(4)}, {Number(p.longitude).toFixed(4)}
          </span>
        );
      }
    } catch {
      // fall through
    }
  }

  return (
    <span
      className={`block truncate max-w-[260px] ${
        isTitle ? 'font-semibold text-[var(--text-primary)]' : 'text-[var(--text-primary)]'
      }`}
    >
      {String(raw)}
    </span>
  );
}

/* -------------------------------------------------------------------------- */
/* Shared Toolbar for Table / Kanban / Gallery                                */
/* -------------------------------------------------------------------------- */

function ViewToolbar({
  library,
  search,
  onSearchChange,
  filters,
  onFiltersChange,
  totalCount,
  filteredCount,
  showColumnButton,
  visibleCols,
  onToggleCol,
  onResetCols,
  rightSlot,
}: {
  library: LibraryDef;
  search: string;
  onSearchChange: (v: string) => void;
  filters: FilterCondition[];
  onFiltersChange: (next: FilterCondition[]) => void;
  totalCount: number;
  filteredCount: number;
  showColumnButton?: boolean;
  visibleCols?: Set<string>;
  onToggleCol?: (key: string) => void;
  onResetCols?: () => void;
  rightSlot?: React.ReactNode;
}) {
  const [filterOpen, setFilterOpen] = useState(false);
  const [colOpen, setColOpen] = useState(false);

  const addFilter = () => {
    const first = library.fields[0];
    if (!first) return;
    onFiltersChange([
      ...filters,
      { id: uid('flt'), fieldKey: first.key, op: 'contains', value: '' },
    ]);
    setFilterOpen(true);
  };

  return (
    <div className="px-4 sm:px-6 py-2.5 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] flex flex-col gap-2.5 shrink-0">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[160px] w-full sm:w-auto sm:max-w-[340px]">
          <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-faint)] pointer-events-none" />
          <input
            type="search"
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder={`Search ${library.name.toLowerCase()}...`}
            className="w-full h-9 sm:h-8 pl-8 pr-3 rounded-lg bg-[var(--bg-subtle)] border border-transparent focus:border-[var(--accent)] focus:bg-[var(--bg-surface)] text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-faint)] outline-none transition-colors"
          />
        </div>

        <button
          type="button"
          onClick={() => setFilterOpen((o) => !o)}
          className={`h-8 px-2.5 rounded-lg text-[12.5px] font-medium inline-flex items-center gap-1.5 border transition-colors ${
            filters.length > 0 || filterOpen
              ? 'border-[var(--accent)] text-[var(--accent)] bg-[var(--accent-soft)]'
              : 'border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
          }`}
        >
          <Filter className="w-3.5 h-3.5" />
          <span>Filter</span>
          {filters.length > 0 && (
            <span className="font-mono text-[11px] tabular-nums">{filters.length}</span>
          )}
        </button>

        {showColumnButton && visibleCols && onToggleCol && onResetCols && (
          <div className="relative">
            <button
              type="button"
              onClick={() => setColOpen((o) => !o)}
              className={`h-8 px-2.5 rounded-lg text-[12.5px] font-medium inline-flex items-center gap-1.5 border transition-colors ${
                colOpen
                  ? 'border-[var(--accent)] text-[var(--accent)] bg-[var(--accent-soft)]'
                  : 'border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
              }`}
            >
              <Columns3 className="w-3.5 h-3.5" />
              <span>Columns</span>
            </button>
            {colOpen && (
              <>
                <div className="fixed inset-0 z-20" onClick={() => setColOpen(false)} />
                <div className="absolute left-0 top-9 z-30 w-60 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-default)] shadow-lg p-2">
                  <div className="flex items-center justify-between px-2 py-1.5 border-b border-[var(--border-subtle)] mb-1">
                    <span className="text-[11.5px] font-semibold text-[var(--text-secondary)]">
                      Visible columns
                    </span>
                    <button
                      type="button"
                      onClick={onResetCols}
                      className="text-[11.5px] text-[var(--accent)] hover:underline"
                    >
                      Reset
                    </button>
                  </div>
                  <div className="max-h-64 overflow-y-auto space-y-0.5">
                    {library.fields.map((f) => {
                      const on = visibleCols.has(f.key);
                      return (
                        <button
                          key={f.id}
                          type="button"
                          onClick={() => onToggleCol(f.key)}
                          className="w-full flex items-center gap-2 px-2 py-1.5 rounded-md text-[12.5px] text-left hover:bg-[var(--bg-hover)] text-[var(--text-primary)]"
                        >
                          <span
                            className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 ${
                              on
                                ? 'bg-[var(--accent)] border-[var(--accent)] text-white'
                                : 'border-[var(--border-strong)] bg-transparent'
                            }`}
                          >
                            {on && <Check className="w-3 h-3" />}
                          </span>
                          <span className="truncate">{f.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </>
            )}
          </div>
        )}

        {rightSlot}

        <div className="ml-auto text-[12px] font-mono tabular-nums text-[var(--text-muted)]">
          {filteredCount === totalCount
            ? `${totalCount} ${totalCount === 1 ? 'record' : 'records'}`
            : `${filteredCount} of ${totalCount} records`}
        </div>
      </div>

      {filterOpen && (
        <div className="pt-2 border-t border-[var(--border-subtle)] flex flex-col gap-2">
          {filters.length === 0 ? (
            <div className="flex items-center gap-2 text-[12.5px] text-[var(--text-muted)]">
              <span>No active filters.</span>
              <button
                type="button"
                onClick={addFilter}
                className="text-[var(--accent)] font-medium hover:underline"
              >
                + Add condition
              </button>
            </div>
          ) : (
            <>
              {filters.map((flt) => (
                <div key={flt.id} className="flex flex-wrap items-center gap-2">
                  <select
                    value={flt.fieldKey}
                    onChange={(e) =>
                      onFiltersChange(
                        filters.map((x) =>
                          x.id === flt.id ? { ...x, fieldKey: e.target.value } : x
                        )
                      )
                    }
                    className="h-8 px-2.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] text-[12.5px] text-[var(--text-primary)]"
                  >
                    {library.fields.map((f) => (
                      <option key={f.id} value={f.key}>
                        {f.label}
                      </option>
                    ))}
                  </select>
                  <select
                    value={flt.op}
                    onChange={(e) =>
                      onFiltersChange(
                        filters.map((x) =>
                          x.id === flt.id
                            ? { ...x, op: e.target.value as FilterCondition['op'] }
                            : x
                        )
                      )
                    }
                    className="h-8 px-2.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] text-[12.5px] text-[var(--text-primary)]"
                  >
                    <option value="contains">contains</option>
                    <option value="eq">equals</option>
                    <option value="neq">not equal</option>
                    <option value="gt">greater than</option>
                    <option value="lt">less than</option>
                    <option value="is_empty">is empty</option>
                    <option value="is_not_empty">is not empty</option>
                  </select>
                  {flt.op !== 'is_empty' && flt.op !== 'is_not_empty' && (
                    <input
                      type="text"
                      value={flt.value}
                      onChange={(e) =>
                        onFiltersChange(
                          filters.map((x) =>
                            x.id === flt.id ? { ...x, value: e.target.value } : x
                          )
                        )
                      }
                      placeholder="Value..."
                      className="h-8 px-2.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] text-[12.5px] text-[var(--text-primary)] min-w-[140px]"
                    />
                  )}
                  <button
                    type="button"
                    onClick={() => onFiltersChange(filters.filter((x) => x.id !== flt.id))}
                    className="p-1.5 rounded-md text-[var(--text-muted)] hover:text-[var(--danger)] hover:bg-[var(--bg-hover)]"
                    aria-label="Remove filter"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
              <div className="flex items-center gap-3 text-[12px]">
                <button
                  type="button"
                  onClick={addFilter}
                  className="text-[var(--accent)] font-medium hover:underline"
                >
                  + Add condition
                </button>
                <button
                  type="button"
                  onClick={() => onFiltersChange([])}
                  className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                >
                  Clear all
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 1. TABLE VIEW (High-density grid + summary totals row)                     */
/* -------------------------------------------------------------------------- */

export function LibraryTableView({
  library,
  records,
  allLibraries,
  allRecords,
  activeRecordId,
  onSelectRecord,
  onNewRecord,
  onJumpToRecord,
}: SharedViewProps) {
  const [search, setSearch] = useState('');
  const [filters, setFilters] = useState<FilterCondition[]>([]);
  const [sort, setSort] = useState<SortRule | null>(null);
  const [customHidden, setCustomHidden] = useState<Record<string, boolean>>({});

  const visibleColsSet = useMemo(() => {
    const s = new Set<string>();
    library.fields.forEach((f, idx) => {
      if (customHidden[f.key] !== undefined) {
        if (!customHidden[f.key]) s.add(f.key);
      } else if (f.showInTable !== false && (f.showInTable === true || idx < 7)) {
        s.add(f.key);
      }
    });
    if (s.size === 0 && library.fields[0]) s.add(library.fields[0].key);
    return s;
  }, [library.fields, customHidden]);

  const visibleFields = useMemo(
    () => library.fields.filter((f) => visibleColsSet.has(f.key)),
    [library.fields, visibleColsSet]
  );

  const titleField = useMemo(() => getTitleField(library), [library]);

  const filtered = useMemo(
    () => applyFiltersAndSort(records, library, search, filters, sort, allLibraries, allRecords),
    [records, library, search, filters, sort, allLibraries, allRecords]
  );

  const toggleSort = (fieldKey: string) => {
    setSort((prev) => {
      if (!prev || prev.fieldKey !== fieldKey) return { fieldKey, dir: 'asc' };
      if (prev.dir === 'asc') return { fieldKey, dir: 'desc' };
      return null;
    });
  };

  const toggleCol = (key: string) => {
    setCustomHidden((prev) => {
      const currentlyVisible = visibleColsSet.has(key);
      if (currentlyVisible && visibleColsSet.size <= 1) return prev;
      return { ...prev, [key]: currentlyVisible };
    });
  };

  const computeColumnSummary = (field: FieldDef): string | null => {
    if (filtered.length === 0) return null;
    if (['integer', 'real', 'formula'].includes(field.type)) {
      const nums = filtered
        .map((r) => Number(resolveFieldDisplayValue(field, r, allLibraries, allRecords)))
        .filter((n) => Number.isFinite(n));
      if (nums.length === 0) return null;
      const sum = nums.reduce((a, b) => a + b, 0);
      return `Σ ${formatNumberDisplay(sum, field.options)}`;
    }
    if (field.type === 'range' || field.type === 'rating') {
      const nums = filtered.map((r) => Number(r[field.key])).filter((n) => Number.isFinite(n));
      if (nums.length === 0) return null;
      const avg = nums.reduce((a, b) => a + b, 0) / nums.length;
      const unit = field.options?.unit ?? '';
      return `Ø ${avg.toFixed(1)}${unit}`;
    }
    if (field.type === 'duration') {
      const nums = filtered.map((r) => Number(r[field.key])).filter((n) => Number.isFinite(n));
      if (nums.length === 0) return null;
      const sum = nums.reduce((a, b) => a + b, 0);
      return `Σ ${formatDuration(sum)}`;
    }
    if (field.type === 'checkbox') {
      const yes = filtered.filter((r) => Number(r[field.key]) === 1 || r[field.key] === 'true').length;
      return `${yes} Yes`;
    }
    return null;
  };

  return (
    <div className="flex flex-col h-full min-h-0">
      <ViewToolbar
        library={library}
        search={search}
        onSearchChange={setSearch}
        filters={filters}
        onFiltersChange={setFilters}
        totalCount={records.length}
        filteredCount={filtered.length}
        showColumnButton
        visibleCols={visibleColsSet}
        onToggleCol={toggleCol}
        onResetCols={() => setCustomHidden({})}
      />

      <div className="flex-1 overflow-auto min-h-0 bg-[var(--bg-canvas)]">
        <table className="w-full border-collapse text-[13px] min-w-[640px]">
          <thead className="sticky top-0 z-10 bg-[var(--bg-subtle)] border-b border-[var(--border-default)]">
            <tr>
              <th className="w-11 px-3 py-2.5 text-right text-[11px] font-mono font-medium text-[var(--text-faint)] select-none">
                #
              </th>
              {visibleFields.map((field) => {
                const active = sort?.fieldKey === field.key;
                const isNum = ['integer', 'real', 'duration', 'formula'].includes(field.type);
                return (
                  <th
                    key={field.id}
                    className={`px-3.5 py-2.5 font-semibold text-[12px] text-[var(--text-secondary)] whitespace-nowrap select-none border-l border-[var(--border-subtle)] ${
                      isNum ? 'text-right' : 'text-left'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => toggleSort(field.key)}
                      className={`inline-flex items-center gap-1.5 hover:text-[var(--text-primary)] transition-colors ${
                        isNum ? 'flex-row-reverse' : ''
                      }`}
                    >
                      <span>{field.label}</span>
                      {active ? (
                        sort.dir === 'asc' ? (
                          <ArrowUp className="w-3 h-3 text-[var(--accent)]" />
                        ) : (
                          <ArrowDown className="w-3 h-3 text-[var(--accent)]" />
                        )
                      ) : (
                        <ArrowUpDown className="w-3 h-3 opacity-30" />
                      )}
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>

          <tbody className="divide-y divide-[var(--border-subtle)] bg-[var(--bg-surface)]">
            {filtered.length === 0 ? (
              <tr>
                <td
                  colSpan={visibleFields.length + 1}
                  className="py-16 px-6 text-center text-[var(--text-muted)]"
                >
                  <p className="text-[14px] font-medium text-[var(--text-primary)] mb-1">
                    {records.length === 0 ? `No ${library.name.toLowerCase()} yet` : 'No matching records'}
                  </p>
                  <p className="text-[13px] mb-4">
                    {records.length === 0
                      ? `Create your first ${library.singularName.toLowerCase()} to start building this library.`
                      : 'Try clearing your search or filter conditions.'}
                  </p>
                  {records.length === 0 && (
                    <button
                      type="button"
                      onClick={() => onNewRecord()}
                      className="h-9 px-4 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[13px] font-medium inline-flex items-center gap-1.5"
                    >
                      <Plus className="w-4 h-4" />
                      New {library.singularName}
                    </button>
                  )}
                </td>
              </tr>
            ) : (
              filtered.map((row, idx) => {
                const selected = row.__id === activeRecordId;
                return (
                  <tr
                    key={row.__id}
                    onClick={() => onSelectRecord(row)}
                    className={`cursor-pointer transition-colors ${
                      selected
                        ? 'bg-[var(--accent-soft)]'
                        : 'hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    <td className="px-3 py-2.5 text-right font-mono text-[11.5px] tabular-nums text-[var(--text-faint)]">
                      {idx + 1}
                    </td>
                    {visibleFields.map((field) => {
                      const isNum = ['integer', 'real', 'duration', 'formula'].includes(field.type);
                      return (
                        <td
                          key={field.id}
                          className={`px-3.5 py-2.5 border-l border-[var(--border-subtle)] ${
                            isNum ? 'text-right' : 'text-left'
                          }`}
                        >
                          <CompactCell
                            field={field}
                            row={row}
                            allLibraries={allLibraries}
                            allRecords={allRecords}
                            onJumpToRecord={onJumpToRecord}
                            isTitle={field.key === titleField?.key}
                          />
                        </td>
                      );
                    })}
                  </tr>
                );
              })
            )}
          </tbody>

          {/* Ninox-style summary totals row */}
          {filtered.length > 0 && (
            <tfoot className="sticky bottom-0 z-10 bg-[var(--bg-subtle)] border-t border-[var(--border-default)]">
              <tr>
                <td className="px-3 py-2 text-right font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                  {filtered.length}
                </td>
                {visibleFields.map((field) => {
                  const summary = computeColumnSummary(field);
                  const isNum = ['integer', 'real', 'duration', 'formula'].includes(field.type);
                  return (
                    <td
                      key={field.id}
                      className={`px-3.5 py-2 font-mono text-[11.5px] tabular-nums text-[var(--text-secondary)] border-l border-[var(--border-subtle)] ${
                        isNum ? 'text-right' : 'text-left'
                      }`}
                    >
                      {summary || ''}
                    </td>
                  );
                })}
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 2. KANBAN BOARD VIEW                                                       */
/* -------------------------------------------------------------------------- */

export function LibraryKanbanView({
  library,
  records,
  allLibraries,
  allRecords,
  activeRecordId,
  onSelectRecord,
  onNewRecord,
  onUpdateRecordField,
}: SharedViewProps) {
  const [search, setSearch] = useState('');
  const [filters, setFilters] = useState<FilterCondition[]>([]);
  const [dragRowId, setDragRowId] = useState<string | null>(null);
  const [dragOverCol, setDragOverCol] = useState<string | null>(null);

  const selectFields = useMemo(
    () => library.fields.filter((f) => f.type === 'select'),
    [library.fields]
  );

  const [selectedGroupKey, setSelectedGroupKey] = useState<string>(
    library.kanbanFieldKey || selectFields[0]?.key || ''
  );

  const groupField =
    selectFields.find((f) => f.key === selectedGroupKey) ||
    selectFields.find((f) => f.key === library.kanbanFieldKey) ||
    selectFields[0];

  const filtered = useMemo(
    () => applyFiltersAndSort(records, library, search, filters, null, allLibraries, allRecords),
    [records, library, search, filters, allLibraries, allRecords]
  );

  const titleField = getTitleField(library);
  const cardFields = useMemo(
    () =>
      library.fields
        .filter((f) => f.key !== titleField?.key && f.key !== groupField?.key && f.showInCard !== false)
        .slice(0, 4),
    [library.fields, titleField, groupField]
  );

  if (!groupField) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-10 text-center">
        <SlidersHorizontal className="w-9 h-9 text-[var(--text-faint)] mb-3" />
        <p className="text-[15px] font-semibold text-[var(--text-primary)] mb-1">
          No Single Choice field for Board grouping
        </p>
        <p className="text-[13px] text-[var(--text-muted)] max-w-sm">
          Open Design Mode to add a Single Choice field (such as Status or Stage) to organize records into Kanban columns.
        </p>
      </div>
    );
  }

  const choices = getChoicesForField(groupField);
  const columns = [...choices];
  const hasUncategorized = filtered.some((r) => {
    const v = String(r[groupField.key] ?? '').trim();
    return !v || !choices.includes(v);
  });
  if (hasUncategorized) columns.push('__none__');

  return (
    <div className="flex flex-col h-full min-h-0">
      <ViewToolbar
        library={library}
        search={search}
        onSearchChange={setSearch}
        filters={filters}
        onFiltersChange={setFilters}
        totalCount={records.length}
        filteredCount={filtered.length}
        rightSlot={
          selectFields.length > 1 ? (
            <select
              value={groupField.key}
              onChange={(e) => setSelectedGroupKey(e.target.value)}
              className="h-8 px-2.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] text-[12.5px] text-[var(--text-primary)]"
              aria-label="Group board by field"
            >
              {selectFields.map((f) => (
                <option key={f.id} value={f.key}>
                  Group by: {f.label}
                </option>
              ))}
            </select>
          ) : null
        }
      />

      <div className="flex-1 overflow-x-auto overflow-y-hidden p-4 sm:p-6 bg-[var(--bg-canvas)]">
        <div className="flex gap-4 h-full min-w-max">
          {columns.map((colKey) => {
            const isNone = colKey === '__none__';
            const label = isNone ? 'Unassigned' : colKey;
            const dot = isNone ? '#98a2b3' : getChoiceDotColor(groupField, colKey);
            const colRows = filtered.filter((r) => {
              const v = String(r[groupField.key] ?? '').trim();
              if (isNone) return !v || !choices.includes(v);
              return v === colKey;
            });
            const isDropTarget = dragOverCol === colKey;

            return (
              <div
                key={colKey}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOverCol(colKey);
                }}
                onDragLeave={() => {
                  if (dragOverCol === colKey) setDragOverCol(null);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOverCol(null);
                  const id = e.dataTransfer.getData('text/plain') || dragRowId;
                  if (id) {
                    onUpdateRecordField(id, groupField.key, isNone ? '' : colKey);
                  }
                  setDragRowId(null);
                }}
                className={`w-[82vw] max-w-[292px] sm:w-[292px] flex flex-col rounded-xl bg-[var(--bg-subtle)] border transition-colors max-h-full ${
                  isDropTarget ? 'border-[var(--accent)] ring-2 ring-[var(--accent-soft)]' : 'border-[var(--border-subtle)]'
                }`}
              >
                <div className="px-3.5 py-3 flex items-center gap-2 shrink-0">
                  <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: dot }} />
                  <span className="text-[13px] font-semibold text-[var(--text-primary)] truncate">
                    {label}
                  </span>
                  <span className="font-mono text-[11.5px] tabular-nums text-[var(--text-muted)] ml-auto">
                    {colRows.length}
                  </span>
                </div>

                <div className="flex-1 overflow-y-auto px-2.5 pb-2 space-y-2.5 min-h-[100px]">
                  {colRows.map((row) => {
                    const selected = row.__id === activeRecordId;
                    return (
                      <div
                        key={row.__id}
                        draggable
                        onDragStart={(e) => {
                          setDragRowId(row.__id);
                          e.dataTransfer.setData('text/plain', row.__id);
                        }}
                        onDragEnd={() => {
                          setDragRowId(null);
                          setDragOverCol(null);
                        }}
                        onClick={() => onSelectRecord(row)}
                        className={`group rounded-lg bg-[var(--bg-surface)] border p-3.5 cursor-pointer transition-all ${
                          selected
                            ? 'border-[var(--accent)] ring-1 ring-[var(--accent)]'
                            : 'border-[var(--border-default)] hover:border-[var(--border-strong)] hover:shadow-sm'
                        }`}
                      >
                        <div className="text-[13.5px] font-semibold text-[var(--text-primary)] leading-snug mb-2">
                          {summarizeRecordTitle(library, row)}
                        </div>

                        <div className="space-y-1.5">
                          {cardFields.map((field) => {
                            const raw = row[field.key];
                            if (raw === null || raw === undefined || raw === '') return null;
                            return (
                              <div key={field.id} className="flex items-center justify-between gap-2 text-[12px]">
                                <span className="text-[var(--text-muted)] shrink-0">{field.label}</span>
                                <div className="min-w-0 truncate text-right">
                                  <CompactCell
                                    field={field}
                                    row={row}
                                    allLibraries={allLibraries}
                                    allRecords={allRecords}
                                  />
                                </div>
                              </div>
                            );
                          })}
                        </div>

                        {/* Accessible quick-move selector on hover/focus */}
                        <div
                          className="mt-2.5 pt-2 border-t border-[var(--border-subtle)] flex items-center justify-between"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <span className="text-[11px] font-mono text-[var(--text-faint)]">
                            {row.__id.slice(-5)}
                          </span>
                          <select
                            value={isNone ? '' : colKey}
                            onChange={(e) =>
                              onUpdateRecordField(row.__id, groupField.key, e.target.value)
                            }
                            aria-label={`Move ${summarizeRecordTitle(library, row)} to`}
                            className="text-[11.5px] text-[var(--text-secondary)] bg-transparent hover:bg-[var(--bg-subtle)] rounded px-1.5 py-0.5 cursor-pointer outline-none"
                          >
                            <option value="">Unassigned</option>
                            {choices.map((c) => (
                              <option key={c} value={c}>
                                {c}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="p-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => onNewRecord(isNone ? {} : { [groupField.key]: colKey })}
                    className="w-full h-8 rounded-lg text-[12.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] inline-flex items-center justify-center gap-1.5 transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Add {library.singularName}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 3. GALLERY / CARDS VIEW (Memento-style entry cards)                        */
/* -------------------------------------------------------------------------- */

export function LibraryGalleryView({
  library,
  records,
  allLibraries,
  allRecords,
  activeRecordId,
  onSelectRecord,
  onNewRecord,
  onJumpToRecord,
}: SharedViewProps) {
  const [search, setSearch] = useState('');
  const [filters, setFilters] = useState<FilterCondition[]>([]);

  const filtered = useMemo(
    () => applyFiltersAndSort(records, library, search, filters, null, allLibraries, allRecords),
    [records, library, search, filters, allLibraries, allRecords]
  );

  const titleField = getTitleField(library);
  const imageField = library.fields.find((f) => f.type === 'camera');
  const subtitleField = library.fields.find(
    (f) => f.key !== titleField?.key && (f.type === 'select' || f.type === 'relation')
  );
  const bodyFields = library.fields
    .filter(
      (f) =>
        f.key !== titleField?.key &&
        f.key !== imageField?.key &&
        f.key !== subtitleField?.key &&
        f.showInCard !== false
    )
    .slice(0, 5);

  return (
    <div className="flex flex-col h-full min-h-0">
      <ViewToolbar
        library={library}
        search={search}
        onSearchChange={setSearch}
        filters={filters}
        onFiltersChange={setFilters}
        totalCount={records.length}
        filteredCount={filtered.length}
      />

      <div className="flex-1 overflow-auto p-4 sm:p-6 bg-[var(--bg-canvas)]">
        {filtered.length === 0 ? (
          <div className="py-16 text-center">
            <p className="text-[14px] font-medium text-[var(--text-primary)] mb-1">
              {records.length === 0 ? `No ${library.name.toLowerCase()} yet` : 'No matching records'}
            </p>
            <button
              type="button"
              onClick={() => onNewRecord()}
              className="mt-3 h-9 px-4 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[13px] font-medium inline-flex items-center gap-1.5"
            >
              <Plus className="w-4 h-4" />
              New {library.singularName}
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
            {filtered.map((row) => {
              const selected = row.__id === activeRecordId;
              const imgAsset = imageField ? row[imageField.key] : undefined;
              const hasPhoto = isMediaAsset(imgAsset) && !!imgAsset.dataUrl;
              const title = summarizeRecordTitle(library, row);
              const initial = title.trim().charAt(0).toUpperCase() || '•';

              return (
                <div
                  key={row.__id}
                  onClick={() => onSelectRecord(row)}
                  className={`rounded-xl bg-[var(--bg-surface)] border overflow-hidden cursor-pointer transition-all flex flex-col ${
                    selected
                      ? 'border-[var(--accent)] ring-1 ring-[var(--accent)]'
                      : 'border-[var(--border-default)] hover:border-[var(--border-strong)] hover:shadow-md'
                  }`}
                >
                  {hasPhoto && isMediaAsset(imgAsset) && (
                    <div className="h-36 w-full bg-[var(--bg-subtle)] overflow-hidden border-b border-[var(--border-subtle)]">
                      <img
                        src={imgAsset.dataUrl}
                        alt={title}
                        className="w-full h-full object-cover"
                      />
                    </div>
                  )}

                  <div className="p-4 flex-1 flex flex-col">
                    <div className="flex items-start gap-3 mb-3">
                      {!hasPhoto && (
                        <div
                          className="w-9 h-9 rounded-lg flex items-center justify-center text-white text-[14px] font-bold shrink-0"
                          style={{ backgroundColor: library.color }}
                        >
                          {initial}
                        </div>
                      )}
                      <div className="min-w-0 flex-1">
                        <h3 className="text-[14.5px] font-semibold text-[var(--text-primary)] leading-snug truncate">
                          {title}
                        </h3>
                        {subtitleField && row[subtitleField.key] ? (
                          <div className="mt-0.5 text-[12px]">
                            <CompactCell
                              field={subtitleField}
                              row={row}
                              allLibraries={allLibraries}
                              allRecords={allRecords}
                              onJumpToRecord={onJumpToRecord}
                            />
                          </div>
                        ) : (
                          <p className="text-[11.5px] font-mono text-[var(--text-faint)] mt-0.5">
                            {library.singularName}
                          </p>
                        )}
                      </div>
                    </div>

                    <dl className="space-y-2 mt-auto pt-3 border-t border-[var(--border-subtle)] text-[12.5px]">
                      {bodyFields.map((field) => {
                        const raw = row[field.key];
                        if (field.type !== 'formula' && (raw === null || raw === undefined || raw === '')) {
                          return null;
                        }
                        return (
                          <div key={field.id} className="flex items-center justify-between gap-3">
                            <dt className="text-[var(--text-muted)] shrink-0">{field.label}</dt>
                            <dd className="min-w-0 truncate text-right">
                              <CompactCell
                                field={field}
                                row={row}
                                allLibraries={allLibraries}
                                allRecords={allRecords}
                                onJumpToRecord={onJumpToRecord}
                              />
                            </dd>
                          </div>
                        );
                      })}
                    </dl>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 4. CALENDAR VIEW (Per-library AND global workspace calendar)               */
/* -------------------------------------------------------------------------- */

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

function toDateKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}`;
}

export function CalendarView({
  mode,
  library,
  allLibraries,
  allRecords,
  onOpenRecord,
  onNewRecordForDate,
}: {
  mode: 'library' | 'global';
  library?: LibraryDef;
  allLibraries: LibraryDef[];
  allRecords: Record<string, RecordRow[]>;
  onOpenRecord: (libraryId: string, row: RecordRow) => void;
  onNewRecordForDate?: (libraryId: string, fieldKey: string, isoDate: string) => void;
}) {
  const today = useMemo(() => new Date(), []);
  const [cursor, setCursor] = useState(() => new Date(today.getFullYear(), today.getMonth(), 1));

  const dateFields = useMemo(
    () =>
      library
        ? library.fields.filter((f) => f.type === 'date' || f.type === 'datetime')
        : [],
    [library]
  );

  const [selectedFieldKey, setSelectedFieldKey] = useState<string>(
    library?.calendarFieldKey || dateFields[0]?.key || ''
  );

  const activeDateField =
    dateFields.find((f) => f.key === selectedFieldKey) ||
    dateFields.find((f) => f.key === library?.calendarFieldKey) ||
    dateFields[0];

  const eventsByDate = useMemo(() => {
    const map: Record<
      string,
      Array<{ library: LibraryDef; row: RecordRow; fieldKey: string; label: string }>
    > = {};

    const libsToScan = mode === 'library' && library ? [library] : allLibraries;

    libsToScan.forEach((lib) => {
      const f =
        mode === 'library' && lib.id === library?.id
          ? activeDateField
          : lib.fields.find((x) => x.key === lib.calendarFieldKey) ||
            lib.fields.find((x) => x.type === 'date' || x.type === 'datetime');
      if (!f) return;
      const rows = allRecords[lib.id] || [];
      rows.forEach((row) => {
        const val = row[f.key];
        if (typeof val === 'string' && isIsoDateLike(val)) {
          const dk = val.slice(0, 10);
          if (!map[dk]) map[dk] = [];
          map[dk].push({
            library: lib,
            row,
            fieldKey: f.key,
            label: summarizeRecordTitle(lib, row),
          });
        }
      });
    });

    return map;
  }, [mode, library, allLibraries, allRecords, activeDateField]);

  const year = cursor.getFullYear();
  const month = cursor.getMonth();
  const firstDay = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const daysInPrev = new Date(year, month, 0).getDate();
  const totalCells = Math.ceil((firstDay + daysInMonth) / 7) * 7;
  const todayKey = toDateKey(today);

  const cells = Array.from({ length: totalCells }).map((_, idx) => {
    const dayNum = idx - firstDay + 1;
    let cellDate: Date;
    let outside = false;
    if (dayNum < 1) {
      cellDate = new Date(year, month - 1, daysInPrev + dayNum);
      outside = true;
    } else if (dayNum > daysInMonth) {
      cellDate = new Date(year, month + 1, dayNum - daysInMonth);
      outside = true;
    } else {
      cellDate = new Date(year, month, dayNum);
    }
    return { key: toDateKey(cellDate), day: cellDate.getDate(), outside };
  });

  if (mode === 'library' && !activeDateField) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-10 text-center">
        <p className="text-[15px] font-semibold text-[var(--text-primary)] mb-1">
          No Date field available for Calendar
        </p>
        <p className="text-[13px] text-[var(--text-muted)] max-w-sm">
          Open Design Mode to add a Date or Date & time field to place records on the calendar.
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full min-h-0 bg-[var(--bg-canvas)]">
      {/* Header */}
      <div className="px-4 sm:px-6 py-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] flex flex-wrap items-center gap-3 shrink-0">
        {mode === 'global' && (
          <div className="flex items-center gap-2 mr-2">
            <h1 className="text-[17px] font-bold tracking-tight text-[var(--text-primary)]">
              Calendar
            </h1>
            <span className="text-[12.5px] text-[var(--text-muted)]">· All libraries</span>
          </div>
        )}
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setCursor(new Date(year, month - 1, 1))}
            className="w-8 h-8 rounded-lg border border-[var(--border-default)] hover:bg-[var(--bg-hover)] flex items-center justify-center text-[var(--text-secondary)]"
            aria-label="Previous month"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setCursor(new Date(today.getFullYear(), today.getMonth(), 1))}
            className="h-8 px-3 rounded-lg border border-[var(--border-default)] hover:bg-[var(--bg-hover)] text-[12.5px] font-medium text-[var(--text-primary)]"
          >
            Today
          </button>
          <button
            type="button"
            onClick={() => setCursor(new Date(year, month + 1, 1))}
            className="w-8 h-8 rounded-lg border border-[var(--border-default)] hover:bg-[var(--bg-hover)] flex items-center justify-center text-[var(--text-secondary)]"
            aria-label="Next month"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>

        <h2 className="text-[15px] font-semibold text-[var(--text-primary)] ml-1">
          {MONTHS[month]} {year}
        </h2>

        {mode === 'library' && dateFields.length > 1 && activeDateField && (
          <select
            value={activeDateField.key}
            onChange={(e) => setSelectedFieldKey(e.target.value)}
            className="ml-auto h-8 px-2.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] text-[12.5px] text-[var(--text-primary)]"
          >
            {dateFields.map((f) => (
              <option key={f.id} value={f.key}>
                Date field: {f.label}
              </option>
            ))}
          </select>
        )}
      </div>

      {/* Grid */}
      <div className="flex-1 overflow-auto min-h-0 flex flex-col">
        <div className="min-w-[600px] flex-1 flex flex-col">
        <div className="grid grid-cols-7 border-b border-[var(--border-default)] bg-[var(--bg-subtle)] shrink-0">
          {WEEKDAYS.map((wd) => (
            <div
              key={wd}
              className="px-2.5 py-2 text-[11.5px] font-semibold text-[var(--text-secondary)] border-r last:border-r-0 border-[var(--border-subtle)]"
            >
              {wd}
            </div>
          ))}
        </div>

        <div className="flex-1 grid grid-cols-7 auto-rows-fr min-h-[520px] bg-[var(--bg-surface)]">
          {cells.map((cell) => {
            const items = eventsByDate[cell.key] || [];
            const isToday = cell.key === todayKey;
            return (
              <div
                key={cell.key}
                className={`group border-r border-b border-[var(--border-subtle)] p-1.5 sm:p-2 flex flex-col gap-1 min-h-[92px] ${
                  cell.outside ? 'bg-[var(--bg-canvas)]/60 opacity-55' : ''
                }`}
              >
                <div className="flex items-center justify-between">
                  <span
                    className={`font-mono text-[11.5px] tabular-nums w-6 h-6 rounded-full inline-flex items-center justify-center ${
                      isToday
                        ? 'bg-[var(--accent)] text-white font-semibold'
                        : 'text-[var(--text-secondary)]'
                    }`}
                  >
                    {cell.day}
                  </span>
                  {mode === 'library' && library && activeDateField && onNewRecordForDate && (
                    <button
                      type="button"
                      onClick={() => onNewRecordForDate(library.id, activeDateField.key, cell.key)}
                      className="opacity-60 sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100 w-6 h-6 sm:w-5 sm:h-5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-muted)] flex items-center justify-center transition-opacity"
                      title={`Add ${library.singularName} on ${cell.key}`}
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                <div className="space-y-1 overflow-y-auto flex-1">
                  {items.slice(0, 4).map((ev) => (
                    <button
                      key={`${ev.library.id}-${ev.row.__id}-${ev.fieldKey}`}
                      type="button"
                      onClick={() => onOpenRecord(ev.library.id, ev.row)}
                      className="w-full text-left px-1.5 py-1 rounded text-[11.5px] leading-tight truncate flex items-center gap-1.5 bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] transition-colors"
                    >
                      {mode === 'global' ? (
                        <LibraryIcon
                          name={ev.library.icon}
                          className="w-3 h-3 shrink-0"
                          style={{ color: ev.library.color }}
                        />
                      ) : (
                        <span
                          className="w-1.5 h-1.5 rounded-full shrink-0"
                          style={{ backgroundColor: ev.library.color }}
                        />
                      )}
                      <span className="truncate font-medium">{ev.label}</span>
                    </button>
                  ))}
                  {items.length > 4 && (
                    <div className="text-[10.5px] font-mono text-[var(--text-muted)] px-1">
                      +{items.length - 4} more
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
        </div>
      </div>
    </div>
  );
}
