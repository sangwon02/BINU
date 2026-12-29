/**
 * use-normal-conversation · 파이프라인 훅 테스트 (PROTOCOL_SPEC § 5 · § 6 · § 8 · § 13.2).
 *
 * 커버리지:
 *   1. sendMessage first-time (no session) · fetchPrekeyBundle → initiate → sendMessage · 세션 저장
 *   2. sendMessage subsequent · loadSession · encode · sendMessage · saveSession(next)
 *   3. network failure → G1 store · updateMessageStatus('failed')
 *   4. retry after failure → 같은 messageId · pending → sent
 *   5. senderIdentityPrivProvider 미제공 → 'failed' with 명확한 error
 *   6. WS handler · 단일 message decode · onDecodedMessage 콜백 · ack 전송
 *   7. WS handler · 다중 message 순차 · session 이어짐 (X3DH → 후속 Ratchet)
 *   8. WS handler · first-time receive from unknown sender · X3DH respond 후 · decode 성공
 */

import { act, renderHook, waitFor } from '@testing-library/react-native';

import { MockIdentityKeyProvider } from '@/crypto/normal/identity';
import { ed25519GenerateKeyPair, x25519GenerateKeyPair } from '@/crypto/normal/primitives';
import { InMemoryPrekeyStore } from '@/crypto/normal/prekeys';
import { signSignedPrekey, type PreKeyBundle } from '@/crypto/normal/x3dh';
import { InMemorySessionStore } from '@/crypto/normal/session-store';
import { SignalEnvelopeCodec } from '@/crypto/normal/envelope';

const mockRequest = jest.fn();

jest.mock('@/api/client', () => {
  class ApiRequestError extends Error {
    status: number;
    detail: string;
    constructor(status: number, detail: string) {
      super(`API ${status}: ${detail}`);
      this.name = 'ApiRequestError';
      this.status = status;
      this.detail = detail;
    }
  }
  return {
    apiClient: {
      request: (...args: unknown[]) => mockRequest(...args),
    },
    ApiRequestError,
    setAuthTokenGetter: jest.fn(),
    setUnauthorizedHandler: jest.fn(),
    getAuthToken: jest.fn(),
    serverBaseUrl: 'http://mock',
    createApiClient: jest.fn(),
  };
});

const mockChatSocketSend = jest.fn();

jest.mock('@/api/ws/socket-client', () => ({
  chatSocket: {
    connect: jest.fn(() => true),
    disconnect: jest.fn(),
    send: (frame: unknown) => mockChatSocketSend(frame),
    onType: jest.fn(() => () => {}),
    onEvent: jest.fn(() => () => {}),
  },
}));

// Dedicated `/messages/subscribe` socket — E2EE delivery frames + acks route
// here (see `src/api/ws/normal-message-socket.ts`). We mirror the singleton API
// surface used by `normal-message-ws.ts` and reuse `mockChatSocketSend` as the
// ack sink so existing assertions continue to hold.
jest.mock('@/api/ws/normal-message-socket', () => ({
  normalMessageSocket: {
    connect: jest.fn(() => true),
    disconnect: jest.fn(),
    ack: (receiptId: string) => mockChatSocketSend({ delivery_receipt_id: receiptId }),
    onDelivery: jest.fn(() => () => {}),
  },
}));

// 상대 identity 회전 → 최근 메시지 다시 보내기 (2026-10-21). 여기서는 불렸는지만 본다.
const mockIdentityRotated = jest.fn();
jest.mock('@/features/chats/direct-resend-on-session-reset', () => ({
  ...jest.requireActual('@/features/chats/direct-resend-on-session-reset'),
  resendAfterPeerIdentityRotated: (peerId: string) => mockIdentityRotated(peerId),
}));

// eslint-disable-next-line import/first
import {
  useNormalConversationWithDeps,
  type NormalConversationDeps,
} from '@/features/chats/use-normal-conversation';
// eslint-disable-next-line import/first
import { useNormalSignalMessageStore } from '@/features/chats/normal-signal-message-store-instance';
// eslint-disable-next-line import/first
import { InMemoryNormalMessageDao } from '@/features/chats/normal-message-db';
// eslint-disable-next-line import/first
import { encodeEditBodyText } from '@/features/chats/message-edit';
// eslint-disable-next-line import/first
import {
  __processDeliveryForTest,
  type NormalMessageWsConfig,
} from '@/features/chats/normal-message-ws';
// eslint-disable-next-line import/first
import { bytesToBase64 } from '@/crypto/normal/prekeys';
// eslint-disable-next-line import/first
import {
  encodeFirstEnvelope,
  initiateOutboundSession,
} from '@/features/chats/normal-session-bootstrap';
// eslint-disable-next-line import/first
import { messageIdBytesToHex } from '@/features/chats/normal-media-body-codec';
// eslint-disable-next-line import/first
import { decodeTtlBodyText } from '@/features/chats/normal-ttl-body-codec';
// eslint-disable-next-line import/first
import { secretDirectRoomId } from '@/features/chats/secret-direct-room-id';
// eslint-disable-next-line import/first
import {
  CT_DOUBLE_VERSION,
  CT_DOUBLE_VERSION_V3,
  peekCtDoubleHeader,
} from '@/crypto/normal/envelope/ct-double-codec';
// eslint-disable-next-line import/first
import { base64ToBytes as base64ToBytesForTest } from '@/crypto/normal/prekeys';

// ─── shared fixtures ─────────────────────────────────────────────
interface Party {
  id: string;
  edPriv: Uint8Array;
  edPub: Uint8Array;
  provider: MockIdentityKeyProvider;
}

async function makeParty(id: string): Promise<Party> {
  const kp = ed25519GenerateKeyPair();
  const provider = await MockIdentityKeyProvider.fromExisting(kp.priv, kp.pub);
  return { id, edPriv: new Uint8Array(kp.priv), edPub: new Uint8Array(kp.pub), provider };
}

async function bindFreshInMemoryDao(): Promise<InMemoryNormalMessageDao> {
  const dao = new InMemoryNormalMessageDao();
  await dao.open();
  useNormalSignalMessageStore.getState().bind(dao);
  return dao;
}

/** Bob-side · prekey material · publish bundle · retain priv (needed for X3DH respond). */
async function publishBundleFor(
  bob: Party,
  prekeyStore: InMemoryPrekeyStore,
): Promise<{ bundle: PreKeyBundle; spkPub: Uint8Array; spkPriv: Uint8Array; otpId: number }> {
  const spk = x25519GenerateKeyPair();
  const sig = signSignedPrekey(bob.edPriv, spk.pub);
  const otp = x25519GenerateKeyPair();
  const otpId = 501;
  await prekeyStore.saveOneTimePrekeys([{ id: otpId, publicKey: otp.pub, privateKey: otp.priv }]);
  const bundle: PreKeyBundle = {
    userId: bob.id,
    identityPub: bob.edPub,
    signedPrekeyPub: spk.pub,
    signedPrekeySignature: sig,
    signedPrekeyTimestamp: 1_700_000_000_000,
    oneTimePrekeyPub: otp.pub,
    oneTimePrekeyId: otpId,
  };
  return { bundle, spkPub: spk.pub, spkPriv: spk.priv, otpId };
}

function bundleToWire(bundle: PreKeyBundle) {
  return {
    identity_pub_base64: bytesToBase64(bundle.identityPub),
    signed_prekey: {
      key_id: 1,
      public_key_base64: bytesToBase64(bundle.signedPrekeyPub),
      signature_base64: bytesToBase64(bundle.signedPrekeySignature),
      timestamp_ms: 1_700_000_000_000,
    },
    one_time_prekey:
      bundle.oneTimePrekeyPub !== null && bundle.oneTimePrekeyId !== null
        ? {
            key_id: bundle.oneTimePrekeyId,
            public_key_base64: bytesToBase64(bundle.oneTimePrekeyPub),
          }
        : null,
    user_id: bundle.userId,
  };
}

async function makeDeps(
  alice: Party,
  bob: Party,
): Promise<{
  deps: NormalConversationDeps;
  aliceSessionStore: InMemorySessionStore;
  bobPrekeyStore: InMemoryPrekeyStore;
  bobBundle: PreKeyBundle;
  bobSpkPriv: Uint8Array;
  bobSpkPub: Uint8Array;
}> {
  const aliceSessionStore = new InMemorySessionStore();
  const alicePrekeyStore = new InMemoryPrekeyStore();
  const bobPrekeyStore = new InMemoryPrekeyStore();
  const published = await publishBundleFor(bob, bobPrekeyStore);
  const deps: NormalConversationDeps = {
    currentUserId: alice.id,
    identityProvider: alice.provider,
    identityPub: alice.edPub,
    sessionStore: aliceSessionStore,
    prekeyStore: alicePrekeyStore,
    senderIdentityPrivProvider: async () => new Uint8Array(alice.edPriv),
    identityLookup: async (userId) => (userId === bob.id ? new Uint8Array(bob.edPub) : null),
    now: () => 1_700_000_100_000,
  };
  return {
    deps,
    aliceSessionStore,
    bobPrekeyStore,
    bobBundle: published.bundle,
    bobSpkPriv: published.spkPriv,
    bobSpkPub: published.spkPub,
  };
}

beforeEach(async () => {
  mockRequest.mockReset();
  mockChatSocketSend.mockReset();
  mockIdentityRotated.mockReset();
  await bindFreshInMemoryDao();
});

// ─── (1) first-send · X3DH init + envelope send · session saved ───
describe('sendMessage · first send with no existing session', () => {
  it('fetches prekey bundle · initiates X3DH · encodes · POSTs wire · saves session', async () => {
    const alice = await makeParty('alice');
    const bob = await makeParty('bob');
    const { deps, aliceSessionStore, bobBundle } = await makeDeps(alice, bob);

    // First call: GET /prekeys/bob (fetchPrekeyBundle) → bundle.
    // Second call: POST /messages/send → messageId.
    mockRequest.mockImplementation(async (path: string, opts?: { method?: string }) => {
      if (path === `/prekeys/${bob.id}`) {
        return bundleToWire(bobBundle);
      }
      if (path === '/messages/send' && opts?.method === 'POST') {
        return { status: 'ok', delivery_receipt_id: 'rcpt-1' };
      }
      throw new Error(`unexpected api call: ${path}`);
    });

    const { result } = await renderHook(() => useNormalConversationWithDeps(bob.id, bob.id, deps));

    await act(async () => {
      await result.current.sendMessage('hello');
    });

    // Session should be saved after successful send.
    const saved = await aliceSessionStore.loadSession(bob.id);
    expect(saved).not.toBeNull();
    expect(saved!.sendChain.messageNumber).toBe(1); // after one send.

    // Store should hold the optimistic message · status sent after success.
    await waitFor(() => {
      const msgs = useNormalSignalMessageStore.getState().messagesByConversation.get(bob.id) ?? [];
      expect(msgs.length).toBeGreaterThan(0);
      expect(msgs[msgs.length - 1]?.status).toBe('sent');
    });

    // Two API calls: bundle fetch + send.
    const paths = mockRequest.mock.calls.map((c) => c[0] as string);
    expect(paths).toEqual([`/prekeys/${bob.id}`, '/messages/send']);
  });
});

