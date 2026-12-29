import { act, renderHook } from '@testing-library/react-native';
import { AppState } from 'react-native';

import { useEpochChatBootstrap } from '@/features/chats/epoch/use-epoch-conversation';

const mockAuth = { username: 'alice', token: 'alice-session', status: 'authenticated' };
const mockIdentity = {};
const mockCrypto = { identityProvider: mockIdentity, identityRegistered: false };
const mockModule = { phase: 'ready', enrollmentFlowActive: false, client: {} };
const mockGet = jest.fn();
const mockSet = jest.fn();
const mockDatabase = {
  transaction: jest.fn(
    async (work: (tx: { get: typeof mockGet; set: typeof mockSet }) => Promise<void>) =>
      work({ get: mockGet, set: mockSet }),
  ),
};
const mockVault = { epochDatabase: mockDatabase as typeof mockDatabase | null };
const mockHydrate = jest.fn();
const mockRequest = jest.fn();
const mockReceiveInvitation = jest.fn();
const mockRuntime = {
  receiveInvitation: mockReceiveInvitation,
  close: jest.fn(),
  lock: jest.fn(),
};
const mockCreateRuntime = jest.fn();
let mockSignalHandler: ((signal: Record<string, unknown>) => void) | null = null;

jest.mock('@/store/auth-store', () => ({
  useAuthStore: Object.assign((select: (state: typeof mockAuth) => unknown) => select(mockAuth), {
    getState: () => mockAuth,
  }),
}));
jest.mock('@/store/crypto-store', () => ({
  useCryptoStore: Object.assign(
    (select: (state: typeof mockCrypto) => unknown) => select(mockCrypto),
    {
      getState: () => mockCrypto,
    },
  ),
}));
jest.mock('@/features/module/option-b/secret-module-store', () => ({
  useSecretModuleStore: Object.assign(
    (select: (state: typeof mockModule) => unknown) => select(mockModule),
    {
      getState: () => mockModule,
    },
  ),
}));
jest.mock('@/features/module/option-b/secret-vault-store', () => ({
  useSecretVaultStore: Object.assign(
    (select: (state: typeof mockVault) => unknown) => select(mockVault),
    {
      getState: () => mockVault,
    },
  ),
}));
jest.mock('@/features/chats/secret-peer-conversations-store', () => ({
  useSecretPeerConversationsStore: {
    getState: () => ({
      records: {},
      hydrate: mockHydrate,
      noteStarted: jest.fn(),
      removeDurably: jest.fn(),
    }),
  },
}));
jest.mock('@/api/client', () => ({
  serverBaseUrl: 'https://offline.example',
  createApiClient: () => ({ request: mockRequest }),
}));
jest.mock('@/api/ws/socket-client', () => ({
  chatSocket: {
    onType: (_type: string, listener: (signal: Record<string, unknown>) => void) => {
      mockSignalHandler = listener;
      return () => {
        if (mockSignalHandler === listener) mockSignalHandler = null;
      };
    },
  },
}));
jest.mock('@/features/chats/epoch/epoch-chat-network', () => ({ createEpochChatApi: jest.fn() }));
jest.mock('@/features/chats/epoch/epoch-chat-runtime', () => ({
  EMPTY_EPOCH_CONVERSATION: {},
  createEpochChatRuntime: (...args: unknown[]) => mockCreateRuntime(...args),
}));

