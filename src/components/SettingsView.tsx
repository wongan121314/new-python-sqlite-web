/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo, useState } from 'react';
import {
  ShieldCheck,
  DatabaseBackup,
  Terminal,
  Download,
  Palette,
  RotateCcw,
  CheckCircle2,
  AlertTriangle,
  History,
  Lock,
  Unlock,
  Trash2,
} from 'lucide-react';
import { CellValue, TableObj } from './RecordModals';

export interface TableStyleConfig {
  color: string;
  bgColor: string;
  group: string;
  description?: string;
}

export interface BackupEntry {
  id: string;
  label: string;
  createdAt: string;
  checksum: string;
  tableCount: number;
  rowCount: number;
  payloadJson: string;
}

export interface ActivityEntry {
  timestamp: string;
  action: string;
  status: 'ok' | 'blocked' | 'error';
  detail: string;
  rowCount: number;
}

interface SettingsViewProps {
  tables: TableObj[];
  tableStyles: Record<string, TableStyleConfig>;
  onUpdateTableStyle: (tableName: string, patch: Partial<TableStyleConfig>) => void;
  backups: BackupEntry[];
  onCreateBackup: (label: string) => void;
  onVerifyBackup: (id: string) => { valid: boolean; message: string };
  onRestoreBackup: (id: string) => void;
  activityLog: ActivityEntry[];
  onLogActivity: (entry: Omit<ActivityEntry, 'timestamp'>) => void;
  lockedTables: string[];
  defaultTableNames: string[];
  onToggleTableLock: (tableName: string) => void;
  onDeleteTableByName: (tableName: string) => void;
  readOnly: boolean;
}

const SWATCH_COLORS = [
  { label: 'Slate', fg: '#2c4c86', bg: '#eef3fb' },
  { label: 'Teal', fg: '#1d6b66', bg: '#e6f4f2' },
  { label: 'Amber', fg: '#945d06', bg: '#fdf4e2' },
  { label: 'Rose', fg: '#9e2f2f', bg: '#fbeaea' },
  { label: 'Plum', fg: '#6b3e82', bg: '#f4edf8' },
  { label: 'Forest', fg: '#2b6a3e', bg: '#e9f4ec' },
];

function sqlLiteral(val: CellValue): string {
  if (val === null || val === undefined) return 'NULL';
  if (typeof val === 'number') return String(val);
  if (typeof val === 'object') return `'${JSON.stringify(val).replace(/'/g, "''")}'`;
  return `'${String(val).replace(/'/g, "''")}'`;
}

function classifySqlPreview(raw: string): { kind: 'read' | 'mutation' | 'blocked'; reason: string } {
  const s = raw.trim();
  if (!s) return { kind: 'blocked', reason: 'Enter a SQL statement first.' };
  if (/\b(ATTACH|DETACH|LOAD_EXTENSION)\b/i.test(s)) {
    return { kind: 'blocked', reason: 'ATTACH, DETACH, and LOAD_EXTENSION are blocked.' };
  }
  if (/\b(INSERT|UPDATE|DELETE|ALTER|DROP|REPLACE)\b[\s\S]*\bsqlite_/i.test(s)) {
    return { kind: 'blocked', reason: 'Writing to SQLite internal tables (sqlite_*) is prohibited.' };
  }
  if (/^\s*(INSERT|UPDATE|DELETE|REPLACE|CREATE|ALTER|DROP|VACUUM|REINDEX)\b/i.test(s)) {
    return { kind: 'mutation', reason: 'This query changes data or schema. Confirmation required.' };
  }
  if (/^\s*(SELECT|WITH|EXPLAIN|PRAGMA)\b/i.test(s)) {
    return { kind: 'read', reason: 'Read-only query.' };
  }
  return { kind: 'blocked', reason: 'Unsupported SQL statement type.' };
}

