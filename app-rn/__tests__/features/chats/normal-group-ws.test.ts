/**
 * normal-group-ws · Phase 1 M9 B3 tests
 *
 * WS handler 는 · crypto (Sealed Sender · Sender Keys · Ratchet) 위에 · 얹혀
 * 있어 · 전체 통합은 · integration-level fixture 로 · 검증. 여기 유닛 스위트는
 * · dispatch 경로 · 스키마 · error propagation 만 · 순수 mock 으로 검증.
 */

// normalMessageSocket mock · Signal E2EE delivery 소켓은 · 1:1 · 그룹 · Sender Key
// 배포 모두 · 같은 소켓을 · 공유한다. `connect` · `onDelivery` · `ack` 만 · 사용.
const mockConnect = jest.fn();
const mockAck = jest.fn();
const registeredHandlers: ((frame: unknown) => void)[] = [];
const mockAckedIds = new Set<string>();

jest.mock('@/api/ws/normal-message-socket', () => ({
  normalMessageSocket: {
    connect: () => mockConnect(),
    ack: (receiptId: string) => mockAck(receiptId),
    wasAcked: (receiptId: string) => mockAckedIds.has(receiptId),
    onDelivery: (handler: (frame: unknown) => void) => {
      registeredHandlers.push(handler);
      return () => {
        const at = registeredHandlers.indexOf(handler);
        if (at >= 0) registeredHandlers.splice(at, 1);
      };
    },
  },
}));

// unsealSenderViaProvider mock · payload 로 · sender/inner bytes 를 · 그대로 · 넘긴다.
const mockUnsealSender = jest.fn();
jest.mock('@/crypto/normal/sealed-sender', () => ({
  unsealSender: (...args: unknown[]) => mockUnsealSender(...args),
  unsealSenderViaProvider: async (...args: unknown[]) => mockUnsealSender(...args),
}));

// decodeInnerEnvelope · GroupEnvelopeCodec 도 mock (payload 안 group 필드로 · 처리 여부만 검증).
const mockDecodeInnerEnvelope = jest.fn();
jest.mock('@/crypto/normal/wire', () => ({
  decodeInnerEnvelope: (...args: unknown[]) => mockDecodeInnerEnvelope(...args),
}));

const mockDecodeGroup = jest.fn();
const mockDecodeOne = jest.fn();
jest.mock('@/crypto/normal/envelope', () => {
  class MockGroupEnvelopeCodec {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    async decodeGroup(_g: string, _s: string, _b: Uint8Array, _st: unknown) {
      return mockDecodeGroup();
    }
  }
  class MockSignalEnvelopeCodec {
    async decode() {
      return mockDecodeOne();
    }
    // 수신 경로는 이미 연 봉투로 복호한다 — 같은 mock 으로 흘린다.
    async decodeUnsealed() {
      return mockDecodeOne();
    }
  }
  return {
    GroupEnvelopeCodec: MockGroupEnvelopeCodec,
    SignalEnvelopeCodec: MockSignalEnvelopeCodec,
  };
});

const mockDecodeDistribution = jest.fn();
const mockReceiveSeed = jest.fn();
jest.mock('@/crypto/normal/sender-keys', () => ({
  decodeSenderKeyDistribution: (...args: unknown[]) => mockDecodeDistribution(...args),
  receiveSeed: (...args: unknown[]) => mockReceiveSeed(...args),
}));

// normal-group-api mock · UnknownGroup 자동 복구 · SKDM 재요청 · POST 를 · 삼킨다.
// 기본은 · reject (기존 · 테스트 · silence · 로그만 · 나올 뿐 · 흐름 · 무영향).
const mockRequestSenderKeyDist = jest.fn(async (_gid: string, _sender: string) => {
  // no-op by default; individual tests may override.
});
jest.mock('@/features/chats/normal-group-api', () => ({
  requestSenderKeyDist: (...args: [string, string]) => mockRequestSenderKeyDist(...args),
}));

// 그룹 마스터 키 저장소 mock · SecureStore 를 타지 않게 하고, 저장 시점의 값을
// 복사해 둔다 (핸들러가 저장 직후 원본을 zeroize 하므로 참조로 잡으면 0 이 된다).
const savedMasterKeys: { groupId: string; key: Uint8Array }[] = [];
const mockSaveGroupMasterKey = jest.fn(async (groupId: string, key: Uint8Array) => {
  savedMasterKeys.push({ groupId, key: new Uint8Array(key) });
});
jest.mock('@/features/chats/group-master-key-store', () => ({
  saveGroupMasterKey: (...args: [string, Uint8Array]) => mockSaveGroupMasterKey(...args),
}));

// 상대별 "마지막으로 연 프레임" 기록(peer-frame-watermark)이 쓰는 보안 저장소.
const mockSecure = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: async (k: string) => mockSecure.get(k) ?? null,
  setItemAsync: async (k: string, v: string) => {
    mockSecure.set(k, v);
  },
}));

import { DecryptFail } from '@/crypto/normal/ratchet';
import { InMemorySessionStore } from '@/crypto/normal/session-store';
import { encodeGroupMasterKeyPayload } from '@/features/chats/group-master-key-dist';
import {
  __processGroupDeliveryForTest,
  __processSenderKeyDistForTest,
  resetStaleGroupKAuthorRetryState,
  type NormalGroupWsConfig,
} from '@/features/chats/normal-group-ws';
import { GROUP_RESEND_WINDOW_MS } from '@/features/chats/group-resend-on-key-request';
import { __resetPeerFrameWatermark, noteFrameOpened } from '@/features/chats/peer-frame-watermark';
import {
  clearUnknownSenderPending,
  unknownSenderPendingSize,
} from '@/features/chats/unknown-sender-pending-store';