// ─── (1b) peerUserId · distinct from conversationId (roomId) ─────
describe('sendMessage · peerUserId distinct from conversationId (roomId)', () => {
  it('calls /prekeys/{peerUserId} and POSTs recipient_id=peerUserId (not roomId)', async () => {
    const alice = await makeParty('alice');
    const bob = await makeParty('bob');
    const { deps, bobBundle } = await makeDeps(alice, bob);
    const roomId = 'r_8c7c681d';

    const capturedBodies: unknown[] = [];
    mockRequest.mockImplementation(
      async (path: string, opts?: { method?: string; body?: unknown }) => {
        if (path === `/prekeys/${bob.id}`) {
          return bundleToWire(bobBundle);
        }
        if (path === '/messages/send' && opts?.method === 'POST') {
          capturedBodies.push(opts.body);
          return { status: 'ok', delivery_receipt_id: 'rcpt-room' };
        }
        throw new Error(`unexpected api call: ${path}`);
      },
    );

    const { result } = await renderHook(() => useNormalConversationWithDeps(roomId, bob.id, deps));

    await act(async () => {
      await result.current.sendMessage('room-scoped');
    });

    // Server calls MUST target the peer user_id, not the local room id.
    const paths = mockRequest.mock.calls.map((c) => c[0] as string);
    expect(paths).toEqual([`/prekeys/${bob.id}`, '/messages/send']);
    expect(capturedBodies).toHaveLength(1);
    expect((capturedBodies[0] as { recipient_id: string }).recipient_id).toBe(bob.id);

    // Local optimistic row is keyed by peerUserId (sender/receiver 대칭 · receiver
    // 는 · sender_id 만 · 봄 · `use-normal-conversation.ts:161-165` 참고). `roomId`
    // (conversationId) 는 · API 경로 (/conversations/{id}/read 등) 에만 · 사용.
    await waitFor(() => {
      const msgs = useNormalSignalMessageStore.getState().messagesByConversation.get(bob.id) ?? [];
      expect(msgs.length).toBeGreaterThan(0);
      expect(msgs[msgs.length - 1]?.status).toBe('sent');
      expect(msgs[msgs.length - 1]?.recipientId).toBe(bob.id);
      // 다른 방 스토리지 · 안 만들어져야 함 · 스토리지 키는 · peerUserId 로 · 통일.
      expect(
        useNormalSignalMessageStore.getState().messagesByConversation.get(roomId) ?? [],
      ).toEqual([]);
    });
  });
});

// ─── (2) subsequent send · loads session · session advances ────────
describe('sendMessage · subsequent send with existing session', () => {
  it('loads existing session · encodes · does not re-fetch bundle', async () => {
    const alice = await makeParty('alice');
    const bob = await makeParty('bob');
    const { deps, aliceSessionStore, bobBundle } = await makeDeps(alice, bob);
    // Pre-populate a session so we skip X3DH.
    const outbound = await initiateOutboundSession({
      bundle: bobBundle,
      identityProvider: alice.provider,
      identityPub: alice.edPub,
    });
    await aliceSessionStore.saveSession(bob.id, outbound.session);

    mockRequest.mockImplementation(async (path: string) => {
      if (path === '/messages/send') return { status: 'ok', delivery_receipt_id: 'rcpt-2' };
      throw new Error(`unexpected path ${path}`);
    });

    const { result } = await renderHook(() => useNormalConversationWithDeps(bob.id, bob.id, deps));

    await act(async () => {
      await result.current.sendMessage('second');
    });

    const after = await aliceSessionStore.loadSession(bob.id);
    expect(after!.sendChain.messageNumber).toBe(outbound.session.sendChain.messageNumber + 1);
    // No /prekeys fetch — only /messages/send.
    const paths = mockRequest.mock.calls.map((c) => c[0] as string);
    expect(paths).toEqual(['/messages/send']);
    // 상대 identity 그대로 — 다시 보내기 없음.
    expect(mockIdentityRotated).not.toHaveBeenCalled();
  });

  it('상대가 identity 를 갈았으면(Android 재설치) 새로 맺어 보내고 최근 메시지 다시 보내기를 부른다', async () => {
    const alice = await makeParty('alice');
    const bob = await makeParty('bob');
    const { deps, aliceSessionStore, bobBundle } = await makeDeps(alice, bob);
    const outbound = await initiateOutboundSession({
      bundle: bobBundle,
      identityProvider: alice.provider,
      identityPub: alice.edPub,
    });
    await aliceSessionStore.saveSession(bob.id, outbound.session);
    // bob 이 앱을 지우고 다시 깔았다 — 서버에는 새 identity · 새 번들.
    const bobAgain = await makeParty('bob');
    const republished = await publishBundleFor(bobAgain, new InMemoryPrekeyStore());
    deps.identityLookup = async (userId) =>
      userId === bob.id ? new Uint8Array(bobAgain.edPub) : null;

    mockRequest.mockImplementation(async (path: string) => {
      if (path === `/prekeys/${bob.id}`) return bundleToWire(republished.bundle);
      if (path === '/messages/send') return { status: 'ok', delivery_receipt_id: 'rcpt-rot' };
      throw new Error(`unexpected path ${path}`);
    });

    const { result } = await renderHook(() => useNormalConversationWithDeps(bob.id, bob.id, deps));
    await act(async () => {
      await result.current.sendMessage('after reinstall');
    });

    const paths = mockRequest.mock.calls.map((c) => c[0] as string);
    expect(paths).toEqual([`/prekeys/${bob.id}`, '/messages/send']);
    expect(mockIdentityRotated).toHaveBeenCalledTimes(1);
    expect(mockIdentityRotated).toHaveBeenCalledWith(bob.id);
  });
});

// ─── (3) network failure → failed row ─────────────────────────────
describe('sendMessage · network failure', () => {
  it('marks the optimistic row as failed with error message', async () => {
    const alice = await makeParty('alice');
    const bob = await makeParty('bob');
    const { deps, bobBundle } = await makeDeps(alice, bob);
    mockRequest.mockImplementation(async (path: string) => {
      if (path === `/prekeys/${bob.id}`) return bundleToWire(bobBundle);
      throw new Error('network down');
    });

    const { result } = await renderHook(() => useNormalConversationWithDeps(bob.id, bob.id, deps));
    await act(async () => {
      await result.current.sendMessage('will fail');
    });

    await waitFor(() => {
      const msgs = useNormalSignalMessageStore.getState().messagesByConversation.get(bob.id) ?? [];
      expect(msgs.length).toBeGreaterThan(0);
      const row = msgs[msgs.length - 1]!;
      expect(row.status).toBe('failed');
      expect(row.errorMessage).toContain('network down');
    });
  });
});

// ─── (4) retry after failure → success ────────────────────────────
describe('retryMessage · restore pending then send', () => {
  it('retries a failed message with same messageId and succeeds', async () => {
    const alice = await makeParty('alice');
    const bob = await makeParty('bob');
    const { deps, bobBundle } = await makeDeps(alice, bob);

    let sendCalls = 0;
    mockRequest.mockImplementation(async (path: string) => {
      if (path === `/prekeys/${bob.id}`) return bundleToWire(bobBundle);
      if (path === '/messages/send') {
        sendCalls++;
        if (sendCalls === 1) throw new Error('flake');
        return { status: 'ok', delivery_receipt_id: 'rcpt-retry' };
      }
      throw new Error(`unexpected ${path}`);
    });

    const { result } = await renderHook(() => useNormalConversationWithDeps(bob.id, bob.id, deps));
    await act(async () => {
      await result.current.sendMessage('flaky');
    });

    let failedId: string | null = null;
    await waitFor(() => {
      const msgs = useNormalSignalMessageStore.getState().messagesByConversation.get(bob.id) ?? [];
      const row = msgs[msgs.length - 1]!;
      expect(row.status).toBe('failed');
      failedId = row.messageId;
    });
    expect(failedId).not.toBeNull();

    await act(async () => {
      await result.current.retryMessage(failedId!);
    });

    await waitFor(() => {
      const msgs = useNormalSignalMessageStore.getState().messagesByConversation.get(bob.id) ?? [];
      const row = msgs.find((m) => m.messageId === failedId);
      expect(row?.status).toBe('sent');
    });
  });
});

