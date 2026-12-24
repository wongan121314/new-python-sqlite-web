import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import initSqlJs from 'sql.js';
import {
  WorkspaceSnapshot,
  ensureFieldbaseSchema,
  exportSqliteBytes,
  isValidSqliteHeader,
  readWorkspaceFromDatabase,
  runSafeSqlQuery,
  sanitizeSqlIdentifier,
  writeWorkspaceToDatabase,
} from './sqliteStore';
import { INITIAL_LIBRARIES, INITIAL_RECORDS } from '../data/initialWorkspace';

async function loadTestSql() {
  const initFn =
    typeof initSqlJs === 'function'
      ? initSqlJs
      : ((initSqlJs as unknown as { default?: typeof initSqlJs }).default ?? initSqlJs);
  const buf = fs.readFileSync(path.resolve(process.cwd(), 'public/sql-wasm.wasm'));
  const wasmBinary = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
  return initFn({ wasmBinary });
}

function makeSnapshot(): WorkspaceSnapshot {
  return {
    libraries: INITIAL_LIBRARIES,
    recordsByLibrary: INITIAL_RECORDS,
    savedCharts: [],
    backups: [],
    activity: [{ id: 'act_1', at: '2026-01-01T00:00:00Z', kind: 'library', summary: 'Initialized' }],
    triggers: [],
    triggerLogs: [],
    darkMode: true,
  };
}

test('sanitizeSqlIdentifier handles spaces, digits, and internal collisions', () => {
  const used = new Set<string>();
  assert.equal(sanitizeSqlIdentifier('Project Tasks', 'lib', used), 'project_tasks');
  assert.equal(sanitizeSqlIdentifier('Project Tasks', 'lib', used), 'project_tasks_2');
  assert.equal(sanitizeSqlIdentifier('123 Orders', 'lib', used), 'lib_123_orders');
  assert.equal(sanitizeSqlIdentifier('fb_libraries', 'lib', used), 'lib_fb_libraries');
});

test('write/read workspace round-trips through binary .sqlite export', async () => {
  const SQL = await loadTestSql();
  const db = new SQL.Database();
  const snap = makeSnapshot();

  const maps = writeWorkspaceToDatabase(db, snap);
  assert.equal(maps.length, snap.libraries.length);

  const bytes = exportSqliteBytes(db);
  assert.equal(isValidSqliteHeader(bytes), true);
  assert.equal(isValidSqliteHeader(new Uint8Array([1, 2, 3])), false);
  db.close();

  const reloaded = new SQL.Database(bytes);
  const { workspace, importedFromGenericTables } = readWorkspaceFromDatabase(reloaded);
  assert.equal(importedFromGenericTables, false);
  assert.equal(workspace.libraries.length, snap.libraries.length);
  assert.equal(workspace.darkMode, true);
  assert.equal(workspace.activity[0]?.summary, 'Initialized');

  const firstLib = snap.libraries[0];
  assert.equal(
    (workspace.recordsByLibrary[firstLib.id] || []).length,
    (snap.recordsByLibrary[firstLib.id] || []).length
  );
  reloaded.close();
});

test('live mirror tables support real SQLite SELECT, GROUP BY, and PRAGMA queries', async () => {
  const SQL = await loadTestSql();
  const db = new SQL.Database();
  const maps = writeWorkspaceToDatabase(db, makeSnapshot());
  assert.ok(maps.length > 0);

  const master = runSafeSqlQuery(db, `SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`);
  assert.equal(master.error, undefined);
  assert.ok(master.rows.some((r) => r.name === 'fb_libraries'));
  assert.ok(master.rows.some((r) => r.name === maps[0].tableName));

  const pragma = runSafeSqlQuery(db, `PRAGMA table_info("${maps[0].tableName}")`);
  assert.equal(pragma.error, undefined);
  assert.ok(pragma.rows.length >= 3);

  const counted = runSafeSqlQuery(db, `SELECT COUNT(*) AS total FROM "${maps[0].tableName}"`);
  assert.equal(counted.error, undefined);
  assert.equal(counted.rows[0]?.total, String(maps[0].rowCount));

  db.close();
});

test('runSafeSqlQuery blocks destructive, write, and stacked statements', async () => {
  const SQL = await loadTestSql();
  const db = new SQL.Database();
  ensureFieldbaseSchema(db);

  assert.ok(runSafeSqlQuery(db, 'DROP TABLE fb_libraries').error);
  assert.ok(runSafeSqlQuery(db, 'DELETE FROM fb_libraries').error);
  assert.ok(runSafeSqlQuery(db, "INSERT INTO fb_meta VALUES ('a', 'b')").error);
  assert.ok(runSafeSqlQuery(db, 'SELECT 1; DROP TABLE fb_meta').error);
  assert.ok(runSafeSqlQuery(db, 'PRAGMA writable_schema = ON').error);

  const ok = runSafeSqlQuery(db, "SELECT 'a;b' AS literal_semi;");
  assert.equal(ok.error, undefined);
  assert.equal(ok.rows[0]?.literal_semi, 'a;b');
  db.close();
});

test('readWorkspaceFromDatabase auto-imports generic standalone SQLite tables', async () => {
  const SQL = await loadTestSql();
  const db = new SQL.Database();
  db.exec(`
    CREATE TABLE inventory_items (id INTEGER PRIMARY KEY, item_name TEXT NOT NULL, unit_price REAL);
    INSERT INTO inventory_items (item_name, unit_price) VALUES ('Router', 129.5), ('Cable', 12.0);
  `);

  const { workspace, importedFromGenericTables } = readWorkspaceFromDatabase(db);
  assert.equal(importedFromGenericTables, true);
  assert.equal(workspace.libraries.length, 1);
  assert.equal(workspace.libraries[0].name, 'Inventory Items');
  assert.equal(workspace.libraries[0].fields.length, 3);
  assert.equal(workspace.recordsByLibrary[workspace.libraries[0].id].length, 2);
  db.close();
});
