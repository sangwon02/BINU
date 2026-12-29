/**
 * ct-double-pending-store · Phase D · in-memory 큐 동작 · enqueue/drain/size/clear
 */

import {
  createInMemoryCtDoublePendingStore,
  getCtDoublePendingStore,
  resetCtDoublePendingStore,
  type CtDoublePendingEntry,
} from '@/features/module/option-b/ct-double-pending-store';

function makeEntry(authorId: string, receiptId: string, byte = 0xaa): CtDoublePendingEntry {
  return {
    authorId,
    ctDouble: new Uint8Array([byte, byte, byte]),
    receiptId,
    enqueuedAt: 1_700_000_000_000,
  };
}

describe('ct-double-pending-store · Phase D', () => {
  test('enqueue + drainByAuthor · 왕복', () => {
    const store = createInMemoryCtDoublePendingStore();
    const e = makeEntry('alice', 'r1');
    store.enqueue(e);
    expect(store.sizeByAuthor('alice')).toBe(1);
    expect(store.size()).toBe(1);
    const drained = store.drainByAuthor('alice');
    expect(drained).toHaveLength(1);
    expect(drained[0]).toEqual(e);
    expect(store.sizeByAuthor('alice')).toBe(0);
  });

  test('drainByAuthor · 없는 authorId · 빈 배열', () => {
    const store = createInMemoryCtDoublePendingStore();
    expect(store.drainByAuthor('nobody')).toEqual([]);
  });

  test('여러 작성자 · 격리 · drain 한 사람만 · 다른 사람 유지', () => {
    const store = createInMemoryCtDoublePendingStore();
    store.enqueue(makeEntry('alice', 'r1'));
    store.enqueue(makeEntry('alice', 'r2'));
    store.enqueue(makeEntry('bob', 'r3'));
    expect(store.size()).toBe(3);
    const aliceDrained = store.drainByAuthor('alice');
    expect(aliceDrained).toHaveLength(2);
    expect(store.sizeByAuthor('bob')).toBe(1);
    expect(store.size()).toBe(1);
  });

  test('같은 작성자 · 여러 프레임 · FIFO 순서 유지', () => {
    const store = createInMemoryCtDoublePendingStore();
    store.enqueue(makeEntry('alice', 'r1', 0x01));
    store.enqueue(makeEntry('alice', 'r2', 0x02));
    store.enqueue(makeEntry('alice', 'r3', 0x03));
    const drained = store.drainByAuthor('alice');
    expect(drained.map((e) => e.receiptId)).toEqual(['r1', 'r2', 'r3']);
    expect(drained.map((e) => e.ctDouble[0])).toEqual([0x01, 0x02, 0x03]);
  });

  test('clear · 전량 삭제', () => {
    const store = createInMemoryCtDoublePendingStore();
    store.enqueue(makeEntry('alice', 'r1'));
    store.enqueue(makeEntry('bob', 'r2'));
    store.clear();
    expect(store.size()).toBe(0);
    expect(store.drainByAuthor('alice')).toEqual([]);
  });

  test('싱글톤 · getCtDoublePendingStore · resetCtDoublePendingStore', () => {
    const s1 = getCtDoublePendingStore();
    s1.enqueue(makeEntry('alice', 'r1'));
    const s1again = getCtDoublePendingStore();
    expect(s1again.size()).toBe(1);
    resetCtDoublePendingStore();
    const s2 = getCtDoublePendingStore();
    expect(s2.size()).toBe(0);
    expect(s2).not.toBe(s1);
  });
});
