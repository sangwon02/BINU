/**
 * 보안 파일 판정 출력 읽기 — B200 `src/policy/render.py` 의 `parse`(생각 끔) · `label_key` 를 그대로 옮겼다. 평가
 * (`eval_pol.py`)가 이 함수로 점수를 냈으므로 앱도 같은 출력을 같은 판정으로 읽어야 한다.
 *
 * - 글 안의 `{` 마다 Python `json.JSONDecoder.raw_decode` 처럼 그 자리부터 JSON 하나를 읽어 보고, 읽힌 것 중 `i` 키가
 *   있는 객체의 마지막 것을 쓴다(바깥 · 안쪽을 가리지 않는다).
 * - 키 묶음이 정확히 `{i, r}` · `{i, t}` · `{n, c}` 여야 한다. 값 비교는 Python `==` 라 `true` 는 1, `2.0` 은 2 다
 *   (문법이 막아 기기에서는 나오지 않지만 평가와 같은 답을 내려고 따른다).
 * - `c` 가 `[policy]` 줄 수보다 크면 미개입(규격 6절).
 */

export type PolicyJudgeResult =
  | { kind: 'ok' }
  /** `index`: 위반한 규칙의 자리(0부터) — 판정 입력 `[policy]` 의 몇 번째 줄인가. */
  | { kind: 'violation'; index: number }
  /** 판정을 꺼내지 못했다 — 걸린 것이 없는 것으로 다룬다. */
  | { kind: 'invalid' };

/** 생각 모드 끝 표시 — 생각을 꺼도 render.py 처럼 마지막 표시 뒤만 본다. */
const THINK_END = ['</think>', '[/THINK]'] as const;

export function parsePolicyJudgeOutput(raw: string, nRules: number): PolicyJudgeResult {
  let tail = raw;
  for (const end of THINK_END) {
    const at = tail.lastIndexOf(end);
    if (at >= 0) tail = tail.slice(at + end.length);
  }
  let found: PyValue | undefined;
  for (let k = 0; k < tail.length; k += 1) {
    if (tail[k] !== '{') continue;
    const decoded = rawDecode(tail, k);
    if (decoded && decoded.value instanceof Map && decoded.value.has('i')) found = decoded.value;
  }
  const key = labelKey(found);
  if (key === null) return { kind: 'invalid' };
  if (key === 0 || key > nRules) return { kind: 'ok' };
  return { kind: 'violation', index: key - 1 };
}

// ── label_key ───────────────────────────────────────────────────────────

/** 0(위반 아님) 또는 위반한 자리 번호(1~3). 모양이 틀리면 null. */
function labelKey(label: PyValue | undefined): number | null {
  if (!(label instanceof Map)) return null;
  if (
    pyEq(label.get('i'), 0) &&
    label.get('r') === 'policy_ok' &&
    hasExactKeys(label, ['i', 'r'])
  ) {
    return 0;
  }
  const t = label.get('t');
  if (
    pyEq(label.get('i'), 1) &&
    hasExactKeys(label, ['i', 't']) &&
    Array.isArray(t) &&
    t.length === 1
  ) {
    const c = t[0];
    if (c instanceof Map && hasExactKeys(c, ['n', 'c']) && c.get('n') === 'pol') {
      const n = c.get('c');
      if ([1, 2, 3].some((k) => pyEq(n, k))) return Number(n);
    }
  }
  return null;
}

/** Python `v == n` (n 은 정수) — bool 은 0/1 로 견준다. 문자열 · null · 목록은 늘 다르다. */
function pyEq(v: PyValue | undefined, n: number): boolean {
  if (typeof v === 'number') return v === n;
  if (typeof v === 'boolean') return (v ? 1 : 0) === n;
  return false;
}

function hasExactKeys(m: Map<string, PyValue>, keys: readonly string[]): boolean {
  return m.size === keys.length && keys.every((k) => m.has(k));
}

// ── Python json 읽기(raw_decode) ────────────────────────────────────────

/** Python `json` 이 읽은 값 — 객체는 Map(같은 키는 마지막 값), NaN · Infinity 도 읽는다. */
type PyValue = null | boolean | number | string | PyValue[] | Map<string, PyValue>;

interface Decoded {
  value: PyValue;
  end: number;
}

/** Python json 의 공백 — ` \t\n\r` 넷뿐이다(유니코드 공백은 아니다). */
function skipWs(s: string, i: number): number {
  let k = i;
  while (k < s.length && (s[k] === ' ' || s[k] === '\t' || s[k] === '\n' || s[k] === '\r')) k += 1;
  return k;
}

/** `s` 의 `idx` 자리부터 JSON 값 하나 — 읽지 못하면 null(Python 은 `ValueError`). */
function rawDecode(s: string, idx: number): Decoded | null {
  try {
    return scanOnce(s, idx);
  } catch (err) {
    if (err instanceof JsonDecodeError) return null;
    throw err;
  }
}

