import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';

import { sha256Impl } from '@/crypto/sha256-impl';

import { termHasher } from '../normalize';
import { compilePolicyRegex } from '../regex-check';
import type { CompiledPattern, CompiledTermSet, PolicySection } from '../types';

/**
 * 보안 파일 용어 · 형식 찾기 — 규격 2 · 3절.
 *
 * 용어는 해시만 들고 있으므로, 정규화한 초안에서 등록된 길이의 부분 문자열만 해시해 맞춰 본다. 어디서
 * 걸렸는지는 되돌리지 않는다(안내는 항목 이름만 쓴다).
 */

/** 해시 묶음 → Set. 정책이 바뀌면 새 객체라 저절로 다시 만든다. */
const hashSets = new WeakMap<CompiledTermSet, ReadonlySet<string>>();
/** 솔트마다 솔트를 넣어 둔 해시 함수 하나 — 초안마다 다시 만들지 않는다. */
const hashers = new WeakMap<Uint8Array, (normalized: string) => string>();

export function matchesAnyTerm(
  normalizedDraft: string,
  set: CompiledTermSet,
  salt: Uint8Array,
): boolean {
  if (set.hashes.length === 0 || set.lengths.length === 0 || normalizedDraft === '') return false;
  const cps = Array.from(normalizedDraft);
  const hashes = hashSetOf(set);
  const hash = hasherOf(salt);
  for (const length of set.lengths) {
    if (length > cps.length) continue;
    // 같은 부분 문자열은 한 번만 해시한다 — "ㅋㅋㅋㅋ" 같은 반복 글에서 해시 수가 크게 준다.
    const tried = new Set<string>();
    for (let i = 0; i + length <= cps.length; i++) {
      const sub = cps.slice(i, i + length).join('');
      if (tried.has(sub)) continue;
      tried.add(sub);
      if (hashes.has(hash(sub))) return true;
    }
  }
  return false;
}

/** 이 구역 형식 중 초안(정규화 전 원문)에 걸리는 것. 정규식이 안 열리면(다른 엔진 · 손상) 건너뛴다. */
export function matchingPatterns(
  draft: string,
  patterns: readonly CompiledPattern[],
  section: PolicySection,
): CompiledPattern[] {
  const out: CompiledPattern[] = [];
  for (const pattern of patterns) {
    if (pattern.section !== section) continue;
    const rx = regexOf(pattern.regex);
    if (rx === null) continue;
    try {
      if (rx.test(draft)) out.push(pattern);
    } catch {
      // 돌리다 던지면(스택 넘침 등) 그 형식만 건너뛴다 — 보내기를 막지 않는다.
    }
  }
  return out;
}

const regexCache = new Map<string, RegExp | null>();

function regexOf(source: string): RegExp | null {
  const cached = regexCache.get(source);
  if (cached !== undefined) return cached;
  let rx: RegExp | null;
  try {
    rx = compilePolicyRegex(source);
  } catch {
    rx = null;
  }
  regexCache.set(source, rx);
  return rx;
}

function hashSetOf(set: CompiledTermSet): ReadonlySet<string> {
  const cached = hashSets.get(set);
  if (cached !== undefined) return cached;
  const made = new Set(set.hashes);
  hashSets.set(set, made);
  return made;
}

function hasherOf(salt: Uint8Array): (normalized: string) => string {
  const cached = hashers.get(salt);
  if (cached !== undefined) return cached;
  const made = draftTermHasher(salt);
  hashers.set(salt, made);
  return made;
}

/**
 * 초안 쪽 해시 — 저장된 해시(`termHasher`)와 같은 `sha256(salt ‖ utf8(말))`. 초안 하나에 수백~수천 번 돌고
 * SEND 때는 JS 스레드에서 바로 돌므로, 기기에 네이티브 SHA-256 이 있으면 그쪽을 쓴다(`sha256-impl` 이 같은
 * 바이트인지 스스로 검증한 뒤에만 고른다). 없으면 순수 JS `termHasher`.
 */
export function draftTermHasher(
  salt: Uint8Array,
  impl: { readonly name: string; hash(data: Uint8Array): Uint8Array } = sha256Impl,
): (normalized: string) => string {
  if (impl.name !== 'native') return termHasher(salt);
  const prefix = salt.slice();
  return (normalized) => {
    const body = utf8ToBytes(normalized);
    const buf = new Uint8Array(prefix.length + body.length);
    buf.set(prefix);
    buf.set(body, prefix.length);
    return bytesToHex(impl.hash(buf));
  };
}
