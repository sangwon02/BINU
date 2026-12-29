/**
 * 1:1 수신 — 옛 세션의 잔재 프레임이 **세션 리셋을 일으키지 않는다** (2026-10-21 · 에뮬 실측).
 *
 * 세션이 없는데 상대가 continuation(`ekPub` 없음)을 보냈다 = 원래는 "상대만 세션을 갖고
 * 있다" 로 보고 리셋을 요청한다. 그런데 그 프레임이 **이미 연 이 상대의 프레임보다 먼저
 * 봉인된** 것이면 리셋 전 세션의 잔재다 — 거기서 또 리셋하면 지금 오는 중인 메시지까지
 * 영구 복호 불가가 된다(오프라인에서 돌아온 안드로이드가 아이폰17 의 메시지를 잃은 경위).
 */

const mockAck = jest.fn();
jest.mock('@/api/ws/normal-message-socket', () => ({
  normalMessageSocket: {
    connect: jest.fn(),
    ack: (receiptId: string) => mockAck(receiptId),
    wasAcked: () => false,
    onDelivery: () => () => undefined,
  },
}));

const mockUnseal = jest.fn();
jest.mock('@/crypto/normal/sealed-sender', () => ({
  unsealSender: (...args: unknown[]) => mockUnseal(...args),
  unsealSenderViaProvider: async (...args: unknown[]) => mockUnseal(...args),
}));

jest.mock('@/crypto/normal/wire', () => ({
  // ekPub 없는 continuation.
  decodeInnerEnvelope: () => ({ oneToOne: {} }),
}));

const mockSecure = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: async (k: string) => mockSecure.get(k) ?? null,
  setItemAsync: async (k: string, v: string) => {
    mockSecure.set(k, v);
  },
}));

import { InMemorySessionStore } from '@/crypto/normal/session-store';
import {
  __processDeliveryForTest,
  type NormalMessageWsConfig,
  type WsMessageDeliveryEvent,
} from '@/features/chats/normal-message-ws';
import { __resetPeerFrameWatermark, noteFrameOpened } from '@/features/chats/peer-frame-watermark';

function config(onPeerSessionLost: jest.Mock): NormalMessageWsConfig {
  return {
    currentUserId: 'alice',
    identityProvider: { dh: async () => new Uint8Array(32) } as never,
    sessionStore: new InMemorySessionStore(),
    prekeyStore: {} as never,
    respondPrekeyMaterial: {} as never,
    identityLookup: async () => null,
    now: () => 0,
    onDecodedMessage: () => undefined,
    onError: () => undefined,
    onPeerSessionLost,
  };
}

function frameFromBob(receiptId: string, sentAt: number): WsMessageDeliveryEvent {
  mockUnseal.mockReturnValueOnce({
    cert: { senderId: 'bob', senderIdentityPub: new Uint8Array(32), timestamp: sentAt },
    innerEnvelopeBytes: new Uint8Array([1]),
    recipientId: 'alice',
    timestamp: sentAt,
    messageId: new Uint8Array(16),
  });
  return { delivery_receipt_id: receiptId, envelope_base64: 'AA==' } as WsMessageDeliveryEvent;
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  mockSecure.clear();
  __resetPeerFrameWatermark();
});

it('이미 더 나중 프레임을 연 상대의 옛 프레임이면 리셋을 요청하지 않는다 (프레임은 남겨 둔다)', async () => {
  noteFrameOpened('alice', 'normal', 'bob', 2_000_000);
  const onLost = jest.fn();
  await __processDeliveryForTest(config(onLost), frameFromBob('r-old', 1_000_000));
  expect(onLost).not.toHaveBeenCalled();
  expect(mockAck).not.toHaveBeenCalledWith('r-old');
});

it('이미 연 것보다 나중에 봉인된 프레임이면 예전처럼 리셋을 요청한다', async () => {
  noteFrameOpened('alice', 'normal', 'bob', 2_000_000);
  const onLost = jest.fn();
  await __processDeliveryForTest(config(onLost), frameFromBob('r-new', 3_000_000));
  expect(onLost).toHaveBeenCalledWith('bob');
});

it('이 상대의 프레임을 연 적이 없으면 예전처럼 리셋을 요청한다', async () => {
  const onLost = jest.fn();
  await __processDeliveryForTest(config(onLost), frameFromBob('r-first', 1_000_000));
  expect(onLost).toHaveBeenCalledWith('bob');
});

/**
 * 회귀 (2026-10-21 · 운영 테스트플라이트): 새로 깐 상대가 새 세션으로 다시 받은 뒤에도, 옛 세션으로
 * 봉인된 원본은 큐에 남아 접속할 때마다 열기에 실패하고 리셋을 또 요청했다. 같은 메시지 id 가 이미
 * 있으면 열지 않고 확인만 한다.
 */
it('이미 저장된 메시지 id 면 열지 않고 확인한다 — 리셋도 요청하지 않는다', async () => {
  const onLost = jest.fn();
  const isAlreadyStored = jest.fn(async () => true);
  await __processDeliveryForTest(
    { ...config(onLost), isAlreadyStored },
    frameFromBob('r-dup', 1_000_000),
  );
  expect(isAlreadyStored).toHaveBeenCalledWith('bob', '0'.repeat(32), false);
  expect(mockAck).toHaveBeenCalledWith('r-dup');
  expect(onLost).not.toHaveBeenCalled();
});
