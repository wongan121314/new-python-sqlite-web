/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  Database,
  Download,
  FolderArchive,
  HardDrive,
  Lock,
  Moon,
  RotateCcw,
  ShieldCheck,
  Sun,
  Terminal,
  Trash2,
  Unlock,
  Upload,
  Zap,
} from 'lucide-react';
import {
  CellValue,
  LibraryDef,
  RecordRow,
} from '../types/database';
import { LibraryIcon } from './LibraryIcon';
import { EventsTriggersPanel } from './EventsTriggersPanel';
import { PWAInstallButton } from './PWAControls';
import { TriggerLogEntry, TriggerRule } from '../utils/triggerEngine';
import {
  LibraryTableMap,
  SafeSqlResult,
  formatDbSize,
  quoteIdent,
} from '../utils/sqliteStore';

export interface WorkspaceBackup {
  id: string;
  label: string;
  createdAt: string;
  checksum: string;
  libraryCount: number;
  recordCount: number;
  payload: string;
}

export interface ActivityEntry {
  id: string;
  at: string;
  kind: 'sql' | 'export' | 'import' | 'backup' | 'library' | 'trigger';
  summary: string;
}

interface WorkspaceSettingsProps {
  libraries: LibraryDef[];
  records: Record<string, RecordRow[]>;
  backups: WorkspaceBackup[];
  activity: ActivityEntry[];
  triggers: TriggerRule[];
  triggerLogs: TriggerLogEntry[];
  darkMode: boolean;
  onToggleDarkMode: () => void;
  onToggleLockLibrary: (libraryId: string) => void;
  onDeleteLibrary: (libraryId: string) => void;
  onCreateBackup: (label: string) => void;
  onRestoreBackup: (backupId: string) => void;
  onDeleteBackup: (backupId: string) => void;
  onImportRecords: (libraryId: string, rows: Record<string, CellValue>[]) => void;
  onLogActivity: (kind: ActivityEntry['kind'], summary: string) => void;
  onResetWorkspace: () => void;
  onSaveTrigger: (rule: TriggerRule) => void;
  onToggleTrigger: (ruleId: string) => void;
  onDuplicateTrigger: (ruleId: string) => void;
  onDeleteTrigger: (ruleId: string) => void;
  onClearTriggerLogs: () => void;
  onOpenGoogleDrive?: () => void;
  sqliteTables: LibraryTableMap[];
  sqliteSizeBytes: number;
  onRunSql: (sql: string) => SafeSqlResult;
  onExportSqlite: () => void;
  onImportSqlite: (file: File) => Promise<{ ok: boolean; message: string }>;
}

type SettingsTab = 'libraries' | 'triggers' | 'backup' | 'transfer' | 'sql' | 'appearance';

