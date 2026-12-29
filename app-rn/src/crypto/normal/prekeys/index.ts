/**
 * `crypto/normal/prekeys` · 진입점.
 *
 * Prekey 생명주기 · rotation · batch generation · server API 계약 · store 추상.
 * PROTOCOL_SPEC § 4 · § 13.1.
 */

export {
  SIGNED_PREKEY_ROTATION_MS,
  SIGNED_PREKEY_MAX_AGE_MS,
  ONE_TIME_PREKEY_BATCH_SIZE,
  ONE_TIME_PREKEY_REFILL_THRESHOLD,
  generateSignedPrekey,
  generateOneTimePrekeyBatch,
  shouldRotateSignedPrekey,
  shouldReplenishOneTimePrekeys,
  zeroizeSignedPrekey,
  zeroizeOneTimePrekey,
} from './prekeys';
export type { SignedPrekey, OneTimePrekey, PrekeyInventory } from './prekeys';

export { InMemoryPrekeyStore } from './prekey-store';
export type { PrekeyStore } from './prekey-store';

export {
  SqlcipherPrekeyStore,
  PREKEY_DB_NAME,
  openSqlcipherPrekeyStoreWithSelfHeal,
  sqlcipherPrekeyStoreIfEncrypted,
  deletePrekeyDatabase,
} from './sqlcipher-prekey-store';

export {
  bytesToBase64,
  base64ToBytes,
  buildPrekeyUploadRequest,
  buildPrekeyReplenishRequest,
  parsePrekeyBundleResponse,
  encodeSignedPrekey,
  encodeOneTimePrekey,
} from './server-api';
export type {
  PrekeyUploadRequest,
  PrekeyUploadResponse,
  PrekeyBundleResponse,
  PrekeyReplenishRequest,
  PrekeyReplenishResponse,
  PrekeyInventoryResponse,
  DecodedPrekeyBundle,
} from './server-api';
