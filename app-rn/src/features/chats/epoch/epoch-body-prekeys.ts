import { bytesToHex } from '@noble/hashes/utils.js';
import { z } from 'zod';

import { fromBase64, toBase64 } from '@/crypto/encoding';
import type { IdentityKeyProvider } from '@/crypto/normal/identity';
import {
  ONE_TIME_PREKEY_BATCH_SIZE,
  ONE_TIME_PREKEY_REFILL_THRESHOLD,
  SIGNED_PREKEY_MAX_AGE_MS,
  SIGNED_PREKEY_ROTATION_MS,
} from '@/crypto/normal/prekeys/prekeys';
import {
  ed25519Verify,
  x25519GenerateKeyPair,
  x25519PubFromPriv,
} from '@/crypto/normal/primitives';
import type { PreKeyBundle } from '@/crypto/normal/x3dh';
import { validateHeader, type PersonalMessageHeader } from '@/crypto/secret-epoch';
import { validateIdentifier } from '@/crypto/secret-epoch/encoding';

import { EpochBodySignalAdapter, type EpochRespondMaterial } from './epoch-body-signal';
import { registerEpochLifecycle } from './epoch-lifecycle';
import type { EpochMessageDatabase, EpochTransaction } from './epoch-message-store';
import type { EpochBodySignal } from './epoch-messages';
import {
  epochPrekeyApi,
  epochPrekeyUploadSchema,
  type EpochPrekeyApi,
  type EpochPrekeyUpload,
  type EpochPrekeyReset,
} from './epoch-prekey-api';

export interface EpochBodyPrekeysOptions {
  userId: string;
  database: EpochMessageDatabase;
  identityProvider: IdentityKeyProvider;
  identityLookup(peerId: string): Promise<Uint8Array | null>;
  /** Must become false when this account's vault/module/view lifecycle is locked. */
  isReady(): boolean;
  now(): number;
  api?: EpochPrekeyApi;
  recovery?: {
    pending(): Promise<EpochPrekeyReset | null>;
    complete(resetId: string): Promise<void>;
  };
}

const PROFILE = 'binu-chat-epoch-v1' as const;
const MAX_ID = 0xffffffff;
const MAX_RETAINED_OPKS = 10_000;
const PEER_CLOCK_SKEW_MS = 5 * 60 * 1000;
const idSchema = z.number().int().min(1).max(MAX_ID);
const timestampSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
function encoded(length: number) {
  return z.string().refine((value) => {
    try {
      const bytes = fromBase64(value);
      const valid = bytes.length === length && toBase64(bytes) === value;
      bytes.fill(0);
      return valid;
    } catch {
      return false;
    }
  });
}
const signedSchema = z
  .object({
    id: idSchema,
    publicKey: encoded(32),
    privateKey: encoded(32),
    signature: encoded(64),
    timestamp: timestampSchema,
  })
  .strict();
const oneTimeSchema = z
  .object({
    id: idSchema,
    signedId: idSchema,
    publicKey: encoded(32),
    privateKey: encoded(32),
  })
  .strict();
const metadataSchema = z
  .object({
    profile: z.literal(PROFILE),
    identity: encoded(32),
    currentSignedId: idSchema,
    nextId: z
      .number()
      .int()
      .min(1)
      .max(MAX_ID + 1),
    pending: epochPrekeyUploadSchema.nullable(),
  })
  .strict();

function parse<T>(schema: z.ZodType<T>, raw: string): T {
  try {
    return schema.parse(JSON.parse(raw));
  } catch {
    // Never put persisted private-key strings into error messages.
    throw new Error('epoch_prekeys_corrupt_record');
  }
}

/** Body prekeys live only in the same SQLCipher database as body ratchets/messages.
 * Uploads contain public keys only and are persisted before the first network attempt.
 * No legacy store, pop cache, timer, or Signal control-session storage is used here. */
