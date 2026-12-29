import { chatRowKey, type ChatRow } from '@/features/chats/chats-model';
import { onlineConversationIds } from '@/features/chats/online-presence';

/**
 * 목록 행 온라인 점(presence dot) 소스 고정.
 *
 * `ChatsHomeView.onlineConversationIds` 는 리디자인 때 스타일만 들어오고 호출부가
 * 없어 죽은 prop 이었다 — 이제 chats.tsx 가 친구 목록 `is_online`(친구 탭·프로필
 * QA#5 와 같은 축)을 이 함수로 conversation id 집합에 투영해 넘긴다. 뷰는
 * `online.has(item.id)`(bare id 축)로 읽으므로 여기서도 같은 축을 고정한다.
 */

function row(partial: Partial<ChatRow> & Pick<ChatRow, 'id'>): ChatRow {
  const base = {
    isSecret: false,
    isSecretGroup: false,
    isGroup: false,
    ...partial,
  };
  return {
    title: partial.id,
    preview: '',
    timeLabel: '',
    unreadCount: 0,
    memberCount: null,
    lastMessageAt: null,
    peerUsername: null,
    ownerUsername: null,
    isOwnedByMe: false,
    rowKey: chatRowKey(base),
    ...base,
  };
}

const friend = (username: string, isOnline: boolean) => ({ username, is_online: isOnline });

describe('onlineConversationIds', () => {
  it('collects bare conversation ids of 1:1 rows whose peer is online', () => {
    const rows = [
      row({ id: 'alice', peerUsername: 'alice' }),
      row({ id: 'bob', peerUsername: 'bob' }),
    ];
    const ids = onlineConversationIds(rows, [friend('alice', true), friend('bob', false)]);
    expect(ids.has('alice')).toBe(true);
    expect(ids.has('bob')).toBe(false);
  });

  it('covers secret 1:1 rows too — both room kinds share the peer-username id', () => {
    // 일반/비밀 1:1 은 같은 상대면 conversation id 를 공유한다(chats-model rowKey
    // 주석). 뷰는 행마다 has(item.id) 라 한 원소로 두 행 모두 점이 켜진다.
    const rows = [
      row({ id: 'alice', peerUsername: 'alice' }),
      row({ id: 'alice', isSecret: true, peerUsername: 'alice' }),
    ];
    const ids = onlineConversationIds(rows, [friend('alice', true)]);
    expect(ids).toEqual(new Set(['alice']));
  });

  it('never marks group rows, even if a group id collided with an online username', () => {
    const rows = [
      row({ id: 'alice', isGroup: true, memberCount: 3 }),
      row({ id: 'sg_alice', isSecretGroup: true, memberCount: 3 }),
    ];
    expect(
      onlineConversationIds(rows, [friend('alice', true), friend('sg_alice', true)]).size,
    ).toBe(0);
  });

  it('empty while friends are unknown (loading) or nobody is online', () => {
    const rows = [row({ id: 'alice', peerUsername: 'alice' })];
    expect(onlineConversationIds(rows, undefined).size).toBe(0);
    expect(onlineConversationIds(rows, []).size).toBe(0);
    expect(onlineConversationIds(rows, [friend('alice', false)]).size).toBe(0);
  });

  it('ignores rows without a peerUsername (no title/nickname fallback)', () => {
    // title 은 닉네임이라 username 축이 아니다 — peerUsername 이 없으면 점을 찍지
    // 않는 것이 오탐(다른 사람의 온라인)을 찍는 것보다 낫다.
    const rows = [row({ id: 'alice', peerUsername: null, title: 'alice' })];
    expect(onlineConversationIds(rows, [friend('alice', true)]).size).toBe(0);
  });
});
