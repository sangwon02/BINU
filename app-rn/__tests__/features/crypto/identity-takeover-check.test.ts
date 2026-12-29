/**
 * 서버 identity 를 덮어쓰기 전에 다른 설치본이 쓰였는지 보고, 그랬으면 내 체인 · 기록만 비우고
 * 1:1 세션에는 "다음 발신은 새 X3DH" 표시만 남긴다.
 * 저장소 · 서버 조회는 전부 가짜다.
 */
jest.mock('expo-secure-store', () => {
  const store = new Map<string, string>();
  return {
    __store: store,
    setItemAsync: jest.fn(async (k: string, v: string) => {
      store.set(k, v);
    }),
    getItemAsync: jest.fn(async (k: string) => (store.has(k) ? store.get(k)! : null)),
    deleteItemAsync: jest.fn(async (k: string) => {
      store.delete(k);
    }),
  };
});

jest.mock('@/api/client', () => ({
  apiClient: { request: jest.fn() },
  ApiRequestError: class ApiRequestError extends Error {
    status: number;
    constructor(status: number, detail: string) {
      super(detail);
      this.status = status;
    }
  },
}));

import * as SecureStore from 'expo-secure-store';

import { apiClient, ApiRequestError } from '@/api/client';
import { toBase64 } from '@/crypto/encoding';
import { InMemorySessionStore, type SessionState } from '@/crypto/normal/session-store';
import { InMemoryNormalGroupMessageDao } from '@/features/chats/normal-group-message-db';
import {
  __resetSkdmDeliveryTracking,
  createSkdmDelivered,
  getSkdmDelivered,
  loadSkdmDelivered,
  persistSkdmDelivered,
} from '@/features/chats/skdm-delivery-tracker';
import {
  clearIdentityCheckMarker,
  createIdentityUploadGuard,
  getOwnChainResetEpoch,
  reRegisterIdentityCheckingTakeover,
} from '@/features/crypto/identity-takeover-check';
import { fetchRegisteredIdentityPub } from '@/features/crypto/prekey-api';

const secureStoreBacking = (SecureStore as unknown as { __store: Map<string, string> }).__store;

const LOCAL_PUB = new Uint8Array(32).fill(0x11);
const OTHER_PUB = new Uint8Array(32).fill(0x22);
const OWN_CHAIN_KEY = new Uint8Array(32).fill(0x31);
const BOB_CHAIN_KEY = new Uint8Array(32).fill(0x41);
const BOB_SIGNING_PUB = new Uint8Array(32).fill(0x42);

function session(): SessionState {
  return {
    rootKey: new Uint8Array(32).fill(1),
    sendChain: {
      dhPriv: new Uint8Array(32).fill(2),
      dhPub: new Uint8Array(32).fill(3),
      chainKey: new Uint8Array(32).fill(4),
      messageNumber: 7,
    },
    recvChain: null,
    skippedMessageKeys: new Map(),
    previousCounter: 0,
    associatedData: new Uint8Array(64).fill(5),
  };
}

async function saveChain(store: InMemorySessionStore, groupId: string): Promise<void> {
  await store.saveSenderChain(groupId, {
    ownChain: {
      chainKey: new Uint8Array(OWN_CHAIN_KEY),
      signingPriv: new Uint8Array(32).fill(0x32),
      signingPub: new Uint8Array(32).fill(0x33),
      messageNumber: 9,
    },
    otherChains: new Map([
      [
        'bob',
        {
          chainKey: new Uint8Array(BOB_CHAIN_KEY),
          signingPub: new Uint8Array(BOB_SIGNING_PUB),
          messageNumber: 3,
        },
      ],
    ]),
  });
}

async function seedStore(): Promise<InMemorySessionStore> {
  const store = new InMemorySessionStore();
  await saveChain(store, 'g_room');
  await saveChain(store, 'sg_secret');
  await store.saveSession('bob', session());
  await store.saveSession('carol', session());
  for (const groupId of ['g_room', 'sg_secret']) {
    createSkdmDelivered(groupId).add('bob');
    persistSkdmDelivered(groupId);
  }
  return store;
}

