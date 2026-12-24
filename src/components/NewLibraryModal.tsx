/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState } from 'react';
import { Check, Plus, X } from 'lucide-react';
import { LIBRARY_TEMPLATES, LibraryTemplate } from '../data/libraryTemplates';
import {
  LIBRARY_COLORS,
  LibraryDef,
  LibraryIconName,
  uid,
} from '../types/database';
import { LIBRARY_ICON_OPTIONS, LibraryIcon } from './LibraryIcon';

interface NewLibraryModalProps {
  initialTemplateId?: string;
  existingGroups: string[];
  onClose: () => void;
  onCreate: (lib: LibraryDef) => void;
}

export function NewLibraryModal({
  initialTemplateId,
  existingGroups,
  onClose,
  onCreate,
}: NewLibraryModalProps) {
  const initialTemplate =
    LIBRARY_TEMPLATES.find((t) => t.id === initialTemplateId) || LIBRARY_TEMPLATES[0];

  const [templateId, setTemplateId] = useState(initialTemplate.id);
  const [name, setName] = useState(
    initialTemplate.id === 'blank' ? '' : initialTemplate.name
  );
  const [singularName, setSingularName] = useState(
    initialTemplate.id === 'blank' ? 'Record' : initialTemplate.singularName
  );
  const [group, setGroup] = useState(initialTemplate.group || 'My Libraries');
  const [description, setDescription] = useState(initialTemplate.description);
  const [icon, setIcon] = useState<LibraryIconName>(initialTemplate.icon);
  const [color, setColor] = useState(initialTemplate.color);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const applyTemplate = (tpl: LibraryTemplate) => {
    setTemplateId(tpl.id);
    setName(tpl.id === 'blank' ? '' : tpl.name);
    setSingularName(tpl.singularName);
    setGroup(tpl.group || 'My Libraries');
    setDescription(tpl.description);
    setIcon(tpl.icon);
    setColor(tpl.color);
    setError(null);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = name.trim();
    if (!cleanName) {
      setError('Give your library a name.');
      return;
    }
    const tpl = LIBRARY_TEMPLATES.find((t) => t.id === templateId) || LIBRARY_TEMPLATES[0];
    const now = new Date().toISOString();
    const newLib: LibraryDef = {
      id: uid('lib'),
      name: cleanName,
      singularName: singularName.trim() || cleanName.replace(/s$/i, '') || 'Record',
      group: group.trim() || 'My Libraries',
      icon,
      color,
      description: description.trim() || `${cleanName} library`,
      isStarter: false,
      locked: false,
      defaultView: tpl.defaultView,
      kanbanFieldKey: tpl.kanbanFieldKey,
      calendarFieldKey: tpl.calendarFieldKey,
      fields: tpl.buildFields(),
      createdAt: now,
      updatedAt: now,
    };
    onCreate(newLib);
  };

  const groupSuggestions = Array.from(
    new Set(['My Libraries', 'Operations', 'Field Work', 'Sales', 'Finance', ...existingGroups])
  );

  return (
    <div
      className="fixed inset-0 z-50 bg-black/40 backdrop-blur-[1px] flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-label="Create new library"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[680px] max-h-[90vh] rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-default)] shadow-2xl flex flex-col overflow-hidden"
      >
        <div className="px-5 py-4 border-b border-[var(--border-subtle)] flex items-center justify-between">
          <div>
            <h2 className="text-[16px] font-bold text-[var(--text-primary)]">
              Create new library
            </h2>
            <p className="text-[12.5px] text-[var(--text-muted)]">
              Start blank or pick a template and customize its fields anytime.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-lg hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] flex items-center justify-center"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-5 space-y-5">
          {/* Template picker */}
          <div>
            <label className="block text-[12px] font-semibold text-[var(--text-secondary)] mb-2">
              Template
            </label>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
              {LIBRARY_TEMPLATES.map((tpl) => {
                const active = tpl.id === templateId;
                return (
                  <button
                    key={tpl.id}
                    type="button"
                    onClick={() => applyTemplate(tpl)}
                    className={`p-3 rounded-xl border text-left transition-all ${
                      active
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                        : 'border-[var(--border-default)] bg-[var(--bg-canvas)] hover:border-[var(--border-strong)]'
                    }`}
                  >
                    <div className="flex items-center justify-between mb-2">
                      <div
                        className="w-7 h-7 rounded-lg flex items-center justify-center text-white"
                        style={{ backgroundColor: tpl.color }}
                      >
                        <LibraryIcon name={tpl.icon} className="w-3.5 h-3.5" />
                      </div>
                      {active && <Check className="w-4 h-4 text-[var(--accent)]" />}
                    </div>
                    <div className="text-[13px] font-semibold text-[var(--text-primary)] truncate">
                      {tpl.name}
                    </div>
                    <div className="text-[11.5px] text-[var(--text-muted)] line-clamp-2 mt-0.5 leading-snug">
                      {tpl.description}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {error && (
            <div className="px-3 py-2 rounded-lg bg-[var(--danger-soft)] text-[13px] text-[var(--danger)]">
              {error}
            </div>
          )}

          {/* Core info */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-[12px] font-medium text-[var(--text-secondary)] mb-1">
                Library name <span className="text-[var(--danger)]">*</span>
              </label>
              <input
                type="text"
                autoFocus
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  setError(null);
                }}
                placeholder="e.g. Equipment Inspections"
                className="w-full h-9 px-3 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] text-[13.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
              />
            </div>

            <div>
              <label className="block text-[12px] font-medium text-[var(--text-secondary)] mb-1">
                Single record label
              </label>
              <input
                type="text"
                value={singularName}
                onChange={(e) => setSingularName(e.target.value)}
                placeholder="e.g. Inspection"
                className="w-full h-9 px-3 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] text-[13.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
              />
            </div>

            <div>
              <label className="block text-[12px] font-medium text-[var(--text-secondary)] mb-1">
                Group
              </label>
              <input
                type="text"
                list="fb-group-suggestions"
                value={group}
                onChange={(e) => setGroup(e.target.value)}
                placeholder="My Libraries"
                className="w-full h-9 px-3 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] text-[13.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
              />
              <datalist id="fb-group-suggestions">
                {groupSuggestions.map((g) => (
                  <option key={g} value={g} />
                ))}
              </datalist>
            </div>

            <div>
              <label className="block text-[12px] font-medium text-[var(--text-secondary)] mb-1">
                Description
              </label>
              <input
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Short summary..."
                className="w-full h-9 px-3 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] text-[13.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
              />
            </div>
          </div>

          {/* Icon & Accent Color */}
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
                    onClick={() => setIcon(opt.name)}
                    title={opt.label}
                    className={`w-8 h-8 rounded-lg flex items-center justify-center border transition-colors ${
                      icon === opt.name
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                        : 'border-[var(--border-default)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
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
                    onClick={() => setColor(hex)}
                    className={`w-6 h-6 rounded-full transition-transform ${
                      color === hex ? 'ring-2 ring-offset-2 ring-[var(--accent)] scale-110' : 'hover:scale-105'
                    }`}
                    style={{ backgroundColor: hex }}
                    aria-label={`Color ${hex}`}
                  />
                ))}
              </div>
            </div>
          </div>

          <div className="pt-3 border-t border-[var(--border-subtle)] flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="h-9 px-4 rounded-lg border border-[var(--border-default)] text-[13px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="h-9 px-4 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[13px] font-semibold inline-flex items-center gap-1.5"
            >
              <Plus className="w-4 h-4" />
              Create Library
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