export function computeChecksum(text: string): string {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function downloadFile(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function toCsv(lib: LibraryDef, rows: RecordRow[]): string {
  const headers = lib.fields.map((f) => f.key);
  const esc = (v: unknown) => {
    const s = v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [headers.map(esc).join(',')];
  rows.forEach((r) => {
    lines.push(headers.map((k) => esc(r[k])).join(','));
  });
  return lines.join('\n');
}

function toSqlDump(lib: LibraryDef, rows: RecordRow[]): string {
  const tName = lib.name.toLowerCase().replace(/[^a-z0-9]+/g, '_') || 'library';
  const sqlType = (t: string) => {
    if (['integer', 'checkbox', 'duration', 'rating'].includes(t)) return 'INTEGER';
    if (['real', 'range'].includes(t)) return 'REAL';
    return 'TEXT';
  };
  const cols = [
    `"__id" TEXT PRIMARY KEY`,
    ...lib.fields.map((f) => `"${f.key.replace(/"/g, '""')}" ${sqlType(f.type)}`),
  ];
  const stmts = [`CREATE TABLE IF NOT EXISTS "${tName}" (\n  ${cols.join(',\n  ')}\n);`];
  const qVal = (v: unknown) => {
    if (v === null || v === undefined || v === '') return 'NULL';
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
    const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
    return `'${s.replace(/'/g, "''")}'`;
  };
  rows.forEach((r) => {
    const names = [`"__id"`, ...lib.fields.map((f) => `"${f.key.replace(/"/g, '""')}"`)];
    const vals = [qVal(r.__id), ...lib.fields.map((f) => qVal(r[f.key]))];
    stmts.push(`INSERT INTO "${tName}" (${names.join(', ')}) VALUES (${vals.join(', ')});`);
  });
  return stmts.join('\n');
}

function parseCsvRows(raw: string): { headers: string[]; rows: string[][] } {
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return { headers: [], rows: [] };
  const parseLine = (line: string): string[] => {
    const out: string[] = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === ',' && !inQuotes) {
        out.push(cur);
        cur = '';
      } else {
        cur += ch;
      }
    }
    out.push(cur);
    return out;
  };
  const headers = parseLine(lines[0]);
  const rows = lines.slice(1).map(parseLine);
  return { headers, rows };
}

export function WorkspaceSettings({
  libraries,
  records,
  backups,
  activity,
  triggers,
  triggerLogs,
  darkMode,
  onToggleDarkMode,
  onToggleLockLibrary,
  onDeleteLibrary,
  onCreateBackup,
  onRestoreBackup,
  onDeleteBackup,
  onImportRecords,
  onLogActivity,
  onResetWorkspace,
  onSaveTrigger,
  onToggleTrigger,
  onDuplicateTrigger,
  onDeleteTrigger,
  onClearTriggerLogs,
  onOpenGoogleDrive,
  sqliteTables,
  sqliteSizeBytes,
  onRunSql,
  onExportSqlite,
  onImportSqlite,
}: WorkspaceSettingsProps) {
  const [tab, setTab] = useState<SettingsTab>('libraries');
  const [confirmDeleteLibId, setConfirmDeleteLibId] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);

  // Backup state
  const [backupLabel, setBackupLabel] = useState('');
  const [verifyStatus, setVerifyStatus] = useState<Record<string, boolean>>({});
  const [notice, setNotice] = useState<string | null>(null);

  // Import/Export state
  const [selectedLibId, setSelectedLibId] = useState(libraries[0]?.id || '');
  const [importText, setImportText] = useState('');
  const [importFormat, setImportFormat] = useState<'csv' | 'json'>('csv');

  // SQL Console state
  const defaultTableName = sqliteTables[0]?.tableName || 'sqlite_master';
  const [sqlText, setSqlText] = useState(`SELECT * FROM ${quoteIdent(defaultTableName)} LIMIT 20;`);
  const [importingSqlite, setImportingSqlite] = useState(false);
  const [sqlResult, setSqlResult] = useState<{
    columns: string[];
    rows: Array<Record<string, string>>;
    message?: string;
    error?: string;
  } | null>(null);

  const activeTransferLib = libraries.find((l) => l.id === selectedLibId) || libraries[0];

  const userLibs = useMemo(() => libraries.filter((l) => !l.isStarter), [libraries]);
  const starterLibs = useMemo(() => libraries.filter((l) => l.isStarter), [libraries]);

  const handleRunSql = (overrideSql?: string) => {
    const query = (overrideSql ?? sqlText).trim();
    if (overrideSql !== undefined) setSqlText(overrideSql);
    const res = onRunSql(query);
    if (res.error) {
      setSqlResult({ columns: [], rows: [], error: res.error });
      return;
    }
    const suffix = res.truncated ? ' (capped at 250 rows)' : '';
    setSqlResult({
      columns: res.columns,
      rows: res.rows,
      message: `${res.rowCount} row${res.rowCount === 1 ? '' : 's'} returned in ${res.durationMs} ms${suffix}.`,
    });
    onLogActivity('sql', `SQLite query returned ${res.rowCount} rows (${res.durationMs} ms)`);
  };

  const handleSqliteFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setImportingSqlite(true);
    try {
      const res = await onImportSqlite(file);
      setNotice(res.message);
    } finally {
      setImportingSqlite(false);
    }
  };

  const handleImportPreviewApply = () => {
    if (!activeTransferLib || !importText.trim()) return;
    const parsedRows: Record<string, CellValue>[] = [];
    if (importFormat === 'json') {
      try {
        const data = JSON.parse(importText);
        if (!Array.isArray(data)) {
          setNotice('JSON import must be an array of objects.');
          return;
        }
        data.forEach((obj) => {
          if (obj && typeof obj === 'object') {
            const clean: Record<string, CellValue> = {};
            activeTransferLib.fields.forEach((f) => {
              const raw = (obj as Record<string, unknown>)[f.key] ?? (obj as Record<string, unknown>)[f.label];
              if (raw !== undefined) clean[f.key] = typeof raw === 'object' ? JSON.stringify(raw) : (raw as CellValue);
            });
            parsedRows.push(clean);
          }
        });
      } catch {
        setNotice('Invalid JSON payload.');
        return;
      }
    } else {
      const { headers, rows } = parseCsvRows(importText);
      rows.forEach((vals) => {
        const clean: Record<string, CellValue> = {};
        headers.forEach((h, i) => {
          const field = activeTransferLib.fields.find(
            (f) => f.key.toLowerCase() === h.trim().toLowerCase() || f.label.toLowerCase() === h.trim().toLowerCase()
          );
          if (field && vals[i] !== undefined) {
            clean[field.key] = vals[i];
          }
        });
        if (Object.keys(clean).length > 0) parsedRows.push(clean);
      });
    }
    if (parsedRows.length === 0) {
      setNotice('No matching columns found to import.');
      return;
    }
    onImportRecords(activeTransferLib.id, parsedRows);
    setImportText('');
    setNotice(`Imported ${parsedRows.length} records into ${activeTransferLib.name}.`);
  };

  const renderLibraryRow = (lib: LibraryDef) => {
    const count = (records[lib.id] || []).length;
    const confirming = confirmDeleteLibId === lib.id;
    return (
      <div
        key={lib.id}
        className="px-4 py-3 flex flex-wrap items-center justify-between gap-3 hover:bg-[var(--bg-hover)] transition-colors"
      >
        <div className="flex items-center gap-3 min-w-0">
          <div
            className="w-8 h-8 rounded-lg flex items-center justify-center text-white shrink-0"
            style={{ backgroundColor: lib.color }}
          >
            <LibraryIcon name={lib.icon} className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="text-[13.5px] font-semibold text-[var(--text-primary)] truncate flex items-center gap-1.5">
              {lib.name}
              {lib.locked && <Lock className="w-3.5 h-3.5 text-amber-500 shrink-0" />}
            </div>
            <div className="text-[12px] text-[var(--text-muted)] font-mono tabular-nums">
              {lib.group} · {lib.fields.length} fields · {count} records
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onToggleLockLibrary(lib.id)}
            className="h-8 px-2.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] text-[12px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1.5"
          >
            {lib.locked ? <Unlock className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
            {lib.locked ? 'Unlock' : 'Lock'}
          </button>

          {confirming ? (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setConfirmDeleteLibId(null)}
                className="h-8 px-2.5 rounded-lg border border-[var(--border-default)] text-[12px] text-[var(--text-primary)]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  onDeleteLibrary(lib.id);
                  setConfirmDeleteLibId(null);
                }}
                className="h-8 px-2.5 rounded-lg bg-[var(--danger)] text-white text-[12px] font-semibold"
              >
                Confirm
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled={Boolean(lib.locked)}
              onClick={() => setConfirmDeleteLibId(lib.id)}
              className="h-8 px-2.5 rounded-lg border border-[var(--border-default)] text-[12px] font-medium text-[var(--danger)] hover:bg-[var(--danger-soft)] disabled:opacity-35 inline-flex items-center gap-1.5"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Delete
            </button>
          )}
        </div>
      </div>
    );
  };

  const TABS: Array<{ id: SettingsTab; label: string; icon: React.ReactNode }> = [
    { id: 'libraries', label: 'Libraries', icon: <Database className="w-4 h-4 shrink-0" /> },
    { id: 'triggers', label: 'Events & Triggers', icon: <Zap className="w-4 h-4 shrink-0" /> },
    { id: 'backup', label: 'Backup & Restore', icon: <ShieldCheck className="w-4 h-4 shrink-0" /> },
    { id: 'transfer', label: 'Import & Export', icon: <Download className="w-4 h-4 shrink-0" /> },
    { id: 'sql', label: 'SQL Console', icon: <Terminal className="w-4 h-4 shrink-0" /> },
    { id: 'appearance', label: 'Appearance', icon: darkMode ? <Moon className="w-4 h-4 shrink-0" /> : <Sun className="w-4 h-4 shrink-0" /> },
  ];

  return (
    <div className="flex-1 overflow-y-auto bg-[var(--bg-canvas)] min-h-0">
      <div className="max-w-5xl mx-auto px-4 sm:px-8 py-5 sm:py-6 space-y-6 pb-10">
        <div>
          <h1 className="text-[22px] font-bold tracking-tight text-[var(--text-primary)]">
            Workspace Settings
          </h1>
          <p className="text-[13.5px] text-[var(--text-muted)] mt-0.5">
            Manage libraries, automated events &amp; triggers, backups, imports/exports, SQL previews, and appearance.
          </p>
        </div>

        {/* Horizontally scrollable mobile-friendly tab strip */}
        <div className="flex gap-1 border-b border-[var(--border-default)] overflow-x-auto flex-nowrap -mx-4 px-4 sm:mx-0 sm:px-0">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => {
                setTab(t.id);
                setNotice(null);
              }}
              className={`h-11 px-3.5 text-[13px] font-medium inline-flex items-center gap-2 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                tab === t.id
                  ? 'border-[var(--accent)] text-[var(--accent)]'
                  : 'border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {t.icon}
              <span>{t.label}</span>
            </button>
          ))}
        </div>

        {notice && (
          <div className="px-4 py-2.5 rounded-xl bg-[var(--accent-soft)] border border-[var(--accent)]/25 text-[13px] text-[var(--accent)] flex items-center justify-between">
            <span>{notice}</span>
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="text-[12px] font-semibold hover:underline"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* LIBRARIES TAB */}
        {tab === 'libraries' && (
          <div className="space-y-6">
            <div className="rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-default)] overflow-hidden">
              <div className="px-4 py-2.5 bg-[var(--bg-subtle)] border-b border-[var(--border-subtle)] text-[11.5px] font-semibold uppercase tracking-[0.06em] text-[var(--text-muted)]">
                My Libraries ({userLibs.length})
              </div>
              {userLibs.length === 0 ? (
                <div className="px-4 py-6 text-[13px] text-[var(--text-muted)]">
                  No custom libraries created yet. Click <strong>+ New Library</strong> in the sidebar to build one.
                </div>
              ) : (
                <div className="divide-y divide-[var(--border-subtle)]">
                  {userLibs.map(renderLibraryRow)}
                </div>
              )}
            </div>

            <div className="rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-default)] overflow-hidden">
              <div className="px-4 py-2.5 bg-[var(--bg-subtle)] border-b border-[var(--border-subtle)] text-[11.5px] font-semibold uppercase tracking-[0.06em] text-[var(--text-muted)]">
                Starter Libraries ({starterLibs.length})
              </div>
              <div className="divide-y divide-[var(--border-subtle)]">
                {starterLibs.map(renderLibraryRow)}
              </div>
            </div>
          </div>
        )}

        {/* EVENTS & TRIGGERS TAB */}
        {tab === 'triggers' && (
          <EventsTriggersPanel
            libraries={libraries}
            records={records}
            triggers={triggers}
            triggerLogs={triggerLogs}
            onSaveTrigger={(rule) => {
              onSaveTrigger(rule);
              setNotice(`Saved trigger "${rule.name}".`);
            }}
            onToggleTrigger={onToggleTrigger}
            onDuplicateTrigger={onDuplicateTrigger}
            onDeleteTrigger={onDeleteTrigger}
            onClearLogs={onClearTriggerLogs}
          />
        )}

        {/* BACKUP TAB */}
        {tab === 'backup' && (
          <div className="space-y-5">
            <div className="rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-default)] p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-0.5 min-w-0">
                <h3 className="text-[14.5px] font-semibold text-[var(--text-primary)] flex items-center gap-2">
                  <Database className="w-4 h-4 text-[var(--accent)] shrink-0" />
                  Internal SQLite database
                </h3>
                <p className="text-[12.5px] text-[var(--text-muted)]">
                  Saved automatically inside your browser via WebAssembly SQLite &amp; IndexedDB ({formatDbSize(sqliteSizeBytes)} · {sqliteTables.length} library table{sqliteTables.length === 1 ? '' : 's'}).
                </p>
              </div>
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 shrink-0">
                <label className="h-9 px-4 rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] text-[13px] font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer">
                  <Upload className="w-3.5 h-3.5 text-[var(--accent)]" />
                  {importingSqlite ? 'Importing...' : 'Import .sqlite'}
                  <input
                    type="file"
                    accept=".sqlite,.sqlite3,.db"
                    onChange={handleSqliteFileChange}
                    disabled={importingSqlite}
                    className="sr-only"
                  />
                </label>
                <button
                  type="button"
                  onClick={() => {
                    onExportSqlite();
                    setNotice('Exported internal SQLite database (fieldbase.sqlite).');
                  }}
                  className="h-9 px-4 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[13px] font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  Export .sqlite
                </button>
              </div>
            </div>

            <div className="rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-default)] p-5 flex flex-wrap items-end gap-3">
              <div className="flex-1 min-w-[220px]">
                <label className="block text-[12px] font-medium text-[var(--text-secondary)] mb-1">
                  Snapshot label
                </label>
                <input
                  type="text"
                  value={backupLabel}
                  onChange={(e) => setBackupLabel(e.target.value)}
                  placeholder={`Snapshot ${new Date().toLocaleDateString()}`}
                  className="w-full h-9 px-3 rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[13px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                />
              </div>
              <button
                type="button"
                onClick={() => {
                  onCreateBackup(backupLabel.trim() || `Snapshot ${new Date().toLocaleString()}`);
                  setBackupLabel('');
                  setNotice('Checksum-verified backup created.');
                }}
                className="h-9 px-4 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[13px] font-semibold"
              >
                Create Backup
              </button>
            </div>

            <div className="rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-default)] overflow-hidden">
              <div className="px-4 py-2.5 bg-[var(--bg-subtle)] border-b border-[var(--border-subtle)] text-[11.5px] font-semibold uppercase tracking-[0.06em] text-[var(--text-muted)]">
                Saved snapshots ({backups.length})
              </div>
              {backups.length === 0 ? (
                <div className="px-4 py-8 text-center text-[13px] text-[var(--text-muted)]">
                  No backups yet. Snapshots store all libraries and records locally with integrity checksums.
                </div>
              ) : (
                <div className="divide-y divide-[var(--border-subtle)]">
                  {backups.map((b) => {
                    const verified = verifyStatus[b.id];
                    return (
                      <div
                        key={b.id}
                        className="px-4 py-3 flex flex-wrap items-center justify-between gap-3"
                      >
                        <div>
                          <div className="text-[13.5px] font-semibold text-[var(--text-primary)] flex items-center gap-2">
                            {b.label}
                            {verified === true && (
                              <span className="inline-flex items-center gap-1 text-[11.5px] text-[var(--success)] font-medium">
                                <CheckCircle2 className="w-3.5 h-3.5" /> Verified
                              </span>
                            )}
                          </div>
                          <div className="text-[11.5px] font-mono text-[var(--text-muted)] tabular-nums">
                            {new Date(b.createdAt).toLocaleString()} · {b.libraryCount} libs ·{' '}
                            {b.recordCount} records · sha:{b.checksum}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              const ok = computeChecksum(b.payload) === b.checksum;
                              setVerifyStatus((prev) => ({ ...prev, [b.id]: ok }));
                              setNotice(ok ? 'Checksum matches.' : 'Checksum mismatch!');
                            }}
                            className="h-8 px-2.5 rounded-lg border border-[var(--border-default)] text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                          >
                            Verify
                          </button>
                          <button
                            type="button"
                            onClick={() => downloadFile(`fieldbase-${b.checksum}.json`, b.payload, 'application/json')}
                            className="h-8 px-2.5 rounded-lg border border-[var(--border-default)] text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                          >
                            Download
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              onRestoreBackup(b.id);
                              setNotice('Workspace restored (safety backup saved first).');
                            }}
                            className="h-8 px-2.5 rounded-lg bg-[var(--accent)] text-white text-[12px] font-medium"
                          >
                            Restore
                          </button>
                          <button
                            type="button"
                            onClick={() => onDeleteBackup(b.id)}
                            className="p-1.5 rounded-lg text-[var(--text-faint)] hover:text-[var(--danger)] hover:bg-[var(--danger-soft)]"
                            title="Delete snapshot"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {/* IMPORT & EXPORT TAB */}
        {tab === 'transfer' && activeTransferLib && (
          <div className="space-y-5">
            <div className="rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-default)] p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-0.5">
                <h3 className="text-[14.5px] font-semibold text-[var(--text-primary)] flex items-center gap-2">
                  <FolderArchive className="w-4 h-4 text-[var(--accent)] shrink-0" />
                  Download full project archive
                </h3>
                <p className="text-[12.5px] text-[var(--text-muted)]">
                  Complete Fieldbase source code packaged as a ZIP file (ready to run locally).
                </p>
              </div>
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 shrink-0">
                {onOpenGoogleDrive && (
                  <button
                    type="button"
                    onClick={onOpenGoogleDrive}
                    className="h-9 px-4 rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] text-[13px] font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer"
                  >
                    <HardDrive className="w-3.5 h-3.5 text-[var(--accent)]" />
                    Send to Google Drive
                  </button>
                )}
                <a
                  href="/fieldbase-project.zip"
                  download="fieldbase-project.zip"
                  className="h-9 px-4 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[13px] font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download ZIP
                </a>
              </div>
            </div>

            <div className="rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-default)] p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-[14.5px] font-semibold text-[var(--text-primary)]">
                    Export library data
                  </h3>
                  <p className="text-[12.5px] text-[var(--text-muted)]">
                    Download any library as CSV, JSON, or a SQLite-ready SQL dump.
                  </p>
                </div>
                <select
                  value={activeTransferLib.id}
                  onChange={(e) => setSelectedLibId(e.target.value)}
                  className="h-9 px-3 rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[13px] text-[var(--text-primary)]"
                >
                  {libraries.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name} ({(records[l.id] || []).length})
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const rows = records[activeTransferLib.id] || [];
                    downloadFile(
                      `${activeTransferLib.name.toLowerCase().replace(/\s+/g, '_')}.csv`,
                      toCsv(activeTransferLib, rows),
                      'text/csv'
                    );
                    onLogActivity('export', `Exported ${activeTransferLib.name} as CSV (${rows.length} rows)`);
                  }}
                  className="h-9 px-4 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-[13px] font-medium text-[var(--text-primary)] inline-flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" /> Export CSV
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const rows = records[activeTransferLib.id] || [];
                    downloadFile(
                      `${activeTransferLib.name.toLowerCase().replace(/\s+/g, '_')}.json`,
                      JSON.stringify(rows, null, 2),
                      'application/json'
                    );
                    onLogActivity('export', `Exported ${activeTransferLib.name} as JSON (${rows.length} rows)`);
                  }}
                  className="h-9 px-4 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-[13px] font-medium text-[var(--text-primary)] inline-flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" /> Export JSON
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const rows = records[activeTransferLib.id] || [];
                    downloadFile(
                      `${activeTransferLib.name.toLowerCase().replace(/\s+/g, '_')}.sql`,
                      toSqlDump(activeTransferLib, rows),
                      'application/sql'
                    );
                    onLogActivity('export', `Exported ${activeTransferLib.name} as SQL dump`);
                  }}
                  className="h-9 px-4 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-[13px] font-medium text-[var(--text-primary)] inline-flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" /> Export SQLite Dump
                </button>
              </div>
            </div>

            <div className="rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-default)] p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-[14.5px] font-semibold text-[var(--text-primary)]">
                    Import into {activeTransferLib.name}
                  </h3>
                  <p className="text-[12px] text-[var(--text-muted)]">
                    Match columns by key or label: {activeTransferLib.fields.map((f) => f.key).join(', ')}
                  </p>
                </div>
                <select
                  value={importFormat}
                  onChange={(e) => setImportFormat(e.target.value as 'csv' | 'json')}
                  className="h-8 px-2.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[12.5px] text-[var(--text-primary)]"
                >
                  <option value="csv">CSV</option>
                  <option value="json">JSON array</option>
                </select>
              </div>
              <textarea
                rows={6}
                value={importText}
                onChange={(e) => setImportText(e.target.value)}
                placeholder={
                  importFormat === 'csv'
                    ? `${activeTransferLib.fields.slice(0, 3).map((f) => f.key).join(',')}\nSample 1,Open,50`
                    : `[{"${activeTransferLib.fields[0]?.key || 'title'}": "Sample"}]`
                }
                className="w-full p-3 rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[12.5px] font-mono text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
              />
              <button
                type="button"
                disabled={!importText.trim()}
                onClick={handleImportPreviewApply}
                className="h-9 px-4 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-40 text-white text-[13px] font-semibold inline-flex items-center gap-1.5"
              >
                <Upload className="w-3.5 h-3.5" /> Import Records
              </button>
            </div>
          </div>
        )}

        {/* SQL CONSOLE TAB */}
        {tab === 'sql' && (
          <div className="space-y-5">
            <div className="rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-default)] p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-[14.5px] font-semibold text-[var(--text-primary)]">
                  SQLite Query Console
                </h3>
                <span className="text-[11.5px] font-mono text-[var(--text-muted)]">
                  Live in-browser SQLite · SELECT / WITH / PRAGMA
                </span>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {sqliteTables.map((t) => (
                  <button
                    key={t.libraryId}
                    type="button"
                    onClick={() => handleRunSql(`SELECT * FROM ${quoteIdent(t.tableName)} LIMIT 25;`)}
                    className="h-7 px-2.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)] text-[12px] font-mono text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                    title={`Query ${t.libraryName}`}
                  >
                    {t.tableName} ({t.rowCount})
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => handleRunSql(`SELECT name, type FROM sqlite_master WHERE type = 'table' ORDER BY name;`)}
                  className="h-7 px-2.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] text-[12px] font-mono text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  sqlite_master
                </button>
              </div>

              <textarea
                rows={4}
                value={sqlText}
                onChange={(e) => setSqlText(e.target.value)}
                placeholder='SELECT * FROM "tasks" LIMIT 20;'
                className="w-full p-3 rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] font-mono text-[13px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
              />
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleRunSql()}
                  className="h-9 px-4 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[13px] font-semibold cursor-pointer"
                >
                  Run Query
                </button>
                <span className="text-[12px] text-[var(--text-muted)]">
                  Supports real SQLite JOIN, WHERE, GROUP BY, and aggregates. Destructive DDL is blocked.
                </span>
              </div>

              {sqlResult?.error && (
                <div className="px-3 py-2 rounded-lg bg-[var(--danger-soft)] text-[13px] text-[var(--danger)]">
                  {sqlResult.error}
                </div>
              )}
              {sqlResult?.message && (
                <div className="space-y-2 pt-2">
                  <div className="text-[12px] font-mono text-[var(--text-muted)]">
                    {sqlResult.message}
                  </div>
                  <div className="overflow-x-auto border border-[var(--border-default)] rounded-lg">
                    <table className="w-full text-[12px] font-mono border-collapse">
                      <thead className="bg-[var(--bg-subtle)] border-b border-[var(--border-default)]">
                        <tr>
                          {sqlResult.columns.map((c) => (
                            <th key={c} className="px-3 py-2 text-left text-[var(--text-secondary)] whitespace-nowrap">
                              {c}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border-subtle)]">
                        {sqlResult.rows.map((r, i) => (
                          <tr key={i}>
                            {sqlResult.columns.map((c) => (
                              <td key={c} className="px-3 py-1.5 whitespace-nowrap max-w-[200px] truncate text-[var(--text-primary)]">
                                {r[c] || '—'}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>

            {activity.length > 0 && (
              <div className="rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-default)] overflow-hidden">
                <div className="px-4 py-2.5 bg-[var(--bg-subtle)] border-b border-[var(--border-subtle)] text-[11.5px] font-semibold uppercase tracking-[0.06em] text-[var(--text-muted)]">
                  Recent activity
                </div>
                <div className="divide-y divide-[var(--border-subtle)] max-h-60 overflow-y-auto">
                  {activity.slice(0, 20).map((a) => (
                    <div key={a.id} className="px-4 py-2 flex items-center justify-between gap-3 text-[12.5px]">
                      <span className="text-[var(--text-primary)]">{a.summary}</span>
                      <span className="font-mono text-[11px] text-[var(--text-faint)] shrink-0">
                        {new Date(a.at).toLocaleTimeString()}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* APPEARANCE TAB */}
        {tab === 'appearance' && (
          <div className="space-y-4">
            <div className="rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-default)] p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h3 className="text-[14.5px] font-semibold text-[var(--text-primary)]">
                  Color theme
                </h3>
                <p className="text-[12.5px] text-[var(--text-muted)]">
                  Currently using {darkMode ? 'Dark' : 'Light'} mode.
                </p>
              </div>
              <button
                type="button"
                onClick={onToggleDarkMode}
                className="h-9 px-4 rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[13px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0"
              >
                {darkMode ? <Sun className="w-4 h-4 shrink-0" /> : <Moon className="w-4 h-4 shrink-0" />}
                Switch to {darkMode ? 'Light' : 'Dark'} mode
              </button>
            </div>

            <PWAInstallButton variant="settings" />

            <div className="rounded-2xl bg-[var(--bg-surface)] border border-[var(--danger)]/30 p-5 flex flex-wrap items-center justify-between gap-4">
              <div>
                <h3 className="text-[14.5px] font-semibold text-[var(--danger)]">
                  Reset starter workspace
                </h3>
                <p className="text-[12.5px] text-[var(--text-muted)]">
                  Restores default starter libraries and sample records in this browser.
                </p>
              </div>
              {confirmReset ? (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setConfirmReset(false)}
                    className="h-9 px-3 rounded-lg border border-[var(--border-default)] text-[13px] text-[var(--text-primary)]"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onResetWorkspace();
                      setConfirmReset(false);
                      setNotice('Workspace reset to starter libraries.');
                    }}
                    className="h-9 px-4 rounded-lg bg-[var(--danger)] text-white text-[13px] font-semibold inline-flex items-center gap-1.5"
                  >
                    <RotateCcw className="w-3.5 h-3.5" /> Confirm Reset
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmReset(true)}
                  className="h-9 px-4 rounded-lg border border-[var(--danger)]/40 text-[var(--danger)] hover:bg-[var(--danger-soft)] text-[13px] font-medium"
                >
                  Reset Workspace
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
