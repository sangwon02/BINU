/**
 * 용어 해시 찾기 · 형식 찾기(규격 2 · 3절) — 지어낸 용어 · 솔트만 쓴다.
 */
import { sha256 } from '@noble/hashes/sha2.js';

import {
  draftTermHasher,
  matchesAnyTerm,
  matchingPatterns,
} from '@/features/policy/check/term-match';
import { cpLen, norm, termHasher } from '@/features/policy/normalize';
import type { CompiledPattern, CompiledTermSet } from '@/features/policy/types';

// 기기의 네이티브 SHA-256 자리(quick-crypto)를 Node crypto 로 채운다 — 저장된 해시(@noble)와 다른 구현으로
// 찾아도 같은 값인지 함께 본다. jest 의 @noble 은 변환을 거쳐 순수 V8 보다 열 배 넘게 느려 속도 시험에 맞지 않다.
jest.mock('@/crypto/sha256-impl', () => {
  const { createHash } = jest.requireActual<typeof import('node:crypto')>('node:crypto');
  const impl = {
    name: 'native',
    hash: (data: Uint8Array) => new Uint8Array(createHash('sha256').update(data).digest()),
  };
  return { sha256Impl: impl, jsSha256: impl };
});

const SALT = new Uint8Array(16).map((_, i) => i + 7);

function termSet(terms: readonly string[], salt: Uint8Array = SALT): CompiledTermSet {
  const hash = termHasher(salt);
  const normalized = terms.map(norm);
  return {
    hashes: [...new Set(normalized.map(hash))].sort(),
    lengths: [...new Set(normalized.map(cpLen))].sort((a, b) => a - b),
  };
}

describe('matchesAnyTerm', () => {
  const set = termSet(['블루문', '프로젝트K']);

  it('정규화한 초안 안에 있으면 걸린다', () => {
    expect(matchesAnyTerm(norm('이번 블루문 일정 어때'), set, SALT)).toBe(true);
  });

  it('NFKC · 대소문자 · 공백(전각 포함)이 달라도 같다', () => {
    expect(matchesAnyTerm(norm('프로젝트 Ｋ 다음 주'), set, SALT)).toBe(true);
    expect(matchesAnyTerm(norm(`프로젝트${String.fromCodePoint(0x3000)}k`), set, SALT)).toBe(true);
    expect(matchesAnyTerm(norm('블 루\t문'), set, SALT)).toBe(true);
  });

  it('없으면 · 길이가 다른 부분 문자열이면 걸리지 않는다', () => {
    expect(matchesAnyTerm(norm('블루베리 먹자'), set, SALT)).toBe(false);
    // '블루' 는 등록 길이(3 · 5)가 아니다.
    expect(matchesAnyTerm(norm('블루'), termSet(['블루문']), SALT)).toBe(false);
  });

  it('솔트가 다르면 걸리지 않는다', () => {
    const other = new Uint8Array(16).fill(1);
    expect(matchesAnyTerm(norm('블루문'), set, other)).toBe(false);
  });

  it('두 글자 용어(AI 확인)와 세 글자 용어(바로 경고)를 각자 찾는다', () => {
    const check = termSet(['합병']);
    const now = termSet(['블루문']);
    expect(matchesAnyTerm(norm('합병 얘기 들었어?'), check, SALT)).toBe(true);
    expect(matchesAnyTerm(norm('합병 얘기 들었어?'), now, SALT)).toBe(false);
  });

  it('빈 묶음 · 빈 초안은 해시하지 않는다', () => {
    expect(matchesAnyTerm('', set, SALT)).toBe(false);
    expect(matchesAnyTerm('아무말', { hashes: [], lengths: [] }, SALT)).toBe(false);
  });

  it('2,000자 초안 × 길이 5개도 빠르다', () => {
    const big = termSet([
      '가나다',
      '라마바사',
      '아자차카타',
      '하나둘셋넷다섯',
      '열한글자짜리용어임',
    ]);
    expect(big.lengths).toHaveLength(5);
    // 겹치는 부분 문자열이 없게(모두 다른 글자) — 해시를 줄이는 지름길 없이 잰다.
    const draft = Array.from({ length: 2000 }, (_, i) => String.fromCodePoint(0xac00 + i)).join('');
    // 첫 실행(JIT 예열)은 빼고, 세 번 중 가장 빠른 것으로 잰다 — 다른 시험이 같이 돌며 CPU 를 나눠 쓴다.
    matchesAnyTerm(norm('가나다라마바사아자차카타파하'), big, SALT);
    const normalized = norm(draft);
    let best = Infinity;
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      expect(matchesAnyTerm(normalized, big, SALT)).toBe(false);
      best = Math.min(best, performance.now() - t0);
    }
    expect(best).toBeLessThan(500);
  });
});

describe('draftTermHasher', () => {
  it('네이티브 SHA-256 이 있으면 그쪽으로 — 저장된 해시와 같은 값', () => {
    const native = { name: 'native', hash: jest.fn((data: Uint8Array) => sha256(data)) };
    const hash = draftTermHasher(SALT, native);
    expect(hash('블루문')).toBe(termHasher(SALT)('블루문'));
    expect(hash('프로젝트k')).toBe(termHasher(SALT)('프로젝트k'));
    expect(native.hash).toHaveBeenCalledTimes(2);
  });

  it('없으면 순수 JS', () => {
    const js = { name: 'js', hash: jest.fn((data: Uint8Array) => sha256(data)) };
    expect(draftTermHasher(SALT, js)('블루문')).toBe(termHasher(SALT)('블루문'));
    expect(js.hash).not.toHaveBeenCalled();
  });
});

describe('matchingPatterns', () => {
  const patterns: CompiledPattern[] = [
    { section: 'now', name: '사번', regex: 'EMP-\\d{5}' },
    { section: 'check', name: '견적번호', regex: 'Q\\d{6}' },
    { section: 'now', name: '깨진 형식', regex: '(' },
  ];

  it('구역별로, 정규화 전 원문에 돌린다', () => {
    expect(matchingPatterns('사번 EMP-12345 이야', patterns, 'now').map((p) => p.name)).toEqual([
      '사번',
    ]);
    // 원문에 돌리므로 대소문자 · 공백을 바꾸지 않는다.
    expect(matchingPatterns('사번 emp-12345', patterns, 'now')).toEqual([]);
    expect(matchingPatterns('견적 Q123456 보내', patterns, 'check').map((p) => p.name)).toEqual([
      '견적번호',
    ]);
    expect(matchingPatterns('견적 Q123456 보내', patterns, 'now')).toEqual([]);
  });

  it('열리지 않는 정규식은 건너뛴다', () => {
    expect(() => matchingPatterns('(', patterns, 'now')).not.toThrow();
  });
});
