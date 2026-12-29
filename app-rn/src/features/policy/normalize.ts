import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';

/**
 * 보안 파일 글자 다루기 — 규격 2절 · B200 `parse.py` / `render.py` 와 글자까지 같아야 한다.
 *
 * - 길이는 **코드 포인트**로 센다(Python `len`). JS `.length` 는 UTF-16 이라 이모지가 2로 센다.
 * - 공백은 Python `str.isspace()` 와 같은 29자다. JS `\s` · `trim()` 은 `\ufeff` 를 더 지우고
 *   `\x1c-\x1f` · `\x85` 는 못 지워, 같은 파일이 두 쪽에서 다르게 읽힌다.
 */

/** Python `str.isspace()` / `re` 의 `\s` 와 같은 글자들(정규식 문자 집합 원문). */
export const PY_WS_SOURCE =
  '[\\t\\n\\v\\f\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]';

const PY_WS_ALL = new RegExp(`${PY_WS_SOURCE}+`, 'g');

/** 위 29자를 UTF-16 코드 단위로 — 모두 BMP 라 한 단위씩 본다(`PY_WS_SOURCE` 와 같은 집합, 시험이 맞춰 본다). */
const PY_WS_UNITS: ReadonlySet<number> = new Set([
  0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x1c, 0x1d, 0x1e, 0x1f, 0x20, 0x85, 0xa0, 0x1680, 0x2000, 0x2001,
  0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a, 0x2028, 0x2029, 0x202f,
  0x205f, 0x3000,
]);

/**
 * Python `str.strip()` — 앞뒤 공백(위 29자)만 지운다. `\ufeff` 는 남긴다.
 * 두 끝에서 센다 — 정규식 `^공백+|공백+$` 는 안쪽 긴 공백에서 제곱으로 느려진다(10만 칸이면 수 초).
 */
export function pyStrip(s: string): string {
  let a = 0;
  let b = s.length;
  while (a < b && PY_WS_UNITS.has(s.charCodeAt(a))) a++;
  while (b > a && PY_WS_UNITS.has(s.charCodeAt(b - 1))) b--;
  return a === 0 && b === s.length ? s : s.slice(a, b);
}

/** 코드 포인트 수(Python `len`). */
export function cpLen(s: string): number {
  return [...s].length;
}

/** 앞 n 코드 포인트 — 이모지 같은 서로게이트 쌍을 반으로 자르지 않는다. */
export function cpSlice(s: string, n: number): string {
  return [...s].slice(0, n).join('');
}

/** 규격 2절 `norm` — NFKC → 소문자 → 모든 공백 제거. */
export function norm(s: string): string {
  return s.normalize('NFKC').toLowerCase().replace(PY_WS_ALL, '');
}

/** 줄바꿈(`\r\n` · `\r` · `\n`)을 공백 하나로 — 학습 코드 `one_line` 과 같은 순서. */
export function oneLine(s: string): string {
  return s.replace(/\r\n/g, ' ').replace(/\r/g, ' ').replace(/\n/g, ' ');
}

/** 길이가 n 코드 포인트를 넘으면 앞 n 자 + `…`(학습 코드 `clip` 과 같다). */
export function clip(s: string, n: number): string {
  return cpLen(s) > n ? `${cpSlice(s, n)}…` : s;
}

/** UTF-8 바이트 수 — 파일 크기 한도(200KB)는 바이트로 잰다. */
export function utf8Length(s: string): number {
  return utf8ToBytes(s).length;
}

/**
 * 용어 해시 함수 — `sha256(salt ‖ utf8(norm(용어)))` 16진 소문자. 정규화는 호출부가 한다.
 * 초안의 부분 문자열을 수백 번 해시하므로 솔트를 넣은 상태를 한 번 만들어 두고 복제해 쓴다.
 */
export function termHasher(salt: Uint8Array): (normalized: string) => string {
  const salted = sha256.create().update(salt);
  return (normalized) => bytesToHex(salted.clone().update(utf8ToBytes(normalized)).digest());
}

/** 솔트 지문(앞 16자) — 저장된 해시가 지금 솔트로 만든 것인지 가린다. 솔트 자체는 남기지 않는다. */
export function saltId(salt: Uint8Array): string {
  return bytesToHex(sha256(salt)).slice(0, 16);
}
