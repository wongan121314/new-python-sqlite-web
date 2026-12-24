/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Pure, zero-eval Events & Triggers execution engine.
 * Supports both visual no-code rules (conditions + actions) and a safe
 * JavaScript-syntax script interpreter (no eval / new Function).
 */

import { CellValue, LibraryDef, RecordRow, uid } from '../types/database';

export type TriggerEvent =
  | 'before_create'
  | 'after_create'
  | 'before_update'
  | 'after_update'
  | 'before_delete'
  | 'after_delete';

export type TriggerMode = 'visual' | 'script';

export type TriggerConditionOp =
  | 'equals'
  | 'not_equals'
  | 'contains'
  | 'not_contains'
  | 'greater_than'
  | 'less_than'
  | 'is_empty'
  | 'is_not_empty'
  | 'changed'
  | 'changed_to';

export interface TriggerCondition {
  id: string;
  fieldKey: string;
  op: TriggerConditionOp;
  value: string;
}

export type TriggerActionType =
  | 'add_record'
  | 'set_field'
  | 'notify'
  | 'log_activity'
  | 'reject';

export interface FieldMapping {
  id: string;
  targetFieldKey: string;
  valueTemplate: string; // supports {{field_key}}, {{today}}, {{now}}, {{source_id}}
}

export interface TriggerAction {
  id: string;
  type: TriggerActionType;
  targetLibraryId?: string;
  fieldMappings?: FieldMapping[];
  fieldKey?: string;
  valueTemplate?: string;
  message?: string;
}

export interface TriggerRule {
  id: string;
  name: string;
  description?: string;
  enabled: boolean;
  sourceLibraryId: string;
  event: TriggerEvent;
  mode: TriggerMode;
  matchAll: boolean; // true = AND, false = OR
  conditions: TriggerCondition[];
  actions: TriggerAction[];
  script: string;
  createdAt: string;
  updatedAt: string;
  lastRunAt?: string;
  runCount?: number;
}

export interface TriggerLogEntry {
  id: string;
  at: string;
  ruleId: string;
  ruleName: string;
  event: TriggerEvent;
  sourceLibraryName: string;
  ok: boolean;
  summary: string;
  createdRecords?: Array<{ libraryName: string; preview: string }>;
}

export interface PendingRecordCreate {
  libraryId: string;
  libraryName: string;
  draft: Record<string, CellValue>;
  fromRuleId: string;
  fromRuleName: string;
}

export interface TriggerExecutionResult {
  ok: boolean;
  blockedMessage: string | null;
  recordDraft: Record<string, CellValue>;
  recordsToCreate: PendingRecordCreate[];
  notifications: string[];
  activityMessages: string[];
  logs: TriggerLogEntry[];
}

export const TRIGGER_EVENT_LABELS: Record<TriggerEvent, string> = {
  before_create: 'Before record is created',
  after_create: 'After record is created',
  before_update: 'Before record is updated',
  after_update: 'After record is updated',
  before_delete: 'Before record is deleted',
  after_delete: 'After record is deleted',
};

export const TRIGGER_OP_LABELS: Record<TriggerConditionOp, string> = {
  equals: 'equals',
  not_equals: 'does not equal',
  contains: 'contains',
  not_contains: 'does not contain',
  greater_than: 'is greater than',
  less_than: 'is less than',
  is_empty: 'is empty',
  is_not_empty: 'is not empty',
  changed: 'was changed',
  changed_to: 'changed to',
};

export const DEFAULT_SCRIPT_TEMPLATE = `// Safe JavaScript-style trigger script
// Available helpers:
//   record.get("field_key"), record.set("field_key", value)
//   record.changed("field_key"), record.previous("field_key")
//   record.reject("Reason to cancel save")
//   library.add("Library Name", { field_key: value })
//   notify("Message"), log("Activity note"), today(), now()

if (record.get("result") === "Fail") {
  library.add("Tasks", {
    title: \`Follow up: \${record.get("site_name")}\`,
    status: "Open",
    priority: "High",
    due_date: today(),
    details: record.get("notes")
  });
  notify(\`Created follow-up task for \${record.get("site_name")}\`);
}`;

