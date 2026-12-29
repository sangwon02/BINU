/**
 * 상대에게 전달되지 않은 비밀 1:1 폭파 지시를 보관했다가 다시 보낸다.
 *
 * 회귀 배경: 비밀 1:1 폭파 신호는 peer 축이라 서버가 큐에 담지 않는다. 상대 앱이 서버에
 * 연결돼 있지 않으면 서버가 지시를 버리고 `delivered: false` 를 돌려주는데, 앱이 그 값을
 * 보지 않아 **상대 폰에 방이 영구히 남았다.** 친구 관계가 끊긴 상대(403)는 폭파 자체가
 * 실패했다.
 *
 * 2026-10-14 검토 후속: 지시는 보낸 계정의 것이다 — 로그아웃해도 남고, 그 계정일 때만 다시
 * 보내며, 다른 계정이 로그인하면 지운다. 403 은 30초마다 보내지 않는다.
 */

import * as SecureStore from 'expo-secure-store';

import type * as PendingModule from '@/features/chats/pending-secret-blasts';
import type * as BlastModule from '@/features/chats/secret-blast';

const mockSecureStore = new Map<string, string>();
const mockRequest = jest.fn(async (..._args: unknown[]): Promise<unknown> => ({}));
const mockPurgeSecret = jest.fn(async (..._args: unknown[]) => undefined);
const mockPurgeGroup = jest.fn(async (..._args: unknown[]) => undefined);

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (key: string) => mockSecureStore.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => {
    mockSecureStore.set(key, value);
  }),
  deleteItemAsync: jest.fn(async (key: string) => {
    mockSecureStore.delete(key);
  }),
}));

jest.mock('@/api/client', () => {
  class ApiRequestError extends Error {
    status: number;
    detail: string;
    constructor(code: number, text: string) {
      super(`API ${code}: ${text}`);
      this.status = code;
      this.detail = text;
    }
  }
  return { ApiRequestError, apiClient: { request: (...args: unknown[]) => mockRequest(...args) } };
});

jest.mock('@/features/chats/secret-room-purge', () => ({
  purgeSecretRoomLocal: (...args: unknown[]) => mockPurgeSecret(...args),
  purgeGroupRoomLocal: (...args: unknown[]) => mockPurgeGroup(...args),
}));

jest.mock('@/features/module/option-b/kauthor-relay-dispatcher', () => ({
  kauthorRelayDispatcher: { sendAuthorOffline: jest.fn() },
}));

jest.mock('@/features/chats/group-master-key-store', () => ({
  getGroupOwnerPriv: async () => null,
}));

const STORAGE_KEY = 'binu.chats.pending-secret-blasts';
const ROOM_BOB = `sd_${'1'.repeat(64)}`;
const ROOM_CAROL = `sd_${'2'.repeat(64)}`;
const SECRET_GROUP = `sg_${'a'.repeat(64)}`;

type ApiRequestErrorCtor = new (status: number, detail: string) => Error;

/** 지금 테스트가 연 모듈들과 **같은 격리 레지스트리**의 오류 클래스 — `instanceof` 가 맞아야 한다. */
let currentApiRequestError: ApiRequestErrorCtor;

function apiError(status: number): Error {
  return new currentApiRequestError(status, 'x');
}

/** 모듈 상태(개수 힌트 · 취소 목록 · 쓰기 큐)가 테스트끼리 섞이지 않게 매번 새로 연다. */
function load(): { pending: typeof PendingModule; blast: typeof BlastModule } {
  let pending!: typeof PendingModule;
  let blast!: typeof BlastModule;
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- 격리 레지스트리에서 새로 연다
    pending = require('@/features/chats/pending-secret-blasts');
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- 격리 레지스트리에서 새로 연다
    blast = require('@/features/chats/secret-blast');
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- 같은 레지스트리의 오류 클래스
    currentApiRequestError = (require('@/api/client') as { ApiRequestError: ApiRequestErrorCtor })
      .ApiRequestError;
  });
  return { pending, blast };
}

function stored(): PendingModule.PendingSecretBlast[] {
  const raw = mockSecureStore.get(STORAGE_KEY);
  return raw ? (JSON.parse(raw) as PendingModule.PendingSecretBlast[]) : [];
}