class JsonDecodeError extends Error {}

function fail(): never {
  throw new JsonDecodeError('json');
}

function scanOnce(s: string, idx: number): Decoded {
  if (idx >= s.length) fail();
  const ch = s[idx];
  if (ch === '"') return scanString(s, idx + 1);
  if (ch === '{') return parseObject(s, idx + 1);
  if (ch === '[') return parseArray(s, idx + 1);
  if (ch === 'n' && s.startsWith('null', idx)) return { value: null, end: idx + 4 };
  if (ch === 't' && s.startsWith('true', idx)) return { value: true, end: idx + 4 };
  if (ch === 'f' && s.startsWith('false', idx)) return { value: false, end: idx + 5 };
  if (ch === 'N' && s.startsWith('NaN', idx)) return { value: NaN, end: idx + 3 };
  if (ch === 'I' && s.startsWith('Infinity', idx)) return { value: Infinity, end: idx + 8 };
  if (ch === '-' && s.startsWith('-Infinity', idx)) return { value: -Infinity, end: idx + 9 };
  return matchNumber(s, idx);
}

function parseObject(s: string, start: number): Decoded {
  const out = new Map<string, PyValue>();
  let idx = skipWs(s, start);
  if (s[idx] === '}') return { value: out, end: idx + 1 };
  for (;;) {
    if (s[idx] !== '"') fail();
    const key = scanString(s, idx + 1);
    idx = skipWs(s, key.end);
    if (s[idx] !== ':') fail();
    idx = skipWs(s, idx + 1);
    const val = scanOnce(s, idx);
    out.set(key.value as string, val.value);
    idx = skipWs(s, val.end);
    if (s[idx] === '}') return { value: out, end: idx + 1 };
    if (s[idx] !== ',') fail();
    idx = skipWs(s, idx + 1);
  }
}

function parseArray(s: string, start: number): Decoded {
  const out: PyValue[] = [];
  let idx = skipWs(s, start);
  if (s[idx] === ']') return { value: out, end: idx + 1 };
  for (;;) {
    const val = scanOnce(s, idx);
    out.push(val.value);
    idx = skipWs(s, val.end);
    if (s[idx] === ']') return { value: out, end: idx + 1 };
    if (s[idx] !== ',') fail();
    idx = skipWs(s, idx + 1);
  }
}

const SIMPLE_ESCAPES: Readonly<Record<string, string>> = {
  '"': '"',
  '\\': '\\',
  '/': '/',
  b: '\b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
};

/** 따옴표 다음부터 — 엄격 모드(제어 문자 그대로는 안 된다). `\u` 대리 쌍은 JS 문자열에서 저절로 이어진다. */
function scanString(s: string, start: number): Decoded {
  let out = '';
  let idx = start;
  for (;;) {
    if (idx >= s.length) fail();
    const ch = s[idx];
    if (ch === '"') return { value: out, end: idx + 1 };
    if (ch.charCodeAt(0) < 0x20) fail();
    if (ch !== '\\') {
      out += ch;
      idx += 1;
      continue;
    }
    const esc = s[idx + 1];
    if (esc === undefined) fail();
    if (esc === 'u') {
      const hex = s.slice(idx + 2, idx + 6);
      if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail();
      out += String.fromCharCode(parseInt(hex, 16));
      idx += 6;
      continue;
    }
    const simple = SIMPLE_ESCAPES[esc];
    if (simple === undefined) fail();
    out += simple;
    idx += 2;
  }
}

const isDigit = (c: string | undefined) => c !== undefined && c >= '0' && c <= '9';

/** CPython `_match_number_unicode` — `01` 은 0 까지만, `1.` · `2e` 는 소수점 · 지수 앞에서 끊는다. */
function matchNumber(s: string, start: number): Decoded {
  let idx = start;
  if (s[idx] === '-') idx += 1;
  if (s[idx] !== undefined && s[idx] >= '1' && s[idx] <= '9') {
    idx += 1;
    while (isDigit(s[idx])) idx += 1;
  } else if (s[idx] === '0') {
    idx += 1;
  } else {
    fail();
  }
  if (s[idx] === '.' && isDigit(s[idx + 1])) {
    idx += 2;
    while (isDigit(s[idx])) idx += 1;
  }
  if (s[idx] === 'e' || s[idx] === 'E') {
    const eStart = idx;
    idx += 1;
    if (s[idx] === '-' || s[idx] === '+') idx += 1;
    while (isDigit(s[idx])) idx += 1;
    if (!isDigit(s[idx - 1])) idx = eStart;
  }
  return { value: Number(s.slice(start, idx)), end: idx };
}
