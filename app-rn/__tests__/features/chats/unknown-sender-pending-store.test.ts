/**
 * 보낸 사람 키(SKDM)를 기다리는 단톡 봉투 보류 — 다이내믹 아일랜드 표시를 잃지 않는다 (2026-10-27).
 */
import {
  clearUnknownSenderPending,
  drainUnknownSender,
  enqueueUnknownSender,
} from '@/features/chats/unknown-sender-pending-store';

const base = {
  groupId: 'g_1',
  senderId: 'bob',
  envelopeBase64: 'AAAA',
  receiptId: 'r-1',
  enqueuedAt: 1,
};

beforeEach(() => clearUnknownSenderPending());

it('보류할 때 실린 표시를 재처리 때 그대로 돌려준다', () => {
  enqueueUnknownSender({ ...base, liveActivityAlerted: true });
  expect(drainUnknownSender('g_1', 'bob').map((e) => e.liveActivityAlerted)).toEqual([true]);
});

it('같은 봉투가 표시를 달고 다시 오면 표시만 옮기고 하나로 둔다', () => {
  enqueueUnknownSender(base);
  enqueueUnknownSender({ ...base, liveActivityAlerted: true });
  const drained = drainUnknownSender('g_1', 'bob');
  expect(drained).toHaveLength(1);
  expect(drained[0]?.liveActivityAlerted).toBe(true);
});

it('표시 없이 다시 와도 이미 단 표시는 지우지 않는다', () => {
  enqueueUnknownSender({ ...base, liveActivityAlerted: true });
  enqueueUnknownSender(base);
  expect(drainUnknownSender('g_1', 'bob')[0]?.liveActivityAlerted).toBe(true);
});