export function SettingsView({
  tables,
  tableStyles,
  onUpdateTableStyle,
  backups,
  onCreateBackup,
  onVerifyBackup,
  onRestoreBackup,
  activityLog,
  onLogActivity,
  lockedTables,
  defaultTableNames,
  onToggleTableLock,
  onDeleteTableByName,
  readOnly,
}: SettingsViewProps) {
  const [section, setSection] = useState<'tables' | 'sql' | 'backup' | 'appearance'>('tables');
  const [pendingDeleteTable, setPendingDeleteTable] = useState<string | null>(null);
  const [deleteTableConfirmed, setDeleteTableConfirmed] = useState(false);

  // Backup state
  const [backupLabel, setBackupLabel] = useState('manual');
  const [verifyFeedback, setVerifyFeedback] = useState<{ id: string; valid: boolean; message: string } | null>(null);
  const [pendingRestoreId, setPendingRestoreId] = useState<string | null>(null);
  const [restoreConfirmed, setRestoreConfirmed] = useState(false);

  // SQL & Export state
  const [authorizedStaff, setAuthorizedStaff] = useState(false);
  const [sqlText, setSqlText] = useState('SELECT * FROM tasks LIMIT 20;');
  const [rowLimit, setRowLimit] = useState(100);
  const [confirmMutation, setConfirmMutation] = useState(false);
  const [sqlResult, setSqlResult] = useState<{ columns: string[]; rows: CellValue[][]; message: string } | null>(null);
  const [sqlError, setSqlError] = useState<string | null>(null);

  // Export state
  const userTables = useMemo(() => tables.filter((t) => t.kind === 'table'), [tables]);
  const [exportSelected, setExportSelected] = useState<string[]>(() => userTables.map((t) => t.name));
  const [exportFormat, setExportFormat] = useState<'sql' | 'json' | 'csv'>('sql');
  const [exportPreview, setExportPreview] = useState<string>('');

  const classification = useMemo(() => classifySqlPreview(sqlText), [sqlText]);

  const buildExportContent = (): string => {
    const chosen = exportSelected.length ? exportSelected : userTables.map((t) => t.name);
    if (exportFormat === 'json') {
      const payload: Record<string, unknown> = { format: 'fieldbase_export', version: 1, tables: {} };
      const tblMap: Record<string, unknown> = {};
      chosen.forEach((name) => {
        const t = tables.find((x) => x.name === name);
        if (t) tblMap[name] = t.rows.slice(0, rowLimit);
      });
      payload.tables = tblMap;
      return JSON.stringify(payload, null, 2);
    }
    if (exportFormat === 'csv') {
      const t = tables.find((x) => x.name === chosen[0]);
      if (!t) return '';
      const cols = t.columns.map((c) => c.name);
      const q = (s: string) => {
        const safe = /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
        return `"${safe.replace(/"/g, '""')}"`;
      };
      const lines = [cols.map(q).join(',')];
      t.rows.slice(0, rowLimit).forEach((r) => {
        lines.push(cols.map((c) => q(r[c] === null || r[c] === undefined ? '' : String(r[c]))).join(','));
      });
      return lines.join('\r\n');
    }
    // SQL dump
    const lines = [
      '-- Fieldbase SQL Export',
      `-- Generated: ${new Date().toISOString()}`,
      'PRAGMA foreign_keys = OFF;',
      'BEGIN TRANSACTION;',
      '',
    ];
    chosen.forEach((name) => {
      const t = tables.find((x) => x.name === name);
      if (!t) return;
      lines.push(`-- Table: ${t.name}`);
      if (t.sql) lines.push(t.sql.replace(/;+$/, '') + ';');
      const cols = t.columns.map((c) => `"${c.name.replace(/"/g, '""')}"`).join(', ');
      t.rows.slice(0, rowLimit).forEach((r) => {
        const vals = t.columns.map((c) => sqlLiteral(r[c.name])).join(', ');
        lines.push(`INSERT INTO "${t.name.replace(/"/g, '""')}" (${cols}) VALUES (${vals});`);
      });
      lines.push('');
    });
    lines.push('COMMIT;', 'PRAGMA foreign_keys = ON;');
    return lines.join('\n');
  };

  const handleDownloadExport = () => {
    const content = buildExportContent();
    setExportPreview(content.slice(0, 4000));
    const ext = exportFormat;
    const mime =
      exportFormat === 'json'
        ? 'application/json;charset=utf-8'
        : exportFormat === 'csv'
          ? 'text/csv;charset=utf-8'
          : 'application/sql;charset=utf-8';
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `fieldbase_export.${ext}`;
    a.click();
    URL.revokeObjectURL(url);
    onLogActivity({
      action: `export_${ext}`,
      status: 'ok',
      detail: `Tables: ${exportSelected.join(', ') || 'all'} (limit ${rowLimit})`,
      rowCount: exportSelected.length || userTables.length,
    });
  };

  const handleRunSqlPreview = () => {
    setSqlError(null);
    setSqlResult(null);
    if (!authorizedStaff) {
      setSqlError('Enable "Authorized Staff Mode" first to use the SQL workspace.');
      return;
    }
    if (classification.kind === 'blocked') {
      setSqlError(classification.reason);
      onLogActivity({ action: 'sql_blocked', status: 'blocked', detail: sqlText.slice(0, 120), rowCount: 0 });
      return;
    }
    if (classification.kind === 'mutation') {
      if (readOnly) {
        setSqlError('Data-changing SQL is disabled in read-only mode.');
        return;
      }
      if (!confirmMutation) {
        setSqlError('Check the confirmation box before running a data- or schema-changing statement.');
        return;
      }
      setSqlError(
        'Direct write SQL runs in the Python Flask server (python main.py your.sqlite → Settings → SQL). Use the browser UI tabs for local edits.'
      );
      onLogActivity({ action: 'sql_mutation_info', status: 'blocked', detail: sqlText.slice(0, 120), rowCount: 0 });
      return;
    }
    // Lightweight client-side SELECT preview over loaded snapshot tables
    const match = sqlText.match(/SELECT\s+(.+?)\s+FROM\s+["'`]?([A-Za-z0-9_]+)["'`]?(?:\s+LIMIT\s+(\d+))?/i);
    if (!match) {
      setSqlError(
        'In browser preview, run simple queries like "SELECT * FROM tasks LIMIT 20;". Full SQLite SQL runs via python main.py.'
      );
      return;
    }
    const targetName = match[2];
    const tbl = tables.find((t) => t.name.toLowerCase() === targetName.toLowerCase());
    if (!tbl) {
      setSqlError(`Table or view "${targetName}" was not found.`);
      onLogActivity({ action: 'sql_error', status: 'error', detail: sqlText.slice(0, 120), rowCount: 0 });
      return;
    }
    const limit = Math.min(rowLimit, match[3] ? Math.max(1, Number(match[3])) : rowLimit);
    const selectList = match[1].trim();
    const cols =
      selectList === '*'
        ? tbl.columns.map((c) => c.name)
        : selectList
            .split(',')
            .map((s) => s.trim().replace(/^["'`]|["'`]$/g, ''))
            .filter((c) => tbl.columns.some((col) => col.name === c));
    if (cols.length === 0) {
      setSqlError('No matching columns found in SELECT list.');
      return;
    }
    const rows = tbl.rows.slice(0, limit).map((r) => cols.map((c) => r[c] ?? null));
    setSqlResult({
      columns: cols,
      rows,
      message: `Returned ${rows.length} row(s) from ${tbl.name} (preview limit ${limit}).`,
    });
    onLogActivity({ action: 'sql_read', status: 'ok', detail: sqlText.slice(0, 120), rowCount: rows.length });
  };

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Settings</h1>
        <p className="text-xs text-[#5b6270] mt-0.5">
          Advanced SQL &amp; Export workspace, database backup &amp; restore, and table color/group customization
        </p>
      </div>

      <div className="flex flex-wrap border-b border-[#e1ded7] gap-1 text-xs">
        {(
          [
            ['tables', 'Tables (Lock & Delete)', Lock],
            ['sql', 'SQL & Export', Terminal],
            ['backup', 'Backup & Restore', DatabaseBackup],
            ['appearance', 'Table Colors & Groups', Palette],
          ] as const
        ).map(([key, label, Icon]) => (
          <button
            key={key}
            type="button"
            onClick={() => setSection(key)}
            className={`px-3.5 py-2 font-medium border-b-2 inline-flex items-center gap-1.5 cursor-pointer ${
              section === key
                ? 'border-[#2c4c86] text-[#2c4c86]'
                : 'border-transparent text-[#5b6270] hover:text-[#181c23]'
            }`}
          >
            <Icon className="w-3.5 h-3.5" />
            {label}
          </button>
        ))}
      </div>

      {section === 'tables' && (
        <div className="bg-white border border-[#e1ded7] rounded-md p-4 space-y-3 text-xs">
          <div>
            <h2 className="text-sm font-semibold inline-flex items-center gap-1.5">
              <Lock className="w-4 h-4 text-[#2c4c86]" />
              Table Protection &amp; Deletion
            </h2>
            <p className="text-[#5b6270] mt-0.5">
              Lock tables to prevent accidental deletion across both the Schema tab and Settings. Unlock a table before permanently deleting it.
            </p>
          </div>
          {userTables.length === 0 ? (
            <p className="text-[#5b6270] py-3">No user tables remain in this workspace.</p>
          ) : (
            <div className="overflow-x-auto border border-[#e1ded7] rounded">
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr className="bg-[#f0eee8] text-left text-[#5b6270]">
                    <th className="px-3 py-2 border-b border-[#e1ded7]">Table</th>
                    <th className="px-3 py-2 border-b border-[#e1ded7]">Category</th>
                    <th className="px-3 py-2 border-b border-[#e1ded7]">Rows</th>
                    <th className="px-3 py-2 border-b border-[#e1ded7]">Protection</th>
                    <th className="px-3 py-2 border-b border-[#e1ded7]">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {userTables.map((t) => {
                    const isLocked = lockedTables.includes(t.name);
                    const isDefault = defaultTableNames.includes(t.name);
                    const isConfirming = pendingDeleteTable === t.name;
                    return (
                      <tr key={t.name} className="border-b border-[#efece5] last:border-b-0">
                        <td className="px-3 py-2 font-mono font-semibold text-[#181c23]">{t.name}</td>
                        <td className="px-3 py-2 text-[#5b6270]">
                          {isDefault ? 'Default' : 'My Table'}
                        </td>
                        <td className="px-3 py-2 font-mono">{t.rows.length}</td>
                        <td className="px-3 py-2">
                          {isLocked ? (
                            <span className="inline-flex items-center gap-1 text-[#945d06] font-semibold">
                              <Lock className="w-3 h-3" />
                              Locked
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-[#5b6270]">
                              <Unlock className="w-3 h-3" />
                              Unlocked
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2">
                          {readOnly ? (
                            <span className="text-[#5b6270]">Read-only</span>
                          ) : (
                            <div className="flex flex-wrap items-center gap-2">
                              <button
                                type="button"
                                onClick={() => {
                                  onToggleTableLock(t.name);
                                  if (pendingDeleteTable === t.name) {
                                    setPendingDeleteTable(null);
                                    setDeleteTableConfirmed(false);
                                  }
                                }}
                                className="px-2.5 py-1 rounded border border-[#cbc6bc] bg-white hover:bg-[#f0eee8] font-medium inline-flex items-center gap-1 cursor-pointer"
                              >
                                {isLocked ? (
                                  <>
                                    <Unlock className="w-3 h-3" />
                                    Unlock
                                  </>
                                ) : (
                                  <>
                                    <Lock className="w-3 h-3" />
                                    Lock
                                  </>
                                )}
                              </button>
                              {isLocked ? (
                                <button
                                  type="button"
                                  disabled
                                  title="Unlock this table before deleting"
                                  className="px-2.5 py-1 rounded border border-[#e1ded7] bg-[#f4f2ec] text-[#8d929c] inline-flex items-center gap-1 cursor-not-allowed"
                                >
                                  <Trash2 className="w-3 h-3" />
                                  Delete
                                </button>
                              ) : isConfirming ? (
                                <div className="inline-flex flex-wrap items-center gap-2 px-2 py-1 rounded border border-[#e4b5b5] bg-[#fbeaea]">
                                  <label className="inline-flex items-center gap-1 text-[#9e2f2f] cursor-pointer">
                                    <input
                                      type="checkbox"
                                      checked={deleteTableConfirmed}
                                      onChange={(e) => setDeleteTableConfirmed(e.target.checked)}
                                    />
                                    Confirm permanent delete
                                  </label>
                                  <button
                                    type="button"
                                    disabled={!deleteTableConfirmed}
                                    onClick={() => {
                                      onDeleteTableByName(t.name);
                                      setPendingDeleteTable(null);
                                      setDeleteTableConfirmed(false);
                                    }}
                                    className="px-2 py-0.5 rounded bg-[#9e2f2f] text-white font-medium disabled:opacity-40 cursor-pointer"
                                  >
                                    Delete Now
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setPendingDeleteTable(null);
                                      setDeleteTableConfirmed(false);
                                    }}
                                    className="px-2 py-0.5 rounded border border-[#cbc6bc] bg-white cursor-pointer"
                                  >
                                    Cancel
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setPendingDeleteTable(t.name);
                                    setDeleteTableConfirmed(false);
                                  }}
                                  className="px-2.5 py-1 rounded border border-[#d6a4a4] bg-white hover:bg-[#fbeaea] text-[#9e2f2f] font-medium inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <Trash2 className="w-3 h-3" />
                                  Delete
                                </button>
                              )}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {section === 'sql' && (
        <div className="space-y-4">
          <div className="bg-white border border-[#e1ded7] rounded-md p-4 space-y-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold inline-flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-[#2c4c86]" />
                SQL Workspace (Restricted to Authorized Staff)
              </h2>
              <label className="inline-flex items-center gap-2 font-medium cursor-pointer px-2.5 py-1 rounded border border-[#cbc6bc] bg-[#faf9f5]">
                <input
                  type="checkbox"
                  checked={authorizedStaff}
                  onChange={(e) => setAuthorizedStaff(e.target.checked)}
                />
                Authorized Staff Mode
              </label>
            </div>

            <textarea
              value={sqlText}
              onChange={(e) => setSqlText(e.target.value)}
              rows={4}
              disabled={!authorizedStaff}
              className="w-full px-3 py-2 border border-[#cbc6bc] rounded font-mono text-xs disabled:bg-[#f0eee8] disabled:text-[#8f96a3]"
              placeholder="SELECT * FROM tasks LIMIT 20;"
            />

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`px-2 py-0.5 rounded font-mono font-semibold text-[11px] ${
                    classification.kind === 'read'
                      ? 'bg-[#e6f4f2] text-[#1d6b66]'
                      : classification.kind === 'mutation'
                        ? 'bg-[#fdf4e2] text-[#945d06]'
                        : 'bg-[#fbeaea] text-[#9e2f2f]'
                  }`}
                >
                  {classification.kind.toUpperCase()}
                </span>
                <span className="text-[#5b6270]">{classification.reason}</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={rowLimit}
                  onChange={(e) => setRowLimit(Number(e.target.value))}
                  className="px-2 py-1 border border-[#cbc6bc] rounded bg-white"
                  aria-label="Row limit"
                >
                  <option value={25}>Limit: 25</option>
                  <option value={100}>Limit: 100</option>
                  <option value={500}>Limit: 500</option>
                  <option value={1000}>Limit: 1000</option>
                </select>
                {classification.kind === 'mutation' && (
                  <label className="inline-flex items-center gap-1.5 text-[#945d06] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={confirmMutation}
                      onChange={(e) => setConfirmMutation(e.target.checked)}
                    />
                    Confirm data change
                  </label>
                )}
                <button
                  type="button"
                  onClick={handleRunSqlPreview}
                  disabled={!authorizedStaff}
                  className="px-3 py-1.5 rounded bg-[#2c4c86] hover:bg-[#223c6c] text-white font-medium disabled:opacity-45 cursor-pointer"
                >
                  Run SQL
                </button>
              </div>
            </div>

            {sqlError && (
              <div className="px-3 py-2 rounded bg-[#fbeaea] border border-[#d6a4a4] text-[#9e2f2f]">
                {sqlError}
              </div>
            )}

            {sqlResult && (
              <div className="space-y-2">
                <div className="text-[#1d6b66] font-medium">{sqlResult.message}</div>
                <div className="overflow-x-auto border border-[#e1ded7] rounded-md">
                  <table className="w-full text-xs border-collapse">
                    <thead>
                      <tr className="bg-[#f0eee8] text-left text-[#5b6270]">
                        {sqlResult.columns.map((c) => (
                          <th key={c} className="px-2.5 py-1.5 font-mono border-b border-[#e1ded7]">
                            {c}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {sqlResult.rows.map((r, ri) => (
                        <tr key={ri} className="border-b border-[#e1ded7] last:border-b-0">
                          {r.map((val, ci) => (
                            <td key={ci} className="px-2.5 py-1.5 font-mono">
                              {val === null ? <span className="italic text-[#8f96a3]">NULL</span> : String(val)}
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

          <div className="bg-white border border-[#e1ded7] rounded-md p-4 space-y-3 text-xs">
            <h2 className="text-sm font-semibold inline-flex items-center gap-1.5">
              <Download className="w-4 h-4 text-[#2c4c86]" />
              Export Tables (CSV / JSON / SQL) with Preview
            </h2>
            <div className="flex flex-wrap gap-3">
              {userTables.map((t) => {
                const checked = exportSelected.includes(t.name);
                return (
                  <label key={t.name} className="inline-flex items-center gap-1.5 cursor-pointer font-mono">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        setExportSelected((prev) =>
                          checked ? prev.filter((x) => x !== t.name) : [...prev, t.name]
                        )
                      }
                    />
                    {t.name}
                  </label>
                );
              })}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={exportFormat}
                onChange={(e) => setExportFormat(e.target.value as 'sql' | 'json' | 'csv')}
                className="px-2 py-1.5 border border-[#cbc6bc] rounded bg-white"
              >
                <option value="sql">SQL Dump (.sql)</option>
                <option value="json">JSON Export (.json)</option>
                <option value="csv">CSV (first selected table)</option>
              </select>
              <button
                type="button"
                onClick={() => setExportPreview(buildExportContent().slice(0, 4000))}
                className="px-3 py-1.5 rounded border border-[#cbc6bc] bg-white hover:bg-[#f0eee8] font-medium cursor-pointer"
              >
                Preview Export
              </button>
              <button
                type="button"
                onClick={handleDownloadExport}
                className="px-3 py-1.5 rounded bg-[#1d6b66] hover:bg-[#165450] text-white font-medium inline-flex items-center gap-1 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                Download .{exportFormat}
              </button>
            </div>
            {exportPreview && (
              <pre className="p-3 rounded bg-[#f4f2ec] border border-[#e1ded7] text-[11px] font-mono overflow-x-auto max-h-60 whitespace-pre-wrap">
                {exportPreview}
              </pre>
            )}
          </div>

          <div className="bg-white border border-[#e1ded7] rounded-md p-4 space-y-2 text-xs">
            <h2 className="text-sm font-semibold inline-flex items-center gap-1.5">
              <History className="w-4 h-4 text-[#2c4c86]" />
              Query &amp; Export Activity Log ({activityLog.length})
            </h2>
            {activityLog.length === 0 ? (
              <p className="text-[#5b6270]">No queries or exports logged yet.</p>
            ) : (
              <div className="overflow-x-auto border border-[#e1ded7] rounded-md">
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="bg-[#f0eee8] text-left text-[#5b6270]">
                      <th className="px-2.5 py-1.5 border-b border-[#e1ded7]">Time</th>
                      <th className="px-2.5 py-1.5 border-b border-[#e1ded7]">Action</th>
                      <th className="px-2.5 py-1.5 border-b border-[#e1ded7]">Status</th>
                      <th className="px-2.5 py-1.5 border-b border-[#e1ded7]">Rows</th>
                      <th className="px-2.5 py-1.5 border-b border-[#e1ded7]">Detail</th>
                    </tr>
                  </thead>
                  <tbody>
                    {activityLog.slice(0, 25).map((entry, idx) => (
                      <tr key={idx} className="border-b border-[#e1ded7] last:border-b-0">
                        <td className="px-2.5 py-1.5 font-mono text-[#5b6270] whitespace-nowrap">{entry.timestamp}</td>
                        <td className="px-2.5 py-1.5 font-mono">{entry.action}</td>
                        <td className="px-2.5 py-1.5 font-mono">{entry.status}</td>
                        <td className="px-2.5 py-1.5 font-mono">{entry.rowCount}</td>
                        <td className="px-2.5 py-1.5 font-mono truncate max-w-[300px]">{entry.detail}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {section === 'backup' && (
        <div className="bg-white border border-[#e1ded7] rounded-md p-4 space-y-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold">Database Backup &amp; Restore</h2>
              <p className="text-[#5b6270] mt-0.5">
                Every backup stores a checksum so you can verify integrity before restoring. Restoring automatically saves a safety backup first.
              </p>
            </div>
            {!readOnly && (
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={backupLabel}
                  onChange={(e) => setBackupLabel(e.target.value)}
                  placeholder="Label (e.g. before_import)"
                  className="px-2.5 py-1.5 border border-[#cbc6bc] rounded w-40"
                />
                <button
                  type="button"
                  onClick={() => onCreateBackup(backupLabel)}
                  className="px-3 py-1.5 rounded bg-[#2c4c86] hover:bg-[#223c6c] text-white font-medium cursor-pointer"
                >
                  Create Backup
                </button>
              </div>
            )}
          </div>

          {verifyFeedback && (
            <div
              className={`px-3 py-2 rounded border inline-flex items-center gap-1.5 ${
                verifyFeedback.valid
                  ? 'bg-[#e6f4f2] border-[#b7dbd6] text-[#1d6b66]'
                  : 'bg-[#fbeaea] border-[#d6a4a4] text-[#9e2f2f]'
              }`}
            >
              {verifyFeedback.valid ? <CheckCircle2 className="w-4 h-4" /> : <AlertTriangle className="w-4 h-4" />}
              <span>{verifyFeedback.message}</span>
            </div>
          )}

          {backups.length === 0 ? (
            <p className="text-[#5b6270]">No backups created yet.</p>
          ) : (
            <div className="overflow-x-auto border border-[#e1ded7] rounded-md">
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="bg-[#f0eee8] text-left text-[#5b6270]">
                    <th className="px-3 py-2 border-b border-[#e1ded7]">Label</th>
                    <th className="px-3 py-2 border-b border-[#e1ded7]">Created</th>
                    <th className="px-3 py-2 border-b border-[#e1ded7]">Tables / Rows</th>
                    <th className="px-3 py-2 border-b border-[#e1ded7]">Checksum</th>
                    <th className="px-3 py-2 border-b border-[#e1ded7]">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {backups.map((b) => (
                    <tr key={b.id} className="border-b border-[#e1ded7] last:border-b-0">
                      <td className="px-3 py-2 font-medium">{b.label}</td>
                      <td className="px-3 py-2 font-mono text-[#5b6270]">{b.createdAt}</td>
                      <td className="px-3 py-2 font-mono">
                        {b.tableCount} tables · {b.rowCount} rows
                      </td>
                      <td className="px-3 py-2 font-mono text-[#5b6270]">{b.checksum.slice(0, 12)}...</td>
                      <td className="px-3 py-2">
                        <div className="flex flex-wrap gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              const res = onVerifyBackup(b.id);
                              setVerifyFeedback({ id: b.id, ...res });
                            }}
                            className="px-2 py-1 rounded border border-[#cbc6bc] hover:bg-[#f0eee8] cursor-pointer"
                          >
                            Verify
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              const blob = new Blob([b.payloadJson], { type: 'application/json' });
                              const url = URL.createObjectURL(blob);
                              const a = document.createElement('a');
                              a.href = url;
                              a.download = `fieldbase_backup_${b.label}_${b.id}.json`;
                              a.click();
                              URL.revokeObjectURL(url);
                            }}
                            className="px-2 py-1 rounded border border-[#cbc6bc] hover:bg-[#f0eee8] cursor-pointer"
                          >
                            Download
                          </button>
                          {!readOnly && (
                            <button
                              type="button"
                              onClick={() => {
                                setPendingRestoreId(b.id);
                                setRestoreConfirmed(false);
                              }}
                              className="px-2 py-1 rounded border border-[#d6a4a4] text-[#9e2f2f] hover:bg-[#fbeaea] inline-flex items-center gap-1 cursor-pointer"
                            >
                              <RotateCcw className="w-3 h-3" />
                              Restore
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {pendingRestoreId && (
            <div className="p-3 rounded border border-[#d6a4a4] bg-[#fbeaea] space-y-2">
              <div className="font-semibold text-[#9e2f2f]">
                Confirm database restore
              </div>
              <p className="text-[#5b6270]">
                This replaces current tables and records with the selected verified backup. A pre-restore safety backup will be created automatically first.
              </p>
              <label className="inline-flex items-center gap-2 cursor-pointer font-medium">
                <input
                  type="checkbox"
                  checked={restoreConfirmed}
                  onChange={(e) => setRestoreConfirmed(e.target.checked)}
                />
                Yes, verify and restore this backup
              </label>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={!restoreConfirmed}
                  onClick={() => {
                    onRestoreBackup(pendingRestoreId);
                    setPendingRestoreId(null);
                    setRestoreConfirmed(false);
                  }}
                  className="px-3 py-1.5 rounded bg-[#9e2f2f] text-white font-medium disabled:opacity-45 cursor-pointer"
                >
                  Restore Now
                </button>
                <button
                  type="button"
                  onClick={() => setPendingRestoreId(null)}
                  className="px-3 py-1.5 rounded border border-[#cbc6bc] bg-white hover:bg-[#f0eee8] cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {section === 'appearance' && (
        <div className="bg-white border border-[#e1ded7] rounded-md p-4 space-y-3 text-xs">
          <div>
            <h2 className="text-sm font-semibold">Customize Table Colors &amp; Groups</h2>
            <p className="text-[#5b6270] mt-0.5">
              Organize database tables into collapsible sidebar folders and assign accent colors and background tints (stored separately from SQLite table schemas).
            </p>
          </div>
          <div className="overflow-x-auto border border-[#e1ded7] rounded-md">
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="bg-[#f0eee8] text-left text-[#5b6270]">
                  <th className="px-3 py-2 border-b border-[#e1ded7]">Table</th>
                  <th className="px-3 py-2 border-b border-[#e1ded7]">Group / Folder</th>
                  <th className="px-3 py-2 border-b border-[#e1ded7]">Accent Color</th>
                  <th className="px-3 py-2 border-b border-[#e1ded7]">Background Tint</th>
                  <th className="px-3 py-2 border-b border-[#e1ded7]">Presets</th>
                </tr>
              </thead>
              <tbody>
                {userTables.map((t) => {
                  const st = tableStyles[t.name] || { color: '#2c4c86', bgColor: '#ffffff', group: '' };
                  return (
                    <tr key={t.name} className="border-b border-[#e1ded7] last:border-b-0">
                      <td className="px-3 py-2 font-mono font-semibold">
                        <span
                          className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded"
                          style={{ backgroundColor: st.bgColor, color: st.color }}
                        >
                          <span
                            className="inline-block w-2 h-2 rounded-full"
                            style={{ backgroundColor: st.color }}
                          />
                          {t.name}
                        </span>
                      </td>
                      <td className="px-3 py-2">
                        <input
                          type="text"
                          value={st.group}
                          onChange={(e) => onUpdateTableStyle(t.name, { group: e.target.value })}
                          placeholder="e.g. CRM, Operations"
                          className="px-2 py-1 border border-[#cbc6bc] rounded w-40"
                        />
                      </td>
                      <td className="px-3 py-2">
                        <input
                          type="color"
                          value={st.color || '#2c4c86'}
                          onChange={(e) => onUpdateTableStyle(t.name, { color: e.target.value })}
                          className="h-7 w-12 border border-[#cbc6bc] rounded cursor-pointer"
                          aria-label={`${t.name} accent color`}
                        />
                      </td>
                      <td className="px-3 py-2">
                        <input
                          type="color"
                          value={st.bgColor || '#ffffff'}
                          onChange={(e) => onUpdateTableStyle(t.name, { bgColor: e.target.value })}
                          className="h-7 w-12 border border-[#cbc6bc] rounded cursor-pointer"
                          aria-label={`${t.name} background tint`}
                        />
                      </td>
                      <td className="px-3 py-2">
                        <div className="flex flex-wrap gap-1">
                          {SWATCH_COLORS.map((sw) => (
                            <button
                              key={sw.label}
                              type="button"
                              onClick={() => onUpdateTableStyle(t.name, { color: sw.fg, bgColor: sw.bg })}
                              className="w-5 h-5 rounded-full border border-[#cbc6bc] cursor-pointer"
                              style={{ backgroundColor: sw.fg }}
                              title={sw.label}
                              aria-label={`${sw.label} theme`}
                            />
                          ))}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
