/**
 * useLocalSecretConversations · pure merge (task #14 · B2/C2).
 *
 * `mergeSecretConversations` 가 고정하는 계약:
 *   - **owner 채움 (C2)** — owner_username 은 방 기록의 `createdBy`(=그 방을 실제로
 *     만든 쪽)다. 내가 만든 방만 👑 "내가 방장" 이고, 상대가 만든 방은 상대
 *     username 이 실려 "상대가 방장" 으로 갈린다. 기록이 없어 생성자를 모르면
 *     null — "모르면 침묵" 규율.
 *   - **방 기록 union (B2)** — 이력(summary) 없는 방도 noteStarted 기록만으로
 *     행이 생긴다. 제목은 friends 닉네임, 없으면 peerId. lastMessageAt 이 없어
 *     createdAt 을 정렬 폴백으로 싣는다.
 *   - 이미 이력 행이 있는 peer 는 중복 생성하지 않는다 (dedup).
 */

import type { FriendSummary } from '@/api/schemas/friends';
import type { NormalConversationSummary } from '@/features/chats/normal-message-db';
import type { SecretPeerConversationRecord } from '@/features/chats/secret-peer-conversations-store';
import { mergeSecretConversations } from '@/features/chats/use-local-secret-conversations';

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

/**
 * 방 기록 맵 — 키는 **방 id**, 상대는 레코드의 `peer` 다 (방 축 · 3단계).
 * 이번 단계에서는 두 값이 같은 peerUserId 라 키에서 채워 넣는다.
 */
function records(
  map: Record<string, Partial<SecretPeerConversationRecord>>,
): Record<string, SecretPeerConversationRecord> {
  return Object.fromEntries(
    Object.entries(map).map(([roomId, over]) => [
      roomId,
      { createdBy: 'alice', createdAt: 1_700_000_100_000, peer: roomId, ...over },
    ]),
  );
}

describe('mergeSecretConversations · owner 채움 (C2)', () => {
  it('이력 파생 행에 type=secret · owner=기록의 createdBy(내가 만든 방)를 채운다', () => {
    const { asConversationSummaries } = mergeSecretConversations(
      [friend()],
      [summary()],
      records({ bob: { createdBy: 'alice' } }),
      'alice',
    );
    expect(asConversationSummaries).toHaveLength(1);
    expect(asConversationSummaries[0].type).toBe('secret');
    // secretOwnerRole(owner='alice', me='alice')=MINE → 👑 내가 방장.
    expect(asConversationSummaries[0].owner_username).toBe('alice');
  });

  it('⛔ 회귀: 상대가 만든 방의 이력 행은 owner=상대 — 내가 방장으로 표시되지 않는다', () => {
    // 이전 구현은 여기서 currentUserId 를 무조건 덮어써 test2 화면에도
    // "👑 내가 방장" 이 떴다. owner 는 방을 만든 쪽(bob) 이어야 한다.
    const { asConversationSummaries } = mergeSecretConversations(
      [friend()],
      [summary()],
      records({ bob: { createdBy: 'bob' } }),
      'alice',
    );
    expect(asConversationSummaries).toHaveLength(1);
    expect(asConversationSummaries[0].owner_username).toBe('bob');
    expect(asConversationSummaries[0].owner_username).not.toBe('alice');
  });

  it('방 기록이 없는 이력 행은 owner=null — 생성자를 추론하지 않는다', () => {
    // 기능 배포 이전 대화 · hydrate 실패 · tombstone 경합으로 이력만 남은 방.
    // "가장 오래된 메시지의 발신자" 로 추론하면 틀린다(상대 방에서 내가 먼저
    // 보낼 수 있다) — 모르면 침묵.
    const { asConversationSummaries } = mergeSecretConversations(
      [friend()],
      [summary()],
      {},
      'alice',
    );
    expect(asConversationSummaries).toHaveLength(1);
    expect(asConversationSummaries[0].owner_username).toBeNull();
  });

  it('로그인 사용자를 모르면 owner 는 null — 배지를 잘못 켜지 않는다', () => {
    // 뷰의 배지 조건은 owner 유무뿐이고 mine/peer 는 isOwnedByMe 로 갈리는데,
    // me 가 비면 secretOwnerRole 이 null→false 다. owner 만 실으면 내가 만든
    // 방인데도 "👑 상대가 방장" 이 그려진다.
    const { asConversationSummaries } = mergeSecretConversations(
      [friend()],
      [summary()],
      records({ bob: {} }),
      '',
    );
    for (const s of asConversationSummaries) {
      expect(s.owner_username).toBeNull();
    }
  });
});

