import { bytesToHex, utf8ToBytes } from '@noble/ciphers/utils.js';
import { sha256 } from '@noble/hashes/sha2.js';
import * as SecureStore from 'expo-secure-store';
import { z } from 'zod';

import { fromBase64 } from '@/crypto/encoding';

import {
  epochRoomStorageId,
  type EpochRoomMetadata,
  type EpochRoomMetadataStore,
  type EpochRoomScope,
} from './epoch-room-keys';

const roomSchema = z.object({
  profile: z.literal('binu-chat-epoch-v1'),
  scope: z.object({
    accountId: z.string().min(1),
    moduleId: z.string().min(1),
    roomId: z.string().min(1),
    authorId: z.string().min(1),
  }),
  state: z.enum(['initializing', 'ready', 'deleting', 'deleted']),
  localCleanupComplete: z.boolean().optional(),
  secretVersion: z.number().int().min(0).max(0xffffffff),
  passwordSalt: z.string(),
  kdf: z.object({
    algorithm: z.literal('argon2id'),
    memoryKiB: z.literal(65536),
    iterations: z.literal(3),
    parallelism: z.literal(1),
  }),
  passwordCheck: z.object({ nonce: z.string(), ciphertext: z.string() }).nullable(),
});
const documentSchema = z.object({
  version: z.literal(1),
  accountId: z.string().min(1),
  moduleId: z.string().min(1),
  rooms: z.record(z.string(), roomSchema),
});

export interface EpochMetadataStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

const nativeStorage: EpochMetadataStorage = {
  getItem: (key) => SecureStore.getItemAsync(key),
  setItem: (key, value) =>
    SecureStore.setItemAsync(key, value, {
      keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
    }),
};

/** Same backing adapter instances share a queue, preventing lost room updates. */
const storageQueues = new WeakMap<EpochMetadataStorage, Map<string, Promise<void>>>();

function storageKey(accountId: string, moduleId: string): string {
  return `binu.epoch-rooms.v1.${bytesToHex(sha256(utf8ToBytes(JSON.stringify([accountId, moduleId]))))}`;
}

function validateRoom(raw: unknown): EpochRoomMetadata {
  const record = roomSchema.parse(raw);
  if (fromBase64(record.passwordSalt).length !== 16) throw new Error('epoch_room_invalid_salt');
  if (record.localCleanupComplete === true && record.state !== 'deleted')
    throw new Error('epoch_room_invalid_cleanup_state');
  if (record.state === 'ready' && !record.passwordCheck)
    throw new Error('epoch_room_missing_check');
  if (
    record.passwordCheck &&
    (fromBase64(record.passwordCheck.nonce).length !== 12 ||
      fromBase64(record.passwordCheck.ciphertext).length < 16)
  ) {
    throw new Error('epoch_room_invalid_check');
  }
  return record;
}

/**
 * One replacement includes room metadata and deletion states, so no separate
 * pending index can get out of sync. Stores no K_author, K_room or epoch keys.
 * Native write/size failures propagate; never overwrite unreadable metadata.
 */
export function createEpochRoomMetadataStore(
  storage: EpochMetadataStorage = nativeStorage,
): EpochRoomMetadataStore {
  let queues = storageQueues.get(storage);
  if (!queues) {
    queues = new Map();
    storageQueues.set(storage, queues);
  }
  const serial = queues;

  async function enqueue<T>(
    accountId: string,
    moduleId: string,
    work: () => Promise<T>,
  ): Promise<T> {
    const key = storageKey(accountId, moduleId);
    const previous = serial.get(key) ?? Promise.resolve();
    const result = previous.then(work);
    const completed = result.then(
      () => undefined,
      () => undefined,
    );
    serial.set(key, completed);
    try {
      return await result;
    } finally {
      if (serial.get(key) === completed) serial.delete(key);
    }
  }

  async function read(accountId: string, moduleId: string) {
    const encoded = await storage.getItem(storageKey(accountId, moduleId));
    if (encoded === null)
      return {
        version: 1 as const,
        accountId,
        moduleId,
        rooms: {} as Record<string, EpochRoomMetadata>,
      };
    const doc = documentSchema.parse(JSON.parse(encoded) as unknown);
    if (doc.accountId !== accountId || doc.moduleId !== moduleId)
      throw new Error('epoch_room_metadata_scope_mismatch');
    for (const [id, raw] of Object.entries(doc.rooms)) {
      const row = validateRoom(raw);
      if (
        row.scope.accountId !== accountId ||
        row.scope.moduleId !== moduleId ||
        id !== epochRoomStorageId(row.scope)
      ) {
        throw new Error('epoch_room_metadata_scope_mismatch');
      }
    }
    return doc;
  }

  return {
    load: (scope: EpochRoomScope) =>
      enqueue(scope.accountId, scope.moduleId, async () => {
        const doc = await read(scope.accountId, scope.moduleId);
        return doc.rooms[epochRoomStorageId(scope)] ?? null;
      }),
    save: async (input: EpochRoomMetadata) => {
      // Snapshot before waiting, so caller mutation cannot change a queued write.
      const record = validateRoom(input);
      return enqueue(record.scope.accountId, record.scope.moduleId, async () => {
        const doc = await read(record.scope.accountId, record.scope.moduleId);
        const id = epochRoomStorageId(record.scope);
        const previous = doc.rooms[id];
        if (previous) {
          if (
            previous.secretVersion !== record.secretVersion ||
            previous.passwordSalt !== record.passwordSalt ||
            JSON.stringify(previous.kdf) !== JSON.stringify(record.kdf)
          ) {
            throw new Error('epoch_room_immutable_metadata');
          }
          if (
            previous.passwordCheck &&
            JSON.stringify(previous.passwordCheck) !== JSON.stringify(record.passwordCheck)
          )
            throw new Error('epoch_room_immutable_password');
          if (
            (previous.localCleanupComplete === true && record.localCleanupComplete !== true) ||
            (previous.state === 'deleted' && record.state !== 'deleted') ||
            (previous.state === 'deleting' &&
              record.state !== 'deleting' &&
              record.state !== 'deleted') ||
            (previous.state === 'ready' && record.state === 'initializing')
          ) {
            throw new Error('epoch_room_invalid_state_transition');
          }
        }
        doc.rooms[id] = record;
        await storage.setItem(
          storageKey(record.scope.accountId, record.scope.moduleId),
          JSON.stringify(doc),
        );
      });
    },
    listPendingDeletions: (accountId: string, moduleId: string) =>
      enqueue(accountId, moduleId, async () => {
        const doc = await read(accountId, moduleId);
        return Object.values(doc.rooms).filter(
          (room) =>
            (room.state === 'deleting' || room.state === 'deleted') &&
            room.localCleanupComplete !== true,
        );
      }),
  };
}
