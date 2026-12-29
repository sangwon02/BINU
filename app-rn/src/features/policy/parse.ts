import { checkPolicyRegex } from './regex-check';
import { cpLen, cpSlice, norm, PY_WS_SOURCE, pyStrip, utf8Length } from './normalize';
import {
  POLICY_FILE_KEY,
  POLICY_JOBS,
  POLICY_SECTION,
  type ParsedCard,
  type ParsedItem,
  type ParsedMeta,
  type ParsedPolicyFile,
  type PolicyError,
  type PolicyFileKey,
  type PolicySection,
} from './types';

/**
 * 보안 파일 읽기 — 규격 1절. B200 `src/policy/parse.py` 의 `parse` 를 줄마다 옮긴 것이라 같은 파일은
 * 같은 결과(뺀 곳의 줄 번호 · 문장까지)를 낸다. 시험 기준값은 그쪽 `--dump` JSON 이다.
 * 문장을 고치면 두 쪽을 함께 고친다.
 *
 * 너그럽게 읽는다(11/14): 막는 것은 크기 초과와 `규칙:` 줄이 파일 어디에도 없을 때뿐이다. 이름 · 직군 · 버전이
 * 없거나 틀려도, 모르는 줄이 있어도, 너무 길어도 고치거나 버리고 조용히 가져온다. 규칙 없는 항목 · 너무 짧은 용어 ·
 * 쓸 수 없는 형식 · 한도를 넘은 것은 빼고 `skipped` 에 줄 번호와 함께 남긴다.
 * `## 제목` 없이 쓴 `규칙:`(머리말 · 바로 경고 · AI 확인 안)도 그 줄부터 항목 하나다 — 제목은 규칙 앞 20자.
 */

export const POLICY_LIMIT = {
  bytes: 200 * 1024,
  name: 30,
  title: 30,
  ruleTitle: 20,
  text: 80,
  viol: 5,
  allow: 5,
  cards: 100,
  terms: 500,
  patterns: 30,
  patName: 20,
  regex: 120,
  termMax: 40,
} as const;

/** 막는 이유(파일 전체, 줄 0) — 화면은 이 문장 하나만 보여 준다. */
export const POLICY_TOO_BIG = '파일이 200KB보다 커요.';
export const POLICY_NO_RULE = '지킬 내용이 적힌 줄이 없어요.';

/** 뺀 곳 이유 — 줄 번호와 함께 보인다. 원문 글은 넣지 않는다(용어 평문이 남지 않게). */
export const POLICY_SKIP = {
  noRule: "'규칙:' 줄이 없어요",
  shortTerm: '너무 짧아서 아무 대화에나 걸릴 단어예요',
  badPattern: '쓸 수 없는 형식이에요',
  manyCards: '항목은 100개까지만 가져와요',
  manyTerms: '용어는 500개까지만 가져와요',
  manyPatterns: '형식은 30개까지만 가져와요',
} as const;

/** 이름 줄도 파일 이름도 없을 때. */
export const POLICY_DEFAULT_NAME = '내 보안 파일';

// 제목을 norm 한 값 — `## 바로경고` · `## ai 확인` 도 구역으로 본다. Map 인 이유: 객체면 `constructor` 같은
// 제목이 프로토타입 속성에 걸린다.
const SECTIONS: ReadonlyMap<string, PolicySection> = new Map([
  ['바로경고', POLICY_SECTION.now],
  ['ai확인', POLICY_SECTION.check],
]);

/** 용어 최소 길이 — `바로 경고` 는 짧은 말이 오발을 부르므로 3자부터. */
const TERM_MIN: Readonly<Record<PolicySection, number>> = {
  [POLICY_SECTION.now]: 3,
  [POLICY_SECTION.check]: 2,
};

// Python `(?:카드|항목)\s*:` 를 `re.match`(앞에서만) — 예전 양식 `## 카드: X` · `## 항목: X` 의 앞머리.
const TITLE_PREFIX = new RegExp(`^(?:카드|항목)${PY_WS_SOURCE}*:`);
const NAME_EXT = /\.(?:md|txt)$/i;
const VERSION = /^[0-9]{1,6}$/;
const BULLETS = ['-', '*', '•'];

/** 앞 n 글자(코드 포인트) — 자른 끝의 공백은 지운다. */
function cut(s: string, n: number): string {
  return pyStrip(cpSlice(s, n));
}

