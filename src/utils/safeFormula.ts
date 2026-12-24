/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Safe, zero-eval recursive-descent formula & arithmetic evaluator plus
 * duration formatting helpers. Never executes arbitrary JavaScript or SQL.
 */

export function formatDuration(totalSeconds: number | string | null | undefined): string {
  if (totalSeconds === null || totalSeconds === undefined || totalSeconds === '') return '';
  const n = Math.floor(Number(totalSeconds));
  if (!Number.isFinite(n) || n < 0) return String(totalSeconds);
  const h = Math.floor(n / 3600);
  const m = Math.floor((n % 3600) / 60);
  const s = n % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function parseDuration(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  if (s.includes(':')) {
    const parts = s.split(':').map((p) => p.trim());
    if (parts.length !== 2 && parts.length !== 3) return null;
    const nums = parts.map((p) => (/^\d+$/.test(p) ? parseInt(p, 10) : NaN));
    if (nums.some((x) => !Number.isFinite(x) || x < 0)) return null;
    return nums.length === 2 ? nums[0] * 60 + nums[1] : nums[0] * 3600 + nums[1] * 60 + nums[2];
  }
  if (!/^\d+$/.test(s)) return null;
  return parseInt(s, 10);
}

type TokType =
  | 'num'
  | 'str'
  | 'ident'
  | 'op'
  | 'lparen'
  | 'rparen'
  | 'comma'
  | 'eof';

interface Token {
  type: TokType;
  value: string;
}

function tokenize(expr: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === '{') {
      const end = expr.indexOf('}', i + 1);
      if (end === -1) throw new Error('Unclosed {column} reference.');
      const col = expr.slice(i + 1, end).trim();
      if (!col) throw new Error('Empty column reference {}.');
      tokens.push({ type: 'ident', value: col });
      i = end + 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let j = i + 1;
      let out = '';
      while (j < expr.length && expr[j] !== quote) {
        if (expr[j] === '\\' && j + 1 < expr.length) {
          out += expr[j + 1];
          j += 2;
        } else {
          out += expr[j++];
        }
      }
      if (j >= expr.length) throw new Error('Unterminated string literal.');
      tokens.push({ type: 'str', value: out });
      i = j + 1;
      continue;
    }
    if (/\d/.test(ch) || (ch === '.' && /\d/.test(expr[i + 1] || ''))) {
      let j = i;
      while (j < expr.length && /[\d.]/.test(expr[j])) j++;
      tokens.push({ type: 'num', value: expr.slice(i, j) });
      i = j;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let j = i;
      while (j < expr.length && /[A-Za-z0-9_]/.test(expr[j])) j++;
      tokens.push({ type: 'ident', value: expr.slice(i, j) });
      i = j;
      continue;
    }
    const two = expr.slice(i, i + 2);
    if (['==', '!=', '<=', '>='].includes(two)) {
      tokens.push({ type: 'op', value: two });
      i += 2;
      continue;
    }
    if ('+-*/%<>'.includes(ch)) {
      tokens.push({ type: 'op', value: ch });
      i++;
      continue;
    }
    if (ch === '(') {
      tokens.push({ type: 'lparen', value: '(' });
      i++;
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'rparen', value: ')' });
      i++;
      continue;
    }
    if (ch === ',') {
      tokens.push({ type: 'comma', value: ',' });
      i++;
      continue;
    }
    throw new Error(`Unsupported character "${ch}" in expression.`);
  }
  tokens.push({ type: 'eof', value: '' });
  return tokens;
}

const toNum = (v: unknown): number => {
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v === null || v === undefined || v === '') return 0;
  const n = Number(String(v).trim());
  if (!Number.isFinite(n)) throw new Error(`Value "${v}" is not numeric.`);
  return n;
};

const SAFE_FNS: Record<string, (args: unknown[]) => unknown> = {
  ROUND: (a) => {
    const num = toNum(a[0]);
    const d = Math.max(0, Math.min(10, Math.floor(toNum(a[1] ?? 0))));
    const factor = 10 ** d;
    return Math.round(num * factor) / factor;
  },
  ABS: (a) => Math.abs(toNum(a[0])),
  MIN: (a) => (a.length ? Math.min(...a.map(toNum)) : null),
  MAX: (a) => (a.length ? Math.max(...a.map(toNum)) : null),
  SUM: (a) => a.reduce<number>((acc, x) => acc + toNum(x), 0),
  AVG: (a) => (a.length ? a.reduce<number>((acc, x) => acc + toNum(x), 0) / a.length : 0),
  UPPER: (a) => String(a[0] ?? '').toUpperCase(),
  LOWER: (a) => String(a[0] ?? '').toLowerCase(),
  LEN: (a) => String(a[0] ?? '').length,
  CONCAT: (a) => a.map((x) => (x === null || x === undefined ? '' : String(x))).join(''),
  IF: (a) => (a[0] ? a[1] : a[2]),
};

