/**
 * 위젯 · 딥링크 콜드 스타트 (2026-10-27) — 앱이 꺼진 상태에서 방이 **바로** 열리면 방이 저장소보다
 * 먼저 뜬다. 예전엔 그때 읽기가 `not bound` 로 실패한 채 다시 읽지 않아 방이 비어 있었고, 새
 * 메시지도 붙지 않았다(`appendMessage` 는 한 번 읽은 방에만 붙인다).
 */

import { act, renderHook, waitFor } from '@testing-library/react-native';

import { MockIdentityKeyProvider } from '@/crypto/normal/identity';
import { ed25519GenerateKeyPair } from '@/crypto/normal/primitives';
import { InMemoryPrekeyStore } from '@/crypto/normal/prekeys';
import { InMemorySessionStore } from '@/crypto/normal/session-store';

jest.mock('@/api/client', () => ({
  apiClient: { request: jest.fn() },
  ApiRequestError: class ApiRequestError extends Error {},
  setAuthTokenGetter: jest.fn(),
  setUnauthorizedHandler: jest.fn(),
  getAuthToken: jest.fn(),
  serverBaseUrl: 'http://mock',
  createApiClient: jest.fn(),
}));

jest.mock('@/api/ws/socket-client', () => ({
  chatSocket: {
    connect: jest.fn(() => true),
    disconnect: jest.fn(),
    send: jest.fn(),
    onType: jest.fn(() => () => {}),
    onEvent: jest.fn(() => () => {}),
  },
}));

jest.mock('@/api/ws/normal-message-socket', () => ({
  normalMessageSocket: {
    connect: jest.fn(() => true),
    disconnect: jest.fn(),
    ack: jest.fn(),
    onDelivery: jest.fn(() => () => {}),
  },
}));

// eslint-disable-next-line import/first
import { AUTO_RESEND_WINDOW_MS } from '@/features/chats/in-flight-sends';
// eslint-disable-next-line import/first
import { InMemoryNormalMessageDao, type NormalMessage } from '@/features/chats/normal-message-db';
// eslint-disable-next-line import/first
import { useNormalSignalMessageStore } from '@/features/chats/normal-signal-message-store-instance';
// eslint-disable-next-line import/first
import {
  useNormalConversationWithDeps,
  type NormalConversationDeps,
} from '@/features/chats/use-normal-conversation';

const ALICE = 'alice';
const BOB = 'bob';

async function aliceDeps(): Promise<NormalConversationDeps> {
  const kp = ed25519GenerateKeyPair();
  return {
    currentUserId: ALICE,
    identityProvider: await MockIdentityKeyProvider.fromExisting(kp.priv, kp.pub),
    identityPub: new Uint8Array(kp.pub),
    sessionStore: new InMemorySessionStore(),
    prekeyStore: new InMemoryPrekeyStore(),
    identityLookup: async () => null,
    now: () => 1_700_000_100_000,
  };
}

function fromBob(messageId: string, timestamp: number): NormalMessage {
  return {
    messageId,
    conversationId: BOB,
    senderId: BOB,
    recipientId: ALICE,
    bodyText: `hi ${messageId}`,
    timestamp,
    status: 'delivered',
  };
}

it('방이 저장소보다 먼저 떠도, 저장소가 열리면 내용을 읽고 새 메시지도 붙인다', async () => {
  // 앱이 막 켜진 상태 — 저장소가 아직 안 열렸다. 디스크에는 지난 대화가 있다.
  useNormalSignalMessageStore.setState({ dao: null, messagesByConversation: new Map() });
  const dao = new InMemoryNormalMessageDao();
  await dao.open();
  await dao.insertMessage(fromBob('m1', 1_700_000_000_000));

  const deps = await aliceDeps();
  const { result } = await renderHook(() => useNormalConversationWithDeps(BOB, BOB, deps));
  expect(result.current.messages).toEqual([]);

  // 루트 레이아웃이 로그인 확인 뒤 저장소를 연다.
  await act(async () => {
    useNormalSignalMessageStore.getState().bind(dao);
  });
  await waitFor(() => {
    expect(result.current.messages.map((m) => m.messageId)).toEqual(['m1']);
  });

  // 한 번 읽은 방이라 실시간 메시지가 바로 붙는다.
  await act(async () => {
    await useNormalSignalMessageStore.getState().appendMessage(fromBob('m2', 1_700_000_001_000));
  });
  expect(result.current.messages.map((m) => m.messageId)).toEqual(['m1', 'm2']);
});

it('암호화가 준비되기 전에는 끊긴 내 전송을 건드리지 않고, 준비되면 그때 계획한다', async () => {
  useNormalSignalMessageStore.setState({ dao: null, messagesByConversation: new Map() });
  const dao = new InMemoryNormalMessageDao();
  await dao.open();
  // 지난 실행에서 보내다 만 내 메시지 — 하루가 지나 다시 보내지 않고 실패로 돌릴 대상이다.
  await dao.insertMessage({
    messageId: 'ab'.repeat(16),
    conversationId: BOB,
    senderId: ALICE,
    recipientId: BOB,
    bodyText: 'left behind',
    timestamp: 1_700_000_100_000 - AUTO_RESEND_WINDOW_MS - 1,
    status: 'pending',
  });

  const ready = await aliceDeps();
  // `useNormalConversation` 이 준비 전에 넘기는 모양 — 세션 · 신원 키 자리에 null.
  const notReady = {
    ...ready,
    sessionStore: null as unknown as NormalConversationDeps['sessionStore'],
    identityProvider: null as unknown as NormalConversationDeps['identityProvider'],
  };
  const { result, rerender } = await renderHook(
    ({ deps }: { deps: NormalConversationDeps }) => useNormalConversationWithDeps(BOB, BOB, deps),
    { initialProps: { deps: notReady } },
  );
  await act(async () => {
    useNormalSignalMessageStore.getState().bind(dao);
  });
  await waitFor(() => {
    expect(result.current.messages.map((m) => m.status)).toEqual(['pending']);
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
  expect(result.current.messages.map((m) => m.status)).toEqual(['pending']);

  // 암호화 준비 완료 → 다시 계획한다.
  await rerender({ deps: ready });
  await waitFor(() => {
    expect(result.current.messages.map((m) => m.status)).toEqual(['failed']);
  });
});
