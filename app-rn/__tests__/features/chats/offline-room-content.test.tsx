/**
 * 오프라인에서 **방 안 대화**까지 보여야 한다.
 *
 * 2026-07-28 제보: 목록은 저장본으로 뜨는데 방에 들어가면 텅 비었다. 원인은 목록이
 * 아니라 **상대(peer) 해석**이었다 — 일반 1:1 스레드는 상대 username 을 대화 목록에서
 * 찾는데, 그 조회가 **서버 응답만** 보고 있었다. 오프라인이면 서버 목록이 없으니
 * `peerUserId === ''` 가 되고, 파이프라인 훅이 통째로 noop 으로 떨어져 로컬 DB 에
 * 저장된 대화까지 하나도 안 나왔다(에뮬 로그: `hook noop · peerUserId: ''`).
 *
 * 그래서 목록을 쓰는 곳은 전부 캐시 폴백이 포함된 `useConversationList` 를 쓴다.
 */

import { renderHook } from '@testing-library/react-native';

const mockServer = {
  data: undefined as unknown,
  isError: false,
  fetchStatus: 'idle' as string,
  isLoading: false,
  refetch: jest.fn(),
};
const mockCached = { data: undefined as unknown };

jest.mock('@tanstack/react-query', () => ({
  useQuery: (opts: { queryKey: unknown[] }) =>
    (opts.queryKey as string[])[1] === 'persisted' ? mockCached : mockServer,
}));

jest.mock('@/features/chats/conversations-cache-store', () => ({
  conversationsCacheStore: { loadAll: async () => [] },
  persistConversationsSnapshot: jest.fn(),
}));

import { useConversationList } from '@/api/hooks/useConversations';

const ROOM = {
  conversation_id: 'r_1',
  type: 'direct',
  participant_user_ids: ['alice', 'bob'],
  unread_count: 0,
};

beforeEach(() => {
  mockServer.data = undefined;
  mockServer.isError = false;
  mockServer.fetchStatus = 'idle';
  mockCached.data = undefined;
});

describe('채팅 목록 소스 · 오프라인 폴백', () => {
  it('서버 목록이 없으면 저장된 목록을 쓴다 — 방 화면이 상대를 찾을 수 있도록', async () => {
    mockServer.isError = true;
    mockCached.data = [ROOM];

    const { result } = await renderHook(() => useConversationList());

    expect(result.current.list).toHaveLength(1);
    // 스레드가 이 목록에서 상대를 뽑는다. 비어 있으면 파이프라인이 noop 이 된다.
    const peer = result.current.list[0].participant_user_ids?.find((u) => u !== 'alice');
    expect(peer).toBe('bob');
    expect(result.current.offline).toBe(true);
  });

  it('서버 목록이 있으면 그쪽이 이긴다(SoT)', async () => {
    mockServer.data = [{ ...ROOM, participant_user_ids: ['alice', 'carol'] }];
    mockCached.data = [ROOM];

    const { result } = await renderHook(() => useConversationList());

    expect(result.current.list[0].participant_user_ids).toEqual(['alice', 'carol']);
    expect(result.current.offline).toBe(false);
  });

  it('React Query 가 오프라인으로 멈춰 세운 경우(paused)도 오프라인으로 본다', async () => {
    mockServer.fetchStatus = 'paused';
    mockCached.data = [ROOM];

    const { result } = await renderHook(() => useConversationList());

    expect(result.current.offline).toBe(true);
    expect(result.current.list).toHaveLength(1);
  });

  it('둘 다 없으면 빈 목록 — 호출부가 undefined 를 다루지 않아도 되게', async () => {
    const { result } = await renderHook(() => useConversationList());
    expect(result.current.list).toEqual([]);
  });
});
