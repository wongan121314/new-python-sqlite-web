/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Code2,
  Copy,
  History,
  Play,
  Plus,
  Sparkles,
  Trash2,
  Workflow,
  X,
} from 'lucide-react';
import { LibraryDef, RecordRow, summarizeRecordTitle, uid } from '../types/database';
import {
  DEFAULT_SCRIPT_TEMPLATE,
  FieldMapping,
  TRIGGER_EVENT_LABELS,
  TRIGGER_OP_LABELS,
  TriggerAction,
  TriggerActionType,
  TriggerCondition,
  TriggerConditionOp,
  TriggerEvent,
  TriggerExecutionResult,
  TriggerLogEntry,
  TriggerMode,
  TriggerRule,
  executeTriggersForEvent,
} from '../utils/triggerEngine';

interface EventsTriggersPanelProps {
  libraries: LibraryDef[];
  records: Record<string, RecordRow[]>;
  triggers: TriggerRule[];
  triggerLogs: TriggerLogEntry[];
  onSaveTrigger: (rule: TriggerRule) => void;
  onToggleTrigger: (ruleId: string) => void;
  onDuplicateTrigger: (ruleId: string) => void;
  onDeleteTrigger: (ruleId: string) => void;
  onClearLogs: () => void;
}

const INPUT_BASE =
  'w-full h-9 px-3 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-faint)] outline-none focus:border-[var(--accent)] transition-colors';

const SELECT_BASE =
  'w-full h-9 px-2.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] text-[13px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)] transition-colors';

function buildEmptyRule(libraries: LibraryDef[]): TriggerRule {
  const source = libraries[0];
  const target = libraries[1] || libraries[0];
  const firstField = source?.fields[0]?.key || '';
  const targetField = target?.fields[0]?.key || '';
  const now = new Date().toISOString();
  return {
    id: uid('trg'),
    name: '',
    description: '',
    enabled: true,
    sourceLibraryId: source?.id || '',
    event: 'after_create',
    mode: 'visual',
    matchAll: true,
    conditions: firstField
      ? [{ id: uid('cnd'), fieldKey: firstField, op: 'equals', value: '' }]
      : [],
    actions: target
      ? [
          {
            id: uid('act'),
            type: 'add_record',
            targetLibraryId: target.id,
            fieldMappings: targetField
              ? [
                  {
                    id: uid('fm'),
                    targetFieldKey: targetField,
                    valueTemplate: firstField ? `{{${firstField}}}` : '',
                  },
                ]
              : [],
          },
        ]
      : [{ id: uid('act'), type: 'notify', message: 'Trigger matched!' }],
    script: DEFAULT_SCRIPT_TEMPLATE,
    createdAt: now,
    updatedAt: now,
    runCount: 0,
  };
}