export function createEpochBodyPrekeys(options: EpochBodyPrekeysOptions) {
  validateIdentifier(options.userId);
  const api = options.api ?? epochPrekeyApi;
  const prefix = `epoch-body-prekeys:${JSON.stringify([PROFILE, options.userId])}:`;
  const metaKey = `${prefix}meta`;
  const signedKey = (id: number) => `${prefix}signed:${id}`;
  const oneTimeKey = (id: number) => `${prefix}one-time:${id}`;
  const consumedKey = (id: number) => `${prefix}pending-consumed:${id}`;
  let revision = 0;
  let closed = false;
  let queue: Promise<unknown> = Promise.resolve();

  function guard(serial: number): void {
    if (closed || serial !== revision || !options.isReady())
      throw new Error('epoch_prekeys_locked');
  }
  async function identity(serial: number): Promise<string> {
    guard(serial);
    const own = await options.identityProvider.identityPub();
    guard(serial);
    if (own.length !== 32) throw new Error('epoch_prekeys_identity_required');
    return toBase64(own);
  }
  async function metadata(tx: EpochTransaction, own: string) {
    const raw = await tx.get(metaKey);
    if (raw === null) return null;
    const record = parse(metadataSchema, raw);
    if (record.identity !== own) throw new Error('epoch_prekeys_identity_changed');
    if (record.nextId <= record.currentSignedId) throw new Error('epoch_prekeys_corrupt_record');
    if (record.pending && record.pending.identity_pub_base64 !== own)
      throw new Error('epoch_prekeys_corrupt_record');
    return record;
  }
  async function signed(tx: EpochTransaction, id: number) {
    const raw = await tx.get(signedKey(id));
    if (raw === null) throw new Error('epoch_prekeys_signed_key_missing');
    const record = parse(signedSchema, raw);
    if (record.id !== id) throw new Error('epoch_prekeys_corrupt_record');
    return record;
  }
  function privateCopy(privateKey: string, publicKey: string): Uint8Array {
    const copy = fromBase64(privateKey);
    if (toBase64(x25519PubFromPriv(copy)) !== publicKey) {
      copy.fill(0);
      throw new Error('epoch_prekeys_keypair_mismatch');
    }
    return copy;
  }
  async function expire(tx: EpochTransaction, now: number, currentId: number): Promise<void> {
    const expired = new Set<number>();
    for (const { key, value } of await tx.list(`${prefix}signed:`)) {
      const record = parse(signedSchema, value);
      if (key !== signedKey(record.id)) throw new Error('epoch_prekeys_corrupt_record');
      if (record.id !== currentId && now - record.timestamp >= SIGNED_PREKEY_MAX_AGE_MS) {
        expired.add(record.id);
        await tx.remove(key);
      }
    }
    for (const { key, value } of await tx.list(`${prefix}one-time:`)) {
      const record = parse(oneTimeSchema, value);
      if (key !== oneTimeKey(record.id)) throw new Error('epoch_prekeys_corrupt_record');
      if (expired.has(record.signedId)) await tx.remove(key);
    }
  }

  async function publish(own: string, pending: EpochPrekeyUpload, serial: number): Promise<void> {
    guard(serial);
    await options.database.transaction(async (tx) => {
      const record = await metadata(tx, own);
      if (!record || JSON.stringify(record.pending) !== JSON.stringify(pending))
        throw new Error('epoch_prekeys_pending_changed');
      const spk = await signed(tx, record.currentSignedId);
      const pub = pending.signed_prekey;
      if (
        pub.key_id !== spk.id ||
        pub.public_key_base64 !== spk.publicKey ||
        pub.signature_base64 !== spk.signature ||
        pub.timestamp_ms !== spk.timestamp
      )
        throw new Error('epoch_prekeys_pending_mismatch');
      privateCopy(spk.privateKey, spk.publicKey).fill(0);
      const input = new Uint8Array(33);
      input[0] = 0x05;
      input.set(fromBase64(spk.publicKey), 1);
      if (!ed25519Verify(fromBase64(own), input, fromBase64(spk.signature)))
        throw new Error('epoch_prekeys_signature_invalid');
      for (const publicKey of pending.one_time_prekeys) {
        const raw = await tx.get(oneTimeKey(publicKey.key_id));
        if (raw === null) {
          // An acknowledged-to-server upload can already have produced a message
          // while the uploader still awaits its HTTP response. This marker is
          // committed with that receive and contains no private key.
          if ((await tx.get(consumedKey(publicKey.key_id))) !== publicKey.public_key_base64)
            throw new Error('epoch_prekeys_one_time_key_missing');
          continue;
        }
        const opk = parse(oneTimeSchema, raw);
        if (
          opk.id !== publicKey.key_id ||
          opk.signedId !== spk.id ||
          opk.publicKey !== publicKey.public_key_base64
        )
          throw new Error('epoch_prekeys_pending_mismatch');
        privateCopy(opk.privateKey, opk.publicKey).fill(0);
      }
      guard(serial);
    });
    guard(serial);
    const response = await api.upload(pending);
    guard(serial);
    if (
      response.user_id !== options.userId ||
      response.identity_pub_base64 !== own ||
      response.signed_prekey_id !== pending.signed_prekey.key_id
    )
      throw new Error('epoch_prekeys_upload_mismatch');
    await options.database.transaction(async (tx) => {
      const record = await metadata(tx, own);
      if (!record || JSON.stringify(record.pending) !== JSON.stringify(pending))
        throw new Error('epoch_prekeys_pending_changed');
      guard(serial);
      await tx.set(metaKey, JSON.stringify({ ...record, pending: null }));
      for (const opk of pending.one_time_prekeys) await tx.remove(consumedKey(opk.key_id));
      guard(serial);
    });
  }

  async function synchronizeOnce(serial: number): Promise<void> {
    const own = await identity(serial);
    const recovery = await options.recovery?.pending();
    guard(serial);
    if (recovery) {
      if (!api.reset) throw new Error('epoch_prekeys_reset_unsupported');
      const result = await api.reset(recovery);
      guard(serial);
      if (
        result.user_id !== options.userId ||
        result.identity_pub_base64 !== own ||
        result.signed_prekey_id !== null ||
        !result.next_key_id
      )
        throw new Error('epoch_prekeys_reset_mismatch');
      await options.database.transaction(async (tx) => {
        for (const { key } of await tx.list(prefix)) await tx.remove(key);
        guard(serial);
      });
      await options.recovery?.complete(recovery.reset_id);
      guard(serial);
    }
    const before = await options.database.transaction((tx) => metadata(tx, own));
    guard(serial);
    if (before?.pending) await publish(own, before.pending, serial);
    const inventory = await api.inventory();
    guard(serial);
    if (inventory.user_id !== options.userId || inventory.identity_pub_base64 !== own)
      throw new Error('epoch_prekeys_inventory_mismatch');
    const now = timestampSchema.parse(options.now());
    const pending = await options.database.transaction(async (tx) => {
      let record = await metadata(tx, own);
      if (record?.pending) return record.pending;
      if (record === null) {
        if (inventory.signed_prekey_id !== null || (await tx.list(prefix)).length > 0)
          throw new Error('epoch_prekeys_local_store_missing');
      } else if (inventory.signed_prekey_id !== record.currentSignedId) {
        throw new Error('epoch_prekeys_server_state_mismatch');
      }
      let current = record ? await signed(tx, record.currentSignedId) : null;
      if (current && now < current.timestamp) throw new Error('epoch_prekeys_clock_rollback');
      const rotate = current === null || now - current.timestamp >= SIGNED_PREKEY_ROTATION_MS;
      if (record) await expire(tx, now, rotate ? 0 : record.currentSignedId);
      if (!rotate && inventory.one_time_count >= ONE_TIME_PREKEY_REFILL_THRESHOLD) return null;
      const retained = await tx.list(`${prefix}one-time:`);
      if (retained.length + ONE_TIME_PREKEY_BATCH_SIZE > MAX_RETAINED_OPKS)
        throw new Error('epoch_prekeys_retention_limit');
      let nextId = record?.nextId ?? inventory.next_key_id ?? 1;
      const count = ONE_TIME_PREKEY_BATCH_SIZE + (rotate ? 1 : 0);
      if (nextId + count - 1 > MAX_ID) throw new Error('epoch_prekeys_id_exhausted');
      if (rotate) {
        if ((await tx.get(signedKey(nextId))) !== null) throw new Error('epoch_prekeys_id_reused');
        const pair = x25519GenerateKeyPair();
        try {
          const input = new Uint8Array(33);
          input[0] = 0x05;
          input.set(pair.pub, 1);
          const signature = await options.identityProvider.sign(input);
          guard(serial);
          if (signature.length !== 64 || !ed25519Verify(fromBase64(own), input, signature))
            throw new Error('epoch_prekeys_signature_invalid');
          current = {
            id: nextId++,
            publicKey: toBase64(pair.pub),
            privateKey: toBase64(pair.priv),
            signature: toBase64(signature),
            timestamp: now,
          };
          await tx.set(signedKey(current.id), JSON.stringify(current));
        } finally {
          pair.priv.fill(0);
        }
      }
      if (!current) throw new Error('epoch_prekeys_signed_key_missing');
      const upload: EpochPrekeyUpload = {
        profile: PROFILE,
        identity_pub_base64: own,
        signed_prekey: {
          key_id: current.id,
          public_key_base64: current.publicKey,
          signature_base64: current.signature,
          timestamp_ms: current.timestamp,
        },
        one_time_prekeys: [],
      };
      for (let i = 0; i < ONE_TIME_PREKEY_BATCH_SIZE; i++) {
        const pair = x25519GenerateKeyPair();
        try {
          const id = nextId++;
          if ((await tx.get(oneTimeKey(id))) !== null) throw new Error('epoch_prekeys_id_reused');
          await tx.set(
            oneTimeKey(id),
            JSON.stringify({
              id,
              signedId: current.id,
              publicKey: toBase64(pair.pub),
              privateKey: toBase64(pair.priv),
            }),
          );
          upload.one_time_prekeys.push({ key_id: id, public_key_base64: toBase64(pair.pub) });
        } finally {
          pair.priv.fill(0);
        }
      }
      record = {
        profile: PROFILE,
        identity: own,
        currentSignedId: current.id,
        nextId,
        pending: upload,
      };
      guard(serial);
      await tx.set(metaKey, JSON.stringify(record));
      guard(serial);
      return upload;
    });
    if (pending) await publish(own, pending, serial);
  }

  async function fetchBundle(header: PersonalMessageHeader): Promise<PreKeyBundle> {
    const serial = revision;
    guard(serial);
    validateHeader(header);
    if (header.authorId !== options.userId) throw new Error('epoch_prekeys_party_mismatch');
    const trusted = await options.identityLookup(header.recipientId);
    guard(serial);
    if (trusted === null || trusted.length !== 32)
      throw new Error('epoch_prekeys_trusted_identity_required');
    const bundle = await api.claim(header.recipientId, {
      profile: PROFILE,
      identity_pub_base64: toBase64(trusted),
      request_id: bytesToHex(header.deliveryId),
      room_id: header.roomId,
    });
    guard(serial);
    if (
      bundle.identity_pub_base64 !== toBase64(trusted) ||
      bundle.user_id !== header.recipientId ||
      bundle.room_id !== header.roomId ||
      bundle.request_id !== bytesToHex(header.deliveryId)
    )
      throw new Error('epoch_prekeys_bundle_mismatch');
    const spk = bundle.signed_prekey;
    const now = timestampSchema.parse(options.now());
    if (
      spk.timestamp_ms > now + PEER_CLOCK_SKEW_MS ||
      now - spk.timestamp_ms >= SIGNED_PREKEY_MAX_AGE_MS
    )
      throw new Error('epoch_prekeys_bundle_expired');
    return {
      userId: bundle.user_id,
      identityPub: trusted,
      signedPrekeyPub: fromBase64(spk.public_key_base64),
      signedPrekeySignature: fromBase64(spk.signature_base64),
      signedPrekeyTimestamp: spk.timestamp_ms,
      oneTimePrekeyId: bundle.one_time_prekey.key_id,
      oneTimePrekeyPub: fromBase64(bundle.one_time_prekey.public_key_base64),
    };
  }

  async function loadRespondMaterial(
    tx: EpochTransaction,
    header: PersonalMessageHeader,
    oneTimePrekeyId: number | null,
  ): Promise<EpochRespondMaterial> {
    const serial = revision;
    guard(serial);
    validateHeader(header);
    if (header.recipientId !== options.userId) throw new Error('epoch_prekeys_party_mismatch');
    // The existing Signal wire carries OPK ID but no SPK ID. Requiring an OPK lets
    // its durable signedId select the correct retained SPK after rotation.
    if (oneTimePrekeyId === null || !idSchema.safeParse(oneTimePrekeyId).success)
      throw new Error('epoch_prekeys_one_time_key_required');
    const own = await identity(serial);
    const meta = await metadata(tx, own);
    if (!meta) throw new Error('epoch_prekeys_local_store_missing');
    const raw = await tx.get(oneTimeKey(oneTimePrekeyId));
    if (raw === null) throw new Error('epoch_prekeys_one_time_key_missing');
    const opk = parse(oneTimeSchema, raw);
    if (opk.id !== oneTimePrekeyId) throw new Error('epoch_prekeys_corrupt_record');
    const spk = await signed(tx, opk.signedId);
    const now = timestampSchema.parse(options.now());
    if (now < spk.timestamp || now - spk.timestamp >= SIGNED_PREKEY_MAX_AGE_MS)
      throw new Error('epoch_prekeys_signed_key_expired');
    let signedPrivate: Uint8Array | undefined;
    let oneTimePrivate: Uint8Array | undefined;
    try {
      signedPrivate = privateCopy(spk.privateKey, spk.publicKey);
      oneTimePrivate = privateCopy(opk.privateKey, opk.publicKey);
      await tx.remove(oneTimeKey(opk.id));
      if (meta.pending?.one_time_prekeys.some((key) => key.key_id === opk.id))
        await tx.set(consumedKey(opk.id), opk.publicKey);
      guard(serial);
      return {
        identityPub: fromBase64(own),
        signedPrekeyPriv: signedPrivate,
        signedPrekeyPub: fromBase64(spk.publicKey),
        oneTimePrekeyPriv: oneTimePrivate,
      };
    } catch (error) {
      signedPrivate?.fill(0);
      oneTimePrivate?.fill(0);
      throw error;
    }
  }

  const adapter = new EpochBodySignalAdapter({
    userId: options.userId,
    identityProvider: options.identityProvider,
    identityLookup: options.identityLookup,
    fetchBundle,
    loadRespondMaterial,
    now: options.now,
  });
  const signal: EpochBodySignal = {
    encrypt: async (tx, header, body) => {
      const serial = revision;
      guard(serial);
      const result = await adapter.encrypt(tx, header, body);
      try {
        guard(serial);
        return result;
      } catch (error) {
        result.fill(0);
        throw error;
      }
    },
    decrypt: async (tx, header, wire) => {
      const serial = revision;
      guard(serial);
      const result = await adapter.decrypt(tx, header, wire);
      try {
        guard(serial);
        return result;
      } catch (error) {
        result.fill(0);
        throw error;
      }
    },
  };
  const unregister = registerEpochLifecycle({
    lockAll: () => {
      revision++;
    },
    revoke: () => {
      revision++;
    },
  });
  return {
    signal,
    fetchBundle,
    loadRespondMaterial,
    synchronize(): Promise<void> {
      const serial = revision;
      const result = queue.then(() => synchronizeOnce(serial));
      queue = result.catch(() => undefined);
      return result;
    },
    /** Call with room/vault lock to invalidate every in-flight publication/claim. */
    lock(): void {
      revision++;
    },
    close(): void {
      closed = true;
      unregister();
    },
  };
}
