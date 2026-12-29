/** PC 비누의 사라지는 메시지가 휴대폰에도 남지 않는가 — 대신 보내기 · 늦게 받기 · 단톡 전달 · PC 에서 읽기. */

jest.mock('expo-constants', () => ({
  __esModule: true,
  default: { expoConfig: { extra: {} } },
}));
let mockDeps: PhoneDeviceDeps | null = null;
jest.mock('@/features/linked-devices/phone-device-service', () => ({
  ...jest.requireActual('@/features/linked-devices/phone-device-service'),
  startPhoneDevices: (deps: PhoneDeviceDeps) => {
    mockDeps = deps;
    return () => undefined;
  },
}));
jest.mock('@/api/ws/normal-message-socket', () => ({
  ...jest.requireActual('@/api/ws/normal-message-socket'),
  normalMessageSocket: {
    connect: jest.fn(() => true),
    disconnect: jest.fn(),
    ack: jest.fn(),
    onDelivery: () => () => undefined,
  },
}));
jest.mock('@/features/chats/normal-message-api', () => ({
  fetchIdentityPub: jest.fn(async () => null),
}));
const mockSeal = jest.fn();
jest.mock('@/features/chats/direct-send', () => ({
  sealAndSendDirect: () => mockSeal(),
}));
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => undefined),
  deleteItemAsync: jest.fn(async () => undefined),
}));

import { renderHook, waitFor } from '@testing-library/react-native';

import { InMemoryNormalGroupMessageDao } from '@/features/chats/normal-group-message-db';
import { useNormalGroupStore } from '@/features/chats/normal-group-store-instance';
import { InMemoryNormalMessageDao, type NormalMessage } from '@/features/chats/normal-message-db';
import { useNormalMessageSubscription } from '@/features/chats/normal-message-subscription';
import { useNormalSignalMessageStore } from '@/features/chats/normal-signal-message-store-instance';
import { encodeTtlBodyText } from '@/features/chats/normal-ttl-body-codec';
import {
  cancelAllTtl,
  isTtlMessage,
  pendingTtlMessageIds,
  rememberTtl,
} from '@/features/chats/ttl-schedule';
import { useNormalConversationWithDeps } from '@/features/chats/use-normal-conversation';
import type { PhoneDeviceDeps } from '@/features/linked-devices/phone-device-service';
import { useAuthStore } from '@/store/auth-store';
import { useCryptoStore } from '@/store/crypto-store';

const ID = 'ab'.repeat(16);
const row = (status: NormalMessage['status'], timestamp = Date.now()): NormalMessage => ({
  messageId: ID,
  conversationId: 'bob',
  senderId: 'alice',
  recipientId: 'bob',
  bodyText: encodeTtlBodyText(5, '펑'),
  timestamp,
  status,
});

async function boot() {
  cancelAllTtl();
  mockSeal.mockReset().mockResolvedValue(undefined);
  useNormalSignalMessageStore.setState({ messagesByConversation: new Map() });
  useAuthStore.setState({ status: 'authenticated', username: 'alice', token: 't', hydrated: true });
  useCryptoStore.setState({
    identityProvider: {} as never,
    sessionStore: {} as never,
    prekeyStore: {} as never,
    identityPub: new Uint8Array(32),
    identityRegistered: true,
    ready: true,
  });
  const dao = new InMemoryNormalMessageDao();
  await dao.open();
  useNormalSignalMessageStore.getState().bind(dao);
  await renderHook(() => useNormalMessageSubscription());
  return { dao, deps: mockDeps! };
}

afterEach(() => cancelAllTtl());

it('counts a message it could not send for my PC too, so a later resend does not stay for good', async () => {
  const { dao, deps } = await boot();
  mockSeal.mockRejectedValueOnce(new Error('Request timed out'));
  const text = encodeTtlBodyText(5, '펑');
  const r = await deps.sendForPc({ messageId: ID, peer: 'bob', text, timestamp: Date.now() });
  expect(r).toMatchObject({ ok: false, ttlSec: 5 });
  expect((await dao.loadMessage(ID))?.status).toBe('failed');
  expect(isTtlMessage('bob', ID)).toBe(true);
});

it('counts a message that was cut off by the app closing once it is sent again', async () => {
  const { dao } = await boot();
  await dao.insertMessage(row('pending'));
  const { identityProvider, identityPub, sessionStore, prekeyStore } = useCryptoStore.getState();
  await renderHook(() =>
    useNormalConversationWithDeps('bob', 'bob', {
      currentUserId: 'alice',
      identityProvider: identityProvider!,
      identityPub: identityPub!,
      sessionStore: sessionStore!,
      prekeyStore: prekeyStore!,
      identityLookup: async () => null,
      now: Date.now,
    } as never),
  );
  await waitFor(() => expect(isTtlMessage('bob', ID)).toBe(true));
  expect(mockSeal).toHaveBeenCalledTimes(1);
});

it('does not keep my PC message that is already over, and counts a late one from when it was sent', async () => {
  const { dao, deps } = await boot();
  const own = { messageId: ID, peer: 'bob', text: '펑', ttlSec: 10 };
  await deps.recordOwnSent({ ...own, timestamp: Date.now() - 11_000 });
  expect(await dao.loadMessage(ID)).toBeNull();
  await deps.recordOwnSent({ ...own, timestamp: Date.now() - 9_500 });
  expect(await dao.loadMessage(ID)).not.toBeNull();
  await waitFor(async () => expect(await dao.loadMessage(ID)).toBeNull(), { timeout: 3_000 });
});

it('keeps a group message until it reached the old-app members, then counts', async () => {
  const { deps } = await boot();
  const dao = new InMemoryNormalGroupMessageDao();
  await dao.open();
  useNormalGroupStore.getState().bind(dao);
  const group = `g_${'1'.repeat(64)}`;
  const old = Date.now() - 60_000; // 휴대폰이 1분 꺼져 있었다
  const text = encodeTtlBodyText(1, '펑');
  const m = { groupId: group, senderId: 'alice', messageId: ID, timestamp: old, text };
  await deps.onGroupMessage(m);
  expect(await dao.loadMessage(group, ID)).toBeNull(); // 넘길 사람이 없으면 이미 사라진 글이다
  await deps.onGroupMessage({ ...m, held: true });
  await new Promise((r) => setTimeout(r, 1_300));
  expect(await dao.loadMessage(group, ID)).toMatchObject({ bodyText: '펑', status: 'sent' });
  expect(isTtlMessage(group, ID)).toBe(true);
  expect(pendingTtlMessageIds(group)).toEqual([]); // 방을 열어도 세기 시작하지 않는다
  deps.releaseGroupTtl(group, ID, 1);
  await waitFor(async () => expect(await dao.loadMessage(group, ID)).toBeNull(), {
    timeout: 3_000,
  });
});

it('starts counting a received message I read on my PC, also when the PC tells first', async () => {
  const { deps } = await boot();
  rememberTtl('bob', ID, 5);
  deps.startTtlSeenOnPc('bob', ID);
  expect(pendingTtlMessageIds('bob')).toEqual([]);
  expect(isTtlMessage('bob', ID)).toBe(true);

  const late = 'cd'.repeat(16);
  deps.startTtlSeenOnPc('bob', late);
  expect(isTtlMessage('bob', late)).toBe(false);
  rememberTtl('bob', late, 5); // 글이 이제야 왔다
  expect(pendingTtlMessageIds('bob')).toEqual([]);
  expect(isTtlMessage('bob', late)).toBe(true);
});
