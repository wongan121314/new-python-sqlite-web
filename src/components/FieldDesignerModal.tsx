/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Copy,
  Lock,
  Plus,
  Save,
  Star,
  Trash2,
  Unlock,
  X,
} from 'lucide-react';
import {
  FIELD_PALETTE,
  FieldDef,
  FieldPaletteItem,
  LIBRARY_COLORS,
  LibraryDef,
  ViewMode,
  slugifyKey,
  uid,
} from '../types/database';
import { LIBRARY_ICON_OPTIONS, LibraryIcon } from './LibraryIcon';

interface FieldDesignerModalProps {
  library: LibraryDef;
  allLibraries: LibraryDef[];
  recordCount: number;
  onClose: () => void;
  onSaveLibrary: (updated: LibraryDef) => void;
  onDeleteLibrary: (libraryId: string) => void;
}

const INPUT_SM =
  'w-full h-8 px-2.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] text-[12.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)] transition-colors';

const PALETTE_CATEGORIES: FieldPaletteItem['category'][] = [
  'Basic',
  'Choice & Scale',
  'Date & Time',
  'Contact & Location',
  'Media & Files',
  'Links & Logic',
];

export function FieldDesignerModal({
  library,
  allLibraries,
  recordCount,
  onClose,
  onSaveLibrary,
  onDeleteLibrary,
}: FieldDesignerModalProps) {
  const [tab, setTab] = useState<'fields' | 'settings'>('fields');
  const [mobilePane, setMobilePane] = useState<'palette' | 'fields' | 'inspector'>('fields');
  const [draftLib, setDraftLib] = useState<LibraryDef>(() =>
    JSON.parse(JSON.stringify(library))
  );
  const [selectedFieldId, setSelectedFieldId] = useState<string | null>(
    library.fields[0]?.id || null
  );
  const [paletteSearch, setPaletteSearch] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);

  // Raw text buffers for comma/newline editors so typing commas feels natural
  const [choicesText, setChoicesText] = useState('');
  const [mimeText, setMimeText] = useState('');
  const [extText, setExtText] = useState('');

  const selectedField = draftLib.fields.find((f) => f.id === selectedFieldId) || null;

  useEffect(() => {
    setChoicesText((selectedField?.options?.choices || []).join('\n'));
    setMimeText((selectedField?.options?.allowedMimeTypes || []).join(', '));
    setExtText((selectedField?.options?.allowedExtensions || []).join(', '));
  }, [selectedFieldId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const updateField = (id: string, patch: Partial<FieldDef>) => {
    setDraftLib((prev) => ({
      ...prev,
      fields: prev.fields.map((f) => (f.id === id ? { ...f, ...patch } : f)),
    }));
  };

  const updateFieldOptions = (
    id: string,
    optPatch: Partial<NonNullable<FieldDef['options']>>
  ) => {
    setDraftLib((prev) => ({
      ...prev,
      fields: prev.fields.map((f) =>
        f.id === id ? { ...f, options: { ...(f.options || {}), ...optPatch } } : f
      ),
    }));
  };

  const addFieldFromPalette = (item: FieldPaletteItem) => {
    const existingKeys = new Set(draftLib.fields.map((f) => f.key));
    let baseKey = slugifyKey(item.label);
    let candidate = baseKey;
    let i = 2;
    while (existingKeys.has(candidate)) {
      candidate = `${baseKey}_${i++}`;
    }
    const newField: FieldDef = {
      id: uid('f'),
      key: candidate,
      label: item.label,
      type: item.type,
      section: item.defaultSection,
      width: item.defaultWidth,
      showInTable: true,
      showInCard: true,
      options: item.defaultOptions ? JSON.parse(JSON.stringify(item.defaultOptions)) : {},
    };
    setDraftLib((prev) => ({
      ...prev,
      fields: [...prev.fields, newField],
    }));
    setSelectedFieldId(newField.id);
    setMobilePane('inspector');
  };

  const moveField = (idx: number, delta: -1 | 1) => {
    const nextIdx = idx + delta;
    if (nextIdx < 0 || nextIdx >= draftLib.fields.length) return;
    setDraftLib((prev) => {
      const next = [...prev.fields];
      const [moved] = next.splice(idx, 1);
      next.splice(nextIdx, 0, moved);
      return { ...prev, fields: next };
    });
  };

  const duplicateField = (field: FieldDef) => {
    const existingKeys = new Set(draftLib.fields.map((f) => f.key));
    let candidate = `${field.key}_copy`;
    let i = 2;
    while (existingKeys.has(candidate)) {
      candidate = `${field.key}_copy_${i++}`;
    }
    const clone: FieldDef = {
      ...JSON.parse(JSON.stringify(field)),
      id: uid('f'),
      key: candidate,
      label: `${field.label} (Copy)`,
      isTitle: false,
    };
    setDraftLib((prev) => ({ ...prev, fields: [...prev.fields, clone] }));
    setSelectedFieldId(clone.id);
  };

  const removeField = (id: string) => {
    if (draftLib.fields.length <= 1) return;
    setDraftLib((prev) => {
      const next = prev.fields.filter((f) => f.id !== id);
      if (selectedFieldId === id) {
        setSelectedFieldId(next[0]?.id || null);
      }
      return { ...prev, fields: next };
    });
  };

  const setTitleField = (id: string) => {
    setDraftLib((prev) => ({
      ...prev,
      fields: prev.fields.map((f) => ({ ...f, isTitle: f.id === id })),
    }));
  };

  const handleSave = () => {
    onSaveLibrary({
      ...draftLib,
      updatedAt: new Date().toISOString(),
    });
    onClose();
  };

  const otherLibraries = allLibraries.filter((l) => l.id !== draftLib.id);
  const filteredPalette = useMemo(() => {
    const q = paletteSearch.trim().toLowerCase();
    if (!q) return FIELD_PALETTE;
    return FIELD_PALETTE.filter(
      (p) =>
        p.label.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q)
    );
  }, [paletteSearch]);

  const selectFields = draftLib.fields.filter((f) => f.type === 'select');
  const dateFields = draftLib.fields.filter((f) => f.type === 'date' || f.type === 'datetime');

  return (
    <div
      className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[1px] flex items-center justify-center p-2 sm:p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-label={`Design ${draftLib.name}`}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[1180px] h-[92vh] rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-default)] shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Top bar */}
        <div className="px-3.5 sm:px-5 py-3 border-b border-[var(--border-default)] flex flex-wrap items-center gap-2.5 sm:gap-3 shrink-0 bg-[var(--bg-surface)]">
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <div
              className="w-8 h-8 rounded-lg flex items-center justify-center text-white shrink-0"
              style={{ backgroundColor: draftLib.color }}
            >
              <LibraryIcon name={draftLib.icon} className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-[14.5px] sm:text-[15px] font-bold text-[var(--text-primary)] truncate">
                Design: {draftLib.name}
              </h2>
              <p className="text-[11.5px] text-[var(--text-muted)]">
                {draftLib.fields.length} fields · {recordCount} records
              </p>
            </div>
          </div>

          <div className="order-3 sm:order-2 w-full sm:w-auto flex items-center rounded-lg bg-[var(--bg-subtle)] p-0.5">
            <button
              type="button"
              onClick={() => setTab('fields')}
              className={`flex-1 sm:flex-initial h-8 sm:h-7 px-3 rounded-md text-[12.5px] font-medium transition-colors whitespace-nowrap ${
                tab === 'fields'
                  ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              Fields &amp; Form
            </button>
            <button
              type="button"
              onClick={() => setTab('settings')}
              className={`flex-1 sm:flex-initial h-8 sm:h-7 px-3 rounded-md text-[12.5px] font-medium transition-colors whitespace-nowrap ${
                tab === 'settings'
                  ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              Library Settings
            </button>
          </div>

          <div className="order-2 sm:order-3 flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="h-9 sm:h-8 px-3 rounded-lg border border-[var(--border-default)] text-[12.5px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] whitespace-nowrap"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSave}
              className="h-9 sm:h-8 px-3.5 sm:px-4 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[12.5px] font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <Save className="w-3.5 h-3.5" />
              Save
            </button>
          </div>
        </div>

        {/* Body */}
        {tab === 'fields' ? (
          <div className="flex-1 flex flex-col lg:grid lg:grid-cols-[260px_1fr_340px] min-h-0 overflow-hidden">
            {/* Mobile pane switcher */}
            <div className="lg:hidden grid grid-cols-3 gap-1 p-2 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] shrink-0">
              {(
                [
                  { id: 'palette', label: 'Add Field' },
                  { id: 'fields', label: `Fields (${draftLib.fields.length})` },
                  { id: 'inspector', label: 'Options' },
                ] as const
              ).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setMobilePane(p.id)}
                  className={`h-9 rounded-lg text-[12.5px] font-medium transition-colors whitespace-nowrap ${
                    mobilePane === p.id
                      ? 'bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs border border-[var(--border-default)]'
                      : 'text-[var(--text-secondary)]'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>

            {/* LEFT: Field Palette */}
            <div
              className={`${
                mobilePane === 'palette' ? 'flex flex-1' : 'hidden'
              } lg:flex border-r border-[var(--border-subtle)] bg-[var(--bg-canvas)] flex-col min-h-0`}
            >
              <div className="p-3 border-b border-[var(--border-subtle)] shrink-0">
                <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--text-muted)] mb-2">
                  Add Field
                </div>
                <input
                  type="search"
                  value={paletteSearch}
                  onChange={(e) => setPaletteSearch(e.target.value)}
                  placeholder="Filter field types..."
                  className={INPUT_SM}
                />
              </div>
              <div className="flex-1 overflow-y-auto p-3 space-y-4">
                {PALETTE_CATEGORIES.map((cat) => {
                  const items = filteredPalette.filter((p) => p.category === cat);
                  if (items.length === 0) return null;
                  return (
                    <div key={cat}>
                      <div className="text-[10.5px] font-semibold uppercase tracking-[0.06em] text-[var(--text-faint)] px-1 mb-1.5">
                        {cat}
                      </div>
                      <div className="space-y-1">
                        {items.map((item) => (
                          <button
                            key={item.type}
                            type="button"
                            onClick={() => addFieldFromPalette(item)}
                            className="w-full px-2.5 py-2 rounded-lg text-left bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:border-[var(--accent)] hover:bg-[var(--accent-soft)] transition-colors group"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[12.5px] font-semibold text-[var(--text-primary)] group-hover:text-[var(--accent)]">
                                {item.label}
                              </span>
                              <Plus className="w-3.5 h-3.5 text-[var(--text-faint)] group-hover:text-[var(--accent)] shrink-0" />
                            </div>
                            <div className="text-[11px] text-[var(--text-muted)] leading-snug mt-0.5 line-clamp-1">
                              {item.description}
                            </div>
                          </button>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* CENTER: Ordered Field List */}
            <div
              className={`${
                mobilePane === 'fields' ? 'block flex-1' : 'hidden'
              } lg:block bg-[var(--bg-canvas)]/50 overflow-y-auto p-3.5 sm:p-4 min-h-0`}
            >
              <div className="flex items-center justify-between mb-3 px-1">
                <span className="text-[12px] font-semibold text-[var(--text-secondary)]">
                  Fields order ({draftLib.fields.length})
                </span>
                <span className="text-[11.5px] text-[var(--text-faint)]">
                  Tap a field to edit options
                </span>
              </div>
              <div className="space-y-1.5">
                {draftLib.fields.map((field, idx) => {
                  const selected = field.id === selectedFieldId;
                  return (
                    <div
                      key={field.id}
                      onClick={() => {
                        setSelectedFieldId(field.id);
                        setMobilePane('inspector');
                      }}
                      className={`px-3 py-2.5 rounded-xl border flex items-center gap-3 cursor-pointer transition-all ${
                        selected
                          ? 'bg-[var(--bg-surface)] border-[var(--accent)] ring-1 ring-[var(--accent)] shadow-xs'
                          : 'bg-[var(--bg-surface)] border-[var(--border-default)] hover:border-[var(--border-strong)]'
                      }`}
                    >
                      <div className="flex flex-col shrink-0">
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={(e) => {
                            e.stopPropagation();
                            moveField(idx, -1);
                          }}
                          className="p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)] disabled:opacity-20"
                          title="Move up"
                        >
                          <ArrowUp className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === draftLib.fields.length - 1}
                          onClick={(e) => {
                            e.stopPropagation();
                            moveField(idx, 1);
                          }}
                          className="p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)] disabled:opacity-20"
                          title="Move down"
                        >
                          <ArrowDown className="w-3 h-3" />
                        </button>
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="text-[13.5px] font-semibold text-[var(--text-primary)] truncate">
                            {field.label}
                          </span>
                          {field.isTitle && (
                            <span className="text-[10.5px] font-mono text-[var(--accent)]" title="Title field">
                              TITLE
                            </span>
                          )}
                          {field.required && (
                            <span className="text-[11px] font-semibold text-[var(--danger)]">*</span>
                          )}
                        </div>
                        <div className="text-[11.5px] text-[var(--text-muted)] font-mono truncate">
                          {field.type} · {field.section || 'Details'} · {field.key}
                        </div>
                      </div>

                      <div className="flex items-center gap-0.5 shrink-0">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setTitleField(field.id);
                          }}
                          className={`p-1.5 rounded-md transition-colors ${
                            field.isTitle
                              ? 'text-amber-500'
                              : 'text-[var(--text-faint)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                          }`}
                          title="Use as primary record title"
                        >
                          <Star className={`w-3.5 h-3.5 ${field.isTitle ? 'fill-amber-400' : ''}`} />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            duplicateField(field);
                          }}
                          className="p-1.5 rounded-md text-[var(--text-faint)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                          title="Duplicate field"
                        >
                          <Copy className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={draftLib.fields.length <= 1}
                          onClick={(e) => {
                            e.stopPropagation();
                            removeField(field.id);
                          }}
                          className="p-1.5 rounded-md text-[var(--text-faint)] hover:text-[var(--danger)] hover:bg-[var(--danger-soft)] disabled:opacity-20"
                          title="Delete field"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* RIGHT: Property Inspector */}
            <div
              className={`${
                mobilePane === 'inspector' ? 'block flex-1' : 'hidden'
              } lg:block border-l border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-y-auto p-4 space-y-5 min-h-0`}
            >
              {!selectedField ? (
                <p className="text-[13px] text-[var(--text-muted)]">Select a field to configure.</p>
              ) : (
                <>
                  <div className="pb-2 border-b border-[var(--border-subtle)]">
                    <div className="text-[11px] font-mono uppercase tracking-[0.06em] text-[var(--accent)]">
                      {selectedField.type}
                    </div>
                    <h3 className="text-[15px] font-bold text-[var(--text-primary)] truncate">
                      {selectedField.label}
                    </h3>
                  </div>

                  {/* General */}
                  <div className="space-y-3">
                    <div>
                      <label className="block text-[11.5px] font-medium text-[var(--text-secondary)] mb-1">
                        Field label
                      </label>
                      <input
                        type="text"
                        value={selectedField.label}
                        onChange={(e) => updateField(selectedField.id, { label: e.target.value })}
                        className={INPUT_SM}
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label className="block text-[11.5px] font-medium text-[var(--text-secondary)] mb-1">
                          Section
                        </label>
                        <input
                          type="text"
                          value={selectedField.section || ''}
                          onChange={(e) => updateField(selectedField.id, { section: e.target.value })}
                          placeholder="Details"
                          className={INPUT_SM}
                        />
                      </div>
                      <div>
                        <label className="block text-[11.5px] font-medium text-[var(--text-secondary)] mb-1">
                          Form width
                        </label>
                        <select
                          value={selectedField.width || 'half'}
                          onChange={(e) =>
                            updateField(selectedField.id, {
                              width: e.target.value as 'half' | 'full',
                            })
                          }
                          className={INPUT_SM}
                        >
                          <option value="half">Half (1 col)</option>
                          <option value="full">Full (2 cols)</option>
                        </select>
                      </div>
                    </div>
                    <div>
                      <label className="block text-[11.5px] font-medium text-[var(--text-secondary)] mb-1">
                        Help text
                      </label>
                      <input
                        type="text"
                        value={selectedField.helpText || ''}
                        onChange={(e) => updateField(selectedField.id, { helpText: e.target.value })}
                        placeholder="Optional guidance shown under the input"
                        className={INPUT_SM}
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2 text-[12px] text-[var(--text-secondary)] pt-1">
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={Boolean(selectedField.required)}
                          onChange={(e) => updateField(selectedField.id, { required: e.target.checked })}
                          className="accent-[var(--accent)]"
                        />
                        Required
                      </label>
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={Boolean(selectedField.readonly)}
                          onChange={(e) => updateField(selectedField.id, { readonly: e.target.checked })}
                          className="accent-[var(--accent)]"
                        />
                        Read-only
                      </label>
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={selectedField.showInTable !== false}
                          onChange={(e) =>
                            updateField(selectedField.id, { showInTable: e.target.checked })
                          }
                          className="accent-[var(--accent)]"
                        />
                        Show in Table
                      </label>
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={selectedField.showInCard !== false}
                          onChange={(e) =>
                            updateField(selectedField.id, { showInCard: e.target.checked })
                          }
                          className="accent-[var(--accent)]"
                        />
                        Show in Card
                      </label>
                    </div>
                  </div>

                  {/* RANGE OPTIONS */}
                  {selectedField.type === 'range' && (
                    <div className="pt-3 border-t border-[var(--border-subtle)] space-y-3">
                      <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--text-muted)]">
                        Range Slider Settings
                      </div>
                      <div className="grid grid-cols-3 gap-2">
                        <div>
                          <label className="block text-[11px] text-[var(--text-muted)] mb-1">Min</label>
                          <input
                            type="number"
                            value={selectedField.options?.min ?? 0}
                            onChange={(e) =>
                              updateFieldOptions(selectedField.id, {
                                min: Number(e.target.value),
                              })
                            }
                            className={`${INPUT_SM} font-mono`}
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] text-[var(--text-muted)] mb-1">Max</label>
                          <input
                            type="number"
                            value={selectedField.options?.max ?? 100}
                            onChange={(e) =>
                              updateFieldOptions(selectedField.id, {
                                max: Number(e.target.value),
                              })
                            }
                            className={`${INPUT_SM} font-mono`}
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] text-[var(--text-muted)] mb-1">Step</label>
                          <input
                            type="number"
                            min="0.01"
                            step="any"
                            value={selectedField.options?.step ?? 1}
                            onChange={(e) =>
                              updateFieldOptions(selectedField.id, {
                                step: Number(e.target.value),
                              })
                            }
                            className={`${INPUT_SM} font-mono`}
                          />
                        </div>
                      </div>
                      <div>
                        <label className="block text-[11px] text-[var(--text-muted)] mb-1">
                          Unit suffix (e.g. %, °C, km)
                        </label>
                        <input
                          type="text"
                          value={selectedField.options?.unit || ''}
                          onChange={(e) =>
                            updateFieldOptions(selectedField.id, { unit: e.target.value })
                          }
                          placeholder="%"
                          className={INPUT_SM}
                        />
                      </div>
                      <div className="flex flex-col gap-2 text-[12px] text-[var(--text-secondary)]">
                        <label className="flex items-center gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={selectedField.options?.showValue !== false}
                            onChange={(e) =>
                              updateFieldOptions(selectedField.id, { showValue: e.target.checked })
                            }
                            className="accent-[var(--accent)]"
                          />
                          Show live value label
                        </label>
                        <label className="flex items-center gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={selectedField.options?.showNumberInput !== false}
                            onChange={(e) =>
                              updateFieldOptions(selectedField.id, {
                                showNumberInput: e.target.checked,
                              })
                            }
                            className="accent-[var(--accent)]"
                          />
                          Show paired number input
                        </label>
                      </div>
                    </div>
                  )}

                  {/* CHOICE & MULTISELECT */}
                  {(selectedField.type === 'select' || selectedField.type === 'multiselect') && (
                    <div className="pt-3 border-t border-[var(--border-subtle)] space-y-3">
                      <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--text-muted)]">
                        Choices
                      </div>
                      {selectedField.type === 'select' && (
                        <div>
                          <label className="block text-[11px] text-[var(--text-muted)] mb-1">
                            Selector style
                          </label>
                          <select
                            value={selectedField.options?.displayMode || 'dropdown'}
                            onChange={(e) =>
                              updateFieldOptions(selectedField.id, {
                                displayMode: e.target.value as 'dropdown' | 'radio',
                              })
                            }
                            className={INPUT_SM}
                          >
                            <option value="dropdown">Dropdown selector</option>
                            <option value="radio">Radio buttons</option>
                          </select>
                        </div>
                      )}
                      <div>
                        <label className="block text-[11px] text-[var(--text-muted)] mb-1">
                          One option per line
                        </label>
                        <textarea
                          rows={5}
                          value={choicesText}
                          onChange={(e) => {
                            const raw = e.target.value;
                            setChoicesText(raw);
                            const list = raw
                              .split('\n')
                              .map((s) => s.trim())
                              .filter(Boolean);
                            updateFieldOptions(selectedField.id, { choices: list });
                          }}
                          placeholder={'Open\nIn Progress\nDone'}
                          className="w-full p-2.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] text-[12.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)] font-mono"
                        />
                      </div>
                    </div>
                  )}

                  {/* FILE / MEDIA MIME OPTIONS */}
                  {['file', 'camera', 'audio', 'video', 'signature'].includes(selectedField.type) && (
                    <div className="pt-3 border-t border-[var(--border-subtle)] space-y-3">
                      <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--text-muted)]">
                        MIME Types & Upload Rules
                      </div>
                      <div>
                        <label className="block text-[11px] text-[var(--text-muted)] mb-1">
                          Allowed MIME types (comma-separated)
                        </label>
                        <input
                          type="text"
                          value={mimeText}
                          onChange={(e) => {
                            const raw = e.target.value;
                            setMimeText(raw);
                            const list = raw
                              .split(',')
                              .map((s) => s.trim())
                              .filter(Boolean);
                            updateFieldOptions(selectedField.id, { allowedMimeTypes: list });
                          }}
                          placeholder="application/pdf, image/*"
                          className={`${INPUT_SM} font-mono`}
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-[var(--text-muted)] mb-1">
                          Allowed extensions (comma-separated)
                        </label>
                        <input
                          type="text"
                          value={extText}
                          onChange={(e) => {
                            const raw = e.target.value;
                            setExtText(raw);
                            const list = raw
                              .split(',')
                              .map((s) => s.trim())
                              .filter(Boolean);
                            updateFieldOptions(selectedField.id, { allowedExtensions: list });
                          }}
                          placeholder=".pdf, .png, .jpg"
                          className={`${INPUT_SM} font-mono`}
                        />
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="block text-[11px] text-[var(--text-muted)] mb-1">
                            Max size (MB)
                          </label>
                          <input
                            type="number"
                            min="1"
                            value={selectedField.options?.maxFileSizeMb ?? 25}
                            onChange={(e) =>
                              updateFieldOptions(selectedField.id, {
                                maxFileSizeMb: Number(e.target.value),
                              })
                            }
                            className={`${INPUT_SM} font-mono`}
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] text-[var(--text-muted)] mb-1">
                            Storage mode
                          </label>
                          <select
                            value={selectedField.options?.storageMode || 'managed'}
                            onChange={(e) =>
                              updateFieldOptions(selectedField.id, {
                                storageMode: e.target.value as 'managed' | 'blob',
                              })
                            }
                            className={INPUT_SM}
                          >
                            <option value="managed">Managed file</option>
                            <option value="blob">SQLite BLOB</option>
                          </select>
                        </div>
                      </div>
                      {selectedField.type === 'file' && (
                        <label className="flex items-center gap-2 text-[12px] text-[var(--text-secondary)] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={Boolean(selectedField.options?.multiple)}
                            onChange={(e) =>
                              updateFieldOptions(selectedField.id, { multiple: e.target.checked })
                            }
                            className="accent-[var(--accent)]"
                          />
                          Allow multiple files
                        </label>
                      )}
                    </div>
                  )}

                  {/* NUMBER FORMAT */}
                  {(selectedField.type === 'integer' || selectedField.type === 'real') && (
                    <div className="pt-3 border-t border-[var(--border-subtle)] space-y-3">
                      <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--text-muted)]">
                        Display Format
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <select
                          value={selectedField.options?.displayFormat || 'plain'}
                          onChange={(e) =>
                            updateFieldOptions(selectedField.id, {
                              displayFormat: e.target.value as 'plain' | 'currency' | 'percent',
                            })
                          }
                          className={INPUT_SM}
                        >
                          <option value="plain">Plain number</option>
                          <option value="currency">Currency</option>
                          <option value="percent">Percent</option>
                        </select>
                        {selectedField.options?.displayFormat === 'currency' && (
                          <input
                            type="text"
                            value={selectedField.options?.currencySymbol || '$'}
                            onChange={(e) =>
                              updateFieldOptions(selectedField.id, {
                                currencySymbol: e.target.value,
                              })
                            }
                            placeholder="$"
                            className={`${INPUT_SM} font-mono`}
                          />
                        )}
                      </div>
                    </div>
                  )}

                  {/* RATING */}
                  {selectedField.type === 'rating' && (
                    <div className="pt-3 border-t border-[var(--border-subtle)] grid grid-cols-2 gap-2">
                      <div>
                        <label className="block text-[11px] text-[var(--text-muted)] mb-1">Min</label>
                        <input
                          type="number"
                          value={selectedField.options?.min ?? 1}
                          onChange={(e) =>
                            updateFieldOptions(selectedField.id, { min: Number(e.target.value) })
                          }
                          className={`${INPUT_SM} font-mono`}
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-[var(--text-muted)] mb-1">Max</label>
                        <input
                          type="number"
                          min="2"
                          max="10"
                          value={selectedField.options?.max ?? 5}
                          onChange={(e) =>
                            updateFieldOptions(selectedField.id, { max: Number(e.target.value) })
                          }
                          className={`${INPUT_SM} font-mono`}
                        />
                      </div>
                    </div>
                  )}

                  {/* CHECKBOX */}
                  {selectedField.type === 'checkbox' && (
                    <div className="pt-3 border-t border-[var(--border-subtle)]">
                      <label className="flex items-center gap-2 text-[12px] text-[var(--text-secondary)] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={Boolean(selectedField.options?.allowNull)}
                          onChange={(e) =>
                            updateFieldOptions(selectedField.id, { allowNull: e.target.checked })
                          }
                          className="accent-[var(--accent)]"
                        />
                        Allow empty (unknown) third state
                      </label>
                    </div>
                  )}

                  {/* RELATION */}
                  {selectedField.type === 'relation' && (
                    <div className="pt-3 border-t border-[var(--border-subtle)] space-y-3">
                      <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--text-muted)]">
                        Relationship
                      </div>
                      <div>
                        <label className="block text-[11px] text-[var(--text-muted)] mb-1">
                          Target library
                        </label>
                        <select
                          value={selectedField.options?.targetLibraryId || ''}
                          onChange={(e) =>
                            updateFieldOptions(selectedField.id, {
                              targetLibraryId: e.target.value,
                            })
                          }
                          className={INPUT_SM}
                        >
                          <option value="">— Choose library —</option>
                          {otherLibraries.map((l) => (
                            <option key={l.id} value={l.id}>
                              {l.name}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11px] text-[var(--text-muted)] mb-1">
                          On delete behavior
                        </label>
                        <select
                          value={selectedField.options?.onDelete || 'SET NULL'}
                          onChange={(e) =>
                            updateFieldOptions(selectedField.id, {
                              onDelete: e.target.value as 'SET NULL' | 'RESTRICT' | 'CASCADE',
                            })
                          }
                          className={INPUT_SM}
                        >
                          <option value="SET NULL">Set null (keep child)</option>
                          <option value="RESTRICT">Restrict (block delete)</option>
                          <option value="CASCADE">Cascade (delete child)</option>
                        </select>
                      </div>
                    </div>
                  )}

                  {/* FORMULA */}
                  {selectedField.type === 'formula' && (
                    <div className="pt-3 border-t border-[var(--border-subtle)] space-y-2">
                      <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--text-muted)]">
                        Safe Formula Expression
                      </div>
                      <textarea
                        rows={3}
                        value={selectedField.options?.expression || ''}
                        onChange={(e) =>
                          updateFieldOptions(selectedField.id, { expression: e.target.value })
                        }
                        placeholder="e.g. ROUND({hours} * {rate}, 2)"
                        className="w-full p-2.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] text-[12.5px] text-[var(--text-primary)] font-mono outline-none focus:border-[var(--accent)]"
                      />
                      <p className="text-[11px] text-[var(--text-faint)]">
                        Reference fields with {'{field_key}'}. Supports + - * /, ROUND, ABS, MIN, MAX, IF, UPPER, LOWER.
                      </p>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        ) : (
          /* LIBRARY SETTINGS TAB */
          <div className="flex-1 overflow-y-auto p-6 max-w-2xl mx-auto w-full space-y-6">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-[12px] font-medium text-[var(--text-secondary)] mb-1">
                  Library name
                </label>
                <input
                  type="text"
                  value={draftLib.name}
                  onChange={(e) => setDraftLib({ ...draftLib, name: e.target.value })}
                  className={INPUT_SM}
                />
              </div>
              <div>
                <label className="block text-[12px] font-medium text-[var(--text-secondary)] mb-1">
                  Single record label
                </label>
                <input
                  type="text"
                  value={draftLib.singularName}
                  onChange={(e) => setDraftLib({ ...draftLib, singularName: e.target.value })}
                  className={INPUT_SM}
                />
              </div>
              <div>
                <label className="block text-[12px] font-medium text-[var(--text-secondary)] mb-1">
                  Group
                </label>
                <input
                  type="text"
                  value={draftLib.group}
                  onChange={(e) => setDraftLib({ ...draftLib, group: e.target.value })}
                  className={INPUT_SM}
                />
              </div>
              <div>
                <label className="block text-[12px] font-medium text-[var(--text-secondary)] mb-1">
                  Default view
                </label>
                <select
                  value={draftLib.defaultView}
                  onChange={(e) =>
                    setDraftLib({ ...draftLib, defaultView: e.target.value as ViewMode })
                  }
                  className={INPUT_SM}
                >
                  <option value="table">Table</option>
                  <option value="kanban">Kanban Board</option>
                  <option value="gallery">Cards / Gallery</option>
                  <option value="calendar">Calendar</option>
                  <option value="charts">Charts</option>
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="block text-[12px] font-medium text-[var(--text-secondary)] mb-1">
                  Description
                </label>
                <input
                  type="text"
                  value={draftLib.description}
                  onChange={(e) => setDraftLib({ ...draftLib, description: e.target.value })}
                  className={INPUT_SM}
                />
              </div>
              <div>
                <label className="block text-[12px] font-medium text-[var(--text-secondary)] mb-1">
                  Kanban grouping field
                </label>
                <select
                  value={draftLib.kanbanFieldKey || ''}
                  onChange={(e) =>
                    setDraftLib({ ...draftLib, kanbanFieldKey: e.target.value || undefined })
                  }
                  className={INPUT_SM}
                >
                  <option value="">Auto (first choice field)</option>
                  {selectFields.map((f) => (
                    <option key={f.id} value={f.key}>
                      {f.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[12px] font-medium text-[var(--text-secondary)] mb-1">
                  Calendar date field
                </label>
                <select
                  value={draftLib.calendarFieldKey || ''}
                  onChange={(e) =>
                    setDraftLib({ ...draftLib, calendarFieldKey: e.target.value || undefined })
                  }
                  className={INPUT_SM}
                >
                  <option value="">Auto (first date field)</option>
                  {dateFields.map((f) => (
                    <option key={f.id} value={f.key}>
                      {f.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-[12px] font-medium text-[var(--text-secondary)] mb-1.5">
                  Icon
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {LIBRARY_ICON_OPTIONS.map((opt) => (
                    <button
                      key={opt.name}
                      type="button"
                      onClick={() => setDraftLib({ ...draftLib, icon: opt.name })}
                      className={`w-8 h-8 rounded-lg flex items-center justify-center border ${
                        draftLib.icon === opt.name
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                          : 'border-[var(--border-default)] text-[var(--text-secondary)]'
                      }`}
                    >
                      <LibraryIcon name={opt.name} className="w-4 h-4" />
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label className="block text-[12px] font-medium text-[var(--text-secondary)] mb-1.5">
                  Accent color
                </label>
                <div className="flex flex-wrap gap-2 items-center h-8">
                  {LIBRARY_COLORS.map((hex) => (
                    <button
                      key={hex}
                      type="button"
                      onClick={() => setDraftLib({ ...draftLib, color: hex })}
                      className={`w-6 h-6 rounded-full ${
                        draftLib.color === hex ? 'ring-2 ring-offset-2 ring-[var(--accent)]' : ''
                      }`}
                      style={{ backgroundColor: hex }}
                    >
                      {draftLib.color === hex && <Check className="w-3.5 h-3.5 text-white mx-auto" />}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Lock / Unlock deletion */}
            <div className="p-4 rounded-xl border border-[var(--border-default)] bg-[var(--bg-canvas)] flex items-center justify-between gap-4">
              <div>
                <div className="text-[13.5px] font-semibold text-[var(--text-primary)] flex items-center gap-2">
                  {draftLib.locked ? (
                    <Lock className="w-4 h-4 text-amber-500" />
                  ) : (
                    <Unlock className="w-4 h-4 text-[var(--text-muted)]" />
                  )}
                  {draftLib.locked ? 'Deletion protected (Locked)' : 'Deletion unlocked'}
                </div>
                <p className="text-[12px] text-[var(--text-muted)] mt-0.5">
                  Lock a library to prevent accidental deletion in Design Mode or Settings.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDraftLib({ ...draftLib, locked: !draftLib.locked })}
                className="h-8 px-3 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] text-[12.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] shrink-0"
              >
                {draftLib.locked ? 'Unlock' : 'Lock'}
              </button>
            </div>

            {/* Danger zone */}
            <div className="p-4 rounded-xl border border-[var(--danger)]/30 bg-[var(--danger-soft)]/50 space-y-3">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <div className="text-[13.5px] font-semibold text-[var(--danger)]">
                    Delete library
                  </div>
                  <p className="text-[12px] text-[var(--text-secondary)]">
                    {draftLib.locked
                      ? 'Unlock this library above before deleting it.'
                      : `Removes "${draftLib.name}" and all ${recordCount} records.`}
                  </p>
                </div>
                {!confirmDelete && (
                  <button
                    type="button"
                    disabled={Boolean(draftLib.locked)}
                    onClick={() => setConfirmDelete(true)}
                    className="h-8 px-3 rounded-lg bg-[var(--danger)] text-white text-[12.5px] font-medium disabled:opacity-40 shrink-0"
                  >
                    Delete
                  </button>
                )}
              </div>
              {confirmDelete && !draftLib.locked && (
                <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--danger)]/20">
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(false)}
                    className="h-8 px-3 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-default)] text-[12.5px] font-medium text-[var(--text-primary)]"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeleteLibrary(draftLib.id)}
                    className="h-8 px-3 rounded-lg bg-[var(--danger)] text-white text-[12.5px] font-semibold"
                  >
                    Confirm Delete
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