/** 제목 없이 쓴 규칙의 제목 — NFC 로 바꾼 규칙의 앞 20자(끝 공백 제거), 20자보다 길면 끝에 '…'. */
function ruleTitle(rule: string): string {
  const t = rule.normalize('NFC');
  return cut(t, POLICY_LIMIT.ruleTitle) + (cpLen(t) > POLICY_LIMIT.ruleTitle ? '…' : '');
}

/** 이름 줄이 없을 때 — 파일 이름에서 .md · .txt 를 뗀 것(30자까지). 그것도 없으면 '내 보안 파일'. */
export function defaultPolicyName(fileName?: string | null): string {
  const s = (fileName ?? '').normalize('NFC').replace(NAME_EXT, '');
  return cut(pyStrip(s), POLICY_LIMIT.name) || POLICY_DEFAULT_NAME;
}

/** `- 키: 값` · `키: 값` → [키, 값]. 앞의 목록 기호 하나는 뗀다. `:` 가 없으면 둘 다 빈 문자열. */
function keyValue(line: string): [string, string] {
  const s = BULLETS.some((b) => line.startsWith(b)) ? pyStrip(line.slice(1)) : line;
  const i = s.indexOf(':');
  return i < 0 ? ['', ''] : [pyStrip(s.slice(0, i)), pyStrip(s.slice(i + 1))];
}

/** Python `str.partition` — 첫 구분자에서 나눈다. 없으면 sep 이 빈 문자열. */
function partition(s: string, sep: string): [string, string, string] {
  const i = s.indexOf(sep);
  return i < 0 ? [s, '', ''] : [s.slice(0, i), sep, s.slice(i + sep.length)];
}

/** 읽는 중인 항목 — 규칙이 아직 없을 수 있다. */
interface DraftCard {
  title: string;
  rule: string | null;
  violate: string[];
  allow: string[];
  line: number;
}

interface Head {
  이름?: string;
  직군?: string;
  버전?: number;
}

/** `null` = 첫 `## ` 전 머리말, `card` = 항목 안, 그 밖은 구역. */
type Cursor = null | 'card' | PolicySection;

/**
 * @param fileName 사용자가 고른 파일 이름 — 이름 줄이 없을 때 쓴다(parse.py `--dump` 는 파일 이름을 준다).
 */
