/**
 * 방 폭파·나가기 시 K_author 캐시를 **양쪽 축 모두** 비우는지.
 *
 * 비밀 1:1 캐시 키는 `(authorId, conversationId)` 라 한 대화에 항목이 둘 있다:
 *
 *   - 내가 쓴 것   → `(self, 상대)`   ← `flushConversation(상대)` 가 잡는다
 *   - 상대가 쓴 것 → `(상대, self)`   ← `flushAuthor(상대)` 가 잡는다
 *
 * 예전에는 `flushConversation` 만 불러서 **상대의 키가 살아남았다.** 그러면 상대가 폭파
 * 뒤 새 K_author 를 발급했을 때 내 RAM 의 옛 키와 맞지 않아 새 메시지가 하나도
 * 안 들어오고, 방이 목록에 아예 생기지 않았다 (2026-08-06 실기기).
 *
 * 폭파의 의미로도 상대 키가 남는 건 틀렸다 — 지울 것을 안 지운 것이다.
 */

// jest.mock 은 babel 이 import 위로 끌어올리므로 이 import 가 위에 있어도
// 아래 stub 들이 먼저 적용된다.
import { purgeGroupRoomLocal, purgeSecretRoomLocal } from '@/features/chats/secret-room-purge';
import { useSystemNoticeStore } from '@/features/chats/system-notice-store';
import { secretDirectRoomId } from '@/features/chats/secret-direct-room-id';
import {
  __resetSecretPeerConversationsStore,
  isSecretRoomDeleted,
  useSecretPeerConversationsStore,
} from '@/features/chats/secret-peer-conversations-store';
import { mergeSecretConversations } from '@/features/chats/use-local-secret-conversations';
import { useKAuthorSessionStore } from '@/features/module/option-b/k-author-session-store';
import type { AuthorId, ConversationId } from '@/features/module/option-b/types';

const SELF = 'bobb' as AuthorId;
const PEER = 'alice' as AuthorId;
const OTHER = 'carol' as AuthorId;

// purgeSecretRoomLocal 은 DB·모듈·쿼리 캐시를 함께 건드린다. 이 테스트가 보는
// 것은 K_author 축 하나뿐이라 나머지는 전부 무해한 stub 으로 세운다.
jest.mock('@/features/chats/secret-message-store-instance', () => ({
  secretMessageStore: { clearRoom: jest.fn(async () => {}) },
}));
jest.mock('@/features/chats/secret-signal-message-store-instance', () => ({
  useSecretSignalMessageStore: {
    getState: () => ({ deleteConversation: jest.fn(async () => {}) }),
  },
}));
jest.mock('@/features/chats/secret-group-message-store-instance', () => ({
  useSecretGroupMessageStore: { getState: () => ({ deleteGroup: jest.fn(async () => {}) }) },
}));
jest.mock('@/features/media/secret-media-cache', () => ({
  useSecretMediaCache: { getState: () => ({ clearConversation: jest.fn() }) },
}));
jest.mock('@/features/module/option-b/group-kauthor-session-store', () => ({
  useGroupKAuthorSessionStore: { getState: () => ({ flushGroup: jest.fn() }) },
}));
jest.mock('@/features/module/option-b/self-secret-groups-store', () => ({
  useSelfSecretGroupsStore: { getState: () => ({ removeGroup: jest.fn() }) },
}));
jest.mock('@/features/module/option-b/secret-module-provider', () => ({
  getSecretModuleClient: () => ({ destroyKAuthor: jest.fn(async () => {}) }),
}));
jest.mock('@/features/module/option-b/group-secret-module-provider', () => ({
  getGroupSecretModuleClient: () => ({
    destroyGroupKAuthor: jest.fn(async () => {}),
    destroyGkek: jest.fn(async () => {}),
  }),
}));
jest.mock('@/lib/query-client', () => ({
  queryClient: { invalidateQueries: jest.fn() },
}));

function seed(authorId: AuthorId, conversationId: ConversationId): void {
  useKAuthorSessionStore.setState((state) => {
    const outer = new Map(state.cache);
    const inner = new Map(outer.get(authorId) ?? []);
    inner.set(conversationId, { bytes: new Uint8Array(32).fill(3), authorId, conversationId });
    outer.set(authorId, inner);
    return { cache: outer };
  });
}

const peek = (authorId: AuthorId, conversationId: ConversationId) =>
  useKAuthorSessionStore.getState().peek(authorId, conversationId);

beforeEach(() => {
  useKAuthorSessionStore.getState().flushAll();
});

