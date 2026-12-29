/**
 * 채팅방 상단 고정 — 정렬 규칙과 토글.
 *
 * ⚠️ 회귀 방어: 고정 그룹 안에서는 **새 메시지가 와도 순서가 바뀌면 안 된다**.
 * 사용자가 직접 정한 자리라서, 최근 활동 순으로 같이 섞이면 "고정" 이라는 말과
 * 어긋난다(고정했는데 아래로 밀리는 경험).
 */

import { sortChatRowsWithPins } from '@/features/chats/chats-selectors';
import { chatRowKey, type ChatRow } from '@/features/chats/chats-model';
import { usePinnedConversationsStore } from '@/features/chats/pinned-conversations-store';

function row(id: string, lastMessageAt: string | null): ChatRow {
  return {
    id,
    // 고정 매칭 축 — 프로덕션과 같은 파생(`chatRowKey`)으로 채운다.
    rowKey: chatRowKey({ id, isSecret: false, isSecretGroup: false, isGroup: false }),
    title: id,
    preview: '',
    timeLabel: '',
    lastMessageAt,
    unreadCount: 0,
    isGroup: false,
    isSecret: false,
    isSecretGroup: false,
    memberCount: null,
    peerUsername: null,
    ownerUsername: null,
    isOwnedByMe: false,
  } as ChatRow;
}

describe('sortChatRowsWithPins', () => {
  const older = row('a', '2026-07-01T00:00:00Z');
  const newer = row('b', '2026-07-27T00:00:00Z');
  const newest = row('c', '2026-07-27T12:00:00Z');

  it('고정이 없으면 기존 최근순 그대로다', () => {
    const sorted = sortChatRowsWithPins([older, newest, newer], {});
    expect(sorted.map((r) => r.id)).toEqual(['c', 'b', 'a']);
  });

  it('고정된 방은 최근 메시지와 무관하게 위로 온다', () => {
    const sorted = sortChatRowsWithPins([older, newest, newer], { 'normal:a': 0 });
    expect(sorted.map((r) => r.id)).toEqual(['a', 'c', 'b']);
  });

  it('나중에 고정한 방이 고정 그룹의 맨 위', () => {
    const sorted = sortChatRowsWithPins([older, newest, newer], { 'normal:a': 0, 'normal:b': 1 });
    expect(sorted.map((r) => r.id)).toEqual(['b', 'a', 'c']);
  });

  it('고정 그룹은 새 메시지로 순서가 흔들리지 않는다', () => {
    const pinned = { 'normal:a': 0, 'normal:b': 1 };
    const before = sortChatRowsWithPins([older, newer, newest], pinned).map((r) => r.id);
    // a 방에 새 메시지가 도착해 최신이 되어도 고정 그룹 순서는 그대로여야 한다.
    const bumped = { ...older, lastMessageAt: '2026-07-27T23:00:00Z' } as ChatRow;
    const after = sortChatRowsWithPins([bumped, newer, newest], pinned).map((r) => r.id);
    expect(after).toEqual(before);
  });
});

describe('usePinnedConversationsStore', () => {
  beforeEach(() => {
    usePinnedConversationsStore.setState({ pinned: {}, hydrated: true });
  });

  it('토글하면 고정되고 다시 토글하면 풀린다', () => {
    const { toggle } = usePinnedConversationsStore.getState();
    toggle('r_1');
    expect(usePinnedConversationsStore.getState().isPinned('r_1')).toBe(true);
    toggle('r_1');
    expect(usePinnedConversationsStore.getState().isPinned('r_1')).toBe(false);
  });

  it('나중에 고정한 방이 더 큰 순서값을 받는다', () => {
    const { toggle } = usePinnedConversationsStore.getState();
    toggle('r_1');
    toggle('r_2');
    const { pinned } = usePinnedConversationsStore.getState();
    expect(pinned['r_2']).toBeGreaterThan(pinned['r_1'] as number);
  });

  it('고정을 풀었다 다시 걸면 맨 위로 온다', () => {
    const { toggle } = usePinnedConversationsStore.getState();
    toggle('r_1');
    toggle('r_2');
    toggle('r_1'); // 해제
    toggle('r_1'); // 재고정
    const { pinned } = usePinnedConversationsStore.getState();
    expect(pinned['r_1']).toBeGreaterThan(pinned['r_2'] as number);
  });
});
