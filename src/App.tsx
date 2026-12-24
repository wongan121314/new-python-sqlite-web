/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { Database } from 'sql.js';
import {
  BarChart3,
  Calendar as CalendarIcon,
  Columns3,
  Database as DatabaseIcon,
  LayoutGrid,
  Menu,
  Plus,
  Table2,
  Wrench,
  X,
  Zap,
} from 'lucide-react';
import {
  CellValue,
  LibraryDef,
  RecordRow,
  ViewMode,
  uid,
} from './types/database';
import { INITIAL_LIBRARIES, INITIAL_RECORDS } from './data/initialWorkspace';
import { LibraryTemplate } from './data/libraryTemplates';
import { LibraryIcon } from './components/LibraryIcon';
import { WorkspacePage, WorkspaceSidebar } from './components/WorkspaceSidebar';
import { LibrariesHome } from './components/LibrariesHome';
import {
  CalendarView,
  LibraryGalleryView,
  LibraryKanbanView,
  LibraryTableView,
} from './components/LibraryViews';
import { RecordDrawer } from './components/RecordDrawer';
import { FieldDesignerModal } from './components/FieldDesignerModal';
import { NewLibraryModal } from './components/NewLibraryModal';
import { LibraryChartsPanel, SavedChartDef } from './components/LibraryChartsPanel';
import { GoogleDrivePanel } from './components/GoogleDrivePanel';
import { OfflineIndicator } from './components/PWAControls';
import {
  ActivityEntry,
  WorkspaceBackup,
  WorkspaceSettings,
  computeChecksum,
} from './components/WorkspaceSettings';
import {
  STARTER_TRIGGERS,
  TriggerLogEntry,
  TriggerRule,
  executeTriggersForEvent,
} from './utils/triggerEngine';

import {
  LibraryTableMap,
  SafeSqlResult,
  WorkspaceSnapshot,
  exportSqliteBytes,
  importSqliteDatabaseBytes,
  openOrCreateSqliteWorkspace,
  runSafeSqlQuery,
  saveSqliteBytesToIdb,
  writeWorkspaceToDatabase,
} from './utils/sqliteStore';

const DEFAULT_SNAPSHOT: WorkspaceSnapshot = {
  libraries: INITIAL_LIBRARIES,
  recordsByLibrary: INITIAL_RECORDS,
  savedCharts: [],
  backups: [],
  activity: [],
  triggers: STARTER_TRIGGERS,
  triggerLogs: [],
  darkMode: false,
};

const VIEW_TABS: Array<{ id: ViewMode; label: string; icon: React.ReactNode }> = [
  { id: 'table', label: 'Table', icon: <Table2 className="w-3.5 h-3.5" /> },
  { id: 'kanban', label: 'Board', icon: <Columns3 className="w-3.5 h-3.5" /> },
  { id: 'gallery', label: 'Cards', icon: <LayoutGrid className="w-3.5 h-3.5" /> },
  { id: 'calendar', label: 'Calendar', icon: <CalendarIcon className="w-3.5 h-3.5" /> },
  { id: 'charts', label: 'Charts', icon: <BarChart3 className="w-3.5 h-3.5" /> },
];

