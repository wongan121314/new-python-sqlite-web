/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { MediaAsset, isMediaAsset } from '../components/MediaPickers';

export type { MediaAsset };
export { isMediaAsset };

export type CellValue =
  | string
  | number
  | null
  | { __blob__: true; bytes: number }
  | MediaAsset;

export type FieldType =
  | 'text'
  | 'textarea'
  | 'integer'
  | 'real'
  | 'range'
  | 'rating'
  | 'duration'
  | 'checkbox'
  | 'select'
  | 'multiselect'
  | 'date'
  | 'time'
  | 'datetime'
  | 'month'
  | 'week'
  | 'color'
  | 'email'
  | 'url'
  | 'tel'
  | 'address'
  | 'contact'
  | 'location'
  | 'json'
  | 'file'
  | 'camera'
  | 'audio'
  | 'video'
  | 'signature'
  | 'relation'
  | 'formula';

export type LibraryIconName =
  | 'building'
  | 'users'
  | 'checkSquare'
  | 'clipboard'
  | 'package'
  | 'wallet'
  | 'fileText'
  | 'layers'
  | 'calendar'
  | 'briefcase'
  | 'compass'
  | 'bookmark';

export type ViewMode = 'table' | 'kanban' | 'gallery' | 'calendar' | 'charts';

export interface FieldOptions {
  // Range & Rating
  min?: number;
  max?: number;
  step?: number;
  defaultValue?: number | string;
  showValue?: boolean;
  showNumberInput?: boolean;
  unit?: string;

  // Choice & Multi-choice
  choices?: string[];
  displayMode?: 'dropdown' | 'radio';
  choiceColors?: Record<string, string>;

  // Number formatting
  displayFormat?: 'plain' | 'currency' | 'percent';
  currencySymbol?: string;

  // Text validation
  minLength?: number;
  maxLength?: number;
  placeholder?: string;

  // Checkbox
  allowNull?: boolean;

  // Files & Media
  multiple?: boolean;
  allowedMimeTypes?: string[];
  allowedExtensions?: string[];
  maxFileSizeMb?: number;
  storageMode?: 'managed' | 'blob';

  // Relation (1:N foreign key)
  targetLibraryId?: string;
  displayField?: string;
  onDelete?: 'SET NULL' | 'RESTRICT' | 'CASCADE';

  // Formula (safe AST expression)
  expression?: string;
}

export interface FieldDef {
  id: string;
  key: string;
  label: string;
  type: FieldType;
  section?: string;
  width?: 'half' | 'full';
  required?: boolean;
  readonly?: boolean;
  isTitle?: boolean;
  showInTable?: boolean;
  showInCard?: boolean;
  helpText?: string;
  options?: FieldOptions;
}

export interface LibraryDef {
  id: string;
  name: string;
  singularName: string;
  group: string;
  icon: LibraryIconName;
  color: string;
  description: string;
  isStarter?: boolean;
  locked?: boolean;
  defaultView: ViewMode;
  kanbanFieldKey?: string;
  calendarFieldKey?: string;
  fields: FieldDef[];
  createdAt: string;
  updatedAt: string;
}

export interface RecordRow {
  __id: string;
  __createdAt: string;
  __updatedAt: string;
  [fieldKey: string]: CellValue | undefined;
}

export interface FilterCondition {
  id: string;
  fieldKey: string;
  op: 'contains' | 'eq' | 'neq' | 'gt' | 'lt' | 'is_empty' | 'is_not_empty';
  value: string;
}

export interface SortRule {
  fieldKey: string;
  dir: 'asc' | 'desc';
}

export interface FieldPaletteItem {
  type: FieldType;
  label: string;
  category: 'Basic' | 'Choice & Scale' | 'Date & Time' | 'Contact & Location' | 'Media & Files' | 'Links & Logic';
  defaultSection: string;
  defaultWidth: 'half' | 'full';
  description: string;
  defaultOptions?: FieldOptions;
}

