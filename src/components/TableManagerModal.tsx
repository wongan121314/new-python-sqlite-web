/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from 'react';
import { X, Plus, Trash2 } from 'lucide-react';
import { ColumnMeta, FieldOptions, FormFieldDraft, TableObj } from './RecordModals';

export const COLUMN_TYPE_OPTIONS = [
  { value: 'TEXT', label: 'TEXT — single/multi-line text' },
  { value: 'INTEGER', label: 'INTEGER — whole number (+ calculator)' },
  { value: 'REAL', label: 'REAL — decimal / currency / % (+ calc)' },
  { value: 'RANGE', label: 'RANGE — slider (min/max/step + value)' },
  { value: 'DURATION', label: 'DURATION — seconds (H:M:S display)' },
  { value: 'RATING', label: 'RATING — star scale (e.g., 1–5)' },
  { value: 'BOOLEAN', label: 'BOOLEAN — checkbox (0/1, optional NULL)' },
  { value: 'SELECT', label: 'SELECT — single choice selector (dropdown / radio)' },
  { value: 'MULTISELECT', label: 'MULTISELECT — choices / tags (JSON)' },
  { value: 'DATE', label: 'DATE — ISO YYYY-MM-DD picker' },
  { value: 'TIME', label: 'TIME — ISO HH:MM:SS picker' },
  { value: 'DATETIME', label: 'DATETIME — ISO 8601 local/UTC' },
  { value: 'MONTH', label: 'MONTH — month picker' },
  { value: 'WEEK', label: 'WEEK — week picker' },
  { value: 'COLOR', label: 'COLOR — hex picker (#RRGGBB / AA)' },
  { value: 'EMAIL', label: 'EMAIL — email input' },
  { value: 'URL', label: 'URL — web link (http/https)' },
  { value: 'PHONE', label: 'PHONE — phone input (TEXT)' },
  { value: 'ADDRESS', label: 'ADDRESS — multiline or structured' },
  { value: 'CONTACT', label: 'CONTACT — manual / picker JSON' },
  { value: 'LOCATION', label: 'LOCATION — lat/lng JSON + GPS' },
  { value: 'JSON', label: 'JSON — validated structured data' },
  { value: 'FILE', label: 'FILE — attachment (managed / BLOB)' },
  { value: 'IMAGE', label: 'IMAGE — file picker + camera' },
  { value: 'AUDIO', label: 'AUDIO — audio file + recorder' },
  { value: 'VIDEO', label: 'VIDEO — video file + recorder' },
  { value: 'SIGNATURE', label: 'SIGNATURE — drawing canvas (PNG)' },
  { value: 'FORMULA', label: 'FORMULA — safe calculated expression' },
  { value: 'BLOB', label: 'BLOB — binary metadata (read-only)' },
];

interface DraftCol {
  origName?: string;
  name: string;
  declared_type: string;
  notnull: boolean;
  default_value: string;
  is_pk: boolean;
  is_auto_pk: boolean;
  fieldOptions?: FieldOptions;
}

function affinityForType(declared: string): string {
  const u = declared.toUpperCase();
  if (u.includes('INT') || u.includes('DURATION') || u.includes('RATING') || u.includes('BOOL')) {
    return 'INTEGER';
  }
  if (u.includes('REAL') || u.includes('RANGE') || u.includes('FLOA') || u.includes('FORMULA')) {
    return 'REAL';
  }
  if (u.includes('BLOB')) return 'BLOB';
  return 'TEXT';
}

function buildSqlPreview(tableName: string, cols: DraftCol[]): string {
  const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
  const lines = cols.map((c) => {
    const parts = [q(c.name), c.declared_type];
    if (c.is_pk && c.is_auto_pk && c.declared_type === 'INTEGER') {
      parts.push('PRIMARY KEY AUTOINCREMENT');
    } else if (c.is_pk) {
      parts.push('PRIMARY KEY');
    } else if (c.notnull) {
      parts.push('NOT NULL');
    }
    if (c.default_value.trim() && !c.is_auto_pk) {
      const def = c.default_value.trim();
      if (/^-?\d+(\.\d+)?$/.test(def) || def.toUpperCase() === 'CURRENT_TIMESTAMP') {
        parts.push(`DEFAULT ${def}`);
      } else {
        parts.push(`DEFAULT '${def.replace(/'/g, "''")}'`);
      }
    }
    return `  ${parts.join(' ')}`;
  });
  return `CREATE TABLE ${q(tableName)} (\n${lines.join(',\n')}\n);`;
}