export function EventsTriggersPanel({
  libraries,
  records,
  triggers,
  triggerLogs,
  onSaveTrigger,
  onToggleTrigger,
  onDuplicateTrigger,
  onDeleteTrigger,
  onClearLogs,
}: EventsTriggersPanelProps) {
  const [editingRule, setEditingRule] = useState<TriggerRule | null>(null);
  const [isNewRule, setIsNewRule] = useState(false);
  const [testRecordId, setTestRecordId] = useState<string>('');
  const [testResult, setTestResult] = useState<TriggerExecutionResult | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const sourceLib = useMemo(
    () =>
      editingRule
        ? libraries.find((l) => l.id === editingRule.sourceLibraryId) || libraries[0]
        : libraries[0],
    [editingRule, libraries]
  );

  const sourceRows = sourceLib ? records[sourceLib.id] || [] : [];

  const openNewBuilder = (mode: TriggerMode = 'visual') => {
    const base = buildEmptyRule(libraries);
    base.mode = mode;
    setEditingRule(base);
    setIsNewRule(true);
    setTestResult(null);
    setFormError(null);
    setTestRecordId((records[base.sourceLibraryId] || [])[0]?.__id || '');
  };

  const openEditBuilder = (rule: TriggerRule) => {
    const copy: TriggerRule = JSON.parse(JSON.stringify(rule));
    setEditingRule(copy);
    setIsNewRule(false);
    setTestResult(null);
    setFormError(null);
    setTestRecordId((records[copy.sourceLibraryId] || [])[0]?.__id || '');
  };

  const updateDraft = (patch: Partial<TriggerRule>) => {
    setEditingRule((prev) => (prev ? { ...prev, ...patch } : prev));
    setFormError(null);
    setTestResult(null);
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingRule) return;
    if (!editingRule.name.trim()) {
      setFormError('Give this trigger a descriptive name.');
      return;
    }
    if (!editingRule.sourceLibraryId) {
      setFormError('Select a source library.');
      return;
    }
    onSaveTrigger({
      ...editingRule,
      name: editingRule.name.trim(),
      description: editingRule.description?.trim() || '',
      updatedAt: new Date().toISOString(),
    });
    setEditingRule(null);
    setTestResult(null);
    setFormError(null);
  };

  const handleRunDryTest = () => {
    if (!editingRule || !sourceLib) return;
    const sampleRow =
      sourceRows.find((r) => r.__id === testRecordId) || sourceRows[0] || null;
    const draftPayload: Record<string, any> = sampleRow
      ? { ...sampleRow }
      : {};
    if (!sampleRow) {
      sourceLib.fields.forEach((f) => {
        draftPayload[f.key] = f.type === 'integer' || f.type === 'real' ? 10 : 'Sample';
      });
    }
    const res = executeTriggersForEvent({
      event: editingRule.event,
      sourceLibrary: sourceLib,
      recordDraft: draftPayload,
      previousRecord: sampleRow,
      recordId: sampleRow?.__id || 'sample_id',
      rules: [],
      allLibraries: libraries,
      onlyRule: { ...editingRule, enabled: true, name: editingRule.name || 'Draft trigger' },
    });
    setTestResult(res);
  };

  /* ---- Visual Condition helpers ---- */
  const addCondition = () => {
    if (!editingRule || !sourceLib) return;
    const firstKey = sourceLib.fields[0]?.key || '';
    updateDraft({
      conditions: [
        ...editingRule.conditions,
        { id: uid('cnd'), fieldKey: firstKey, op: 'equals', value: '' },
      ],
    });
  };

  const updateCondition = (id: string, patch: Partial<TriggerCondition>) => {
    if (!editingRule) return;
    updateDraft({
      conditions: editingRule.conditions.map((c) => (c.id === id ? { ...c, ...patch } : c)),
    });
  };

  const removeCondition = (id: string) => {
    if (!editingRule) return;
    updateDraft({
      conditions: editingRule.conditions.filter((c) => c.id !== id),
    });
  };

  /* ---- Visual Action helpers ---- */
  const addAction = (type: TriggerActionType = 'add_record') => {
    if (!editingRule) return;
    const fallbackTarget = libraries.find((l) => l.id !== editingRule.sourceLibraryId) || libraries[0];
    const firstTargetField = fallbackTarget?.fields[0]?.key || '';
    const firstSourceField = sourceLib?.fields[0]?.key || '';
    const act: TriggerAction =
      type === 'add_record'
        ? {
            id: uid('act'),
            type: 'add_record',
            targetLibraryId: fallbackTarget?.id,
            fieldMappings: firstTargetField
              ? [
                  {
                    id: uid('fm'),
                    targetFieldKey: firstTargetField,
                    valueTemplate: firstSourceField ? `{{${firstSourceField}}}` : '',
                  },
                ]
              : [],
          }
        : type === 'set_field'
        ? { id: uid('act'), type: 'set_field', fieldKey: firstSourceField, valueTemplate: '' }
        : { id: uid('act'), type, message: '' };
    updateDraft({ actions: [...editingRule.actions, act] });
  };

  const updateAction = (id: string, patch: Partial<TriggerAction>) => {
    if (!editingRule) return;
    updateDraft({
      actions: editingRule.actions.map((a) => (a.id === id ? { ...a, ...patch } : a)),
    });
  };

  const removeAction = (id: string) => {
    if (!editingRule) return;
    updateDraft({
      actions: editingRule.actions.filter((a) => a.id !== id),
    });
  };

  const addFieldMapping = (actionId: string, targetLib: LibraryDef | undefined) => {
    if (!editingRule || !targetLib) return;
    updateDraft({
      actions: editingRule.actions.map((a) => {
        if (a.id !== actionId) return a;
        const used = new Set((a.fieldMappings || []).map((m) => m.targetFieldKey));
        const nextField = targetLib.fields.find((f) => !used.has(f.key)) || targetLib.fields[0];
        return {
          ...a,
          fieldMappings: [
            ...(a.fieldMappings || []),
            { id: uid('fm'), targetFieldKey: nextField?.key || '', valueTemplate: '' },
          ],
        };
      }),
    });
  };

  const updateFieldMapping = (
    actionId: string,
    mappingId: string,
    patch: Partial<FieldMapping>
  ) => {
    if (!editingRule) return;
    updateDraft({
      actions: editingRule.actions.map((a) =>
        a.id !== actionId
          ? a
          : {
              ...a,
              fieldMappings: (a.fieldMappings || []).map((fm) =>
                fm.id === mappingId ? { ...fm, ...patch } : fm
              ),
            }
      ),
    });
  };

  const removeFieldMapping = (actionId: string, mappingId: string) => {
    if (!editingRule) return;
    updateDraft({
      actions: editingRule.actions.map((a) =>
        a.id !== actionId
          ? a
          : {
              ...a,
              fieldMappings: (a.fieldMappings || []).filter((fm) => fm.id !== mappingId),
            }
      ),
    });
  };

  const insertScriptSnippet = (snippet: string) => {
    if (!editingRule) return;
    updateDraft({
      script: `${editingRule.script.trimEnd()}\n${snippet}`,
    });
  };

  return (
    <div className="space-y-6">
      {/* Header / quick create */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="space-y-0.5">
          <h2 className="text-[16px] font-semibold text-[var(--text-primary)]">
            Events &amp; Triggers
          </h2>
          <p className="text-[13px] text-[var(--text-muted)]">
            Automate cross-library workflows—like auto-adding a record to another library when
            conditions match—using visual rules or safe JavaScript-style scripts.
          </p>
        </div>
        {!editingRule && (
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => openNewBuilder('script')}
              className="h-9 px-3.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-[12.5px] font-medium text-[var(--text-primary)] inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Code2 className="w-3.5 h-3.5" />
              New JS Script
            </button>
            <button
              type="button"
              onClick={() => openNewBuilder('visual')}
              className="h-9 px-4 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[12.5px] font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              New Trigger
            </button>
          </div>
        )}
      </div>

      {/* Builder form */}
      {editingRule && (
        <form
          onSubmit={handleSave}
          className="rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-default)] p-4 sm:p-6 space-y-5"
        >
          <div className="flex items-center justify-between gap-3 pb-3 border-b border-[var(--border-subtle)]">
            <h3 className="text-[15px] font-bold text-[var(--text-primary)]">
              {isNewRule ? 'Create Trigger' : `Edit: ${editingRule.name || 'Trigger'}`}
            </h3>
            <button
              type="button"
              onClick={() => {
                setEditingRule(null);
                setTestResult(null);
              }}
              className="w-8 h-8 rounded-lg hover:bg-[var(--bg-hover)] flex items-center justify-center text-[var(--text-secondary)] cursor-pointer"
              aria-label="Cancel trigger editor"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {formError && (
            <div className="px-3.5 py-2.5 rounded-lg bg-[var(--danger-soft)] border border-[var(--danger)]/25 text-[13px] text-[var(--danger)]">
              {formError}
            </div>
          )}

          {/* Basic info */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="sm:col-span-2">
              <label
                htmlFor="trg-name"
                className="block text-[12px] font-medium text-[var(--text-secondary)] mb-1"
              >
                Trigger name
              </label>
              <input
                id="trg-name"
                type="text"
                value={editingRule.name}
                onChange={(e) => updateDraft({ name: e.target.value })}
                placeholder="e.g. Auto-create Task when Field Log fails"
                className={INPUT_BASE}
              />
            </div>

            <div>
              <label
                htmlFor="trg-source-lib"
                className="block text-[12px] font-medium text-[var(--text-secondary)] mb-1"
              >
                When a record in library
              </label>
              <select
                id="trg-source-lib"
                value={editingRule.sourceLibraryId}
                onChange={(e) => {
                  const nextLibId = e.target.value;
                  const nextLib = libraries.find((l) => l.id === nextLibId);
                  updateDraft({
                    sourceLibraryId: nextLibId,
                    conditions: nextLib?.fields[0]
                      ? [{ id: uid('cnd'), fieldKey: nextLib.fields[0].key, op: 'equals', value: '' }]
                      : [],
                  });
                  setTestRecordId((records[nextLibId] || [])[0]?.__id || '');
                }}
                className={SELECT_BASE}
              >
                {libraries.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="trg-event"
                className="block text-[12px] font-medium text-[var(--text-secondary)] mb-1"
              >
                Event occurs
              </label>
              <select
                id="trg-event"
                value={editingRule.event}
                onChange={(e) => updateDraft({ event: e.target.value as TriggerEvent })}
                className={SELECT_BASE}
              >
                {(Object.keys(TRIGGER_EVENT_LABELS) as TriggerEvent[]).map((ev) => (
                  <option key={ev} value={ev}>
                    {TRIGGER_EVENT_LABELS[ev]}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Mode switcher */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-1 p-1 rounded-lg bg-[var(--bg-subtle)] w-fit">
              <button
                type="button"
                onClick={() => updateDraft({ mode: 'visual' })}
                className={`px-3 py-1.5 rounded-md text-[12.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
                  editingRule.mode === 'visual'
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Workflow className="w-3.5 h-3.5" />
                Visual Builder
              </button>
              <button
                type="button"
                onClick={() => updateDraft({ mode: 'script' })}
                className={`px-3 py-1.5 rounded-md text-[12.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
                  editingRule.mode === 'script'
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Code2 className="w-3.5 h-3.5" />
                JavaScript Sandbox
              </button>
            </div>

            <label className="inline-flex items-center gap-2 text-[12.5px] text-[var(--text-secondary)] cursor-pointer">
              <input
                type="checkbox"
                checked={editingRule.enabled}
                onChange={(e) => updateDraft({ enabled: e.target.checked })}
                className="accent-[var(--accent)] w-4 h-4"
              />
              Active immediately after saving
            </label>
          </div>

          {/* VISUAL BUILDER */}
          {editingRule.mode === 'visual' ? (
            <div className="space-y-5">
              {/* Conditions */}
              <div className="space-y-3 pt-2 border-t border-[var(--border-subtle)]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                      Conditions
                    </span>
                    <select
                      aria-label="Condition match logic"
                      value={editingRule.matchAll ? 'all' : 'any'}
                      onChange={(e) => updateDraft({ matchAll: e.target.value === 'all' })}
                      className="h-7 px-2 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[12px] text-[var(--text-primary)]"
                    >
                      <option value="all">Match ALL (AND)</option>
                      <option value="any">Match ANY (OR)</option>
                    </select>
                  </div>
                  <button
                    type="button"
                    onClick={addCondition}
                    className="h-8 px-2.5 rounded-lg text-[12px] font-medium text-[var(--accent)] hover:bg-[var(--accent-soft)] inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add Condition
                  </button>
                </div>

                {editingRule.conditions.length === 0 ? (
                  <p className="text-[12.5px] text-[var(--text-muted)]">
                    No conditions set — this trigger will run for every matching event.
                  </p>
                ) : (
                  <div className="space-y-2.5">
                    {editingRule.conditions.map((cnd) => {
                      const hideValue =
                        cnd.op === 'is_empty' ||
                        cnd.op === 'is_not_empty' ||
                        cnd.op === 'changed';
                      return (
                        <div
                          key={cnd.id}
                          className="grid grid-cols-1 sm:grid-cols-[1fr_160px_1fr_auto] gap-2 items-center"
                        >
                          <select
                            aria-label="Condition field"
                            value={cnd.fieldKey}
                            onChange={(e) =>
                              updateCondition(cnd.id, { fieldKey: e.target.value })
                            }
                            className={SELECT_BASE}
                          >
                            {(sourceLib?.fields || []).map((f) => (
                              <option key={f.id} value={f.key}>
                                {f.label} ({f.key})
                              </option>
                            ))}
                          </select>
                          <select
                            aria-label="Condition operator"
                            value={cnd.op}
                            onChange={(e) =>
                              updateCondition(cnd.id, {
                                op: e.target.value as TriggerConditionOp,
                              })
                            }
                            className={SELECT_BASE}
                          >
                            {(Object.keys(TRIGGER_OP_LABELS) as TriggerConditionOp[]).map((op) => (
                              <option key={op} value={op}>
                                {TRIGGER_OP_LABELS[op]}
                              </option>
                            ))}
                          </select>
                          {!hideValue ? (
                            <input
                              type="text"
                              aria-label="Condition value"
                              value={cnd.value}
                              onChange={(e) =>
                                updateCondition(cnd.id, { value: e.target.value })
                              }
                              placeholder="Value to match..."
                              className={INPUT_BASE}
                            />
                          ) : (
                            <div className="hidden sm:block text-[12px] text-[var(--text-faint)] px-2">
                              No value needed
                            </div>
                          )}
                          <button
                            type="button"
                            onClick={() => removeCondition(cnd.id)}
                            className="h-9 w-9 rounded-lg border border-[var(--border-default)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] text-[var(--text-muted)] flex items-center justify-center shrink-0 justify-self-end cursor-pointer"
                            aria-label="Remove condition"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Actions */}
              <div className="space-y-3 pt-3 border-t border-[var(--border-subtle)]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                    Actions
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => addAction('add_record')}
                      className="h-8 px-2.5 rounded-lg border border-[var(--border-default)] hover:bg-[var(--bg-hover)] text-[12px] font-medium text-[var(--text-primary)] inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" /> Add Record
                    </button>
                    <button
                      type="button"
                      onClick={() => addAction('set_field')}
                      className="h-8 px-2.5 rounded-lg border border-[var(--border-default)] hover:bg-[var(--bg-hover)] text-[12px] font-medium text-[var(--text-primary)] cursor-pointer"
                    >
                      + Set Field
                    </button>
                    <button
                      type="button"
                      onClick={() => addAction('notify')}
                      className="h-8 px-2.5 rounded-lg border border-[var(--border-default)] hover:bg-[var(--bg-hover)] text-[12px] font-medium text-[var(--text-primary)] cursor-pointer"
                    >
                      + Notify
                    </button>
                    <button
                      type="button"
                      onClick={() => addAction('reject')}
                      className="h-8 px-2.5 rounded-lg border border-[var(--border-default)] hover:bg-[var(--bg-hover)] text-[12px] font-medium text-[var(--text-primary)] cursor-pointer"
                    >
                      + Block Save
                    </button>
                  </div>
                </div>

                {editingRule.actions.length === 0 ? (
                  <p className="text-[12.5px] text-[var(--text-muted)]">
                    Add at least one action above.
                  </p>
                ) : (
                  <div className="space-y-3">
                    {editingRule.actions.map((act, idx) => {
                      const targetLib = libraries.find((l) => l.id === act.targetLibraryId);
                      return (
                        <div
                          key={act.id}
                          className="rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] p-3.5 space-y-3"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                              {idx + 1}.{' '}
                              {act.type === 'add_record'
                                ? 'Auto-add record to library'
                                : act.type === 'set_field'
                                ? 'Update field on current record'
                                : act.type === 'notify'
                                ? 'Show notification banner'
                                : act.type === 'log_activity'
                                ? 'Write activity log entry'
                                : 'Block save with error'}
                            </span>
                            <button
                              type="button"
                              onClick={() => removeAction(act.id)}
                              className="h-7 px-2 rounded-md text-[12px] text-[var(--danger)] hover:bg-[var(--danger-soft)] inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" /> Remove
                            </button>
                          </div>

                          {act.type === 'add_record' && (
                            <div className="space-y-3">
                              <div className="max-w-xs">
                                <label className="block text-[11.5px] text-[var(--text-muted)] mb-1">
                                  Target library
                                </label>
                                <select
                                  value={act.targetLibraryId || ''}
                                  onChange={(e) => {
                                    const nextId = e.target.value;
                                    const nextTgt = libraries.find((l) => l.id === nextId);
                                    updateAction(act.id, {
                                      targetLibraryId: nextId,
                                      fieldMappings: nextTgt?.fields[0]
                                        ? [
                                            {
                                              id: uid('fm'),
                                              targetFieldKey: nextTgt.fields[0].key,
                                              valueTemplate: '',
                                            },
                                          ]
                                        : [],
                                    });
                                  }}
                                  className={SELECT_BASE}
                                >
                                  {libraries.map((l) => (
                                    <option key={l.id} value={l.id}>
                                      {l.name}
                                    </option>
                                  ))}
                                </select>
                              </div>

                              <div className="space-y-2">
                                <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[var(--text-muted)]">
                                  <span>
                                    Field mappings (use <code className="font-mono">{`{{field_key}}`}</code>,{' '}
                                    <code className="font-mono">{`{{today}}`}</code>,{' '}
                                    <code className="font-mono">{`{{source_id}}`}</code>)
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => addFieldMapping(act.id, targetLib)}
                                    className="text-[var(--accent)] font-medium hover:underline cursor-pointer"
                                  >
                                    + Map field
                                  </button>
                                </div>

                                {(act.fieldMappings || []).map((fm) => (
                                  <div
                                    key={fm.id}
                                    className="grid grid-cols-1 sm:grid-cols-[180px_1fr_auto] gap-2 items-center"
                                  >
                                    <select
                                      aria-label="Target field"
                                      value={fm.targetFieldKey}
                                      onChange={(e) =>
                                        updateFieldMapping(act.id, fm.id, {
                                          targetFieldKey: e.target.value,
                                        })
                                      }
                                      className={SELECT_BASE}
                                    >
                                      {(targetLib?.fields || []).map((f) => (
                                        <option key={f.id} value={f.key}>
                                          {f.label}
                                        </option>
                                      ))}
                                    </select>
                                    <input
                                      type="text"
                                      aria-label="Value or template"
                                      value={fm.valueTemplate}
                                      onChange={(e) =>
                                        updateFieldMapping(act.id, fm.id, {
                                          valueTemplate: e.target.value,
                                        })
                                      }
                                      placeholder={`e.g. Follow up: {{${sourceLib?.fields[0]?.key || 'title'}}}`}
                                      className={`${INPUT_BASE} font-mono text-[12.5px]`}
                                    />
                                    <button
                                      type="button"
                                      onClick={() => removeFieldMapping(act.id, fm.id)}
                                      className="h-9 w-9 rounded-lg border border-[var(--border-default)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] text-[var(--text-muted)] flex items-center justify-center shrink-0 justify-self-end cursor-pointer"
                                      aria-label="Remove field mapping"
                                    >
                                      <X className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}

                          {act.type === 'set_field' && (
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                              <select
                                aria-label="Field to update"
                                value={act.fieldKey || ''}
                                onChange={(e) =>
                                  updateAction(act.id, { fieldKey: e.target.value })
                                }
                                className={SELECT_BASE}
                              >
                                {(sourceLib?.fields || []).map((f) => (
                                  <option key={f.id} value={f.key}>
                                    {f.label} ({f.key})
                                  </option>
                                ))}
                              </select>
                              <input
                                type="text"
                                aria-label="New field value"
                                value={act.valueTemplate || ''}
                                onChange={(e) =>
                                  updateAction(act.id, { valueTemplate: e.target.value })
                                }
                                placeholder="New value or {{template}}"
                                className={`${INPUT_BASE} font-mono text-[12.5px]`}
                              />
                            </div>
                          )}

                          {(act.type === 'notify' ||
                            act.type === 'log_activity' ||
                            act.type === 'reject') && (
                            <input
                              type="text"
                              aria-label="Action message"
                              value={act.message || ''}
                              onChange={(e) =>
                                updateAction(act.id, { message: e.target.value })
                              }
                              placeholder={
                                act.type === 'reject'
                                  ? 'Message shown to user when save is blocked...'
                                  : 'e.g. Auto-created follow-up for {{site_name}}'
                              }
                              className={INPUT_BASE}
                            />
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          ) : (
            /* SAFE JS-STYLE SCRIPT BUILDER */
            <div className="space-y-3 pt-2 border-t border-[var(--border-subtle)]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                  Safe JavaScript Trigger Script
                </span>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      insertScriptSnippet(
                        `library.add("${libraries[1]?.name || libraries[0]?.name || 'Tasks'}", {\n  title: \`Auto: \${record.get("${sourceLib?.fields[0]?.key || 'title'}")}\`,\n  status: "Open"\n});`
                      )
                    }
                    className="h-7 px-2 rounded-md border border-[var(--border-default)] hover:bg-[var(--bg-hover)] text-[11.5px] font-mono text-[var(--text-secondary)] cursor-pointer"
                  >
                    + library.add()
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      insertScriptSnippet(
                        `record.set("${sourceLib?.fields[0]?.key || 'status'}", "Completed");`
                      )
                    }
                    className="h-7 px-2 rounded-md border border-[var(--border-default)] hover:bg-[var(--bg-hover)] text-[11.5px] font-mono text-[var(--text-secondary)] cursor-pointer"
                  >
                    + record.set()
                  </button>
                  <button
                    type="button"
                    onClick={() => insertScriptSnippet(`notify("Trigger ran!");`)}
                    className="h-7 px-2 rounded-md border border-[var(--border-default)] hover:bg-[var(--bg-hover)] text-[11.5px] font-mono text-[var(--text-secondary)] cursor-pointer"
                  >
                    + notify()
                  </button>
                </div>
              </div>

              <textarea
                rows={11}
                value={editingRule.script}
                onChange={(e) => updateDraft({ script: e.target.value })}
                spellCheck={false}
                aria-label="JavaScript trigger code"
                className="w-full p-3.5 rounded-xl border border-[var(--border-default)] bg-[var(--bg-canvas)] font-mono text-[12.5px] leading-relaxed text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
              />

              <p className="text-[12px] text-[var(--text-muted)] leading-relaxed">
                Runs in a safe browser sandbox (no <code className="font-mono">window</code>,{' '}
                <code className="font-mono">fetch</code>, or <code className="font-mono">eval</code>).
                Source fields:{' '}
                <span className="font-mono text-[var(--text-secondary)]">
                  {(sourceLib?.fields || []).map((f) => f.key).join(', ')}
                </span>
              </p>
            </div>
          )}

          {/* Dry-run test strip */}
          <div className="pt-3 border-t border-[var(--border-subtle)] space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center gap-2">
              <div className="flex-1 min-w-0">
                <select
                  aria-label="Sample record for testing"
                  value={testRecordId}
                  onChange={(e) => setTestRecordId(e.target.value)}
                  className={SELECT_BASE}
                >
                  {sourceRows.length === 0 ? (
                    <option value="">Synthetic sample record (no rows yet)</option>
                  ) : (
                    sourceRows.map((row) => (
                      <option key={row.__id} value={row.__id}>
                        Test with: {sourceLib ? summarizeRecordTitle(sourceLib, row) : row.__id}
                      </option>
                    ))
                  )}
                </select>
              </div>
              <button
                type="button"
                onClick={handleRunDryTest}
                className="h-9 px-3.5 rounded-lg border border-[var(--accent)] text-[var(--accent)] hover:bg-[var(--accent-soft)] text-[12.5px] font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" />
                Test Dry Run
              </button>
            </div>

            {testResult && (() => {
              const hasError = !testResult.ok || testResult.logs.some((l) => !l.ok);
              const didMatch =
                !hasError &&
                (testResult.recordsToCreate.length > 0 ||
                  testResult.notifications.length > 0 ||
                  testResult.activityMessages.length > 0 ||
                  (testResult.logs[0]?.summary &&
                    !testResult.logs[0].summary.toLowerCase().includes('did not match')));
              return (
              <div
                className={`p-3.5 rounded-xl border text-[12.5px] space-y-2 ${
                  hasError
                    ? 'bg-[var(--danger-soft)] border-[var(--danger)]/30 text-[var(--danger)]'
                    : didMatch
                    ? 'bg-[var(--success-soft)] border-[var(--success)]/30 text-[var(--text-primary)]'
                    : 'bg-[var(--bg-subtle)] border-[var(--border-default)] text-[var(--text-secondary)]'
                }`}
              >
                <div className="flex items-center gap-2 font-semibold">
                  {hasError ? (
                    <AlertCircle className="w-4 h-4 text-[var(--danger)] shrink-0" />
                  ) : didMatch ? (
                    <CheckCircle2 className="w-4 h-4 text-[var(--success)] shrink-0" />
                  ) : (
                    <AlertCircle className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
                  )}
                  <span>
                    {testResult.logs[0]?.summary ||
                      (testResult.ok ? 'Dry run passed.' : testResult.blockedMessage)}
                  </span>
                </div>
                {testResult.recordsToCreate.length > 0 && (
                  <div className="pl-6 space-y-1 font-mono text-[11.5px] text-[var(--text-secondary)]">
                    {testResult.recordsToCreate.map((c, i) => (
                      <div key={i}>
                        + {c.libraryName}: {JSON.stringify(c.draft)}
                      </div>
                    ))}
                  </div>
                )}
                {testResult.notifications.length > 0 && (
                  <div className="pl-6 text-[12px] text-[var(--text-secondary)]">
                    Notification: {testResult.notifications.join(' · ')}
                  </div>
                )}
              </div>
              );
            })()}
          </div>

          {/* Save / Cancel */}
          <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-[var(--border-subtle)]">
            <button
              type="button"
              onClick={() => {
                setEditingRule(null);
                setTestResult(null);
              }}
              className="h-9 px-4 rounded-lg border border-[var(--border-default)] text-[13px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="h-9 px-5 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[13px] font-semibold cursor-pointer"
            >
              Save Trigger
            </button>
          </div>
        </form>
      )}

      {/* Existing triggers list */}
      <div className="rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-default)] overflow-hidden">
        <div className="px-4 py-2.5 bg-[var(--bg-subtle)] border-b border-[var(--border-subtle)] flex items-center justify-between text-[12px] font-semibold text-[var(--text-muted)]">
          <span>Configured triggers ({triggers.length})</span>
          <span className="font-mono tabular-nums">
            {triggers.filter((t) => t.enabled).length} active
          </span>
        </div>

        {triggers.length === 0 ? (
          <div className="px-5 py-10 text-center space-y-3">
            <Sparkles className="w-6 h-6 text-[var(--text-faint)] mx-auto" />
            <p className="text-[13.5px] font-medium text-[var(--text-primary)]">
              No events or triggers configured yet
            </p>
            <p className="text-[12.5px] text-[var(--text-muted)] max-w-md mx-auto">
              Automatically create tasks, log follow-ups, enforce rules, or update fields across
              libraries whenever a record is created, updated, or deleted.
            </p>
            <button
              type="button"
              onClick={() => openNewBuilder('visual')}
              className="h-9 px-4 rounded-lg bg-[var(--accent)] text-white text-[13px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              Create First Trigger
            </button>
          </div>
        ) : (
          <div className="divide-y divide-[var(--border-subtle)]">
            {triggers.map((rule) => {
              const srcLib = libraries.find((l) => l.id === rule.sourceLibraryId);
              const confirming = confirmDeleteId === rule.id;
              return (
                <div
                  key={rule.id}
                  className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-[var(--bg-hover)]/60 transition-colors"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="text-[14px] font-semibold text-[var(--text-primary)]">
                        {rule.name}
                      </span>
                      <span className="text-[12px] text-[var(--text-muted)]">
                        {rule.enabled ? 'Active' : 'Paused'}
                      </span>
                    </div>
                    <div className="text-[12px] text-[var(--text-muted)]">
                      <span>{srcLib?.name || 'Missing library'}</span>
                      <span className="mx-1.5" aria-hidden="true">·</span>
                      <span>{TRIGGER_EVENT_LABELS[rule.event]}</span>
                      <span className="mx-1.5" aria-hidden="true">·</span>
                      <span>{rule.mode === 'script' ? 'JS Script' : 'Visual Rule'}</span>
                      {typeof rule.runCount === 'number' && rule.runCount > 0 && (
                        <>
                          <span className="mx-1.5" aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">{rule.runCount} runs</span>
                        </>
                      )}
                    </div>
                    {rule.description && (
                      <p className="text-[12px] text-[var(--text-secondary)] max-w-2xl">
                        {rule.description}
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={rule.enabled}
                      aria-label={`${rule.enabled ? 'Pause' : 'Enable'} ${rule.name}`}
                      onClick={() => onToggleTrigger(rule.id)}
                      className={`h-8 px-3 rounded-lg border text-[12px] font-medium transition-colors cursor-pointer ${
                        rule.enabled
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                          : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {rule.enabled ? 'Pause' : 'Enable'}
                    </button>
                    <button
                      type="button"
                      onClick={() => openEditBuilder(rule)}
                      className="h-8 px-3 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => onDuplicateTrigger(rule.id)}
                      className="h-8 w-8 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] flex items-center justify-center cursor-pointer"
                      aria-label={`Duplicate ${rule.name}`}
                      title="Duplicate trigger"
                    >
                      <Copy className="w-3.5 h-3.5" />
                    </button>
                    {confirming ? (
                      <>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="h-8 px-2.5 rounded-lg border border-[var(--border-default)] text-[12px] text-[var(--text-primary)] cursor-pointer"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            onDeleteTrigger(rule.id);
                            setConfirmDeleteId(null);
                          }}
                          className="h-8 px-2.5 rounded-lg bg-[var(--danger)] text-white text-[12px] font-semibold cursor-pointer"
                        >
                          Confirm
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(rule.id)}
                        className="h-8 w-8 rounded-lg border border-[var(--border-default)] text-[var(--danger)] hover:bg-[var(--danger-soft)] flex items-center justify-center cursor-pointer"
                        aria-label={`Delete ${rule.name}`}
                        title="Delete trigger"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Execution History */}
      <div className="rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-default)] overflow-hidden">
        <div className="px-4 py-2.5 bg-[var(--bg-subtle)] border-b border-[var(--border-subtle)] flex items-center justify-between gap-2 text-[12px] font-semibold text-[var(--text-muted)]">
          <span className="inline-flex items-center gap-1.5">
            <History className="w-3.5 h-3.5" />
            Trigger execution log ({triggerLogs.length})
          </span>
          {triggerLogs.length > 0 && (
            <button
              type="button"
              onClick={onClearLogs}
              className="text-[11.5px] text-[var(--accent)] font-medium hover:underline cursor-pointer"
            >
              Clear log
            </button>
          )}
        </div>
        {triggerLogs.length === 0 ? (
          <div className="px-4 py-6 text-[12.5px] text-[var(--text-muted)]">
            No triggers have fired yet. Enable a rule above and create or edit a record to see live
            execution history here.
          </div>
        ) : (
          <div className="divide-y divide-[var(--border-subtle)] max-h-64 overflow-y-auto">
            {triggerLogs.slice(0, 40).map((entry) => (
              <div
                key={entry.id}
                className="px-4 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-[12.5px]"
              >
                <div className="min-w-0">
                  <span
                    className={`font-semibold mr-2 ${
                      entry.ok ? 'text-[var(--success)]' : 'text-[var(--danger)]'
                    }`}
                  >
                    {entry.ok ? 'OK' : 'Error'}
                  </span>
                  <span className="font-medium text-[var(--text-primary)]">{entry.ruleName}</span>
                  <span className="mx-1.5 text-[var(--text-faint)]" aria-hidden="true">·</span>
                  <span className="text-[var(--text-secondary)]">{entry.summary}</span>
                </div>
                <span className="font-mono text-[11px] tabular-nums text-[var(--text-faint)] shrink-0">
                  {new Date(entry.at).toLocaleString()}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