export const FIELD_PALETTE: FieldPaletteItem[] = [
  // Basic
  { type: 'text', label: 'Single line text', category: 'Basic', defaultSection: 'Details', defaultWidth: 'half', description: 'Names, titles, codes, and short entries' },
  { type: 'textarea', label: 'Long text / notes', category: 'Basic', defaultSection: 'Details', defaultWidth: 'full', description: 'Multi-line descriptions and field notes' },
  { type: 'integer', label: 'Integer number', category: 'Basic', defaultSection: 'Details', defaultWidth: 'half', description: 'Whole numbers with calculator helper' },
  { type: 'real', label: 'Decimal / currency', category: 'Basic', defaultSection: 'Details', defaultWidth: 'half', description: 'Decimals, currency, or percentages', defaultOptions: { displayFormat: 'plain' } },
  { type: 'checkbox', label: 'Yes / No switch', category: 'Basic', defaultSection: 'Details', defaultWidth: 'half', description: 'Toggle boolean or optional unknown state' },

  // Choice & Scale
  { type: 'select', label: 'Single choice', category: 'Choice & Scale', defaultSection: 'Details', defaultWidth: 'half', description: 'Dropdown selector or radio buttons', defaultOptions: { choices: ['Option A', 'Option B', 'Option C'], displayMode: 'dropdown' } },
  { type: 'multiselect', label: 'Multiple choice', category: 'Choice & Scale', defaultSection: 'Details', defaultWidth: 'full', description: 'Checkboxes and tags stored as JSON array', defaultOptions: { choices: ['Tag 1', 'Tag 2', 'Tag 3'] } },
  { type: 'range', label: 'Range slider', category: 'Choice & Scale', defaultSection: 'Measurements', defaultWidth: 'full', description: 'Slider with min, max, step/stage, unit & live value', defaultOptions: { min: 0, max: 100, step: 5, unit: '%', showValue: true, showNumberInput: true } },
  { type: 'rating', label: 'Star rating', category: 'Choice & Scale', defaultSection: 'Measurements', defaultWidth: 'half', description: 'Interactive star score (1–5 or 1–10)', defaultOptions: { min: 1, max: 5 } },
  { type: 'color', label: 'Color swatch', category: 'Choice & Scale', defaultSection: 'Details', defaultWidth: 'half', description: 'Hex color picker (#RRGGBB)' },

  // Date & Time
  { type: 'date', label: 'Date', category: 'Date & Time', defaultSection: 'Schedule', defaultWidth: 'half', description: 'ISO YYYY-MM-DD calendar picker' },
  { type: 'time', label: 'Time', category: 'Date & Time', defaultSection: 'Schedule', defaultWidth: 'half', description: '24-hour HH:MM:SS time picker' },
  { type: 'datetime', label: 'Date & time', category: 'Date & Time', defaultSection: 'Schedule', defaultWidth: 'half', description: 'Combined timestamp picker' },
  { type: 'duration', label: 'Duration', category: 'Date & Time', defaultSection: 'Schedule', defaultWidth: 'half', description: 'Hours / minutes / seconds stored as seconds' },
  { type: 'month', label: 'Month', category: 'Date & Time', defaultSection: 'Schedule', defaultWidth: 'half', description: 'Year & month picker' },
  { type: 'week', label: 'Week', category: 'Date & Time', defaultSection: 'Schedule', defaultWidth: 'half', description: 'ISO week picker' },

  // Contact & Location
  { type: 'email', label: 'Email', category: 'Contact & Location', defaultSection: 'Contact', defaultWidth: 'half', description: 'Validated email with mailto launcher' },
  { type: 'tel', label: 'Phone', category: 'Contact & Location', defaultSection: 'Contact', defaultWidth: 'half', description: 'Phone number with dialer launcher' },
  { type: 'url', label: 'Website URL', category: 'Contact & Location', defaultSection: 'Contact', defaultWidth: 'half', description: 'Safe http/https link launcher' },
  { type: 'address', label: 'Address', category: 'Contact & Location', defaultSection: 'Contact', defaultWidth: 'full', description: 'Street, city, postal code, and country' },
  { type: 'location', label: 'GPS location', category: 'Contact & Location', defaultSection: 'Contact', defaultWidth: 'full', description: 'Latitude / longitude coordinates with GPS capture' },
  { type: 'contact', label: 'Contact card', category: 'Contact & Location', defaultSection: 'Contact', defaultWidth: 'full', description: 'Structured name, email, and phone JSON' },

  // Media & Files
  { type: 'file', label: 'File attachment', category: 'Media & Files', defaultSection: 'Media & Files', defaultWidth: 'full', description: 'File upload with MIME type & size rules', defaultOptions: { allowedMimeTypes: ['application/pdf', 'image/*'], maxFileSizeMb: 25, storageMode: 'managed', multiple: false } },
  { type: 'camera', label: 'Image / camera', category: 'Media & Files', defaultSection: 'Media & Files', defaultWidth: 'full', description: 'Photo upload or live browser camera snapshot', defaultOptions: { allowedMimeTypes: ['image/png', 'image/jpeg', 'image/webp'], maxFileSizeMb: 15, storageMode: 'managed' } },
  { type: 'audio', label: 'Audio recording', category: 'Media & Files', defaultSection: 'Media & Files', defaultWidth: 'full', description: 'Record voice memos or upload audio files', defaultOptions: { allowedMimeTypes: ['audio/*'], maxFileSizeMb: 50, storageMode: 'managed' } },
  { type: 'video', label: 'Video recording', category: 'Media & Files', defaultSection: 'Media & Files', defaultWidth: 'full', description: 'Record video clips or upload video files', defaultOptions: { allowedMimeTypes: ['video/*'], maxFileSizeMb: 100, storageMode: 'managed' } },
  { type: 'signature', label: 'Signature pad', category: 'Media & Files', defaultSection: 'Media & Files', defaultWidth: 'full', description: 'Touch & mouse drawing canvas saved as PNG', defaultOptions: { allowedMimeTypes: ['image/png'], maxFileSizeMb: 5, storageMode: 'managed' } },

  // Links & Logic
  { type: 'relation', label: 'Link to library', category: 'Links & Logic', defaultSection: 'Links', defaultWidth: 'half', description: 'Relational link to a record in another library', defaultOptions: { onDelete: 'SET NULL' } },
  { type: 'formula', label: 'Calculated formula', category: 'Links & Logic', defaultSection: 'Calculations', defaultWidth: 'half', description: 'Safe formula e.g. ROUND({hours} * 95, 2)', defaultOptions: { expression: '' } },
  { type: 'json', label: 'JSON data', category: 'Links & Logic', defaultSection: 'Advanced', defaultWidth: 'full', description: 'Structured validated JSON payload' },
];