describe('mergeSecretConversations · 상대가 만든 방은 첫 메시지 전에는 안 뜬다 (2026-10-14)', () => {
  it('상대가 열기만 하고 아직 메시지가 없는 방은 내 목록에 없다', () => {
    const { rows, asConversationSummaries } = mergeSecretConversations(
      [],
      [],
      records({ carol: { createdBy: 'carol' } }),
      'alice',
    );
    expect(asConversationSummaries).toHaveLength(0);
    expect(rows).toHaveLength(0);
  });

  it('첫 메시지가 오면(이력) 바로 뜬다', () => {
    const { asConversationSummaries } = mergeSecretConversations(
      [],
      [summary({ conversationId: 'carol', peerUserId: 'carol' })],
      records({ carol: { createdBy: 'carol' } }),
      'alice',
    );
    expect(asConversationSummaries.map((s) => s.conversation_id)).toEqual(['carol']);
  });

  it('한 번 드러난 방은 메시지가 다 사라져도 계속 뜬다', () => {
    const { asConversationSummaries } = mergeSecretConversations(
      [],
      [],
      records({ carol: { createdBy: 'carol', revealedAt: 1_700_000_200_000 } }),
      'alice',
    );
    expect(asConversationSummaries.map((s) => s.conversation_id)).toEqual(['carol']);
  });

  it('내가 만든 방은 메시지가 없어도 지금처럼 뜬다', () => {
    const { asConversationSummaries } = mergeSecretConversations(
      [],
      [],
      records({ carol: { createdBy: 'alice' } }),
      'alice',
    );
    expect(asConversationSummaries.map((s) => s.conversation_id)).toEqual(['carol']);
  });

  it('방장 비교는 대소문자를 가리지 않는다', () => {
    const { asConversationSummaries } = mergeSecretConversations(
      [],
      [],
      records({ carol: { createdBy: 'Alice' } }),
      'alice',
    );
    expect(asConversationSummaries).toHaveLength(1);
  });
});

describe('mergeSecretConversations · 방 기록 union (B2)', () => {
  it('이력 없는 방도 noteStarted 기록만으로 행이 생긴다 (제목=친구 닉네임)', () => {
    // 내가 아닌 생성자의 방은 한 번이라도 드러났어야(`revealedAt`) 목록에 남는다
    // (아래 "첫 메시지 전에는" 블록). 여기서는 owner 를 그대로 싣는지만 본다.
    const { rows, asConversationSummaries } = mergeSecretConversations(
      [friend({ username: 'carol', user_id: 'carol', nickname: 'Carol' })],
      [], // 이력 없음
      records({ carol: { createdBy: 'me', revealedAt: 1_700_000_200_000 } }),
      'alice',
    );

    expect(asConversationSummaries).toHaveLength(1);
    const s = asConversationSummaries[0];
    expect(s.conversation_id).toBe('carol');
    expect(s.type).toBe('secret');
    expect(s.title).toBe('Carol');
    // owner 는 기록된 생성자를 그대로 싣는다 — 현재 사용자로 바꿔치지 않는다.
    expect(s.owner_username).toBe('me');
    expect(s.participant_user_ids).toEqual(['alice', 'carol']);
    expect(s.last_message_preview).toBeNull();

    const row = rows.find((r) => r.peerUserId === 'carol');
    expect(row?.hasHistory).toBe(false);
  });

  it('내가 만든 방(createdBy=self) union 행 → owner=나', () => {
    const { asConversationSummaries } = mergeSecretConversations(
      [],
      [],
      records({ carol: { createdBy: 'alice' } }),
      'alice',
    );
    expect(asConversationSummaries[0].owner_username).toBe('alice');
  });

  it('⛔ 회귀: 상대가 만든 방(createdBy=peer) union 행 → owner=상대', () => {
    // D2 시작 신호 · A1 첫 메시지 폴백이 기록한 방. 내 화면에서 "내가 방장" 이
    // 뜨면 안 된다 (test2 가 test1 의 방을 자기 방으로 표시하던 버그).
    const { asConversationSummaries } = mergeSecretConversations(
      [],
      [],
      // 이력은 없지만 한 번 드러났던 방 — 목록에 남아 있는 상대 소유 방.
      records({ carol: { createdBy: 'carol', revealedAt: 1_700_000_200_000 } }),
      'alice',
    );
    expect(asConversationSummaries[0].owner_username).toBe('carol');
    expect(asConversationSummaries[0].owner_username).not.toBe('alice');
  });

  it('친구 목록에 없는 peer 는 peerId 를 제목으로 쓴다', () => {
    const { asConversationSummaries } = mergeSecretConversations(
      [],
      [],
      records({ stranger: {} }),
      'alice',
    );
    expect(asConversationSummaries[0].title).toBe('stranger');
  });

  it('이력 없는 방은 createdAt 을 정렬 폴백(last_message_at)으로 싣는다', () => {
    const createdAt = 1_700_000_100_000;
    const { asConversationSummaries } = mergeSecretConversations(
      [],
      [],
      records({ carol: { createdAt } }),
      'alice',
    );
    // 안 실으면 병합 정렬(lastMessageAt DESC)에서 항상 맨 끝으로 가라앉는다.
    expect(asConversationSummaries[0].last_message_at).toBe(new Date(createdAt).toISOString());
  });

  it('createdAt 이 망가진 기록은 last_message_at 없이도 행은 만든다', () => {
    const { asConversationSummaries } = mergeSecretConversations(
      [],
      [],
      records({ carol: { createdAt: 0 } }),
      'alice',
    );
    expect(asConversationSummaries).toHaveLength(1);
    expect(asConversationSummaries[0].last_message_at).toBeNull();
  });

  it('이미 이력 행이 있는 peer 는 중복 행을 만들지 않는다 (dedup)', () => {
    const { asConversationSummaries } = mergeSecretConversations(
      [friend()],
      [summary({ peerUserId: 'bob' })],
      records({ bob: {} }),
      'alice',
    );
    expect(asConversationSummaries).toHaveLength(1);
    // 이력 행이 이긴다 — 프리뷰·시각은 실제 대화에서 온다.
    expect(asConversationSummaries[0].last_message_at).toBe(
      new Date(1_700_000_000_000).toISOString(),
    );
    // 이력 행이 이겨도 owner 는 같은 기록에서 온다 (record.createdBy='alice').
    expect(asConversationSummaries[0].owner_username).toBe('alice');
  });

  it('dedup 된 이력 행의 owner 도 기록의 createdBy 를 따른다 (상대 방)', () => {
    const { asConversationSummaries } = mergeSecretConversations(
      [friend()],
      [summary({ peerUserId: 'bob' })],
      records({ bob: { createdBy: 'bob' } }),
      'alice',
    );
    expect(asConversationSummaries).toHaveLength(1);
    expect(asConversationSummaries[0].owner_username).toBe('bob');
  });

  it('자기 자신 축의 기록은 제외한다 (방어)', () => {
    const { asConversationSummaries } = mergeSecretConversations(
      [],
      [],
      records({ alice: {} }),
      'alice',
    );
    expect(asConversationSummaries).toHaveLength(0);
  });

  it('이력 행 + 기록 행이 섞여도 각각 한 번씩만 나온다', () => {
    const { asConversationSummaries } = mergeSecretConversations(
      [friend(), friend({ username: 'carol', user_id: 'carol', nickname: 'Carol' })],
      [summary({ peerUserId: 'bob' })],
      records({ bob: {}, carol: {} }),
      'alice',
    );
    expect(asConversationSummaries.map((s) => s.conversation_id).sort()).toEqual(['bob', 'carol']);
  });
});

