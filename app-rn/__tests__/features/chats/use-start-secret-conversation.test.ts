import { act, renderHook } from '@testing-library/react-native';

import { isEpochRoomId } from '@/features/chats/epoch/epoch-room-id';
import {
  __resetSecretPeerConversationsStore,
  useSecretPeerConversationsStore,
} from '@/features/chats/secret-peer-conversations-store';
import { useStartSecretConversation } from '@/features/chats/use-start-secret-conversation';
import { useAuthStore } from '@/store/auth-store';

const mockRequest = jest.fn();
jest.mock('@/api/client', () => ({
  apiClient: { request: (...args: unknown[]) => mockRequest(...args) },
  setAuthTokenGetter: jest.fn(),
  setUnauthorizedHandler: jest.fn(),
}));
const mockMint = jest.fn();
jest.mock('@/features/module/option-b/secret-module-provider', () => ({
  getSecretModuleClient: () => ({ mintKAuthor: mockMint }),
}));

beforeEach(() => {
  jest.clearAllMocks();
  __resetSecretPeerConversationsStore();
  useSecretPeerConversationsStore.setState({ hydrated: true });
  useAuthStore.setState({ username: 'alice', token: 'session' });
  mockRequest.mockResolvedValue({});
});

it('creates a new random personal room and invites the peer without legacy BLE mint', async () => {
  const { result } = await renderHook(() => useStartSecretConversation());
  let id: string | null = null;
  await act(async () => {
    id = await result.current.start('bob');
  });
  expect(isEpochRoomId(id!)).toBe(true);
  expect(useSecretPeerConversationsStore.getState().records[id!]).toMatchObject({
    peer: 'bob',
    createdBy: 'alice',
  });
  expect(mockRequest).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({
      body: { type: 'secret_epoch_started', local_message_id: id, peer_user_id: 'bob' },
    }),
  );
  expect(mockMint).not.toHaveBeenCalled();
});

it('resumes only our epoch room after hydration and never resumes a legacy room', async () => {
  const ownId = `se_${'ab'.repeat(16)}`;
  useSecretPeerConversationsStore.setState({
    records: {
      sd_old: { peer: 'bob', createdBy: 'alice', createdAt: 1 },
      [`se_${'cd'.repeat(16)}`]: { peer: 'bob', createdBy: 'bob', createdAt: 2 },
      [ownId]: { peer: 'bob', createdBy: 'alice', createdAt: 3 },
    },
  });
  const { result } = await renderHook(() => useStartSecretConversation());
  await act(async () => {
    expect(await result.current.start('bob')).toBe(ownId);
  });
});

it('uses a new ID after deleting the prior room', async () => {
  const { result } = await renderHook(() => useStartSecretConversation());
  let first: string | null = null;
  await act(async () => {
    first = await result.current.start('bob');
  });
  await useSecretPeerConversationsStore.getState().removeDurably(first!);
  await act(async () => {
    expect(await result.current.start('bob')).not.toBe(first);
  });
});

it('keeps the room accessible when a live invitation cannot be delivered', async () => {
  mockRequest.mockRejectedValue(new Error('offline'));
  const { result } = await renderHook(() => useStartSecretConversation());
  await act(async () => {
    expect(isEpochRoomId((await result.current.start('bob'))!)).toBe(true);
  });
  expect(result.current.isError).toBe(false);
});

it('coalesces simultaneous starts for the same peer', async () => {
  const { result } = await renderHook(() => useStartSecretConversation());
  await act(async () => {
    const first = result.current.start('bob');
    const second = result.current.start('bob');
    expect(first).toBe(second);
    await first;
  });
  expect(mockRequest).toHaveBeenCalledTimes(1);
});

it('does not create rooms when no identity or no peer is available', async () => {
  const { result } = await renderHook(() => useStartSecretConversation());
  await act(async () => {
    expect(await result.current.start('')).toBeNull();
  });
  expect(mockRequest).not.toHaveBeenCalled();
});

it('rejects a late invitation result after the login session changes', async () => {
  mockRequest.mockImplementation(async () => {
    useAuthStore.setState({ token: 'replacement' });
  });
  const { result } = await renderHook(() => useStartSecretConversation());
  await act(async () => {
    await expect(result.current.start('bob')).rejects.toThrow('epoch_account_changed');
  });
});
