import { cpLen } from '../normalize';
import { POLICY_HIT_KIND, type PolicyHit } from '../types';

/**
 * 앱 기본 형식 규칙 — 규격 4절 · 설계서 v1.8 9절 ① (`detectSensitive`).
 *
 * 보안 파일이 없어도 늘 돈다. 종류마다 하나만 알린다(같은 초안에 주민등록번호가 둘이어도 한 줄).
 * 걸린 값은 어디에도 남기지 않는다 — 돌려주는 것은 종류뿐이다.
 * 9절 ④: 계좌번호 단독 · 전화번호 · 이메일은 잡지 않는다(일상적으로 주고받아 오탐이 많다).
 */

export const BUILTIN_FORMAT = {
  rrn: 'rrn',
  frn: 'frn',
  card: 'card',
  secret: 'secret',
  key: 'key',
  link: 'link',
} as const;
export type BuiltinFormat = (typeof BUILTIN_FORMAT)[keyof typeof BUILTIN_FORMAT];

/** 안내에 쓰는 이름 — 걸린 것의 `label` 은 한국어, 영어는 이 표로 바꾼다(`policy-copy`). */
export const BUILTIN_FORMAT_LABEL: Readonly<Record<BuiltinFormat, { en: string; ko: string }>> = {
  rrn: { en: 'resident registration number', ko: '주민등록번호' },
  frn: { en: 'alien registration number', ko: '외국인등록번호' },
  card: { en: 'card number', ko: '카드번호' },
  secret: { en: 'password or verification code', ko: '비밀번호·인증번호' },
  key: { en: 'secret key', ko: '비밀키' },
  link: { en: 'share link', ko: '공유 링크' },
};

export function builtinHitKey(format: BuiltinFormat): string {
  return `format:${format}`;
}

/** `format:<종류>` 열쇠 → 종류. 기본 형식이 아니면 null. */
export function builtinFormatOf(hit: Pick<PolicyHit, 'key' | 'origin'>): BuiltinFormat | null {
  if (hit.origin !== 'builtin' || !hit.key.startsWith('format:')) return null;
  const format = hit.key.slice('format:'.length);
  return (Object.values(BUILTIN_FORMAT) as string[]).includes(format)
    ? (format as BuiltinFormat)
    : null;
}

export function detectSensitive(text: string): PolicyHit[] {
  const found = new Set<BuiltinFormat>();
  const cues = findCues(text);
  const cueOf = cueResolver(text, cues);
  const idSpans = findIdNumbers(text, cueOf, found);
  if (hasCardNumber(text, cueOf, idSpans)) found.add(BUILTIN_FORMAT.card);
  if (hasSecretCode(text)) found.add(BUILTIN_FORMAT.secret);
  if (KEY_RXS.some((rx) => rx.test(text))) found.add(BUILTIN_FORMAT.key);
  if (LINK_RXS.some((rx) => rx.test(text))) found.add(BUILTIN_FORMAT.link);
  // 순서 = 설계서 9절 표 순서(되돌릴 수 없는 것부터) — 안내는 맨 앞 것을 쓴다.
  return ORDER.filter((f) => found.has(f)).map((format) => ({
    key: builtinHitKey(format),
    kind: POLICY_HIT_KIND.format,
    label: BUILTIN_FORMAT_LABEL[format].ko,
    origin: 'builtin' as const,
  }));
}

const ORDER: readonly BuiltinFormat[] = ['rrn', 'frn', 'card', 'secret', 'key', 'link'];

interface Span {
  start: number;
  end: number;
}

// ── 숫자 앞뒤 단서 ──────────────────────────────────────────────────────

/**
 * 숫자가 무엇인지 알려 주는 말. 끊김 없는 숫자는 계좌번호(우리 1002…) · 주문번호가 많아(9절 ④) 숫자
 * **가까이에** 이 말이 있을 때만 등록번호 · 카드번호로 본다 — 글 어딘가의 "주민센터" · "사업자등록번호" ·
 * "카드값" 으로 계좌번호를 잡지 않게. 순서대로 묶음 1~5.
 * 1. 법인등록번호 — 6-7 모양이라 하이픈으로 나눠도 주민등록번호로 보지 않는다.
 * 2. 사업자 · 차량 등록번호 — 6-7 모양이 아니다. 끊김 없는 13자리만 막는다("사업자등록번호 없어서
 *    900101-1234567 로 드릴게요" 는 주민등록번호다).
 * 3. 계좌 쪽 말(계좌 · 입금 · 송금 · 이체 · 은행 · 카드값 · 카드대금).
 * 4. 등록번호 쪽 말(주민번호 · 주민등록 · 등록번호 · 생년월일 · 외국인) — 맨 "주민"(주민센터 · 아파트 주민)은 아니다.
 * 5. 카드 쪽 말(카드 · card).
 */