export const STARTER_TRIGGERS: TriggerRule[] = [
  {
    id: 'trg_sample_failed_log',
    name: 'Failed Field Log → Auto-create Task',
    description:
      'Example rule: when a Field Log is saved with Result = "Fail", automatically create a High priority Task in Tasks. Toggle on to activate.',
    enabled: false,
    sourceLibraryId: 'lib_field_logs',
    event: 'after_create',
    mode: 'visual',
    matchAll: true,
    conditions: [
      {
        id: 'cond_fail',
        fieldKey: 'result',
        op: 'equals',
        value: 'Fail',
      },
    ],
    actions: [
      {
        id: 'act_add_task',
        type: 'add_record',
        targetLibraryId: 'lib_tasks',
        fieldMappings: [
          { id: 'fm_1', targetFieldKey: 'title', valueTemplate: 'Repair: {{site_name}}' },
          { id: 'fm_2', targetFieldKey: 'status', valueTemplate: 'Open' },
          { id: 'fm_3', targetFieldKey: 'priority', valueTemplate: 'High' },
          { id: 'fm_4', targetFieldKey: 'due_date', valueTemplate: '{{today}}' },
          { id: 'fm_5', targetFieldKey: 'details', valueTemplate: '{{notes}}' },
        ],
      },
      {
        id: 'act_notify',
        type: 'notify',
        message: 'Auto-created follow-up task for failed inspection at {{site_name}}.',
      },
    ],
    script: DEFAULT_SCRIPT_TEMPLATE,
    createdAt: '2026-12-23T00:00:00.000Z',
    updatedAt: '2026-12-23T00:00:00.000Z',
    runCount: 0,
  },
];

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

function getTodayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}`;
}

function asString(val: unknown): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'object') return JSON.stringify(val);
  return String(val);
}

function coerceCellValue(val: unknown): CellValue {
  if (val === null || val === undefined) return '';
  if (typeof val === 'boolean') return val ? 1 : 0;
  if (typeof val === 'number') return Number.isFinite(val) ? val : '';
  if (typeof val === 'string') return val;
  return JSON.stringify(val);
}

export function interpolateTemplate(
  template: string,
  record: Record<string, CellValue>,
  recordId?: string
): string {
  const today = getTodayIso();
  const now = new Date().toISOString();
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_, key: string) => {
    if (key === 'today') return today;
    if (key === 'now') return now;
    if (key === 'source_id') return recordId || '';
    return asString(record[key]);
  });
}

function findLibrary(libraries: LibraryDef[], ref: string): LibraryDef | undefined {
  const clean = ref.trim().toLowerCase();
  return libraries.find(
    (l) =>
      l.id.toLowerCase() === clean ||
      l.name.toLowerCase() === clean ||
      l.singularName.toLowerCase() === clean ||
      l.name.toLowerCase().replace(/[^a-z0-9]+/g, '_') === clean
  );
}

export function evaluateCondition(
  cond: TriggerCondition,
  record: Record<string, CellValue>,
  previousRecord?: RecordRow | null
): boolean {
  const raw = record[cond.fieldKey];
  const prevRaw = previousRecord ? previousRecord[cond.fieldKey] : undefined;
  const str = asString(raw).trim();
  const prevStr = asString(prevRaw).trim();
  const target = cond.value.trim();

  switch (cond.op) {
    case 'is_empty':
      return str === '';
    case 'is_not_empty':
      return str !== '';
    case 'equals':
      return str.toLowerCase() === target.toLowerCase();
    case 'not_equals':
      return str.toLowerCase() !== target.toLowerCase();
    case 'contains':
      return str.toLowerCase().includes(target.toLowerCase());
    case 'not_contains':
      return !str.toLowerCase().includes(target.toLowerCase());
    case 'greater_than': {
      const a = Number(raw);
      const b = Number(target);
      if (Number.isFinite(a) && Number.isFinite(b)) return a > b;
      return str > target;
    }
    case 'less_than': {
      const a = Number(raw);
      const b = Number(target);
      if (Number.isFinite(a) && Number.isFinite(b)) return a < b;
      return str < target;
    }
    case 'changed':
      if (!previousRecord) return str !== '';
      return str !== prevStr;
    case 'changed_to': {
      const isNowMatch = str.toLowerCase() === target.toLowerCase();
      if (!previousRecord) return isNowMatch;
      return isNowMatch && prevStr.toLowerCase() !== target.toLowerCase();
    }
    default:
      return false;
  }
}

/* -------------------------------------------------------------------------- */
/* Safe Zero-Eval JavaScript-Style Trigger Script Interpreter                 */
/* -------------------------------------------------------------------------- */

type STokType =
  | 'num'
  | 'str'
  | 'template'
  | 'ident'
  | 'op'
  | 'punct'
  | 'eof';

interface STok {
  type: STokType;
  value: string;
  line: number;
}

const DISALLOWED_GLOBALS = new Set([
  'window',
  'document',
  'globalThis',
  'self',
  'eval',
  'Function',
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'localStorage',
  'sessionStorage',
  'indexedDB',
  'import',
  'require',
  'process',
  '__proto__',
  'prototype',
  'constructor',
]);

function tokenizeScript(src: string): STok[] {
  const tokens: STok[] = [];
  let i = 0;
  let line = 1;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\n') {
      line++;
      i++;
      continue;
    }
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    // Line comment
    if (ch === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    // Block comment
    if (ch === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] === '\n') line++;
        i++;
      }
      if (i >= src.length) throw new Error(`Line ${line}: Unterminated block comment.`);
      i += 2;
      continue;
    }
    // Strings
    if (ch === '"' || ch === "'") {
      const q = ch;
      let j = i + 1;
      let out = '';
      while (j < src.length && src[j] !== q) {
        if (src[j] === '\n') throw new Error(`Line ${line}: Unterminated string.`);
        if (src[j] === '\\' && j + 1 < src.length) {
          const esc = src[j + 1];
          out += esc === 'n' ? '\n' : esc === 't' ? '\t' : esc;
          j += 2;
        } else {
          out += src[j++];
        }
      }
      if (j >= src.length) throw new Error(`Line ${line}: Unterminated string.`);
      tokens.push({ type: 'str', value: out, line });
      i = j + 1;
      continue;
    }
    // Template literal `... ${expr} ...`
    if (ch === '`') {
      let j = i + 1;
      let out = '';
      let braceDepth = 0;
      while (j < src.length) {
        if (src[j] === '\n') line++;
        if (src[j] === '\\' && j + 1 < src.length) {
          out += src[j] + src[j + 1];
          j += 2;
          continue;
        }
        if (src[j] === '$' && src[j + 1] === '{') {
          braceDepth++;
          out += '${';
          j += 2;
          continue;
        }
        if (src[j] === '}' && braceDepth > 0) {
          braceDepth--;
          out += '}';
          j++;
          continue;
        }
        if (src[j] === '`' && braceDepth === 0) break;
        out += src[j++];
      }
      if (j >= src.length) throw new Error(`Line ${line}: Unterminated template string.`);
      tokens.push({ type: 'template', value: out, line });
      i = j + 1;
      continue;
    }
    // Numbers
    if (/\d/.test(ch)) {
      let j = i;
      while (j < src.length && /[\d.]/.test(src[j])) j++;
      tokens.push({ type: 'num', value: src.slice(i, j), line });
      i = j;
      continue;
    }
    // Identifiers / keywords
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i;
      while (j < src.length && /[A-Za-z0-9_$]/.test(src[j])) j++;
      tokens.push({ type: 'ident', value: src.slice(i, j), line });
      i = j;
      continue;
    }
    // 3-char operators
    const three = src.slice(i, i + 3);
    if (three === '===' || three === '!==') {
      tokens.push({ type: 'op', value: three, line });
      i += 3;
      continue;
    }
    // 2-char operators
    const two = src.slice(i, i + 2);
    if (['==', '!=', '<=', '>=', '&&', '||'].includes(two)) {
      tokens.push({ type: 'op', value: two, line });
      i += 2;
      continue;
    }
    // 1-char operators
    if ('+-*/%<>!='.includes(ch)) {
      tokens.push({ type: 'op', value: ch, line });
      i++;
      continue;
    }
    // Punctuation
    if ('(){}[],.;:'.includes(ch)) {
      tokens.push({ type: 'punct', value: ch, line });
      i++;
      continue;
    }
    throw new Error(`Line ${line}: Unexpected character "${ch}".`);
  }
  tokens.push({ type: 'eof', value: '', line });
  return tokens;
}

interface ScriptContext {
  libraries: LibraryDef[];
  recordDraft: Record<string, CellValue>;
  previousRecord?: RecordRow | null;
  recordId?: string;
  rule: TriggerRule;
  recordsToCreate: PendingRecordCreate[];
  notifications: string[];
  activityMessages: string[];
  blockedMessage: string | null;
}