// ─── 메시지 수정본은 원격 알림 없이 (2026-10-31 · `NormalSendOptions.silent`) ─────
//
// 수정은 새 메시지가 아닌데, 상대 폰이 잠겨 있으면 "새 메시지" 배너 · 소리 · 아이콘 숫자가 한 번 더
// 떴다. 화면은 수정본에만 `{ silent: true }` 를 넘기고, 다시 보내는 수정본도 같은 표시로 나간다.
describe('sendMessage · silent (메시지 수정본)', () => {
  async function withSession() {
    const alice = await makeParty('alice');
    const bob = await makeParty('bob');
    const { deps, aliceSessionStore, bobBundle } = await makeDeps(alice, bob);
    const outbound = await initiateOutboundSession({
      bundle: bobBundle,
      identityProvider: alice.provider,
      identityPub: alice.edPub,
    });
    await aliceSessionStore.saveSession(bob.id, outbound.session);
    return { alice, bob, deps };
  }

  function sentBodies(): Record<string, unknown>[] {
    return mockRequest.mock.calls
      .filter((c) => c[0] === '/messages/send')
      .map((c) => (c[1] as { body: Record<string, unknown> }).body);
  }

  it('silent 로 보낸 것만 요청 본문에 silent: true — 보통 메시지는 그 칸이 없다', async () => {
    const { bob, deps } = await withSession();
    mockRequest.mockImplementation(async (path: string) => {
      if (path === '/messages/send') return { status: 'ok', delivery_receipt_id: 'rcpt-s' };
      throw new Error(`unexpected path ${path}`);
    });

    const { result } = await renderHook(() => useNormalConversationWithDeps(bob.id, bob.id, deps));
    await act(async () => {
      await result.current.sendMessage('고친 글', { silent: true });
    });
    await act(async () => {
      await result.current.sendMessage('보통 글');
    });

    const bodies = sentBodies();
    expect(bodies).toHaveLength(2);
    expect(bodies[0]?.silent).toBe(true);
    expect('silent' in (bodies[1] ?? {})).toBe(false);
  });

  it('못 보낸 수정본을 다시 보낼 때도 silent 로 나간다', async () => {
    const { alice, bob, deps } = await withSession();
    let sendCalls = 0;
    mockRequest.mockImplementation(async (path: string) => {
      if (path === '/messages/send') {
        sendCalls += 1;
        if (sendCalls === 1) throw new Error('flake');
        return { status: 'ok', delivery_receipt_id: 'rcpt-r' };
      }
      throw new Error(`unexpected path ${path}`);
    });

    const { result } = await renderHook(() => useNormalConversationWithDeps(bob.id, bob.id, deps));
    const edit = encodeEditBodyText({ messageId: 'm-orig', senderId: alice.id }, '7시', '8시');
    let editId = '';
    await act(async () => {
      editId = await result.current.sendMessage(edit, { silent: true });
    });
    await waitFor(() => {
      const row = (
        useNormalSignalMessageStore.getState().messagesByConversation.get(bob.id) ?? []
      ).find((m) => m.messageId === editId);
      expect(row?.status).toBe('failed');
    });
    await act(async () => {
      await result.current.retryMessage(editId);
    });

    const bodies = sentBodies();
    expect(bodies).toHaveLength(2);
    expect(bodies.every((b) => b.silent === true)).toBe(true);
  });
});

// ─── (4a) 회귀 고정 · 재시도가 outer messageId 를 행 id 에서 복원한다 ─────
//
// 예전엔 retry 가 `sendViaPipeline(messageId, bodyText)` 로 externalMessageId 를
// 안 넘겨서 codec 이 makeMessageId() 로 새 16B 를 뽑았다. 그러면 화면의 행 id 와
// 실제로 나간 봉투 id 가 갈려서, 이후 삭제/수정/3초펑 시그널이 상대 쪽에서 no-op
// 이 되고 미디어 행은 mediaSeal AD 와 어긋나 첨부가 아예 안 열렸다. 타입체크로는
// 안 잡히고 두 기기를 붙여 봐야만 드러나는 종류라 여기서 못박아 둔다.
describe('retryMessage · outer messageId 복원 (회귀 방지)', () => {
  it('재시도가 첫 발송과 동일한 outer messageId 로 다시 나간다', async () => {
    const alice = await makeParty('alice');
    const bob = await makeParty('bob');
    const { deps, aliceSessionStore, bobBundle } = await makeDeps(alice, bob);

    // 세션을 미리 심어 X3DH 첫 봉투 경로를 건너뛴다 — 그래야 두 번의 전송이 모두
    // `SignalEnvelopeCodec.encode` 를 타고, 넘어간 messageId 를 한 자리에서 본다.
    const outbound = await initiateOutboundSession({
      bundle: bobBundle,
      identityProvider: alice.provider,
      identityPub: alice.edPub,
    });
    await aliceSessionStore.saveSession(bob.id, outbound.session);

    let sendCalls = 0;
    mockRequest.mockImplementation(async (path: string) => {
      if (path === '/messages/send') {
        sendCalls++;
        if (sendCalls === 1) throw new Error('flake');
        return { status: 'ok', delivery_receipt_id: 'rcpt-retry-id' };
      }
      throw new Error(`unexpected ${path}`);
    });

    const encodeSpy = jest.spyOn(SignalEnvelopeCodec.prototype, 'encode');
    try {
      const { result } = await renderHook(() =>
        useNormalConversationWithDeps(bob.id, bob.id, deps),
      );
      await act(async () => {
        await result.current.sendMessage('flaky');
      });

      let failedId = '';
      await waitFor(() => {
        const msgs =
          useNormalSignalMessageStore.getState().messagesByConversation.get(bob.id) ?? [];
        const row = msgs[msgs.length - 1]!;
        expect(row.status).toBe('failed');
        failedId = row.messageId;
      });

      await act(async () => {
        await result.current.retryMessage(failedId);
      });

      expect(encodeSpy).toHaveBeenCalledTimes(2);
      const firstOpts = encodeSpy.mock.calls[0]![3];
      const retryOpts = encodeSpy.mock.calls[1]![3];
      expect(firstOpts?.messageId).toBeDefined();
      expect(retryOpts?.messageId).toBeDefined();
      // 재시도 봉투 id === 행 id === 첫 발송 봉투 id.
      expect(messageIdBytesToHex(retryOpts!.messageId!)).toBe(failedId);
      expect(Array.from(retryOpts!.messageId!)).toEqual(Array.from(firstOpts!.messageId!));
    } finally {
      encodeSpy.mockRestore();
    }
  });

  it('hex 가 아닌 옛 `local-…` 행은 복원할 id 가 없어 새로 뽑는다', async () => {
    const alice = await makeParty('alice');
    const bob = await makeParty('bob');
    const { deps, aliceSessionStore, bobBundle } = await makeDeps(alice, bob);
    const outbound = await initiateOutboundSession({
      bundle: bobBundle,
      identityProvider: alice.provider,
      identityPub: alice.edPub,
    });
    await aliceSessionStore.saveSession(bob.id, outbound.session);

    // 행 id 를 hex 로 통일하기 전 버전이 DB 에 남긴 실패 행.
    const dao = await bindFreshInMemoryDao();
    const legacyId = 'local-1700000000000-deadbeef';
    await dao.insertMessage({
      messageId: legacyId,
      conversationId: bob.id,
      senderId: alice.id,
      recipientId: bob.id,
      bodyText: 'legacy row',
      timestamp: 1_700_000_000_000,
      status: 'failed',
    });

    mockRequest.mockImplementation(async (path: string) => {
      if (path === '/messages/send') return { status: 'ok', delivery_receipt_id: 'rcpt-legacy' };
      throw new Error(`unexpected ${path}`);
    });

    const encodeSpy = jest.spyOn(SignalEnvelopeCodec.prototype, 'encode');
    try {
      const { result } = await renderHook(() =>
        useNormalConversationWithDeps(bob.id, bob.id, deps),
      );
      // 마운트 시 loadConversation 이 DB 에서 hydrate 될 때까지 기다린다.
      await waitFor(() => {
        expect(result.current.messages.some((m) => m.messageId === legacyId)).toBe(true);
      });

      await act(async () => {
        await result.current.retryMessage(legacyId);
      });

      expect(encodeSpy).toHaveBeenCalledTimes(1);
      // externalMessageId 미전달 → codec 이 자체 생성 (복원할 16B 가 애초에 없다).
      expect(encodeSpy.mock.calls[0]![3]).toBeUndefined();
    } finally {
      encodeSpy.mockRestore();
    }
  });
});

// ─── (4b) sendMediaMessage · sentinel-encoded body · pipeline hit ─
describe('sendMediaMessage · media path threads the pre-computed messageId', () => {
  it('builds a sentinel-encoded optimistic row and POSTs via the pipeline', async () => {
    const alice = await makeParty('alice');
    const bob = await makeParty('bob');
    const { deps, aliceSessionStore, bobBundle } = await makeDeps(alice, bob);

    mockRequest.mockImplementation(async (path: string, opts?: { method?: string }) => {
      if (path === `/prekeys/${bob.id}`) return bundleToWire(bobBundle);
      if (path === '/messages/send' && opts?.method === 'POST') {
        return { status: 'ok', delivery_receipt_id: 'rcpt-media' };
      }
      throw new Error(`unexpected api call: ${path}`);
    });

    const { result } = await renderHook(() => useNormalConversationWithDeps(bob.id, bob.id, deps));

    // Minimal MediaBody · shape parity with real `uploadNormalMedia` output.
    const mediaBody = {
      contentType: 'image/jpeg' as const,
      originalSize: 100,
      attachmentId: 'srv-att-media',
      digest: new Uint8Array(32).fill(1),
      mediaKey: new Uint8Array(32).fill(2),
      mediaNonce: new Uint8Array(12).fill(3),
    };
    const messageId = new Uint8Array(16).fill(0xab);

    await act(async () => {
      await result.current.sendMediaMessage({ mediaBody, messageId });
    });

    // Session should have advanced (send happened).
    const saved = await aliceSessionStore.loadSession(bob.id);
    expect(saved).not.toBeNull();
    expect(saved!.sendChain.messageNumber).toBe(1);

    // Optimistic row · sentinel prefix on bodyText · messageId is hex form of
    // the caller-supplied 16B messageId.
    await waitFor(() => {
      const msgs = useNormalSignalMessageStore.getState().messagesByConversation.get(bob.id) ?? [];
      const row = msgs[msgs.length - 1]!;
      expect(row.status).toBe('sent');
      expect(row.bodyText?.startsWith('\x1EMEDIA\x1E')).toBe(true);
      expect(row.mediaAttachmentId).toBe('srv-att-media');
      expect(row.mediaContentType).toBe('image/jpeg');
      expect(row.mediaOriginalSize).toBe(100);
      // messageId hex form: 32 chars, all 'ab'.
      expect(row.messageId).toBe('ab'.repeat(16));
    });

    // Two API calls: bundle fetch + send.
    const paths = mockRequest.mock.calls.map((c) => c[0] as string);
    expect(paths).toEqual([`/prekeys/${bob.id}`, '/messages/send']);
  });

  // 3초펑 미디어 (비밀 1:1 이 쓰는 경로) — 타이머 껍질은 **wire 평문에만** 씌우고,
  // 옵티미스틱 row 는 미디어 sentinel 그대로여야 한다. row 가 껍질째면 말풍선의
  // `isMediaBodyText` 분기가 sentinel 원문을 그대로 찍는다.
  it('ttlSec wraps the wire plaintext only — optimistic row keeps the bare media sentinel', async () => {
    const alice = await makeParty('alice');
    const bob = await makeParty('bob');
    const { deps, bobBundle } = await makeDeps(alice, bob);

    mockRequest.mockImplementation(async (path: string, opts?: { method?: string }) => {
      if (path === `/prekeys/${bob.id}`) return bundleToWire(bobBundle);
      if (path === '/messages/send' && opts?.method === 'POST') {
        return { status: 'ok', delivery_receipt_id: 'rcpt-media-ttl' };
      }
      throw new Error(`unexpected api call: ${path}`);
    });

    const { result } = await renderHook(() => useNormalConversationWithDeps(bob.id, bob.id, deps));

    // 첫 발송은 `encodeFirstEnvelope` 가 codec 을 우회한다 — 세션을 먼저 만들어
    // 두 번째 발송(SignalEnvelopeCodec.encode)의 평문 인자를 스파이로 잡는다.
    await act(async () => {
      await result.current.sendMessage('bootstrap-session');
    });

    const mediaBody = {
      contentType: 'image/jpeg' as const,
      originalSize: 100,
      attachmentId: 'srv-att-ttl',
      digest: new Uint8Array(32).fill(4),
      mediaKey: new Uint8Array(32).fill(5),
      mediaNonce: new Uint8Array(12).fill(6),
    };
    const messageId = new Uint8Array(16).fill(0xcd);

    const encodeSpy = jest.spyOn(SignalEnvelopeCodec.prototype, 'encode');
    try {
      await act(async () => {
        await result.current.sendMediaMessage({ mediaBody, messageId, ttlSec: 3 });
      });

      expect(encodeSpy).toHaveBeenCalledTimes(1);
      const plaintext = new TextDecoder().decode(encodeSpy.mock.calls[0]![1] as Uint8Array);
      // wire: TTL 껍질이 가장 바깥, 벗기면 미디어 sentinel 이 그대로 남는다 —
      // 수신측 구독 층(decodedToRow)이 이 껍질로 rememberTtl 을 건다.
      const decoded = decodeTtlBodyText(plaintext);
      expect(decoded?.sec).toBe(3);
      expect(decoded?.body.startsWith('\x1EMEDIA\x1E')).toBe(true);
    } finally {
      encodeSpy.mockRestore();
    }

    // row: 껍질 없음 — 발신측 렌더·재시도 경로가 기존과 완전히 동일하게 남는다.
    await waitFor(() => {
      const msgs = useNormalSignalMessageStore.getState().messagesByConversation.get(bob.id) ?? [];
      const row = msgs.find((m) => m.messageId === 'cd'.repeat(16));
      expect(row?.status).toBe('sent');
      expect(row?.bodyText?.startsWith('\x1EMEDIA\x1E')).toBe(true);
    });
  });
});