export default function App() {
  const dbRef = useRef<Database | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const skipNextPersistRef = useRef(true);

  const [dbReady, setDbReady] = useState(false);
  const [dbError, setDbError] = useState<string | null>(null);
  const [sqliteTables, setSqliteTables] = useState<LibraryTableMap[]>([]);
  const [sqliteSizeBytes, setSqliteSizeBytes] = useState(0);

  const [libraries, setLibraries] = useState<LibraryDef[]>(INITIAL_LIBRARIES);
  const [recordsByLibrary, setRecordsByLibrary] = useState<Record<string, RecordRow[]>>(INITIAL_RECORDS);
  const [savedCharts, setSavedCharts] = useState<SavedChartDef[]>([]);
  const [backups, setBackups] = useState<WorkspaceBackup[]>([]);
  const [activity, setActivity] = useState<ActivityEntry[]>([]);
  const [triggers, setTriggers] = useState<TriggerRule[]>(STARTER_TRIGGERS);
  const [triggerLogs, setTriggerLogs] = useState<TriggerLogEntry[]>([]);
  const [toast, setToast] = useState<{ id: string; text: string; tone: 'info' | 'error' } | null>(null);
  const [darkMode, setDarkMode] = useState(false);

  // Navigation & UI state
  const [activePage, setActivePage] = useState<WorkspacePage>('home');
  const [activeLibraryId, setActiveLibraryId] = useState<string | null>(null);
  const [activeView, setActiveView] = useState<ViewMode>('table');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Record Inspector Drawer
  const [drawerState, setDrawerState] = useState<{
    libraryId: string;
    recordId: string | null;
    isNew: boolean;
    preset?: Record<string, CellValue>;
  } | null>(null);

  // Modals
  const [designerLibId, setDesignerLibId] = useState<string | null>(null);
  const [newLibTemplateId, setNewLibTemplateId] = useState<string | null>(null);
  const [newLibOpen, setNewLibOpen] = useState(false);

  // Open or create the internal browser SQLite database on boot
  useEffect(() => {
    let cancelled = false;
    openOrCreateSqliteWorkspace(DEFAULT_SNAPSHOT)
      .then((opened) => {
        if (cancelled) {
          opened.db.close();
          return;
        }
        dbRef.current = opened.db;
        const bytes = exportSqliteBytes(opened.db);
        setSqliteSizeBytes(bytes.byteLength);
        setSqliteTables(opened.tableMaps);
        skipNextPersistRef.current = true;
        setLibraries(opened.workspace.libraries);
        setRecordsByLibrary(opened.workspace.recordsByLibrary);
        setSavedCharts(opened.workspace.savedCharts);
        setBackups(opened.workspace.backups);
        setActivity(opened.workspace.activity);
        setTriggers(opened.workspace.triggers);
        setTriggerLogs(opened.workspace.triggerLogs);
        setDarkMode(opened.workspace.darkMode);
        setDbReady(true);
        if (opened.source === 'migrated_localstorage') {
          setToast({
            id: uid('toast'),
            text: 'Migrated existing browser data into internal SQLite.',
            tone: 'info',
          });
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setDbError(err instanceof Error ? err.message : 'Failed to start internal SQLite engine.');
        }
      });

    return () => {
      cancelled = true;
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      if (dbRef.current) {
        void saveSqliteBytesToIdb(exportSqliteBytes(dbRef.current));
        dbRef.current.close();
        dbRef.current = null;
      }
    };
  }, []);

  // Persist workspace mutations into SQLite + IndexedDB
  useEffect(() => {
    if (!dbReady || !dbRef.current) return;
    if (skipNextPersistRef.current) {
      skipNextPersistRef.current = false;
      return;
    }

    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
    }

    const snapshot: WorkspaceSnapshot = {
      libraries,
      recordsByLibrary,
      savedCharts,
      backups,
      activity,
      triggers,
      triggerLogs,
      darkMode,
    };

    try {
      const maps = writeWorkspaceToDatabase(dbRef.current, snapshot);
      setSqliteTables(maps);
    } catch {
      // Keep UI responsive even if mirror sync hits a transient error
    }

    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      if (!dbRef.current) return;
      const bytes = exportSqliteBytes(dbRef.current);
      setSqliteSizeBytes(bytes.byteLength);
      void saveSqliteBytesToIdb(bytes);
    }, 150);
  }, [dbReady, libraries, recordsByLibrary, savedCharts, backups, activity, triggers, triggerLogs, darkMode]);

  // Flush pending SQLite binary snapshot before page unload
  useEffect(() => {
    const flushNow = () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      if (dbRef.current) {
        void saveSqliteBytesToIdb(exportSqliteBytes(dbRef.current));
      }
    };
    window.addEventListener('pagehide', flushNow);
    window.addEventListener('beforeunload', flushNow);
    return () => {
      window.removeEventListener('pagehide', flushNow);
      window.removeEventListener('beforeunload', flushNow);
    };
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 4500);
    return () => window.clearTimeout(timer);
  }, [toast]);

  // Apply Tailwind v4 dark class
  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
  }, [darkMode]);

  const activeLibrary = useMemo(
    () => libraries.find((l) => l.id === activeLibraryId) || null,
    [libraries, activeLibraryId]
  );

  const drawerLibrary = useMemo(
    () => (drawerState ? libraries.find((l) => l.id === drawerState.libraryId) || null : null),
    [libraries, drawerState]
  );

  const drawerRecords = drawerLibrary ? recordsByLibrary[drawerLibrary.id] || [] : [];
  const drawerRecord =
    drawerState && !drawerState.isNew && drawerState.recordId
      ? drawerRecords.find((r) => r.__id === drawerState.recordId) || null
      : null;

  const designerLibrary = useMemo(
    () => (designerLibId ? libraries.find((l) => l.id === designerLibId) || null : null),
    [libraries, designerLibId]
  );

  const existingGroups = useMemo(
    () => Array.from(new Set(libraries.map((l) => l.group).filter(Boolean))),
    [libraries]
  );

  const logActivity = (kind: ActivityEntry['kind'], summary: string) => {
    setActivity((prev) =>
      [{ id: uid('act'), at: new Date().toISOString(), kind, summary }, ...prev].slice(0, 100)
    );
  };

  /* ---- Navigation ---- */

  const handleSelectLibrary = (libraryId: string) => {
    const lib = libraries.find((l) => l.id === libraryId);
    if (!lib) return;
    setActiveLibraryId(lib.id);
    setActiveView(lib.defaultView || 'table');
    setActivePage('library');
    setDrawerState(null);
    setMobileMenuOpen(false);
  };

  const handleNavigate = (page: WorkspacePage) => {
    setActivePage(page);
    if (page !== 'library') setActiveLibraryId(null);
    setDrawerState(null);
    setMobileMenuOpen(false);
  };

  const handleJumpToRecord = (libraryId: string, recordId: string) => {
    const lib = libraries.find((l) => l.id === libraryId);
    if (!lib) return;
    setActiveLibraryId(lib.id);
    setActiveView(lib.defaultView || 'table');
    setActivePage('library');
    setDrawerState({ libraryId, recordId, isNew: false });
  };

  /* ---- Trigger side-effect helper ---- */

  const showToast = (text: string, tone: 'info' | 'error' = 'info') => {
    setToast({ id: uid('toast'), text, tone });
  };

  const toDraft = (row: RecordRow): Record<string, CellValue> => {
    const out: Record<string, CellValue> = {};
    Object.entries(row).forEach(([k, v]) => {
      if (v !== undefined) out[k] = v;
    });
    return out;
  };

  const appendTriggerRecords = (
    res: ReturnType<typeof executeTriggersForEvent>,
    targetMap: Record<string, RecordRow[]>,
    now: string
  ): Record<string, RecordRow[]> => {
    if (res.recordsToCreate.length === 0) return targetMap;
    const next = { ...targetMap };
    res.recordsToCreate.forEach((item) => {
      const newChild: RecordRow = {
        __id: uid('rec'),
        __createdAt: now,
        __updatedAt: now,
        ...item.draft,
      };
      next[item.libraryId] = [newChild, ...(next[item.libraryId] || [])];
    });
    return next;
  };

  const commitTriggerSideEffects = (
    res: ReturnType<typeof executeTriggersForEvent>,
    now: string
  ) => {
    if (res.logs.length > 0) {
      setTriggerLogs((prev) => [...res.logs, ...prev].slice(0, 120));
      const matchedRuleIds = new Set(res.logs.map((l) => l.ruleId));
      setTriggers((prev) =>
        prev.map((t) =>
          matchedRuleIds.has(t.id)
            ? { ...t, lastRunAt: now, runCount: (t.runCount || 0) + 1 }
            : t
        )
      );
    }
    res.activityMessages.forEach((m) => logActivity('trigger', m));
    res.recordsToCreate.forEach((item) => {
      logActivity(
        'trigger',
        `Trigger "${item.fromRuleName}" auto-added a record to ${item.libraryName}`
      );
    });

    if (res.notifications.length > 0) {
      showToast(res.notifications[res.notifications.length - 1], 'info');
    } else if (res.recordsToCreate.length > 0) {
      const names = Array.from(new Set(res.recordsToCreate.map((c) => c.libraryName))).join(', ');
      showToast(
        `Auto-added ${res.recordsToCreate.length} record${res.recordsToCreate.length === 1 ? '' : 's'} to ${names}.`,
        'info'
      );
    }
  };

  /* ---- Record CRUD ---- */

  const handleSaveRecord = (
    libraryId: string,
    draft: Record<string, CellValue>,
    isNew: boolean,
    existingId?: string
  ): string | null => {
    const lib = libraries.find((l) => l.id === libraryId);
    const current = recordsByLibrary[libraryId] || [];
    const previousRecord = !isNew && existingId ? current.find((r) => r.__id === existingId) || null : null;
    const now = new Date().toISOString();
    const savedId = isNew || !existingId ? uid('rec') : existingId;

    let workingDraft: Record<string, CellValue> = { ...draft };
    let beforeRes: ReturnType<typeof executeTriggersForEvent> | null = null;
    let afterRes: ReturnType<typeof executeTriggersForEvent> | null = null;

    if (lib) {
      beforeRes = executeTriggersForEvent({
        event: isNew ? 'before_create' : 'before_update',
        sourceLibrary: lib,
        recordDraft: workingDraft,
        previousRecord,
        recordId: existingId,
        rules: triggers,
        allLibraries: libraries,
      });
      if (!beforeRes.ok) {
        if (beforeRes.logs.length > 0) {
          setTriggerLogs((prev) => [...beforeRes!.logs, ...prev].slice(0, 120));
        }
        return beforeRes.blockedMessage || 'Save blocked by trigger rule.';
      }
      workingDraft = beforeRes.recordDraft;

      afterRes = executeTriggersForEvent({
        event: isNew ? 'after_create' : 'after_update',
        sourceLibrary: lib,
        recordDraft: workingDraft,
        previousRecord,
        recordId: savedId,
        rules: triggers,
        allLibraries: libraries,
      });
    }

    const finalDraft = afterRes ? afterRes.recordDraft : workingDraft;

    setRecordsByLibrary((prev) => {
      const list = prev[libraryId] || [];
      let nextMap: Record<string, RecordRow[]>;
      if (isNew || !existingId) {
        const newRow: RecordRow = {
          __id: savedId,
          __createdAt: now,
          __updatedAt: now,
          ...finalDraft,
        };
        nextMap = { ...prev, [libraryId]: [newRow, ...list] };
      } else {
        nextMap = {
          ...prev,
          [libraryId]: list.map((r) =>
            r.__id === existingId ? { ...r, ...finalDraft, __updatedAt: now } : r
          ),
        };
      }
      if (beforeRes) {
        nextMap = appendTriggerRecords(beforeRes, nextMap, now);
      }
      if (afterRes) {
        nextMap = appendTriggerRecords(afterRes, nextMap, now);
      }
      return nextMap;
    });

    if (beforeRes) commitTriggerSideEffects(beforeRes, now);
    if (afterRes) commitTriggerSideEffects(afterRes, now);

    if (isNew || !existingId) {
      setDrawerState({ libraryId, recordId: savedId, isNew: false });
    }
    return null;
  };

  const handleUpdateRecordField = (
    libraryId: string,
    rowId: string,
    fieldKey: string,
    value: CellValue
  ) => {
    const lib = libraries.find((l) => l.id === libraryId);
    const existing = (recordsByLibrary[libraryId] || []).find((r) => r.__id === rowId);
    if (!existing) return;
    const draft: Record<string, CellValue> = { ...toDraft(existing), [fieldKey]: value };
    const err = handleSaveRecord(libraryId, draft, false, rowId);
    if (err && lib) {
      showToast(err, 'error');
    }
  };

  const handleDeleteRecord = (libraryId: string, recordId: string) => {
    const lib = libraries.find((l) => l.id === libraryId);
    const existing = (recordsByLibrary[libraryId] || []).find((r) => r.__id === recordId) || null;
    const now = new Date().toISOString();
    let beforeRes: ReturnType<typeof executeTriggersForEvent> | null = null;
    let afterRes: ReturnType<typeof executeTriggersForEvent> | null = null;

    if (lib && existing) {
      const existingDraft = toDraft(existing);
      beforeRes = executeTriggersForEvent({
        event: 'before_delete',
        sourceLibrary: lib,
        recordDraft: existingDraft,
        previousRecord: existing,
        recordId,
        rules: triggers,
        allLibraries: libraries,
      });
      if (!beforeRes.ok) {
        setTriggerLogs((prev) => [...beforeRes!.logs, ...prev].slice(0, 120));
        showToast(beforeRes.blockedMessage || 'Delete blocked by trigger rule.', 'error');
        return;
      }
      afterRes = executeTriggersForEvent({
        event: 'after_delete',
        sourceLibrary: lib,
        recordDraft: existingDraft,
        previousRecord: existing,
        recordId,
        rules: triggers,
        allLibraries: libraries,
      });
    }

    setRecordsByLibrary((prev) => {
      let next: Record<string, RecordRow[]> = {
        ...prev,
        [libraryId]: (prev[libraryId] || []).filter((r) => r.__id !== recordId),
      };
      // Enforce SET NULL / CASCADE on child relation fields
      libraries.forEach((otherLib) => {
        otherLib.fields.forEach((f) => {
          if (f.type === 'relation' && f.options?.targetLibraryId === libraryId) {
            const rows = next[otherLib.id] || [];
            if (f.options.onDelete === 'CASCADE') {
              next[otherLib.id] = rows.filter((r) => String(r[f.key] ?? '') !== recordId);
            } else if (f.options.onDelete === 'SET NULL' || !f.options.onDelete) {
              next[otherLib.id] = rows.map((r) =>
                String(r[f.key] ?? '') === recordId ? { ...r, [f.key]: '' } : r
              );
            }
          }
        });
      });
      if (beforeRes) next = appendTriggerRecords(beforeRes, next, now);
      if (afterRes) next = appendTriggerRecords(afterRes, next, now);
      return next;
    });

    if (beforeRes) commitTriggerSideEffects(beforeRes, now);
    if (afterRes) commitTriggerSideEffects(afterRes, now);
    setDrawerState(null);
  };

  const handleDuplicateRecord = (libraryId: string, row: RecordRow) => {
    const now = new Date().toISOString();
    const clone: RecordRow = {
      ...JSON.parse(JSON.stringify(row)),
      __id: uid('rec'),
      __createdAt: now,
      __updatedAt: now,
    };
    setRecordsByLibrary((prev) => ({
      ...prev,
      [libraryId]: [clone, ...(prev[libraryId] || [])],
    }));
    setDrawerState({ libraryId, recordId: clone.__id, isNew: false });
  };

  const handleImportRecords = (libraryId: string, newRows: Record<string, CellValue>[]) => {
    const now = new Date().toISOString();
    const built: RecordRow[] = newRows.map((d) => ({
      __id: uid('rec'),
      __createdAt: now,
      __updatedAt: now,
      ...d,
    }));
    setRecordsByLibrary((prev) => ({
      ...prev,
      [libraryId]: [...built, ...(prev[libraryId] || [])],
    }));
    const libName = libraries.find((l) => l.id === libraryId)?.name || 'library';
    logActivity('import', `Imported ${built.length} records into ${libName}`);
  };

  /* ---- Library CRUD ---- */

  const handleCreateLibrary = (newLib: LibraryDef) => {
    setLibraries((prev) => [...prev, newLib]);
    setRecordsByLibrary((prev) => ({ ...prev, [newLib.id]: [] }));
    setNewLibOpen(false);
    setNewLibTemplateId(null);
    setActiveLibraryId(newLib.id);
    setActiveView(newLib.defaultView);
    setActivePage('library');
    logActivity('library', `Created library "${newLib.name}"`);
  };

  const handleSaveLibraryDesign = (updated: LibraryDef) => {
    setLibraries((prev) => prev.map((l) => (l.id === updated.id ? updated : l)));
    logActivity('library', `Updated design of "${updated.name}"`);
  };

  const handleToggleLockLibrary = (libraryId: string) => {
    setLibraries((prev) =>
      prev.map((l) => (l.id === libraryId ? { ...l, locked: !l.locked } : l))
    );
  };

  const handleDeleteLibrary = (libraryId: string) => {
    const lib = libraries.find((l) => l.id === libraryId);
    if (!lib || lib.locked) return;
    setLibraries((prev) => prev.filter((l) => l.id !== libraryId));
    setRecordsByLibrary((prev) => {
      const next = { ...prev };
      delete next[libraryId];
      return next;
    });
    setSavedCharts((prev) => prev.filter((c) => c.libraryId !== libraryId));
    setDesignerLibId(null);
    if (activeLibraryId === libraryId) {
      setActiveLibraryId(null);
      setActivePage('home');
    }
    logActivity('library', `Deleted library "${lib.name}"`);
  };

  /* ---- Trigger CRUD ---- */

  const handleSaveTrigger = (rule: TriggerRule) => {
    setTriggers((prev) => {
      const exists = prev.some((t) => t.id === rule.id);
      return exists ? prev.map((t) => (t.id === rule.id ? rule : t)) : [rule, ...prev];
    });
    logActivity('trigger', `Saved trigger "${rule.name}"`);
  };

  const handleToggleTrigger = (ruleId: string) => {
    setTriggers((prev) =>
      prev.map((t) => (t.id === ruleId ? { ...t, enabled: !t.enabled } : t))
    );
  };

  const handleDuplicateTrigger = (ruleId: string) => {
    const src = triggers.find((t) => t.id === ruleId);
    if (!src) return;
    const now = new Date().toISOString();
    const copy: TriggerRule = {
      ...JSON.parse(JSON.stringify(src)),
      id: uid('trg'),
      name: `${src.name} (Copy)`,
      enabled: false,
      createdAt: now,
      updatedAt: now,
      runCount: 0,
    };
    setTriggers((prev) => [copy, ...prev]);
  };

  const handleDeleteTrigger = (ruleId: string) => {
    const src = triggers.find((t) => t.id === ruleId);
    setTriggers((prev) => prev.filter((t) => t.id !== ruleId));
    if (src) logActivity('trigger', `Deleted trigger "${src.name}"`);
  };

  /* ---- Backups ---- */

  const createBackupSnapshot = (label: string): WorkspaceBackup => {
    const payload = JSON.stringify({ libraries, recordsByLibrary, savedCharts, triggers });
    const totalRecs = Object.values(recordsByLibrary).reduce((s, arr) => s + arr.length, 0);
    return {
      id: uid('bkp'),
      label,
      createdAt: new Date().toISOString(),
      checksum: computeChecksum(payload),
      libraryCount: libraries.length,
      recordCount: totalRecs,
      payload,
    };
  };

  const handleCreateBackup = (label: string) => {
    const snap = createBackupSnapshot(label);
    setBackups((prev) => [snap, ...prev].slice(0, 15));
    logActivity('backup', `Created backup "${label}"`);
  };

  const handleRestoreBackup = (backupId: string) => {
    const snap = backups.find((b) => b.id === backupId);
    if (!snap) return;
    try {
      const parsed = JSON.parse(snap.payload) as {
        libraries: LibraryDef[];
        recordsByLibrary: Record<string, RecordRow[]>;
        savedCharts?: SavedChartDef[];
        triggers?: TriggerRule[];
      };
      const safety = createBackupSnapshot('Pre-restore safety backup');
      setBackups((prev) => [safety, ...prev].slice(0, 15));
      setLibraries(parsed.libraries);
      setRecordsByLibrary(parsed.recordsByLibrary);
      setSavedCharts(parsed.savedCharts || []);
      if (parsed.triggers) setTriggers(parsed.triggers);
      setActiveLibraryId(null);
      setActivePage('home');
      setDrawerState(null);
      logActivity('backup', `Restored backup "${snap.label}"`);
    } catch {
      // ignore invalid snapshot
    }
  };

  const workspacePayloadJson = useMemo(
    () => JSON.stringify({ libraries, recordsByLibrary, savedCharts, triggers }, null, 2),
    [libraries, recordsByLibrary, savedCharts, triggers]
  );

  const totalRecordCount = useMemo(
    () => Object.values(recordsByLibrary).reduce((sum, arr) => sum + arr.length, 0),
    [recordsByLibrary]
  );

  const handleRestoreWorkspaceJson = (jsonText: string): boolean => {
    try {
      const parsed = JSON.parse(jsonText) as {
        libraries?: LibraryDef[];
        recordsByLibrary?: Record<string, RecordRow[]>;
        savedCharts?: SavedChartDef[];
        triggers?: TriggerRule[];
      };
      if (!Array.isArray(parsed.libraries) || !parsed.recordsByLibrary || typeof parsed.recordsByLibrary !== 'object') {
        return false;
      }
      const safety = createBackupSnapshot('Pre-Drive-restore safety backup');
      setBackups((prev) => [safety, ...prev].slice(0, 15));
      setLibraries(parsed.libraries);
      setRecordsByLibrary(parsed.recordsByLibrary);
      setSavedCharts(Array.isArray(parsed.savedCharts) ? parsed.savedCharts : []);
      if (Array.isArray(parsed.triggers)) setTriggers(parsed.triggers);
      setActiveLibraryId(null);
      setDrawerState(null);
      return true;
    } catch {
      return false;
    }
  };

  const handleResetWorkspace = () => {
    setLibraries(INITIAL_LIBRARIES);
    setRecordsByLibrary(INITIAL_RECORDS);
    setSavedCharts([]);
    setTriggers(STARTER_TRIGGERS);
    setTriggerLogs([]);
    setActiveLibraryId(null);
    setActivePage('home');
    setDrawerState(null);
    logActivity('backup', 'Reset workspace to starter libraries');
  };

  /* ---- SQLite Query / Export / Import ---- */

  const handleRunSql = (sql: string): SafeSqlResult => {
    if (!dbRef.current) {
      return {
        columns: [],
        rows: [],
        rowCount: 0,
        truncated: false,
        durationMs: 0,
        error: 'Internal SQLite engine is still initializing.',
      };
    }
    return runSafeSqlQuery(dbRef.current, sql);
  };

  const handleExportSqlite = () => {
    if (!dbRef.current) return;
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const bytes = exportSqliteBytes(dbRef.current);
    setSqliteSizeBytes(bytes.byteLength);
    void saveSqliteBytesToIdb(bytes);
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    const blob = new Blob([buffer], { type: 'application/x-sqlite3' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'fieldbase.sqlite';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    logActivity('export', 'Exported internal SQLite database (fieldbase.sqlite)');
  };

  const handleImportSqlite = async (file: File): Promise<{ ok: boolean; message: string }> => {
    try {
      const arrayBuf = await file.arrayBuffer();
      const bytes = new Uint8Array(arrayBuf);
      const imported = await importSqliteDatabaseBytes(bytes);

      if (dbRef.current) {
        dbRef.current.close();
      }
      dbRef.current = imported.db;
      const exported = exportSqliteBytes(imported.db);
      setSqliteSizeBytes(exported.byteLength);
      setSqliteTables(imported.tableMaps);
      skipNextPersistRef.current = true;
      setLibraries(imported.workspace.libraries);
      setRecordsByLibrary(imported.workspace.recordsByLibrary);
      setSavedCharts(imported.workspace.savedCharts);
      setBackups(imported.workspace.backups);
      setActivity(imported.workspace.activity);
      setTriggers(imported.workspace.triggers);
      setTriggerLogs(imported.workspace.triggerLogs);
      setDarkMode(imported.workspace.darkMode);
      setActiveLibraryId(null);
      setActivePage('home');
      setDrawerState(null);

      const count = imported.workspace.libraries.length;
      const message = imported.importedFromGenericTables
        ? `Imported ${count} SQLite table${count === 1 ? '' : 's'} from ${file.name} as Fieldbase libraries.`
        : `Loaded Fieldbase SQLite database (${count} librar${count === 1 ? 'y' : 'ies'}) from ${file.name}.`;
      showToast(message, 'info');
      return { ok: true, message };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Could not import SQLite file.';
      showToast(message, 'error');
      return { ok: false, message };
    }
  };

  const handleCreateFromTemplate = (template: LibraryTemplate) => {
    setNewLibTemplateId(template.id);
    setNewLibOpen(true);
  };

  if (dbError) {
    return (
      <div className="h-screen w-screen flex items-center justify-center bg-[var(--bg-canvas)] text-[var(--text-primary)] p-6">
        <div className="max-w-md w-full rounded-2xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-6 space-y-3 text-center">
          <DatabaseIcon className="w-8 h-8 mx-auto text-[var(--danger)]" />
          <h1 className="text-[18px] font-bold">Could not start internal SQLite</h1>
          <p className="text-[13px] text-[var(--text-muted)]">{dbError}</p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="h-9 px-4 rounded-lg bg-[var(--accent)] text-white text-[13px] font-semibold cursor-pointer"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  if (!dbReady) {
    return (
      <div className="h-screen w-screen flex items-center justify-center bg-[var(--bg-canvas)] text-[var(--text-primary)] p-6">
        <div className="flex flex-col items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-[var(--accent)] text-white flex items-center justify-center">
            <DatabaseIcon className="w-5 h-5" />
          </div>
          <p className="text-[14px] font-medium text-[var(--text-secondary)]">
            Opening internal SQLite database...
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="h-screen w-screen overflow-hidden flex bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {/* Persistent left library rail */}
      <WorkspaceSidebar
        libraries={libraries}
        recordsByLibrary={recordsByLibrary}
        activePage={activePage}
        activeLibraryId={activeLibraryId}
        darkMode={darkMode}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
        onNavigate={handleNavigate}
        onSelectLibrary={handleSelectLibrary}
        onOpenNewLibrary={() => {
          setNewLibTemplateId(null);
          setNewLibOpen(true);
        }}
        onToggleDarkMode={() => setDarkMode((d) => !d)}
      />

      {/* Main area */}
      <div className="flex-1 flex flex-col min-w-0 min-h-0">
        {/* Mobile top strip when not on a library header */}
        {activePage !== 'library' && (
          <div className="lg:hidden h-12 px-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="w-8 h-8 rounded-lg hover:bg-[var(--bg-hover)] flex items-center justify-center text-[var(--text-primary)]"
              aria-label="Open menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <span className="text-[14px] font-bold tracking-tight">Fieldbase</span>
          </div>
        )}

        {/* HOME LAUNCHER */}
        {activePage === 'home' && (
          <main className="flex-1 overflow-y-auto min-h-0">
            <LibrariesHome
              libraries={libraries}
              recordsByLibrary={recordsByLibrary}
              onSelectLibrary={handleSelectLibrary}
              onOpenDesigner={(id) => setDesignerLibId(id)}
              onOpenRecord={handleJumpToRecord}
              onOpenNewLibrary={() => {
                setNewLibTemplateId(null);
                setNewLibOpen(true);
              }}
              onCreateFromTemplate={handleCreateFromTemplate}
            />
          </main>
        )}

        {/* LIBRARY VIEW */}
        {activePage === 'library' && activeLibrary && (
          <div className="flex-1 flex flex-col min-h-0">
            {/* Sleek single-row Ninox header */}
            <header className="h-14 px-3 sm:px-6 border-b border-[var(--border-default)] bg-[var(--bg-surface)] flex items-center gap-3 shrink-0">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                className="lg:hidden w-8 h-8 rounded-lg hover:bg-[var(--bg-hover)] flex items-center justify-center text-[var(--text-primary)] shrink-0"
                aria-label="Open menu"
              >
                <Menu className="w-5 h-5" />
              </button>

              <div className="flex items-center gap-2.5 min-w-0">
                <div
                  className="w-7 h-7 rounded-lg flex items-center justify-center text-white shrink-0"
                  style={{ backgroundColor: activeLibrary.color }}
                >
                  <LibraryIcon name={activeLibrary.icon} className="w-4 h-4" />
                </div>
                <div className="flex items-center gap-1.5 min-w-0">
                  <button
                    type="button"
                    onClick={() => handleNavigate('home')}
                    className="hidden sm:inline text-[13px] text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors"
                  >
                    Libraries
                  </button>
                  <span className="hidden sm:inline text-[var(--text-faint)]">/</span>
                  <h1 className="text-[15.5px] font-bold tracking-tight text-[var(--text-primary)] truncate">
                    {activeLibrary.name}
                  </h1>
                </div>
              </div>

              {/* Segmented view switcher */}
              <nav
                aria-label="Library views"
                className="hidden md:flex items-center rounded-lg bg-[var(--bg-subtle)] p-0.5 ml-3 shrink-0"
              >
                {VIEW_TABS.map((t) => {
                  const active = activeView === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setActiveView(t.id)}
                      className={`h-7 px-2.5 rounded-md text-[12.5px] font-medium inline-flex items-center gap-1.5 transition-all ${
                        active
                          ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {t.icon}
                      <span>{t.label}</span>
                    </button>
                  );
                })}
              </nav>

              <div className="ml-auto flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setDesignerLibId(activeLibrary.id)}
                  className="h-8 px-2.5 rounded-lg border border-[var(--border-default)] hover:bg-[var(--bg-hover)] text-[12.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1.5"
                  title="Edit fields and library settings"
                >
                  <Wrench className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Design</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setDrawerState({
                      libraryId: activeLibrary.id,
                      recordId: null,
                      isNew: true,
                    })
                  }
                  className="h-8 px-3 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[12.5px] font-semibold inline-flex items-center gap-1.5"
                >
                  <Plus className="w-4 h-4" />
                  <span className="hidden sm:inline">New {activeLibrary.singularName}</span>
                </button>
              </div>
            </header>

            {/* Mobile view switcher bar */}
            <div className="md:hidden flex items-center gap-1 px-3 py-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-x-auto shrink-0">
              {VIEW_TABS.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setActiveView(t.id)}
                  className={`h-7 px-2.5 rounded-md text-[12px] font-medium inline-flex items-center gap-1.5 whitespace-nowrap ${
                    activeView === t.id
                      ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                      : 'text-[var(--text-secondary)]'
                  }`}
                >
                  {t.icon}
                  <span>{t.label}</span>
                </button>
              ))}
            </div>

            {/* Active view content */}
            <div className="flex-1 min-h-0 flex flex-col">
              {activeView === 'table' && (
                <LibraryTableView
                  library={activeLibrary}
                  records={recordsByLibrary[activeLibrary.id] || []}
                  allLibraries={libraries}
                  allRecords={recordsByLibrary}
                  activeRecordId={drawerState?.libraryId === activeLibrary.id ? drawerState.recordId : null}
                  onSelectRecord={(row) =>
                    setDrawerState({ libraryId: activeLibrary.id, recordId: row.__id, isNew: false })
                  }
                  onNewRecord={(preset) =>
                    setDrawerState({ libraryId: activeLibrary.id, recordId: null, isNew: true, preset })
                  }
                  onUpdateRecordField={(rowId, fieldKey, value) =>
                    handleUpdateRecordField(activeLibrary.id, rowId, fieldKey, value)
                  }
                  onJumpToRecord={handleJumpToRecord}
                />
              )}

              {activeView === 'kanban' && (
                <LibraryKanbanView
                  library={activeLibrary}
                  records={recordsByLibrary[activeLibrary.id] || []}
                  allLibraries={libraries}
                  allRecords={recordsByLibrary}
                  activeRecordId={drawerState?.libraryId === activeLibrary.id ? drawerState.recordId : null}
                  onSelectRecord={(row) =>
                    setDrawerState({ libraryId: activeLibrary.id, recordId: row.__id, isNew: false })
                  }
                  onNewRecord={(preset) =>
                    setDrawerState({ libraryId: activeLibrary.id, recordId: null, isNew: true, preset })
                  }
                  onUpdateRecordField={(rowId, fieldKey, value) =>
                    handleUpdateRecordField(activeLibrary.id, rowId, fieldKey, value)
                  }
                />
              )}

              {activeView === 'gallery' && (
                <LibraryGalleryView
                  library={activeLibrary}
                  records={recordsByLibrary[activeLibrary.id] || []}
                  allLibraries={libraries}
                  allRecords={recordsByLibrary}
                  activeRecordId={drawerState?.libraryId === activeLibrary.id ? drawerState.recordId : null}
                  onSelectRecord={(row) =>
                    setDrawerState({ libraryId: activeLibrary.id, recordId: row.__id, isNew: false })
                  }
                  onNewRecord={(preset) =>
                    setDrawerState({ libraryId: activeLibrary.id, recordId: null, isNew: true, preset })
                  }
                  onUpdateRecordField={(rowId, fieldKey, value) =>
                    handleUpdateRecordField(activeLibrary.id, rowId, fieldKey, value)
                  }
                  onJumpToRecord={handleJumpToRecord}
                />
              )}

              {activeView === 'calendar' && (
                <CalendarView
                  mode="library"
                  library={activeLibrary}
                  allLibraries={libraries}
                  allRecords={recordsByLibrary}
                  onOpenRecord={(libId, row) => handleJumpToRecord(libId, row.__id)}
                  onNewRecordForDate={(libId, fieldKey, isoDate) =>
                    setDrawerState({
                      libraryId: libId,
                      recordId: null,
                      isNew: true,
                      preset: { [fieldKey]: isoDate },
                    })
                  }
                />
              )}

              {activeView === 'charts' && (
                <LibraryChartsPanel
                  mode="library"
                  library={activeLibrary}
                  allLibraries={libraries}
                  allRecords={recordsByLibrary}
                  savedCharts={savedCharts}
                  onSaveChart={(c) => setSavedCharts((prev) => [c, ...prev])}
                  onDeleteChart={(id) => setSavedCharts((prev) => prev.filter((x) => x.id !== id))}
                />
              )}
            </div>
          </div>
        )}

        {/* GLOBAL CALENDAR */}
        {activePage === 'calendar' && (
          <CalendarView
            mode="global"
            allLibraries={libraries}
            allRecords={recordsByLibrary}
            onOpenRecord={(libId, row) => handleJumpToRecord(libId, row.__id)}
          />
        )}

        {/* GLOBAL CHARTS */}
        {activePage === 'charts' && (
          <LibraryChartsPanel
            mode="global"
            allLibraries={libraries}
            allRecords={recordsByLibrary}
            savedCharts={savedCharts}
            onSaveChart={(c) => setSavedCharts((prev) => [c, ...prev])}
            onDeleteChart={(id) => setSavedCharts((prev) => prev.filter((x) => x.id !== id))}
          />
        )}

        {/* GOOGLE DRIVE */}
        {activePage === 'drive' && (
          <GoogleDrivePanel
            workspacePayloadJson={workspacePayloadJson}
            libraryCount={libraries.length}
            recordCount={totalRecordCount}
            onRestoreWorkspaceJson={handleRestoreWorkspaceJson}
            onLogActivity={logActivity}
            onNotify={showToast}
          />
        )}

        {/* SETTINGS */}
        {activePage === 'settings' && (
          <WorkspaceSettings
            libraries={libraries}
            records={recordsByLibrary}
            backups={backups}
            activity={activity}
            triggers={triggers}
            triggerLogs={triggerLogs}
            darkMode={darkMode}
            onToggleDarkMode={() => setDarkMode((d) => !d)}
            onToggleLockLibrary={handleToggleLockLibrary}
            onDeleteLibrary={handleDeleteLibrary}
            onCreateBackup={handleCreateBackup}
            onRestoreBackup={handleRestoreBackup}
            onDeleteBackup={(id) => setBackups((prev) => prev.filter((b) => b.id !== id))}
            onImportRecords={handleImportRecords}
            onLogActivity={logActivity}
            onResetWorkspace={handleResetWorkspace}
            onSaveTrigger={handleSaveTrigger}
            onToggleTrigger={handleToggleTrigger}
            onDuplicateTrigger={handleDuplicateTrigger}
            onDeleteTrigger={handleDeleteTrigger}
            onClearTriggerLogs={() => setTriggerLogs([])}
            onOpenGoogleDrive={() => handleNavigate('drive')}
            sqliteTables={sqliteTables}
            sqliteSizeBytes={sqliteSizeBytes}
            onRunSql={handleRunSql}
            onExportSqlite={handleExportSqlite}
            onImportSqlite={handleImportSqlite}
          />
        )}
      </div>

      {/* Ninox-style slide-over Record Inspector Drawer */}
      {drawerState && drawerLibrary && (
        <RecordDrawer
          library={drawerLibrary}
          record={drawerRecord}
          isNew={drawerState.isNew}
          initialPreset={drawerState.preset}
          siblingIds={drawerRecords.map((r) => r.__id)}
          allLibraries={libraries}
          allRecords={recordsByLibrary}
          onClose={() => setDrawerState(null)}
          onSave={(draft, isNew, existingId) =>
            handleSaveRecord(drawerLibrary.id, draft, isNew, existingId)
          }
          onDelete={(id) => handleDeleteRecord(drawerLibrary.id, id)}
          onDuplicate={(row) => handleDuplicateRecord(drawerLibrary.id, row)}
          onNavigateRecord={(id) =>
            setDrawerState({ libraryId: drawerLibrary.id, recordId: id, isNew: false })
          }
          onJumpToRecord={handleJumpToRecord}
          onAddLinkedChild={(childLibId, fkKey, parentId) => {
            setActiveLibraryId(childLibId);
            setActivePage('library');
            setDrawerState({
              libraryId: childLibId,
              recordId: null,
              isNew: true,
              preset: { [fkKey]: parentId },
            });
          }}
        />
      )}

      {/* Field & Library Designer Modal */}
      {designerLibrary && (
        <FieldDesignerModal
          library={designerLibrary}
          allLibraries={libraries}
          recordCount={(recordsByLibrary[designerLibrary.id] || []).length}
          onClose={() => setDesignerLibId(null)}
          onSaveLibrary={handleSaveLibraryDesign}
          onDeleteLibrary={handleDeleteLibrary}
        />
      )}

      {/* New Library Modal */}
      {newLibOpen && (
        <NewLibraryModal
          initialTemplateId={newLibTemplateId || undefined}
          existingGroups={existingGroups}
          onClose={() => {
            setNewLibOpen(false);
            setNewLibTemplateId(null);
          }}
          onCreate={handleCreateLibrary}
        />
      )}

      {/* Trigger / Action toast */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed top-4 left-1/2 -translate-x-1/2 w-[calc(100%-2rem)] max-w-md z-[60] px-4 py-3 rounded-xl border shadow-lg flex items-center gap-2.5 text-[13px] ${
            toast.tone === 'error'
              ? 'bg-[var(--danger-soft)] border-[var(--danger)]/35 text-[var(--danger)]'
              : 'bg-[var(--bg-elevated)] border-[var(--border-default)] text-[var(--text-primary)]'
          }`}
        >
          <Zap
            className={`w-4 h-4 shrink-0 ${
              toast.tone === 'error' ? 'text-[var(--danger)]' : 'text-[var(--accent)]'
            }`}
          />
          <span className="flex-1 min-w-0">{toast.text}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            className="p-1 rounded-md hover:bg-[var(--bg-hover)] text-[var(--text-muted)] shrink-0 cursor-pointer"
            aria-label="Dismiss notification"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      <OfflineIndicator />
    </div>
  );
}
