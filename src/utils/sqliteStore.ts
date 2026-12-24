/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import initSqlJs, { Database, SqlJsStatic, SqlValue } from 'sql.js';
import {
  CellValue,
  FieldDef,
  FieldType,
  LIBRARY_COLORS,
  LibraryDef,
  RecordRow,
  slugifyKey,
  uid,
} from '../types/database';
import type { SavedChartDef } from '../components/LibraryChartsPanel';
import type { ActivityEntry, WorkspaceBackup } from '../components/WorkspaceSettings';
import type { TriggerLogEntry, TriggerRule } from './triggerEngine';

export interface WorkspaceSnapshot {
  libraries: LibraryDef[];
  recordsByLibrary: Record<string, RecordRow[]>;
  savedCharts: SavedChartDef[];
  backups: WorkspaceBackup[];
  activity: ActivityEntry[];
  triggers: TriggerRule[];
  triggerLogs: TriggerLogEntry[];
  darkMode: boolean;
}

export interface LibraryTableMap {
  libraryId: string;
  libraryName: string;
  tableName: string;
  rowCount: number;
}

export interface SafeSqlResult {
  columns: string[];
  rows: Array<Record<string, string>>;
  rowCount: number;
  truncated: boolean;
  durationMs: number;
  error?: string;
}

const SCHEMA_VERSION = '1';
const IDB_NAME = 'fieldbase_sqlite_db';
const IDB_STORE = 'files';
const IDB_KEY = 'main.sqlite';
const SQLITE_MAGIC = 'SQLite format 3\0';

const INTERNAL_TABLE_NAMES = new Set([
  'fb_meta',
  'fb_libraries',
  'fb_records',
  'fb_charts',
  'fb_backups',
  'fb_activity',
  'fb_triggers',
  'fb_trigger_logs',
]);

const ALLOWED_PRAGMAS = new Set([
  'table_info',
  'table_xinfo',
  'table_list',
  'database_list',
  'foreign_key_list',
  'index_list',
  'index_info',
  'integrity_check',
  'quick_check',
  'user_version',
  'schema_version',
  'compile_options',
  'page_count',
  'page_size',
]);

const BLOCKED_START_KEYWORDS = new Set([
  'DROP',
  'ALTER',
  'DELETE',
  'UPDATE',
  'INSERT',
  'REPLACE',
  'CREATE',
  'ATTACH',
  'DETACH',
  'VACUUM',
  'REINDEX',
  'BEGIN',
  'COMMIT',
  'ROLLBACK',
  'SAVEPOINT',
]);

/* ---------------- SQL Helpers ---------------- */

export function quoteIdent(identifier: string): string {
  return `"${identifier.replace(/"/g, '""')}"`;
}

export function sanitizeSqlIdentifier(raw: string, fallback: string, used?: Set<string>): string {
  let clean = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);

  if (!clean) clean = fallback;
  if (/^[0-9]/.test(clean)) clean = `${fallback}_${clean}`;
  if (clean.startsWith('sqlite_') || INTERNAL_TABLE_NAMES.has(clean)) {
    clean = `lib_${clean}`;
  }

  if (!used) return clean;
  let candidate = clean;
  let counter = 2;
  while (used.has(candidate) || INTERNAL_TABLE_NAMES.has(candidate)) {
    candidate = `${clean}_${counter}`;
    counter++;
  }
  used.add(candidate);
  return candidate;
}

export function getLibraryTableMappings(
  libraries: LibraryDef[],
  recordsByLibrary: Record<string, RecordRow[]>
): LibraryTableMap[] {
  const used = new Set<string>();
  return libraries.map((lib) => {
    const tableName = sanitizeSqlIdentifier(lib.name, 'library', used);
    return {
      libraryId: lib.id,
      libraryName: lib.name,
      tableName,
      rowCount: (recordsByLibrary[lib.id] || []).length,
    };
  });
}

function sqlTypeForField(type: FieldType): 'INTEGER' | 'REAL' | 'TEXT' {
  if (['integer', 'checkbox', 'duration', 'rating'].includes(type)) return 'INTEGER';
  if (['real', 'range'].includes(type)) return 'REAL';
  return 'TEXT';
}