// ─── (5) senderIdentityPrivProvider missing → provider-path fallback ───
// M9 refactor: raw-priv provider 는 · Jest fixture 전용 · 미주입시 · 자동으로
// `identityProvider.sign` 경로 사용 (하드웨어 Keystore/Keychain 프로덕션과 · 동일).
// 따라서 · 이 시나리오는 · 더 이상 · 하드 실패가 아니고 · 정상 성공 경로.
describe('sendMessage · missing sender priv provider (provider fallback)', () => {
  it('falls back to identityProvider.sign · sends successfully', async () => {
    const alice = await makeParty('alice');
    const bob = await makeParty('bob');
    const { deps, bobBundle } = await makeDeps(alice, bob);
    const strippedDeps: NormalConversationDeps = { ...deps };
    delete strippedDeps.senderIdentityPrivProvider;

    mockRequest.mockImplementation(async (path: string, opts?: { method?: string }) => {
      if (path === `/prekeys/${bob.id}`) return bundleToWire(bobBundle);
      if (path === '/messages/send' && opts?.method === 'POST') {
        return { status: 'ok', delivery_receipt_id: 'rcpt-fb' };
      }
      throw new Error(`unexpected api call: ${path}`);
    });

    const { result } = await renderHook(() =>
      useNormalConversationWithDeps(bob.id, bob.id, strippedDeps),
    );
    await act(async () => {
      await result.current.sendMessage('provider-path');
    });
    await waitFor(() => {
      const msgs = useNormalSignalMessageStore.getState().messagesByConversation.get(bob.id) ?? [];
      const row = msgs[msgs.length - 1]!;
      expect(row.status).toBe('sent');
    });
  });
});

// ─── WS handler tests · via __processDeliveryForTest ────────────────

/**
 * Build an outbound wire from Alice → Bob.
 * First send: uses `encodeFirstEnvelope` (embeds ekPub + one_time_prekey_id).
 * Subsequent sends: uses SignalEnvelopeCodec.encode (no ekPub · matches Phase 1 codec contract).
 */
async function makeInboundFrame(opts: {
  alice: Party;
  bob: Party;
  bobBundle: PreKeyBundle;
  aliceSessionStore: InMemorySessionStore;
  aliceCodec: SignalEnvelopeCodec;
  plaintext: string;
  now: number;
}): Promise<Uint8Array> {
  const existing = await opts.aliceSessionStore.loadSession(opts.bob.id);
  if (existing === null) {
    const outbound = await initiateOutboundSession({
      bundle: opts.bobBundle,
      identityProvider: opts.alice.provider,
      identityPub: opts.alice.edPub,
    });
    const first = await encodeFirstEnvelope({
      session: outbound.session,
      plaintext: new TextEncoder().encode(opts.plaintext),
      ekPub: outbound.ekPub,
      usedOneTimePrekeyId: outbound.usedOneTimePrekeyId,
      senderId: opts.alice.id,
      senderIdentityPub: opts.alice.edPub,
      senderIdentityPriv: new Uint8Array(opts.alice.edPriv),
      recipientId: opts.bob.id,
      recipientIdentityPub: opts.bob.edPub,
      timestamp: opts.now,
    });
    await opts.aliceSessionStore.saveSession(opts.bob.id, first.sessionNext);
    return first.wire;
  }
  const { wire, sessionNext } = await opts.aliceCodec.encode(
    opts.bob.id,
    new TextEncoder().encode(opts.plaintext),
    existing,
  );
  await opts.aliceSessionStore.saveSession(opts.bob.id, sessionNext);
  return wire;
}

// ─── (5.5) Sealed Sender 사칭 · 세션 하이재킹 방어 (2026-08-06 감사 fix) ──
describe('normal-message-ws · 신원 연속성 강제', () => {
  it('제3자가 alice 를 사칭한 첫봉투로 기존 alice 세션을 파괴하지 못한다', async () => {
    const alice = await makeParty('alice');
    const bob = await makeParty('bob');
    const mallory = await makeParty('mallory');

    const bobPrekeyStore = new InMemoryPrekeyStore();
    const bobSessionStore = new InMemorySessionStore();
    const published = await publishBundleFor(bob, bobPrekeyStore);

    const baseConfig = (): NormalMessageWsConfig => ({
      currentUserId: bob.id,
      identityProvider: bob.provider,
      sessionStore: bobSessionStore,
      prekeyStore: bobPrekeyStore,
      respondPrekeyMaterial: {
        loadRespondMaterial: async () => ({
          bobIdentityPub: new Uint8Array(bob.edPub),
          bobSignedPrekeyPriv: new Uint8Array(published.spkPriv),
          bobSignedPrekeyPub: new Uint8Array(published.spkPub),
        }),
      },
      // 서버 등록 identity — alice 의 진짜 키. mallory 키는 여기 없다.
      identityLookup: async (id) => (id === alice.id ? new Uint8Array(alice.edPub) : null),
      now: () => 1_700_000_500_000,
      onDecodedMessage: () => {},
    });

    // 1. 진짜 Alice 가 첫 메시지를 보내 세션이 수립된다.
    const aliceSessionStore = new InMemorySessionStore();
    const aliceCodec = new SignalEnvelopeCodec({
      identityProvider: alice.provider,
      senderId: alice.id,
      recipientLookup: async (id) => (id === bob.id ? new Uint8Array(bob.edPub) : null),
      now: () => 1_700_000_500_000,
      senderIdentityPrivProvider: async () => new Uint8Array(alice.edPriv),
    });
    const realWire = await makeInboundFrame({
      alice,
      bob,
      bobBundle: published.bundle,
      aliceSessionStore,
      aliceCodec,
      plaintext: 'real alice',
      now: 1_700_000_500_000,
    });
    const got: string[] = [];
    const cfg1 = baseConfig();
    cfg1.onDecodedMessage = (msg) => {
      got.push(new TextDecoder().decode(msg.plaintext));
    };
    await __processDeliveryForTest(cfg1, {
      type: 'message_delivery',
      delivery_receipt_id: 'rc-real',
      envelope_base64: bytesToBase64(realWire),
    });
    expect(got).toEqual(['real alice']);
    const sessionAfterReal = await bobSessionStore.loadSession(alice.id);
    expect(sessionAfterReal).not.toBeNull();

    // 2. Mallory 가 자기 키쌍으로 `senderId='alice'` cert 를 만들어 첫봉투를 보낸다.
    //    (cert 는 self-signed 라 서명 검증은 통과한다 — 그게 이 취약점의 전제였다.)
    const republished = await publishBundleFor(bob, bobPrekeyStore);
    const evil = await initiateOutboundSession({
      bundle: republished.bundle,
      identityProvider: mallory.provider,
      identityPub: mallory.edPub,
    });
    const evilFrame = await encodeFirstEnvelope({
      session: evil.session,
      plaintext: new TextEncoder().encode('i am alice'),
      ekPub: evil.ekPub,
      usedOneTimePrekeyId: evil.usedOneTimePrekeyId,
      senderId: alice.id, // ← 사칭
      senderIdentityPub: mallory.edPub, // ← 실제로는 mallory 키
      senderIdentityPriv: new Uint8Array(mallory.edPriv),
      recipientId: bob.id,
      recipientIdentityPub: bob.edPub,
      timestamp: 1_700_000_600_000,
    });

    const errors: Error[] = [];
    const cfg2 = baseConfig();
    cfg2.onDecodedMessage = (msg) => {
      got.push(new TextDecoder().decode(msg.plaintext));
    };
    cfg2.onError = (err) => {
      errors.push(err);
    };
    const rotatedOnEvil = jest.fn();
    cfg2.onPeerIdentityRotated = rotatedOnEvil;
    await __processDeliveryForTest(cfg2, {
      type: 'message_delivery',
      delivery_receipt_id: 'rc-evil',
      envelope_base64: bytesToBase64(evilFrame.wire),
    });

    // 사칭 메시지는 표시되지 않는다.
    expect(got).toEqual(['real alice']);
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('identity mismatch');
    // 그리고 진짜 Alice 세션이 살아 있다 (덮어쓰기 실패).
    const sessionAfterEvil = await bobSessionStore.loadSession(alice.id);
    expect(sessionAfterEvil?.associatedData).toEqual(sessionAfterReal?.associatedData);
    // ACK 도 하지 않는다.
    expect(mockChatSocketSend).not.toHaveBeenCalledWith({ delivery_receipt_id: 'rc-evil' });
    // 사칭은 identity 회전이 아니다 — 다시 보내기를 부르지 않는다.
    expect(rotatedOnEvil).not.toHaveBeenCalled();
  });

  it('alice 가 재설치해 새 identity(서버 등록 키와 일치)로 오면 받고, 다시 보내기를 알린다', async () => {
    const alice = await makeParty('alice');
    const bob = await makeParty('bob');
    const bobPrekeyStore = new InMemoryPrekeyStore();
    const bobSessionStore = new InMemorySessionStore();
    const published = await publishBundleFor(bob, bobPrekeyStore);
    let spk = published;
    let serverAlicePub = new Uint8Array(alice.edPub);
    const rotated = jest.fn();
    const errors: string[] = [];
    const got: string[] = [];
    const config = (): NormalMessageWsConfig => ({
      currentUserId: bob.id,
      identityProvider: bob.provider,
      sessionStore: bobSessionStore,
      prekeyStore: bobPrekeyStore,
      respondPrekeyMaterial: {
        loadRespondMaterial: async () => ({
          bobIdentityPub: new Uint8Array(bob.edPub),
          bobSignedPrekeyPriv: new Uint8Array(spk.spkPriv),
          bobSignedPrekeyPub: new Uint8Array(spk.spkPub),
        }),
      },
      identityLookup: async (id) => (id === alice.id ? serverAlicePub : null),
      now: () => 1_700_000_500_000,
      onDecodedMessage: (msg) => {
        got.push(new TextDecoder().decode(msg.plaintext));
      },
      onPeerIdentityRotated: rotated,
      onError: (err) => {
        errors.push(err.message);
      },
    });
    const recipientLookup = async (id: string) =>
      id === bob.id ? new Uint8Array(bob.edPub) : null;

    const first = await makeInboundFrame({
      alice,
      bob,
      bobBundle: published.bundle,
      aliceSessionStore: new InMemorySessionStore(),
      aliceCodec: new SignalEnvelopeCodec({
        identityProvider: alice.provider,
        senderId: alice.id,
        recipientLookup,
        now: () => 1_700_000_500_000,
      }),
      plaintext: 'before',
      now: 1_700_000_500_000,
    });
    await __processDeliveryForTest(config(), {
      type: 'message_delivery',
      delivery_receipt_id: 'rc-before',
      envelope_base64: bytesToBase64(first),
    });
    expect(rotated).not.toHaveBeenCalled();

    // alice 가 앱을 지우고 다시 깔았다 — 새 identity 가 서버에 등록됐다.
    const aliceAgain = await makeParty('alice');
    serverAlicePub = new Uint8Array(aliceAgain.edPub);
    spk = await publishBundleFor(bob, bobPrekeyStore);
    const again = await makeInboundFrame({
      alice: aliceAgain,
      bob,
      // OTP 는 빼고 — 같은 id(501)의 직전 pop 이 잠깐 캐시돼 있다 (`popOneTimePrekeyForRespond`).
      bobBundle: { ...spk.bundle, oneTimePrekeyPub: null, oneTimePrekeyId: null },
      aliceSessionStore: new InMemorySessionStore(),
      aliceCodec: new SignalEnvelopeCodec({
        identityProvider: aliceAgain.provider,
        senderId: alice.id,
        recipientLookup,
        now: () => 1_700_000_600_000,
      }),
      plaintext: 'after reinstall',
      now: 1_700_000_600_000,
    });
    await __processDeliveryForTest(config(), {
      type: 'message_delivery',
      delivery_receipt_id: 'rc-after',
      envelope_base64: bytesToBase64(again),
    });

    expect(errors).toEqual([]);
    expect(got).toEqual(['before', 'after reinstall']);
    expect(rotated).toHaveBeenCalledTimes(1);
    expect(rotated).toHaveBeenCalledWith(alice.id);
  });
});

