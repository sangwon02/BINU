/**
 * 상대가 앱을 강제종료하면 그 사람의 비밀 메시지를 바로 가린다.
 *
 * 강제종료는 작성자 앱이 `author_offline` 을 보낼 틈이 없어서, 예전엔 생존 증명 침묵(90초)
 * 뒤에야 잠겼다. 서버가 친구들에게 보내는 `presence_change(offline)` 로 모듈을 뗐을 때와
 * 같은 잠금을 바로 돌린다. 잠그는 쪽으로만 쓰고, 그 사람의 키가 없으면 아무것도 안 한다.
 */

import { act, renderHook } from '@testing-library/react-native';

import type { KAuthorFrameHandler, KAuthorOutboundFrame } from '@/api/ws/kauthor-relay-socket';
import { useSecretGroupMessageStore } from '@/features/chats/secret-group-message-store-instance';
import { useSecretSignalMessageStore } from '@/features/chats/secret-signal-message-store-instance';
import { useGroupKAuthorSessionStore } from '@/features/module/option-b/group-kauthor-session-store';
import { useKAuthorSessionStore } from '@/features/module/option-b/k-author-session-store';
import {
  KAuthorRelayDispatcher,
  kauthorRelayDispatcher,
  type KAuthorRelaySocketLike,
} from '@/features/module/option-b/kauthor-relay-dispatcher';
import {
  offlinePeerFromPresence,
  useOfflinePeerSecretLock,
} from '@/features/module/option-b/offline-peer-secret-lock';

const mockHandlers = new Map<string, Set<(event: unknown) => void>>();
const mockSent: unknown[] = [];
let mockConnected = false;

jest.mock('@/api/ws/socket-client', () => ({
  chatSocket: {
    get connected() {
      return mockConnected;
    },
    send: (frame: unknown) => {
      mockSent.push(frame);
    },
    onType: (type: string, handler: (event: unknown) => void) => {
      const set = mockHandlers.get(type) ?? new Set();
      set.add(handler);
      mockHandlers.set(type, set);
      return () => set.delete(handler);
    },
  },
}));

function emit(type: string, event: unknown = { type }) {
  for (const handler of mockHandlers.get(type) ?? []) handler(event);
}

const SELF = 'bobb';
const ALICE = 'alice';
const CAROL = 'carol';
const GROUP = `sg_${'a'.repeat(64)}`;

class FakeSocket implements KAuthorRelaySocketLike {
  connect(): boolean {
    return true;
  }
  send(_frame: KAuthorOutboundFrame): boolean {
    return true;
  }
  onFrame(_handler: KAuthorFrameHandler): () => void {
    return () => {};
  }
}

function seedDirect(authorId: string, conversationId: string) {
  useKAuthorSessionStore.setState((state) => {
    const outer = new Map(state.cache);
    const inner = new Map(outer.get(authorId) ?? []);
    inner.set(conversationId, { bytes: new Uint8Array(32).fill(9), authorId, conversationId });
    outer.set(authorId, inner);
    return { cache: outer };
  });
}

function seedGroup(groupId: string, authorId: string) {
  useGroupKAuthorSessionStore.setState((state) => {
    const outer = new Map(state.cache);
    const inner = new Map(outer.get(groupId) ?? []);
    inner.set(authorId, { groupId, authorId, bytes: new Uint8Array(32).fill(7) } as never);
    outer.set(groupId, inner);
    return { cache: outer };
  });
}

describe('offlinePeerFromPresence', () => {
  it('친구가 offline 이 되면 그 사람을 잠근다', () => {
    expect(
      offlinePeerFromPresence(
        { type: 'presence_change', scope: 'friends', user: ALICE, status: 'offline' },
        SELF,
      ),
    ).toBe(ALICE);
  });

  it('online · 나 자신 · 모양이 이상한 프레임은 무시한다', () => {
    expect(
      offlinePeerFromPresence({ type: 'presence_change', user: ALICE, status: 'online' }, SELF),
    ).toBeNull();
    expect(
      offlinePeerFromPresence({ type: 'presence_change', user: SELF, status: 'offline' }, SELF),
    ).toBeNull();
    expect(
      offlinePeerFromPresence({ type: 'presence_change', status: 'offline' }, SELF),
    ).toBeNull();
    expect(offlinePeerFromPresence('garbage', SELF)).toBeNull();
  });

  // 사용자 결정 (2026-10-21): 앱을 **완전히 종료**했을 때만 모듈을 뗀 것처럼 잠근다.
  // iOS 백그라운드 정지는 서버가 20~40초 뒤 소켓을 끊어 같은 offline 이 오는데, 이제
  // 서버가 `reason: 'stale'` 을 붙인다.
  it('이미 조용하던 소켓이 끊긴 것(stale · 백그라운드)은 잠그지 않는다', () => {
    expect(
      offlinePeerFromPresence(
        { type: 'presence_change', user: ALICE, status: 'offline', reason: 'stale' },
        SELF,
      ),
    ).toBeNull();
  });

  it('살아 있다 끊긴 것(closed · 앱 종료)과 이유 없는 옛 서버 신호는 잠근다', () => {
    expect(
      offlinePeerFromPresence(
        { type: 'presence_change', user: ALICE, status: 'offline', reason: 'closed' },
        SELF,
      ),
    ).toBe(ALICE);
    expect(
      offlinePeerFromPresence({ type: 'presence_change', user: ALICE, status: 'offline' }, SELF),
    ).toBe(ALICE);
  });
});

