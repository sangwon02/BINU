import { toBase64 } from '@/crypto/encoding';
import type { SecretModuleClient } from '@/features/module/option-b/secret-module-client';
import { useSecretModuleStore } from '@/features/module/option-b/secret-module-store';
import { useAuthStore } from '@/store/auth-store';

import { fetchEpochAccountSecret } from './epoch-account-secret';
import {
  createEpochRoomKeys,
  type EpochRoomMetadataStore,
  type EpochRoomScope,
  epochRoomStorageId,
} from './epoch-room-keys';
import { createEpochRoomMetadataStore } from './epoch-room-metadata';

export interface EpochRoomRuntimeSnapshot {
  username: string;
  authenticated: boolean;
  /** Opaque auth-session discriminator, never persisted or logged here. */
  session: string | null;
  client: SecretModuleClient | null;
  ready: boolean;
}
export interface EpochRoomRuntimeEnvironment {
  read(): EpochRoomRuntimeSnapshot;
  subscribe(changed: () => void): () => void;
}
export interface EpochAccountSecretProvider {
  (scope: EpochRoomScope, secretVersion: number): Promise<Uint8Array>;
}
export interface EpochRoomRuntimeOptions {
  metadataStore?: EpochRoomMetadataStore;
  environment?: EpochRoomRuntimeEnvironment;
  getAccountSecret?: EpochAccountSecretProvider;
  onLock?(scope: EpochRoomScope): void;
}

const appEnvironment: EpochRoomRuntimeEnvironment = {
  read: () => {
    const auth = useAuthStore.getState();
    const module = useSecretModuleStore.getState();
    return {
      username: auth.username,
      authenticated: auth.hydrated && auth.status === 'authenticated' && auth.token !== null,
      session: auth.token,
      client: module.client,
      ready: module.phase === 'ready' && !module.enrollmentFlowActive,
    };
  },
  subscribe: (changed) => {
    const auth = useAuthStore.subscribe(changed);
    const module = useSecretModuleStore.subscribe(changed);
    return () => {
      auth();
      module();
    };
  },
};