const CUE_RX =
  /(법인\s?등록\s?번호)|((?:사업자|차량|자동차)\s?등록\s?번호)|(계좌|입금|송금|이체|은행|뱅크|카드\s?(?:값|대금))|(주민\s?번호|주민\s?등록|등록\s?번호|생년월일|외국인)|(카드|card)/gi;
/** 숫자 앞뒤 이만큼(코드 포인트) 안의 단서만 본다 — 가장 가까운 것이 정한다(같으면 앞의 것). */
const CUE_WINDOW = 16;

type CueKind = 'corp' | 'biz' | 'account' | 'id' | 'card';
/** `CUE_RX` 묶음 1~5 의 종류. */
const CUE_KINDS: readonly CueKind[] = ['corp', 'biz', 'account', 'id', 'card'];

interface Cue extends Span {
  kind: CueKind;
}

function findCues(text: string): Cue[] {
  const cues: Cue[] = [];
  for (const m of text.matchAll(CUE_RX)) {
    const group = m.slice(1).findIndex((g) => g !== undefined);
    cues.push({ kind: CUE_KINDS[group]!, start: m.index, end: m.index + m[0].length });
  }
  return cues;
}

/** `span` 에 가장 가까운 단서 — 창 밖이면 null. */
function nearestCue(text: string, cues: readonly Cue[], span: Span): CueKind | null {
  let best: CueKind | null = null;
  let bestDist = Infinity;
  for (const c of cues) {
    let gap: string;
    if (c.end <= span.start) gap = text.slice(c.end, span.start);
    else if (c.start >= span.end) gap = text.slice(span.end, c.start);
    else continue;
    // 코드 포인트는 UTF-16 단위의 절반 아래로 줄지 않는다 — 먼 것은 세지 않고 거른다.
    if (gap.length > CUE_WINDOW * 2) continue;
    const dist = cpLen(gap);
    // 앞의 단서가 먼저 온다 — 거리가 같으면 앞의 것을 둔다.
    if (dist <= CUE_WINDOW && dist < bestDist) {
      best = c.kind;
      bestDist = dist;
    }
  }
  return best;
}

/** 숫자 자리 → 그 숫자의 단서(창 밖이면 null). */
type CueOf = (span: Span) => CueKind | null;

/** 늘어놓은 숫자 사이 — 빈칸 · 줄바꿈 · 쉼표 · `/` 만. */
const LIST_GAP_RX = /^[\s,/]+$/;

/**
 * 단서를 먼저 늘어놓고 숫자를 늘어놓으면("주민번호랑 계좌번호 보낼게 9001… 1002…") 뒤에서부터 짝짓는다 —
 * 마지막 단서 ↔ 마지막 숫자. 가장 가까운 것만 보면 "계좌" 가 주민번호를, "주민번호" 가 카드번호를 가린다.
 * 숫자가 더 많으면 남는 앞쪽 숫자는 첫 단서로 본다("주민번호랑 카드 두 장 9001… 4111… 5555…"). 숫자가
 * 하나거나 늘어놓은 단서가 하나뿐이면 가장 가까운 단서로 본다.
 */
function cueResolver(text: string, cues: readonly Cue[]): CueOf {
  const items = numberItems(text);
  const paired: (Span & { kind: CueKind })[] = [];
  let ci = 0;
  for (let a = 0; a < items.length; ) {
    let b = a;
    while (
      b + 1 < items.length &&
      LIST_GAP_RX.test(text.slice(items[b]!.end, items[b + 1]!.start))
    ) {
      b++;
    }
    if (b > a) {
      // 줄 바로 앞의 단서부터 거슬러 — 앞 숫자를 넘지 않고, 단서 사이가 창 안일 때만 이어진다. 제 숫자를
      // 달고 있는 단서("생년월일 900101 이고 계좌 …")는 늘어놓은 것이 아니다.
      while (ci < cues.length && cues[ci]!.end <= items[a]!.start) ci++;
      const floor = a > 0 ? items[a - 1]!.end : 0;
      const chain: Cue[] = [];
      let edge = items[a]!.start;
      for (let c = ci - 1; c >= 0; c--) {
        const cue = cues[c]!;
        const gap = text.slice(cue.end, edge);
        if (cue.start < floor || !withinWindow(gap)) break;
        if (chain.length > 0 && /[0-9]/.test(gap)) break;
        chain.unshift(cue);
        edge = cue.start;
      }
      const n = b - a + 1;
      if (chain.length >= 2) {
        for (let k = 0; k < n; k++) {
          paired.push({ ...items[a + k]!, kind: chain[Math.max(0, chain.length - n + k)]!.kind });
        }
      }
    }
    a = b + 1;
  }
  return (span) =>
    paired.find((p) => p.start <= span.start && span.end <= p.end)?.kind ??
    nearestCue(text, cues, span);
}