// ─── (6) WS handler decodes a single message ────────────────────────
describe('normal-message-ws · single message decode + ack', () => {
  it('decodes a first-receive frame via X3DH respond and acks the server', async () => {
    const alice = await makeParty('alice');
    const bob = await makeParty('bob');

    // Bob-side stores.
    const bobPrekeyStore = new InMemoryPrekeyStore();
    const bobSessionStore = new InMemorySessionStore();
    const published = await publishBundleFor(bob, bobPrekeyStore);

    // Alice-side (send).
    const aliceSessionStore = new InMemorySessionStore();
    const aliceCodec = new SignalEnvelopeCodec({
      identityProvider: alice.provider,
      senderId: alice.id,
      recipientLookup: async (id) => (id === bob.id ? new Uint8Array(bob.edPub) : null),
      now: () => 1_700_000_500_000,
      senderIdentityPrivProvider: async () => new Uint8Array(alice.edPriv),
    });
    const wire = await makeInboundFrame({
      alice,
      bob,
      bobBundle: published.bundle,
      aliceSessionStore,
      aliceCodec,
      plaintext: 'first hello',
      now: 1_700_000_500_000,
    });

    // WS handler config for Bob.
    const decoded: string[] = [];
    const config: NormalMessageWsConfig = {
      currentUserId: bob.id,
      identityProvider: bob.provider,
      sessionStore: bobSessionStore,
      prekeyStore: bobPrekeyStore,
      respondPrekeyMaterial: {
        loadRespondMaterial: async () => ({
          bobIdentityPub: new Uint8Array(bob.edPub),
          bobSignedPrekeyPriv: new Uint8Array(published.spkPriv),
          bobSignedPrekeyPub: new Uint8Array(published.spkPub),
        }),
      },
      identityLookup: async (id) => (id === alice.id ? new Uint8Array(alice.edPub) : null),
      now: () => 1_700_000_500_000,
      onDecodedMessage: (msg) => {
        decoded.push(new TextDecoder().decode(msg.plaintext));
      },
    };

    await __processDeliveryForTest(config, {
      type: 'message_delivery',
      delivery_receipt_id: 'rc-1',
      envelope_base64: bytesToBase64(wire),
    });

    expect(decoded).toEqual(['first hello']);
    // OTP consumed → store empty.
    expect(await bobPrekeyStore.countAvailableOneTimePrekeys()).toBe(0);
    // Session persisted.
    expect(await bobSessionStore.loadSession(alice.id)).not.toBeNull();
    // ack frame was sent.
    expect(mockChatSocketSend).toHaveBeenCalledWith({
      delivery_receipt_id: 'rc-1',
    });
  });

  it('서버가 다이내믹 아일랜드로 알린 봉투(live_activity_alerted)는 그 표시를 그대로 넘긴다 (2026-10-27)', async () => {
    const alice = await makeParty('alice');
    const bob = await makeParty('bob');

    // Bob-side stores.
    const bobPrekeyStore = new InMemoryPrekeyStore();
    const bobSessionStore = new InMemorySessionStore();
    const published = await publishBundleFor(bob, bobPrekeyStore);

    // Alice-side (send).
    const aliceSessionStore = new InMemorySessionStore();
    const aliceCodec = new SignalEnvelopeCodec({
      identityProvider: alice.provider,
      senderId: alice.id,
      recipientLookup: async (id) => (id === bob.id ? new Uint8Array(bob.edPub) : null),
      now: () => 1_700_000_500_000,
      senderIdentityPrivProvider: async () => new Uint8Array(alice.edPriv),
    });
    const wire = await makeInboundFrame({
      alice,
      bob,
      bobBundle: published.bundle,
      aliceSessionStore,
      aliceCodec,
      plaintext: 'first hello',
      now: 1_700_000_500_000,
    });

    // WS handler config for Bob.
    const decoded: string[] = [];
    const alertedFlags: (boolean | undefined)[] = [];
    const config: NormalMessageWsConfig = {
      currentUserId: bob.id,
      identityProvider: bob.provider,
      sessionStore: bobSessionStore,
      prekeyStore: bobPrekeyStore,
      respondPrekeyMaterial: {
        loadRespondMaterial: async () => ({
          bobIdentityPub: new Uint8Array(bob.edPub),
          bobSignedPrekeyPriv: new Uint8Array(published.spkPriv),
          bobSignedPrekeyPub: new Uint8Array(published.spkPub),
        }),
      },
      identityLookup: async (id) => (id === alice.id ? new Uint8Array(alice.edPub) : null),
      now: () => 1_700_000_500_000,
      onDecodedMessage: (msg) => {
        decoded.push(new TextDecoder().decode(msg.plaintext));
        alertedFlags.push(msg.liveActivityAlerted);
      },
    };

    await __processDeliveryForTest(config, {
      type: 'message_delivery',
      delivery_receipt_id: 'rc-1',
      envelope_base64: bytesToBase64(wire),
      live_activity_alerted: true,
    });

    expect(decoded).toEqual(['first hello']);
    expect(alertedFlags).toEqual([true]);
    // OTP consumed → store empty.
    expect(await bobPrekeyStore.countAvailableOneTimePrekeys()).toBe(0);
    // Session persisted.
    expect(await bobSessionStore.loadSession(alice.id)).not.toBeNull();
    // ack frame was sent.
    expect(mockChatSocketSend).toHaveBeenCalledWith({
      delivery_receipt_id: 'rc-1',
    });
  });
});