interface TableManagerModalProps {
  mode: 'create' | 'edit';
  initialTable?: TableObj;
  initialFormFields?: FormFieldDraft[];
  existingNames: string[];
  onSave: (payload: {
    oldName?: string;
    table: TableObj;
    renames: Array<{ from: string; to: string }>;
    fieldOptionsByCol?: Record<string, FieldOptions>;
  }) => void;
  onClose: () => void;
}

export function TableManagerModal({
  mode,
  initialTable,
  initialFormFields,
  existingNames,
  onSave,
  onClose,
}: TableManagerModalProps) {
  const [tableName, setTableName] = useState(
    mode === 'edit' && initialTable ? initialTable.name : ''
  );
  const [cols, setCols] = useState<DraftCol[]>(() => {
    if (mode === 'edit' && initialTable) {
      const optMap = new Map<string, FieldOptions>();
      (initialFormFields || []).forEach((f) => {
        if (f.options) optMap.set(f.column, f.options);
      });
      return initialTable.columns.map((c) => ({
        origName: c.name,
        name: c.name,
        declared_type: c.declared_type === '(untyped)' ? 'TEXT' : c.declared_type,
        notnull: c.notnull,
        default_value: c.default_value ?? '',
        is_pk: c.pk_position > 0,
        is_auto_pk: c.is_auto_pk,
        fieldOptions: optMap.get(c.name),
      }));
    }
    return [
      {
        name: 'id',
        declared_type: 'INTEGER',
        notnull: true,
        default_value: '',
        is_pk: true,
        is_auto_pk: true,
      },
      {
        name: 'title',
        declared_type: 'TEXT',
        notnull: true,
        default_value: '',
        is_pk: false,
        is_auto_pk: false,
      },
      {
        name: 'recorded_on',
        declared_type: 'DATE',
        notnull: false,
        default_value: '',
        is_pk: false,
        is_auto_pk: false,
      },
      {
        name: 'accent_color',
        declared_type: 'COLOR',
        notnull: false,
        default_value: '#2c4c86',
        is_pk: false,
        is_auto_pk: false,
      },
    ];
  });
  const [error, setError] = useState<string | null>(null);

  const addCol = () => {
    setCols((prev) => [
      ...prev,
      {
        name: '',
        declared_type: 'TEXT',
        notnull: false,
        default_value: '',
        is_pk: false,
        is_auto_pk: false,
      },
    ]);
  };

  const updateCol = (idx: number, patch: Partial<DraftCol>) => {
    setCols((prev) => prev.map((c, i) => (i === idx ? { ...c, ...patch } : c)));
  };

  const removeCol = (idx: number) => {
    if (cols.length <= 1) {
      setError('A table must have at least one column.');
      return;
    }
    setCols((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const cleanTable = tableName.trim();
    if (!cleanTable) {
      setError('Table name is required.');
      return;
    }
    if (cleanTable.toLowerCase().startsWith('sqlite_') || cleanTable.toLowerCase().startsWith('__app_')) {
      setError("Table names cannot start with 'sqlite_' or '__app_'.");
      return;
    }
    const nameCollision = existingNames.some(
      (n) =>
        n.toLowerCase() === cleanTable.toLowerCase() &&
        !(mode === 'edit' && initialTable && n === initialTable.name)
    );
    if (nameCollision) {
      setError(`A table or view named "${cleanTable}" already exists.`);
      return;
    }

    const activeCols = cols.filter((c) => c.name.trim() !== '');
    if (activeCols.length === 0) {
      setError('Add at least one named column.');
      return;
    }
    const seen = new Set<string>();
    for (const c of activeCols) {
      const lower = c.name.trim().toLowerCase();
      if (seen.has(lower)) {
        setError(`Duplicate column name: "${c.name.trim()}".`);
        return;
      }
      seen.add(lower);
    }

    const renames: Array<{ from: string; to: string }> = [];
    let pkCounter = 0;
    const finalizedCols: ColumnMeta[] = activeCols.map((c, idx) => {
      const cleanName = c.name.trim();
      if (c.origName && c.origName !== cleanName) {
        renames.push({ from: c.origName, to: cleanName });
      }
      const pkPos = c.is_pk ? ++pkCounter : 0;
      return {
        cid: idx,
        name: cleanName,
        declared_type: c.declared_type,
        affinity: affinityForType(c.declared_type),
        notnull: c.notnull,
        default_value: c.default_value.trim() || null,
        pk_position: pkPos,
        is_auto_pk: c.is_pk && c.is_auto_pk && c.declared_type === 'INTEGER',
      };
    });

    const newTable: TableObj = {
      name: cleanTable,
      kind: 'table',
      without_rowid: mode === 'edit' && initialTable ? initialTable.without_rowid : false,
      has_rowid: mode === 'edit' && initialTable ? initialTable.has_rowid : true,
      pk_names: finalizedCols.filter((c) => c.pk_position > 0).map((c) => c.name),
      warning: null,
      sql: buildSqlPreview(cleanTable, activeCols),
      columns: finalizedCols,
      foreign_keys: mode === 'edit' && initialTable ? initialTable.foreign_keys : [],
      rows: mode === 'edit' && initialTable ? initialTable.rows : [],
    };

    const fieldOptionsByCol: Record<string, FieldOptions> = {};
    activeCols.forEach((c) => {
      const cleanName = c.name.trim();
      if (c.fieldOptions && Object.keys(c.fieldOptions).length > 0) {
        fieldOptionsByCol[cleanName] = c.fieldOptions;
      } else if (c.declared_type.toUpperCase().includes('RANGE')) {
        fieldOptionsByCol[cleanName] = {
          min: 0,
          max: 100,
          step: 1,
          show_value: true,
          show_number_input: true,
        };
      }
    });

    onSave({
      oldName: mode === 'edit' && initialTable ? initialTable.name : undefined,
      table: newTable,
      renames,
      fieldOptionsByCol,
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="table-mgr-title"
    >
      <div className="bg-white border border-[#e1ded7] rounded-md shadow-xl w-full max-w-3xl max-h-[90vh] flex flex-col">
        <div className="px-5 py-3.5 border-b border-[#e1ded7] flex items-center justify-between">
          <div>
            <h2 id="table-mgr-title" className="text-base font-semibold">
              {mode === 'create' ? 'Create New Table' : `Edit Table: ${initialTable?.name}`}
            </h2>
            <p className="text-xs text-[#5b6270]">
              Choose SQLite storage/declared types and browser picker hints for each column.
            </p>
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
            {error && (
              <div className="px-3 py-2 rounded bg-[#fbeaea] border border-[#e4b5b5] text-[#9e2f2f] text-xs font-medium">
                {error}
              </div>
            )}

            <div className="space-y-1 max-w-sm">
              <label htmlFor="tm-name" className="block text-xs font-semibold">
                Table Name *
              </label>
              <input
                id="tm-name"
                type="text"
                value={tableName}
                onChange={(e) => setTableName(e.target.value)}
                placeholder="e.g., field_captures"
                required
                maxLength={64}
                className="w-full px-2.5 py-1.5 text-xs font-mono border border-[#cbc6bc] rounded"
              />
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[#5b6270]">
                  Columns ({cols.length})
                </h3>
                <button
                  type="button"
                  onClick={addCol}
                  className="px-2.5 py-1 rounded border border-[#cbc6bc] bg-white hover:bg-[#f0eee8] text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add Column
                </button>
              </div>

              <div className="space-y-2">
                {cols.map((c, idx) => {
                  const upper = c.declared_type.toUpperCase();
                  const isRange = upper.includes('RANGE');
                  const isSingleChoice =
                    upper.includes('SINGLE_CHOICE') ||
                    (upper.includes('SELECT') && !upper.includes('MULTISELECT'));
                  const isMultiChoice = upper.includes('MULTISELECT');
                  const isMediaFile =
                    upper.includes('FILE') ||
                    upper.includes('IMAGE') ||
                    upper.includes('AUDIO') ||
                    upper.includes('VIDEO') ||
                    upper.includes('SIGNATURE');
                  const opts = c.fieldOptions || {};
                  const patchOpts = (patch: Partial<FieldOptions>) =>
                    updateCol(idx, { fieldOptions: { ...opts, ...patch } });
                  return (
                    <div
                      key={idx}
                      className="p-2.5 border border-[#e1ded7] rounded bg-[#fcfbf9] text-xs space-y-2"
                    >
                      <div className="grid sm:grid-cols-[1.1fr_1.4fr_0.9fr_auto_auto] gap-2 items-center">
                        <input
                          type="text"
                          value={c.name}
                          onChange={(e) => updateCol(idx, { name: e.target.value })}
                          placeholder="column_name"
                          aria-label="Column name"
                          className="px-2 py-1 font-mono border border-[#cbc6bc] rounded bg-white"
                        />
                        <select
                          value={c.declared_type}
                          onChange={(e) => updateCol(idx, { declared_type: e.target.value })}
                          aria-label="Declared type and picker"
                          className="px-2 py-1 border border-[#cbc6bc] rounded bg-white"
                        >
                          {COLUMN_TYPE_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                          {!COLUMN_TYPE_OPTIONS.some((o) => o.value === c.declared_type) && (
                            <option value={c.declared_type}>{c.declared_type} (custom)</option>
                          )}
                        </select>
                        <input
                          type="text"
                          value={c.default_value}
                          onChange={(e) => updateCol(idx, { default_value: e.target.value })}
                          placeholder="Default"
                          aria-label="Default value"
                          className="px-2 py-1 font-mono border border-[#cbc6bc] rounded bg-white"
                        />
                        <div className="flex items-center gap-2 text-[11px] whitespace-nowrap">
                          <label className="inline-flex items-center gap-1 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={c.is_pk}
                              onChange={(e) =>
                                updateCol(idx, {
                                  is_pk: e.target.checked,
                                  is_auto_pk: e.target.checked && c.declared_type === 'INTEGER',
                                })
                              }
                            />
                            PK
                          </label>
                          <label className="inline-flex items-center gap-1 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={c.notnull}
                              onChange={(e) => updateCol(idx, { notnull: e.target.checked })}
                            />
                            Req
                          </label>
                        </div>
                        <button
                          type="button"
                          onClick={() => removeCol(idx)}
                          disabled={c.is_pk && mode === 'edit'}
                          title={c.is_pk && mode === 'edit' ? 'Primary key cannot be removed' : 'Remove column'}
                          className="p-1 rounded border border-[#d6a4a4] text-[#9e2f2f] hover:bg-[#fbeaea] disabled:opacity-35 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      {isRange && (
                        <div className="pt-2 border-t border-[#e1ded7] grid sm:grid-cols-6 gap-2 text-[11px] items-end">
                          <label className="text-[#5b6270]">
                            Min
                            <input
                              type="number"
                              step="any"
                              value={opts.min ?? 0}
                              onChange={(e) => patchOpts({ min: Number(e.target.value) })}
                              className="mt-0.5 w-full px-2 py-1 font-mono border border-[#cbc6bc] rounded bg-white"
                            />
                          </label>
                          <label className="text-[#5b6270]">
                            Max
                            <input
                              type="number"
                              step="any"
                              value={opts.max ?? 100}
                              onChange={(e) => patchOpts({ max: Number(e.target.value) })}
                              className="mt-0.5 w-full px-2 py-1 font-mono border border-[#cbc6bc] rounded bg-white"
                            />
                          </label>
                          <label className="text-[#5b6270]">
                            Step / stage
                            <input
                              type="number"
                              step="any"
                              min="0.0001"
                              value={opts.step ?? 1}
                              onChange={(e) =>
                                patchOpts({ step: Math.max(0.0001, Number(e.target.value) || 1) })
                              }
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
                              onChange={(e) => patchOpts({ unit: e.target.value || undefined })}
                              className="mt-0.5 w-full px-2 py-1 font-mono border border-[#cbc6bc] rounded bg-white"
                            />
                          </label>
                          <label className="inline-flex items-center gap-1 cursor-pointer pb-1.5">
                            <input
                              type="checkbox"
                              checked={opts.show_value !== false}
                              onChange={(e) => patchOpts({ show_value: e.target.checked })}
                            />
                            Show value
                          </label>
                          <label className="inline-flex items-center gap-1 cursor-pointer pb-1.5">
                            <input
                              type="checkbox"
                              checked={opts.show_number_input !== false}
                              onChange={(e) => patchOpts({ show_number_input: e.target.checked })}
                            />
                            Number box
                          </label>
                        </div>
                      )}

                      {(isSingleChoice || isMultiChoice) && (
                        <div className="pt-2 border-t border-[#e1ded7] grid sm:grid-cols-3 gap-2 text-[11px]">
                          <label className={`text-[#5b6270] ${isSingleChoice ? 'sm:col-span-2' : 'sm:col-span-3'}`}>
                            Choices (comma-separated)
                            <input
                              type="text"
                              value={(opts.choices || []).join(', ')}
                              onChange={(e) =>
                                patchOpts({
                                  choices: e.target.value
                                    .split(',')
                                    .map((s) => s.trim())
                                    .filter(Boolean),
                                })
                              }
                              placeholder="Low, Medium, High"
                              className="mt-0.5 w-full px-2 py-1 border border-[#cbc6bc] rounded bg-white"
                            />
                          </label>
                          {isSingleChoice && (
                            <label className="text-[#5b6270]">
                              Selector style
                              <select
                                value={opts.display_mode || 'dropdown'}
                                onChange={(e) =>
                                  patchOpts({
                                    display_mode: e.target.value === 'radio' ? 'radio' : 'dropdown',
                                  })
                                }
                                className="mt-0.5 w-full px-2 py-1 border border-[#cbc6bc] rounded bg-white"
                              >
                                <option value="dropdown">Dropdown menu</option>
                                <option value="radio">Radio buttons</option>
                              </select>
                            </label>
                          )}
                        </div>
                      )}

                      {isMediaFile && (
                        <div className="pt-2 border-t border-[#e1ded7] grid sm:grid-cols-5 gap-2 text-[11px] items-end">
                          <label className="text-[#5b6270] sm:col-span-2">
                            Allowed MIME types
                            <input
                              type="text"
                              value={(opts.allowed_mime_types || []).join(', ')}
                              onChange={(e) =>
                                patchOpts({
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
                            Extensions
                            <input
                              type="text"
                              value={(opts.allowed_extensions || []).join(', ')}
                              onChange={(e) =>
                                patchOpts({
                                  allowed_extensions: e.target.value
                                    .split(',')
                                    .map((s) => s.trim().toLowerCase())
                                    .filter(Boolean),
                                })
                              }
                              placeholder=".pdf, .png"
                              className="mt-0.5 w-full px-2 py-1 font-mono border border-[#cbc6bc] rounded bg-white"
                            />
                          </label>
                          <label className="text-[#5b6270]">
                            Max MB
                            <input
                              type="number"
                              min="0.5"
                              max="500"
                              step="0.5"
                              value={opts.max_file_size_mb ?? 25}
                              onChange={(e) =>
                                patchOpts({ max_file_size_mb: Number(e.target.value) || 25 })
                              }
                              className="mt-0.5 w-full px-2 py-1 font-mono border border-[#cbc6bc] rounded bg-white"
                            />
                          </label>
                          <label className="inline-flex items-center gap-1 cursor-pointer pb-1.5">
                            <input
                              type="checkbox"
                              checked={Boolean(opts.multiple)}
                              onChange={(e) => patchOpts({ multiple: e.target.checked })}
                            />
                            Multiple
                          </label>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {tableName.trim() && cols.some((c) => c.name.trim()) && (
              <div className="space-y-1">
                <div className="text-[11px] font-semibold text-[#5b6270] uppercase tracking-wider">
                  Generated SQL Preview
                </div>
                <pre className="bg-[#f4f2ec] border border-[#e1ded7] rounded p-3 text-[11px] font-mono overflow-x-auto">
                  {buildSqlPreview(
                    tableName.trim(),
                    cols.filter((c) => c.name.trim())
                  )}
                </pre>
              </div>
            )}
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
              {mode === 'create' ? 'Create Table' : 'Save Table Changes'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