function makeConfig(overrides: Partial<NormalGroupWsConfig> = {}): NormalGroupWsConfig {
  const sessionStore = new InMemorySessionStore();
  return {
    currentUserId: 'alice',
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    identityProvider: {
      identityPub: async () => new Uint8Array(32),
      sign: async () => new Uint8Array(64),
      dh: async () => new Uint8Array(32),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any,
    sessionStore,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prekeyStore: {} as any,
    respondPrekeyMaterial: {
      loadRespondMaterial: async () => ({
        bobIdentityPub: new Uint8Array(32),
        bobSignedPrekeyPriv: new Uint8Array(32),
        bobSignedPrekeyPub: new Uint8Array(32),
      }),
    },
    identityLookup: async () => new Uint8Array(32),
    now: () => 1_700_000_000_000,
    onDecodedGroupMessage: jest.fn(),
    onError: jest.fn(),
    ...overrides,
  };
}

beforeEach(() => {
  mockUnsealSender.mockReset();
  mockDecodeInnerEnvelope.mockReset();
  mockDecodeGroup.mockReset();
  mockDecodeOne.mockReset();
  mockDecodeDistribution.mockReset();
  mockReceiveSeed.mockReset();
  mockAck.mockReset();
  mockConnect.mockReset();
  mockSaveGroupMasterKey.mockClear();
  savedMasterKeys.length = 0;
  registeredHandlers.length = 0;
});

describe('processGroupDelivery · group message', () => {
  it('happy path · decodes and forwards to onDecodedGroupMessage · ACKs', async () => {
    const messageIdBytes = new Uint8Array(16);
    messageIdBytes.fill(0x0a);
    mockUnsealSender.mockReturnValueOnce({
      cert: {
        senderId: 'bob',
        senderIdentityPub: new Uint8Array(32),
        timestamp: 1_700_000_000_000,
      },
      innerEnvelopeBytes: new Uint8Array([1, 2, 3]),
      recipientId: 'alice',
      timestamp: 1_700_000_000_000,
      messageId: messageIdBytes,
    });
    mockDecodeInnerEnvelope.mockReturnValueOnce({
      group: {
        groupId: 'grp-x',
        senderId: 'bob',
        messageNumber: 3,
        ciphertext: new Uint8Array(),
        signature: new Uint8Array(),
      },
    });
    mockDecodeGroup.mockResolvedValueOnce({
      plaintext: new TextEncoder().encode('hello'),
      stateNext: {
        ownChain: {
          chainKey: new Uint8Array(32),
          signingPriv: new Uint8Array(32),
          signingPub: new Uint8Array(32),
          messageNumber: 0,
        },
        otherChains: new Map(),
      },
    });

    const config = makeConfig();
    // Pre-seed · sender chain · state 존재 + bob 이 · otherChains 에.
    await config.sessionStore.saveSenderChain('grp-x', {
      ownChain: {
        chainKey: new Uint8Array(32),
        signingPriv: new Uint8Array(32),
        signingPub: new Uint8Array(32),
        messageNumber: 0,
      },
      otherChains: new Map([
        [
          'bob',
          {
            chainKey: new Uint8Array(32),
            signingPub: new Uint8Array(32),
            messageNumber: 0,
          },
        ],
      ]),
    });

    await __processGroupDeliveryForTest(config, {
      type: 'group_message_delivery',
      delivery_receipt_id: 'rcp-1',
      envelope: 'AAAA',
    });

    expect(config.onDecodedGroupMessage).toHaveBeenCalledTimes(1);
    const call = (config.onDecodedGroupMessage as jest.Mock).mock.calls[0][0];
    expect(call.groupId).toBe('grp-x');
    expect(call.senderId).toBe('bob');
    expect(call.messageId).toBe('0a'.repeat(16));
    expect(call.senderChainMessageNumber).toBe(3);
    // 서버가 다이내믹 아일랜드로 알리지 않은 봉투 — 표시가 없다.
    expect(call.liveActivityAlerted).toBeUndefined();
    expect(mockAck).toHaveBeenCalledWith('rcp-1');
  });

  it('서버가 다이내믹 아일랜드로 알린 봉투(live_activity_alerted)는 그 표시를 그대로 넘긴다 (2026-10-27)', async () => {
    const messageIdBytes = new Uint8Array(16);
    messageIdBytes.fill(0x0a);
    mockUnsealSender.mockReturnValueOnce({
      cert: {
        senderId: 'bob',
        senderIdentityPub: new Uint8Array(32),
        timestamp: 1_700_000_000_000,
      },
      innerEnvelopeBytes: new Uint8Array([1, 2, 3]),
      recipientId: 'alice',
      timestamp: 1_700_000_000_000,
      messageId: messageIdBytes,
    });
    mockDecodeInnerEnvelope.mockReturnValueOnce({
      group: {
        groupId: 'grp-x',
        senderId: 'bob',
        messageNumber: 3,
        ciphertext: new Uint8Array(),
        signature: new Uint8Array(),
      },
    });
    mockDecodeGroup.mockResolvedValueOnce({
      plaintext: new TextEncoder().encode('hello'),
      stateNext: {
        ownChain: {
          chainKey: new Uint8Array(32),
          signingPriv: new Uint8Array(32),
          signingPub: new Uint8Array(32),
          messageNumber: 0,
        },
        otherChains: new Map(),
      },
    });

    const config = makeConfig();
    // Pre-seed · sender chain · state 존재 + bob 이 · otherChains 에.
    await config.sessionStore.saveSenderChain('grp-x', {
      ownChain: {
        chainKey: new Uint8Array(32),
        signingPriv: new Uint8Array(32),
        signingPub: new Uint8Array(32),
        messageNumber: 0,
      },
      otherChains: new Map([
        [
          'bob',
          {
            chainKey: new Uint8Array(32),
            signingPub: new Uint8Array(32),
            messageNumber: 0,
          },
        ],
      ]),
    });

    await __processGroupDeliveryForTest(config, {
      type: 'group_message_delivery',
      delivery_receipt_id: 'rcp-1',
      envelope: 'AAAA',
      live_activity_alerted: true,
    });

    expect(config.onDecodedGroupMessage).toHaveBeenCalledTimes(1);
    const call = (config.onDecodedGroupMessage as jest.Mock).mock.calls[0][0];
    expect(call.groupId).toBe('grp-x');
    expect(call.senderId).toBe('bob');
    expect(call.messageId).toBe('0a'.repeat(16));
    expect(call.senderChainMessageNumber).toBe(3);
    expect(call.liveActivityAlerted).toBe(true);
    expect(mockAck).toHaveBeenCalledWith('rcp-1');
  });

  /**
   * 회귀 (2026-10-21 · 에뮬 실측): 체인이 이미 지난 번호(Replay)는 이 봉투로 영영 못 연다.
   * NO-ACK 로 두면 접속할 때마다 다시 와서 실패하고 그룹 줄을 붙잡아 새 메시지까지 늦췄다.
   */
  it('이미 지난 번호(Replay)는 저장하지 않고 ACK 해 재전송을 멈춘다', async () => {
    mockUnsealSender.mockReturnValueOnce({
      cert: { senderId: 'bob', senderIdentityPub: new Uint8Array(32), timestamp: 0 },
      innerEnvelopeBytes: new Uint8Array([1]),
      recipientId: 'alice',
      timestamp: 0,
      messageId: new Uint8Array(16),
    });
    mockDecodeInnerEnvelope.mockReturnValueOnce({
      group: {
        groupId: 'grp-x',
        senderId: 'bob',
        messageNumber: 2,
        ciphertext: new Uint8Array(),
        signature: new Uint8Array(),
      },
    });
    const replay = new Error('Replay: header.messageNumber=2 < chain.messageNumber=5');
    replay.name = 'Replay';
    mockDecodeGroup.mockRejectedValueOnce(replay);
    const config = makeConfig();
    await config.sessionStore.saveSenderChain('grp-x', {
      ownChain: {
        chainKey: new Uint8Array(32),
        signingPriv: new Uint8Array(32),
        signingPub: new Uint8Array(32),
        messageNumber: 0,
      },
      otherChains: new Map([
        ['bob', { chainKey: new Uint8Array(32), signingPub: new Uint8Array(32), messageNumber: 5 }],
      ]),
    });

    await __processGroupDeliveryForTest(config, {
      type: 'group_message_delivery',
      delivery_receipt_id: 'rcp-replay',
      envelope: 'AAAA',
    });

    expect(config.onDecodedGroupMessage).not.toHaveBeenCalled();
    expect(mockAck).toHaveBeenCalledWith('rcp-replay');
  });

  it('drops · does not ACK · when senderCert.senderId not in otherChains (UnknownSender)', async () => {
    mockUnsealSender.mockReturnValueOnce({
      cert: {
        senderId: 'mallory',
        senderIdentityPub: new Uint8Array(32),
        timestamp: 0,
      },
      innerEnvelopeBytes: new Uint8Array([1]),
      recipientId: 'alice',
      timestamp: 0,
      messageId: new Uint8Array(16),
    });
    mockDecodeInnerEnvelope.mockReturnValueOnce({
      group: {
        groupId: 'grp-x',
        senderId: 'mallory',
        messageNumber: 0,
        ciphertext: new Uint8Array(),
        signature: new Uint8Array(),
      },
    });

    const config = makeConfig();
    await config.sessionStore.saveSenderChain('grp-x', {
      ownChain: {
        chainKey: new Uint8Array(32),
        signingPriv: new Uint8Array(32),
        signingPub: new Uint8Array(32),
        messageNumber: 0,
      },
      otherChains: new Map(),
    });

    await __processGroupDeliveryForTest(config, {
      type: 'group_message_delivery',
      delivery_receipt_id: 'rcp-2',
      envelope: 'AA==',
    });

    expect(config.onError).toHaveBeenCalledTimes(1);
    expect(mockAck).not.toHaveBeenCalled();
  });

  it('drops · does not ACK · when no local sender chain state (UnknownGroup)', async () => {
    mockUnsealSender.mockReturnValueOnce({
      cert: {
        senderId: 'bob',
        senderIdentityPub: new Uint8Array(32),
        timestamp: 0,
      },
      innerEnvelopeBytes: new Uint8Array([1]),
      recipientId: 'alice',
      timestamp: 0,
      messageId: new Uint8Array(16),
    });
    mockDecodeInnerEnvelope.mockReturnValueOnce({
      group: {
        groupId: 'grp-x',
        senderId: 'bob',
        messageNumber: 0,
        ciphertext: new Uint8Array(),
        signature: new Uint8Array(),
      },
    });
    const config = makeConfig();
    // NO seed.

    await __processGroupDeliveryForTest(config, {
      type: 'group_message_delivery',
      delivery_receipt_id: 'rcp-3',
      envelope: 'AA==',
    });
    expect(config.onError).toHaveBeenCalledTimes(1);
    expect(mockAck).not.toHaveBeenCalled();
  });

  it('UnknownGroup · 자동 복구 · SKDM 재요청 signal 을 · 서버에 · 발송 (Fix B)', async () => {
    mockRequestSenderKeyDist.mockClear();
    mockUnsealSender.mockReturnValueOnce({
      cert: {
        senderId: 'carol',
        senderIdentityPub: new Uint8Array(32),
        timestamp: 0,
      },
      innerEnvelopeBytes: new Uint8Array([1]),
      recipientId: 'alice',
      timestamp: 0,
      messageId: new Uint8Array(16),
    });
    mockDecodeInnerEnvelope.mockReturnValueOnce({
      group: {
        groupId: 'grp-fresh',
        senderId: 'carol',
        messageNumber: 0,
        ciphertext: new Uint8Array(),
        signature: new Uint8Array(),
      },
    });
    const config = makeConfig();
    await __processGroupDeliveryForTest(config, {
      type: 'group_message_delivery',
      delivery_receipt_id: 'rcp-recovery',
      envelope: 'AA==',
    });
    expect(mockRequestSenderKeyDist).toHaveBeenCalledWith('grp-fresh', 'carol');
    expect(config.onError).toHaveBeenCalledTimes(1);
    expect(mockAck).not.toHaveBeenCalled();
  });

  it('drops self-sent frames (senderId === currentUserId) and ACKs', async () => {
    mockUnsealSender.mockReturnValueOnce({
      cert: {
        senderId: 'alice',
        senderIdentityPub: new Uint8Array(32),
        timestamp: 0,
      },
      innerEnvelopeBytes: new Uint8Array([1]),
      recipientId: 'alice',
      timestamp: 0,
      messageId: new Uint8Array(16),
    });
    const config = makeConfig();
    await __processGroupDeliveryForTest(config, {
      type: 'group_message_delivery',
      delivery_receipt_id: 'rcp-4',
      envelope: 'AA==',
    });
    expect(config.onDecodedGroupMessage).not.toHaveBeenCalled();
    expect(mockAck).toHaveBeenCalledWith('rcp-4');
  });
});

describe('processSenderKeyDist · new seed', () => {
  it('happy path · decodes distribution · installs · ACKs', async () => {
    mockUnsealSender.mockReturnValueOnce({
      cert: {
        senderId: 'bob',
        senderIdentityPub: new Uint8Array(32),
        timestamp: 0,
      },
      innerEnvelopeBytes: new Uint8Array([1]),
      recipientId: 'alice',
      timestamp: 0,
      messageId: new Uint8Array(16),
    });
    // decode returns plaintext distribution bytes (opaque here).
    mockDecodeOne.mockResolvedValueOnce({
      plaintext: new Uint8Array([1, 2, 3, 4]),
      sessionNext: {
        rootKey: new Uint8Array(32),
        sendChain: {
          dhPriv: new Uint8Array(32),
          dhPub: new Uint8Array(32),
          chainKey: new Uint8Array(32),
          messageNumber: 0,
        },
        recvChain: null,
        skippedMessageKeys: new Map(),
        previousCounter: 0,
        associatedData: new Uint8Array(64),
      },
    });
    mockDecodeDistribution.mockReturnValueOnce({
      groupId: 'grp-x',
      senderId: 'bob',
      chainKey: new Uint8Array(32),
      signingPub: new Uint8Array(32),
      messageNumber: 0,
    });
    mockReceiveSeed.mockReturnValueOnce({
      ownChain: {
        chainKey: new Uint8Array(32),
        signingPriv: new Uint8Array(32),
        signingPub: new Uint8Array(32),
        messageNumber: 0,
      },
      otherChains: new Map([
        [
          'bob',
          {
            chainKey: new Uint8Array(32),
            signingPub: new Uint8Array(32),
            messageNumber: 0,
          },
        ],
      ]),
    });

    const onSeed = jest.fn();
    const config = makeConfig({ onSenderKeyDistributionReceived: onSeed });
    // Pre-seed 1:1 · session 존재 (X3DH respond 는 · 다른 코드 경로).
    await config.sessionStore.saveSession('bob', {
      rootKey: new Uint8Array(32),
      sendChain: {
        dhPriv: new Uint8Array(32),
        dhPub: new Uint8Array(32),
        chainKey: new Uint8Array(32),
        messageNumber: 0,
      },
      recvChain: null,
      skippedMessageKeys: new Map(),
      previousCounter: 0,
      associatedData: new Uint8Array(64),
    });

    await __processSenderKeyDistForTest(config, {
      type: 'group_sender_key_dist',
      delivery_receipt_id: 'rcp-D1',
      envelope: 'AA==',
    });

    expect(mockReceiveSeed).toHaveBeenCalledTimes(1);
    expect(onSeed).toHaveBeenCalledWith({
      groupId: 'grp-x',
      senderId: 'bob',
      messageNumber: 0,
    });
    // sender chain now saved.
    const state = await config.sessionStore.loadSenderChain('grp-x');
    expect(state).not.toBeNull();
    expect(state?.otherChains.has('bob')).toBe(true);
    expect(mockAck).toHaveBeenCalledWith('rcp-D1');
  });
});

/**
 * 그룹 마스터 키 수신 · **2026-08-16 신설**.
 *
 * ⚠️ 왜 만들었나: 이 경로는 통째로 없었다. owner 는
 * `POST /groups/{gid}/master_key_dist` 로 보내고 서버는 큐에 넣어 push 까지
 * 했는데, 앱에는 그 봉투를 열어 `saveGroupMasterKey` 를 부르는 코드가 한 줄도
 * 없었다 — `decodeGroupMasterKeyPayload` 는 호출부 0건의 dead code 였다.
 *
 * 결과는 두 겹이었다:
 *   1. 초대받은 멤버는 봉인 GroupState 를 영영 못 열어 `useGroupInfo.payload` 가
 *      항상 null · `sealedMemberIds=[]` → 방장 표시도 멤버 목록도 비었다.
 *   2. ack 이 안 돼 그 프레임이 서버 큐에 48h TTL 까지 남아 접속마다 재푸시되고,
 *      매번 X3DH respond 가 one-time prekey 를 태웠다 (운영 DB 실측: 미ACK 큐에
 *      마스터키 봉투가 그대로 쌓여 있었다).
 *
 * 마스터 키 봉투와 SKDM 은 **같은 1:1 파이프라인**으로 오고 payload 만 다르다.
 * 따라서 `decodeSenderKeyDistribution` 실패 지점이 둘을 가르는 유일한 자리다.
 */
describe('processSenderKeyDist · 그룹 마스터 키 봉투', () => {
  const GID = `sg_${'a'.repeat(64)}`;

  function primeUnsealAndDecode(plaintext: Uint8Array): void {
    mockUnsealSender.mockReturnValueOnce({
      cert: { senderId: 'bob', senderIdentityPub: new Uint8Array(32), timestamp: 0 },
      innerEnvelopeBytes: new Uint8Array([1]),
      recipientId: 'alice',
      timestamp: 0,
      messageId: new Uint8Array(16),
    });
    mockDecodeOne.mockResolvedValueOnce({
      plaintext,
      sessionNext: {
        rootKey: new Uint8Array(32),
        sendChain: {
          dhPriv: new Uint8Array(32),
          dhPub: new Uint8Array(32),
          chainKey: new Uint8Array(32),
          messageNumber: 0,
        },
        recvChain: null,
        skippedMessageKeys: new Map(),
        previousCounter: 0,
        associatedData: new Uint8Array(64),
      },
    });
  }

  async function primeSession(config: NormalGroupWsConfig): Promise<void> {
    await config.sessionStore.saveSession('bob', {
      rootKey: new Uint8Array(32),
      sendChain: {
        dhPriv: new Uint8Array(32),
        dhPub: new Uint8Array(32),
        chainKey: new Uint8Array(32),
        messageNumber: 0,
      },
      recvChain: null,
      skippedMessageKeys: new Map(),
      previousCounter: 0,
      associatedData: new Uint8Array(64),
    });
  }

  it('SKDM 파싱 실패 시 · 마스터 키 payload 로 해석해 설치하고 ACK 한다', async () => {
    const masterKey = new Uint8Array(32).fill(0x7f);
    primeUnsealAndDecode(encodeGroupMasterKeyPayload(GID, masterKey));
    // 이 평문은 SKDM 이 아니다 — 실제 코덱과 같은 방식으로 실패시킨다.
    mockDecodeDistribution.mockImplementationOnce(() => {
      throw new Error('not a sender key distribution');
    });

    const onInstalled = jest.fn();
    const onError = jest.fn();
    const config = makeConfig({ onGroupMasterKeyInstalled: onInstalled, onError });
    await primeSession(config);

    await __processSenderKeyDistForTest(config, {
      type: 'group_sender_key_dist',
      delivery_receipt_id: 'rcp-MK1',
      envelope: 'AA==',
    });

    expect(savedMasterKeys).toHaveLength(1);
    expect(savedMasterKeys[0]?.groupId).toBe(GID);
    expect(Array.from(savedMasterKeys[0]?.key ?? [])).toEqual(Array.from(masterKey));
    expect(onInstalled).toHaveBeenCalledWith(GID);
    // ⚠️ ACK 이 핵심 — 안 하면 서버 큐에 48h 남아 접속마다 재푸시된다.
    expect(mockAck).toHaveBeenCalledWith('rcp-MK1');
    expect(onError).not.toHaveBeenCalled();
    // sender chain 은 건드리지 않는다 (마스터 키는 다른 축이다).
    expect(await config.sessionStore.loadSenderChain(GID)).toBeNull();
  });

  it('SKDM 도 마스터 키도 아니면 · 예전처럼 onError · ACK 안 함 (평범한 1:1 텍스트)', async () => {
    primeUnsealAndDecode(new Uint8Array([0x99, 0x01, 0x02]));
    mockDecodeDistribution.mockImplementationOnce(() => {
      throw new Error('not a sender key distribution');
    });

    const onInstalled = jest.fn();
    const onError = jest.fn();
    const config = makeConfig({ onGroupMasterKeyInstalled: onInstalled, onError });
    await primeSession(config);

    await __processSenderKeyDistForTest(config, {
      type: 'group_sender_key_dist',
      delivery_receipt_id: 'rcp-MK2',
      envelope: 'AA==',
    });

    expect(savedMasterKeys).toHaveLength(0);
    expect(onInstalled).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalled();
    expect(mockAck).not.toHaveBeenCalledWith('rcp-MK2');
  });
});

/**
 * 상대가 X3DH 를 **새로 시작**했을 때 (봉투에 ekPub 이 실려 옴) 내 옛 세션을 버리고
 * 함께 재-init 하는가.
 *
 * ⚠️ 회귀 (2026-08-16 실기기 실측): 1:1 경로는 이걸 이미 하고 있었는데
 * (`normal-message-ws.ts:478-492`) **그룹 제어 프레임 경로에만 없었다.**
 * `session === null` 일 때만 respond 했다.
 *
 * 그래서 두 기기의 Ratchet 이 한 번 어긋나면 영원히 못 맞췄다: 상대는 새 SK 로
 * 봉인해 보내는데 나는 옛 세션으로 열려다 `DecryptFail: AEAD tag verify failed`,
 * ACK 을 안 하니 서버가 재전송, 다시 같은 실패 — **무한 루프**. 새로 만든 그룹의
 * 마스터키·SKDM 이 통째로 이 이유로 죽었다.
 *
 * (이 실패가 보이게 된 것 자체가 같은 날 silentConfig 를 걷어낸 덕분이다.)
 */
describe('processSenderKeyDist · 상대가 X3DH 재-init 하면 함께 재수립', () => {
  const SESSION_AD = (() => {
    // AD 앞 32B = 그 세션을 만든 상대의 identity_pub (사칭 방어 판정 근거).
    const ad = new Uint8Array(64);
    ad.set(new Uint8Array(32).fill(0xaa), 0);
    return ad;
  })();

  function existingSession() {
    return {
      rootKey: new Uint8Array(32).fill(0x11),
      sendChain: {
        dhPriv: new Uint8Array(32),
        dhPub: new Uint8Array(32),
        chainKey: new Uint8Array(32),
        messageNumber: 3,
      },
      recvChain: null,
      skippedMessageKeys: new Map(),
      previousCounter: 0,
      associatedData: SESSION_AD,
    };
  }

  function primeUnseal(senderIdentityPub: Uint8Array): void {
    mockUnsealSender.mockReturnValueOnce({
      cert: { senderId: 'bob', senderIdentityPub, timestamp: 0 },
      innerEnvelopeBytes: new Uint8Array([1]),
      recipientId: 'alice',
      timestamp: 0,
      messageId: new Uint8Array(16),
    });
  }

  it('ekPub 이 실려 오면 기존 세션이 있어도 X3DH respond 로 갈아탄다', async () => {
    primeUnseal(new Uint8Array(32).fill(0xaa)); // 기존 세션과 같은 신원
    mockDecodeInnerEnvelope.mockReturnValueOnce({
      oneToOne: { ekPub: new Uint8Array(32).fill(0x55), oneTimePrekeyId: null },
    });
    mockDecodeOne.mockResolvedValueOnce({
      plaintext: new Uint8Array([1, 2, 3]),
      sessionNext: existingSession(),
    });
    mockDecodeDistribution.mockReturnValueOnce({
      groupId: 'grp-x',
      senderId: 'bob',
      chainKey: new Uint8Array(32),
      signingPub: new Uint8Array(32),
      messageNumber: 0,
    });
    mockReceiveSeed.mockReturnValueOnce({
      ownChain: {
        chainKey: new Uint8Array(32),
        signingPriv: new Uint8Array(32),
        signingPub: new Uint8Array(32),
        messageNumber: 0,
      },
      otherChains: new Map(),
    });

    const onError = jest.fn();
    const config = makeConfig({ onError });
    await config.sessionStore.saveSession('bob', existingSession());

    await __processSenderKeyDistForTest(config, {
      type: 'group_sender_key_dist',
      delivery_receipt_id: 'rcp-RE1',
      envelope: 'AA==',
    });

    // 재수립이 일어나 설치까지 갔다 = ACK.
    expect(mockAck).toHaveBeenCalledWith('rcp-RE1');
    expect(onError).not.toHaveBeenCalled();
  });

  it('다른 신원이 ekPub 으로 세션을 갈아치우려 하면 거부한다 (사칭 방어)', async () => {
    primeUnseal(new Uint8Array(32).fill(0xbb)); // 기존 세션(0xaa)과 다른 신원
    mockDecodeInnerEnvelope.mockReturnValueOnce({
      oneToOne: { ekPub: new Uint8Array(32).fill(0x55), oneTimePrekeyId: null },
    });

    const onError = jest.fn();
    // 서버 등록 키와도 불일치 → fail-closed.
    const config = makeConfig({
      onError,
      identityLookup: async () => new Uint8Array(32).fill(0xcc),
    });
    await config.sessionStore.saveSession('bob', existingSession());

    await __processSenderKeyDistForTest(config, {
      type: 'group_sender_key_dist',
      delivery_receipt_id: 'rcp-RE2',
      envelope: 'AA==',
    });

    expect(onError).toHaveBeenCalled();
    expect(mockAck).not.toHaveBeenCalledWith('rcp-RE2');
    // 기존 세션은 살아 있어야 한다 — 아무나 못 지운다.
    expect(await config.sessionStore.loadSession('bob')).not.toBeNull();
  });

  it('서버 등록 키와 일치하면 정상 회전으로 보고 허용한다 (재설치 등)', async () => {
    const rotated = new Uint8Array(32).fill(0xbb);
    primeUnseal(rotated);
    mockDecodeInnerEnvelope.mockReturnValueOnce({
      oneToOne: { ekPub: new Uint8Array(32).fill(0x55), oneTimePrekeyId: null },
    });
    mockDecodeOne.mockResolvedValueOnce({
      plaintext: new Uint8Array([1, 2, 3]),
      sessionNext: existingSession(),
    });
    mockDecodeDistribution.mockReturnValueOnce({
      groupId: 'grp-x',
      senderId: 'bob',
      chainKey: new Uint8Array(32),
      signingPub: new Uint8Array(32),
      messageNumber: 0,
    });
    mockReceiveSeed.mockReturnValueOnce({
      ownChain: {
        chainKey: new Uint8Array(32),
        signingPriv: new Uint8Array(32),
        signingPub: new Uint8Array(32),
        messageNumber: 0,
      },
      otherChains: new Map(),
    });

    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const onError = jest.fn();
    const config = makeConfig({ onError, identityLookup: async () => rotated });
    await config.sessionStore.saveSession('bob', existingSession());

    await __processSenderKeyDistForTest(config, {
      type: 'group_sender_key_dist',
      delivery_receipt_id: 'rcp-RE3',
      envelope: 'AA==',
    });

    warn.mockRestore();
    expect(mockAck).toHaveBeenCalledWith('rcp-RE3');
    expect(onError).not.toHaveBeenCalled();
  });
});

/**
 * 제어 프레임을 내 세션으로 못 열면 **상대에게 세션 재수립을 요청**한다.
 *
 * ⚠️ 회귀 (2026-08-17 실기기 실측): 이게 없어서 **멤버끼리** 서로의 SKDM 을 영영
 * 못 열었다. 방장↔멤버는 매번 새 X3DH 라 멀쩡한데, 멤버끼리는 예전부터 어긋난
 * 1:1 세션 위에 continuation(`ekPub` 없음)이 나가서 `DecryptFail` 로 죽고,
 * ACK 을 안 하니 서버가 재전송하고, 다시 같은 실패 — 무한 루프였다.
 * `ekPub` 이 없으니 X3DH 재-init 도 못 탄다.
 *
 * 사용자 증상: "방장이 쓴 것만 보이고 다른 멤버가 쓴 건 안 보인다."
 *
 * 상대가 세션을 버리면 다음 봉투가 X3DH init 으로 나가고(`ekPub` 포함) 받는 쪽이
 * 재수립해 복구된다 — 1:1 축이 이미 쓰는 배관(`requestSessionReset`)과 같다.
 */
describe('processSenderKeyDist · 복호 실패 시 세션 재수립 요청', () => {
  function primeUnsealAndFailingDecode(sentAt = 0): void {
    mockUnsealSender.mockReturnValueOnce({
      cert: { senderId: 'bob', senderIdentityPub: new Uint8Array(32), timestamp: sentAt },
      innerEnvelopeBytes: new Uint8Array([1]),
      recipientId: 'alice',
      timestamp: sentAt,
      messageId: new Uint8Array(16),
    });
    // ekPub 없는 continuation — 재-init 으로는 복구 불가.
    mockDecodeInnerEnvelope.mockReturnValueOnce({ oneToOne: {} });
    mockDecodeOne.mockRejectedValueOnce(new Error('DecryptFail: AEAD tag verify failed'));
  }

  beforeEach(() => {
    mockSecure.clear();
    __resetPeerFrameWatermark();
  });

  async function seedSession(config: NormalGroupWsConfig): Promise<void> {
    await config.sessionStore.saveSession('bob', {
      rootKey: new Uint8Array(32),
      sendChain: {
        dhPriv: new Uint8Array(32),
        dhPub: new Uint8Array(32),
        chainKey: new Uint8Array(32),
        messageNumber: 0,
      },
      recvChain: null,
      skippedMessageKeys: new Map(),
      previousCounter: 0,
      associatedData: new Uint8Array(64),
    });
  }

  it('그룹 축 프레임이면 상대에게 재수립을 요청한다', async () => {
    primeUnsealAndFailingDecode();
    const onLost = jest.fn();
    const config = makeConfig({ onPeerSessionLost: onLost });
    await seedSession(config);

    await __processSenderKeyDistForTest(config, {
      type: 'group_sender_key_dist',
      delivery_receipt_id: 'rcp-SL1',
      envelope: 'AA==',
      group_id: `sg_${'a'.repeat(64)}`,
    });

    // 그 프레임의 방도 같이 넘긴다 — 세션을 새로 맺은 뒤 그 방 키를 다시 요청한다 (2026-11-11).
    expect(onLost).toHaveBeenCalledWith('bob', `sg_${'a'.repeat(64)}`);
    // 실패한 프레임은 ACK 하지 않는다 — 서버 재전송으로 복구를 노린다.
    expect(mockAck).not.toHaveBeenCalledWith('rcp-SL1');
  });

  /**
   * ⚠️ 이 가드가 없으면 멀쩡한 세션을 계속 무너뜨린다.
   *
   * 이 함수는 라우터가 **모든** `inner.oneToOne` 프레임을 흘려보내는 자리라
   * 평범한 1:1 텍스트도 지나간다. 그건 1:1 구독이 이미 처리해 ratchet 을
   * 진행시킨 뒤일 수 있고, 그 중복 실패로 리셋을 쏘면 안 된다.
   */
  it('방 축이 없는(=1:1 텍스트일 수 있는) 프레임에서는 요청하지 않는다', async () => {
    primeUnsealAndFailingDecode();
    const onLost = jest.fn();
    const config = makeConfig({ onPeerSessionLost: onLost });
    await seedSession(config);

    await __processSenderKeyDistForTest(config, {
      type: 'group_sender_key_dist',
      delivery_receipt_id: 'rcp-SL2',
      envelope: 'AA==',
      // group_id 없음
    });

    expect(onLost).not.toHaveBeenCalled();
  });

  /**
   * 회귀 (2026-10-21 · 에뮬 오프라인 수신 실측): 10/20 의 SKDM 이 큐에 남아, 접속할 때마다
   * 멀쩡한 세션을 부쉈다 — 바로 뒤의 1:1 메시지가 영구 복호 불가가 됐다.
   */
  it('이미 더 나중 프레임을 연 상대의 옛 프레임이면 요청하지 않는다 — 지금 세션을 지킨다', async () => {
    noteFrameOpened('alice', 'normal', 'bob', 2_000_000);
    primeUnsealAndFailingDecode(1_000_000);
    const onLost = jest.fn();
    const config = makeConfig({ onPeerSessionLost: onLost });
    await seedSession(config);

    await __processSenderKeyDistForTest(config, {
      type: 'group_sender_key_dist',
      delivery_receipt_id: 'rcp-SL3',
      envelope: 'AA==',
      group_id: `g_${'a'.repeat(64)}`,
    });

    expect(onLost).not.toHaveBeenCalled();
    expect(await config.sessionStore.loadSession('bob')).not.toBeNull();
    // 프레임은 그대로 둔다 — 판정이 틀려도 메시지를 버리지 않는다.
    expect(mockAck).not.toHaveBeenCalledWith('rcp-SL3');
  });

  it('세션이 없을 때 온 옛 프레임(first receive)도 요청하지 않는다', async () => {
    noteFrameOpened('alice', 'normal', 'bob', 2_000_000);
    primeUnsealAndFailingDecode(1_000_000);
    const onLost = jest.fn();
    const config = makeConfig({ onPeerSessionLost: onLost });

    await __processSenderKeyDistForTest(config, {
      type: 'group_sender_key_dist',
      delivery_receipt_id: 'rcp-SL4',
      envelope: 'AA==',
      group_id: `g_${'a'.repeat(64)}`,
    });

    expect(onLost).not.toHaveBeenCalled();
    expect(mockAck).not.toHaveBeenCalledWith('rcp-SL4');
  });

  it('이미 연 것보다 나중에 봉인된 프레임이 못 열리면 예전처럼 요청한다', async () => {
    noteFrameOpened('alice', 'normal', 'bob', 2_000_000);
    primeUnsealAndFailingDecode(3_000_000);
    const onLost = jest.fn();
    const config = makeConfig({ onPeerSessionLost: onLost });
    await seedSession(config);

    await __processSenderKeyDistForTest(config, {
      type: 'group_sender_key_dist',
      delivery_receipt_id: 'rcp-SL5',
      envelope: 'AA==',
      group_id: `g_${'a'.repeat(64)}`,
    });

    // 그 프레임의 방도 같이 넘긴다 — 세션을 새로 맺은 뒤 그 방 키를 다시 요청한다 (2026-11-11).
    expect(onLost).toHaveBeenCalledWith('bob', `g_${'a'.repeat(64)}`);
  });
});

/**
 * 옛 세션의 잔재라 영영 못 여는 제어 프레임은 **다른 접속에서 한 번 더 실패하면** 놓아준다
 * (2026-10-24 · QA 10/23). 예전엔 NO-ACK 로 7일 동안 접속할 때마다 같은 발신자의 새 프레임보다
 * 먼저 와서 같은 실패를 되풀이했다 ("ACK 안 함(서버가 재전송한다)" 3건 · 매 접속).
 */
describe('processSenderKeyDist · 옛 세션 잔재 제어 프레임 놓아주기', () => {
  const GROUP = `g_${'a'.repeat(64)}`;
  const AEAD_FAIL = (): Error => new DecryptFail();

  function primeFailingDecode(sentAt: number, err: Error): void {
    mockUnsealSender.mockReturnValueOnce({
      cert: { senderId: 'bob', senderIdentityPub: new Uint8Array(32), timestamp: sentAt },
      innerEnvelopeBytes: new Uint8Array([1]),
      recipientId: 'alice',
      timestamp: sentAt,
      messageId: new Uint8Array(16),
    });
    mockDecodeInnerEnvelope.mockReturnValueOnce({ oneToOne: {} });
    mockDecodeOne.mockRejectedValueOnce(err);
  }

  async function configWithSession(clock: { now: number }, onLost = jest.fn()) {
    const config = makeConfig({ onPeerSessionLost: onLost, now: () => clock.now });
    await config.sessionStore.saveSession('bob', {
      rootKey: new Uint8Array(32),
      sendChain: {
        dhPriv: new Uint8Array(32),
        dhPub: new Uint8Array(32),
        chainKey: new Uint8Array(32),
        messageNumber: 0,
      },
      recvChain: null,
      skippedMessageKeys: new Map(),
      previousCounter: 0,
      associatedData: new Uint8Array(64),
    });
    return config;
  }

  async function deliver(config: NormalGroupWsConfig, receiptId: string, groupId?: string) {
    await __processSenderKeyDistForTest(config, {
      type: 'group_sender_key_dist',
      delivery_receipt_id: receiptId,
      envelope: 'AA==',
      ...(groupId !== undefined && { group_id: groupId }),
    });
  }

  let warn: jest.SpyInstance;
  beforeEach(() => {
    mockSecure.clear();
    __resetPeerFrameWatermark();
    resetStaleGroupKAuthorRetryState();
    warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    warn.mockRestore();
  });

  it('처음 실패에서는 남겨 두고, 다음 접속에서 또 못 열면 ACK 해 놓아준다', async () => {
    noteFrameOpened('alice', 'normal', 'bob', 2_000_000);
    const clock = { now: 1_700_000_000_000 };
    const onLost = jest.fn();
    const config = await configWithSession(clock, onLost);

    primeFailingDecode(1_000_000, AEAD_FAIL());
    await deliver(config, 'rcp-OLD', GROUP);
    expect(mockAck).not.toHaveBeenCalledWith('rcp-OLD');

    clock.now += 4 * 60_000; // 다음 접속 (QA: 4분 뒤 재접속)
    primeFailingDecode(1_000_000, AEAD_FAIL());
    await deliver(config, 'rcp-OLD', GROUP);
    expect(mockAck).toHaveBeenCalledWith('rcp-OLD');
    // 세션은 그대로 · 재수립 요청도 없다.
    expect(onLost).not.toHaveBeenCalled();
    expect(await config.sessionStore.loadSession('bob')).not.toBeNull();
  });

  it('같은 접속 안의 겹친 사본(30초 안)은 두 번째 실패로 세지 않는다', async () => {
    noteFrameOpened('alice', 'normal', 'bob', 2_000_000);
    const clock = { now: 1_700_000_000_000 };
    const config = await configWithSession(clock);

    primeFailingDecode(1_000_000, AEAD_FAIL());
    await deliver(config, 'rcp-DUP', GROUP);
    clock.now += 2_000;
    primeFailingDecode(1_000_000, AEAD_FAIL());
    await deliver(config, 'rcp-DUP', GROUP);

    expect(mockAck).not.toHaveBeenCalledWith('rcp-DUP');
  });

  it('이미 연 것보다 나중에 봉인된 프레임은 몇 번을 실패해도 놓아주지 않는다', async () => {
    noteFrameOpened('alice', 'normal', 'bob', 2_000_000);
    const clock = { now: 1_700_000_000_000 };
    const config = await configWithSession(clock);

    for (let i = 0; i < 3; i++) {
      primeFailingDecode(3_000_000, AEAD_FAIL());
      await deliver(config, 'rcp-NEW', GROUP);
      clock.now += 5 * 60_000;
    }

    expect(mockAck).not.toHaveBeenCalledWith('rcp-NEW');
  });

  it('복호 실패가 아닌 오류(저장소 · 키 저장소 등)면 놓아주지 않는다', async () => {
    noteFrameOpened('alice', 'normal', 'bob', 2_000_000);
    const clock = { now: 1_700_000_000_000 };
    const config = await configWithSession(clock);

    for (let i = 0; i < 3; i++) {
      primeFailingDecode(1_000_000, new Error('keystore not ready'));
      await deliver(config, 'rcp-IO', GROUP);
      clock.now += 5 * 60_000;
    }

    expect(mockAck).not.toHaveBeenCalledWith('rcp-IO');
  });

  it('방 축이 없는 프레임(1:1 텍스트일 수 있다)은 놓아주지 않는다', async () => {
    noteFrameOpened('alice', 'normal', 'bob', 2_000_000);
    const clock = { now: 1_700_000_000_000 };
    const config = await configWithSession(clock);

    for (let i = 0; i < 3; i++) {
      primeFailingDecode(1_000_000, AEAD_FAIL());
      await deliver(config, 'rcp-1to1');
      clock.now += 5 * 60_000;
    }

    expect(mockAck).not.toHaveBeenCalledWith('rcp-1to1');
  });
});

describe('processSenderKeyDist · 배포자 신원 강제 (2026-08-06 감사 fix)', () => {
  it('claimed senderId 가 봉인 발신자와 다르면 · 설치 거부 · ACK 안 함', async () => {
    // Mallory 가 1:1 세션만 맺은 뒤 "나는 bob 이다" 라고 주장하는 SKDM 을 보낸다.
    // 예전에는 이 값이 그대로 설치 축이 되어 bob 의 chain 을 덮어썼다 —
    // bob 발 정상 메시지가 전부 SignatureInvalid 로 깨지고, 이어서 Mallory 가
    // 자기 서명키로 만든 봉투가 bob 발 메시지로 표시됐다.
    mockUnsealSender.mockReturnValueOnce({
      cert: {
        senderId: 'mallory', // 실제로 봉인한 주체
        senderIdentityPub: new Uint8Array(32),
        timestamp: 0,
      },
      innerEnvelopeBytes: new Uint8Array([1]),
      recipientId: 'alice',
      timestamp: 0,
      messageId: new Uint8Array(16),
    });
    mockDecodeOne.mockResolvedValueOnce({
      plaintext: new Uint8Array([1, 2, 3, 4]),
      sessionNext: {
        rootKey: new Uint8Array(32),
        sendChain: {
          dhPriv: new Uint8Array(32),
          dhPub: new Uint8Array(32),
          chainKey: new Uint8Array(32),
          messageNumber: 0,
        },
        recvChain: null,
        skippedMessageKeys: new Map(),
        previousCounter: 0,
        associatedData: new Uint8Array(64),
      },
    });
    mockDecodeDistribution.mockReturnValueOnce({
      groupId: 'grp-x',
      senderId: 'bob', // ← self-claimed · 위조
      chainKey: new Uint8Array(32),
      signingPub: new Uint8Array(32),
      messageNumber: 0,
    });

    const onError = jest.fn();
    const onSeed = jest.fn();
    const config = makeConfig({ onError, onSenderKeyDistributionReceived: onSeed });
    await config.sessionStore.saveSession('mallory', {
      rootKey: new Uint8Array(32),
      sendChain: {
        dhPriv: new Uint8Array(32),
        dhPub: new Uint8Array(32),
        chainKey: new Uint8Array(32),
        messageNumber: 0,
      },
      recvChain: null,
      skippedMessageKeys: new Map(),
      previousCounter: 0,
      associatedData: new Uint8Array(64),
    });

    await __processSenderKeyDistForTest(config, {
      type: 'group_sender_key_dist',
      delivery_receipt_id: 'rcp-EVIL',
      envelope: 'AA==',
    });

    // 설치도 · 통지도 · ACK 도 없어야 한다.
    expect(mockReceiveSeed).not.toHaveBeenCalled();
    expect(onSeed).not.toHaveBeenCalled();
    expect(mockAck).not.toHaveBeenCalledWith('rcp-EVIL');
    expect(await config.sessionStore.loadSenderChain('grp-x')).toBeNull();
    expect(onError).toHaveBeenCalledTimes(1);
    expect((onError.mock.calls[0][0] as Error).message).toContain('SKDM sender mismatch');
  });
});

describe('subscribeNormalGroupMessages · shared-socket peek + dispatch', () => {
  it('routes an inner.group frame to processGroupDelivery (installs seed · decodes · ACKs)', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { subscribeNormalGroupMessages } = require('@/features/chats/normal-group-ws');
    mockUnsealSender.mockReturnValueOnce({
      cert: {
        senderId: 'bob',
        senderIdentityPub: new Uint8Array(32),
        timestamp: 1_700_000_000_000,
      },
      innerEnvelopeBytes: new Uint8Array([1, 2, 3]),
      recipientId: 'alice',
      timestamp: 1_700_000_000_000,
      messageId: new Uint8Array(16).fill(0x0a),
    });
    // Router · unseal 1회 + processGroupDelivery 안에서 unseal 1회 → 2회 필요.
    mockUnsealSender.mockReturnValueOnce({
      cert: {
        senderId: 'bob',
        senderIdentityPub: new Uint8Array(32),
        timestamp: 1_700_000_000_000,
      },
      innerEnvelopeBytes: new Uint8Array([1, 2, 3]),
      recipientId: 'alice',
      timestamp: 1_700_000_000_000,
      messageId: new Uint8Array(16).fill(0x0a),
    });
    mockDecodeInnerEnvelope.mockReturnValue({
      group: {
        groupId: 'grp-x',
        senderId: 'bob',
        messageNumber: 1,
        ciphertext: new Uint8Array(),
        signature: new Uint8Array(),
      },
    });
    mockDecodeGroup.mockResolvedValueOnce({
      plaintext: new TextEncoder().encode('hello group'),
      stateNext: {
        ownChain: {
          chainKey: new Uint8Array(32),
          signingPriv: new Uint8Array(32),
          signingPub: new Uint8Array(32),
          messageNumber: 0,
        },
        otherChains: new Map([
          [
            'bob',
            {
              chainKey: new Uint8Array(32),
              signingPub: new Uint8Array(32),
              messageNumber: 0,
            },
          ],
        ]),
      },
    });

    const config = makeConfig();
    await config.sessionStore.saveSenderChain('grp-x', {
      ownChain: {
        chainKey: new Uint8Array(32),
        signingPriv: new Uint8Array(32),
        signingPub: new Uint8Array(32),
        messageNumber: 0,
      },
      otherChains: new Map([
        [
          'bob',
          {
            chainKey: new Uint8Array(32),
            signingPub: new Uint8Array(32),
            messageNumber: 0,
          },
        ],
      ]),
    });

    const unsub = subscribeNormalGroupMessages(config);
    expect(mockConnect).toHaveBeenCalledTimes(1);
    expect(registeredHandlers).toHaveLength(1);

    // Push a flat delivery frame through the shared socket.
    registeredHandlers[0]?.({
      delivery_receipt_id: 'rcp-router-1',
      envelope_base64: 'AAAA',
      // 그룹 fan-out 은 언제나 그룹 id 를 싣는다 (use-normal-group · conversationId 필수).
      conversation_id: 'g_x',
    });
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));

    expect(config.onDecodedGroupMessage).toHaveBeenCalledTimes(1);
    expect(mockAck).toHaveBeenCalledWith('rcp-router-1');
    unsub();
    expect(registeredHandlers).toHaveLength(0);
  });

  it('routes an inner.oneToOne + distribution plaintext to processSenderKeyDist (installs)', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { subscribeNormalGroupMessages } = require('@/features/chats/normal-group-ws');
    // Router peek unseal.
    mockUnsealSender.mockReturnValueOnce({
      cert: {
        senderId: 'bob',
        senderIdentityPub: new Uint8Array(32),
        timestamp: 0,
      },
      innerEnvelopeBytes: new Uint8Array([1]),
      recipientId: 'alice',
      timestamp: 0,
      messageId: new Uint8Array(16),
    });
    // processSenderKeyDist inner unseal.
    mockUnsealSender.mockReturnValueOnce({
      cert: {
        senderId: 'bob',
        senderIdentityPub: new Uint8Array(32),
        timestamp: 0,
      },
      innerEnvelopeBytes: new Uint8Array([1]),
      recipientId: 'alice',
      timestamp: 0,
      messageId: new Uint8Array(16),
    });
    mockDecodeInnerEnvelope.mockReturnValue({
      oneToOne: {
        dhPub: new Uint8Array(32),
        previousCounter: 0,
        messageNumber: 0,
        ciphertext: new Uint8Array(),
      },
    });
    mockDecodeOne.mockResolvedValueOnce({
      plaintext: new Uint8Array([9, 9, 9]),
      sessionNext: {
        rootKey: new Uint8Array(32),
        sendChain: {
          dhPriv: new Uint8Array(32),
          dhPub: new Uint8Array(32),
          chainKey: new Uint8Array(32),
          messageNumber: 0,
        },
        recvChain: null,
        skippedMessageKeys: new Map(),
        previousCounter: 0,
        associatedData: new Uint8Array(64),
      },
    });
    mockDecodeDistribution.mockReturnValueOnce({
      groupId: 'g_y',
      senderId: 'bob',
      chainKey: new Uint8Array(32),
      signingPub: new Uint8Array(32),
      messageNumber: 0,
    });
    mockReceiveSeed.mockReturnValueOnce({
      ownChain: {
        chainKey: new Uint8Array(0),
        signingPriv: new Uint8Array(0),
        signingPub: new Uint8Array(0),
        messageNumber: 0,
      },
      otherChains: new Map([
        [
          'bob',
          {
            chainKey: new Uint8Array(32),
            signingPub: new Uint8Array(32),
            messageNumber: 0,
          },
        ],
      ]),
    });

    const onSeed = jest.fn();
    const config = makeConfig({ onSenderKeyDistributionReceived: onSeed });
    await config.sessionStore.saveSession('bob', {
      rootKey: new Uint8Array(32),
      sendChain: {
        dhPriv: new Uint8Array(32),
        dhPub: new Uint8Array(32),
        chainKey: new Uint8Array(32),
        messageNumber: 0,
      },
      recvChain: null,
      skippedMessageKeys: new Map(),
      previousCounter: 0,
      associatedData: new Uint8Array(64),
    });

    const unsub = subscribeNormalGroupMessages(config);
    registeredHandlers[0]?.({
      delivery_receipt_id: 'rcp-router-dist',
      envelope_base64: 'AAAA',
      // SKDM 은 서버가 언제나 conversation_id=그룹 id 로 싣는다 (`/groups/sender_key_dist`).
      conversation_id: 'g_y',
    });
    // 2 microtasks for router unseal + inner processSenderKeyDist chain.
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));

    expect(mockReceiveSeed).toHaveBeenCalledTimes(1);
    expect(onSeed).toHaveBeenCalledWith({
      groupId: 'g_y',
      senderId: 'bob',
      messageNumber: 0,
    });
    expect(mockAck).toHaveBeenCalledWith('rcp-router-dist');
    unsub();
  });

  it('1:1 프레임(conversation_id 없음)은 열지도 · 세션을 건드리지도 않는다 (2026-10-20)', async () => {
    // 예전엔 SKDM 인지 보려고 1:1 프레임도 1:1 세션으로 복호하고 세션까지 저장했다. 같은
    // 프레임을 1:1 구독도 동시에 열어, 먼저 끝난 쪽이 메시지 키를 써 버려 다른 쪽이 실패했다.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { subscribeNormalGroupMessages } = require('@/features/chats/normal-group-ws');
    const onErr = jest.fn();
    const onSeed = jest.fn();
    const config = makeConfig({
      onError: onErr,
      onSenderKeyDistributionReceived: onSeed,
    });
    const saveSession = jest.spyOn(config.sessionStore, 'saveSession');
    const loadSession = jest.spyOn(config.sessionStore, 'loadSession');

    const unsub = subscribeNormalGroupMessages(config);
    registeredHandlers[0]?.({
      delivery_receipt_id: 'rcp-router-txt',
      envelope_base64: 'AAAA',
    });
    registeredHandlers[0]?.({
      delivery_receipt_id: 'rcp-router-txt-null',
      envelope_base64: 'AAAA',
      conversation_id: null,
    });
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));

    expect(mockUnsealSender).not.toHaveBeenCalled();
    expect(mockDecodeOne).not.toHaveBeenCalled();
    expect(loadSession).not.toHaveBeenCalled();
    expect(saveSession).not.toHaveBeenCalled();
    expect(onErr).not.toHaveBeenCalled();
    expect(onSeed).not.toHaveBeenCalled();
    expect(mockAck).not.toHaveBeenCalled();
    unsub();
  });
});

