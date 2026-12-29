import { createApiClient } from '@/api/client';
import {
  createEpochChatApi,
  createEpochRelay,
  type EpochSocket,
} from '@/features/chats/epoch/epoch-chat-network';

function socket(): EpochSocket & { send: jest.Mock; close: jest.Mock } {
  return {
    readyState: 1,
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
    send: jest.fn(),
    close: jest.fn(),
  };
}
function harness() {
  let current = true;
  const sockets: ReturnType<typeof socket>[] = [];
  const createSocket = jest.fn(() => {
    const next = socket();
    sockets.push(next);
    return next;
  });
  const onDisconnect = jest.fn();
  const onPeerOffline = jest.fn();
  const onMessages = jest.fn();
  const relay = createEpochRelay({
    token: 'private-token',
    url: 'wss://binu.test/epoch/relay',
    isCurrent: () => current,
    createSocket,
    onDisconnect,
    onPeerOffline,
    onMessages,
  });
  const receive = (index: number, value: unknown) =>
    sockets[index].onmessage?.({ data: JSON.stringify(value) });
  return {
    relay,
    sockets,
    receive,
    createSocket,
    onDisconnect,
    onPeerOffline,
    onMessages,
    invalidate: () => {
      current = false;
    },
  };
}

beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('requires server readiness before sending and authenticates the socket outside its URL', async () => {
  const h = harness();
  h.relay.start();
  expect(h.createSocket).toHaveBeenCalledWith('wss://binu.test/epoch/relay', 'private-token');
  await expect(h.relay.send('bob', { secret: 'control' })).rejects.toThrow(
    'epoch_peer_channel_offline',
  );
  expect(h.sockets[0].send).not.toHaveBeenCalled();
  h.receive(0, { kind: 'ready' });
  await h.relay.send('bob', { ciphertext: 'opaque' });
  expect(JSON.parse(h.sockets[0].send.mock.calls[0][0])).toEqual({
    kind: 'control',
    to_user_id: 'bob',
    payload: { ciphertext: 'opaque' },
  });
  expect(h.onMessages).toHaveBeenCalledTimes(1);
  h.relay.close();
});

it('never queues failed controls for a reconnect', async () => {
  const h = harness();
  h.relay.start();
  h.receive(0, { kind: 'ready' });
  h.sockets[0].onclose?.();
  expect(h.onDisconnect).toHaveBeenCalledTimes(1);
  await expect(h.relay.send('bob', { key: 'must-not-replay' })).rejects.toThrow(
    'epoch_peer_channel_offline',
  );
  jest.advanceTimersByTime(1000);
  h.receive(1, { kind: 'ready' });
  expect(h.sockets[1].send).not.toHaveBeenCalled();
  h.relay.close();
});

it('ignores callbacks from the replaced socket', () => {
  const h = harness();
  h.relay.start();
  h.receive(0, { kind: 'ready' });
  const delayed = h.sockets[0].onmessage;
  const listener = jest.fn();
  h.relay.subscribe(listener);
  h.sockets[0].onerror?.();
  jest.advanceTimersByTime(1000);
  h.receive(1, { kind: 'ready' });
  delayed?.({ data: JSON.stringify({ kind: 'control', sender_id: 'bob', payload: 'stale' }) });
  expect(listener).not.toHaveBeenCalled();
  h.receive(1, { kind: 'control', sender_id: 'bob', payload: 'new' });
  expect(listener).toHaveBeenCalledWith('bob', 'new');
  h.relay.close();
});

it('invalidates all send and receive work when the owning login changes', async () => {
  const h = harness();
  h.relay.start();
  h.receive(0, { kind: 'ready' });
  const listener = jest.fn();
  h.relay.subscribe(listener);
  h.invalidate();
  expect(h.relay.isReady()).toBe(false);
  h.receive(0, { kind: 'control', sender_id: 'bob', payload: 'stale' });
  await expect(h.relay.send('bob', 'stale')).rejects.toThrow('epoch_peer_channel_offline');
  expect(listener).not.toHaveBeenCalled();
  h.sockets[0].onclose?.();
  jest.advanceTimersByTime(10000);
  expect(h.createSocket).toHaveBeenCalledTimes(1);
  h.relay.close();
});

it('closing removes listeners and cancels scheduled reconnects', () => {
  const h = harness();
  h.relay.start();
  const listener = jest.fn();
  h.relay.subscribe(listener);
  h.sockets[0].onclose?.();
  h.relay.close();
  jest.advanceTimersByTime(10000);
  h.receive(0, { kind: 'control', sender_id: 'bob', payload: 'stale' });
  expect(h.createSocket).toHaveBeenCalledTimes(1);
  expect(listener).not.toHaveBeenCalled();
  expect(h.relay.isReady()).toBe(false);
});