export function executeTriggerScript(
  script: string,
  ctx: ScriptContext
): { ok: boolean; error: string | null } {
  const clean = script.trim();
  if (!clean) return { ok: true, error: null };
  if (clean.length > 4000) {
    return { ok: false, error: 'Script exceeds 4,000-character safety limit.' };
  }

  let tokens: STok[];
  try {
    tokens = tokenizeScript(clean);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Syntax error.' };
  }

  const vars = new Map<string, unknown>();
  let pos = 0;
  let steps = 0;
  const MAX_STEPS = 400;

  const tick = () => {
    if (++steps > MAX_STEPS) throw new Error('Script exceeded execution step limit.');
  };
  const peek = () => tokens[pos];
  const next = () => tokens[pos++];
  const matchPunct = (p: string) => {
    if (peek().type === 'punct' && peek().value === p) {
      next();
      return true;
    }
    return false;
  };
  const expectPunct = (p: string) => {
    if (!matchPunct(p)) {
      throw new Error(`Line ${peek().line}: Expected "${p}" but found "${peek().value || 'end of script'}".`);
    }
  };
  const matchOp = (o: string) => {
    if (peek().type === 'op' && peek().value === o) {
      next();
      return true;
    }
    return false;
  };

  const evalTemplate = (raw: string): string => {
    let out = '';
    let i = 0;
    while (i < raw.length) {
      if (raw[i] === '\\' && i + 1 < raw.length) {
        out += raw[i + 1] === 'n' ? '\n' : raw[i + 1];
        i += 2;
        continue;
      }
      if (raw[i] === '$' && raw[i + 1] === '{') {
        let depth = 1;
        let j = i + 2;
        while (j < raw.length && depth > 0) {
          if (raw[j] === '{') depth++;
          else if (raw[j] === '}') depth--;
          j++;
        }
        const inner = raw.slice(i + 2, j - 1);
        const subResult = evalSubExpression(inner);
        out += asString(subResult);
        i = j;
        continue;
      }
      out += raw[i++];
    }
    return out;
  };

  const evalSubExpression = (expr: string): unknown => {
    const savedTokens = tokens;
    const savedPos = pos;
    try {
      tokens = tokenizeScript(expr);
      pos = 0;
      return parseExpr();
    } finally {
      tokens = savedTokens;
      pos = savedPos;
    }
  };

  const callBuiltin = (objName: string | null, fnName: string, args: unknown[]): unknown => {
    tick();
    if (objName === 'record') {
      if (fnName === 'get') return ctx.recordDraft[asString(args[0])] ?? '';
      if (fnName === 'previous') {
        return ctx.previousRecord ? ctx.previousRecord[asString(args[0])] ?? '' : '';
      }
      if (fnName === 'changed') {
        const key = asString(args[0]);
        const cur = asString(ctx.recordDraft[key]).trim();
        if (!ctx.previousRecord) return cur !== '';
        const prev = asString(ctx.previousRecord[key]).trim();
        return cur !== prev;
      }
      if (fnName === 'set') {
        const key = asString(args[0]);
        if (key && !key.startsWith('__')) {
          ctx.recordDraft[key] = coerceCellValue(args[1]);
        }
        return null;
      }
      if (fnName === 'reject') {
        ctx.blockedMessage = asString(args[0]) || `Blocked by trigger "${ctx.rule.name}".`;
        return null;
      }
      throw new Error(`Unknown record method "${fnName}".`);
    }

    if (objName === 'library') {
      if (fnName === 'add') {
        const libRef = asString(args[0]);
        const target = findLibrary(ctx.libraries, libRef);
        if (!target) {
          throw new Error(`Target library "${libRef}" not found.`);
        }
        const rawPayload = args[1];
        const draft: Record<string, CellValue> = {};
        if (rawPayload && typeof rawPayload === 'object' && !Array.isArray(rawPayload)) {
          Object.entries(rawPayload as Record<string, unknown>).forEach(([k, v]) => {
            if (!k.startsWith('__')) {
              draft[k] = coerceCellValue(v);
            }
          });
        }
        ctx.recordsToCreate.push({
          libraryId: target.id,
          libraryName: target.name,
          draft,
          fromRuleId: ctx.rule.id,
          fromRuleName: ctx.rule.name,
        });
        return true;
      }
      throw new Error(`Unknown library method "${fnName}".`);
    }

    if (objName === null) {
      if (fnName === 'notify') {
        const msg = asString(args[0]);
        if (msg) ctx.notifications.push(msg);
        return null;
      }
      if (fnName === 'log') {
        const msg = asString(args[0]);
        if (msg) ctx.activityMessages.push(msg);
        return null;
      }
      if (fnName === 'today') return getTodayIso();
      if (fnName === 'now') return new Date().toISOString();
      if (fnName === 'Number') return Number(args[0]);
      if (fnName === 'String') return asString(args[0]);
      if (fnName === 'Boolean') return Boolean(args[0]);
      if (fnName === 'round') {
        const num = Number(args[0]);
        const d = Math.max(0, Math.min(8, Math.floor(Number(args[1] ?? 0))));
        const factor = 10 ** d;
        return Math.round(num * factor) / factor;
      }
      if (fnName === 'abs') return Math.abs(Number(args[0]));
      throw new Error(`Unsupported function "${fnName}".`);
    }

    // Safe string methods
    throw new Error(`Unsupported object method "${objName}.${fnName}".`);
  };

  const callValueMethod = (target: unknown, method: string, args: unknown[]): unknown => {
    tick();
    const s = asString(target);
    if (method === 'toLowerCase') return s.toLowerCase();
    if (method === 'toUpperCase') return s.toUpperCase();
    if (method === 'trim') return s.trim();
    if (method === 'includes') return s.toLowerCase().includes(asString(args[0]).toLowerCase());
    if (method === 'startsWith') return s.toLowerCase().startsWith(asString(args[0]).toLowerCase());
    if (method === 'endsWith') return s.toLowerCase().endsWith(asString(args[0]).toLowerCase());
    if (method === 'replace') return s.replace(asString(args[0]), asString(args[1]));
    throw new Error(`Unsupported method ".${method}()".`);
  };

  const parseArgList = (): unknown[] => {
    expectPunct('(');
    const args: unknown[] = [];
    if (!matchPunct(')')) {
      args.push(parseExpr());
      while (matchPunct(',')) {
        if (peek().type === 'punct' && peek().value === ')') break;
        args.push(parseExpr());
      }
      expectPunct(')');
    }
    return args;
  };

  const parseObjectLiteral = (): Record<string, unknown> => {
    expectPunct('{');
    const obj: Record<string, unknown> = Object.create(null);
    if (!matchPunct('}')) {
      while (true) {
        const keyTok = peek();
        let key: string;
        if (keyTok.type === 'ident' || keyTok.type === 'str') {
          key = next().value;
        } else {
          throw new Error(`Line ${keyTok.line}: Expected property name in object literal.`);
        }
        if (DISALLOWED_GLOBALS.has(key)) {
          throw new Error(`Disallowed property key "${key}".`);
        }
        expectPunct(':');
        obj[key] = parseExpr();
        if (matchPunct(',')) {
          if (peek().type === 'punct' && peek().value === '}') {
            next();
            break;
          }
          continue;
        }
        expectPunct('}');
        break;
      }
    }
    return obj;
  };

  const parsePrimary = (): unknown => {
    tick();
    const tok = peek();
    if (tok.type === 'num') {
      next();
      const n = Number(tok.value);
      if (!Number.isFinite(n)) throw new Error(`Line ${tok.line}: Invalid number.`);
      return n;
    }
    if (tok.type === 'str') {
      next();
      return tok.value;
    }
    if (tok.type === 'template') {
      next();
      return evalTemplate(tok.value);
    }
    if (tok.type === 'punct' && tok.value === '(') {
      next();
      const val = parseExpr();
      expectPunct(')');
      return val;
    }
    if (tok.type === 'punct' && tok.value === '{') {
      return parseObjectLiteral();
    }
    if (tok.type === 'ident') {
      const name = next().value;
      if (DISALLOWED_GLOBALS.has(name)) {
        throw new Error(`Line ${tok.line}: "${name}" is not available in the safe trigger sandbox.`);
      }
      if (name === 'true') return true;
      if (name === 'false') return false;
      if (name === 'null' || name === 'undefined') return null;

      // Global function call
      if (peek().type === 'punct' && peek().value === '(') {
        const args = parseArgList();
        return callBuiltin(null, name, args);
      }

      // Namespace call: record.*, library.*
      if ((name === 'record' || name === 'library') && matchPunct('.')) {
        const memberTok = next();
        if (memberTok.type !== 'ident') {
          throw new Error(`Line ${memberTok.line}: Expected method name after "${name}."`);
        }
        const args = parseArgList();
        let res = callBuiltin(name, memberTok.value, args);
        while (matchPunct('.')) {
          const chMethod = next();
          if (chMethod.type !== 'ident') {
            throw new Error(`Line ${chMethod.line}: Expected method name after "."`);
          }
          if (peek().type === 'punct' && peek().value === '(') {
            res = callValueMethod(res, chMethod.value, parseArgList());
          } else if (chMethod.value === 'length') {
            res = asString(res).length;
          } else {
            throw new Error(`Line ${chMethod.line}: Unsupported property ".${chMethod.value}".`);
          }
        }
        return res;
      }

      if (!vars.has(name)) {
        throw new Error(`Line ${tok.line}: Unknown identifier "${name}".`);
      }
      let val = vars.get(name);
      while (matchPunct('.')) {
        const propTok = next();
        if (propTok.type !== 'ident' || DISALLOWED_GLOBALS.has(propTok.value)) {
          throw new Error(`Line ${propTok.line}: Unsupported property access.`);
        }
        if (peek().type === 'punct' && peek().value === '(') {
          val = callValueMethod(val, propTok.value, parseArgList());
        } else if (propTok.value === 'length') {
          val = asString(val).length;
        } else if (val && typeof val === 'object' && Object.prototype.hasOwnProperty.call(val, propTok.value)) {
          val = (val as Record<string, unknown>)[propTok.value];
        } else {
          val = null;
        }
      }
      return val;
    }
    throw new Error(`Line ${tok.line}: Unexpected token "${tok.value || 'end of script'}".`);
  };

  const parseUnary = (): unknown => {
    if (matchOp('!')) return !parseUnary();
    if (matchOp('-')) return -Number(parseUnary());
    if (matchOp('+')) return Number(parseUnary());
    return parsePrimary();
  };

  const parseMul = (): unknown => {
    let left = parseUnary();
    while (peek().type === 'op' && ['*', '/', '%'].includes(peek().value)) {
      const op = next().value;
      const right = Number(parseUnary());
      const l = Number(left);
      if ((op === '/' || op === '%') && right === 0) throw new Error('Division by zero.');
      left = op === '*' ? l * right : op === '/' ? l / right : l % right;
    }
    return left;
  };

  const parseAdd = (): unknown => {
    let left = parseMul();
    while (peek().type === 'op' && ['+', '-'].includes(peek().value)) {
      const op = next().value;
      const right = parseMul();
      if (op === '+' && (typeof left === 'string' || typeof right === 'string')) {
        left = asString(left) + asString(right);
      } else {
        left = op === '+' ? Number(left) + Number(right) : Number(left) - Number(right);
      }
    }
    return left;
  };

  const parseComparison = (): unknown => {
    let left = parseAdd();
    while (peek().type === 'op' && ['===', '!==', '==', '!=', '<', '<=', '>', '>='].includes(peek().value)) {
      const op = next().value;
      const right = parseAdd();
      if (op === '===') left = left === right;
      else if (op === '!==') left = left !== right;
      else if (op === '==') left = asString(left).toLowerCase() === asString(right).toLowerCase();
      else if (op === '!=') left = asString(left).toLowerCase() !== asString(right).toLowerCase();
      else {
        const l = Number(left);
        const r = Number(right);
        if (Number.isFinite(l) && Number.isFinite(r)) {
          left = op === '<' ? l < r : op === '<=' ? l <= r : op === '>' ? l > r : l >= r;
        } else {
          const sl = asString(left);
          const sr = asString(right);
          left = op === '<' ? sl < sr : op === '<=' ? sl <= sr : op === '>' ? sl > sr : sl >= sr;
        }
      }
    }
    return left;
  };

  const parseAnd = (): unknown => {
    let left = parseComparison();
    while (matchOp('&&')) {
      const right = parseComparison();
      left = Boolean(left) && Boolean(right);
    }
    return left;
  };

  const parseOr = (): unknown => {
    let left = parseAnd();
    while (matchOp('||')) {
      const right = parseAnd();
      left = Boolean(left) || Boolean(right);
    }
    return left;
  };

  const parseExpr = (): unknown => parseOr();

  const skipBlock = () => {
    expectPunct('{');
    let depth = 1;
    while (depth > 0 && peek().type !== 'eof') {
      const t = next();
      if (t.type === 'punct' && t.value === '{') depth++;
      else if (t.type === 'punct' && t.value === '}') depth--;
    }
    if (depth !== 0) throw new Error('Unclosed "{" block.');
  };

  const execBlock = () => {
    expectPunct('{');
    while (!(peek().type === 'punct' && peek().value === '}') && peek().type !== 'eof') {
      execStmt();
    }
    expectPunct('}');
  };

  const execStmt = () => {
    tick();
    const tok = peek();
    if (tok.type === 'eof') return;
    if (matchPunct(';')) return;

    // if (...) { ... } else { ... }
    if (tok.type === 'ident' && tok.value === 'if') {
      next();
      expectPunct('(');
      const condVal = Boolean(parseExpr());
      expectPunct(')');
      if (condVal) {
        if (peek().type === 'punct' && peek().value === '{') execBlock();
        else execStmt();
        if (peek().type === 'ident' && peek().value === 'else') {
          next();
          if (peek().type === 'ident' && peek().value === 'if') {
            // Skip else-if chain
            next();
            expectPunct('(');
            let d = 1;
            while (d > 0 && peek().type !== 'eof') {
              const t = next();
              if (t.type === 'punct' && t.value === '(') d++;
              else if (t.type === 'punct' && t.value === ')') d--;
            }
            if (peek().type === 'punct' && peek().value === '{') skipBlock();
            else execBlockOrSkip();
          } else if (peek().type === 'punct' && peek().value === '{') {
            skipBlock();
          } else {
            execBlockOrSkip();
          }
        }
      } else {
        if (peek().type === 'punct' && peek().value === '{') skipBlock();
        else execBlockOrSkip();
        if (peek().type === 'ident' && peek().value === 'else') {
          next();
          if (peek().type === 'ident' && peek().value === 'if') execStmt();
          else if (peek().type === 'punct' && peek().value === '{') execBlock();
          else execStmt();
        }
      }
      return;
    }

    // const / let variable declaration
    if (tok.type === 'ident' && (tok.value === 'const' || tok.value === 'let')) {
      next();
      const nameTok = next();
      if (nameTok.type !== 'ident' || DISALLOWED_GLOBALS.has(nameTok.value)) {
        throw new Error(`Line ${nameTok.line}: Invalid variable name.`);
      }
      if (!matchOp('=')) throw new Error(`Line ${nameTok.line}: Expected "=" in declaration.`);
      const val = parseExpr();
      vars.set(nameTok.value, val);
      matchPunct(';');
      return;
    }

    // Variable reassignment: foo = expr;
    if (
      tok.type === 'ident' &&
      tokens[pos + 1]?.type === 'op' &&
      tokens[pos + 1]?.value === '='
    ) {
      const nameTok = next();
      if (DISALLOWED_GLOBALS.has(nameTok.value)) {
        throw new Error(`Line ${nameTok.line}: Disallowed identifier "${nameTok.value}".`);
      }
      next(); // '='
      const val = parseExpr();
      vars.set(nameTok.value, val);
      matchPunct(';');
      return;
    }

    // Expression statement (e.g. library.add(...); record.set(...);)
    parseExpr();
    matchPunct(';');
  };

  const execBlockOrSkip = () => {
    while (peek().type !== 'eof' && !matchPunct(';')) {
      if (peek().type === 'punct' && peek().value === '{') {
        skipBlock();
        break;
      }
      next();
    }
  };

  try {
    while (peek().type !== 'eof') {
      execStmt();
      if (ctx.blockedMessage) break;
    }
    return { ok: true, error: null };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Script error.' };
  }
}