function signalCalls(): { peer_user_id?: string; payload?: { room_id?: string } }[] {
  return mockRequest.mock.calls.map(
    (call) => (call[1] as { body: { peer_user_id?: string; payload?: { room_id?: string } } }).body,
  );
}

beforeEach(() => {
  mockSecureStore.clear();
  mockRequest.mockReset();
  mockRequest.mockResolvedValue({ delivered: true });
  mockPurgeSecret.mockClear();
  mockPurgeGroup.mockClear();
  jest.mocked(SecureStore.getItemAsync).mockClear();
});

describe('sendSecretBlastSignal', () => {
  it('상대에게 peer 축으로 보내고 대상 방은 payload 에 싣는다', async () => {
    const { pending } = load();
    await expect(pending.sendSecretBlastSignal(ROOM_BOB, 'bob')).resolves.toBe('delivered');
    expect(signalCalls()[0]).toMatchObject({ peer_user_id: 'bob', payload: { room_id: ROOM_BOB } });
  });

  it.each([
    ['서버가 버렸다 (delivered: false)', { delivered: false }, 'undelivered'],
    ['옛 서버라 필드가 없다', {}, 'delivered'],
  ])('%s → %s', async (_label, response, expected) => {
    const { pending } = load();
    mockRequest.mockResolvedValue(response);
    await expect(pending.sendSecretBlastSignal(ROOM_BOB, 'bob')).resolves.toBe(expected);
  });

  it('관계가 없어 서버가 거부하면(403) 따로 구분한다', async () => {
    const { pending } = load();
    mockRequest.mockRejectedValue(apiError(403));
    await expect(pending.sendSecretBlastSignal(ROOM_BOB, 'bob')).resolves.toBe('no-relation');
  });

  it('그 밖의 실패는 그대로 던진다', async () => {
    const { pending } = load();
    mockRequest.mockRejectedValue(apiError(500));
    await expect(pending.sendSecretBlastSignal(ROOM_BOB, 'bob')).rejects.toThrow('API 500');
  });
});

describe('blastSecretConversation · 비밀 1:1', () => {
  it('상대가 오프라인이어도 내 기기는 정리하고, 보낸 계정과 함께 지시를 보관한다', async () => {
    const { blast } = load();
    mockRequest.mockResolvedValue({ delivered: false });

    const result = await blast.blastSecretConversation({
      conversationId: ROOM_BOB,
      username: 'alice',
      peerUserId: 'bob',
    });

    expect(result).toEqual({ peerNotified: false, peerNoRelation: false, willRetry: true });
    expect(mockPurgeSecret).toHaveBeenCalledWith(ROOM_BOB);
    expect(stored()).toEqual([
      expect.objectContaining({ roomId: ROOM_BOB, peerUserId: 'bob', ownerUsername: 'alice' }),
    ]);
  });

  it('관계가 끊겨 403 이어도 폭파는 실패하지 않는다 — 예전에는 아무것도 안 지워졌다', async () => {
    const { blast } = load();
    mockRequest.mockRejectedValue(apiError(403));

    const result = await blast.blastSecretConversation({
      conversationId: ROOM_BOB,
      username: 'alice',
      peerUserId: 'bob',
    });

    expect(result).toEqual({ peerNotified: false, peerNoRelation: true, willRetry: true });
    expect(mockPurgeSecret).toHaveBeenCalledWith(ROOM_BOB);
    expect(stored()).toEqual([expect.objectContaining({ roomId: ROOM_BOB, noRelation: true })]);
  });

  it('상대를 모르는 옛 id 는 보관할 수 없으니 다시 보낸다고 하지 않는다', async () => {
    const { blast } = load();
    mockRequest.mockResolvedValue({ delivered: false });

    const result = await blast.blastSecretConversation({
      conversationId: 'bob',
      username: 'alice',
    });

    expect(result).toEqual({ peerNotified: false, peerNoRelation: false, willRetry: false });
    expect(mockSecureStore.has(STORAGE_KEY)).toBe(false);
  });

  it('전달되면 아무것도 보관하지 않는다', async () => {
    const { blast } = load();

    const result = await blast.blastSecretConversation({
      conversationId: ROOM_BOB,
      username: 'alice',
      peerUserId: 'bob',
    });

    expect(result.peerNotified).toBe(true);
    expect(mockSecureStore.has(STORAGE_KEY)).toBe(false);
  });

  it('서버 오류면 지금처럼 실패로 던지고 아무것도 지우지 않는다', async () => {
    const { blast } = load();
    mockRequest.mockRejectedValue(apiError(500));

    await expect(
      blast.blastSecretConversation({
        conversationId: ROOM_BOB,
        username: 'alice',
        peerUserId: 'bob',
      }),
    ).rejects.toThrow('API 500');

    expect(mockPurgeSecret).not.toHaveBeenCalled();
    expect(mockSecureStore.has(STORAGE_KEY)).toBe(false);
  });

  it('그룹은 서버 큐가 있어 늘 전달된 것으로 본다', async () => {
    const { blast } = load();

    const result = await blast.blastSecretConversation({
      conversationId: SECRET_GROUP,
      username: 'alice',
    });

    expect(result.peerNotified).toBe(true);
    expect(mockSecureStore.has(STORAGE_KEY)).toBe(false);
  });
});

