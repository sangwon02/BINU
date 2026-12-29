import {
  createEpochChatRuntime,
  type EpochChatRuntimeOptions,
} from '@/features/chats/epoch/epoch-chat-runtime';
import type { EpochRoomMetadata, EpochRoomScope } from '@/features/chats/epoch-room-keys';

const room = `se_${'a'.repeat(32)}`;
const other = `se_${'b'.repeat(32)}`;
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
function fixture() {
  let ready = true;
  let unlocked = false;
  let metadata = null as EpochRoomMetadata | null;
  const dbRows = new Map<string, string>();
  const database = {
    transaction: jest.fn(async (work) =>
      work({
        get: async (key: string) => dbRows.get(key) ?? null,
        set: async (key: string, value: string) => {
          dbRows.set(key, value);
        },
      }),
    ),
    close: jest.fn(),
  };
  const scope = { roomId: room, authorId: 'alice', accountId: 'alice', moduleId: 'module' };
  const makeMetadata = () =>
    ({ state: 'ready', secretVersion: 1, passwordCheck: {} }) as EpochRoomMetadata;
  const rooms = {
    retryPendingDeletions: jest.fn(
      async (_cleanup: (scope: EpochRoomScope) => Promise<void>) => {},
    ),
    deleteRoom: jest.fn(
      async (target: EpochRoomScope, cleanup: (scope: EpochRoomScope) => Promise<void>) => {
        await rooms.service.destroy();
        await cleanup(target);
      },
    ),
    start: jest.fn(),
    stop: jest.fn(),
    scopeFor: jest.fn(async () => scope),
    service: {
      getMetadata: jest.fn(async () => metadata),
      isUnlocked: jest.fn(() => unlocked),
      lock: jest.fn(() => {
        unlocked = false;
      }),
      destroy: jest.fn(async () => {
        metadata = { ...makeMetadata(), state: 'deleted' };
      }),
    },
    setup: jest.fn(async () => {
      metadata = makeMetadata();
      unlocked = true;
    }),
    unlock: jest.fn(async () => {
      unlocked = true;
    }),
  };
  let chatOptions!: Parameters<NonNullable<EpochChatRuntimeOptions['chatFactory']>>[0];
  const messages = {
    read: jest.fn(async () => [] as { header: unknown; body: Uint8Array | null }[]),
    requestReadKeys: jest.fn(async (_room: string, _onAcquired: () => Promise<void>) => {}),
    pendingIds: jest.fn(async () => new Set<string>()),
    send: jest.fn(async () => 'message'),
    retryOutbox: jest.fn(async () => {}),
    receive: jest.fn(async () => {}),
    deleteRoom: jest.fn(async () => {}),
  };
  const chat = {
    messages,
    enter: jest.fn(() => '1'.repeat(32)),
    leave: jest.fn(() => {
      unlocked = false;
    }),
    handleControl: jest.fn(),
    lock: jest.fn(),
    close: jest.fn(async () => {}),
  };
  const api = { pending: jest.fn(async () => []), send: jest.fn(), acknowledge: jest.fn() };
  const relay = {
    start: jest.fn(),
    close: jest.fn(),
    isReady: () => true,
    send: jest.fn(),
    subscribe: jest.fn(),
  };
  const control = {
    transport: { request: jest.fn() },
    request: jest.fn(),
    clear: jest.fn(),
    close: jest.fn(),
  };
  const prekeys = { synchronize: jest.fn(async () => {}), signal: {}, close: jest.fn() };
  const removeRecord = jest.fn(async (_room: string) => {});
  const noteIncoming = jest.fn();
  const peerFor = jest.fn((): string | null => 'bob');
  const runtime = createEpochChatRuntime({
    userId: 'alice',
    token: 'token',
    database,
    identityProvider: {} as never,
    identityLookup: async () => new Uint8Array(32).fill(4),
    api,
    isReady: () => ready,
    peerFor,
    noteIncoming,
    removeRecord,
    roomRuntime: rooms as never,
    relayFactory: (() => relay) as never,
    prekeysFactory: (() => prekeys) as never,
    controlFactory: (() => control) as never,
    chatFactory: ((options: Parameters<NonNullable<EpochChatRuntimeOptions['chatFactory']>>[0]) => {
      chatOptions = options;
      return chat;
    }) as unknown as NonNullable<EpochChatRuntimeOptions['chatFactory']>,
  });
  return {
    runtime,
    rooms,
    peerFor,
    noteIncoming,
    messages,
    database,
    api,
    removeRecord,
    chat,
    prekeys,
    setReady: (value: boolean) => {
      ready = value;
    },
    setMetadata: (value: EpochRoomMetadata | null) => {
      metadata = value;
    },
    invalidate: (author?: string) => chatOptions.onInvalidate(author, room),
  };
}
const fixtures: ReturnType<typeof fixture>[] = [];
function make() {
  const f = fixture();
  fixtures.push(f);
  return f;
}
beforeEach(() => jest.useFakeTimers());
afterEach(async () => {
  for (const f of fixtures.splice(0)) await f.runtime.close();
  jest.useRealTimers();
});
async function open(f: ReturnType<typeof fixture>) {
  await f.runtime.enter(room, 'bob');
  await f.runtime.setup('password', 'password');
  for (let i = 0; i < 30; i++) await Promise.resolve();
}
it('requires setup, then opens text chat and retries exact outbox for this room', async () => {
  const f = make();
  await f.runtime.enter(room, 'bob');
  expect(f.runtime.getSnapshot().phase).toBe('setup');
  await f.runtime.setup('password', 'password');
  for (let i = 0; i < 30; i++) await Promise.resolve();
  expect(f.runtime.getSnapshot().phase).toBe('open');
  expect(f.messages.retryOutbox).toHaveBeenCalledWith(room);
  await f.runtime.send('hello');
  expect(f.messages.send).toHaveBeenCalledWith(
    room,
    'bob',
    1,
    expect.any(Uint8Array),
    expect.any(BigInt),
  );
  expect(
    (f.messages.send.mock.calls[0] as unknown as [string, string, number, Uint8Array])[3],
  ).toEqual(new Uint8Array(5));
});

