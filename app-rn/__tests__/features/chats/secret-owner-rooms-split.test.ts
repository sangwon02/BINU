/**
 * 비밀 1:1 **방장별 방 분리** · 6단계 회귀 방어 (2026-08-10).
 *
 * "각자가 방을 만들 때 방장이 따로여야 한다" 가 이 스위트가 지키는 사용자 요구다.
 * 같은 상대와 방이 둘 존재하고, 목록에 각각 뜨며, 독립적으로 대화·폭파된다.
 *
 * 여기서 보는 것은 **값이 실제로 갈리는가** 뿐이다 — 개별 경로(시작 신호 · 카드 탭 ·
 * 수신 라우팅)는 각자의 스위트가 이미 못으로 박고 있다.
 *
 *   1. 목록 — 같은 상대의 두 방이 **둘 다** 뜨고 방장 배지가 각각 옳다.
 *   2. 폭파 권한 — 내 방만 폭파 · 상대 방은 나가기만.
 *   3. K_author 축 — 한 방을 폭파해도 **다른 방 키는 남는다.**
 */

import { canBlastConversation } from '@/features/chats/secret-blast';
import { secretDirectRoomId } from '@/features/chats/secret-direct-room-id';
import {
  resolveDestructiveActions,
  DESTRUCTIVE_KIND,
} from '@/features/chats/secret-destructive-model';
import { mergeSecretConversations } from '@/features/chats/use-local-secret-conversations';
import { useKAuthorSessionStore } from '@/features/module/option-b/k-author-session-store';
import type { AuthorId, ConversationId } from '@/features/module/option-b/types';
import type { SecretPeerConversationRecord } from '@/features/chats/secret-peer-conversations-store';
import type { NormalConversationSummary } from '@/features/chats/normal-message-db';
import type { FriendSummary } from '@/api/schemas/friends';

const ME = 'bobb';
const PEER = 'alice';
/** 내가 방장인 방 — 내가 프로필에서 [비밀채팅하기] 를 눌러 만든 방. */
const MY_ROOM = secretDirectRoomId(ME, PEER);
/** 상대가 방장인 방 — 상대가 자기 쪽에서 시작한 별개의 방. */
const PEER_ROOM = secretDirectRoomId(PEER, ME);

const friend = (username: string, nickname: string): FriendSummary =>
  ({ user_id: username, username, nickname, handle: null, is_online: false }) as FriendSummary;

const record = (peer: string, createdBy: string, createdAt = 1): SecretPeerConversationRecord => ({
  peer,
  createdBy,
  createdAt,
});

describe('방 id 자체가 (방장, 상대) 쌍이다', () => {
  it('같은 두 사람이라도 방장이 다르면 다른 방이다', () => {
    expect(MY_ROOM).not.toBe(PEER_ROOM);
    // 결정적 — 재시작해도 "없으면 만든다" 가 저절로 멱등이 된다.
    expect(secretDirectRoomId(ME, PEER)).toBe(MY_ROOM);
  });

  it('대소문자·공백은 같은 방으로 정규화된다 (동일성 판정과 축을 맞춘다)', () => {
    expect(secretDirectRoomId(' BOBB ', 'Alice')).toBe(MY_ROOM);
  });
});

describe('채팅 목록 — 같은 상대의 두 방이 둘 다 뜬다', () => {
  it('방 기록만 있어도(이력 없음) 두 행이 서고 방장이 각각 옳다', () => {
    // 상대 방은 한 번 드러났던 방이어야 이력 없이 남는다 (2026-10-14 · 첫 메시지 전에는
    // 상대 목록에 안 뜬다). 여기서는 두 방이 갈려 서고 방장이 옳은지만 본다.
    const merged = mergeSecretConversations(
      [friend(PEER, '앨리스')],
      [],
      {
        [MY_ROOM]: record(PEER, ME, 200),
        [PEER_ROOM]: { ...record(PEER, PEER, 100), revealedAt: 150 },
      },
      ME,
    );

    const rows = merged.asConversationSummaries;
    expect(rows.map((r) => r.conversation_id).sort()).toEqual([MY_ROOM, PEER_ROOM].sort());
    // 제목은 두 방이 같다(상대 닉네임) — 목록에서 갈리는 유일한 단서가 방장이다.
    expect(rows.every((r) => r.title === '앨리스')).toBe(true);
    expect(rows.find((r) => r.conversation_id === MY_ROOM)?.owner_username).toBe(ME);
    expect(rows.find((r) => r.conversation_id === PEER_ROOM)?.owner_username).toBe(PEER);
  });

  it('방장은 **방 id 도출이 정본** — 기록이 반대여도 도출이 이긴다', () => {
    // 통지 유실·옛 추정으로 레코드가 틀어져 있어도 배지는 흔들리지 않는다.
    // (이게 두 기기 표시가 어긋나던 결함을 구조적으로 없앤 지점이다.)
    const merged = mergeSecretConversations(
      [friend(PEER, '앨리스')],
      [],
      { [MY_ROOM]: record(PEER, PEER) },
      ME,
    );
    expect(merged.asConversationSummaries[0]?.owner_username).toBe(ME);
  });

  it('이력이 있는 두 방도 각각 한 행으로 남는다 (peer 축으로 접히지 않는다)', () => {
    const summaries: NormalConversationSummary[] = [
      {
        conversationId: MY_ROOM,
        peerUserId: PEER,
        peerDisplayName: null,
        lastMessagePreview: '내 방 마지막',
        lastMessageAt: 2_000,
        unreadCount: 0,
      },
      {
        conversationId: PEER_ROOM,
        peerUserId: PEER,
        peerDisplayName: null,
        lastMessagePreview: '상대 방 마지막',
        lastMessageAt: 1_000,
        unreadCount: 3,
      },
    ];

    const merged = mergeSecretConversations([friend(PEER, '앨리스')], summaries, {}, ME);
    expect(merged.asConversationSummaries).toHaveLength(2);
    // 두 방의 미리보기가 섞이지 않는다 — 저장 축이 방 id 라서다.
    expect(merged.asConversationSummaries[0]?.last_message_preview).toBe('내 방 마지막');
    expect(merged.asConversationSummaries[1]?.unread_count).toBe(3);
  });

  it('로그인 사용자를 모르면 배지를 그리지 않는다 (모르면 침묵)', () => {
    const merged = mergeSecretConversations([], [], { [MY_ROOM]: record(PEER, ME) }, '');
    expect(merged.asConversationSummaries[0]?.owner_username).toBeNull();
  });
});