describe('retryPendingSecretBlasts', () => {
  type Seed = Omit<PendingModule.PendingSecretBlast, 'ownerUsername'> & { ownerUsername?: string };

  async function seed(pending: typeof PendingModule, blasts: Seed[]): Promise<void> {
    for (const item of blasts) {
      await pending.addPendingSecretBlast({ ownerUsername: 'alice', ...item });
    }
    mockRequest.mockClear();
  }

  it('전달되면 지우고, 여전히 오프라인이면 남겨 둔다', async () => {
    const { pending } = load();
    const now = Date.now();
    await seed(pending, [
      { roomId: ROOM_BOB, peerUserId: 'bob', createdAt: now },
      { roomId: ROOM_CAROL, peerUserId: 'carol', createdAt: now },
    ]);
    mockRequest.mockImplementation(async (_path: unknown, options: unknown) => {
      const body = (options as { body: { peer_user_id: string } }).body;
      return { delivered: body.peer_user_id === 'bob' };
    });

    await expect(pending.retryPendingSecretBlasts({ ownerUsername: 'alice', now })).resolves.toBe(
      1,
    );

    expect(stored().map((b) => b.roomId)).toEqual([ROOM_CAROL]);
  });

  it('지금 로그인한 계정이 보낸 지시만 다시 보낸다 (대소문자 무시)', async () => {
    const { pending } = load();
    const now = Date.now();
    await seed(pending, [
      { roomId: ROOM_BOB, peerUserId: 'bob', createdAt: now },
      { roomId: ROOM_CAROL, peerUserId: 'carol', ownerUsername: 'dave', createdAt: now },
    ]);

    await pending.retryPendingSecretBlasts({ ownerUsername: 'Alice', now });

    expect(signalCalls().map((b) => b.peer_user_id)).toEqual(['bob']);
    expect(stored().map((b) => b.roomId)).toEqual([ROOM_CAROL]);
  });

  it('다른 계정이 로그인하면 이전 계정의 지시는 지우고, 같은 계정이면 남긴다', async () => {
    const { pending } = load();
    const now = Date.now();
    await seed(pending, [
      { roomId: ROOM_BOB, peerUserId: 'bob', createdAt: now },
      { roomId: ROOM_CAROL, peerUserId: 'carol', ownerUsername: 'dave', createdAt: now },
    ]);

    await pending.dropPendingSecretBlastsNotOwnedBy('ALICE');
    expect(stored().map((b) => b.roomId)).toEqual([ROOM_BOB]);

    await pending.dropPendingSecretBlastsNotOwnedBy('erin');
    expect(mockSecureStore.has(STORAGE_KEY)).toBe(false);
  });

  it('네트워크 실패는 다음 기회로 넘긴다', async () => {
    const { pending } = load();
    const now = Date.now();
    await seed(pending, [{ roomId: ROOM_BOB, peerUserId: 'bob', createdAt: now }]);
    mockRequest.mockRejectedValue(new Error('network down'));

    await expect(pending.retryPendingSecretBlasts({ ownerUsername: 'alice', now })).resolves.toBe(
      0,
    );

    expect(stored()).toHaveLength(1);
  });

  it('관계 없음(403)은 주기 재전송에서 빼고, 재연결 · 접속 신호 때만 다시 보낸다', async () => {
    const { pending } = load();
    const now = Date.now();
    await seed(pending, [{ roomId: ROOM_BOB, peerUserId: 'bob', createdAt: now }]);
    mockRequest.mockRejectedValue(apiError(403));

    // 처음 거부되면 표시만 남긴다.
    await pending.retryPendingSecretBlasts({ ownerUsername: 'alice', now });
    expect(stored()).toEqual([expect.objectContaining({ roomId: ROOM_BOB, noRelation: true })]);
    mockRequest.mockClear();

    await pending.retryPendingSecretBlasts({ ownerUsername: 'alice', now, periodic: true });
    expect(mockRequest).not.toHaveBeenCalled();

    // 관계가 다시 생겨 이제는 상대가 오프라인일 뿐이면 표시를 거두고 주기 재전송에 돌아온다.
    mockRequest.mockResolvedValue({ delivered: false });
    await pending.retryPendingSecretBlasts({ ownerUsername: 'alice', now });
    expect(stored()[0]?.noRelation).toBe(false);
    mockRequest.mockClear();
    await pending.retryPendingSecretBlasts({ ownerUsername: 'alice', now, periodic: true });
    expect(mockRequest).toHaveBeenCalledTimes(1);
  });

  it('보관 기한이 지난 지시는 보내지 않고 버린다', async () => {
    const { pending } = load();
    const now = Date.now();
    await seed(pending, [
      {
        roomId: ROOM_BOB,
        peerUserId: 'bob',
        createdAt: now - pending.PENDING_SECRET_BLAST_TTL_MS - 1,
      },
    ]);

    await pending.retryPendingSecretBlasts({ ownerUsername: 'alice', now });

    expect(mockRequest).not.toHaveBeenCalled();
    expect(mockSecureStore.has(STORAGE_KEY)).toBe(false);
  });

  it('특정 상대가 접속했다는 신호면 그 상대 몫만 보낸다 (대소문자 무시)', async () => {
    const { pending } = load();
    const now = Date.now();
    await seed(pending, [
      { roomId: ROOM_BOB, peerUserId: 'bob', createdAt: now },
      { roomId: ROOM_CAROL, peerUserId: 'carol', createdAt: now },
    ]);

    await pending.retryPendingSecretBlasts({ ownerUsername: 'alice', now, peerUserId: 'Bob' });

    expect(signalCalls().map((b) => b.peer_user_id)).toEqual(['bob']);
    expect(stored().map((b) => b.roomId)).toEqual([ROOM_CAROL]);
  });

  it('방장이 같은 방을 다시 열면 옛 지시는 보내지 않는다', async () => {
    const { pending } = load();
    const now = Date.now();
    await seed(pending, [{ roomId: ROOM_BOB, peerUserId: 'bob', createdAt: now }]);

    // 저장소 쓰기를 기다리지 않아도(호출부는 fire-and-forget) 바로 효력이 있어야 한다.
    void pending.cancelPendingSecretBlast(ROOM_BOB);
    await pending.retryPendingSecretBlasts({ ownerUsername: 'alice', now });

    expect(mockRequest).not.toHaveBeenCalled();
    await pending.cancelPendingSecretBlast(ROOM_BOB);
    expect(mockSecureStore.has(STORAGE_KEY)).toBe(false);
  });

  it('보관된 것이 없으면 저장소를 다시 읽지 않는다 (주기 재전송 비용)', async () => {
    const { pending } = load();
    await pending.dropPendingSecretBlastsNotOwnedBy('alice');
    jest.mocked(SecureStore.getItemAsync).mockClear();

    await pending.retryPendingSecretBlasts({ ownerUsername: 'alice', periodic: true });

    expect(SecureStore.getItemAsync).not.toHaveBeenCalled();
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it('로그인 계정이 없으면 아무것도 보내지 않는다', async () => {
    const { pending } = load();
    await seed(pending, [{ roomId: ROOM_BOB, peerUserId: 'bob', createdAt: Date.now() }]);

    await pending.retryPendingSecretBlasts({ ownerUsername: '' });

    expect(mockRequest).not.toHaveBeenCalled();
    expect(stored()).toHaveLength(1);
  });
});