function fieldTypeFromDeclaredSqlType(declared: string): FieldType {
  const t = (declared || '').toUpperCase();
  if (t.includes('INT') && !t.includes('POINT')) return 'integer';
  if (t.includes('REAL') || t.includes('FLOA') || t.includes('DOUB') || t.includes('NUM') || t.includes('DEC')) {
    return 'real';
  }
  if (t.includes('BOOL')) return 'checkbox';
  if (t.includes('DATETIME') || t.includes('TIMESTAMP')) return 'datetime';
  if (t.includes('DATE')) return 'date';
  if (t.includes('TIME')) return 'time';
  if (t.includes('COLOR')) return 'color';
  if (t.includes('EMAIL')) return 'email';
  if (t.includes('URL')) return 'url';
  if (t.includes('TEL') || t.includes('PHONE')) return 'tel';
  if (t.includes('JSON')) return 'json';
  return 'text';
}

function toSqlBinding(val: CellValue | undefined): SqlValue {
  if (val === undefined || val === null || val === '') return null;
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  if (typeof val === 'string') return val;
  if (typeof val === 'object') return JSON.stringify(val);
  return String(val);
}

function formatSqlCell(val: SqlValue): string {
  if (val === null || val === undefined) return '';
  if (val instanceof Uint8Array) return `[BLOB ${val.byteLength} bytes]`;
  return String(val);
}

export function isValidSqliteHeader(bytes: Uint8Array): boolean {
  if (!bytes || bytes.byteLength < 100) return false;
  for (let i = 0; i < SQLITE_MAGIC.length; i++) {
    if (bytes[i] !== SQLITE_MAGIC.charCodeAt(i)) return false;
  }
  return true;
}

/* ---------------- Schema Initialization ---------------- */

