import { randomBytes } from '@noble/ciphers/utils.js';

import { aesGcm, type SealedParts } from './aes-gcm';

/**
 * Chunked AES-256-GCM for LARGE secret-media files (video > inline cap).
 *
 * Why chunks: a multi-GB file can never sit in RAM whole (the inline
 * `encryptBytes` path needs plaintext + ciphertext + base64 simultaneously —
 * the exact freeze the KLMD envelope fixed at 20 MB, ×250). Here the sender
 * reads PLAIN_CHUNK_SIZE plaintext slices off disk, seals each one, and
 * appends to an encrypted temp file — RAM stays O(chunk).
 *
 * Wire format of the encrypted blob (uploaded to storage as-is):
 *
 *   sealed₀ ‖ sealed₁ ‖ … ‖ sealedₙ₋₁       sealedᵢ = GCM(fileKey, nonceᵢ, plainᵢ) ‖ tag16
 *
 * - fileKey: 32 random bytes, generated fresh PER FILE and carried only inside
 *   the E2E-encrypted `media_ref` message envelope — the server/storage never
 *   see it, so the blob is opaque ciphertext end to end.
 * - nonceᵢ: 12-byte big-endian chunk index. Deterministic nonces are safe
 *   because the key is single-use; binding the index into the nonce makes any
 *   chunk reorder/substitution fail authentication on decrypt.
 * - Framing needs no header: every sealed chunk is PLAIN_CHUNK_SIZE+16 bytes
 *   except the last; the receiver derives boundaries from the envelope's
 *   `size` (plaintext bytes) + `chunk_size`. Truncation is caught by the
 *   envelope's `chunk_count`.
 */

export const FILE_KEY_BYTES = 32;
export const GCM_TAG_BYTES = 16;
export const NONCE_BYTES = 12;
/**
 * Plaintext bytes per chunk (16 MiB) — sealed chunk is this + 16-byte tag.
 *
 * Bigger chunks = fewer loop iterations, so fewer JSI crossings (read/seal/write
 * each cross the native boundary), fewer event-loop yields, and fewer per-chunk
 * cipher allocations — all pure overhead that a large video pays hundreds of
 * times. RAM stays O(chunk): a chunk holds plaintext + ciphertext transiently
 * (~32 MiB peak), comfortably within budget even on low-end devices. Changing
 * this only affects NEW sends; the value is recorded in each media_ref envelope
 * and the receiver derives framing from THAT, so old blobs still decrypt.
 *
 * 대용량 평문 상한(2 GB)을 정하면서 이 값을 키울까 검토했지만 그대로 뒀다. 2 GB ÷
 * 16 MiB = 128청크뿐이라 반복 오버헤드는 이미 무시할 수준이고(청크당 고정비 1ms 미만),
 * 청크를 키우면 순간 RAM 이 그만큼 선형으로 올라 저사양 기기 OOM 위험만 커진다.
 * 실제 병목은 청크 수가 아니라 청크당 메모리 복사였고, 그건 detached seal 과
 * readFull 무복사 경로로 줄였다.
 */
export const PLAIN_CHUNK_SIZE = 16 * 1024 * 1024;

/** Fresh single-use 32-byte file key (CSPRNG). One file, one key — never reuse. */
export function generateFileKey(): Uint8Array {
  return randomBytes(FILE_KEY_BYTES);
}

/** 12-byte big-endian chunk-index nonce. Unique per (single-use key, index). */
export function chunkNonce(index: number): Uint8Array {
  if (!Number.isInteger(index) || index < 0 || index > 0xffffffff) {
    throw new RangeError(`chunk index out of range: ${index}`);
  }
  const nonce = new Uint8Array(NONCE_BYTES);
  nonce[8] = (index >>> 24) & 0xff;
  nonce[9] = (index >>> 16) & 0xff;
  nonce[10] = (index >>> 8) & 0xff;
  nonce[11] = index & 0xff;
  return nonce;
}

/** Seal one plaintext chunk → ciphertext‖tag16. */
export function encryptChunk(fileKey: Uint8Array, index: number, plain: Uint8Array): Uint8Array {
  return aesGcm.seal(fileKey, chunkNonce(index), plain);
}

/**
 * Seal one chunk WITHOUT concatenating ciphertext‖tag.
 *
 * 디스크에 쓸 때는 둘을 연달아 쓰기만 하면 되므로 붙일 필요가 없다. 붙이는 순간
 * 청크마다 16 MiB 버퍼를 새로 할당하고 통째로 복사하는데, 상한인 2 GB 파일이면 그
 * 복사만 2 GB — 순수 낭비다. 바이트 배열(wire format)은 완전히 동일하다.
 */
export function encryptChunkDetached(
  fileKey: Uint8Array,
  index: number,
  plain: Uint8Array,
): SealedParts {
  return aesGcm.sealDetached(fileKey, chunkNonce(index), plain);
}

/** Open one sealed chunk, or null on any failure (tamper, reorder, wrong key). */
export function decryptChunk(
  fileKey: Uint8Array,
  index: number,
  sealed: Uint8Array,
): Uint8Array | null {
  try {
    return aesGcm.open(fileKey, chunkNonce(index), sealed);
  } catch {
    return null;
  }
}

/** Number of chunks a plaintext of `plainSize` bytes splits into (≥1-byte files). */
export function chunkCount(plainSize: number, plainChunkSize: number = PLAIN_CHUNK_SIZE): number {
  if (plainSize <= 0) return 0;
  return Math.ceil(plainSize / plainChunkSize);
}

/** Total encrypted blob size for a plaintext of `plainSize` bytes. */
export function encryptedSize(
  plainSize: number,
  plainChunkSize: number = PLAIN_CHUNK_SIZE,
): number {
  return plainSize + GCM_TAG_BYTES * chunkCount(plainSize, plainChunkSize);
}

/** Plaintext length of chunk `index` (the last chunk is usually short). */
export function plainSizeOfChunk(
  index: number,
  plainSize: number,
  plainChunkSize: number = PLAIN_CHUNK_SIZE,
): number {
  const count = chunkCount(plainSize, plainChunkSize);
  if (index < 0 || index >= count) return 0;
  if (index < count - 1) return plainChunkSize;
  return plainSize - plainChunkSize * (count - 1);
}

/** Sealed (on-wire) length of chunk `index`: plaintext length + tag. */
export function sealedSizeOfChunk(
  index: number,
  plainSize: number,
  plainChunkSize: number = PLAIN_CHUNK_SIZE,
): number {
  const plain = plainSizeOfChunk(index, plainSize, plainChunkSize);
  return plain === 0 ? 0 : plain + GCM_TAG_BYTES;
}
