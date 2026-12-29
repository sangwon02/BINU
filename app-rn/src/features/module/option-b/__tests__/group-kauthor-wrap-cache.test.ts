/**
 * P2-E · group-kauthor-wrap-cache · Alice 로컬 wrap 캐시 · unit tests.
 *
 * Alice 앱이 · SEAL 결과 wrap 을 · 로컬 RAM 캐시 (zustand · 비영속) · 재접속
 * 참여자 · O(1) 서빙. flushAll · clearGroup · setWrap 시 · 기존 buffer zeroize
 * · 검증.
 */

import {
  useGroupKAuthorWrapCacheStore,
  type CachedGroupKAuthorWrap,
} from '@/features/module/option-b/group-kauthor-wrap-cache';

beforeEach(() => {
  useGroupKAuthorWrapCacheStore.getState().flushAll();
});

afterEach(() => {
  useGroupKAuthorWrapCacheStore.getState().flushAll();
});

describe('useGroupKAuthorWrapCacheStore · setWrap + getWrap', () => {
  it('1. 저장 후 · getWrap · 원본 buffer 반환 · updatedMs 포함', () => {
    const wrap = new Uint8Array(60).fill(0xaa);
    const sig = new Uint8Array(64).fill(0xbb);

    useGroupKAuthorWrapCacheStore.getState().setWrap('sg_1', wrap, sig);
    const got = useGroupKAuthorWrapCacheStore.getState().getWrap('sg_1');

    expect(got).not.toBeNull();
    const nonNull = got as CachedGroupKAuthorWrap;
    expect(nonNull.wrap).toBe(wrap);
    expect(nonNull.signature).toBe(sig);
    expect(nonNull.updatedMs).toBeGreaterThan(0);
  });

  it('2. 없는 · groupId · null', () => {
    expect(useGroupKAuthorWrapCacheStore.getState().getWrap('nope')).toBeNull();
  });

  it('3. 같은 · groupId · 재저장 · 옛 buffer · zeroize · 새 buffer 로 교체', () => {
    const oldWrap = new Uint8Array(60).fill(0x11);
    const oldSig = new Uint8Array(64).fill(0x22);
    useGroupKAuthorWrapCacheStore.getState().setWrap('sg_2', oldWrap, oldSig);

    const newWrap = new Uint8Array(60).fill(0x33);
    const newSig = new Uint8Array(64).fill(0x44);
    useGroupKAuthorWrapCacheStore.getState().setWrap('sg_2', newWrap, newSig);

    // 옛 buffer · 32B zeroize.
    expect(oldWrap.every((b) => b === 0)).toBe(true);
    expect(oldSig.every((b) => b === 0)).toBe(true);

    // 새 buffer · 그대로.
    const got = useGroupKAuthorWrapCacheStore.getState().getWrap('sg_2');
    expect(got?.wrap).toBe(newWrap);
    expect(got?.signature).toBe(newSig);
  });
});

describe('useGroupKAuthorWrapCacheStore · clearGroup', () => {
  it('4. 특정 · groupId · 삭제 · zeroize', () => {
    const wrap = new Uint8Array(60).fill(0x55);
    const sig = new Uint8Array(64).fill(0x66);
    useGroupKAuthorWrapCacheStore.getState().setWrap('sg_3', wrap, sig);

    useGroupKAuthorWrapCacheStore.getState().clearGroup('sg_3');

    expect(useGroupKAuthorWrapCacheStore.getState().getWrap('sg_3')).toBeNull();
    expect(wrap.every((b) => b === 0)).toBe(true);
    expect(sig.every((b) => b === 0)).toBe(true);
  });

  it('5. 없는 · groupId · clearGroup · no-op · 다른 항목 안 건드림', () => {
    const wrap = new Uint8Array(60).fill(0x77);
    const sig = new Uint8Array(64).fill(0x88);
    useGroupKAuthorWrapCacheStore.getState().setWrap('sg_4', wrap, sig);

    useGroupKAuthorWrapCacheStore.getState().clearGroup('nope');

    // sg_4 는 · 그대로.
    const got = useGroupKAuthorWrapCacheStore.getState().getWrap('sg_4');
    expect(got).not.toBeNull();
    expect(got?.wrap).toBe(wrap);
  });
});

describe('useGroupKAuthorWrapCacheStore · flushAll', () => {
  it('6. 여러 그룹 · 저장 · flushAll · 모두 zeroize · 캐시 비움', () => {
    const w1 = new Uint8Array(60).fill(0x91);
    const s1 = new Uint8Array(64).fill(0x92);
    const w2 = new Uint8Array(60).fill(0x93);
    const s2 = new Uint8Array(64).fill(0x94);
    const w3 = new Uint8Array(60).fill(0x95);
    const s3 = new Uint8Array(64).fill(0x96);

    useGroupKAuthorWrapCacheStore.getState().setWrap('sg_a', w1, s1);
    useGroupKAuthorWrapCacheStore.getState().setWrap('sg_b', w2, s2);
    useGroupKAuthorWrapCacheStore.getState().setWrap('sg_c', w3, s3);

    useGroupKAuthorWrapCacheStore.getState().flushAll();

    expect(useGroupKAuthorWrapCacheStore.getState().cache.size).toBe(0);
    expect(w1.every((b) => b === 0)).toBe(true);
    expect(s1.every((b) => b === 0)).toBe(true);
    expect(w2.every((b) => b === 0)).toBe(true);
    expect(s2.every((b) => b === 0)).toBe(true);
    expect(w3.every((b) => b === 0)).toBe(true);
    expect(s3.every((b) => b === 0)).toBe(true);
  });
});
