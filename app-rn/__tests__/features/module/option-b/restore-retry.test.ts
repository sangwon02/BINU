/**
 * restore_kauthor 스윕 — **한 번 실패해도 한 번은 다시 시도한다.**
 *
 * 첫 시도가 흔히 실패하는 이유는 상대 모듈이 바쁘기 때문이다. 상대가 방에 막
 * 들어온 참이면 그쪽 앱이 자기 K_author 작업을 BLE 로 먼저 걸어 두는데, 링크가
 * 하나라 우리 요청이 그 뒤에 줄을 선다. 예전엔 5초 타임아웃을 넘기면 그대로
 * 포기해서, 잠근 방에 다시 들어와도 상대 화면이 안 풀렸다 (2026-08-07).
 *
 * 무한 재시도는 안 된다는 것도 같이 고정한다 — 죽은 암호문이 재요청을 무한
 * 유발해 상대 모듈을 AUTH_FAIL 로 몰아넣은 적이 있다.
 */

const mockAcquireCalls: { authorId: string; conversationId: string }[] = [];
const mockState = { failuresLeft: 0 };

jest.mock('@/features/module/option-b/k-author-session-store', () => ({
  useKAuthorSessionStore: {
    getState: () => ({
      acquireRemoteKAuthor: (params: { authorId: string; conversationId: string }) => {
        mockAcquireCalls.push({ authorId: params.authorId, conversationId: params.conversationId });
        if (mockState.failuresLeft > 0) {
          mockState.failuresLeft -= 1;
          return Promise.reject(new Error('module busy'));
        }
        return Promise.resolve({ bytes: new Uint8Array(32), ...params });
      },
      releaseKAuthor: () => {},
      flushAuthor: () => {},
    }),
  },
}));

const mockReloads: string[] = [];

jest.mock('@/features/chats/secret-signal-message-store-instance', () => ({
  useSecretSignalMessageStore: {
    getState: () => ({
      loadConversation: (id: string) => {
        mockReloads.push(id);
        return Promise.resolve();
      },
    }),
  },
}));

const mockIdentityFetches: { userId: string; refresh: boolean }[] = [];

jest.mock('@/features/module/option-b/module-identity-api', () => ({
  fetchModuleIdentityPub: (userId: string, options?: { refresh?: boolean }) => {
    mockIdentityFetches.push({ userId, refresh: options?.refresh === true });
    return Promise.resolve(new Uint8Array(32).fill(7));
  },
}));

import type {
  KAuthorFrameHandler,
  KAuthorInboundFrame,
  KAuthorOutboundFrame,
} from '@/api/ws/kauthor-relay-socket';
import {
  KAuthorRelayDispatcher,
  type KAuthorRelaySocketLike,
} from '@/features/module/option-b/kauthor-relay-dispatcher';

class FakeSocket implements KAuthorRelaySocketLike {
  private handler: KAuthorFrameHandler | null = null;

  connect(): boolean {
    return true;
  }

  send(_frame: KAuthorOutboundFrame): boolean {
    return true;
  }

  onFrame(handler: KAuthorFrameHandler): () => void {
    this.handler = handler;
    return () => {
      this.handler = null;
    };
  }

  deliver(frame: KAuthorInboundFrame): void {
    this.handler?.(frame);
  }
}

/** 스윕은 fire-and-forget 이라 마이크로태스크를 몇 바퀴 돌려준다. */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

let socket: FakeSocket;
let dispatcher: KAuthorRelayDispatcher;

beforeEach(() => {
  mockAcquireCalls.length = 0;
  mockReloads.length = 0;
  mockIdentityFetches.length = 0;
  mockState.failuresLeft = 0;
  socket = new FakeSocket();
  dispatcher = new KAuthorRelayDispatcher({ socket });
  dispatcher.mount();
});

afterEach(() => {
  dispatcher.unmount();
});

describe('restore_kauthor 재획득', () => {
  it('첫 시도가 성공하면 한 번만 요청한다', async () => {
    socket.deliver({
      kind: 'restore_kauthor',
      author_id: 'alice',
      peer_ids: ['bobb'],
      reason: 'copresence',
    } as KAuthorInboundFrame);
    await settle();

    expect(mockAcquireCalls).toEqual([{ authorId: 'alice', conversationId: 'bobb' }]);
    expect(mockReloads).toContain('alice');
  });

  it('상대 모듈이 바빠 실패하면 한 번 더 시도해 복구한다', async () => {
    mockState.failuresLeft = 1;
    socket.deliver({
      kind: 'restore_kauthor',
      author_id: 'alice',
      peer_ids: ['bobb'],
      reason: 'copresence',
    } as KAuthorInboundFrame);
    await settle();

    expect(mockAcquireCalls).toHaveLength(2);
    // 두 번째 시도는 모듈 pub 을 다시 읽는다 — 상대가 모듈을 갈았을 수도 있다.
    expect(mockIdentityFetches.some((f) => f.refresh)).toBe(true);
    expect(mockReloads).toContain('alice');
  });

  /**
   * 방장별 방 분리 (6단계) — 서버가 `conversation_ids` 를 실어 보내면 그게 K_author
   * 축이다. `peer_ids` 는 **라우팅 전용**(username)이라 그 값으로 재획득하면 없는
   * 슬롯을 두드리게 된다.
   */
  it('conversation_ids 가 오면 그 방 축으로 재획득하고 그 방을 다시 읽는다', async () => {
    const room = 'sd_' + 'a'.repeat(64);
    socket.deliver({
      kind: 'restore_kauthor',
      author_id: 'alice',
      peer_ids: ['bobb'],
      conversation_ids: [room],
      reason: 'copresence',
    } as KAuthorInboundFrame);
    await settle();

    expect(mockAcquireCalls).toEqual([{ authorId: 'alice', conversationId: room }]);
    // 저장 축도 같은 방 id — 옛 축(authorId)으로 읽으면 화면이 안 풀린다.
    expect(mockReloads).toEqual([room]);
  });

  it('두 번 다 실패하면 멈춘다 — 무한 재시도는 상대 모듈을 몰아붙인다', async () => {
    mockState.failuresLeft = 99;
    socket.deliver({
      kind: 'restore_kauthor',
      author_id: 'alice',
      peer_ids: ['bobb'],
      reason: 'copresence',
    } as KAuthorInboundFrame);
    await settle();

    expect(mockAcquireCalls).toHaveLength(2);
    // 전부 실패했으면 잠긴 상태가 정답이라 다시 그리지 않는다.
    expect(mockReloads).toEqual([]);
  });
});