describe('UnknownSender 보류 · SKDM 설치 시 재처리 (2026-08-06 실기기 fix)', () => {
  it('chain 없이 도착한 프레임을 보류했다가 · SKDM 설치 직후 복호해 전달한다', async () => {
    // ── 1. bob 의 chain 이 없는 상태에서 그룹 메시지 도착 → 보류 (ACK 안 함).
    mockUnsealSender.mockReturnValueOnce({
      cert: { senderId: 'bob', senderIdentityPub: new Uint8Array(32), timestamp: 0 },
      innerEnvelopeBytes: new Uint8Array([1, 2, 3]),
      recipientId: 'alice',
      timestamp: 0,
      messageId: new Uint8Array(16),
    });
    mockDecodeInnerEnvelope.mockReturnValueOnce({
      group: {
        groupId: 'grp-late',
        senderId: 'bob',
        messageNumber: 0,
        ciphertext: new Uint8Array(),
        signature: new Uint8Array(),
      },
    });

    const onDecoded = jest.fn();
    const config = makeConfig({ onDecodedGroupMessage: onDecoded });
    // ownChain 은 있으나 bob 의 otherChain 이 아직 없다 (SKDM 미도착).
    await config.sessionStore.saveSenderChain('grp-late', {
      ownChain: {
        chainKey: new Uint8Array(32),
        signingPriv: new Uint8Array(32),
        signingPub: new Uint8Array(32),
        messageNumber: 0,
      },
      otherChains: new Map(),
    });

    await __processGroupDeliveryForTest(config, {
      type: 'group_message_delivery',
      delivery_receipt_id: 'rcp-late',
      envelope: 'TEST-WIRE',
      group_id: 'grp-late',
    });

    // 이 시점: 복호 실패 · 전달 없음 · ACK 없음 (서버 큐 보존).
    expect(onDecoded).not.toHaveBeenCalled();
    expect(mockAck).not.toHaveBeenCalledWith('rcp-late');

    // ── 2. bob 의 SKDM 이 도착해 chain 이 설치된다.
    mockUnsealSender.mockReturnValueOnce({
      cert: { senderId: 'bob', senderIdentityPub: new Uint8Array(32), timestamp: 0 },
      innerEnvelopeBytes: new Uint8Array([9]),
      recipientId: 'alice',
      timestamp: 0,
      messageId: new Uint8Array(16),
    });
    mockDecodeOne.mockResolvedValueOnce({
      plaintext: new Uint8Array([1, 2, 3, 4]),
      sessionNext: {
        rootKey: new Uint8Array(32),
        sendChain: {
          dhPriv: new Uint8Array(32),
          dhPub: new Uint8Array(32),
          chainKey: new Uint8Array(32),
          messageNumber: 0,
        },
        recvChain: null,
        skippedMessageKeys: new Map(),
        previousCounter: 0,
        associatedData: new Uint8Array(64),
      },
    });
    mockDecodeDistribution.mockReturnValueOnce({
      groupId: 'grp-late',
      senderId: 'bob',
      chainKey: new Uint8Array(32),
      signingPub: new Uint8Array(32),
      messageNumber: 0,
    });
    const withBob = new Map([
      ['bob', { chainKey: new Uint8Array(32), signingPub: new Uint8Array(32), messageNumber: 0 }],
    ]);
    mockReceiveSeed.mockReturnValueOnce({
      ownChain: {
        chainKey: new Uint8Array(32),
        signingPriv: new Uint8Array(32),
        signingPub: new Uint8Array(32),
        messageNumber: 0,
      },
      otherChains: withBob,
    });
    await config.sessionStore.saveSession('bob', {
      rootKey: new Uint8Array(32),
      sendChain: {
        dhPriv: new Uint8Array(32),
        dhPub: new Uint8Array(32),
        chainKey: new Uint8Array(32),
        messageNumber: 0,
      },
      recvChain: null,
      skippedMessageKeys: new Map(),
      previousCounter: 0,
      associatedData: new Uint8Array(64),
    });

    // ⚠️ SKDM 프레임 자신의 inner 도 한 번 디코드된다 (2026-08-16).
    // `processSenderKeyDist` 는 이제 상대가 X3DH 를 새로 시작했는지(ekPub 유무)를
    // 보려고 세션 유무와 무관하게 inner 를 훑는다 — 그게 없으면 Ratchet 이 한 번
    // 어긋났을 때 영원히 못 맞춘다. 여기서는 세션이 이미 있고 ekPub 도 없으므로
    // 재수립은 일어나지 않고, 예전과 같이 기존 세션으로 복호한다.
    mockDecodeInnerEnvelope.mockReturnValueOnce({ oneToOne: {} });

    // 보류분 재처리에서 쓸 mock (원본 wire 가 그대로 다시 들어온다).
    mockUnsealSender.mockReturnValueOnce({
      cert: { senderId: 'bob', senderIdentityPub: new Uint8Array(32), timestamp: 0 },
      innerEnvelopeBytes: new Uint8Array([1, 2, 3]),
      recipientId: 'alice',
      timestamp: 0,
      messageId: new Uint8Array(16),
    });
    mockDecodeInnerEnvelope.mockReturnValueOnce({
      group: {
        groupId: 'grp-late',
        senderId: 'bob',
        messageNumber: 0,
        ciphertext: new Uint8Array(),
        signature: new Uint8Array(),
      },
    });
    mockDecodeGroup.mockResolvedValueOnce({
      plaintext: new TextEncoder().encode('늦게 온 첫 답장'),
      stateNext: {
        ownChain: {
          chainKey: new Uint8Array(32),
          signingPriv: new Uint8Array(32),
          signingPub: new Uint8Array(32),
          messageNumber: 0,
        },
        otherChains: withBob,
      },
    });

    await __processSenderKeyDistForTest(config, {
      type: 'group_sender_key_dist',
      delivery_receipt_id: 'rcp-skdm',
      envelope: 'SKDM-WIRE',
    });
    // 보류 재처리는 fire-and-forget · microtask 를 흘려보낸다.
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));

    // ── 3. 보류분이 복호돼 전달되고 ACK 된다 — 서버 재전송/앱 재시작 없이.
    expect(onDecoded).toHaveBeenCalledTimes(1);
    const call = (onDecoded as jest.Mock).mock.calls[0][0];
    expect(call.groupId).toBe('grp-late');
    expect(call.senderId).toBe('bob');
    expect(new TextDecoder().decode(call.plaintext)).toBe('늦게 온 첫 답장');
    expect(mockAck).toHaveBeenCalledWith('rcp-late');
  });
});