describe('KAuthorRelayDispatcher.lockAuthorWentOffline', () => {
  let dispatcher: KAuthorRelayDispatcher;
  let loadedDirect: string[];
  let loadedGroups: string[];

  beforeEach(() => {
    useKAuthorSessionStore.getState().flushAll();
    useGroupKAuthorSessionStore.getState().flushAll();
    dispatcher = new KAuthorRelayDispatcher({ socket: new FakeSocket() });
    loadedDirect = [];
    loadedGroups = [];
    useSecretSignalMessageStore.setState({
      loadConversation: (async (conversationId: string) => {
        loadedDirect.push(conversationId);
        return [];
      }) as never,
    });
    useSecretGroupMessageStore.setState({
      loadGroup: (async (groupId: string) => {
        loadedGroups.push(groupId);
        return [];
      }) as never,
    });
  });

  it('비밀 1:1 — 그 작성자 키만 지우고 화면을 다시 그린다 (모듈 뗌과 같다)', () => {
    seedDirect(ALICE, ALICE);
    seedDirect(CAROL, CAROL);

    expect(dispatcher.lockAuthorWentOffline(ALICE, SELF)).toBe(true);

    expect(useKAuthorSessionStore.getState().cache.has(ALICE)).toBe(false);
    expect(useKAuthorSessionStore.getState().cache.has(CAROL)).toBe(true);
    expect(loadedDirect).toContain(ALICE);
  });

  it('비밀 그룹 — 그 작성자 키가 든 방에서만 지우고 그 방을 다시 그린다', () => {
    seedGroup(GROUP, ALICE);
    seedGroup(GROUP, CAROL);

    expect(dispatcher.lockAuthorWentOffline(ALICE, SELF)).toBe(true);

    const inner = useGroupKAuthorSessionStore.getState().cache.get(GROUP);
    expect(inner?.has(ALICE)).toBe(false);
    expect(inner?.has(CAROL)).toBe(true);
    expect(loadedGroups).toEqual([GROUP]);
  });

  it('그 사람의 키가 하나도 없으면 아무것도 안 한다', () => {
    seedDirect(CAROL, CAROL);

    expect(dispatcher.lockAuthorWentOffline(ALICE, SELF)).toBe(false);

    expect(useKAuthorSessionStore.getState().cache.has(CAROL)).toBe(true);
    expect(loadedDirect).toEqual([]);
    expect(loadedGroups).toEqual([]);
  });
});

describe('useOfflinePeerSecretLock', () => {
  let lock: jest.SpyInstance;

  beforeEach(() => {
    mockHandlers.clear();
    mockSent.length = 0;
    mockConnected = true;
    lock = jest.spyOn(kauthorRelayDispatcher, 'lockAuthorWentOffline').mockReturnValue(true);
  });

  afterEach(() => lock.mockRestore());

  it('친구 접속 구독을 보내고, 소켓이 다시 열릴 때마다 다시 보낸다', async () => {
    await renderHook(() => useOfflinePeerSecretLock(SELF));
    expect(mockSent).toEqual([{ type: 'presence_friends_subscribe' }]);

    await act(async () => emit('ws_open'));
    expect(mockSent).toHaveLength(2);
  });

  it('친구가 offline 이 되면 그 사람을 잠근다 · online 은 무시', async () => {
    await renderHook(() => useOfflinePeerSecretLock(SELF));

    await act(async () =>
      emit('presence_change', { type: 'presence_change', user: ALICE, status: 'online' }),
    );
    expect(lock).not.toHaveBeenCalled();

    await act(async () =>
      emit('presence_change', { type: 'presence_change', user: ALICE, status: 'offline' }),
    );
    expect(lock).toHaveBeenCalledWith(ALICE, SELF);
  });

  it('로그인 전(빈 이름)에는 구독하지 않는다', async () => {
    await renderHook(() => useOfflinePeerSecretLock(''));
    expect(mockSent).toEqual([]);
  });
});
