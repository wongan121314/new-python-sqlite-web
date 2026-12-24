/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from 'react';
import { Zap, Play, History, Plus, Trash2, CheckCircle2, AlertCircle } from 'lucide-react';
import { CellValue, TableObj } from './RecordModals';

export type AutomationEvent =
  | 'before_create'
  | 'after_create'
  | 'before_update'
  | 'after_update'
  | 'before_delete'
  | 'after_delete';

export type NoCodeAction =
  | 'set_default'
  | 'validate_required'
  | 'validate_range'
  | 'validate_regex'
  | 'log_notification';

export interface AutomationRuleVersion {
  version: number;
  savedAt: string;
  name: string;
  event: AutomationEvent;
  mode: 'nocode' | 'script';
  action: NoCodeAction;
  field: string;
  value: string;
  minValue?: number;
  maxValue?: number;
  message: string;
  script: string;
  enabled: boolean;
}

export interface AutomationRule extends AutomationRuleVersion {
  id: string;
  targetTable: string;
  history: AutomationRuleVersion[];
}

export interface AutomationLog {
  timestamp: string;
  ruleName: string;
  event: AutomationEvent;
  ok: boolean;
  message: string;
}

// Zero eval() / new Function() sandboxed rule runner mirroring fieldbase/automation.py
export function runAutomationRule(
  rule: AutomationRule,
  record: Record<string, CellValue>
): { ok: boolean; record: Record<string, CellValue>; error: string | null; notifications: string[] } {
  const working: Record<string, CellValue> = { ...record };
  const notifications: string[] = [];

  if (rule.mode === 'nocode') {
    const val = working[rule.field];
    const isEmpty = val === null || val === undefined || String(val).trim() === '';
    if (rule.action === 'set_default' && rule.field && isEmpty) {
      working[rule.field] = rule.value;
    } else if (rule.action === 'validate_required' && rule.field && isEmpty) {
      return {
        ok: false,
        record: working,
        error: rule.message || `Field "${rule.field}" is required by rule "${rule.name}".`,
        notifications,
      };
    } else if (rule.action === 'validate_range' && rule.field && !isEmpty) {
      const n = Number(val);
      if (!Number.isFinite(n)) {
        return { ok: false, record: working, error: rule.message || `"${rule.field}" must be numeric.`, notifications };
      }
      if (rule.minValue !== undefined && n < rule.minValue) {
        return { ok: false, record: working, error: rule.message || `"${rule.field}" must be >= ${rule.minValue}.`, notifications };
      }
      if (rule.maxValue !== undefined && n > rule.maxValue) {
        return { ok: false, record: working, error: rule.message || `"${rule.field}" must be <= ${rule.maxValue}.`, notifications };
      }
    } else if (rule.action === 'validate_regex' && rule.field && rule.value && !isEmpty) {
      try {
        const rx = new RegExp(rule.value);
        if (!rx.test(String(val))) {
          return {
            ok: false,
            record: working,
            error: rule.message || `"${rule.field}" does not match required pattern.`,
            notifications,
          };
        }
      } catch {
        return { ok: false, record: working, error: 'Invalid regex pattern in rule.', notifications };
      }
    } else if (rule.action === 'log_notification') {
      notifications.push(rule.message || `Rule "${rule.name}" triggered.`);
    }
    return { ok: true, record: working, error: null, notifications };
  }

  // Sandboxed line-based script DSL
  const lines = rule.script.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('//'));
  if (lines.length > 60) {
    return { ok: false, record: working, error: 'Script exceeds 60-line safety limit.', notifications };
  }

  const execStmt = (stmt: string): string | null => {
    const mReq = stmt.match(/^record\.require\(\s*["']([^"']+)["'](?:\s*,\s*["']([^"']*)["'])?\s*\)\s*;?$/);
    if (mReq) {
      const v = working[mReq[1]];
      if (v === null || v === undefined || String(v).trim() === '') {
        return mReq[2] || `Field "${mReq[1]}" is required.`;
      }
      return null;
    }
    const mSet = stmt.match(/^record\.set\(\s*["']([^"']+)["']\s*,\s*(.+?)\s*\)\s*;?$/);
    if (mSet) {
      const raw = mSet[2].trim();
      if ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))) {
        working[mSet[1]] = raw.slice(1, -1);
      } else if (raw === 'null') {
        working[mSet[1]] = null;
      } else if (Number.isFinite(Number(raw))) {
        working[mSet[1]] = Number(raw);
      } else {
        working[mSet[1]] = raw;
      }
      return null;
    }
    const mRej = stmt.match(/^record\.reject\(\s*["']([^"']*)["']\s*\)\s*;?$/);
    if (mRej) return mRej[1] || 'Rejected by automation rule.';
    const mNot = stmt.match(/^notify\(\s*["']([^"']*)["']\s*\)\s*;?$/);
    if (mNot) {
      notifications.push(mNot[1]);
      return null;
    }
    return `Disallowed syntax in sandbox: ${stmt.slice(0, 60)}`;
  };

  for (const line of lines) {
    const mIf = line.match(/^if\s*\(\s*(!?)\s*record\.get\(\s*["']([^"']+)["']\s*\)\s*\)\s*\{(.+)\}\s*$/);
    if (mIf) {
      const neg = mIf[1] === '!';
      const v = working[mIf[2]];
      const isEmpty = v === null || v === undefined || String(v).trim() === '';
      if (neg ? isEmpty : !isEmpty) {
        const err = execStmt(mIf[3].trim());
        if (err) return { ok: false, record: working, error: err, notifications };
      }
      continue;
    }
    const err = execStmt(line);
    if (err) return { ok: false, record: working, error: err, notifications };
  }

  return { ok: true, record: working, error: null, notifications };
}