describe('폭파 권한 — 방장만', () => {
  it('내가 방장인 방은 폭파할 수 있다', async () => {
    await expect(canBlastConversation(MY_ROOM, { selfUserId: ME, peerUserId: PEER })).resolves.toBe(
      true,
    );
  });

  it('상대가 방장인 방은 나가기만 가능하다', async () => {
    await expect(
      canBlastConversation(PEER_ROOM, { selfUserId: ME, peerUserId: PEER }),
    ).resolves.toBe(false);
  });

  it('상대를 모르면 도출이 안 되므로 false (모르면 침묵)', async () => {
    await expect(canBlastConversation(MY_ROOM, { selfUserId: ME })).resolves.toBe(false);
  });

  it('손님에게는 나가기만 그려진다 — 모델은 그대로 값만 바뀐다', () => {
    const guest = resolveDestructiveActions({ isSecret: true, canBlast: false });
    expect(guest.map((a) => a.kind)).toEqual([DESTRUCTIVE_KIND.leave]);
    const owner = resolveDestructiveActions({ isSecret: true, canBlast: true });
    expect(owner.map((a) => a.kind)).toEqual([DESTRUCTIVE_KIND.leave, DESTRUCTIVE_KIND.blast]);
  });
});

describe('K_author 축 — 한 방 폭파가 다른 방을 죽이지 않는다', () => {
  const bytes = (fill: number): Uint8Array => new Uint8Array(32).fill(fill);

  beforeEach(() => {
    useKAuthorSessionStore.getState().flushAll();
  });

  it('flushConversation(방) 은 그 방의 자기·상대 키만 지운다', () => {
    const store = useKAuthorSessionStore.getState();
    // 두 방 각각에 "내 것"과 "상대 것" 을 채운다 — 방 축이라 네 항목이 독립이다.
    const seed = (room: string, myFill: number, peerFill: number): void => {
      useKAuthorSessionStore.setState((s) => {
        const next = new Map(s.cache);
        for (const [author, fill] of [
          [ME, myFill],
          [PEER, peerFill],
        ] as const) {
          const inner = new Map(next.get(author as AuthorId) ?? []);
          inner.set(room as ConversationId, {
            authorId: author as AuthorId,
            conversationId: room as ConversationId,
            bytes: bytes(fill),
          });
          next.set(author as AuthorId, inner);
        }
        return { cache: next };
      });
    };
    seed(MY_ROOM, 0x11, 0x22);
    seed(PEER_ROOM, 0x33, 0x44);

    store.flushConversation(MY_ROOM as ConversationId);

    const after = useKAuthorSessionStore.getState();
    // 폭파한 방 — 양쪽 작성자 키가 모두 사라진다.
    expect(after.peek(ME as AuthorId, MY_ROOM as ConversationId)).toBeNull();
    expect(after.peek(PEER as AuthorId, MY_ROOM as ConversationId)).toBeNull();
    // ⭐ 같은 상대의 **다른 방**은 그대로다. 여기가 무너지면 한 방을 폭파하는 순간
    //    상대와의 다른 대화까지 통째로 잠긴다.
    expect(after.peek(ME as AuthorId, PEER_ROOM as ConversationId)?.bytes).toEqual(bytes(0x33));
    expect(after.peek(PEER as AuthorId, PEER_ROOM as ConversationId)?.bytes).toEqual(bytes(0x44));
  });
});