async function flushStorage(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

async function expectUntouched(store: InMemorySessionStore): Promise<void> {
  const chain = await store.loadSenderChain('g_room');
  expect(chain?.ownChain.chainKey).toEqual(OWN_CHAIN_KEY);
  expect(chain?.ownChain.messageNumber).toBe(9);
  expect((await store.loadSession('bob'))?.reinitOnNextSend).toBeUndefined();
  expect((await store.loadSession('carol'))?.reinitOnNextSend).toBeUndefined();
  expect(getSkdmDelivered('g_room')).toEqual(new Set(['bob']));
}

function guardFor(
  store: InMemorySessionStore,
  lookup: (userId: string) => Promise<Uint8Array | null>,
): ReturnType<typeof createIdentityUploadGuard> {
  return createIdentityUploadGuard({
    userId: 'alice',
    identityPub: LOCAL_PUB,
    sessionStore: store,
    lookup,
  });
}

beforeEach(() => {
  secureStoreBacking.clear();
  __resetSkdmDeliveryTracking();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('서버 키가 이 기기 키와 다를 때', () => {
  it('내 체인 · 전달 기록을 비우고 상대 체인은 남긴다', async () => {
    const store = await seedStore();
    const epochBefore = getOwnChainResetEpoch();

    await guardFor(store, async () => new Uint8Array(OTHER_PUB)).beforeUpload();
    await flushStorage();

    const chain = await store.loadSenderChain('g_room');
    expect(chain?.ownChain.chainKey).toHaveLength(0);
    expect(chain?.ownChain.signingPriv).toHaveLength(0);
    expect(chain?.ownChain.signingPub).toHaveLength(0);
    expect(chain?.ownChain.messageNumber).toBe(0);

    const bob = chain?.otherChains.get('bob');
    expect(bob?.chainKey).toEqual(BOB_CHAIN_KEY);
    expect(bob?.signingPub).toEqual(BOB_SIGNING_PUB);
    expect(bob?.messageNumber).toBe(3);

    // 기록은 빈 집합으로 남아야 다음 발신이 전원에게 키를 다시 보낸다.
    expect(getSkdmDelivered('g_room')).toEqual(new Set());
    __resetSkdmDeliveryTracking();
    expect(await loadSkdmDelivered('g_room')).toEqual(new Set());

    expect(getOwnChainResetEpoch()).toBe(epochBefore + 1);
  });

  it('1:1 세션은 지우지 않고 표시만 남긴다 — 밀린 메시지를 계속 열어야 한다', async () => {
    const store = await seedStore();
    const before = await store.loadSession('bob');

    await guardFor(store, async () => new Uint8Array(OTHER_PUB)).beforeUpload();

    for (const peerId of ['bob', 'carol']) {
      const kept = await store.loadSession(peerId);
      expect(kept?.reinitOnNextSend).toBe(true);
      expect(kept?.rootKey).toEqual(before?.rootKey);
      expect(kept?.sendChain.messageNumber).toBe(7);
    }
  });

  it('비밀 그룹의 체인과 전달 기록은 건드리지 않는다', async () => {
    const store = await seedStore();

    await guardFor(store, async () => new Uint8Array(OTHER_PUB)).beforeUpload();
    await flushStorage();

    const secret = await store.loadSenderChain('sg_secret');
    expect(secret?.ownChain.chainKey).toEqual(OWN_CHAIN_KEY);
    expect(secret?.ownChain.messageNumber).toBe(9);
    expect(getSkdmDelivered('sg_secret')).toEqual(new Set(['bob']));
  });

  it('메시지 기록은 그대로 둔다', async () => {
    const store = await seedStore();
    const dao = new InMemoryNormalGroupMessageDao();
    await dao.open();
    const message = {
      messageId: 'm1',
      groupId: 'g_room',
      senderId: 'alice',
      bodyText: '안녕',
      timestamp: 1,
      status: 'sent' as const,
    };
    await dao.insertMessage(message);

    await guardFor(store, async () => new Uint8Array(OTHER_PUB)).beforeUpload();

    const rows = await dao.loadByGroup('g_room');
    expect(rows.map((row) => row.bodyText)).toEqual(['안녕']);
  });

  it('등록 재시도로 다시 불려도 그사이 새로 만든 체인을 지우지 않는다', async () => {
    const store = await seedStore();
    const lookup = jest.fn(async () => new Uint8Array(OTHER_PUB));
    const guard = guardFor(store, lookup);

    await guard.beforeUpload();
    await saveChain(store, 'g_room');
    await guard.beforeUpload();

    expect(lookup).toHaveBeenCalledTimes(1);
    expect((await store.loadSenderChain('g_room'))?.ownChain.chainKey).toEqual(OWN_CHAIN_KEY);
  });

  it('한 항목이 실패해도 나머지를 비우고 던지지 않는다', async () => {
    const store = await seedStore();
    const realSave = store.saveSession.bind(store);
    jest.spyOn(store, 'saveSession').mockImplementation(async (peerId, state) => {
      if (peerId === 'bob') throw new Error('disk');
      await realSave(peerId, state);
    });

    await expect(
      guardFor(store, async () => new Uint8Array(OTHER_PUB)).beforeUpload(),
    ).resolves.toBeUndefined();

    expect((await store.loadSession('carol'))?.reinitOnNextSend).toBe(true);
    expect((await store.loadSenderChain('g_room'))?.ownChain.chainKey).toHaveLength(0);
  });
});

describe('아무것도 바꾸지 않는 경우', () => {
  it('키가 같으면 그대로 둔다', async () => {
    const store = await seedStore();
    const epochBefore = getOwnChainResetEpoch();

    await guardFor(store, async () => new Uint8Array(LOCAL_PUB)).beforeUpload();

    await expectUntouched(store);
    expect(getOwnChainResetEpoch()).toBe(epochBefore);
  });

  it('서버에 키가 없으면(404 · 첫 등록) 그대로 둔다', async () => {
    const store = await seedStore();

    await guardFor(store, async () => null).beforeUpload();

    await expectUntouched(store);
  });

  it('조회가 실패하면 던지지 않고 그대로 두며, 재시도 때 다시 본다', async () => {
    const store = await seedStore();
    const lookup = jest
      .fn<Promise<Uint8Array | null>, [string]>()
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce(new Uint8Array(LOCAL_PUB));
    const guard = guardFor(store, lookup);

    await expect(guard.beforeUpload()).resolves.toBeUndefined();
    await expectUntouched(store);

    await guard.beforeUpload();
    expect(lookup).toHaveBeenCalledTimes(2);
    await expectUntouched(store);
  });

  it('저장소가 아직 없어도 던지지 않는다', async () => {
    const guard = createIdentityUploadGuard({
      userId: 'alice',
      identityPub: LOCAL_PUB,
      sessionStore: null,
      lookup: async () => new Uint8Array(OTHER_PUB),
    });

    await expect(guard.beforeUpload()).resolves.toBeUndefined();
  });
});

describe('앱을 켤 때마다 조회하지 않는다', () => {
  it('확인 후 등록에 성공하면 다음 등록은 서버에 묻지 않는다', async () => {
    const store = await seedStore();
    const lookup = jest.fn(async () => new Uint8Array(LOCAL_PUB));

    const first = guardFor(store, lookup);
    await first.beforeUpload();
    await first.afterUpload();
    await guardFor(store, lookup).beforeUpload();

    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it('조회가 실패했으면 표시를 남기지 않아 다음에 다시 본다', async () => {
    const store = await seedStore();
    const lookup = jest
      .fn<Promise<Uint8Array | null>, [string]>()
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce(new Uint8Array(LOCAL_PUB));

    const first = guardFor(store, lookup);
    await first.beforeUpload();
    await first.afterUpload();
    await guardFor(store, lookup).beforeUpload();

    expect(lookup).toHaveBeenCalledTimes(2);
  });

  it('로그아웃하면 다음 로그인 때 다시 확인해 다른 설치본을 알아챈다', async () => {
    const store = await seedStore();
    const first = guardFor(store, async () => new Uint8Array(LOCAL_PUB));
    await first.beforeUpload();
    await first.afterUpload();

    await clearIdentityCheckMarker();
    await guardFor(store, async () => new Uint8Array(OTHER_PUB)).beforeUpload();

    expect((await store.loadSenderChain('g_room'))?.ownChain.chainKey).toHaveLength(0);
  });

  it('표시 적중은 확인 완료가 아니다 — 재시도 전에 로그아웃했으면 조회한다', async () => {
    const store = await seedStore();
    const first = guardFor(store, async () => new Uint8Array(LOCAL_PUB));
    await first.beforeUpload();
    await first.afterUpload();

    const lookup = jest.fn(async () => new Uint8Array(OTHER_PUB));
    const retried = guardFor(store, lookup);
    await retried.beforeUpload();
    expect(lookup).not.toHaveBeenCalled();

    await clearIdentityCheckMarker();
    await retried.beforeUpload();

    expect(lookup).toHaveBeenCalledTimes(1);
    expect((await store.loadSenderChain('g_room'))?.ownChain.chainKey).toHaveLength(0);
  });

  it('로그아웃을 넘긴 재시도는 끝낸 확인을 재사용하지 않고, 재확인이 실패하면 표시를 남기지 않는다', async () => {
    const store = await seedStore();
    const lookup = jest
      .fn<Promise<Uint8Array | null>, [string]>()
      .mockResolvedValueOnce(new Uint8Array(LOCAL_PUB))
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce(new Uint8Array(OTHER_PUB));
    const guard = guardFor(store, lookup);
    await guard.beforeUpload();

    await clearIdentityCheckMarker();
    await guard.beforeUpload();
    await guard.afterUpload();
    expect(secureStoreBacking.has('binu.identity.server_checked')).toBe(false);

    await guard.beforeUpload();

    expect(lookup).toHaveBeenCalledTimes(3);
    expect((await store.loadSenderChain('g_room'))?.ownChain.chainKey).toHaveLength(0);
  });

  it('복구 재등록은 표시가 있어도 서버 키를 확인한다', async () => {
    const store = await seedStore();
    const first = guardFor(store, async () => new Uint8Array(LOCAL_PUB));
    await first.beforeUpload();
    await first.afterUpload();
    const upload = jest.fn(async () => undefined);

    await reRegisterIdentityCheckingTakeover(
      {
        userId: 'alice',
        identityPub: LOCAL_PUB,
        sessionStore: store,
        lookup: async () => new Uint8Array(OTHER_PUB),
      },
      upload,
    );

    expect(upload).toHaveBeenCalledTimes(1);
    expect((await store.loadSenderChain('g_room'))?.ownChain.chainKey).toHaveLength(0);
  });
});

describe('fetchRegisteredIdentityPub', () => {
  const request = apiClient.request as jest.Mock;

  beforeEach(() => {
    request.mockReset();
  });

  it('401 이 전역 로그아웃으로 번지지 않게 부르고, 서버 키를 돌려준다', async () => {
    request.mockResolvedValueOnce({ identity_pub_base64: toBase64(OTHER_PUB) });

    await expect(fetchRegisteredIdentityPub('alice')).resolves.toEqual(OTHER_PUB);
    expect(request).toHaveBeenCalledWith(
      '/identity/alice',
      expect.objectContaining({ skipUnauthorizedHandler: true, timeoutMs: 5_000 }),
    );
  });

  it('404 는 null 이다', async () => {
    request.mockRejectedValueOnce(new ApiRequestError(404, 'not found'));

    await expect(fetchRegisteredIdentityPub('alice')).resolves.toBeNull();
  });

  it('네트워크 오류는 던진다', async () => {
    request.mockRejectedValueOnce(new TypeError('Network request failed'));

    await expect(fetchRegisteredIdentityPub('alice')).rejects.toThrow('Network request failed');
  });

  it('깨진 응답은 다른 키로 읽지 않고 던진다', async () => {
    request.mockResolvedValueOnce({ identity_pub_base64: toBase64(new Uint8Array(5)) });

    await expect(fetchRegisteredIdentityPub('alice')).rejects.toThrow('malformed');
  });
});
