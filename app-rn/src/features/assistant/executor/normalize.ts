/**
 * 근거 비교용 정규화 — NFKC 뒤 공백 · 문장부호 · 기호만 뺀다(학습 쪽 `agent/state.py` `norm`).
 *
 * 모델이 슬롯을 원문에서 글자 그대로 옮겼는지 볼 때 쓴다. 띄어쓰기 · 전각/반각 · 문장부호 차이만 봐주고,
 * ‘낼’ → ‘내일’ 처럼 뜻만 같은 고쳐 쓰기는 봐주지 않는다(그건 실행기가 버린다).
 *
 * 공백은 JS `\s` 가 아니라 Python `str.isspace()` 와 같은 집합이다 — JS 는 U+FEFF 를 공백으로 보고 U+0085 ·
 * U+001C–001F 를 공백으로 보지 않아, 그대로 쓰면 같은 근거를 Python 과 다르게 판정한다. 소스에 보이지 않는
 * 글자가 섞이지 않게 코드포인트 숫자로 적는다.
 */
const PY_SPACE = new Set<number>([
  0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x1c, 0x1d, 0x1e, 0x1f, 0x20, 0x85, 0xa0, 0x1680, 0x2000, 0x2001,
  0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a, 0x2028, 0x2029, 0x202f,
  0x205f, 0x3000,
]);
const PUNCT_OR_SYMBOL = /[\p{P}\p{S}]/u;
const LINE_BREAK = /[\n\r\u0085\u2028\u2029]/;

export function norm(text: string): string {
  let out = '';
  for (const ch of text.normalize('NFKC')) {
    if (!PY_SPACE.has(ch.codePointAt(0) ?? 0) && !PUNCT_OR_SYMBOL.test(ch)) out += ch;
  }
  return out;
}

/**
 * 값을 원문에 적힌 글자로 — `source` 에서 `norm` 이 `value` 와 같은 구간을 찾아 그 글자 그대로 돌려준다. 모델은
 * 원문의 ‘을지로3가’ 를 ‘을지로 3 가’ 처럼 띄어 쓰곤 하는데, 화면에는 원문대로 보여 주려고 쓴다. 깔끔히 맞는 구간이
 * 없으면 값을 그대로 돌려준다.
 *
 * 값이 원문에 글자 그대로 있으면 값이 곧 답이다 — 구간은 `norm` 이 남기는 글자로 경계를 잡아서 ‘스타벅스(강남점)’ 의
 * 닫는 괄호를 잃는다. 값이 그대로 없어도 값 끝의 괄호 같은 글자가 원문에도 붙어 있으면 구간에 넣는다(`withEdges`).
 * 줄바꿈이 낀 구간은 쓰지 않는다 — 카드 · 일정 장소는 한 줄이다.
 *
 * NFKC 는 글자 수를 바꾼다(‘㎏’ → ‘kg’) — 문자열 전체를 정규화하면 위치가 원문과 어긋나므로 코드포인트마다
 * 정규화해 위치를 잇는다. 그렇게 찾은 구간이 글자 가운데서 잘렸거나 앞뒤 글자와 합쳐지는 꼴이면 마지막 `norm`
 * 비교에서 걸러진다.
 */
export function sourceSpan(source: string, value: string): string {
  const target = norm(value);
  if (target === '') return value;
  if (source.includes(value)) return value;
  let flat = '';
  /** `flat` 의 UTF-16 칸마다 그 칸을 낸 원문 코드포인트의 시작 · 끝. */
  const starts: number[] = [];
  const ends: number[] = [];
  let at = 0;
  for (const ch of source) {
    const part = norm(ch);
    flat += part;
    for (let i = 0; i < part.length; i += 1) {
      starts.push(at);
      ends.push(at + ch.length);
    }
    at += ch.length;
  }
  for (let hit = flat.indexOf(target); hit >= 0; hit = flat.indexOf(target, hit + 1)) {
    const start = starts[hit];
    const end = ends[hit + target.length - 1];
    const slice = source.slice(start, end);
    if (norm(slice) === target && !LINE_BREAK.test(slice)) {
      return withEdges(source, value, start, end);
    }
  }
  return value;
}

/** 값의 앞뒤에서 `norm` 이 지운 글자(괄호 등)가 원문의 구간 바로 옆에도 있으면 구간을 그만큼 넓힌다. */
function withEdges(source: string, value: string, start: number, end: number): string {
  const chars = [...value];
  let first = 0;
  while (first < chars.length && norm(chars[first]) === '') first += 1;
  let last = chars.length - 1;
  while (last >= 0 && norm(chars[last]) === '') last -= 1;
  const lead = chars.slice(0, first).join('').trim();
  const trail = chars
    .slice(last + 1)
    .join('')
    .trim();
  const from = source.slice(0, start).endsWith(lead) ? start - lead.length : start;
  const to = source.startsWith(trail, end) ? end + trail.length : end;
  return source.slice(from, to);
}