describe('purgeSecretRoomLocal · K_author 축', () => {
  it('내 키와 상대 키를 **둘 다** 지운다', async () => {
    seed(SELF, PEER as unknown as ConversationId); // 내가 쓴 것
    seed(PEER, SELF as unknown as ConversationId); // 상대가 쓴 것 ← 예전엔 살아남던 쪽

    await purgeSecretRoomLocal(PEER);

    expect(peek(SELF, PEER as unknown as ConversationId)).toBeNull();
    // 이 단정이 실기기에서 깨졌던 지점이다. 상대 키가 남으면 상대가 새 키를
    // 발급했을 때 새 메시지가 통째로 안 들어온다.
    expect(peek(PEER, SELF as unknown as ConversationId)).toBeNull();
  });

  it('다른 대화의 키는 건드리지 않는다', async () => {
    seed(PEER, SELF as unknown as ConversationId);
    seed(OTHER, SELF as unknown as ConversationId);
    seed(SELF, OTHER as unknown as ConversationId);

    await purgeSecretRoomLocal(PEER);

    expect(peek(PEER, SELF as unknown as ConversationId)).toBeNull();
    expect(peek(OTHER, SELF as unknown as ConversationId)).not.toBeNull();
    expect(peek(SELF, OTHER as unknown as ConversationId)).not.toBeNull();
  });
});

/**
 * 방장 각자 생성 (task #14 · E) — 폭파/나가기/원격 blast 는 전부 이 함수로
 * 수렴하므로, 여기서 방 기록을 안 지우면 지운 방이 목록 union 때문에 **빈 행으로
 * 부활한다**.
 */
describe('purgeSecretRoomLocal · 방장 각자 생성 방 기록 (task #14)', () => {
  beforeEach(() => {
    __resetSecretPeerConversationsStore();
  });

  it('폭파/나가기 시 그 방의 기록만 지운 방 표식으로 바꾼다 — 목록 부활 방지', async () => {
    // 2026-10-20 — 통째로 지우지 않고 표식으로 남긴다. 지우면 "지웠다" 는 사실도 사라져
    // 상대의 소유권 재발신이 이 방을 빈 행으로 되살린다.
    useSecretPeerConversationsStore.setState({
      hydrated: true,
      records: {
        [PEER as unknown as string]: {
          createdBy: SELF as unknown as string,
          createdAt: 1,
          peer: PEER as unknown as string,
          revealedAt: 3,
        },
        [OTHER as unknown as string]: {
          createdBy: SELF as unknown as string,
          createdAt: 2,
          peer: OTHER as unknown as string,
        },
      },
    });

    await purgeSecretRoomLocal(PEER);

    const records = useSecretPeerConversationsStore.getState().records;
    const tomb = records[PEER as unknown as string];
    expect(isSecretRoomDeleted(tomb)).toBe(true);
    // 상대·방장은 남기고 드러남은 지운다 — 되살아나면 새 방이다.
    expect(tomb).toMatchObject({ peer: PEER, createdBy: SELF });
    expect(tomb?.revealedAt).toBeUndefined();
    expect(isSecretRoomDeleted(records[OTHER as unknown as string])).toBe(false);
    // 목록에는 지운 방 행이 없다 (이력은 같은 purge 가 지웠다).
    expect(
      mergeSecretConversations(
        [],
        [],
        records,
        SELF as unknown as string,
      ).asConversationSummaries.map((s) => s.conversation_id),
    ).toEqual([OTHER]);
  });

  it('기록 없이 이력만 있던 비밀 1:1 방(sd_)을 지워도 표식을 남긴다', async () => {
    useSecretPeerConversationsStore.setState({ hydrated: true, records: {} });
    const room = secretDirectRoomId(SELF as unknown as string, PEER as unknown as string);

    await purgeSecretRoomLocal(room);

    expect(isSecretRoomDeleted(useSecretPeerConversationsStore.getState().records[room])).toBe(
      true,
    );
  });

  it('비밀 그룹(sg_) purge 는 1:1 방 기록에 아무것도 남기지 않는다', async () => {
    useSecretPeerConversationsStore.setState({ hydrated: true, records: {} });

    await purgeSecretRoomLocal(`sg_${'c'.repeat(64)}`);

    expect(useSecretPeerConversationsStore.getState().records).toEqual({});
  });
});

/** 회귀 (2026-10-21 · 실기기): 내보내진 뒤 다시 초대되면 그 전 안내줄만 방 맨 위에 남았다. */
describe('purgeGroupRoomLocal · 안내줄', () => {
  it('그 방의 안내줄을 지운다 — 다른 방은 그대로', async () => {
    const G = `g_${'a'.repeat(64)}`;
    const OTHER_G = `g_${'b'.repeat(64)}`;
    const notice = { text: '아이폰17님이 내보내졌습니다.', ts: 1, sortTs: 1, byUserId: 'u17' };
    useSystemNoticeStore.setState({ byRoom: { [G]: [notice], [OTHER_G]: [notice] } });
    await purgeGroupRoomLocal(G);
    expect(useSystemNoticeStore.getState().byRoom[G]).toBeUndefined();
    expect(useSystemNoticeStore.getState().byRoom[OTHER_G]).toHaveLength(1);
  });
});