/** 주민 · 카드 후보 자리(겹치면 하나로) — 늘어놓은 숫자를 셀 때 쓴다. */
function numberItems(text: string): Span[] {
  const spans: Span[] = [];
  for (const m of text.matchAll(ID_NUMBER_RX)) {
    const prefix = /^[0-9]/.test(m[0]) ? 0 : 1;
    spans.push({ start: m.index + prefix, end: m.index + m[0].length });
  }
  for (const m of text.matchAll(DIGIT_RUN_RX)) {
    const groups = splitGroups(m[0], m.index);
    for (let i = 0; i < groups.length; i++) {
      const lengths: number[] = [];
      let n = 0;
      for (let j = i; j < groups.length; j++) {
        lengths.push(groups[j]!.digits.length);
        n += groups[j]!.digits.length;
        if (n > 19) break;
        if (n >= 13 && isCardShape(lengths)) {
          spans.push({ start: groups[i]!.start, end: groups[j]!.end });
        }
      }
    }
  }
  spans.sort((x, y) => x.start - y.start);
  const out: Span[] = [];
  for (const sp of spans) {
    const last = out[out.length - 1];
    if (last !== undefined && sp.start < last.end) last.end = Math.max(last.end, sp.end);
    else out.push({ ...sp });
  }
  return out;
}

function withinWindow(gap: string): boolean {
  // 코드 포인트는 UTF-16 단위의 절반 아래로 줄지 않는다 — 먼 것은 세지 않고 거른다.
  return gap.length <= CUE_WINDOW * 2 && cpLen(gap) <= CUE_WINDOW;
}

// ── 주민 · 외국인등록번호 ───────────────────────────────────────────────

const ID_NUMBER_RX = /(?:^|[^0-9])(\d{2})(\d{2})(\d{2})([-\s]?)([1-8])\d{6}(?![0-9])/g;
/** 달마다 마지막 날 — 연도를 모르니(성별 자리가 세기를 정한다) 2월은 29일까지 받는다. */
const MONTH_DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

/**
 * 앞 6자리가 있는 날짜이고 성별 자리가 1~8 이면 잡는다. 2020년 10월 이후 번호는 검증번호가 맞지 않을 수
 * 있어 검증번호는 보지 않는다(9절 ①). 끊김 없는 13자리는 그 숫자의 단서가 등록번호 쪽 말일 때만,
 * 나눈 것은 법인등록번호 옆이 아니면 잡는다. 걸린 자리는 카드번호 검사가 다시 잡지 않게 돌려준다.
 */
function findIdNumbers(text: string, cueOf: CueOf, found: Set<BuiltinFormat>): Span[] {
  const spans: Span[] = [];
  for (const m of text.matchAll(ID_NUMBER_RX)) {
    const month = Number(m[2]);
    const day = Number(m[3]);
    if (month < 1 || month > 12 || day < 1 || day > MONTH_DAYS[month - 1]!) continue;
    const prefix = /^[0-9]/.test(m[0]) ? 0 : 1;
    const span = { start: m.index + prefix, end: m.index + m[0].length };
    const cue = cueOf(span);
    if (m[4] === '' ? cue !== 'id' : cue === 'corp') continue;
    spans.push(span);
    found.add(Number(m[5]) <= 4 ? BUILTIN_FORMAT.rrn : BUILTIN_FORMAT.frn);
  }
  return spans;
}

// ── 카드번호 ────────────────────────────────────────────────────────────

/** 숫자 사이에 빈칸이나 `-` 하나까지 낀 숫자 덩어리. */
const DIGIT_RUN_RX = /[0-9](?:[ -]?[0-9])*/g;