export function parsePolicyText(
  text: string,
  fileKey: PolicyFileKey = POLICY_FILE_KEY.my,
  fileName?: string | null,
): ParsedPolicyFile {
  // BOM 을 떼기 전에 잰다(parse.py 와 같다).
  if (utf8Length(text) > POLICY_LIMIT.bytes) {
    return {
      meta: {},
      cards: [],
      items: [],
      skipped: [],
      errors: [{ line: 0, message: POLICY_TOO_BIG }],
    };
  }
  const body = text.startsWith('﻿') ? text.slice(1) : text;
  const lines = body.split(/\r\n|\r|\n/);
  const head: Head = {};
  const drafts: DraftCard[] = [];
  const items: ParsedItem[] = [];
  const skipped: PolicyError[] = [];
  const skip = (line: number, message: string) => skipped.push({ line, message });
  let sec: Cursor = null;
  // 제목 항목, 또는 제목 밖에서 `규칙:` 이 연 항목(없으면 null).
  let cur: DraftCard | null = null;
  let nTerms = 0;
  let nPatterns = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const n = i + 1;
    const s = pyStrip(lines[i]);
    if (s === '' || s.startsWith('>')) continue;

    if (s.startsWith('##') && !s.startsWith('###')) {
      const h = pyStrip(s.slice(2));
      const section = SECTIONS.get(norm(h));
      if (section !== undefined) {
        sec = section;
        cur = null;
        continue;
      }
      const m = TITLE_PREFIX.exec(h);
      const title = m ? pyStrip(h.slice(m[0].length)) : h;
      cur = { title: cut(title, POLICY_LIMIT.title), rule: null, violate: [], allow: [], line: n };
      drafts.push(cur);
      sec = 'card';
      continue;
    }
    // '# 보안 파일' 같은 큰 제목 · '###' 소제목은 읽지 않는다.
    if (s.startsWith('#')) continue;

    const [k, v] = keyValue(s);
    if (v === '') continue;

    if (sec === 'card') {
      if (cur !== null) readCardField(k, v, cur);
      continue;
    }
    // 제목 밖(머리말 · 구역)의 규칙 — 줄마다 새 항목. 뒤의 위반 · 허용은 다음 규칙 · 제목 전까지 여기 붙는다.
    if (k === '규칙') {
      const rule = cut(v, POLICY_LIMIT.text);
      cur = { title: ruleTitle(rule), rule, violate: [], allow: [], line: n };
      drafts.push(cur);
      continue;
    }
    if (k === '위반' || k === '허용') {
      if (cur !== null) readCardField(k, v, cur);
      continue;
    }
    if (sec === null) {
      readHeader(k, v, head);
      continue;
    }
    if (k === '용어') {
      const term = norm(v);
      if (cpLen(term) < TERM_MIN[sec]) skip(n, POLICY_SKIP.shortTerm);
      else if (nTerms >= POLICY_LIMIT.terms) skip(n, POLICY_SKIP.manyTerms);
      else {
        nTerms += 1;
        items.push({
          section: sec,
          kind: 'term',
          term: cpSlice(term, POLICY_LIMIT.termMax),
          line: n,
        });
      }
    } else if (k === '형식') {
      const [rawName, sep, rawRegex] = partition(v, '=');
      const name = cut(pyStrip(rawName), POLICY_LIMIT.patName);
      const regex = pyStrip(rawRegex);
      if (nPatterns >= POLICY_LIMIT.patterns) skip(n, POLICY_SKIP.manyPatterns);
      else if (!usablePattern(sep, name, regex)) skip(n, POLICY_SKIP.badPattern);
      else {
        nPatterns += 1;
        items.push({ section: sec, kind: 'pattern', name, regex, line: n });
      }
    }
  }

  const cards: ParsedCard[] = [];
  for (const d of drafts) {
    if (d.rule === null) skip(d.line, POLICY_SKIP.noRule);
    else if (cards.length >= POLICY_LIMIT.cards) skip(d.line, POLICY_SKIP.manyCards);
    else {
      cards.push({
        id: `${fileKey}-${String(cards.length + 1).padStart(2, '0')}`,
        title: d.title || cut(d.rule, POLICY_LIMIT.title),
        rule: d.rule,
        violate: d.violate,
        allow: d.allow,
        line: d.line,
      });
    }
  }
  const job = head['직군'] ?? '기타';
  const meta: ParsedMeta = {
    이름:
      head['이름'] !== undefined
        ? cut(head['이름'], POLICY_LIMIT.name)
        : defaultPolicyName(fileName),
    직군: (POLICY_JOBS as readonly string[]).includes(job) ? job : '기타',
    버전: head['버전'] ?? 1,
  };
  // Array.prototype.sort 는 안정 정렬(Python sort 와 같다) — 다만 한 줄에 둘이 나오는 일은 없다.
  skipped.sort((a, b) => a.line - b.line);
  const errors: PolicyError[] = cards.length > 0 ? [] : [{ line: 0, message: POLICY_NO_RULE }];
  return { meta, cards, items, skipped, errors };
}

/** 머리말 — 키마다 처음 것만. 버전은 1~6자리 양의 정수일 때만(Python `int` 와 JS `Number` 가 같은 범위). */
function readHeader(k: string, v: string, head: Head): void {
  if (k === '이름' || k === '직군') {
    if (head[k] === undefined) head[k] = v;
  } else if (k === '버전') {
    if (head['버전'] === undefined && VERSION.test(v) && Number(v) > 0) head['버전'] = Number(v);
  }
}

/** 항목 안 — 규칙은 처음 것만, 예문은 앞 5개씩. 모르는 키는 넘어간다. */
function readCardField(k: string, v: string, cur: DraftCard): void {
  if (k === '규칙') {
    if (cur.rule === null) cur.rule = cut(v, POLICY_LIMIT.text);
  } else if (k === '위반') {
    if (cur.violate.length < POLICY_LIMIT.viol) cur.violate.push(cut(v, POLICY_LIMIT.text));
  } else if (k === '허용') {
    if (cur.allow.length < POLICY_LIMIT.allow) cur.allow.push(cut(v, POLICY_LIMIT.text));
  }
}

/** `이름 = 정규식` 꼴이고, 정규식이 120자 안이며 규격 3절 검사를 통과하는가. */
function usablePattern(sep: string, name: string, regex: string): boolean {
  if (sep === '' || name === '' || regex === '') return false;
  if (cpLen(regex) > POLICY_LIMIT.regex) return false;
  return checkPolicyRegex(regex) === null;
}