// ─── (7) WS handler decodes multiple messages · session persists ────
describe('normal-message-ws · multiple messages in sequence', () => {
  it('decodes two consecutive messages and each session state persists', async () => {
    const alice = await makeParty('alice');
    const bob = await makeParty('bob');

    const bobPrekeyStore = new InMemoryPrekeyStore();
    const bobSessionStore = new InMemorySessionStore();
    const published = await publishBundleFor(bob, bobPrekeyStore);

    const aliceSessionStore = new InMemorySessionStore();
    const aliceCodec = new SignalEnvelopeCodec({
      identityProvider: alice.provider,
      senderId: alice.id,
      recipientLookup: async (id) => (id === bob.id ? new Uint8Array(bob.edPub) : null),
      now: () => 1,
      senderIdentityPrivProvider: async () => new Uint8Array(alice.edPriv),
    });

    const wire1 = await makeInboundFrame({
      alice,
      bob,
      bobBundle: published.bundle,
      aliceSessionStore,
      aliceCodec,
      plaintext: 'msg-1',
      now: 1,
    });
    const wire2 = await makeInboundFrame({
      alice,
      bob,
      bobBundle: published.bundle,
      aliceSessionStore,
      aliceCodec,
      plaintext: 'msg-2',
      now: 2,
    });

    const decoded: string[] = [];
    const config: NormalMessageWsConfig = {
      currentUserId: bob.id,
      identityProvider: bob.provider,
      sessionStore: bobSessionStore,
      prekeyStore: bobPrekeyStore,
      respondPrekeyMaterial: {
        loadRespondMaterial: async () => ({
          bobIdentityPub: new Uint8Array(bob.edPub),
          bobSignedPrekeyPriv: new Uint8Array(published.spkPriv),
          bobSignedPrekeyPub: new Uint8Array(published.spkPub),
        }),
      },
      identityLookup: async (id) => (id === alice.id ? new Uint8Array(alice.edPub) : null),
      now: () => 1,
      onDecodedMessage: (m) => {
        decoded.push(new TextDecoder().decode(m.plaintext));
      },
    };

    await __processDeliveryForTest(config, {
      type: 'message_delivery',
      delivery_receipt_id: 'r-1',
      envelope_base64: bytesToBase64(wire1),
    });
    // 세션이 이미 있는 메시지는 신원키 DH 를 **한 번만** 쓴다 — 바깥 봉투를 한 번 열고
    // 그 결과로 복호한다 (예전엔 codec.decode 가 같은 봉투를 다시 열어 두 번이었다 ·
    // Android StrongBox 왕복이 메시지마다 하나 더 붙었다).
    const dhSpy = jest.spyOn(bob.provider, 'dh');
    await __processDeliveryForTest(config, {
      type: 'message_delivery',
      delivery_receipt_id: 'r-2',
      envelope_base64: bytesToBase64(wire2),
    });
    expect(dhSpy).toHaveBeenCalledTimes(1);
    dhSpy.mockRestore();
    expect(decoded).toEqual(['msg-1', 'msg-2']);
    expect(mockChatSocketSend).toHaveBeenCalledTimes(2);

    // 같은 봉투가 다른 영수증으로 또 온다 — 보내다 죽은 메시지의 첫 사본이 서버에 남아 있다가
    // 자동 재전송본보다 늦게 도착한 경우(2026-10-21 실기기). 이미 쓴 메시지 번호라 영영 못
    // 연다 — NO-ACK 로 두면 서버가 접속할 때마다 다시 보냈다. 확인하고 버린다.
    const onError = jest.fn();
    await __processDeliveryForTest(
      { ...config, onError },
      {
        type: 'message_delivery',
        delivery_receipt_id: 'r-2-dup',
        envelope_base64: bytesToBase64(wire2),
      },
    );
    expect(decoded).toEqual(['msg-1', 'msg-2']);
    expect(onError).not.toHaveBeenCalled();
    expect(mockChatSocketSend).toHaveBeenCalledWith({ delivery_receipt_id: 'r-2-dup' });
  });
});

// ─── (8) WS handler · Sealed Sender invalid → onError, no ack ───────
describe('normal-message-ws · bad wire · onError · no ack', () => {
  it('malformed envelope · invokes onError and does not ack', async () => {
    const alice = await makeParty('alice');
    const bob = await makeParty('bob');
    const bobPrekeyStore = new InMemoryPrekeyStore();
    const bobSessionStore = new InMemorySessionStore();
    const published = await publishBundleFor(bob, bobPrekeyStore);

    const onError = jest.fn();
    const config: NormalMessageWsConfig = {
      currentUserId: bob.id,
      identityProvider: bob.provider,
      sessionStore: bobSessionStore,
      prekeyStore: bobPrekeyStore,
      respondPrekeyMaterial: {
        loadRespondMaterial: async () => ({
          bobIdentityPub: new Uint8Array(bob.edPub),
          bobSignedPrekeyPriv: new Uint8Array(published.spkPriv),
          bobSignedPrekeyPub: new Uint8Array(published.spkPub),
        }),
      },
      identityLookup: async (id) => (id === alice.id ? new Uint8Array(alice.edPub) : null),
      now: () => 1,
      onDecodedMessage: jest.fn(),
      onError,
    };

    await __processDeliveryForTest(config, {
      type: 'message_delivery',
      delivery_receipt_id: 'r-bad',
      envelope_base64: 'AAAAAA', // 4 zero bytes · invalid outer envelope
    });
    expect(onError).toHaveBeenCalledTimes(1);
    expect(mockChatSocketSend).not.toHaveBeenCalled();
  });
});

// ─── (11) 비밀 1:1 · 방장별 방 · ct_double v3 발신 ────────────────
/**
 * 발신 봉투가 **방 id 를 헤더(AAD)에 싣는지** 못으로 박는다 (방장별 방 분리 · 6단계).
 *
 * 서버는 비밀 1:1 을 peer 축으로만 릴레이하므로, 받는 쪽이 "어느 방 것인가" 를 알
 * 수 있는 유일한 자리가 이 헤더다. 안 실으면 같은 상대의 두 방 메시지가 한 방으로
 * 섞인다. K_author 축도 같은 방 id 여야 상대의 mint 슬롯과 맞는다.
 */
describe('sendMessage · 비밀 1:1 · ct_double v3 (방 id 헤더)', () => {
  it('방 id 를 봉투 헤더에 싣고 · K_author 도 방 축으로 조회한다', async () => {
    const alice = await makeParty('alice');
    const bob = await makeParty('bob');
    const { deps, bobBundle } = await makeDeps(alice, bob);
    const roomId = secretDirectRoomId(alice.id, bob.id);
    const kAuthor = new Uint8Array(32).fill(9);

    const kauthorAxes: string[] = [];
    const secretDeps: NormalConversationDeps = {
      ...deps,
      secretConversation: {
        conversationId: roomId,
        messageStore: useNormalSignalMessageStore,
      },
      getMyKAuthorBytes: (conversationId: string) => {
        kauthorAxes.push(conversationId);
        return kAuthor;
      },
    };

    const capturedBodies: { envelope_base64?: string; message_kind?: string }[] = [];
    mockRequest.mockImplementation(
      async (path: string, opts?: { method?: string; body?: unknown }) => {
        if (path === `/prekeys/${bob.id}`) return bundleToWire(bobBundle);
        if (path === '/messages/send' && opts?.method === 'POST') {
          capturedBodies.push(opts.body as { envelope_base64?: string; message_kind?: string });
          return { status: 'ok', delivery_receipt_id: 'rcpt-secret' };
        }
        throw new Error(`unexpected api call: ${path}`);
      },
    );

    const { result } = await renderHook(() =>
      useNormalConversationWithDeps(roomId, bob.id, secretDeps),
    );
    await act(async () => {
      await result.current.sendMessage('두 방은 섞이지 않는다');
    });

    // K_author 축 = 방 id (상대 이름이 아니다).
    expect(kauthorAxes).toEqual([roomId]);

    const body = capturedBodies[0];
    expect(body?.message_kind).toBe('secret');
    const wire = base64ToBytesForTest(body?.envelope_base64 ?? '');
    const header = peekCtDoubleHeader(wire);
    expect(header.version).toBe(CT_DOUBLE_VERSION_V3);
    expect(header.authorId).toBe(alice.id);
    // ⭐ 이 한 값이 수신측 라우팅의 전부다.
    expect(header.roomId).toBe(roomId);
  });

  it('방 id 축이 아니면(비밀 그룹 등) 예전처럼 v2 로 낸다 — wire 무변화', async () => {
    const alice = await makeParty('alice');
    const bob = await makeParty('bob');
    const { deps, bobBundle } = await makeDeps(alice, bob);
    const groupish = 'sg_' + 'b'.repeat(16);

    const secretDeps: NormalConversationDeps = {
      ...deps,
      secretConversation: {
        conversationId: groupish,
        messageStore: useNormalSignalMessageStore,
      },
      getMyKAuthorBytes: () => new Uint8Array(32).fill(9),
    };

    const capturedBodies: { envelope_base64?: string }[] = [];
    mockRequest.mockImplementation(
      async (path: string, opts?: { method?: string; body?: unknown }) => {
        if (path === `/prekeys/${bob.id}`) return bundleToWire(bobBundle);
        if (path === '/messages/send' && opts?.method === 'POST') {
          capturedBodies.push(opts.body as { envelope_base64?: string });
          return { status: 'ok', delivery_receipt_id: 'rcpt-v2' };
        }
        throw new Error(`unexpected api call: ${path}`);
      },
    );

    const { result } = await renderHook(() =>
      useNormalConversationWithDeps(groupish, bob.id, secretDeps),
    );
    await act(async () => {
      await result.current.sendMessage('v2 그대로');
    });

    const header = peekCtDoubleHeader(
      base64ToBytesForTest(capturedBodies[0]?.envelope_base64 ?? ''),
    );
    expect(header.version).toBe(CT_DOUBLE_VERSION);
    expect(header.roomId).toBeNull();
  });
});

// ─── 메시지 누락 회귀 (2026-10-20) ──────────────────────────────────
//
// 운영 DB 에서 본 그대로: 상대가 연달아 보낸 세 메시지 중 **가운데 것만** 서버 큐에 남아
// 접속할 때마다 재전송되고 매번 복호에 실패했다. 발신 쪽에 세션 잠금이 없어서 두 번째
// 메시지가 첫 번째와 같은 카운터로 암호화됐기 때문이다.
function bobConfigFor(input: {
  alice: Party;
  bob: Party;
  bobSessionStore: InMemorySessionStore;
  bobPrekeyStore: InMemoryPrekeyStore;
  bobSpkPriv: Uint8Array;
  bobSpkPub: Uint8Array;
  onDecodedMessage: NormalMessageWsConfig['onDecodedMessage'];
}): NormalMessageWsConfig {
  return {
    currentUserId: input.bob.id,
    identityProvider: input.bob.provider,
    sessionStore: input.bobSessionStore,
    prekeyStore: input.bobPrekeyStore,
    respondPrekeyMaterial: {
      loadRespondMaterial: async () => ({
        bobIdentityPub: new Uint8Array(input.bob.edPub),
        bobSignedPrekeyPriv: new Uint8Array(input.bobSpkPriv),
        bobSignedPrekeyPub: new Uint8Array(input.bobSpkPub),
      }),
    },
    identityLookup: async (id) =>
      id === input.alice.id ? new Uint8Array(input.alice.edPub) : null,
    now: () => 1,
    onDecodedMessage: input.onDecodedMessage,
  };
}

