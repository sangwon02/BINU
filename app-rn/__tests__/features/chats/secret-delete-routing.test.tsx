import { QueryClientProvider } from '@tanstack/react-query';
import { render, act, waitFor, cleanup } from '@testing-library/react-native';
import React from 'react';

import { SecretChatThread } from '@/features/chats/components/secret-chat-thread';
import { useAuthStore } from '@/store/auth-store';

import { createTestQueryClient } from '../../api/hooks/test-query-client';

import type { ChatMessage } from '@/features/chats/chat-room-model';

/**
 * Composition/wiring guard for the SECRET-message delete path (#86).
 *
 * These bind to the REAL `SecretChatThread` wiring (its inline `onDeleteConfirm`
 * and inbound `onType('signal')` handler) — they are NOT re-implementations.
 * Only the I/O boundaries are stubbed (chatSocket, apiClient, the persisted
 * store) and the UI children are mocked to surface the real handlers the
 * component constructs. This is the link an innocent refactor could break (route
 * a secret delete to HTTP DELETE, or skip the local purge) with every other unit
 * test still green — the gap class the QA flagged on #54 / #79 / #83.
 *
 * Security invariant (HANDOFF §S15): a secret delete is a peer-broadcast WS
 * `delete` signal + a local ciphertext purge — NEVER an HTTP DELETE (which would
 * leak the action to the wrong channel and skip the at-rest wipe).
 */

const mockHandlers: Record<string, (event: unknown) => void> = {};
const mockCapture: { onDelete?: (m: ChatMessage) => void } = {};
const mockRequest = jest.fn((..._args: unknown[]): Promise<unknown> => Promise.resolve({}));
// Bound from the (inline) module mock in beforeEach. The store mock is inlined in
// the factory on purpose — referencing an outer const there reads it at module
// load (the factory is hoisted above the const init = TDZ undefined); the lazy
// callbacks below avoid that because they read their vars only when invoked.
let mockStore: Record<string, jest.Mock>;

jest.mock('@/api/ws/socket-client', () => ({
  chatSocket: {
    connect: jest.fn(),
    // 스레드가 방 입퇴장(room_active/room_inactive)을 보내므로 send 가 필요하다 —
    // 없으면 마운트 중 TypeError 로 렌더가 끊겨 아래 핸들러 등록까지 못 간다.
    send: jest.fn(),
    onType: jest.fn((type: string, handler: (event: unknown) => void) => {
      mockHandlers[type] = handler;
      return jest.fn();
    }),
  },
}));

jest.mock('@/api/client', () => ({
  apiClient: { request: (...args: unknown[]) => mockRequest(...args) },
}));

jest.mock('@/features/chats/secret-message-store-instance', () => ({
  secretMessageStore: {
    append: jest.fn(async () => undefined),
    loadRoom: jest.fn(async () => []),
    removeMessage: jest.fn(async () => undefined),
    clearRoom: jest.fn(async () => undefined),
    clearAll: jest.fn(async () => undefined),
  },
}));

jest.mock('@/features/module/module-session-provider', () => ({
  getModuleSession: () => ({
    lockSenderRoomKey: jest.fn(),
    refillSenderRoomKey: jest.fn(),
  }),
}));

jest.mock('expo-router', () => {
  const react = require('react') as typeof import('react');
  return {
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
    // The thread's FLAG_SECURE capture guard calls useFocusEffect; run its
    // callback like the real hook (effect + cleanup) so the guard wiring is
    // exercised on mount. Capture itself is a no-op via the expo-screen-capture
    // mock below.
    useFocusEffect: (cb: () => void | (() => void)) => react.useEffect(cb, [cb]),
  };
});

// FLAG_SECURE guard side-effect — no-op in node; we only need it not to throw.
jest.mock('expo-screen-capture', () => ({
  preventScreenCaptureAsync: jest.fn(async () => undefined),
  allowScreenCaptureAsync: jest.fn(async () => undefined),
}));

// Mock the UI children: (a) capture the REAL onDeleteConfirm the component
// builds, (b) avoid rendering the heavy list/menu subtrees.
jest.mock('@/features/chats/components/message-action-menu', () => ({
  MessageActionMenu: function MockMenu(props: { onDeleteConfirm: (m: ChatMessage) => void }) {
    mockCapture.onDelete = props.onDeleteConfirm;
    return null;
  },
}));
jest.mock('@/features/chats/components/chat-thread-view', () => ({
  ChatThreadView: function MockThread() {
    return null;
  },
}));

const ROOM = 'r_secret1';
const anyFn = expect.any(Function);