it('opens and sends from local records without awaiting remote history grants', async () => {
  const f = make();
  const grants = deferred<void>();
  f.messages.requestReadKeys.mockImplementationOnce(() => grants.promise);
  await open(f);
  expect(f.runtime.getSnapshot()).toMatchObject({
    phase: 'open',
    busy: false,
    loadingMessages: true,
  });
  expect(f.messages.read).toHaveBeenCalledWith(room, { requestMissingKeys: false });
  await expect(f.runtime.send('local send')).resolves.toBeUndefined();
  expect(f.messages.send).toHaveBeenCalledTimes(1);
  grants.resolve();
  for (let i = 0; i < 30; i++) await Promise.resolve();
  expect(f.runtime.getSnapshot().loadingMessages).toBe(false);
});

it('re-entry does not join an old view history wait or resynchronize fresh prekeys', async () => {
  const f = make();
  const grants = deferred<void>();
  f.messages.requestReadKeys.mockImplementationOnce(() => grants.promise);
  await open(f);
  const syncCount = f.prekeys.synchronize.mock.calls.length;
  await f.runtime.enter(room, 'bob');
  await f.runtime.unlock('password');
  for (let i = 0; i < 30; i++) await Promise.resolve();
  expect(f.runtime.getSnapshot()).toMatchObject({ phase: 'open', loadingMessages: false });
  expect(f.messages.requestReadKeys).toHaveBeenCalledTimes(2);
  expect(f.prekeys.synchronize).toHaveBeenCalledTimes(syncCount);
  grants.reject(new Error('epoch_control_timeout'));
  for (let i = 0; i < 30; i++) await Promise.resolve();
  expect(f.runtime.getSnapshot().phase).toBe('open');
  expect(f.runtime.getSnapshot().error).toBeNull();
});
it('binds a media message to the same message ID used for its file encryption', async () => {
  const f = make();
  await open(f);
  const mediaMessageId = new Uint8Array(16).fill(7);
  await f.runtime.send('\x1eMEDIA\x1e{"body":"encrypted"}', mediaMessageId);
  expect(f.messages.send).toHaveBeenCalledWith(
    room,
    'bob',
    1,
    expect.any(Uint8Array),
    expect.any(BigInt),
    mediaMessageId,
  );
});
it('lock during password work cannot reopen the room', async () => {
  const f = make();
  await f.runtime.enter(room, 'bob');
  const gate = deferred<void>();
  f.rooms.setup.mockImplementationOnce(() => gate.promise);
  const operation = f.runtime.setup('pw', 'pw');
  await Promise.resolve();
  await Promise.resolve();
  f.runtime.lock();
  gate.resolve();
  await expect(operation).rejects.toThrow('epoch_room_locked');
  expect(f.runtime.getSnapshot().phase).toBe('locked');
  expect(f.chat.enter).not.toHaveBeenCalled();
});
it('rejects a second send while the first awaits local state', async () => {
  const f = make();
  await open(f);
  const gate = deferred<Set<string>>();
  f.messages.pendingIds.mockImplementationOnce(() => gate.promise);
  const first = f.runtime.send('first');
  await expect(f.runtime.send('second')).rejects.toThrow('epoch_room_locked');
  gate.resolve(new Set());
  await first;
  expect(f.messages.send).toHaveBeenCalledTimes(1);
});
it('keeps committed network failures as one pending message, but rejects precommit failures', async () => {
  const f = make();
  await open(f);
  f.messages.send.mockRejectedValueOnce(new Error('offline'));
  f.messages.pendingIds
    .mockResolvedValueOnce(new Set())
    .mockResolvedValueOnce(new Set(['committed']));
  await expect(f.runtime.send('accepted locally')).resolves.toBeUndefined();
  f.messages.send.mockRejectedValueOnce(new Error('prekey missing'));
  f.messages.pendingIds.mockResolvedValue(new Set());
  await expect(f.runtime.send('not committed')).rejects.toThrow('prekey missing');
  expect(f.runtime.getSnapshot().busy).toBe(false);
});
it('reports incomplete setup and retries transient entry failures', async () => {
  const f = make();
  f.rooms.scopeFor.mockRejectedValueOnce(new Error('BLE timeout'));
  await f.runtime.enter(room, 'bob');
  expect(f.runtime.getSnapshot().phase).toBe('error');
  await f.runtime.retry();
  expect(f.runtime.getSnapshot().phase).toBe('setup');
  f.setMetadata({ state: 'initializing', passwordCheck: null } as EpochRoomMetadata);
  await f.runtime.enter(room, 'bob');
  expect(f.runtime.getSnapshot().error).toBe('epoch_room_setup_incomplete');
});
it('does not publish plaintext from a read invalidated by a peer reset', async () => {
  const f = make();
  await open(f);
  const gate = deferred<{ header: unknown; body: Uint8Array }[]>();
  f.messages.read.mockImplementationOnce(() => gate.promise);
  const operation = f.runtime.retry();
  for (let i = 0; i < 10; i++) await Promise.resolve();
  f.invalidate('bob');
  const bytes = new Uint8Array([65]);
  gate.resolve([
    { header: { authorId: 'bob', messageId: new Uint8Array(16), sentAtMs: 1n }, body: bytes },
  ]);
  await operation;
  expect(bytes).toEqual(new Uint8Array([0]));
  expect(f.runtime.getSnapshot().messages).toEqual([]);
  expect(f.runtime.getSnapshot().phase).toBe('open');
});
it('deletes module key before room ciphertext and local record', async () => {
  const f = make();
  await open(f);
  f.rooms.service.destroy.mockRejectedValueOnce(new Error('flash offline'));
  await expect(f.runtime.removeRoom()).rejects.toThrow('flash offline');
  expect(f.messages.deleteRoom).not.toHaveBeenCalled();
  expect(f.removeRecord).not.toHaveBeenCalled();
  await f.runtime.removeRoom();
  expect(f.messages.deleteRoom).toHaveBeenCalledWith(room);
  expect(f.removeRecord).toHaveBeenCalledWith(room);
});
it('does not reuse an identity from another peer or close the borrowed vault database', async () => {
  const f = make();
  await open(f);
  expect([...f.database.transaction.mock.calls].length).toBeGreaterThan(0);
  await f.runtime.enter(other, 'mallory');
  expect(f.runtime.getSnapshot().error).toBe('epoch_room_peer_mismatch');
  await f.runtime.close();
  expect(f.database.close).not.toHaveBeenCalled();
});