describe('서명 불일치 · 받는 쪽이 키를 다시 요청해 복구 (같은 계정 다른 기기)', () => {
  const signatureInvalid = () => {
    const err = new Error('SignatureInvalid: Ed25519 verify failed');
    err.name = 'SignatureInvalid';
    return err;
  };
  const chainWithBob = () => ({
    ownChain: {
      chainKey: new Uint8Array(32),
      signingPriv: new Uint8Array(32),
      signingPub: new Uint8Array(32),
      messageNumber: 0,
    },
    otherChains: new Map([
      ['bob', { chainKey: new Uint8Array(32), signingPub: new Uint8Array(32), messageNumber: 3 }],
    ]),
  });
  const session = () => ({
    rootKey: new Uint8Array(32),
    sendChain: {
      dhPriv: new Uint8Array(32),
      dhPub: new Uint8Array(32),
      chainKey: new Uint8Array(32),
      messageNumber: 0,
    },
    recvChain: null,
    skippedMessageKeys: new Map(),
    previousCounter: 0,
    associatedData: new Uint8Array(64),
  });

  // makeConfig 의 now 와 같은 시각 — 다시 보내기 창 안의 프레임.
  function queueGroupFrame(groupId: string, sealedBy = 'bob', timestamp = 1_700_000_000_000) {
    mockUnsealSender.mockReturnValueOnce({
      cert: { senderId: sealedBy, senderIdentityPub: new Uint8Array(32), timestamp: 0 },
      innerEnvelopeBytes: new Uint8Array([1]),
      recipientId: 'alice',
      timestamp,
      messageId: new Uint8Array(16),
    });
    mockDecodeInnerEnvelope.mockReturnValueOnce({
      group: {
        groupId,
        senderId: sealedBy,
        messageNumber: 3,
        ciphertext: new Uint8Array(),
        signature: new Uint8Array(),
      },
    });
  }

  function queueSkdm(groupId: string, sealedBy = 'bob', claimed = 'bob') {
    mockUnsealSender.mockReturnValueOnce({
      cert: { senderId: sealedBy, senderIdentityPub: new Uint8Array(32), timestamp: 0 },
      innerEnvelopeBytes: new Uint8Array([9]),
      recipientId: 'alice',
      timestamp: 0,
      messageId: new Uint8Array(16),
    });
    mockDecodeInnerEnvelope.mockReturnValueOnce({ oneToOne: {} });
    mockDecodeOne.mockResolvedValueOnce({
      plaintext: new Uint8Array([1, 2, 3, 4]),
      sessionNext: session(),
    });
    mockDecodeDistribution.mockReturnValueOnce({
      groupId,
      senderId: claimed,
      chainKey: new Uint8Array(32),
      signingPub: new Uint8Array(32),
      messageNumber: 3,
    });
    mockReceiveSeed.mockReturnValueOnce(chainWithBob());
  }

  async function setup(groupId: string) {
    const config = makeConfig();
    await config.sessionStore.saveSenderChain(groupId, chainWithBob());
    await config.sessionStore.saveSession('bob', session());
    await config.sessionStore.saveSession('mallory', session());
    return config;
  }

  const deliver = (config: NormalGroupWsConfig, groupId: string, receiptId: string) =>
    __processGroupDeliveryForTest(config, {
      type: 'group_message_delivery',
      delivery_receipt_id: receiptId,
      envelope: 'TEST-WIRE',
      group_id: groupId,
    });
  const installSkdm = (config: NormalGroupWsConfig, receiptId: string) =>
    __processSenderKeyDistForTest(config, {
      type: 'group_sender_key_dist',
      delivery_receipt_id: receiptId,
      envelope: 'SKDM-WIRE',
    });

  beforeEach(() => {
    mockRequestSenderKeyDist.mockClear();
    clearUnknownSenderPending();
    resetStaleGroupKAuthorRetryState();
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('키 요청은 묶여서 한 번만 나가고 프레임은 ACK 없이 보류된다', async () => {
    const G = 'g_sig_throttle';
    const config = await setup(G);
    queueGroupFrame(G);
    mockDecodeGroup.mockRejectedValueOnce(signatureInvalid());
    queueGroupFrame(G);
    mockDecodeGroup.mockRejectedValueOnce(signatureInvalid());

    await deliver(config, G, 'rcp-sig-1');
    await deliver(config, G, 'rcp-sig-2');

    expect(mockRequestSenderKeyDist).toHaveBeenCalledTimes(1);
    expect(mockRequestSenderKeyDist).toHaveBeenCalledWith(G, 'bob');
    expect(unknownSenderPendingSize()).toBe(2);
    expect(mockAck).not.toHaveBeenCalled();
    expect(config.onDecodedGroupMessage).not.toHaveBeenCalled();
    expect(config.onError).toHaveBeenCalledTimes(2);
    expect((config.onError as jest.Mock).mock.calls[0][0].name).toBe('SignatureInvalid');
  });

  it('다시 보내기 창을 넘긴 옛 프레임은 키를 요청하지 않고 NO-ACK 만 한다', async () => {
    const G = 'g_sig_old';
    const config = await setup(G);
    const windowEdge = 1_700_000_000_000 - GROUP_RESEND_WINDOW_MS;

    queueGroupFrame(G, 'bob', windowEdge - 1);
    mockDecodeGroup.mockRejectedValueOnce(signatureInvalid());
    await deliver(config, G, 'rcp-sig-old');

    expect(mockRequestSenderKeyDist).not.toHaveBeenCalled();
    expect(unknownSenderPendingSize()).toBe(0);
    expect(mockAck).not.toHaveBeenCalled();
    expect((config.onError as jest.Mock).mock.calls[0][0].name).toBe('SignatureInvalid');

    // 창 안의 새 프레임이 오면 그때 정상적으로 요청한다 — 치유 경로는 그대로다.
    queueGroupFrame(G, 'bob', windowEdge);
    mockDecodeGroup.mockRejectedValueOnce(signatureInvalid());
    await deliver(config, G, 'rcp-sig-fresh');

    expect(mockRequestSenderKeyDist).toHaveBeenCalledTimes(1);
    expect(unknownSenderPendingSize()).toBe(1);
  });

  // 지난 번호의 실제 경로(Replay + 다시 보내기)는 sender-key-seed-store-symmetry 의 실제 키 테스트가 본다.
  it('키보다 먼저 온 프레임(번호가 아직 안 지남)이면 새 키로 열어 전달하고 ACK 한다', async () => {
    const G = 'g_sig_heal';
    const config = await setup(G);
    queueGroupFrame(G);
    mockDecodeGroup.mockRejectedValueOnce(signatureInvalid());
    await deliver(config, G, 'rcp-heal');
    expect(mockAck).not.toHaveBeenCalled();

    queueSkdm(G);
    queueGroupFrame(G);
    mockDecodeGroup.mockResolvedValueOnce({
      plaintext: new TextEncoder().encode('복구된 메시지'),
      stateNext: chainWithBob(),
    });
    await installSkdm(config, 'rcp-heal-skdm');

    expect(config.onDecodedGroupMessage).toHaveBeenCalledTimes(1);
    expect(mockAck).toHaveBeenCalledWith('rcp-heal');
    expect(mockAck).toHaveBeenCalledWith('rcp-heal-skdm');
    expect(unknownSenderPendingSize()).toBe(0);
  });

  it('새 키가 이미 그 번호를 지났으면(Replay) 저장 없이 ACK 해 놓아준다', async () => {
    const G = 'g_sig_passed';
    const config = await setup(G);
    queueGroupFrame(G);
    mockDecodeGroup.mockRejectedValueOnce(signatureInvalid());
    await deliver(config, G, 'rcp-passed');

    const replay = new Error('Replay: header.messageNumber=3 < chain.messageNumber=4');
    replay.name = 'Replay';
    queueSkdm(G);
    queueGroupFrame(G);
    mockDecodeGroup.mockRejectedValueOnce(replay);
    await installSkdm(config, 'rcp-passed-skdm');

    expect(config.onDecodedGroupMessage).not.toHaveBeenCalled();
    expect(mockAck).toHaveBeenCalledWith('rcp-passed');
    expect(unknownSenderPendingSize()).toBe(0);
  });

  it('새 키로도 서명이 안 맞으면 다시 보류하지 않고 NO-ACK 로 남긴다', async () => {
    const G = 'g_sig_persist';
    const t0 = 1_900_000_000_000;
    const clock = jest.spyOn(Date, 'now').mockReturnValue(t0);
    const config = await setup(G);
    queueGroupFrame(G);
    mockDecodeGroup.mockRejectedValueOnce(signatureInvalid());
    await deliver(config, G, 'rcp-stuck');
    expect(mockRequestSenderKeyDist).toHaveBeenCalledTimes(1);

    // 요청 제한 창이 지나도 재요청이 안 나가야 한계가 제한 창 덕분이 아니다.
    clock.mockReturnValue(t0 + 61_000);
    queueSkdm(G);
    queueGroupFrame(G);
    mockDecodeGroup.mockRejectedValueOnce(signatureInvalid());
    await installSkdm(config, 'rcp-stuck-skdm-1');

    expect(unknownSenderPendingSize()).toBe(0);
    expect(mockRequestSenderKeyDist).toHaveBeenCalledTimes(1);
    expect(mockAck).not.toHaveBeenCalledWith('rcp-stuck');

    // 다음 SKDM 에는 다시 열 프레임이 없다.
    const decodeCallsAfterRetry = mockDecodeGroup.mock.calls.length;
    queueSkdm(G);
    await installSkdm(config, 'rcp-stuck-skdm-2');
    expect(mockDecodeGroup.mock.calls.length).toBe(decodeCallsAfterRetry);

    // 서버가 같은 프레임을 다시 보내도 보류 · 요청 없이 예전처럼 NO-ACK.
    clock.mockReturnValue(t0 + 122_000);
    queueGroupFrame(G);
    mockDecodeGroup.mockRejectedValueOnce(signatureInvalid());
    await deliver(config, G, 'rcp-stuck');
    expect(unknownSenderPendingSize()).toBe(0);
    expect(mockRequestSenderKeyDist).toHaveBeenCalledTimes(1);
    expect(mockAck).not.toHaveBeenCalledWith('rcp-stuck');
  });

  it('다른 사람이 봉인한 SKDM 은 설치도 보류분 재처리도 하지 않는다', async () => {
    const G = 'g_sig_spoof';
    const config = await setup(G);
    queueGroupFrame(G);
    mockDecodeGroup.mockRejectedValueOnce(signatureInvalid());
    await deliver(config, G, 'rcp-spoof');

    queueSkdm(G, 'mallory', 'bob');
    await installSkdm(config, 'rcp-spoof-skdm');

    expect(mockReceiveSeed).not.toHaveBeenCalled();
    expect(mockDecodeGroup).toHaveBeenCalledTimes(1);
    expect(unknownSenderPendingSize()).toBe(1);
    expect(mockAck).not.toHaveBeenCalled();
  });

  it('Replay 는 예전처럼 키 요청 · 보류 없이 ACK 한다', async () => {
    const G = 'g_sig_replay';
    const config = await setup(G);
    const replay = new Error('Replay: header.messageNumber=2 < chain.messageNumber=5');
    replay.name = 'Replay';
    queueGroupFrame(G);
    mockDecodeGroup.mockRejectedValueOnce(replay);

    await deliver(config, G, 'rcp-replay-only');

    expect(mockRequestSenderKeyDist).not.toHaveBeenCalled();
    expect(unknownSenderPendingSize()).toBe(0);
    expect(mockAck).toHaveBeenCalledWith('rcp-replay-only');
    expect(config.onError).not.toHaveBeenCalled();
  });

  it('비밀 그룹의 서명 불일치는 예전처럼 NO-ACK 만 한다', async () => {
    const G = 'sg_sig_secret';
    const config = await setup(G);
    queueGroupFrame(G);
    mockDecodeGroup.mockRejectedValueOnce(signatureInvalid());

    await deliver(config, G, 'rcp-secret');

    expect(mockRequestSenderKeyDist).not.toHaveBeenCalled();
    expect(unknownSenderPendingSize()).toBe(0);
    expect(mockAck).not.toHaveBeenCalled();
    expect(config.onError).toHaveBeenCalledTimes(1);
  });
});

describe('그룹 수신 · 저장이 끝나야 ACK (2026-10-20)', () => {
  function seedFrame(messageNumber: number) {
    mockUnsealSender.mockReturnValueOnce({
      cert: { senderId: 'bob', senderIdentityPub: new Uint8Array(32), timestamp: 0 },
      innerEnvelopeBytes: new Uint8Array([1, 2, 3]),
      recipientId: 'alice',
      timestamp: 0,
      messageId: new Uint8Array(16).fill(messageNumber),
    });
    mockDecodeInnerEnvelope.mockReturnValueOnce({
      group: {
        groupId: 'g_store',
        senderId: 'bob',
        messageNumber,
        ciphertext: new Uint8Array(),
        signature: new Uint8Array(),
      },
    });
    mockDecodeGroup.mockResolvedValueOnce({
      plaintext: new TextEncoder().encode(`m${messageNumber}`),
      stateNext: {
        ownChain: {
          chainKey: new Uint8Array(32),
          signingPriv: new Uint8Array(32),
          signingPub: new Uint8Array(32),
          messageNumber: 0,
        },
        otherChains: new Map([
          [
            'bob',
            {
              chainKey: new Uint8Array(32).fill(9),
              signingPub: new Uint8Array(32),
              messageNumber: messageNumber + 1,
            },
          ],
        ]),
      },
    });
  }

  async function seedChain(config: NormalGroupWsConfig) {
    await config.sessionStore.saveSenderChain('g_store', {
      ownChain: {
        chainKey: new Uint8Array(32),
        signingPriv: new Uint8Array(32),
        signingPub: new Uint8Array(32),
        messageNumber: 0,
      },
      otherChains: new Map([
        ['bob', { chainKey: new Uint8Array(32), signingPub: new Uint8Array(32), messageNumber: 0 }],
      ]),
    });
  }

  it('저장이 실패하면 ACK 하지 않고 체인도 전진시키지 않는다', async () => {
    // 예전엔 체인을 저장하고 저장 결과를 기다리지 않은 채 바로 ACK 해서, 저장이 실패하면
    // 서버 큐에서도 지워진 채 메시지가 흔적 없이 사라졌다.
    const config = makeConfig({
      onDecodedGroupMessage: jest.fn(async () => {
        throw new Error('NormalGroupStore: not bound');
      }),
    });
    await seedChain(config);
    const before = await config.sessionStore.loadSenderChain('g_store');
    seedFrame(0);

    await __processGroupDeliveryForTest(config, {
      type: 'group_message_delivery',
      delivery_receipt_id: 'rcp-store-fail',
      envelope: 'AAAA',
    });

    expect(mockAck).not.toHaveBeenCalled();
    expect(config.onError).toHaveBeenCalledTimes(1);
    expect(await config.sessionStore.loadSenderChain('g_store')).toEqual(before);
  });

  it('저장이 끝난 뒤에야 ACK 한다', async () => {
    let release: () => void = () => {};
    const stored = new Promise<void>((r) => {
      release = r;
    });
    const config = makeConfig({ onDecodedGroupMessage: jest.fn(() => stored) });
    await seedChain(config);
    seedFrame(0);

    const done = __processGroupDeliveryForTest(config, {
      type: 'group_message_delivery',
      delivery_receipt_id: 'rcp-store-wait',
      envelope: 'AAAA',
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(mockAck).not.toHaveBeenCalled();

    release();
    await done;
    expect(mockAck).toHaveBeenCalledWith('rcp-store-wait');
  });

  it('같은 그룹 프레임은 도착 순서대로 하나씩 처리한다', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { subscribeNormalGroupMessages } = require('@/features/chats/normal-group-ws');
    const order: string[] = [];
    const releases: (() => void)[] = [];
    const config = makeConfig({
      onDecodedGroupMessage: jest.fn(
        (msg: { plaintext: Uint8Array }) =>
          new Promise<void>((r) => {
            order.push(new TextDecoder().decode(msg.plaintext));
            releases.push(r);
          }),
      ),
    });
    await seedChain(config);
    // 라우터와 processGroupDelivery 가 각각 한 번씩 연다 — 겉봉투 mock 은 고정값으로,
    // 프레임 구분은 복호 결과(m0 · m1)로 한다.
    seedFrame(0);
    seedFrame(1);
    mockUnsealSender.mockReset();
    mockUnsealSender.mockReturnValue({
      cert: { senderId: 'bob', senderIdentityPub: new Uint8Array(32), timestamp: 0 },
      innerEnvelopeBytes: new Uint8Array([1, 2, 3]),
      recipientId: 'alice',
      timestamp: 0,
      messageId: new Uint8Array(16),
    });
    mockDecodeInnerEnvelope.mockReset();
    mockDecodeInnerEnvelope.mockReturnValue({
      group: {
        groupId: 'g_store',
        senderId: 'bob',
        messageNumber: 0,
        ciphertext: new Uint8Array(),
        signature: new Uint8Array(),
      },
    });
    const unsub = subscribeNormalGroupMessages(config);
    registeredHandlers[0]?.({
      delivery_receipt_id: 'rcp-a',
      envelope_base64: 'AAAA',
      conversation_id: 'g_store',
    });
    registeredHandlers[0]?.({
      delivery_receipt_id: 'rcp-b',
      envelope_base64: 'AAAA',
      conversation_id: 'g_store',
    });
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
    // 첫 프레임 저장이 끝나기 전에는 두 번째를 열지 않는다.
    expect(order).toEqual(['m0']);
    releases[0]?.();
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
    expect(order).toEqual(['m0', 'm1']);
    releases[1]?.();
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
    expect(mockAck.mock.calls.map((c) => c[0])).toEqual(['rcp-a', 'rcp-b']);
    unsub();
  });
});

describe('같은 봉투가 두 번 오면 (2026-10-20)', () => {
  afterEach(() => mockAckedIds.clear());

  it('이미 ACK 한 영수증은 열지 않고 ACK 만 다시 보낸다', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { subscribeNormalGroupMessages } = require('@/features/chats/normal-group-ws');
    const config = makeConfig();
    const unsub = subscribeNormalGroupMessages(config);
    mockAckedIds.add('rcp-dup');
    registeredHandlers[0]?.({
      delivery_receipt_id: 'rcp-dup',
      envelope_base64: 'AAAA',
      conversation_id: 'g_dup',
    });
    for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 0));
    expect(mockUnsealSender).not.toHaveBeenCalled();
    expect(mockAck).toHaveBeenCalledWith('rcp-dup');
    unsub();
  });
});