// Mount the real component ONCE and capture the two real handlers it builds: the
// inbound `onType('signal')` callback and the `onDeleteConfirm` it hands the
// menu. Both are stable closures over the mounted instance, so every case drives
// them directly. (Re-mounting this async-query component per test corrupts the
// jest-expo / React 19 renderer after a few mounts — a single mount sidesteps
// that and keeps each assertion isolated via clearAllMocks.)
let signalHandler: (event: unknown) => void;
// gcTime:Infinity on BOTH queries and mutations, so the afterAll unmount never
// schedules React Query's 5-minute cache-GC setTimeout. The `usePostSignal`
// mutation's default 5-min gcTime otherwise leaves that timer pending after the
// component unmounts — the "Jest did not exit" open handle this suite was the
// sole source of (#107). `.clear()` at teardown drops any cache entry too.
const queryClient = createTestQueryClient();

beforeAll(async () => {
  useAuthStore.setState({ username: 'alice', nickname: 'Alice' });
  render(
    <QueryClientProvider client={queryClient}>
      <SecretChatThread roomId={ROOM} peer="bob" />
    </QueryClientProvider>,
  );
  // The two handlers register in the mount's PASSIVE effect flush, which React 19
  // + jest-expo schedule on a microtask (not synchronously inside render()). On a
  // cold CI runner the transform/GC cost of this now-heavier component (save-request
  // store/banner/tick deps) pushes that flush past waitFor's 1s default, so the
  // suite fails cold and passes warm. Give it a generous window (well under the
  // raised hook timeout below) so the wait tracks real mount latency, not a fixed
  // 1s guess — the handlers ARE registered, they're just slow to appear cold.
  await waitFor(
    () => {
      expect(mockHandlers.signal).toEqual(anyFn);
      expect(mockCapture.onDelete).toEqual(anyFn);
    },
    { timeout: 10000 },
  );
  signalHandler = mockHandlers.signal;
}, 20000);

afterAll(() => {
  cleanup();
  queryClient.clear();
});

beforeEach(() => {
  jest.clearAllMocks();
  mockStore = jest.requireMock('@/features/chats/secret-message-store-instance')
    .secretMessageStore as Record<string, jest.Mock>;
});

describe('secret delete — OUTBOUND routing (WS signal, never HTTP DELETE)', () => {
  // One real delete action, asserted on every dimension. (Kept as a single
  // mutate so the one onSuccess settles deterministically on the shared mount.)
  it('routes a secret delete as a POST /signals `delete`, never an HTTP DELETE, and purges locally on success', async () => {
    await act(async () => {
      mockCapture.onDelete!({ id: '7' } as ChatMessage);
    });
    // Await the mutation's onSuccess composition (the local ciphertext purge).
    await waitFor(() => expect(mockStore.removeMessage).toHaveBeenCalledWith(ROOM, '7'));

    // Routed to the WS signal channel as a `delete` for this room/message.
    expect(mockRequest).toHaveBeenCalledWith(
      '/signals',
      expect.objectContaining({ method: 'POST' }),
    );
    const signalCall = mockRequest.mock.calls.find((c) => c[0] === '/signals')!;
    expect((signalCall[1] as { body: unknown }).body).toMatchObject({
      type: 'delete',
      local_message_id: '7',
      room_id: ROOM,
    });

    // NEVER an HTTP DELETE and never the message-by-id REST endpoint.
    const usedDelete = mockRequest.mock.calls.some(
      (c) => (c[1] as { method?: string } | undefined)?.method === 'DELETE',
    );
    expect(usedDelete).toBe(false);
    expect(mockRequest.mock.calls.some((c) => c[0] === '/messages/7')).toBe(false);
  });
});

describe('secret delete — INBOUND composition (local purge via removeMessage)', () => {
  it('an inbound `delete` signal removes that message from the local store', () => {
    act(() => {
      signalHandler({
        type: 'signal',
        signal_type: 'delete',
        conversation_id: ROOM,
        local_message_id: '9',
      });
    });

    expect(mockStore.removeMessage).toHaveBeenCalledWith(ROOM, '9');
  });

  it('is the delete branch SPECIFICALLY — room_blast purges the whole room, not removeMessage', () => {
    act(() => {
      signalHandler({ type: 'signal', signal_type: 'room_blast', conversation_id: ROOM });
    });

    expect(mockStore.clearRoom).toHaveBeenCalledWith(ROOM);
    expect(mockStore.removeMessage).not.toHaveBeenCalled();
  });

  it('a module_off signal does NOT remove any message (delete-only branch)', () => {
    act(() => {
      signalHandler({ type: 'signal', signal_type: 'module_off', sender: 'bob' });
    });

    expect(mockStore.removeMessage).not.toHaveBeenCalled();
  });

  it('ignores a `delete` signal targeting a DIFFERENT room', () => {
    act(() => {
      signalHandler({
        type: 'signal',
        signal_type: 'delete',
        conversation_id: 'r_other',
        local_message_id: '9',
      });
    });

    expect(mockStore.removeMessage).not.toHaveBeenCalled();
  });
});