export function ensureFieldbaseSchema(db: Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS fb_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS fb_libraries (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      singular_name TEXT NOT NULL,
      group_name TEXT NOT NULL,
      icon TEXT NOT NULL,
      color TEXT NOT NULL,
      description TEXT NOT NULL,
      is_starter INTEGER NOT NULL DEFAULT 0,
      locked INTEGER NOT NULL DEFAULT 0,
      default_view TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      definition_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS fb_records (
      id TEXT PRIMARY KEY,
      library_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      data_json TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_fb_records_lib ON fb_records(library_id);

    CREATE TABLE IF NOT EXISTS fb_charts (
      id TEXT PRIMARY KEY,
      library_id TEXT,
      data_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS fb_backups (
      id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL,
      data_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS fb_activity (
      id TEXT PRIMARY KEY,
      at TEXT NOT NULL,
      kind TEXT NOT NULL,
      summary TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS fb_triggers (
      id TEXT PRIMARY KEY,
      enabled INTEGER NOT NULL DEFAULT 1,
      data_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS fb_trigger_logs (
      id TEXT PRIMARY KEY,
      at TEXT NOT NULL,
      data_json TEXT NOT NULL
    );
  `);

  db.run(
    `INSERT OR REPLACE INTO fb_meta (key, value) VALUES ('schema_version', ?)`,
    [SCHEMA_VERSION]
  );
}

function getMetaValue(db: Database, key: string): string | null {
  try {
    const stmt = db.prepare(`SELECT value FROM fb_meta WHERE key = ? LIMIT 1`);
    stmt.bind([key]);
    if (stmt.step()) {
      const row = stmt.get();
      stmt.free();
      return row[0] === null || row[0] === undefined ? null : String(row[0]);
    }
    stmt.free();
    return null;
  } catch {
    return null;
  }
}

function tableExists(db: Database, name: string): boolean {
  const stmt = db.prepare(
    `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1`
  );
  stmt.bind([name]);
  const exists = stmt.step();
  stmt.free();
  return exists;
}

/* ---------------- Mirror Relational Tables ---------------- */

function syncMirrorTables(
  db: Database,
  libraries: LibraryDef[],
  recordsByLibrary: Record<string, RecordRow[]>
): LibraryTableMap[] {
  const prevRaw = getMetaValue(db, 'mirror_tables');
  if (prevRaw) {
    try {
      const prevNames = JSON.parse(prevRaw) as string[];
      if (Array.isArray(prevNames)) {
        prevNames.forEach((tName) => {
          if (typeof tName === 'string' && !INTERNAL_TABLE_NAMES.has(tName) && !tName.startsWith('sqlite_')) {
            db.exec(`DROP TABLE IF EXISTS ${quoteIdent(tName)};`);
          }
        });
      }
    } catch {
      // ignore corrupted metadata list
    }
  }

  const mappings = getLibraryTableMappings(libraries, recordsByLibrary);
  const createdNames: string[] = [];

  libraries.forEach((lib, idx) => {
    const map = mappings[idx];
    const usedCols = new Set<string>(['__id', '__created_at', '__updated_at']);
    const fieldCols = lib.fields.map((f) => ({
      field: f,
      colName: sanitizeSqlIdentifier(f.key, 'col', usedCols),
    }));

    const colDefs = [
      `${quoteIdent('__id')} TEXT PRIMARY KEY`,
      `${quoteIdent('__created_at')} TEXT`,
      `${quoteIdent('__updated_at')} TEXT`,
      ...fieldCols.map(({ field, colName }) => `${quoteIdent(colName)} ${sqlTypeForField(field.type)}`),
    ];

    db.exec(`DROP TABLE IF EXISTS ${quoteIdent(map.tableName)};`);
    db.exec(`CREATE TABLE ${quoteIdent(map.tableName)} (\n  ${colDefs.join(',\n  ')}\n);`);
    createdNames.push(map.tableName);

    const rows = recordsByLibrary[lib.id] || [];
    if (rows.length > 0) {
      const allCols = ['__id', '__created_at', '__updated_at', ...fieldCols.map((fc) => fc.colName)];
      const placeholders = allCols.map(() => '?').join(', ');
      const stmt = db.prepare(
        `INSERT OR REPLACE INTO ${quoteIdent(map.tableName)} (${allCols.map(quoteIdent).join(', ')}) VALUES (${placeholders})`
      );
      try {
        for (const r of rows) {
          const vals: SqlValue[] = [
            r.__id,
            r.__createdAt || '',
            r.__updatedAt || '',
            ...fieldCols.map(({ field }) => toSqlBinding(r[field.key])),
          ];
          stmt.run(vals);
        }
      } finally {
        stmt.free();
      }
    }
  });

  db.run(
    `INSERT OR REPLACE INTO fb_meta (key, value) VALUES ('mirror_tables', ?)`,
    [JSON.stringify(createdNames)]
  );

  return mappings;
}

/* ---------------- Workspace Read / Write ---------------- */

export function writeWorkspaceToDatabase(db: Database, snapshot: WorkspaceSnapshot): LibraryTableMap[] {
  ensureFieldbaseSchema(db);
  db.exec('BEGIN TRANSACTION;');
  try {
    db.exec('DELETE FROM fb_libraries;');
    db.exec('DELETE FROM fb_records;');
    db.exec('DELETE FROM fb_charts;');
    db.exec('DELETE FROM fb_backups;');
    db.exec('DELETE FROM fb_activity;');
    db.exec('DELETE FROM fb_triggers;');
    db.exec('DELETE FROM fb_trigger_logs;');

    const libStmt = db.prepare(
      `INSERT INTO fb_libraries (
        id, name, singular_name, group_name, icon, color, description,
        is_starter, locked, default_view, sort_order, definition_json, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    try {
      snapshot.libraries.forEach((lib, i) => {
        libStmt.run([
          lib.id,
          lib.name,
          lib.singularName || lib.name,
          lib.group || 'General',
          lib.icon || 'layers',
          lib.color || '#1d5ce0',
          lib.description || '',
          lib.isStarter ? 1 : 0,
          lib.locked ? 1 : 0,
          lib.defaultView || 'table',
          i,
          JSON.stringify(lib),
          lib.updatedAt || new Date().toISOString(),
        ]);
      });
    } finally {
      libStmt.free();
    }

    const recStmt = db.prepare(
      `INSERT INTO fb_records (id, library_id, created_at, updated_at, data_json) VALUES (?, ?, ?, ?, ?)`
    );
    try {
      Object.entries(snapshot.recordsByLibrary).forEach(([libraryId, rows]) => {
        if (!Array.isArray(rows)) return;
        for (const r of rows) {
          recStmt.run([
            r.__id,
            libraryId,
            r.__createdAt || '',
            r.__updatedAt || '',
            JSON.stringify(r),
          ]);
        }
      });
    } finally {
      recStmt.free();
    }

    const chartStmt = db.prepare(
      `INSERT INTO fb_charts (id, library_id, data_json) VALUES (?, ?, ?)`
    );
    try {
      for (const c of snapshot.savedCharts) {
        chartStmt.run([c.id, c.libraryId || null, JSON.stringify(c)]);
      }
    } finally {
      chartStmt.free();
    }

    const bkpStmt = db.prepare(
      `INSERT INTO fb_backups (id, created_at, data_json) VALUES (?, ?, ?)`
    );
    try {
      for (const b of snapshot.backups) {
        bkpStmt.run([b.id, b.createdAt || '', JSON.stringify(b)]);
      }
    } finally {
      bkpStmt.free();
    }

    const actStmt = db.prepare(
      `INSERT INTO fb_activity (id, at, kind, summary) VALUES (?, ?, ?, ?)`
    );
    try {
      for (const a of snapshot.activity) {
        actStmt.run([a.id, a.at || '', a.kind || 'library', a.summary || '']);
      }
    } finally {
      actStmt.free();
    }

    const trgStmt = db.prepare(
      `INSERT INTO fb_triggers (id, enabled, data_json) VALUES (?, ?, ?)`
    );
    try {
      for (const t of snapshot.triggers) {
        trgStmt.run([t.id, t.enabled ? 1 : 0, JSON.stringify(t)]);
      }
    } finally {
      trgStmt.free();
    }

    const tlogStmt = db.prepare(
      `INSERT INTO fb_trigger_logs (id, at, data_json) VALUES (?, ?, ?)`
    );
    try {
      for (const l of snapshot.triggerLogs) {
        tlogStmt.run([l.id, l.at || '', JSON.stringify(l)]);
      }
    } finally {
      tlogStmt.free();
    }

    db.run(
      `INSERT OR REPLACE INTO fb_meta (key, value) VALUES ('theme', ?)`,
      [snapshot.darkMode ? 'dark' : 'light']
    );
    db.run(
      `INSERT OR REPLACE INTO fb_meta (key, value) VALUES ('updated_at', ?)`,
      [new Date().toISOString()]
    );

    const mappings = syncMirrorTables(db, snapshot.libraries, snapshot.recordsByLibrary);
    db.exec('COMMIT;');
    return mappings;
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // ignore rollback errors
    }
    throw err;
  }
}

export function readWorkspaceFromDatabase(
  db: Database
): { workspace: WorkspaceSnapshot; importedFromGenericTables: boolean } {
  const hasFieldbaseTables = tableExists(db, 'fb_libraries') && tableExists(db, 'fb_records');

  if (!hasFieldbaseTables) {
    return {
      workspace: importGenericSqliteTables(db),
      importedFromGenericTables: true,
    };
  }

  const libraries: LibraryDef[] = [];
  const libRes = db.exec(`SELECT definition_json FROM fb_libraries ORDER BY sort_order ASC, rowid ASC`);
  if (libRes[0]) {
    for (const row of libRes[0].values) {
      try {
        libraries.push(JSON.parse(String(row[0])) as LibraryDef);
      } catch {
        // skip malformed library entry
      }
    }
  }

  const recordsByLibrary: Record<string, RecordRow[]> = {};
  libraries.forEach((l) => {
    recordsByLibrary[l.id] = [];
  });
  const recRes = db.exec(`SELECT library_id, data_json FROM fb_records ORDER BY rowid ASC`);
  if (recRes[0]) {
    for (const row of recRes[0].values) {
      try {
        const libId = String(row[0]);
        const rec = JSON.parse(String(row[1])) as RecordRow;
        if (!recordsByLibrary[libId]) recordsByLibrary[libId] = [];
        recordsByLibrary[libId].push(rec);
      } catch {
        // skip malformed record
      }
    }
  }

  const readJsonList = <T,>(table: string, orderBy = 'rowid ASC'): T[] => {
    if (!tableExists(db, table)) return [];
    const out: T[] = [];
    const res = db.exec(`SELECT data_json FROM ${quoteIdent(table)} ORDER BY ${orderBy}`);
    if (res[0]) {
      for (const row of res[0].values) {
        try {
          out.push(JSON.parse(String(row[0])) as T);
        } catch {
          // skip
        }
      }
    }
    return out;
  };

  const activity: ActivityEntry[] = [];
  if (tableExists(db, 'fb_activity')) {
    const actRes = db.exec(`SELECT id, at, kind, summary FROM fb_activity ORDER BY rowid ASC`);
    if (actRes[0]) {
      for (const row of actRes[0].values) {
        activity.push({
          id: String(row[0]),
          at: String(row[1]),
          kind: (String(row[2]) as ActivityEntry['kind']) || 'library',
          summary: String(row[3]),
        });
      }
    }
  }

  const themeMeta = getMetaValue(db, 'theme');

  return {
    workspace: {
      libraries,
      recordsByLibrary,
      savedCharts: readJsonList<SavedChartDef>('fb_charts'),
      backups: readJsonList<WorkspaceBackup>('fb_backups'),
      activity,
      triggers: readJsonList<TriggerRule>('fb_triggers'),
      triggerLogs: readJsonList<TriggerLogEntry>('fb_trigger_logs'),
      darkMode: themeMeta === 'dark',
    },
    importedFromGenericTables: false,
  };
}

function importGenericSqliteTables(db: Database): WorkspaceSnapshot {
  const now = new Date().toISOString();
  const tablesRes = db.exec(
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name ASC`
  );
  const tableNames: string[] = tablesRes[0]
    ? tablesRes[0].values.map((r) => String(r[0])).filter((n) => !INTERNAL_TABLE_NAMES.has(n))
    : [];

  const libraries: LibraryDef[] = [];
  const recordsByLibrary: Record<string, RecordRow[]> = {};

  tableNames.forEach((tableName, idx) => {
    const infoRes = db.exec(`PRAGMA table_info(${quoteIdent(tableName)})`);
    const colRows = infoRes[0]?.values || [];
    if (colRows.length === 0) return;

    const libId = uid('lib');
    const fields: FieldDef[] = colRows.map((c, ci) => {
      const colName = String(c[1]);
      const colType = String(c[2] || 'TEXT');
      const notNull = Number(c[3]) === 1;
      const pk = Number(c[5]) > 0;
      const fType = fieldTypeFromDeclaredSqlType(colType);
      return {
        id: uid('fld'),
        key: slugifyKey(colName) || `col_${ci + 1}`,
        label: colName,
        type: fType,
        section: 'Details',
        width: fType === 'textarea' || fType === 'json' ? 'full' : 'half',
        required: notNull && !pk,
        readonly: pk,
        isTitle: ci === 0 || (!pk && ci === 1),
        showInTable: ci < 7,
        showInCard: ci < 4,
      };
    });

    // Ensure unique field keys and pick a single title field
    const usedKeys = new Set<string>();
    fields.forEach((f) => {
      let k = f.key;
      let n = 2;
      while (usedKeys.has(k)) {
        k = `${f.key}_${n}`;
        n++;
      }
      usedKeys.add(k);
      f.key = k;
    });
    const firstNonPk = fields.findIndex((f) => !f.readonly);
    fields.forEach((f, i) => {
      f.isTitle = firstNonPk >= 0 ? i === firstNonPk : i === 0;
    });

    const prettyName = tableName
      .replace(/[_-]+/g, ' ')
      .replace(/\b\w/g, (ch) => ch.toUpperCase());

    libraries.push({
      id: libId,
      name: prettyName,
      singularName: prettyName.endsWith('s') ? prettyName.slice(0, -1) : prettyName,
      group: 'Imported SQLite',
      icon: 'layers',
      color: LIBRARY_COLORS[idx % LIBRARY_COLORS.length],
      description: `Imported from SQLite table "${tableName}".`,
      defaultView: 'table',
      fields,
      createdAt: now,
      updatedAt: now,
    });

    const selectCols = colRows.map((c) => quoteIdent(String(c[1]))).join(', ');
    const dataRes = db.exec(`SELECT ${selectCols} FROM ${quoteIdent(tableName)} LIMIT 5000`);
    const rows: RecordRow[] = [];
    if (dataRes[0]) {
      for (const vals of dataRes[0].values) {
        const row: RecordRow = {
          __id: uid('rec'),
          __createdAt: now,
          __updatedAt: now,
        };
        fields.forEach((f, fi) => {
          const raw = vals[fi];
          if (raw instanceof Uint8Array) {
            row[f.key] = { __blob__: true, bytes: raw.byteLength };
          } else if (raw === null || raw === undefined) {
            row[f.key] = '';
          } else if (typeof raw === 'number' || typeof raw === 'string') {
            row[f.key] = raw;
          } else {
            row[f.key] = String(raw);
          }
        });
        rows.push(row);
      }
    }
    recordsByLibrary[libId] = rows;
  });

  return {
    libraries,
    recordsByLibrary,
    savedCharts: [],
    backups: [],
    activity: [
      {
        id: uid('act'),
        at: now,
        kind: 'import',
        summary: `Imported ${libraries.length} table${libraries.length === 1 ? '' : 's'} from SQLite file`,
      },
    ],
    triggers: [],
    triggerLogs: [],
    darkMode: false,
  };
}

/* ---------------- Safe Read-Only SQLite Query Runner ---------------- */

function stripSqlComments(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n\r]*/g, ' ')
    .trim();
}

export function runSafeSqlQuery(
  db: Database,
  rawSql: string,
  maxRows = 250
): SafeSqlResult {
  const start = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const stripped = stripSqlComments(rawSql).replace(/;+\s*$/, '').trim();

  if (!stripped) {
    return {
      columns: [],
      rows: [],
      rowCount: 0,
      truncated: false,
      durationMs: 0,
      error: 'Enter a SQLite query first.',
    };
  }

  // Block stacked multi-statements while ignoring semicolons inside quotes
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < stripped.length; i++) {
    const ch = stripped[i];
    if (ch === "'" && !inDouble) {
      if (stripped[i + 1] === "'") {
        i++;
      } else {
        inSingle = !inSingle;
      }
    } else if (ch === '"' && !inSingle) {
      if (stripped[i + 1] === '"') {
        i++;
      } else {
        inDouble = !inDouble;
      }
    } else if (ch === ';' && !inSingle && !inDouble) {
      return {
        columns: [],
        rows: [],
        rowCount: 0,
        truncated: false,
        durationMs: 0,
        error: 'Run one SQL statement at a time.',
      };
    }
  }

  const firstWord = (stripped.match(/^([a-zA-Z]+)/)?.[1] || '').toUpperCase();
  if (BLOCKED_START_KEYWORDS.has(firstWord)) {
    return {
      columns: [],
      rows: [],
      rowCount: 0,
      truncated: false,
      durationMs: 0,
      error: `"${firstWord}" statements are blocked in the read-only SQL Console. Edit records in the UI or export the .sqlite file to run DDL externally.`,
    };
  }

  if (firstWord === 'PRAGMA') {
    const pragmaName = (stripped.match(/^PRAGMA\s+(?:[a-zA-Z0-9_]+\.)?([a-zA-Z0-9_]+)/i)?.[1] || '').toLowerCase();
    if (!ALLOWED_PRAGMAS.has(pragmaName)) {
      return {
        columns: [],
        rows: [],
        rowCount: 0,
        truncated: false,
        durationMs: 0,
        error: `PRAGMA "${pragmaName || '?'}" is not allowed in read-only mode.`,
      };
    }
  } else if (!['SELECT', 'WITH', 'EXPLAIN', 'VALUES'].includes(firstWord)) {
    return {
      columns: [],
      rows: [],
      rowCount: 0,
      truncated: false,
      durationMs: 0,
      error: 'Only read-only SELECT, WITH, VALUES, EXPLAIN, and safe PRAGMA queries are supported.',
    };
  }

  try {
    const stmt = db.prepare(stripped);
    const columns = stmt.getColumnNames();
    const rows: Array<Record<string, string>> = [];
    let truncated = false;
    try {
      while (stmt.step()) {
        if (rows.length >= maxRows) {
          truncated = true;
          break;
        }
        const rawVals = stmt.get();
        const obj: Record<string, string> = {};
        columns.forEach((col, i) => {
          obj[col] = formatSqlCell(rawVals[i]);
        });
        rows.push(obj);
      }
    } finally {
      stmt.free();
    }
    const end = typeof performance !== 'undefined' ? performance.now() : Date.now();
    return {
      columns,
      rows,
      rowCount: rows.length,
      truncated,
      durationMs: Math.max(0, Math.round((end - start) * 10) / 10),
    };
  } catch (err) {
    const end = typeof performance !== 'undefined' ? performance.now() : Date.now();
    return {
      columns: [],
      rows: [],
      rowCount: 0,
      truncated: false,
      durationMs: Math.max(0, Math.round((end - start) * 10) / 10),
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/* ---------------- IndexedDB Persistence ---------------- */

function openIdb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const idb = req.result;
      if (!idb.objectStoreNames.contains(IDB_STORE)) {
        idb.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open IndexedDB'));
  });
}

export async function loadSqliteBytesFromIdb(): Promise<Uint8Array | null> {
  try {
    const idb = await openIdb();
    return await new Promise<Uint8Array | null>((resolve, reject) => {
      const tx = idb.transaction(IDB_STORE, 'readonly');
      const store = tx.objectStore(IDB_STORE);
      const req = store.get(IDB_KEY);
      req.onsuccess = () => {
        const res = req.result;
        if (res instanceof Uint8Array) resolve(res);
        else if (res instanceof ArrayBuffer) resolve(new Uint8Array(res));
        else resolve(null);
      };
      req.onerror = () => reject(req.error);
      tx.oncomplete = () => idb.close();
      tx.onerror = () => idb.close();
    });
  } catch {
    return null;
  }
}

export async function saveSqliteBytesToIdb(bytes: Uint8Array): Promise<boolean> {
  try {
    const idb = await openIdb();
    return await new Promise<boolean>((resolve, reject) => {
      const tx = idb.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      store.put(bytes.slice(), IDB_KEY);
      tx.oncomplete = () => {
        idb.close();
        resolve(true);
      };
      tx.onerror = () => {
        idb.close();
        reject(tx.error);
      };
    });
  } catch {
    return false;
  }
}

/* ---------------- Legacy localStorage Migration ---------------- */

const LEGACY_KEYS = {
  libraries: 'fb_v2_libraries',
  records: 'fb_v2_records',
  charts: 'fb_v2_charts',
  backups: 'fb_v2_backups',
  activity: 'fb_v2_activity',
  triggers: 'fb_v2_triggers',
  triggerLogs: 'fb_v2_trigger_logs',
  theme: 'fb_v2_theme',
};

function readLegacyLocalStorage(defaults: WorkspaceSnapshot): { snapshot: WorkspaceSnapshot; hadLegacy: boolean } {
  if (typeof localStorage === 'undefined') {
    return { snapshot: defaults, hadLegacy: false };
  }
  const hasAny = Boolean(localStorage.getItem(LEGACY_KEYS.libraries) || localStorage.getItem(LEGACY_KEYS.records));
  if (!hasAny) {
    return { snapshot: defaults, hadLegacy: false };
  }
  const parse = <T,>(key: string, fallback: T): T => {
    try {
      const raw = localStorage.getItem(key);
      return raw ? (JSON.parse(raw) as T) : fallback;
    } catch {
      return fallback;
    }
  };
  return {
    snapshot: {
      libraries: parse<LibraryDef[]>(LEGACY_KEYS.libraries, defaults.libraries),
      recordsByLibrary: parse<Record<string, RecordRow[]>>(LEGACY_KEYS.records, defaults.recordsByLibrary),
      savedCharts: parse<SavedChartDef[]>(LEGACY_KEYS.charts, defaults.savedCharts),
      backups: parse<WorkspaceBackup[]>(LEGACY_KEYS.backups, defaults.backups),
      activity: parse<ActivityEntry[]>(LEGACY_KEYS.activity, defaults.activity),
      triggers: parse<TriggerRule[]>(LEGACY_KEYS.triggers, defaults.triggers),
      triggerLogs: parse<TriggerLogEntry[]>(LEGACY_KEYS.triggerLogs, defaults.triggerLogs),
      darkMode: localStorage.getItem(LEGACY_KEYS.theme) === 'dark',
    },
    hadLegacy: true,
  };
}

/* ---------------- Engine Loader ---------------- */

let sqlJsPromise: Promise<SqlJsStatic> | null = null;

export function getSqlJs(): Promise<SqlJsStatic> {
  if (!sqlJsPromise) {
    const initFn =
      typeof initSqlJs === 'function'
        ? initSqlJs
        : ((initSqlJs as unknown as { default?: typeof initSqlJs }).default ?? initSqlJs);
    sqlJsPromise = initFn({
      locateFile: () => '/sql-wasm.wasm',
    });
  }
  return sqlJsPromise;
}

export interface OpenedSqliteWorkspace {
  db: Database;
  workspace: WorkspaceSnapshot;
  tableMaps: LibraryTableMap[];
  source: 'indexeddb' | 'migrated_localstorage' | 'fresh';
}

export async function openOrCreateSqliteWorkspace(
  defaults: WorkspaceSnapshot
): Promise<OpenedSqliteWorkspace> {
  const SQL = await getSqlJs();
  const existingBytes = await loadSqliteBytesFromIdb();

  if (existingBytes && isValidSqliteHeader(existingBytes)) {
    const db = new SQL.Database(existingBytes);
    ensureFieldbaseSchema(db);
    const { workspace } = readWorkspaceFromDatabase(db);
    const tableMaps = syncMirrorTables(db, workspace.libraries, workspace.recordsByLibrary);
    return { db, workspace, tableMaps, source: 'indexeddb' };
  }

  const db = new SQL.Database();
  const { snapshot, hadLegacy } = readLegacyLocalStorage(defaults);
  const tableMaps = writeWorkspaceToDatabase(db, snapshot);
  await saveSqliteBytesToIdb(db.export());
  return {
    db,
    workspace: snapshot,
    tableMaps,
    source: hadLegacy ? 'migrated_localstorage' : 'fresh',
  };
}

export async function importSqliteDatabaseBytes(
  bytes: Uint8Array
): Promise<{
  db: Database;
  workspace: WorkspaceSnapshot;
  tableMaps: LibraryTableMap[];
  importedFromGenericTables: boolean;
}> {
  if (!isValidSqliteHeader(bytes)) {
    throw new Error('Selected file is not a valid SQLite 3 database.');
  }
  const SQL = await getSqlJs();
  const tempDb = new SQL.Database(bytes);
  const { workspace, importedFromGenericTables } = readWorkspaceFromDatabase(tempDb);
  tempDb.close();

  const cleanDb = new SQL.Database();
  const tableMaps = writeWorkspaceToDatabase(cleanDb, workspace);
  await saveSqliteBytesToIdb(cleanDb.export());
  return { db: cleanDb, workspace, tableMaps, importedFromGenericTables };
}

export function exportSqliteBytes(db: Database): Uint8Array {
  return db.export();
}

export function formatDbSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
