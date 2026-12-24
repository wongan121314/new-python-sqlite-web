import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TriggerRule,
  executeTriggersForEvent,
  interpolateTemplate,
} from './triggerEngine';
import { INITIAL_LIBRARIES, INITIAL_RECORDS } from '../data/initialWorkspace';

const fieldLogsLib = INITIAL_LIBRARIES.find((l) => l.id === 'lib_field_logs')!;
const tasksLib = INITIAL_LIBRARIES.find((l) => l.id === 'lib_tasks')!;

test('interpolateTemplate replaces record fields and built-in tokens', () => {
  const out = interpolateTemplate(
    'Repair {{site_name}} ({{source_id}}) on {{today}}',
    { site_name: 'North Ridge' },
    'fl_99'
  );
  assert.match(out, /^Repair North Ridge \(fl_99\) on \d{4}-\d{2}-\d{2}$/);
});

test('visual trigger auto-creates record in another library when condition matches', () => {
  const rule: TriggerRule = {
    id: 'r1',
    name: 'Fail to Task',
    enabled: true,
    sourceLibraryId: fieldLogsLib.id,
    event: 'after_create',
    mode: 'visual',
    matchAll: true,
    conditions: [{ id: 'c1', fieldKey: 'result', op: 'equals', value: 'Fail' }],
    actions: [
      {
        id: 'a1',
        type: 'add_record',
        targetLibraryId: tasksLib.id,
        fieldMappings: [
          { id: 'm1', targetFieldKey: 'title', valueTemplate: 'Repair: {{site_name}}' },
          { id: 'm2', targetFieldKey: 'status', valueTemplate: 'Open' },
          { id: 'm3', targetFieldKey: 'priority', valueTemplate: 'High' },
        ],
      },
      { id: 'a2', type: 'notify', message: 'Task created for {{site_name}}' },
    ],
    script: '',
    createdAt: '',
    updatedAt: '',
  };

  const res = executeTriggersForEvent({
    event: 'after_create',
    sourceLibrary: fieldLogsLib,
    recordDraft: { site_name: 'Ridge Station', result: 'Fail' },
    rules: [rule],
    allLibraries: INITIAL_LIBRARIES,
  });

  assert.equal(res.ok, true);
  assert.equal(res.recordsToCreate.length, 1);
  assert.equal(res.recordsToCreate[0].libraryId, 'lib_tasks');
  assert.equal(res.recordsToCreate[0].draft.title, 'Repair: Ridge Station');
  assert.equal(res.recordsToCreate[0].draft.priority, 'High');
  assert.deepEqual(res.notifications, ['Task created for Ridge Station']);
});

test('visual trigger skips actions when condition does not match', () => {
  const rule: TriggerRule = {
    id: 'r2',
    name: 'Fail only',
    enabled: true,
    sourceLibraryId: fieldLogsLib.id,
    event: 'after_create',
    mode: 'visual',
    matchAll: true,
    conditions: [{ id: 'c1', fieldKey: 'result', op: 'equals', value: 'Fail' }],
    actions: [{ id: 'a1', type: 'notify', message: 'Should not fire' }],
    script: '',
    createdAt: '',
    updatedAt: '',
  };

  const res = executeTriggersForEvent({
    event: 'after_create',
    sourceLibrary: fieldLogsLib,
    recordDraft: { site_name: 'Cedar Creek', result: 'Pass' },
    rules: [rule],
    allLibraries: INITIAL_LIBRARIES,
  });

  assert.equal(res.ok, true);
  assert.equal(res.notifications.length, 0);
  assert.equal(res.recordsToCreate.length, 0);
});

test('safe JS-style script executes conditionals, template literals, set, and library.add', () => {
  const rule: TriggerRule = {
    id: 'r3',
    name: 'Script auto-add',
    enabled: true,
    sourceLibraryId: fieldLogsLib.id,
    event: 'after_update',
    mode: 'script',
    matchAll: true,
    conditions: [],
    actions: [],
    script: `
      const score = Number(record.get("condition_score"));
      if (record.changed("result") && record.get("result") === "Fail" || score < 40) {
        record.set("overall_rating", 1);
        library.add("Tasks", {
          title: \`Inspect \${record.get("site_name")}\`,
          status: "Open",
          priority: "High"
        });
        notify("Dispatched inspection task");
      }
    `,
    createdAt: '',
    updatedAt: '',
  };

  const res = executeTriggersForEvent({
    event: 'after_update',
    sourceLibrary: fieldLogsLib,
    recordDraft: { site_name: 'Harbor Pier', result: 'Fail', condition_score: 30 },
    previousRecord: INITIAL_RECORDS.lib_field_logs[1],
    rules: [rule],
    allLibraries: INITIAL_LIBRARIES,
  });

  assert.equal(res.ok, true);
  assert.equal(res.recordDraft.overall_rating, 1);
  assert.equal(res.recordsToCreate.length, 1);
  assert.equal(res.recordsToCreate[0].draft.title, 'Inspect Harbor Pier');
  assert.deepEqual(res.notifications, ['Dispatched inspection task']);
});

test('safe JS-style script supports reject() on before_create', () => {
  const rule: TriggerRule = {
    id: 'r4',
    name: 'Block negative hours',
    enabled: true,
    sourceLibraryId: tasksLib.id,
    event: 'before_create',
    mode: 'script',
    matchAll: true,
    conditions: [],
    actions: [],
    script: `
      if (Number(record.get("estimated_hours")) < 0) {
        record.reject("Hours cannot be negative.");
      }
    `,
    createdAt: '',
    updatedAt: '',
  };

  const res = executeTriggersForEvent({
    event: 'before_create',
    sourceLibrary: tasksLib,
    recordDraft: { title: 'Bad task', estimated_hours: -5 },
    rules: [rule],
    allLibraries: INITIAL_LIBRARIES,
  });

  assert.equal(res.ok, false);
  assert.equal(res.blockedMessage, 'Hours cannot be negative.');
});

test('safe JS-style script blocks unsafe globals like window, fetch, and eval', () => {
  for (const snippet of [
    'window.alert("x");',
    'fetch("https://example.com");',
    'eval("1+1");',
  ]) {
    const rule: TriggerRule = {
      id: 'r_bad',
      name: 'Unsafe test',
      enabled: true,
      sourceLibraryId: tasksLib.id,
      event: 'after_create',
      mode: 'script',
      matchAll: true,
      conditions: [],
      actions: [],
      script: snippet,
      createdAt: '',
      updatedAt: '',
    };
    const res = executeTriggersForEvent({
      event: 'after_create',
      sourceLibrary: tasksLib,
      recordDraft: { title: 'Test' },
      rules: [rule],
      allLibraries: INITIAL_LIBRARIES,
    });
    assert.equal(res.logs.length, 1);
    assert.equal(res.logs[0].ok, false);
    assert.match(res.logs[0].summary, /Script error:/);
  }
});