/**
 * 13~19자리 + Luhn. 숫자 덩어리를 묶음(빈칸 · `-` 로 나뉜 조각)으로 나눠, 이어진 묶음들이 카드 모양
 * (4-4-4-4 · 4-4-4-4-3 · 아멕스 4-6-5 · 다이너스 4-6-4, 또는 단서가 `카드` 인 끊김 없는 숫자)일 때만
 * 본다. 전화번호 두 개(010-1234-5678 010-…)나 3-4-6 같은 계좌번호가 이어져 우연히 Luhn 을 지나는 걸 막는다.
 */
function hasCardNumber(text: string, cueOf: CueOf, idSpans: readonly Span[]): boolean {
  for (const m of text.matchAll(DIGIT_RUN_RX)) {
    const groups = splitGroups(m[0], m.index);
    for (let i = 0; i < groups.length; i++) {
      let digits = '';
      for (let j = i; j < groups.length; j++) {
        digits += groups[j]!.digits;
        if (digits.length > 19) break;
        if (digits.length < 13) continue;
        const window = groups.slice(i, j + 1);
        if (!isCardShape(window.map((g) => g.digits.length))) continue;
        const span = { start: window[0]!.start, end: window[window.length - 1]!.end };
        if (window.length === 1 && cueOf(span) !== 'card') continue;
        if (idSpans.some((s) => s.start < span.end && span.start < s.end)) continue;
        if (/^(\d)\1*$/.test(digits)) continue;
        if (luhnValid(digits)) return true;
      }
    }
  }
  return false;
}

interface DigitGroup extends Span {
  digits: string;
}

function splitGroups(run: string, offset: number): DigitGroup[] {
  const groups: DigitGroup[] = [];
  for (const m of run.matchAll(/[0-9]+/g)) {
    groups.push({ digits: m[0], start: offset + m.index, end: offset + m.index + m[0].length });
  }
  return groups;
}

function isCardShape(lengths: readonly number[]): boolean {
  if (lengths.length === 1) return true;
  const shape = lengths.join('-');
  if (shape === '4-6-5' || shape === '4-6-4') return true;
  const last = lengths[lengths.length - 1]!;
  return lengths.slice(0, -1).every((n) => n === 4) && last >= 1 && last <= 4;
}

