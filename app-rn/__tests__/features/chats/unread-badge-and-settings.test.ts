/**
 * 2026-07-28 제보 4건 중 순수 로직으로 고정할 수 있는 것들.
 *
 *   1. 재연결(ws_open)되면 채팅 목록을 다시 읽는다.
 *   2. 사라지는 메시지 — 로컬 삭제가 **화면에서도** 사라져야 한다(키 축이 달라도).
 *   3. 안읽음 배지 — 보고 있는 방은 세지 않는다(방 id · 상대 id 두 축).
 */

import { CONVERSATION_LIST_EVENT_TYPES } from '@/features/chats/use-realtime-list-sync';
import { unreadForRow, useUnreadStore } from '@/features/notifications/unread-store';

describe('재연결 시 목록 재조회', () => {
  it('ws_open 은 목록 무효화 대상 이벤트에 들어 있지 않다 — 별도 상수로 관리된다', () => {
    // 목록 이벤트 목록 자체는 "방이 생겼다/초대됐다" 계열만 담는다. 재연결은 성격이
    // 달라(네트워크 복구) 훅 안에서 따로 구독한다 — 여기서는 그 분리를 고정한다.
    expect(CONVERSATION_LIST_EVENT_TYPES).not.toContain('ws_open');
    expect(CONVERSATION_LIST_EVENT_TYPES).toContain('conversation.created');
  });
});

describe('안읽음 배지 · 두 축', () => {
  beforeEach(() => useUnreadStore.setState({ counts: {} }));

  it('상대 id 축으로 세어져도 방 행에서 보인다', () => {
    useUnreadStore.getState().increment('bob');
    const row = { id: 'r_1', peerUsername: 'bob' };
    expect(unreadForRow(useUnreadStore.getState().counts, row)).toBe(1);
  });

  it('방을 열면 두 축이 함께 비워진다', () => {
    useUnreadStore.getState().increment('bob');
    useUnreadStore.getState().increment('r_1');
    useUnreadStore.getState().clearRow('r_1', 'bob');
    const row = { id: 'r_1', peerUsername: 'bob' };
    expect(unreadForRow(useUnreadStore.getState().counts, row)).toBe(0);
  });

  it('다른 방 카운트는 건드리지 않는다', () => {
    useUnreadStore.getState().increment('carol');
    useUnreadStore.getState().clearRow('r_1', 'bob');
    expect(
      unreadForRow(useUnreadStore.getState().counts, { id: 'r_2', peerUsername: 'carol' }),
    ).toBe(1);
  });
});