/** Explicit start/stop lifecycle: importing this module opens no BLE connection. */
export function createEpochRoomRuntime(options: EpochRoomRuntimeOptions = {}) {
  const environment = options.environment ?? appEnvironment;
  let provider = options.getAccountSecret ?? fetchEpochAccountSecret;
  let started = false;
  let revision = 0;
  let snapshot = environment.read();
  let bound: { client: SecretModuleClient; username: string; moduleId: string } | null = null;
  let identityPending: Promise<void> | null = null;
  let unsubscribeState: (() => void) | null = null;
  let unsubscribeLiveness: (() => void) | null = null;
  let detached = false;
  let deriveQueue = Promise.resolve();
  let deletionRetry: Promise<void> | null = null;
  const deletions = new Map<string, Promise<void>>();

  function ready(): boolean {
    const current = environment.read();
    return (
      started &&
      !detached &&
      current.authenticated &&
      current.username.length > 0 &&
      current.ready &&
      current.client !== null &&
      current.client.status() === 'ready'
    );
  }
  function currentClient(): SecretModuleClient {
    const current = environment.read();
    if (
      !ready() ||
      !bound ||
      bound.client !== current.client ||
      bound.username !== current.username
    )
      throw new Error('epoch_room_locked');
    return bound.client;
  }
  const service = createEpochRoomKeys({
    metadataStore: options.metadataStore ?? createEpochRoomMetadataStore(),
    module: {
      getRoomAuthor: (roomId, authorId) => currentClient().getRoomAuthor(roomId, authorId),
      mintRoomAuthor: (roomId, authorId) => currentClient().mintRoomAuthor(roomId, authorId),
      destroyRoomAuthor: (roomId, authorId) => currentClient().destroyRoomAuthor(roomId, authorId),
    },
    isModuleReady: (scope) =>
      ready() &&
      bound !== null &&
      bound.client === environment.read().client &&
      bound.username === environment.read().username &&
      scope.accountId === bound.username &&
      scope.authorId === bound.username &&
      scope.moduleId === bound.moduleId,
    getAccountSecret: async (scope, secretVersion) => {
      return provider(scope, secretVersion);
    },
    onLock: options.onLock,
  });

  function invalidate(): void {
    revision += 1;
    bound = null;
    identityPending = null;
    service.flushAll();
  }
  function refresh(): void {
    const next = environment.read();
    if (
      next.username !== snapshot.username ||
      next.session !== snapshot.session ||
      next.authenticated !== snapshot.authenticated ||
      next.client !== snapshot.client ||
      next.ready !== snapshot.ready
    ) {
      invalidate();
      detached = false;
    }
    if (next.client !== snapshot.client || unsubscribeLiveness === null) {
      unsubscribeLiveness?.();
      unsubscribeLiveness =
        next.client?.onLivenessEvent((event) => {
          if (event.kind === 'detach_imminent' || event.kind === 'disconnected') {
            detached = true;
            invalidate();
          }
        }) ?? null;
    }
    snapshot = next;
    if (!ready()) service.flushAll();
  }
  async function bindModule() {
    if (!started) throw new Error('epoch_room_locked');
    refresh();
    if (!ready()) throw new Error('epoch_room_locked');
    if (!bound) {
      if (!identityPending) {
        const requestedRevision = revision;
        const current = environment.read();
        const client = current.client!;
        const operation = (async () => {
          const identity = await client.getModuleIdentityPub();
          if (identity.length !== 32) throw new Error('epoch_room_invalid_module_identity');
          if (
            revision !== requestedRevision ||
            !ready() ||
            environment.read().client !== client ||
            environment.read().username !== current.username
          )
            throw new Error('epoch_room_locked');
          bound = { client, username: current.username, moduleId: toBase64(identity) };
        })();
        identityPending = operation;
        void operation
          .finally(() => {
            if (identityPending === operation) identityPending = null;
          })
          .catch(() => undefined);
      }
      await identityPending;
    }
    if (!bound || !ready()) throw new Error('epoch_room_locked');
    return bound;
  }
  async function scopeFor(roomId: string): Promise<EpochRoomScope> {
    if (!roomId) throw new Error('epoch_room_invalid_id');
    const current = await bindModule();
    return {
      accountId: current.username,
      authorId: current.username,
      moduleId: current.moduleId,
      roomId,
    };
  }
  async function deleteRoom(
    scope: EpochRoomScope,
    cleanup: (scope: EpochRoomScope) => Promise<void>,
  ): Promise<void> {
    const id = epochRoomStorageId(scope);
    const pending = deletions.get(id);
    if (pending) return pending;
    const operation = (async () => {
      const requestedRevision = revision;
      const current = await bindModule();
      const guard = () => {
        if (
          revision !== requestedRevision ||
          bound !== current ||
          !ready() ||
          scope.accountId !== current.username ||
          scope.authorId !== current.username ||
          scope.moduleId !== current.moduleId
        )
          throw new Error('epoch_room_locked');
      };
      guard();
      await service.destroy(scope);
      guard();
      await cleanup(scope);
      guard();
      await service.completeDeletion(scope);
      guard();
    })();
    deletions.set(id, operation);
    try {
      await operation;
    } finally {
      if (deletions.get(id) === operation) deletions.delete(id);
    }
  }
  async function retryPendingDeletions(
    cleanup: (scope: EpochRoomScope) => Promise<void>,
  ): Promise<void> {
    if (deletionRetry) return deletionRetry;
    const operation = (async () => {
      const current = await bindModule();
      const requestedRevision = revision;
      const guard = () => {
        if (revision !== requestedRevision || bound !== current || !ready())
          throw new Error('epoch_room_locked');
      };
      const pending = await service.listPendingDeletions(current.username, current.moduleId);
      guard();
      let failure: unknown;
      for (const record of pending) {
        guard();
        try {
          await deleteRoom(record.scope, cleanup);
        } catch (error) {
          failure ??= error;
        }
      }
      guard();
      if (failure) throw failure;
    })();
    deletionRetry = operation;
    try {
      await operation;
    } finally {
      if (deletionRetry === operation) deletionRetry = null;
    }
  }
  async function withDerivationSlot(work: () => Promise<void>): Promise<void> {
    const requestedRevision = revision;
    const operation = deriveQueue.then(async () => {
      if (requestedRevision !== revision || !ready()) throw new Error('epoch_room_locked');
      await work();
    });
    deriveQueue = operation.catch(() => undefined);
    return operation;
  }
  return {
    service,
    scopeFor,
    start(): void {
      if (started) return;
      started = true;
      unsubscribeState = environment.subscribe(refresh);
      refresh();
    },
    stop(): void {
      started = false;
      unsubscribeState?.();
      unsubscribeState = null;
      unsubscribeLiveness?.();
      unsubscribeLiveness = null;
      invalidate();
    },
    /** Call before backgrounding, room/vault shutdown, or an explicit lock. */
    beforeLock(): void {
      revision += 1;
      service.flushAll();
    },
    setAccountSecretProvider(next: EpochAccountSecretProvider): void {
      invalidate();
      provider = next;
    },
    setup(
      scope: EpochRoomScope,
      password: string,
      confirmation: string,
      secretVersion: number,
    ): Promise<void> {
      return withDerivationSlot(() => service.setup(scope, password, confirmation, secretVersion));
    },
    unlock(scope: EpochRoomScope, password: string): Promise<void> {
      return withDerivationSlot(() => service.unlock(scope, password));
    },
    deleteRoom,
    retryPendingDeletions,
    hasAccountSecretProvider(): boolean {
      return provider !== undefined;
    },
  };
}
export type EpochRoomRuntime = ReturnType<typeof createEpochRoomRuntime>;