describe('메시지 누락 회귀 (2026-10-20)', () => {
  it('연달아 보낸 메시지가 같은 카운터로 나가지 않는다 — 상대가 전부 연다', async () => {
    const alice = await makeParty('alice');
    const bob = await makeParty('bob');
    const { deps, aliceSessionStore, bobPrekeyStore, bobBundle, bobSpkPriv, bobSpkPub } =
      await makeDeps(alice, bob);
    const aliceCodec = new SignalEnvelopeCodec({
      identityProvider: alice.provider,
      senderId: alice.id,
      recipientLookup: async (id) => (id === bob.id ? new Uint8Array(bob.edPub) : null),
      now: () => 1,
      senderIdentityPrivProvider: async () => new Uint8Array(alice.edPriv),
    });
    // 세션을 먼저 세운다 (X3DH 첫 봉투를 bob 이 연다).
    const first = await makeInboundFrame({
      alice,
      bob,
      bobBundle,
      aliceSessionStore,
      aliceCodec,
      plaintext: 'hello',
      now: 1,
    });
    const decoded: string[] = [];
    const bobSessionStore = new InMemorySessionStore();
    const config = bobConfigFor({
      alice,
      bob,
      bobSessionStore,
      bobPrekeyStore,
      bobSpkPriv,
      bobSpkPub,
      onDecodedMessage: (m) => {
        decoded.push(new TextDecoder().decode(m.plaintext));
      },
    });
    await __processDeliveryForTest(config, {
      type: 'message_delivery',
      delivery_receipt_id: 'r-0',
      envelope_base64: bytesToBase64(first),
    });

    // 서버 응답이 늦다 — 첫 메시지가 응답을 기다리는 사이 두 번째가 출발한다.
    const posted: string[] = [];
    mockRequest.mockImplementation(
      async (path: string, opts?: { body?: { envelope_base64: string } }) => {
        if (path !== '/messages/send') throw new Error(`unexpected path ${path}`);
        posted.push(opts?.body?.envelope_base64 ?? '');
        await new Promise((r) => setTimeout(r, 20));
        return { status: 'ok', delivery_receipt_id: `rcpt-${posted.length}` };
      },
    );
    const { result } = await renderHook(() => useNormalConversationWithDeps(bob.id, bob.id, deps));
    await act(async () => {
      await Promise.all([
        result.current.sendMessage('one'),
        result.current.sendMessage('two'),
        result.current.sendMessage('three'),
      ]);
    });
    expect(posted).toHaveLength(3);

    for (const [i, envelope] of posted.entries()) {
      await __processDeliveryForTest(config, {
        type: 'message_delivery',
        delivery_receipt_id: `r-${i + 1}`,
        envelope_base64: envelope,
      });
    }
    expect(decoded).toEqual(['hello', 'one', 'two', 'three']);
  });

  it('메시지 저장이 실패하면 세션을 전진시키지 않는다 — 서버가 다시 보내면 연다', async () => {
    // 앱을 막 켜서 저장소가 아직 안 열렸을 때가 이 경우다. 예전엔 세션을 먼저 저장해서,
    // 저장 실패 후 서버가 다시 보내도 메시지 키가 이미 소비돼 영영 못 열었다.
    const alice = await makeParty('alice');
    const bob = await makeParty('bob');
    const bobPrekeyStore = new InMemoryPrekeyStore();
    const bobSessionStore = new InMemorySessionStore();
    const published = await publishBundleFor(bob, bobPrekeyStore);
    const aliceSessionStore = new InMemorySessionStore();
    const aliceCodec = new SignalEnvelopeCodec({
      identityProvider: alice.provider,
      senderId: alice.id,
      recipientLookup: async (id) => (id === bob.id ? new Uint8Array(bob.edPub) : null),
      now: () => 1,
      senderIdentityPrivProvider: async () => new Uint8Array(alice.edPriv),
    });
    const frame = (plaintext: string) =>
      makeInboundFrame({
        alice,
        bob,
        bobBundle: published.bundle,
        aliceSessionStore,
        aliceCodec,
        plaintext,
        now: 1,
      });
    const wire0 = await frame('hello');
    const wire1 = await frame('after reopen');

    const decoded: string[] = [];
    let failNext = false;
    const onError = jest.fn();
    const config = {
      ...bobConfigFor({
        alice,
        bob,
        bobSessionStore,
        bobPrekeyStore,
        bobSpkPriv: published.spkPriv,
        bobSpkPub: published.spkPub,
        onDecodedMessage: async (m) => {
          if (failNext) {
            failNext = false;
            throw new Error('NormalSignalMessageStore: not bound');
          }
          decoded.push(new TextDecoder().decode(m.plaintext));
        },
      }),
      onError,
    };
    await __processDeliveryForTest(config, {
      type: 'message_delivery',
      delivery_receipt_id: 'r-0',
      envelope_base64: bytesToBase64(wire0),
    });
    mockChatSocketSend.mockClear();

    failNext = true;
    const before = await bobSessionStore.loadSession(alice.id);
    await __processDeliveryForTest(config, {
      type: 'message_delivery',
      delivery_receipt_id: 'r-1',
      envelope_base64: bytesToBase64(wire1),
    });
    expect(onError).toHaveBeenCalledTimes(1);
    expect(mockChatSocketSend).not.toHaveBeenCalled(); // NO-ACK · 서버가 다시 보낸다.
    expect(await bobSessionStore.loadSession(alice.id)).toEqual(before);

    // 서버 재전송 — 같은 봉투가 이번엔 열린다.
    await __processDeliveryForTest(config, {
      type: 'message_delivery',
      delivery_receipt_id: 'r-1',
      envelope_base64: bytesToBase64(wire1),
    });
    expect(decoded).toEqual(['hello', 'after reopen']);
    expect(mockChatSocketSend).toHaveBeenCalledWith({ delivery_receipt_id: 'r-1' });
  });
});

// ─── 같은 번호 재사용 · 견고성 (2026-10-20 후속) ─────────────────────────
//
// 잠금만으로는 남는 길이 있었다: 보낸 **뒤에** 세션을 저장해서, 서버는 받았는데 응답만
// 늦어 실패로 끝나거나(시간 초과) 보낸 직후 앱이 죽으면 카운터가 그대로 남아 다음 메시지가
// 같은 번호로 나갔다. 또 전송을 세션 구간 안에서 해서, 응답이 늦는 동안 그 상대가 보낸
// 메시지까지 못 열었다.
async function establishSession() {
  const alice = await makeParty('alice');
  const bob = await makeParty('bob');
  const made = await makeDeps(alice, bob);
  const aliceCodec = new SignalEnvelopeCodec({
    identityProvider: alice.provider,
    senderId: alice.id,
    recipientLookup: async (id) => (id === bob.id ? new Uint8Array(bob.edPub) : null),
    now: () => 1,
    senderIdentityPrivProvider: async () => new Uint8Array(alice.edPriv),
  });
  const first = await makeInboundFrame({
    alice,
    bob,
    bobBundle: made.bobBundle,
    aliceSessionStore: made.aliceSessionStore,
    aliceCodec,
    plaintext: 'hello',
    now: 1,
  });
  const decoded: string[] = [];
  const onError = jest.fn();
  const bobSessionStore = new InMemorySessionStore();
  const bobConfig: NormalMessageWsConfig = {
    ...bobConfigFor({
      alice,
      bob,
      bobSessionStore,
      bobPrekeyStore: made.bobPrekeyStore,
      bobSpkPriv: made.bobSpkPriv,
      bobSpkPub: made.bobSpkPub,
      onDecodedMessage: (m) => {
        decoded.push(new TextDecoder().decode(m.plaintext));
      },
    }),
    onError,
  };
  await __processDeliveryForTest(bobConfig, {
    type: 'message_delivery',
    delivery_receipt_id: 'r-hello',
    envelope_base64: bytesToBase64(first),
  });
  const bobOpens = async (envelopes: string[]) => {
    for (const [i, envelope] of envelopes.entries()) {
      await __processDeliveryForTest(bobConfig, {
        type: 'message_delivery',
        delivery_receipt_id: `r-${i}-${envelope.slice(0, 6)}`,
        envelope_base64: envelope,
      });
    }
  };
  return { alice, bob, ...made, bobSessionStore, decoded, onError, bobOpens };
}

async function lastRowFor(peer: string) {
  const msgs = useNormalSignalMessageStore.getState().messagesByConversation.get(peer) ?? [];
  return msgs[msgs.length - 1]!;
}

