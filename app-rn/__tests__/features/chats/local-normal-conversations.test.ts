/**
 * useLocalNormalConversations · pure merge · unit tests · P2-F.
 *
 * `mergeFriendsAndSummaries` 는 · React 훅 · 없이 · 순수 · 함수 · 검증 · 가능하고
 * · 이 스위트가 · 그 계약을 · 고정한다:
 *   - 이력 있는 친구 · 만 · 노출 (기본 · includeEmpty=false).
 *   - includeEmpty=true · 시 · 이력 없는 친구도 · 포함.
 *   - 정렬 · 이력 있는 것 · 먼저 · lastMessageAt DESC · 이후 · nickname ASC.
 *   - 자기 자신 · 축은 · 제외.
 *   - 친구 목록에 · 없는 · summary peer · 도 · 이력 있으면 · 포함 (친구 삭제 후 ·
 *     로컬 이력만 · 남은 케이스).
 *   - ConversationSummary 변환 · shape · 검증.
 */

import type { FriendRequest, FriendSummary } from '@/api/schemas/friends';
import { mergeFriendsAndSummaries } from '@/features/chats/use-local-normal-conversations';
import { mergeAddedPeople } from '@/features/friends/follow-model';
import type { NormalConversationSummary } from '@/features/chats/normal-message-db';

function friend(overrides: Partial<FriendSummary> = {}): FriendSummary {
  return {
    user_id: 'bob',
    username: 'bob',
    handle: '@bob',
    nickname: 'Bob',
    profile_image_url: null,
    is_favorite: false,
    is_online: false,
    ...overrides,
  };
}

function summary(overrides: Partial<NormalConversationSummary> = {}): NormalConversationSummary {
  return {
    conversationId: 'bob',
    peerUserId: 'bob',
    peerDisplayName: null,
    lastMessagePreview: 'hi',
    lastMessageAt: 1_700_000_000_000,
    unreadCount: 0,
    ...overrides,
  };
}