it('delivers peer offline and message notifications without treating them as controls', () => {
  const h = harness();
  h.relay.start();
  h.receive(0, { kind: 'ready' });
  const listener = jest.fn();
  const unsubscribe = h.relay.subscribe(listener);
  h.receive(0, { kind: 'peer_offline', peer_id: 'bob' });
  h.receive(0, { kind: 'message_available' });
  expect(h.onPeerOffline).toHaveBeenCalledWith('bob');
  expect(h.onMessages).toHaveBeenCalledTimes(2);
  expect(listener).not.toHaveBeenCalled();
  unsubscribe();
  h.receive(0, { kind: 'control', sender_id: 'bob', payload: 'ignored' });
  expect(listener).not.toHaveBeenCalled();
  h.relay.close();
});

it('ignores malformed, oversized, nontext and pre-ready control frames', () => {
  const h = harness();
  h.relay.start();
  const listener = jest.fn();
  h.relay.subscribe(listener);
  h.receive(0, { kind: 'control', sender_id: 'bob', payload: 'early' });
  h.sockets[0].onmessage?.({ data: 'not json' });
  h.sockets[0].onmessage?.({ data: new Uint8Array(2) });
  h.sockets[0].onmessage?.({ data: 'a'.repeat(100001) });
  h.receive(0, null);
  expect(listener).not.toHaveBeenCalled();
  h.relay.close();
});

it('rejects oversize outbound controls without sending', async () => {
  const h = harness();
  h.relay.start();
  h.receive(0, { kind: 'ready' });
  await expect(h.relay.send('bob', 'a'.repeat(65536))).rejects.toThrow(
    'epoch_control_frame_too_large',
  );
  expect(h.sockets[0].send).not.toHaveBeenCalled();
  h.relay.close();
});

it('starting twice does not abandon a live connection', () => {
  const h = harness();
  h.relay.start();
  h.relay.start();
  expect(h.createSocket).toHaveBeenCalledTimes(1);
  h.relay.close();
});

it('a native send failure invalidates the connection and its grants', async () => {
  const h = harness();
  h.relay.start();
  h.receive(0, { kind: 'ready' });
  h.sockets[0].send.mockImplementation(() => {
    throw new Error('native_closed');
  });
  await expect(h.relay.send('bob', 'payload')).rejects.toThrow();
  expect(h.relay.isReady()).toBe(false);
  expect(h.onDisconnect).toHaveBeenCalledTimes(1);
  h.relay.close();
});

it('the message API does not send using an invalidated login session', async () => {
  const fetcher = jest.spyOn(globalThis, 'fetch');
  const client = createApiClient({ baseUrl: 'https://binu.test', getToken: () => 'old-token' });
  const api = createEpochChatApi('old-token', () => false, client);
  await expect(api.send('bob', `se_${'ab'.repeat(16)}`, 'cd'.repeat(16), 'AA==')).rejects.toThrow(
    'epoch_session_changed',
  );
  await expect(api.pending()).rejects.toThrow('epoch_session_changed');
  await expect(api.acknowledge('receipt')).rejects.toThrow('epoch_session_changed');
  expect(fetcher).not.toHaveBeenCalled();
});

it('the API rejects a successful late response from a previous login', async () => {
  let current = true;
  jest.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    current = false;
    return { ok: true, json: async () => ({ receipt_id: 'receipt' }) } as Response;
  });
  const client = createApiClient({ baseUrl: 'https://binu.test', getToken: () => 'old-token' });
  const api = createEpochChatApi('old-token', () => current, client);
  await expect(api.send('bob', `se_${'ab'.repeat(16)}`, 'cd'.repeat(16), 'AA==')).rejects.toThrow(
    'epoch_session_changed',
  );
});

it('pages the inbox with a cursor so unopened rooms cannot hide later messages', async () => {
  const row = {
    receipt_id: 'a',
    sender_id: 'bob',
    room_id: `se_${'a'.repeat(32)}`,
    delivery_id: 'b'.repeat(32),
    envelope_base64: 'AA==',
  };
  const fetcher = jest
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce({
      ok: true,
      json: async () => ({ messages: [row], next_cursor: 'next' }),
    } as Response)
    .mockResolvedValueOnce({
      ok: true,
      json: async () => ({ messages: [{ ...row, receipt_id: 'b' }], next_cursor: null }),
    } as Response);
  const client = createApiClient({ baseUrl: 'https://binu.test', getToken: () => 'token' });
  const api = createEpochChatApi('token', () => true, client);
  expect((await api.pending()).map((message) => message.receipt_id)).toEqual(['a', 'b']);
  expect(fetcher.mock.calls[1][0]).toContain('cursor=next');
});

it('rejects a repeated server cursor instead of polling indefinitely', async () => {
  jest.spyOn(globalThis, 'fetch').mockResolvedValue({
    ok: true,
    json: async () => ({ messages: [], next_cursor: 'same' }),
  } as Response);
  const client = createApiClient({ baseUrl: 'https://binu.test', getToken: () => 'token' });
  const api = createEpochChatApi('token', () => true, client);
  await expect(api.pending()).rejects.toThrow('epoch_invalid_page_cursor');
});