interface AutomationPanelProps {
  table: TableObj;
  rules: AutomationRule[];
  logs: AutomationLog[];
  canModify: boolean;
  onSaveRule: (rule: Omit<AutomationRule, 'id' | 'version' | 'savedAt' | 'history'>, existingId?: string) => void;
  onToggleRule: (id: string) => void;
  onRollbackRule: (id: string, version: number) => void;
  onDeleteRule: (id: string) => void;
}

export function AutomationPanel({
  table,
  rules,
  logs,
  canModify,
  onSaveRule,
  onToggleRule,
  onRollbackRule,
  onDeleteRule,
}: AutomationPanelProps) {
  const [name, setName] = useState('');
  const [event, setEvent] = useState<AutomationEvent>('before_create');
  const [mode, setMode] = useState<'nocode' | 'script'>('nocode');
  const [action, setAction] = useState<NoCodeAction>('set_default');
  const [field, setField] = useState(table.columns[1]?.name || table.columns[0]?.name || '');
  const [value, setValue] = useState('');
  const [minVal, setMinVal] = useState('');
  const [maxVal, setMaxVal] = useState('');
  const [message, setMessage] = useState('');
  const [script, setScript] = useState(
    '// Safe sandboxed API:\n// record.get("col"), record.set("col", "val"), record.require("col", "msg"), record.reject("msg"), notify("msg")\nrecord.require("title", "Title cannot be blank");'
  );
  const [testResult, setTestResult] = useState<string | null>(null);
  const [testOk, setTestOk] = useState(true);

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    onSaveRule({
      name: name.trim(),
      targetTable: table.name,
      event,
      mode,
      action,
      field,
      value,
      minValue: minVal !== '' ? Number(minVal) : undefined,
      maxValue: maxVal !== '' ? Number(maxVal) : undefined,
      message,
      script,
      enabled: true,
    });
    setName('');
    setValue('');
    setMessage('');
  };

  const handleTest = () => {
    const sample = table.rows[0] || {};
    const draftRule: AutomationRule = {
      id: 'test',
      version: 1,
      savedAt: new Date().toISOString(),
      targetTable: table.name,
      name: name || 'Test Rule',
      event,
      mode,
      action,
      field,
      value,
      minValue: minVal !== '' ? Number(minVal) : undefined,
      maxValue: maxVal !== '' ? Number(maxVal) : undefined,
      message,
      script,
      enabled: true,
      history: [],
    };
    const res = runAutomationRule(draftRule, sample);
    setTestOk(res.ok);
    if (res.ok) {
      setTestResult(
        `Passed on sample row. ${res.notifications.length ? `Notifications: ${res.notifications.join(' | ')}` : 'Record ready.'}`
      );
    } else {
      setTestResult(`Blocked: ${res.error}`);
    }
  };

  return (
    <div className="space-y-4">
      <div className="bg-white border border-[#e1ded7] rounded-md p-4 space-y-3 text-xs">
        <div>
          <h2 className="text-sm font-semibold inline-flex items-center gap-1.5">
            <Zap className="w-4 h-4 text-[#945d06]" />
            Table Automation (Triggers &amp; Events)
          </h2>
          <p className="text-[#5b6270] mt-0.5">
            Attach no-code rules or sandboxed scripts to create, update, and delete events. Scripts never get unrestricted server or SQL access.
          </p>
        </div>

        {canModify && (
          <form onSubmit={handleCreate} className="space-y-3 p-3 rounded border border-[#e1ded7] bg-[#faf9f5]">
            <div className="grid sm:grid-cols-3 gap-2.5">
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Rule name (e.g. Require title)"
                className="px-2.5 py-1.5 border border-[#cbc6bc] rounded bg-white"
                required
              />
              <select
                value={event}
                onChange={(e) => setEvent(e.target.value as AutomationEvent)}
                className="px-2.5 py-1.5 border border-[#cbc6bc] rounded bg-white font-mono"
              >
                <option value="before_create">before_create</option>
                <option value="after_create">after_create</option>
                <option value="before_update">before_update</option>
                <option value="after_update">after_update</option>
                <option value="before_delete">before_delete</option>
                <option value="after_delete">after_delete</option>
              </select>
              <select
                value={mode}
                onChange={(e) => setMode(e.target.value as 'nocode' | 'script')}
                className="px-2.5 py-1.5 border border-[#cbc6bc] rounded bg-white"
              >
                <option value="nocode">No-code action (recommended)</option>
                <option value="script">Sandboxed script editor</option>
              </select>
            </div>

            {mode === 'nocode' ? (
              <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                <select
                  value={action}
                  onChange={(e) => setAction(e.target.value as NoCodeAction)}
                  className="px-2 py-1.5 border border-[#cbc6bc] rounded bg-white font-mono"
                >
                  <option value="set_default">set_default</option>
                  <option value="validate_required">validate_required</option>
                  <option value="validate_range">validate_range</option>
                  <option value="validate_regex">validate_regex</option>
                  <option value="log_notification">log_notification</option>
                </select>
                <select
                  value={field}
                  onChange={(e) => setField(e.target.value)}
                  className="px-2 py-1.5 border border-[#cbc6bc] rounded bg-white font-mono"
                >
                  {table.columns.map((c) => (
                    <option key={c.name} value={c.name}>
                      {c.name}
                    </option>
                  ))}
                </select>
                {action === 'validate_range' ? (
                  <div className="flex gap-1.5">
                    <input
                      type="number"
                      value={minVal}
                      onChange={(e) => setMinVal(e.target.value)}
                      placeholder="Min"
                      className="w-1/2 px-2 py-1.5 border border-[#cbc6bc] rounded bg-white"
                    />
                    <input
                      type="number"
                      value={maxVal}
                      onChange={(e) => setMaxVal(e.target.value)}
                      placeholder="Max"
                      className="w-1/2 px-2 py-1.5 border border-[#cbc6bc] rounded bg-white"
                    />
                  </div>
                ) : (
                  <input
                    type="text"
                    value={value}
                    onChange={(e) => setValue(e.target.value)}
                    placeholder={action === 'validate_regex' ? 'Regex pattern' : 'Default value'}
                    className="px-2 py-1.5 border border-[#cbc6bc] rounded bg-white"
                  />
                )}
                <input
                  type="text"
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  placeholder="Error / notification message"
                  className="px-2 py-1.5 border border-[#cbc6bc] rounded bg-white"
                />
              </div>
            ) : (
              <div className="space-y-1.5">
                <textarea
                  value={script}
                  onChange={(e) => setScript(e.target.value)}
                  rows={5}
                  className="w-full px-3 py-2 border border-[#cbc6bc] rounded bg-white font-mono text-xs"
                />
                <div className="text-[11px] text-[#5b6270]">
                  Allowed API: <code className="font-mono">record.require(&quot;col&quot;, &quot;msg&quot;)</code>,{' '}
                  <code className="font-mono">record.set(&quot;col&quot;, &quot;val&quot;)</code>,{' '}
                  <code className="font-mono">record.reject(&quot;msg&quot;)</code>,{' '}
                  <code className="font-mono">notify(&quot;msg&quot;)</code>, and{' '}
                  <code className="font-mono">if (!record.get(&quot;col&quot;)) &#123; ... &#125;</code>.
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleTest}
                className="px-3 py-1.5 rounded border border-[#2c4c86] text-[#2c4c86] bg-white hover:bg-[#eaf0fa] font-medium inline-flex items-center gap-1 cursor-pointer"
              >
                <Play className="w-3 h-3" />
                Test on Sample Record
              </button>
              <button
                type="submit"
                className="px-3 py-1.5 rounded bg-[#2c4c86] hover:bg-[#223c6c] text-white font-medium inline-flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                Save Rule
              </button>
            </div>

            {testResult && (
              <div
                className={`px-3 py-2 rounded border inline-flex items-center gap-1.5 ${
                  testOk
                    ? 'bg-[#e6f4f2] border-[#b7dbd6] text-[#1d6b66]'
                    : 'bg-[#fbeaea] border-[#d6a4a4] text-[#9e2f2f]'
                }`}
              >
                {testOk ? <CheckCircle2 className="w-3.5 h-3.5" /> : <AlertCircle className="w-3.5 h-3.5" />}
                <span>{testResult}</span>
              </div>
            )}
          </form>
        )}

        <div className="space-y-2">
          {rules.length === 0 ? (
            <p className="text-[#5b6270]">No automation rules attached to {table.name} yet.</p>
          ) : (
            rules.map((r) => (
              <div key={r.id} className="border border-[#e1ded7] rounded-md p-3 flex flex-wrap items-center justify-between gap-2">
                <div className="space-y-0.5 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold">{r.name}</span>
                    <span className="px-1.5 py-0.5 rounded bg-[#eaf0fa] text-[#2c4c86] font-mono text-[11px]">
                      {r.event}
                    </span>
                    <span className="font-mono text-[11px] text-[#5b6270]">v{r.version}</span>
                    {!r.enabled && <span className="text-[11px] text-[#945d06] font-medium">(Disabled)</span>}
                  </div>
                  <div className="font-mono text-[11px] text-[#5b6270] truncate max-w-xl">
                    {r.mode === 'nocode' ? `${r.action} (${r.field})` : r.script.replace(/\n/g, ' ')}
                  </div>
                </div>
                {canModify && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => onToggleRule(r.id)}
                      className="px-2 py-1 rounded border border-[#cbc6bc] hover:bg-[#f0eee8] cursor-pointer"
                    >
                      {r.enabled ? 'Disable' : 'Enable'}
                    </button>
                    {r.history.length > 0 && (
                      <button
                        type="button"
                        onClick={() => onRollbackRule(r.id, r.history[0].version)}
                        className="px-2 py-1 rounded border border-[#cbc6bc] hover:bg-[#f0eee8] inline-flex items-center gap-1 cursor-pointer"
                      >
                        <History className="w-3 h-3" />
                        Rollback v{r.history[0].version}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onDeleteRule(r.id)}
                      className="px-2 py-1 rounded border border-[#d6a4a4] text-[#9e2f2f] hover:bg-[#fbeaea] cursor-pointer"
                      aria-label={`Delete ${r.name}`}
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </div>

      <div className="bg-white border border-[#e1ded7] rounded-md p-4 space-y-2 text-xs">
        <h3 className="text-sm font-semibold">Automation Execution Logs ({logs.length})</h3>
        {logs.length === 0 ? (
          <p className="text-[#5b6270]">No triggers have fired yet.</p>
        ) : (
          <div className="max-h-48 overflow-y-auto border border-[#e1ded7] rounded-md divide-y divide-[#e1ded7]">
            {logs.slice(0, 25).map((l, idx) => (
              <div key={idx} className="px-3 py-1.5 flex flex-wrap items-center gap-2 font-mono text-[11px]">
                <span className="text-[#8f96a3]">{l.timestamp}</span>
                <span className={l.ok ? 'text-[#1d6b66]' : 'text-[#9e2f2f]'}>{l.ok ? 'OK' : 'ERR'}</span>
                <span className="font-semibold">{l.ruleName}</span>
                <span className="text-[#5b6270]">({l.event})</span>
                <span className="text-[#181c23]">{l.message}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
