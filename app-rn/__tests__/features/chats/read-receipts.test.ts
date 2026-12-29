/**
 * 카카오식 "안읽은 인원 수" — 읽음 커서 → 메시지별 남은 인원.
 *
 * ⚠️ 회귀 방어 두 가지:
 *   1. 커서는 **단조 증가**여야 한다. 늦게 도착한 옛 신호가 커서를 되돌리면, 이미
 *      읽힌 메시지가 다시 안읽음으로 되살아난다.
 *   2. 발신자 자신의 커서는 세지 않는다. 내가 내 메시지를 읽은 것으로 세면 1:1 에서
 *      숫자가 보내자마자 0 이 되어 아무 의미가 없어진다.
 */

import { unreadReadersFor, useReadReceiptStore } from '@/features/chats/read-receipt-store';

const ROOM = 'r_1';

beforeEach(() => {
  useReadReceiptStore.setState({ cursors: {} });
});

describe('unreadReadersFor', () => {
  it('아무도 안 읽었으면 예상 인원 그대로', () => {
    expect(
      unreadReadersFor({
        cursors: undefined,
        messageTs: 100,
        senderId: 'alice',
        expectedReaders: 1,
      }),
    ).toBe(1);
  });

  it('커서가 메시지 시각 이상이면 읽은 것으로 센다', () => {
    expect(
      unreadReadersFor({
        cursors: { bob: 100 },
        messageTs: 100,
        senderId: 'alice',
        expectedReaders: 1,
      }),
    ).toBe(0);
  });

  it('커서가 메시지보다 이전이면 아직 안 읽은 것', () => {
    expect(
      unreadReadersFor({
        cursors: { bob: 99 },
        messageTs: 100,
        senderId: 'alice',
        expectedReaders: 1,
      }),
    ).toBe(1);
  });

  it('단톡은 읽은 사람 수만큼 하나씩 내려간다', () => {
    const base = { messageTs: 100, senderId: 'alice', expectedReaders: 3 };
    expect(unreadReadersFor({ ...base, cursors: {} })).toBe(3);
    expect(unreadReadersFor({ ...base, cursors: { bob: 100 } })).toBe(2);
    expect(unreadReadersFor({ ...base, cursors: { bob: 100, carol: 120 } })).toBe(1);
    expect(unreadReadersFor({ ...base, cursors: { bob: 100, carol: 120, dave: 100 } })).toBe(0);
  });

  it('발신자 자신의 커서는 세지 않는다', () => {
    expect(
      unreadReadersFor({
        cursors: { alice: 999 },
        messageTs: 100,
        senderId: 'alice',
        expectedReaders: 1,
      }),
    ).toBe(1);
  });

  it('대소문자가 달라도 발신자 본인은 제외된다', () => {
    expect(
      unreadReadersFor({
        cursors: { alice: 999 },
        messageTs: 100,
        senderId: 'ALICE',
        expectedReaders: 1,
      }),
    ).toBe(1);
  });

  it('음수로 내려가지 않는다', () => {
    expect(
      unreadReadersFor({
        cursors: { bob: 100, carol: 100 },
        messageTs: 100,
        senderId: 'alice',
        expectedReaders: 1,
      }),
    ).toBe(0);
  });
});

describe('useReadReceiptStore', () => {
  it('커서를 전진시킨다', () => {
    useReadReceiptStore.getState().noteRead(ROOM, 'bob', 100);
    expect(useReadReceiptStore.getState().cursors[ROOM]?.bob).toBe(100);
  });

  it('늦게 도착한 옛 커서는 무시한다 (되돌리면 읽은 게 안읽음으로 되살아난다)', () => {
    const { noteRead } = useReadReceiptStore.getState();
    noteRead(ROOM, 'bob', 200);
    noteRead(ROOM, 'bob', 100);
    expect(useReadReceiptStore.getState().cursors[ROOM]?.bob).toBe(200);
  });

  it('reader 는 대소문자 구분 없이 한 사람으로 본다', () => {
    const { noteRead } = useReadReceiptStore.getState();
    noteRead(ROOM, 'Bob', 100);
    noteRead(ROOM, 'bob', 200);
    expect(Object.keys(useReadReceiptStore.getState().cursors[ROOM] ?? {})).toEqual(['bob']);
  });

  it('방을 떠나면 그 방 커서만 버린다', () => {
    const { noteRead, clearRoom } = useReadReceiptStore.getState();
    noteRead(ROOM, 'bob', 100);
    noteRead('r_2', 'carol', 100);
    clearRoom(ROOM);
    expect(useReadReceiptStore.getState().cursors[ROOM]).toBeUndefined();
    expect(useReadReceiptStore.getState().cursors['r_2']?.carol).toBe(100);
  });
});
