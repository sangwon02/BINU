import type { SecretModuleClient } from '@/features/module/option-b/secret-module-client';
import type { LivenessEvent } from '@/features/module/option-b/types';
import {
  createEpochRoomRuntime,
  type EpochRoomRuntimeSnapshot,
} from '@/features/chats/epoch-room-runtime';
import { fetchEpochAccountSecret } from '@/features/chats/epoch-account-secret';

jest.mock('@/features/module/option-b/secret-module-store', () => ({ useSecretModuleStore: {} }));
jest.mock('@/store/auth-store', () => ({ useAuthStore: {} }));
jest.mock('@/features/chats/epoch-account-secret', () => ({
  fetchEpochAccountSecret: jest.fn(async () => {
    throw new Error('account_secret_unavailable');
  }),
}));

function harness() {
  const listeners = new Set<(event: LivenessEvent) => void>();
  const client = {
    status: jest.fn(() => 'ready'),
    getModuleIdentityPub: jest.fn(async () => new Uint8Array(32).fill(3)),
    onLivenessEvent: jest.fn((listener: (event: LivenessEvent) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }),
    getRoomAuthor: jest.fn(),
    mintRoomAuthor: jest.fn(),
    destroyRoomAuthor: jest.fn(),
  };
  let snapshot: EpochRoomRuntimeSnapshot = {
    username: 'alice',
    authenticated: true,
    session: 'session',
    ready: true,
    client: client as unknown as SecretModuleClient,
  };
  let changed: (() => void) | null = null;
  const metadataStore = {
    load: jest.fn(async () => null),
    save: jest.fn(),
    listPendingDeletions: jest.fn(async () => []),
  };
  const runtime = createEpochRoomRuntime({
    metadataStore,
    environment: {
      read: () => snapshot,
      subscribe: (listener) => {
        changed = listener;
        return () => {
          changed = null;
        };
      },
    },
  });
  return {
    runtime,
    client,
    listeners,
    metadataStore,
    change: (patch: Partial<EpochRoomRuntimeSnapshot>) => {
      snapshot = { ...snapshot, ...patch };
      changed?.();
    },
    emit: (event: LivenessEvent) => {
      for (const listener of listeners) listener(event);
    },
  };
}

test('runtime requires explicit start and binds room scope to authenticated account plus module identity', async () => {
  const h = harness();
  expect(h.listeners.size).toBe(0);
  await expect(h.runtime.scopeFor('room')).rejects.toThrow('epoch_room_locked');
  h.runtime.start();
  const scope = await h.runtime.scopeFor('room');
  expect(scope).toEqual({
    accountId: 'alice',
    authorId: 'alice',
    roomId: 'room',
    moduleId: expect.any(String),
  });
  await h.runtime.scopeFor('another');
  expect(h.client.getModuleIdentityPub).toHaveBeenCalledTimes(1);
  h.runtime.stop();
  expect(h.listeners.size).toBe(0);
  await expect(h.runtime.scopeFor('room')).rejects.toThrow('epoch_room_locked');
});

test('default API provider failure prevents setup before persisting state or minting', async () => {
  const h = harness();
  h.runtime.start();
  const scope = await h.runtime.scopeFor('room');
  await expect(h.runtime.setup(scope, 'pw', 'pw', 1)).rejects.toThrow('account_secret_unavailable');
  expect(fetchEpochAccountSecret).toHaveBeenCalledWith(scope, 1);
  expect(h.metadataStore.save).not.toHaveBeenCalled();
  expect(h.client.mintRoomAuthor).not.toHaveBeenCalled();
});

test('detach immediately flushes keys and blocks identity reuse until module bootstrap transitions', async () => {
  const h = harness();
  h.runtime.start();
  await h.runtime.scopeFor('room');
  const flush = jest.spyOn(h.runtime.service, 'flushAll');
  h.emit({ kind: 'detach_imminent' });
  expect(flush).toHaveBeenCalled();
  await expect(h.runtime.scopeFor('room')).rejects.toThrow('epoch_room_locked');
  h.change({ ready: false });
  h.change({ ready: true });
  await h.runtime.scopeFor('room');
  expect(h.client.getModuleIdentityPub).toHaveBeenCalledTimes(2);
});

test('late identity from previous auth session cannot bind new scope', async () => {
  const h = harness();
  h.runtime.start();
  let reply!: (identity: Uint8Array<ArrayBuffer>) => void;
  h.client.getModuleIdentityPub.mockImplementation(
    () =>
      new Promise((resolve) => {
        reply = resolve;
      }),
  );
  const pending = h.runtime.scopeFor('room');
  h.change({ session: 'replacement-session' });
  reply(new Uint8Array(32));
  await expect(pending).rejects.toThrow('epoch_room_locked');
});

test('root derivations serialize and queued work is cancelled when background lock runs', async () => {
  const h = harness();
  h.runtime.start();
  h.runtime.setAccountSecretProvider(async () => new Uint8Array(32));
  const scope = await h.runtime.scopeFor('room');
  let finish!: () => void;
  const unlock = jest.spyOn(h.runtime.service, 'unlock').mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const first = h.runtime.unlock(scope, 'pw');
  const queued = h.runtime.unlock({ ...scope, roomId: 'other' }, 'pw');
  await Promise.resolve();
  await Promise.resolve();
  expect(unlock).toHaveBeenCalledTimes(1);
  h.runtime.beforeLock();
  finish();
  await first;
  await expect(queued).rejects.toThrow('epoch_room_locked');
  expect(unlock).toHaveBeenCalledTimes(1);
});