describe('같은 번호 재사용 · 견고성 (2026-10-20)', () => {
  it('이어지는 봉투는 보내기 **전에** 세션을 저장한다', async () => {
    const { bob, deps, aliceSessionStore } = await establishSession();
    const before = (await aliceSessionStore.loadSession(bob.id))!.sendChain.messageNumber;
    let atPost: number | null = null;
    mockRequest.mockImplementation(async (path: string) => {
      if (path !== '/messages/send') throw new Error(`unexpected ${path}`);
      atPost = (await aliceSessionStore.loadSession(bob.id))!.sendChain.messageNumber;
      return { status: 'ok', delivery_receipt_id: 'rcpt' };
    });
    const { result } = await renderHook(() => useNormalConversationWithDeps(bob.id, bob.id, deps));
    await act(async () => {
      await result.current.sendMessage('one');
    });
    expect(atPost).toBe(before + 1);
  });

  it('응답이 늦어 실패로 끝났는데 서버는 받은 경우 — 재시도가 같은 번호로 나가지 않는다', async () => {
    const { bob, deps, decoded, onError, bobOpens } = await establishSession();
    const posted: string[] = [];
    let calls = 0;
    mockRequest.mockImplementation(
      async (path: string, opts?: { body?: { envelope_base64: string } }) => {
        if (path !== '/messages/send') throw new Error(`unexpected ${path}`);
        posted.push(opts?.body?.envelope_base64 ?? '');
        calls += 1;
        // 첫 번째는 서버에 닿았지만 응답이 늦어 앱은 시간 초과로 본다.
        if (calls === 1) throw new Error('API 0: request timed out');
        return { status: 'ok', delivery_receipt_id: `rcpt-${calls}` };
      },
    );
    const { result } = await renderHook(() => useNormalConversationWithDeps(bob.id, bob.id, deps));
    await act(async () => {
      await result.current.sendMessage('one');
    });
    const failed = await lastRowFor(bob.id);
    expect(failed.status).toBe('failed');
    await act(async () => {
      await result.current.retryMessage(failed.messageId);
    });
    expect((await lastRowFor(bob.id)).status).toBe('sent');

    await bobOpens(posted);
    // 두 봉투 모두 열린다 (같은 메시지 id 라 상대 화면에서는 한 줄).
    expect(decoded).toEqual(['hello', 'one', 'one']);
    expect(onError).not.toHaveBeenCalled();
  });

  it('전송이 멈춰 있는 동안에도 그 상대가 보낸 메시지는 연다', async () => {
    const { alice, bob, deps, aliceSessionStore, bobSessionStore } = await establishSession();
    let release: () => void = () => {};
    mockRequest.mockImplementation(async (path: string) => {
      if (path !== '/messages/send') throw new Error(`unexpected ${path}`);
      await new Promise<void>((r) => {
        release = r;
      });
      return { status: 'ok', delivery_receipt_id: 'rcpt-stuck' };
    });
    const { result } = await renderHook(() => useNormalConversationWithDeps(bob.id, bob.id, deps));
    let sending: Promise<void> = Promise.resolve();
    await act(async () => {
      sending = result.current.sendMessage('stuck').then(() => undefined);
      await new Promise((r) => setTimeout(r, 30));
    });

    // bob 의 답장 — alice 가 지금 열 수 있어야 한다.
    const bobCodec = new SignalEnvelopeCodec({
      identityProvider: bob.provider,
      senderId: bob.id,
      recipientLookup: async (id) => (id === alice.id ? new Uint8Array(alice.edPub) : null),
      now: () => 2,
      senderIdentityPrivProvider: async () => new Uint8Array(bob.edPriv),
    });
    const reply = await bobCodec.encode(
      alice.id,
      new TextEncoder().encode('reply'),
      (await bobSessionStore.loadSession(alice.id))!,
    );
    const aliceDecoded: string[] = [];
    const opened = __processDeliveryForTest(
      {
        currentUserId: alice.id,
        identityProvider: alice.provider,
        sessionStore: aliceSessionStore,
        prekeyStore: new InMemoryPrekeyStore(),
        respondPrekeyMaterial: {
          loadRespondMaterial: async () => {
            throw new Error('not used');
          },
        },
        identityLookup: async (id) => (id === bob.id ? new Uint8Array(bob.edPub) : null),
        now: () => 2,
        onDecodedMessage: (m) => {
          aliceDecoded.push(new TextDecoder().decode(m.plaintext));
        },
      },
      {
        type: 'message_delivery',
        delivery_receipt_id: 'r-reply',
        envelope_base64: bytesToBase64(reply.wire),
      },
    ).then(() => 'opened');
    const raced = await Promise.race([
      opened,
      new Promise((r) => setTimeout(() => r('blocked'), 500)),
    ]);
    expect(raced).toBe('opened');
    expect(aliceDecoded).toEqual(['reply']);

    await act(async () => {
      release();
      await sending;
    });
  });

  it('20개를 한꺼번에 · 응답 시간 제각각 · 일부는 서버에 닿기 전 실패 → 성공분 · 재시도분 모두 열린다', async () => {
    const { bob, deps, decoded, onError, bobOpens } = await establishSession();
    const posted: string[] = [];
    let calls = 0;
    mockRequest.mockImplementation(
      async (path: string, opts?: { body?: { envelope_base64: string } }) => {
        if (path !== '/messages/send') throw new Error(`unexpected ${path}`);
        calls += 1;
        const n = calls;
        await new Promise((r) => setTimeout(r, (n * 37) % 25));
        // 첫 20번 중 일부는 서버에 안 닿는다 (재시도는 모두 닿는다).
        if (n <= 20 && n % 5 === 3) throw new Error('Network request failed');
        posted.push(opts?.body?.envelope_base64 ?? '');
        return { status: 'ok', delivery_receipt_id: `rcpt-${n}` };
      },
    );
    const { result } = await renderHook(() => useNormalConversationWithDeps(bob.id, bob.id, deps));
    const texts = Array.from({ length: 20 }, (_, i) => `m${i + 1}`);
    await act(async () => {
      await Promise.all(texts.map((t) => result.current.sendMessage(t)));
    });
    const rows = useNormalSignalMessageStore.getState().messagesByConversation.get(bob.id) ?? [];
    const failed = rows.filter((r) => r.status === 'failed');
    expect(failed.length).toBeGreaterThan(0);
    for (const row of failed) {
      await act(async () => {
        await result.current.retryMessage(row.messageId);
      });
    }
    const after = useNormalSignalMessageStore.getState().messagesByConversation.get(bob.id) ?? [];
    expect(after.filter((r) => r.status !== 'sent')).toEqual([]);

    await bobOpens(posted);
    expect(onError).not.toHaveBeenCalled();
    expect(new Set(decoded.slice(1))).toEqual(new Set(texts));
    expect(decoded).toHaveLength(1 + texts.length);
  });

  it('채팅 전송과 그룹 키 봉인이 같은 상대에게 동시에 일어나도 번호가 겹치지 않는다', async () => {
    const { alice, bob, deps, aliceSessionStore, onError, bobOpens } = await establishSession();
    const posted: string[] = [];
    mockRequest.mockImplementation(
      async (path: string, opts?: { body?: { envelope_base64: string } }) => {
        if (path !== '/messages/send') throw new Error(`unexpected ${path}`);
        await new Promise((r) => setTimeout(r, 15));
        posted.push(opts?.body?.envelope_base64 ?? '');
        return { status: 'ok', delivery_receipt_id: 'rcpt' };
      },
    );
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const {
      sealSenderKeyDistributionFor,
    } = require('@/features/chats/normal-group-lifecycle-client');
    const { result } = await renderHook(() => useNormalConversationWithDeps(bob.id, bob.id, deps));
    let sealed: { envelope: string } | null = null;
    await act(async () => {
      const [, env] = await Promise.all([
        result.current.sendMessage('chat'),
        sealSenderKeyDistributionFor(
          bob.id,
          {
            groupId: 'g_' + 'ab'.repeat(32),
            senderId: alice.id,
            chainKey: new Uint8Array(32).fill(1),
            signingPub: new Uint8Array(32).fill(2),
            messageNumber: 0,
          },
          {
            currentUserId: alice.id,
            identityProvider: alice.provider,
            identityPub: alice.edPub,
            sessionStore: aliceSessionStore,
            prekeyStore: new InMemoryPrekeyStore(),
            senderIdentityPrivProvider: async () => new Uint8Array(alice.edPriv),
            identityLookup: async (id: string) =>
              id === bob.id ? new Uint8Array(bob.edPub) : null,
            now: () => 3,
          },
        ),
      ]);
      sealed = env as { envelope: string };
    });
    expect(sealed).not.toBeNull();
    await bobOpens([...posted, sealed!.envelope]);
    expect(onError).not.toHaveBeenCalled();
  });
});

// ─── 보내다가 앱이 죽은 메시지 (2026-10-20) ───────────────────────────
//
// 보내는 도중 앱이 죽으면 그 메시지는 `pending` 으로 남고, 다시 켜도 아무도 보내지 않는데
// 실패 표시도 없어 다시 보내기 버튼이 안 떴다 — 영영 "보내는 중" 인 메시지.
describe('중단된 전송 · 방을 열면 실패로 돌려 다시 보낼 수 있게', () => {
  it('지난 실행에서 보내다 만 내 메시지는 실패로 바뀌고, 다시 보내면 나간다', async () => {
    const { alice, bob, deps, decoded, bobOpens } = await establishSession();
    // 지난 실행이 남긴 행 — 이번 실행에서는 아무도 보내고 있지 않다.
    await useNormalSignalMessageStore.getState().appendMessage({
      messageId: 'ab'.repeat(16),
      conversationId: bob.id,
      senderId: alice.id,
      recipientId: bob.id,
      bodyText: 'left behind',
      timestamp: 5,
      status: 'pending',
    });
    // 남이 보낸 메시지는 건드리지 않는다.
    await useNormalSignalMessageStore.getState().appendMessage({
      messageId: 'cd'.repeat(16),
      conversationId: bob.id,
      senderId: bob.id,
      recipientId: alice.id,
      bodyText: 'from bob',
      timestamp: 6,
      status: 'delivered',
    });
    const posted: string[] = [];
    mockRequest.mockImplementation(
      async (path: string, opts?: { body?: { envelope_base64: string } }) => {
        if (path !== '/messages/send') throw new Error(`unexpected ${path}`);
        posted.push(opts?.body?.envelope_base64 ?? '');
        return { status: 'ok', delivery_receipt_id: 'rcpt' };
      },
    );

    const { result } = await renderHook(() => useNormalConversationWithDeps(bob.id, bob.id, deps));
    await waitFor(() => {
      const row = result.current.messages.find((m) => m.messageId === 'ab'.repeat(16));
      expect(row?.status).toBe('failed');
    });
    expect(result.current.messages.find((m) => m.messageId === 'cd'.repeat(16))?.status).toBe(
      'delivered',
    );

    await act(async () => {
      await result.current.retryMessage('ab'.repeat(16));
    });
    expect(result.current.messages.find((m) => m.messageId === 'ab'.repeat(16))?.status).toBe(
      'sent',
    );
    await bobOpens(posted);
    expect(decoded).toEqual(['hello', 'left behind']);
  });

  it('이번 실행에서 보내고 있는 메시지는 방을 다시 열어도 그대로 둔다', async () => {
    const { bob, deps } = await establishSession();
    let release: () => void = () => {};
    mockRequest.mockImplementation(async (path: string) => {
      if (path !== '/messages/send') throw new Error(`unexpected ${path}`);
      await new Promise<void>((r) => {
        release = r;
      });
      return { status: 'ok', delivery_receipt_id: 'rcpt' };
    });
    const first = await renderHook(() => useNormalConversationWithDeps(bob.id, bob.id, deps));
    let sending: Promise<unknown> = Promise.resolve();
    await act(async () => {
      sending = first.result.current.sendMessage('slow');
      await new Promise((r) => setTimeout(r, 20));
    });
    // 방을 나갔다 다시 들어온다 (훅이 새로 마운트되며 hydrate 한다).
    first.unmount();
    const second = await renderHook(() => useNormalConversationWithDeps(bob.id, bob.id, deps));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    const row = second.result.current.messages.find((m) => m.bodyText === 'slow');
    expect(row?.status).toBe('pending');

    await act(async () => {
      release();
      await sending;
    });
    expect(second.result.current.messages.find((m) => m.bodyText === 'slow')?.status).toBe('sent');
  });
});