const originalAppState = AppState.currentState;
const roomId = `se_${'ab'.repeat(16)}`;
async function invite(room = roomId): Promise<void> {
  await act(async () => {
    mockSignalHandler?.({
      signal_type: 'secret_epoch_started',
      peer_user_id: 'bob',
      local_message_id: room,
    });
  });
}
async function advance(milliseconds: number): Promise<void> {
  await act(async () => {
    jest.advanceTimersByTime(milliseconds);
  });
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  Object.assign(mockAuth, { username: 'alice', token: 'alice-session', status: 'authenticated' });
  mockCrypto.identityRegistered = false;
  Object.assign(mockModule, { phase: 'ready', enrollmentFlowActive: false });
  mockVault.epochDatabase = mockDatabase;
  mockSignalHandler = null;
  mockGet.mockResolvedValue('alice');
  mockSet.mockResolvedValue(undefined);
  mockHydrate.mockResolvedValue(undefined);
  mockReceiveInvitation.mockResolvedValue(undefined);
  mockRuntime.close.mockResolvedValue(undefined);
  mockCreateRuntime.mockReturnValue(mockRuntime);
  mockRequest.mockRejectedValue(new Error('server offline'));
  AppState.currentState = 'active';
  jest.spyOn(AppState, 'addEventListener').mockReturnValue({ remove: jest.fn() });
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  AppState.currentState = originalAppState;
});

it('starts with local identity, BLE and database while identity registration is unavailable offline', async () => {
  const view = await renderHook(() => useEpochChatBootstrap());
  expect(mockCrypto.identityRegistered).toBe(false);
  expect(mockCreateRuntime).toHaveBeenCalledWith(
    expect.objectContaining({
      userId: 'alice',
      token: 'alice-session',
      database: mockDatabase,
      identityProvider: mockIdentity,
    }),
  );
  expect(mockRequest).not.toHaveBeenCalled();
  await view.unmount();
});

it('retains invitations until a local runtime becomes available', async () => {
  mockVault.epochDatabase = null;
  const view = await renderHook(() => useEpochChatBootstrap());
  await invite();
  await advance(5000);
  expect(mockCreateRuntime).not.toHaveBeenCalled();
  expect(mockReceiveInvitation).not.toHaveBeenCalled();

  mockVault.epochDatabase = mockDatabase;
  await view.rerender(undefined);
  expect(mockCreateRuntime).toHaveBeenCalledTimes(1);
  await advance(5000);
  expect(mockReceiveInvitation).toHaveBeenCalledWith(roomId, 'bob');
  await advance(5000);
  expect(mockReceiveInvitation).toHaveBeenCalledTimes(1);
  await view.unmount();
});

it('retries a failed invitation after five seconds and removes it only after success', async () => {
  mockReceiveInvitation.mockRejectedValueOnce(new Error('BLE disconnected'));
  const view = await renderHook(() => useEpochChatBootstrap());
  await invite();
  expect(mockReceiveInvitation).toHaveBeenCalledTimes(1);
  await advance(4999);
  expect(mockReceiveInvitation).toHaveBeenCalledTimes(1);
  await advance(1);
  expect(mockReceiveInvitation).toHaveBeenCalledTimes(2);
  expect(mockReceiveInvitation).toHaveBeenLastCalledWith(roomId, 'bob');
  await advance(5000);
  expect(mockReceiveInvitation).toHaveBeenCalledTimes(2);
  await view.unmount();
});

it('clears queued invitations when the authenticated account changes', async () => {
  mockVault.epochDatabase = null;
  const view = await renderHook(() => useEpochChatBootstrap());
  await invite();
  Object.assign(mockAuth, { username: 'carol', token: 'carol-session' });
  mockGet.mockResolvedValue('carol');
  mockVault.epochDatabase = mockDatabase;
  await view.rerender(undefined);
  await advance(5000);
  expect(mockCreateRuntime).toHaveBeenCalledWith(expect.objectContaining({ userId: 'carol' }));
  expect(mockReceiveInvitation).not.toHaveBeenCalled();

  const newRoom = `se_${'cd'.repeat(16)}`;
  await invite(newRoom);
  expect(mockReceiveInvitation).toHaveBeenCalledTimes(1);
  expect(mockReceiveInvitation).toHaveBeenCalledWith(newRoom, 'bob');

  // Returning to the original session also cannot replay the old account's queue.
  Object.assign(mockAuth, { username: 'alice', token: 'alice-session' });
  mockGet.mockResolvedValue('alice');
  await view.rerender(undefined);
  await advance(5000);
  expect(mockReceiveInvitation).toHaveBeenCalledTimes(1);
  await view.unmount();
});