export const LIBRARY_COLORS = [
  '#1d5ce0', // Cobalt
  '#0f766e', // Teal
  '#2563eb', // Royal
  '#b45309', // Amber
  '#be123c', // Rose
  '#4f46e5', // Indigo
  '#15803d', // Forest
  '#475467', // Slate
];

export const CHOICE_DOT_COLORS: Record<string, string> = {
  Open: '#1d5ce0',
  'In Progress': '#b45309',
  Blocked: '#be123c',
  Completed: '#15803d',
  Done: '#15803d',
  Pass: '#15803d',
  Review: '#b45309',
  Fail: '#be123c',
  High: '#be123c',
  Medium: '#b45309',
  Low: '#475467',
  Active: '#15803d',
  Paused: '#b45309',
  Archived: '#667085',
};

export function uid(prefix = 'id'): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export function slugifyKey(label: string): string {
  return (
    label
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40) || 'field'
  );
}

export function parseMultiValues(raw: CellValue | undefined): string[] {
  if (raw === null || raw === undefined || raw === '') return [];
  if (typeof raw !== 'string') return [String(raw)];
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.map((v) => String(v).trim()).filter(Boolean);
      }
    } catch {
      // fall back to comma split
    }
  }
  return trimmed
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function getTitleField(lib: LibraryDef): FieldDef | undefined {
  return (
    lib.fields.find((f) => f.isTitle) ||
    lib.fields.find((f) => f.type === 'text') ||
    lib.fields[0]
  );
}

export function summarizeRecordTitle(lib: LibraryDef, row: RecordRow): string {
  const titleField = getTitleField(lib);
  if (titleField) {
    const val = row[titleField.key];
    if (val !== null && val !== undefined && val !== '' && typeof val !== 'object') {
      return String(val);
    }
  }
  return `${lib.singularName} ${row.__id.slice(-5)}`;
}

export function formatNumberDisplay(
  value: CellValue | undefined,
  opts?: FieldOptions
): string {
  if (value === null || value === undefined || value === '') return '';
  const n = Number(value);
  if (!Number.isFinite(n)) return String(value);
  if (opts?.displayFormat === 'currency') {
    const sym = opts.currencySymbol || '$';
    return `${sym}${n.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
  }
  if (opts?.displayFormat === 'percent') {
    return `${n}%`;
  }
  if (opts?.unit) {
    return `${n}${opts.unit}`;
  }
  return n.toLocaleString(undefined, { maximumFractionDigits: 4 });
}

export function isSafeHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function isIsoDateLike(raw: string): boolean {
  return /^\d{4}-\d{2}-\d{2}/.test(raw.trim());
}

export function getChoicesForField(field: FieldDef): string[] {
  return field.options?.choices || [];
}

export function buildAcceptString(
  fallback: string,
  allowedMimeTypes?: string[],
  allowedExtensions?: string[]
): string {
  const parts: string[] = [];
  (allowedMimeTypes || []).forEach((m) => {
    const clean = m.trim().toLowerCase();
    if (clean) parts.push(clean);
  });
  (allowedExtensions || []).forEach((e) => {
    const clean = e.trim().toLowerCase();
    if (clean) parts.push(clean.startsWith('.') ? clean : `.${clean}`);
  });
  return parts.length > 0 ? Array.from(new Set(parts)).join(',') : fallback;
}

export function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function computeRecordChangesCount(
  lib: LibraryDef,
  row: RecordRow,
  targetLibId: string,
  allRecords: Record<string, RecordRow[]>,
  allLibraries: LibraryDef[]
): number {
  const targetLib = allLibraries.find((l) => l.id === targetLibId);
  if (!targetLib) return 0;
  const fkField = targetLib.fields.find(
    (f) => f.type === 'relation' && f.options?.targetLibraryId === lib.id
  );
  if (!fkField) return 0;
  const rows = allRecords[targetLibId] || [];
  return rows.filter((r) => String(r[fkField.key] ?? '') === row.__id).length;
}