/* -------------------------------------------------------------------------- */
/* Top-level Rule Runner                                                      */
/* -------------------------------------------------------------------------- */

export function executeTriggersForEvent(params: {
  event: TriggerEvent;
  sourceLibrary: LibraryDef;
  recordDraft: Record<string, CellValue>;
  previousRecord?: RecordRow | null;
  recordId?: string;
  rules: TriggerRule[];
  allLibraries: LibraryDef[];
  /** Pass a single rule override when running a dry-run test from the builder */
  onlyRule?: TriggerRule;
}): TriggerExecutionResult {
  const { event, sourceLibrary, previousRecord, recordId, allLibraries, onlyRule } = params;
  const workingDraft: Record<string, CellValue> = { ...params.recordDraft };
  const recordsToCreate: PendingRecordCreate[] = [];
  const notifications: string[] = [];
  const activityMessages: string[] = [];
  const logs: TriggerLogEntry[] = [];
  let blockedMessage: string | null = null;

  const matchingRules = onlyRule
    ? [onlyRule]
    : params.rules.filter(
        (r) => r.enabled && r.sourceLibraryId === sourceLibrary.id && r.event === event
      );

  for (const rule of matchingRules) {
    const ctx: ScriptContext = {
      libraries: allLibraries,
      recordDraft: workingDraft,
      previousRecord,
      recordId,
      rule,
      recordsToCreate,
      notifications,
      activityMessages,
      blockedMessage: null,
    };

    const startCreatedCount = recordsToCreate.length;
    const startNotifCount = notifications.length;
    const now = new Date().toISOString();

    if (rule.mode === 'script') {
      const res = executeTriggerScript(rule.script, ctx);
      if (ctx.blockedMessage) {
        blockedMessage = ctx.blockedMessage;
        logs.push({
          id: uid('tlog'),
          at: now,
          ruleId: rule.id,
          ruleName: rule.name,
          event,
          sourceLibraryName: sourceLibrary.name,
          ok: false,
          summary: `Blocked save: ${blockedMessage}`,
        });
        break;
      }
      if (!res.ok) {
        logs.push({
          id: uid('tlog'),
          at: now,
          ruleId: rule.id,
          ruleName: rule.name,
          event,
          sourceLibraryName: sourceLibrary.name,
          ok: false,
          summary: `Script error: ${res.error}`,
        });
        continue;
      }
      const added = recordsToCreate.slice(startCreatedCount);
      logs.push({
        id: uid('tlog'),
        at: now,
        ruleId: rule.id,
        ruleName: rule.name,
        event,
        sourceLibraryName: sourceLibrary.name,
        ok: true,
        summary:
          added.length > 0
            ? `Ran script · queued ${added.length} record${added.length === 1 ? '' : 's'}`
            : notifications.length > startNotifCount
            ? `Ran script · ${notifications[notifications.length - 1]}`
            : 'Ran script (no records queued)',
        createdRecords: added.map((c) => {
          const firstVal = Object.values(c.draft)[0];
          return { libraryName: c.libraryName, preview: asString(firstVal) || 'New record' };
        }),
      });
      continue;
    }

    // Visual no-code mode
    const conds = rule.conditions || [];
    const matched =
      conds.length === 0
        ? true
        : rule.matchAll
        ? conds.every((c) => evaluateCondition(c, workingDraft, previousRecord))
        : conds.some((c) => evaluateCondition(c, workingDraft, previousRecord));

    if (!matched) {
      if (onlyRule) {
        logs.push({
          id: uid('tlog'),
          at: now,
          ruleId: rule.id,
          ruleName: rule.name,
          event,
          sourceLibraryName: sourceLibrary.name,
          ok: true,
          summary: 'Conditions did not match this sample record.',
        });
      }
      continue;
    }

    for (const action of rule.actions || []) {
      if (action.type === 'set_field' && action.fieldKey) {
        const val = interpolateTemplate(action.valueTemplate || '', workingDraft, recordId);
        workingDraft[action.fieldKey] = val;
      } else if (action.type === 'notify' && action.message) {
        notifications.push(interpolateTemplate(action.message, workingDraft, recordId));
      } else if (action.type === 'log_activity' && action.message) {
        activityMessages.push(interpolateTemplate(action.message, workingDraft, recordId));
      } else if (action.type === 'reject') {
        blockedMessage =
          interpolateTemplate(action.message || '', workingDraft, recordId) ||
          `Blocked by trigger "${rule.name}".`;
        break;
      } else if (action.type === 'add_record' && action.targetLibraryId) {
        const target = allLibraries.find((l) => l.id === action.targetLibraryId);
        if (!target) continue;
        const draft: Record<string, CellValue> = {};
        (action.fieldMappings || []).forEach((fm) => {
          if (!fm.targetFieldKey) return;
          draft[fm.targetFieldKey] = interpolateTemplate(fm.valueTemplate || '', workingDraft, recordId);
        });
        recordsToCreate.push({
          libraryId: target.id,
          libraryName: target.name,
          draft,
          fromRuleId: rule.id,
          fromRuleName: rule.name,
        });
      }
    }

    if (blockedMessage) {
      logs.push({
        id: uid('tlog'),
        at: now,
        ruleId: rule.id,
        ruleName: rule.name,
        event,
        sourceLibraryName: sourceLibrary.name,
        ok: false,
        summary: `Blocked save: ${blockedMessage}`,
      });
      break;
    }

    const added = recordsToCreate.slice(startCreatedCount);
    logs.push({
      id: uid('tlog'),
      at: now,
      ruleId: rule.id,
      ruleName: rule.name,
      event,
      sourceLibraryName: sourceLibrary.name,
      ok: true,
      summary:
        added.length > 0
          ? `Matched · auto-added ${added.length} record${added.length === 1 ? '' : 's'} to ${added
              .map((a) => a.libraryName)
              .join(', ')}`
          : `Matched · executed ${(rule.actions || []).length} action${(rule.actions || []).length === 1 ? '' : 's'}`,
      createdRecords: added.map((c) => {
        const firstVal = Object.values(c.draft)[0];
        return { libraryName: c.libraryName, preview: asString(firstVal) || 'New record' };
      }),
    });
  }

  return {
    ok: !blockedMessage,
    blockedMessage,
    recordDraft: workingDraft,
    recordsToCreate,
    notifications,
    activityMessages,
    logs,
  };
}
