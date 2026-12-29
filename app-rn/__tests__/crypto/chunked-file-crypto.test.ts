import { hexToBytes } from '@noble/ciphers/utils.js';

import {
  chunkCount,
  chunkNonce,
  decryptChunk,
  encryptChunk,
  encryptedSize,
  FILE_KEY_BYTES,
  GCM_TAG_BYTES,
  generateFileKey,
  PLAIN_CHUNK_SIZE,
  plainSizeOfChunk,
  sealedSizeOfChunk,
} from '@/crypto/chunked-file-crypto';

import vectors from './chunked-file-vectors.json';

const fileKey = hexToBytes(vectors.key_hex);

/**
 * Chunked file crypto: per-chunk AES-256-GCM with nonce = 12-byte BE chunk
 * index over a single-use random file key. Golden vectors generated
 * independently (Node builtin crypto == @noble), same parity discipline as
 * message-crypto vectors.
 */
describe('chunked-file-crypto golden vectors (byte parity)', () => {
  vectors.cases.forEach((c) => {
    it(`encryptChunk → fixed wire bytes: ${c.name}`, () => {
      expect(encryptChunk(fileKey, c.index, hexToBytes(c.plain_hex))).toEqual(
        hexToBytes(c.sealed_hex),
      );
    });

    it(`decryptChunk → original plaintext: ${c.name}`, () => {
      expect(decryptChunk(fileKey, c.index, hexToBytes(c.sealed_hex))).toEqual(
        hexToBytes(c.plain_hex),
      );
    });
  });
});

describe('chunkNonce', () => {
  it('is 12 bytes, big-endian index in the tail', () => {
    expect(chunkNonce(0)).toEqual(new Uint8Array(12));
    const n = chunkNonce(0x01020304);
    expect(Array.from(n)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 1, 2, 3, 4]);
  });

  it('rejects negative, fractional, and >32-bit indices', () => {
    expect(() => chunkNonce(-1)).toThrow(RangeError);
    expect(() => chunkNonce(1.5)).toThrow(RangeError);
    expect(() => chunkNonce(0x100000000)).toThrow(RangeError);
  });
});

describe('tamper / reorder / wrong-key rejection', () => {
  const plain = new TextEncoder().encode('chunk payload');

  it('flipping one ciphertext bit fails authentication → null', () => {
    const sealed = encryptChunk(fileKey, 7, plain);
    sealed[0] ^= 0x01;
    expect(decryptChunk(fileKey, 7, sealed)).toBeNull();
  });

  it('flipping one tag bit fails authentication → null', () => {
    const sealed = encryptChunk(fileKey, 7, plain);
    sealed[sealed.length - 1] ^= 0x80;
    expect(decryptChunk(fileKey, 7, sealed)).toBeNull();
  });

  it('a chunk decrypted at the wrong index (reorder attack) → null', () => {
    const sealed = encryptChunk(fileKey, 3, plain);
    expect(decryptChunk(fileKey, 4, sealed)).toBeNull();
    expect(decryptChunk(fileKey, 3, sealed)).toEqual(plain);
  });

  it('the wrong file key → null', () => {
    const sealed = encryptChunk(fileKey, 0, plain);
    expect(decryptChunk(generateFileKey(), 0, sealed)).toBeNull();
  });

  it('a truncated sealed chunk → null', () => {
    const sealed = encryptChunk(fileKey, 0, plain);
    expect(decryptChunk(fileKey, 0, sealed.slice(0, sealed.length - 1))).toBeNull();
  });
});

describe('generateFileKey', () => {
  it('returns 32 CSPRNG bytes, fresh per call', () => {
    const a = generateFileKey();
    const b = generateFileKey();
    expect(a).toHaveLength(FILE_KEY_BYTES);
    expect(b).toHaveLength(FILE_KEY_BYTES);
    expect(a).not.toEqual(b);
  });
});

describe('framing math (chunkCount / sizes)', () => {
  it('splits exactly-full and ragged files correctly', () => {
    expect(chunkCount(0)).toBe(0);
    expect(chunkCount(1)).toBe(1);
    expect(chunkCount(PLAIN_CHUNK_SIZE)).toBe(1);
    expect(chunkCount(PLAIN_CHUNK_SIZE + 1)).toBe(2);
    expect(chunkCount(3 * PLAIN_CHUNK_SIZE)).toBe(3);
  });

  it('encryptedSize adds one tag per chunk', () => {
    expect(encryptedSize(0)).toBe(0);
    expect(encryptedSize(1)).toBe(1 + GCM_TAG_BYTES);
    expect(encryptedSize(PLAIN_CHUNK_SIZE)).toBe(PLAIN_CHUNK_SIZE + GCM_TAG_BYTES);
    expect(encryptedSize(PLAIN_CHUNK_SIZE + 1)).toBe(PLAIN_CHUNK_SIZE + 1 + 2 * GCM_TAG_BYTES);
  });

  it('plainSizeOfChunk / sealedSizeOfChunk cover the whole file, no more', () => {
    const size = 2 * PLAIN_CHUNK_SIZE + 5;
    expect(plainSizeOfChunk(0, size)).toBe(PLAIN_CHUNK_SIZE);
    expect(plainSizeOfChunk(1, size)).toBe(PLAIN_CHUNK_SIZE);
    expect(plainSizeOfChunk(2, size)).toBe(5);
    expect(plainSizeOfChunk(3, size)).toBe(0); // past the end
    expect(sealedSizeOfChunk(2, size)).toBe(5 + GCM_TAG_BYTES);
    expect(sealedSizeOfChunk(3, size)).toBe(0);
    // Sum of per-chunk sealed sizes equals the blob size the server verifies.
    const total =
      sealedSizeOfChunk(0, size) + sealedSizeOfChunk(1, size) + sealedSizeOfChunk(2, size);
    expect(total).toBe(encryptedSize(size));
  });

  it('framing math holds with a custom (test-sized) chunk size', () => {
    const cs = 1024;
    expect(chunkCount(2048, cs)).toBe(2);
    expect(plainSizeOfChunk(1, 2048, cs)).toBe(1024);
    expect(encryptedSize(2049, cs)).toBe(2049 + 3 * GCM_TAG_BYTES);
  });
});

describe('multi-chunk round-trip (small chunk size)', () => {
  it('splits, seals, reassembles a 100KB file at 32KB chunks byte-for-byte', () => {
    const cs = 32 * 1024;
    const size = 100 * 1024;
    const plain = new Uint8Array(size);
    for (let i = 0; i < size; i += 1) plain[i] = (i * 31 + 7) & 0xff;
    const key = generateFileKey();

    const sealedParts: Uint8Array[] = [];
    for (let i = 0; i < chunkCount(size, cs); i += 1) {
      const start = i * cs;
      sealedParts.push(
        encryptChunk(key, i, plain.slice(start, start + plainSizeOfChunk(i, size, cs))),
      );
    }
    const blobSize = sealedParts.reduce((acc, p) => acc + p.length, 0);
    expect(blobSize).toBe(encryptedSize(size, cs));

    const out = new Uint8Array(size);
    let cursor = 0;
    sealedParts.forEach((sealed, i) => {
      const opened = decryptChunk(key, i, sealed);
      expect(opened).not.toBeNull();
      out.set(opened as Uint8Array, cursor);
      cursor += (opened as Uint8Array).length;
    });
    expect(out).toEqual(plain);
  });
});