/**
 * 2026-10-20 — 지운 방(표식)은 기록만으로 행을 세우지 않는다. 예전엔 지운 내 방이 상대의
 * 재발신으로 기록이 다시 생기며 새 메시지 없이 👑 빈 행으로 돌아왔다. 상대가 지운 뒤에 새
 * 메시지를 보내면 그 이력이 행을 세운다 — 옛 이력은 지울 때 이미 없어졌다.
 */
describe('mergeSecretConversations · 지운 방 표식 (2026-10-20)', () => {
  it('내가 만든 방이어도 지운 방이면 행이 없다 — 빈 👑 행 부활 방지', () => {
    const { rows, asConversationSummaries } = mergeSecretConversations(
      [friend()],
      [],
      records({ bob: { createdBy: 'alice', deletedAt: 1_700_000_200_000 } }),
      'alice',
    );
    expect(rows).toHaveLength(0);
    expect(asConversationSummaries).toHaveLength(0);
  });

  it('한 번 드러났던 상대 방도 지운 뒤에는 행이 없다', () => {
    const { asConversationSummaries } = mergeSecretConversations(
      [],
      [],
      records({ carol: { createdBy: 'carol', deletedAt: 1_700_000_200_000 } }),
      'alice',
    );
    expect(asConversationSummaries).toHaveLength(0);
  });

  it('상대를 모르는 표식(기록 없이 지운 방)도 행을 만들지 않는다', () => {
    const { asConversationSummaries } = mergeSecretConversations(
      [],
      [],
      { bob: { createdBy: '', createdAt: 1, peer: '', deletedAt: 2 } },
      'alice',
    );
    expect(asConversationSummaries).toHaveLength(0);
  });

  it('지운 뒤 상대가 새 메시지를 보내면 그 메시지 하나로 행이 선다', () => {
    const { rows, asConversationSummaries } = mergeSecretConversations(
      [friend()],
      [summary({ lastMessagePreview: '다시 안녕', lastMessageAt: 1_700_000_300_000 })],
      records({ bob: { createdBy: 'alice', deletedAt: 1_700_000_200_000 } }),
      'alice',
    );
    expect(asConversationSummaries).toHaveLength(1);
    expect(asConversationSummaries[0].last_message_preview).toBe('다시 안녕');
    expect(rows[0]?.hasHistory).toBe(true);
  });
});