export function evaluateSafeFormula(
  expression: string,
  record: Record<string, unknown>
): { value: string | number | boolean | null; error: string | null } {
  const expr = expression.trim();
  if (!expr) return { value: null, error: null };
  if (expr.length > 500) return { value: null, error: 'Formula is too long (max 500 characters).' };

  try {
    const tokens = tokenize(expr);
    let pos = 0;
    const peek = () => tokens[pos];
    const next = () => tokens[pos++];

    const parsePrimary = (): unknown => {
      const tok = peek();
      if (tok.type === 'num') {
        next();
        const v = Number(tok.value);
        if (!Number.isFinite(v)) throw new Error('Invalid number.');
        return v;
      }
      if (tok.type === 'str') {
        next();
        return tok.value;
      }
      if (tok.type === 'lparen') {
        next();
        const val = parseComparison();
        if (peek().type !== 'rparen') throw new Error('Missing closing parenthesis.');
        next();
        return val;
      }
      if (tok.type === 'ident') {
        next();
        if (peek().type === 'lparen') {
          const fnName = tok.value.toUpperCase();
          const fn = SAFE_FNS[fnName];
          if (!fn) throw new Error(`Unsupported function "${tok.value}".`);
          next();
          const args: unknown[] = [];
          if (peek().type !== 'rparen') {
            args.push(parseComparison());
            while (peek().type === 'comma') {
              next();
              args.push(parseComparison());
            }
          }
          if (peek().type !== 'rparen') throw new Error('Missing closing parenthesis.');
          next();
          return fn(args);
        }
        const lower = tok.value.toLowerCase();
        if (lower === 'true') return true;
        if (lower === 'false') return false;
        if (lower === 'null' || lower === 'none') return null;
        return record[tok.value] ?? null;
      }
      throw new Error('Unexpected token in expression.');
    };

    const parseUnary = (): unknown => {
      const tok = peek();
      if (tok.type === 'op' && (tok.value === '+' || tok.value === '-')) {
        next();
        const v = toNum(parseUnary());
        return tok.value === '-' ? -v : v;
      }
      return parsePrimary();
    };

    const parseMul = (): unknown => {
      let left = parseUnary();
      while (peek().type === 'op' && ['*', '/', '%'].includes(peek().value)) {
        const op = next().value;
        const right = toNum(parseUnary());
        const l = toNum(left);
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
          left = String(left ?? '') + String(right ?? '');
        } else {
          left = op === '+' ? toNum(left) + toNum(right) : toNum(left) - toNum(right);
        }
      }
      return left;
    };

    const parseComparison = (): unknown => {
      const left = parseAdd();
      if (peek().type === 'op' && ['==', '!=', '<', '<=', '>', '>='].includes(peek().value)) {
        const op = next().value;
        const right = parseAdd();
        if (op === '==') return left === right || String(left) === String(right);
        if (op === '!=') return left !== right && String(left) !== String(right);
        const l = toNum(left);
        const r = toNum(right);
        if (op === '<') return l < r;
        if (op === '<=') return l <= r;
        if (op === '>') return l > r;
        if (op === '>=') return l >= r;
      }
      return left;
    };

    const result = parseComparison();
    if (peek().type !== 'eof') {
      throw new Error('Unexpected trailing input in expression.');
    }
    if (typeof result === 'number') {
      if (!Number.isFinite(result)) return { value: null, error: 'Result is not finite.' };
      return { value: Math.round(result * 1e6) / 1e6, error: null };
    }
    if (typeof result === 'string' || typeof result === 'boolean' || result === null) {
      return { value: result, error: null };
    }
    return { value: String(result), error: null };
  } catch (err) {
    return { value: null, error: err instanceof Error ? err.message : 'Invalid formula.' };
  }
}

export function evaluateCalculatorExpression(expr: string): { value: number | null; error: string | null } {
  if (!expr.trim()) return { value: null, error: null };
  if (!/^[0-9+\-*/%.()\s]+$/.test(expr)) {
    return { value: null, error: 'Only numbers and + - * / % ( ) are allowed.' };
  }
  const res = evaluateSafeFormula(expr, {});
  if (res.error) return { value: null, error: res.error };
  if (typeof res.value !== 'number') return { value: null, error: 'Expression must evaluate to a number.' };
  return { value: res.value, error: null };
}
