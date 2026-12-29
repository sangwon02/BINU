import { randomBytes } from '@noble/ciphers/utils.js';
import { z } from 'zod';

import { fromBase64, toBase64 } from '@/crypto/encoding';
import { createPasswordCheck, deriveRoomKey, verifyPasswordCheck } from '@/crypto/secret-epoch';

const scopeSchema = z.object({
  accountId: z.string().min(1),
  moduleId: z.string().min(1),
  roomId: z.string().min(1),
  authorId: z.string().min(1),
});

export interface EpochRoomScope {
  accountId: string;
  moduleId: string;
  roomId: string;
  /** Enrolled account username, not its server database UUID. */
  authorId: string;
}

const checkSchema = z.object({ nonce: z.string(), ciphertext: z.string() });
const metadataSchema = z.object({
  profile: z.literal('binu-chat-epoch-v1'),
  scope: scopeSchema,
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
  passwordCheck: checkSchema.nullable(),
});

export interface EpochRoomMetadata {
  profile: 'binu-chat-epoch-v1';
  scope: EpochRoomScope;
  state: 'initializing' | 'ready' | 'deleting' | 'deleted';
  /** True only after both message DB and room-list cleanup have persisted. */
  localCleanupComplete?: boolean;
  secretVersion: number;
  passwordSalt: string;
  kdf: { algorithm: 'argon2id'; memoryKiB: 65536; iterations: 3; parallelism: 1 };
  passwordCheck: { nonce: string; ciphertext: string } | null;
}

export interface EpochRoomMetadataStore {
  load(scope: EpochRoomScope): Promise<unknown | null>;
  /** Atomic, durable replacement of one account/module/room/author record. */
  save(record: EpochRoomMetadata): Promise<void>;
  listPendingDeletions(accountId: string, moduleId: string): Promise<unknown[]>;
}

export interface EpochRoomKeyDependencies {
  metadataStore: EpochRoomMetadataStore;
  module: {
    getRoomAuthor(roomId: string, authorId: string): Promise<Uint8Array>;
    mintRoomAuthor(roomId: string, authorId: string): Promise<Uint8Array>;
    destroyRoomAuthor(roomId: string, authorId: string): Promise<void>;
  };
  /** Must verify this exact account and module are authenticated and attached. */
  isModuleReady(scope: EpochRoomScope): boolean;
  /** Returns an owned fresh buffer for the immutable version. It is wiped here. */
  getAccountSecret(scope: EpochRoomScope, secretVersion: number): Promise<Uint8Array>;
  onLock?(scope: EpochRoomScope): void;
}

/** Collision-free local identity. Never use lossy filename sanitization for it. */
export function epochRoomStorageId(scope: EpochRoomScope): string {
  const valid = scopeSchema.parse(scope);
  return JSON.stringify([valid.accountId, valid.moduleId, valid.roomId, valid.authorId]);
}

function parseRecord(raw: unknown, scope: EpochRoomScope): EpochRoomMetadata {
  const record = metadataSchema.parse(raw);
  if (epochRoomStorageId(record.scope) !== epochRoomStorageId(scope)) {
    throw new Error('epoch_room_metadata_scope_mismatch');
  }
  if (fromBase64(record.passwordSalt).length !== 16) throw new Error('epoch_room_invalid_salt');
  if (record.passwordCheck) {
    if (
      fromBase64(record.passwordCheck.nonce).length !== 12 ||
      fromBase64(record.passwordCheck.ciphertext).length < 16
    ) {
      throw new Error('epoch_room_invalid_check');
    }
  }
  if (record.localCleanupComplete === true && record.state !== 'deleted')
    throw new Error('epoch_room_invalid_cleanup_state');
  if (record.state === 'ready' && !record.passwordCheck)
    throw new Error('epoch_room_missing_check');
  return record;
}