it('retries unfinished deletions on startup and every five seconds only while ready', async () => {
  const f = make();
  expect(f.rooms.retryPendingDeletions).toHaveBeenCalledTimes(1);
  await jest.advanceTimersByTimeAsync(5000);
  expect(f.rooms.retryPendingDeletions).toHaveBeenCalledTimes(2);
  f.setReady(false);
  await jest.advanceTimersByTimeAsync(5000);
  expect(f.rooms.retryPendingDeletions).toHaveBeenCalledTimes(2);
  await f.runtime.close();
  await jest.advanceTimersByTimeAsync(5000);
  expect(f.rooms.retryPendingDeletions).toHaveBeenCalledTimes(2);
});

it('awaits message DB and durable room-list removal without locking an unrelated open room', async () => {
  const f = make();
  await open(f);
  const cleanup = f.rooms.retryPendingDeletions.mock.calls[0][0];
  const db = deferred<void>();
  const list = deferred<void>();
  f.messages.deleteRoom.mockImplementationOnce(() => db.promise);
  f.removeRecord.mockImplementationOnce(() => list.promise);
  const operation = cleanup({
    roomId: other,
    authorId: 'alice',
    accountId: 'alice',
    moduleId: 'module',
  });
  let done = false;
  void operation.then(() => {
    done = true;
  });
  expect(f.removeRecord).not.toHaveBeenCalled();
  db.resolve();
  await Promise.resolve();
  expect(f.removeRecord).toHaveBeenCalledWith(other);
  expect(done).toBe(false);
  list.resolve();
  await operation;
  expect(f.runtime.getSnapshot().phase).toBe('open');
});

it('does not remove room-list state if the module becomes unavailable during DB cleanup', async () => {
  const f = make();
  const cleanup = f.rooms.retryPendingDeletions.mock.calls[0][0];
  f.messages.deleteRoom.mockImplementationOnce(async () => {
    f.setReady(false);
  });
  await expect(
    cleanup({ roomId: other, authorId: 'alice', accountId: 'alice', moduleId: 'module' }),
  ).rejects.toThrow('epoch_room_locked');
  expect(f.removeRecord).not.toHaveBeenCalled();
});

it('late invitations cannot recreate a room with a deletion tombstone', async () => {
  const f = make();
  f.peerFor.mockReturnValue(null);
  f.setMetadata({ state: 'deleted' } as EpochRoomMetadata);
  await f.runtime.receiveInvitation(room, 'bob');
  expect(f.noteIncoming).not.toHaveBeenCalled();
  f.setMetadata({ state: 'deleting' } as EpochRoomMetadata);
  await f.runtime.receiveInvitation(room, 'bob');
  expect(f.noteIncoming).not.toHaveBeenCalled();
  f.setMetadata(null);
  await f.runtime.receiveInvitation(room, 'bob');
  expect(f.noteIncoming).toHaveBeenCalledWith(room, 'bob');
});