export function luhnValid(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

// ── 비밀번호 · 인증번호 ─────────────────────────────────────────────────

/** 열쇠말 — `pw` · `OTP` 는 영어 낱말 안에 든 것(`pwd` 는 되고 `upward` 는 안 된다)을 빼려고 앞뒤를 본다. */
const SECRET_KEYWORD_RX = /비번|비밀번호|인증번호|공동현관|(?:^|[^A-Za-z])(?:pw|otp)(?![A-Za-z])/gi;
/** 열쇠말 뒤 이만큼(코드 포인트) 안에서 시작하는 토큰만 본다 — "인증번호 불러 줄게, 482913". */
const SECRET_WINDOW = 16;
const SECRET_TOKEN_MIN = 4;
/** 단위 — 토큰 바로 뒤에 오면 숫자가 아니라 날짜 · 돈 · 개수다("비번 2025년부터 바뀐대", "1000만원"). */
const ATTACHED_UNIT_RX = /^(?:만\s?원|천\s?원|억|년|월|일|시|분|초|원|개|명|번째|자리|살|층|호)/;
/**
 * 한 칸 띄고 오는 단위는 돈만, 그 낱말이 단위(+ 조사)로 끝날 때만 — "30000 원 냈어" 는 돈이고, "1234 원래" 는
 * 아니다. 일 · 개 · 시 · 분 · 호 는 띄어 쓰면 대개 그냥 말이다("비번 4821 일 끝나고", "12345678 개 길다").
 */
const SPACED_UNIT_RX =
  /^ (?:만\s?원|천\s?원|억|원)(?:에서|으로|까지|부터|짜리|정도|[은는이가을를도에의로씩쯤])?(?![가-힣])/;
/** 연도 모양 네 자리 뒤에 이 말이 오면 해다 — "비번 2023에 바꾼 거". */
const YEAR_TOKEN_RX = /^(?:19|20)\d{2}$/;
const YEAR_AFTER_RX = /^(?:에|부터|까지|쯤)/;
/** 글자만 있는 토큰 중 비밀번호가 아니라 그냥 말인 것 — "pw reset 하래". */
export const PASSWORD_STOPWORDS: ReadonlySet<string> = new Set([
  'again',
  'auth',
  'change',
  'changed',
  'check',
  'code',
  'email',
  'error',
  'expired',
  'forgot',
  'forget',
  'have',
  'here',
  'http',
  'https',
  'link',
  'login',
  'mail',
  'none',
  'number',
  'okay',
  'otp',
  'pass',
  'password',
  'phone',
  'please',
  'resend',
  'reset',
  'same',
  'send',
  'sent',
  'sorry',
  'test',
  'text',
  'thanks',
  'this',
  'time',
  'update',
  'verify',
  'what',
  'when',
  'wifi',
  'wrong',
]);

/**
 * 전화번호 모양 — 열쇠말 뒤에 와도 비밀번호 · 인증번호로 보지 않는다(9절 ④): "인증번호가 안 와요
 * 010-1234-5678로 보내주세요". 휴대폰(+82 포함) · 안심번호 050x · 나눔표 있는 지역번호 · 070 · 대표번호.
 * 영숫자 토큰 안의 숫자("비번 kim01012345678")는 전화번호가 아니라 비밀번호 한 덩어리라 지우지 않는다.
 * 대표번호는 실제로 쓰는 앞자리만 — "인증번호 1634-5678" 같은 4-4 코드를 지우지 않게.
 */
const PHONE_RX =
  /(^|[^0-9A-Za-z])(\+?82[-. ]?1[016789][-. ]?\d{3,4}[-. ]?\d{4}|01[016789][-. ]?\d{3,4}[-. ]?\d{4}|050\d[-. ]?\d{3,4}[-. ]?\d{4}|0\d{1,3}[-. ]\d{3,4}[-. ]\d{4}|(?:15(?:22|33|44|66|77|88|99)|16(?:00|44|61|66|68|70|88)|18(?:00|11|33|55|77|99))[-. ]\d{4})(?![0-9A-Za-z])/g;
/** 날짜 모양(2025-12-31 · 2025.12.31 · 2025. 12. 31) — "비밀번호 만료일 2025-12-31". */
const DATE_RX =
  /(^|[^0-9A-Za-z])((?:19|20)\d{2}[-./] ?(?:0?[1-9]|1[0-2])[-./] ?(?:0?[1-9]|[12]\d|3[01]))(?![0-9A-Za-z])/g;

/** 같은 길이의 빈칸으로 지운다 — 열쇠말 뒤 거리(코드 포인트)는 그대로다. */
function blankOut(_m: string, pre: string, value: string): string {
  return pre + ' '.repeat(value.length);
}

function hasSecretCode(text: string): boolean {
  const masked = text.replace(PHONE_RX, blankOut).replace(DATE_RX, blankOut);
  for (const m of masked.matchAll(SECRET_KEYWORD_RX)) {
    if (secretTokenAfter(masked.slice(m.index + m[0].length))) return true;
  }
  return false;
}

function secretTokenAfter(rest: string): boolean {
  const cps = Array.from(rest);
  let i = 0;
  while (i < cps.length && i < SECRET_WINDOW) {
    if (!isAsciiAlnum(cps[i]!)) {
      i++;
      continue;
    }
    let j = i;
    while (j < cps.length && isAsciiAlnum(cps[j]!)) j++;
    if (j - i >= SECRET_TOKEN_MIN) {
      const token = cps.slice(i, j).join('');
      const after = cps.slice(j, j + 12).join('');
      if (ATTACHED_UNIT_RX.test(after) || SPACED_UNIT_RX.test(after)) return false;
      if (YEAR_TOKEN_RX.test(token) && YEAR_AFTER_RX.test(after)) return false;
      return /[0-9]/.test(token) || !PASSWORD_STOPWORDS.has(token.toLowerCase());
    }
    i = j;
  }
  return false;
}

function isAsciiAlnum(ch: string): boolean {
  return /^[A-Za-z0-9]$/.test(ch);
}

// ── 비밀키 · 공유 링크 ──────────────────────────────────────────────────

const KEY_RXS: readonly RegExp[] = [
  /AKIA[0-9A-Z]{16}/,
  /ghp_[A-Za-z0-9]{36}/,
  /(?:^|[^A-Za-z0-9])sk-[A-Za-z0-9_-]{20,}/,
  /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/,
];

/** 링크는 열어 보지 않는다 — 공개 범위를 모르므로 안내도 "~일 수 있어요" 로 단정하지 않는다. */
const LINK_RXS: readonly RegExp[] = [
  /docs\.google\.com/i,
  /drive\.google\.com/i,
  /(?:[a-z0-9-]+\.)?notion\.site/i,
  /dropbox\.com\/s\//i,
  /1drv\.ms/i,
];