/** Own-author roots only. Peer epoch grants belong in a separate lease store. */
export function createEpochRoomKeys(deps: EpochRoomKeyDependencies) {
  const roots = new Map<string, Uint8Array>();
  const scopes = new Map<string, EpochRoomScope>();
  const generations = new Map<string, number>();
  const deleting = new Set<string>();
  const busy = new Set<string>();
  const idleWaiters = new Map<string, (() => void)[]>();
  let lifecycle = 0;

  function remember(scope: EpochRoomScope): string {
    const id = epochRoomStorageId(scope);
    scopes.set(id, { ...scope });
    return id;
  }

  function lock(scope: EpochRoomScope): void {
    const id = remember(scope);
    generations.set(id, (generations.get(id) ?? 0) + 1);
    roots.get(id)?.fill(0);
    roots.delete(id);
    deps.onLock?.(scope);
  }

  function token(scope: EpochRoomScope): () => void {
    const id = remember(scope);
    const generation = generations.get(id) ?? 0;
    const started = lifecycle;
    return () => {
      if (
        started !== lifecycle ||
        generation !== (generations.get(id) ?? 0) ||
        deleting.has(id) ||
        !deps.isModuleReady(scope)
      ) {
        throw new Error('epoch_room_locked');
      }
    };
  }

  async function exclusive<T>(scope: EpochRoomScope, action: () => Promise<T>): Promise<T> {
    const id = remember(scope);
    if (busy.has(id)) throw new Error('epoch_room_busy');
    busy.add(id);
    try {
      return await action();
    } finally {
      busy.delete(id);
      for (const resolve of idleWaiters.get(id) ?? []) resolve();
      idleWaiters.delete(id);
    }
  }

  async function getMetadata(scope: EpochRoomScope): Promise<EpochRoomMetadata | null> {
    const raw = await deps.metadataStore.load(scope);
    return raw === null ? null : parseRecord(raw, scope);
  }

  function requireUsable(record: EpochRoomMetadata): void {
    if (record.state === 'deleting' || record.state === 'deleted')
      throw new Error('epoch_room_deleted');
    if (!record.passwordCheck) throw new Error('epoch_room_setup_incomplete');
  }

  async function derive(
    scope: EpochRoomScope,
    password: string,
    record: EpochRoomMetadata,
    mint: boolean,
    assertCurrent: () => void,
    suppliedAccountSecret?: Uint8Array,
  ): Promise<Uint8Array> {
    let authorKey: Uint8Array | undefined;
    let accountSecret: Uint8Array | undefined = suppliedAccountSecret;
    let result: Uint8Array | undefined;
    try {
      assertCurrent();
      authorKey = await (mint
        ? deps.module.mintRoomAuthor(scope.roomId, scope.authorId)
        : deps.module.getRoomAuthor(scope.roomId, scope.authorId));
      assertCurrent();
      if (authorKey.length !== 32) throw new Error('epoch_room_invalid_author_key');
      accountSecret ??= await deps.getAccountSecret(scope, record.secretVersion);
      assertCurrent();
      if (accountSecret.length !== 32) throw new Error('epoch_room_invalid_account_secret');
      result = await deriveRoomKey({
        scope: scope.roomId.startsWith('sg_') ? 2 : 1,
        roomId: scope.roomId,
        authorId: scope.authorId,
        password,
        passwordSalt: fromBase64(record.passwordSalt),
        authorKey,
        accountSecret,
      });
      assertCurrent();
      const owned = result;
      result = undefined;
      return owned;
    } finally {
      authorKey?.fill(0);
      accountSecret?.fill(0);
      result?.fill(0);
    }
  }

  function publish(scope: EpochRoomScope, root: Uint8Array): void {
    const id = remember(scope);
    roots.get(id)?.fill(0);
    roots.set(id, root);
  }

  async function setup(
    scope: EpochRoomScope,
    password: string,
    confirmation: string,
    secretVersion: number,
  ): Promise<void> {
    return exclusive(scope, async () => {
      const assertCurrent = token(scope);
      assertCurrent();
      if (password.length === 0 || password !== confirmation)
        throw new Error('epoch_room_password_confirmation');
      if (await getMetadata(scope)) throw new Error('epoch_room_already_configured');
      assertCurrent();
      let record: EpochRoomMetadata = parseRecord(
        {
          profile: 'binu-chat-epoch-v1',
          scope,
          state: 'initializing',
          secretVersion,
          passwordSalt: toBase64(randomBytes(16)),
          kdf: { algorithm: 'argon2id', memoryKiB: 65536, iterations: 3, parallelism: 1 },
          passwordCheck: null,
        },
        scope,
      );
      let root: Uint8Array | undefined;
      let accountSecret: Uint8Array | undefined;
      try {
        accountSecret = await deps.getAccountSecret(scope, secretVersion);
        assertCurrent();
        if (accountSecret.length !== 32) throw new Error('epoch_room_invalid_account_secret');
        // API failures must not strand a new room in incomplete initialization.
        await deps.metadataStore.save(record);
        assertCurrent();
        root = await derive(scope, password, record, true, assertCurrent, accountSecret);
        const check = createPasswordCheck(
          root,
          scope.roomId,
          scope.authorId,
          secretVersion,
          scope.roomId.startsWith('sg_') ? 2 : 1,
        );
        record = {
          ...record,
          passwordCheck: { nonce: toBase64(check.nonce), ciphertext: toBase64(check.ciphertext) },
        };
        await deps.metadataStore.save(record);
        assertCurrent();
        // A power loss after this write can resume via unlock and the original password.
        await deps.metadataStore.save({ ...record, state: 'ready' });
        assertCurrent();
        publish(scope, root);
        root = undefined;
      } finally {
        root?.fill(0);
        accountSecret?.fill(0);
      }
    });
  }

  async function unlock(scope: EpochRoomScope, password: string): Promise<void> {
    return exclusive(scope, async () => {
      lock(scope);
      const assertCurrent = token(scope);
      assertCurrent();
      const record = await getMetadata(scope);
      assertCurrent();
      if (!record) throw new Error('epoch_room_missing_metadata');
      requireUsable(record);
      const check = record.passwordCheck!;
      let root: Uint8Array | undefined;
      try {
        root = await derive(scope, password, record, false, assertCurrent);
        if (
          !verifyPasswordCheck(
            root,
            scope.roomId,
            scope.authorId,
            record.secretVersion,
            {
              nonce: fromBase64(check.nonce),
              ciphertext: fromBase64(check.ciphertext),
            },
            scope.roomId.startsWith('sg_') ? 2 : 1,
          )
        ) {
          throw new Error('epoch_room_password_check_failed');
        }
        if (record.state === 'initializing') {
          await deps.metadataStore.save({ ...record, state: 'ready' });
          assertCurrent();
        }
        publish(scope, root);
        root = undefined;
      } finally {
        root?.fill(0);
      }
    });
  }

  async function destroy(scope: EpochRoomScope): Promise<void> {
    const id = remember(scope);
    deleting.add(id);
    lock(scope);
    const requestedLifecycle = lifecycle;
    const assertCurrent = () => {
      if (requestedLifecycle !== lifecycle || !deps.isModuleReady(scope))
        throw new Error('epoch_room_locked');
    };
    if (busy.has(id)) {
      await new Promise<void>((resolve) => {
        idleWaiters.set(id, [...(idleWaiters.get(id) ?? []), resolve]);
      });
    }
    return exclusive(scope, async () => {
      // An unopened room can also be deleted. Persist its tombstone before the
      // idempotent BLE delete so a delayed invitation cannot mint this ID later.
      const record =
        (await getMetadata(scope)) ??
        parseRecord(
          {
            profile: 'binu-chat-epoch-v1',
            scope,
            state: 'deleting',
            secretVersion: 1,
            passwordSalt: toBase64(randomBytes(16)),
            kdf: { algorithm: 'argon2id', memoryKiB: 65536, iterations: 3, parallelism: 1 },
            passwordCheck: null,
          },
          scope,
        );
      if (record.state === 'deleted') return;
      await deps.metadataStore.save({ ...record, state: 'deleting' });
      assertCurrent();
      await deps.module.destroyRoomAuthor(scope.roomId, scope.authorId);
      await deps.metadataStore.save({ ...record, state: 'deleted' });
      // Keep both tombstones: the same room ID must never be minted again.
    });
  }

  async function listPendingDeletions(
    accountId: string,
    moduleId: string,
  ): Promise<EpochRoomMetadata[]> {
    const rows = await deps.metadataStore.listPendingDeletions(accountId, moduleId);
    return rows.map((raw) => {
      const record = metadataSchema.parse(raw);
      if (
        record.scope.accountId !== accountId ||
        record.scope.moduleId !== moduleId ||
        (record.state !== 'deleting' && record.state !== 'deleted') ||
        record.localCleanupComplete === true
      ) {
        throw new Error('epoch_room_invalid_pending_deletion');
      }
      return parseRecord(record, record.scope);
    });
  }

  async function completeDeletion(scope: EpochRoomScope): Promise<void> {
    const requestedLifecycle = lifecycle;
    return exclusive(scope, async () => {
      if (!deps.isModuleReady(scope)) throw new Error('epoch_room_locked');
      const record = await getMetadata(scope);
      if (requestedLifecycle !== lifecycle || !deps.isModuleReady(scope))
        throw new Error('epoch_room_locked');
      if (record?.state !== 'deleted') throw new Error('epoch_room_delete_not_confirmed');
      if (record.localCleanupComplete === true) return;
      await deps.metadataStore.save({ ...record, localCleanupComplete: true });
    });
  }

  function isUnlocked(scope: EpochRoomScope): boolean {
    const id = epochRoomStorageId(scope);
    return roots.has(id) && !deleting.has(id) && deps.isModuleReady(scope);
  }

  return {
    setup,
    unlock,
    destroy,
    lock,
    getMetadata,
    listPendingDeletions,
    completeDeletion,
    isUnlocked,
    /** Synchronous only: derive subordinate keys here; never retain the root reference. */
    withRoomKey<T>(scope: EpochRoomScope, action: (root: Uint8Array) => T): T {
      if (!isUnlocked(scope)) {
        lock(scope);
        throw new Error('epoch_room_locked');
      }
      const result = action(roots.get(epochRoomStorageId(scope))!);
      if (result instanceof Promise) throw new Error('epoch_room_async_root_access');
      return result;
    },
    flushAll(): void {
      lifecycle += 1;
      for (const scope of scopes.values()) lock(scope);
    },
  };
}

export type EpochRoomKeys = ReturnType<typeof createEpochRoomKeys>;