describe('mergeFriendsAndSummaries', () => {
  it('drops friends with no local history when includeEmpty=false (default)', () => {
    const { rows } = mergeFriendsAndSummaries(
      [
        friend({ username: 'bob', nickname: 'Bob' }),
        friend({ username: 'carol', nickname: 'Carol' }),
      ],
      [summary({ peerUserId: 'bob', lastMessageAt: 100, lastMessagePreview: 'hi' })],
      'alice',
      false,
    );
    expect(rows.map((r) => r.peerUserId)).toEqual(['bob']);
    expect(rows[0].hasHistory).toBe(true);
    expect(rows[0].unreadCount).toBe(0);
    expect(rows[0].lastMessageAt).toBe(100);
  });

  it('includes empty (no-history) friends when includeEmpty=true', () => {
    const { rows } = mergeFriendsAndSummaries(
      [
        friend({ username: 'bob', nickname: 'Bob' }),
        friend({ username: 'carol', nickname: 'Carol' }),
      ],
      [summary({ peerUserId: 'bob', lastMessageAt: 100 })],
      'alice',
      true,
    );
    expect(rows.map((r) => r.peerUserId)).toEqual(['bob', 'carol']);
    expect(rows[0].hasHistory).toBe(true);
    expect(rows[1].hasHistory).toBe(false);
    expect(rows[1].lastMessageAt).toBeNull();
    expect(rows[1].lastMessageText).toBeNull();
  });

  it('sorts history rows by lastMessageAt DESC, empty rows after by nickname ASC', () => {
    const { rows } = mergeFriendsAndSummaries(
      [
        friend({ username: 'bob', nickname: 'Bob' }),
        friend({ username: 'carol', nickname: 'Carol' }),
        friend({ username: 'dave', nickname: 'Dave' }),
      ],
      [
        summary({ peerUserId: 'bob', lastMessageAt: 100 }),
        summary({ peerUserId: 'carol', lastMessageAt: 300 }),
      ],
      'alice',
      true,
    );
    expect(rows.map((r) => r.peerUserId)).toEqual(['carol', 'bob', 'dave']);
  });

  it('excludes rows where peerUserId equals the current user (self-defense)', () => {
    const { rows } = mergeFriendsAndSummaries(
      [
        friend({ username: 'alice', nickname: 'Alice' }),
        friend({ username: 'bob', nickname: 'Bob' }),
      ],
      [
        summary({ peerUserId: 'alice', lastMessageAt: 500 }),
        summary({ peerUserId: 'bob', lastMessageAt: 100 }),
      ],
      'alice',
      true,
    );
    expect(rows.map((r) => r.peerUserId)).toEqual(['bob']);
  });

  it('keeps summary peer rows that no longer appear in the friend list (friend removed, history remains)', () => {
    const { rows } = mergeFriendsAndSummaries(
      [], // no friends anymore
      [summary({ peerUserId: 'ex-friend', lastMessageAt: 200, lastMessagePreview: 'bye' })],
      'alice',
      false,
    );
    expect(rows.map((r) => r.peerUserId)).toEqual(['ex-friend']);
    expect(rows[0].peerNickname).toBe('ex-friend');
    expect(rows[0].peerHandle).toBeNull();
    expect(rows[0].hasHistory).toBe(true);
    expect(rows[0].lastMessageText).toBe('bye');
  });

  it('produces asConversationSummaries with type=normal, peerUserId as conversation_id, and ISO last_message_at', () => {
    const { asConversationSummaries } = mergeFriendsAndSummaries(
      [friend({ username: 'bob', nickname: 'Bob' })],
      [summary({ peerUserId: 'bob', lastMessageAt: 1_700_000_000_000, unreadCount: 3 })],
      'alice',
      false,
    );
    expect(asConversationSummaries).toHaveLength(1);
    const s = asConversationSummaries[0];
    expect(s.conversation_id).toBe('bob');
    expect(s.type).toBe('normal');
    // 1:1 행 제목 = 상대 닉네임 (레거시 패리티) — username 폴백이 아니라
    // friend.nickname 이 title 로 내려가야 한다.
    expect(s.title).toBe('Bob');
    expect(s.participant_user_ids).toEqual(['alice', 'bob']);
    expect(s.unread_count).toBe(3);
    expect(s.last_message_at).toBe(new Date(1_700_000_000_000).toISOString());
    // Group-only fields should be null so toConversationRow treats it as 1:1.
    expect(s.member_count).toBeNull();
    expect(s.owner_username).toBeNull();
  });

  it('falls back to peer username as title when the peer is no longer a friend (no nickname available)', () => {
    const { asConversationSummaries } = mergeFriendsAndSummaries(
      [], // no friends anymore
      [summary({ peerUserId: 'ex-friend', lastMessageAt: 200 })],
      'alice',
      false,
    );
    expect(asConversationSummaries).toHaveLength(1);
    // peerNickname 은 username 으로 대체 수집되므로 title 도 username 과 동일 —
    // chats-model 의 participant 폴백과 같은 결과라 회귀 없음.
    expect(asConversationSummaries[0].title).toBe('ex-friend');
  });

  it('deduplicates when the same peer appears both in friends and summaries', () => {
    const { rows } = mergeFriendsAndSummaries(
      [friend({ username: 'bob', nickname: 'Bob' })],
      [
        summary({ peerUserId: 'bob', lastMessageAt: 100 }),
        // A stray extra summary shouldn't create a second row.
      ],
      'alice',
      false,
    );
    expect(rows).toHaveLength(1);
  });
});

/**
 * 한쪽으로 추가한 사람(보낸 줄의 `following`, 2026-10-27)도 친구처럼 닉네임 제목을 얻는다 —
 * 훅이 `mergeAddedPeople(friends, sent)` 를 이 병합에 넘긴다. 승인 대기(비공개 계정 요청)와 옛
 * 서버 줄(상태 없음)은 더하지 않는다 — 그 사람은 예전처럼 아이디 제목이다.
 */
describe('한쪽 추가한 사람의 이름', () => {
  function sent(username: string, nickname: string, state?: 'pending' | 'following') {
    return {
      request_id: `follow-alice-${username}`,
      username,
      handle: `${username}_h`,
      nickname,
      status: 'pending',
      ...(state !== undefined && { follow_state: state }),
    } as FriendRequest;
  }

  it('following 줄은 닉네임 제목, 승인 대기 · 옛 서버 줄은 아이디 제목', () => {
    const { rows } = mergeFriendsAndSummaries(
      mergeAddedPeople(
        [],
        [sent('dave', '데이브', 'following'), sent('erin', '에린', 'pending'), sent('fay', '페이')],
      ),
      [
        summary({ peerUserId: 'dave', lastMessageAt: 300 }),
        summary({ peerUserId: 'erin', lastMessageAt: 200 }),
        summary({ peerUserId: 'fay', lastMessageAt: 100 }),
      ],
      'alice',
      false,
    );
    expect(rows.map((r) => [r.peerUserId, r.peerNickname])).toEqual([
      ['dave', '데이브'],
      ['erin', 'erin'],
      ['fay', 'fay'],
    ]);
    expect(rows[0]?.peerHandle).toBe('dave_h');
  });
});
