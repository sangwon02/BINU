import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from '@noble/ciphers/utils.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';

import { deriveMessageKey } from '@/crypto/sender-key-ratchet';

// Signal Sender Keys HKDF chain 골든 벡터 · 정상 그룹 + P2-E 비밀 그룹 공통.
// 이전엔 secret-group-vectors.json 에서 로드했지만 그 fixture 는 legacy
// MLS-lite (GKEK+K_S) 크립토 폐기 시 함께 삭제됨 · sender-key-ratchet 만
// 남기고 inline 화.
const v = {
  sender_key_hex: '1111111111111111111111111111111111111111111111111111111111111111',
  info_prefix_utf8: 'binu-msg-',
  cases: [
    {
      counter: 0,
      counter_be8_hex: '0000000000000000',
      info_hex: '62696e752d6d73672d0000000000000000',
    },
    {
      counter: 1,
      counter_be8_hex: '0000000000000001',
      info_hex: '62696e752d6d73672d0000000000000001',
    },
    {
      counter: 42,
      counter_be8_hex: '000000000000002a',
      info_hex: '62696e752d6d73672d000000000000002a',
    },
    {
      counter: 256,
      counter_be8_hex: '0000000000000100',
      info_hex: '62696e752d6d73672d0000000000000100',
    },
    {
      counter: 4294967296,
      counter_be8_hex: '0000000100000000',
      info_hex: '62696e752d6d73672d0000000100000000',
    },
  ],
};
const senderKey = hexToBytes(v.sender_key_hex);
const infoPrefix = utf8ToBytes(v.info_prefix_utf8);

describe('sender-key-ratchet.deriveMessageKey — HKDF chain', () => {
  it('produces a 32-byte subkey', () => {
    const k = deriveMessageKey(senderKey, 0);
    expect(k.length).toBe(32);
  });

  it('is deterministic — same (K_S, counter) → same subkey', () => {
    const a = deriveMessageKey(senderKey, 42);
    const b = deriveMessageKey(senderKey, 42);
    expect(bytesToHex(a)).toBe(bytesToHex(b));
  });

  it('produces distinct subkeys for consecutive counters (chain evolution)', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 32; i++) {
      seen.add(bytesToHex(deriveMessageKey(senderKey, i)));
    }
    expect(seen.size).toBe(32);
  });

  it('produces distinct subkeys for different K_S at the same counter', () => {
    const otherKey = hexToBytes('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
    const a = deriveMessageKey(senderKey, 0);
    const b = deriveMessageKey(otherKey, 0);
    expect(bytesToHex(a)).not.toBe(bytesToHex(b));
  });
});

describe('sender-key-ratchet.deriveMessageKey — cross-check against direct HKDF', () => {
  it.each(v.cases)(
    'counter %o: matches HKDF(K_S, salt=32×0x00, info="binu-msg-"‖counter_be8, 32)',
    (c) => {
      const impl = deriveMessageKey(senderKey, c.counter);
      const info = concatBytes(infoPrefix, hexToBytes(c.counter_be8_hex));
      expect(bytesToHex(info)).toBe(c.info_hex);
      const expected = hkdf(sha256, senderKey, new Uint8Array(32), info, 32);
      expect(bytesToHex(impl)).toBe(bytesToHex(expected));
    },
  );
});

describe('sender-key-ratchet.deriveMessageKey — counter encoding edges', () => {
  it('accepts counter = 0', () => {
    expect(() => deriveMessageKey(senderKey, 0)).not.toThrow();
  });

  it('accepts counter > 2^32 (uses full 8-byte big-endian encoding)', () => {
    const k = deriveMessageKey(senderKey, 4294967296); // 2^32
    expect(k.length).toBe(32);
  });

  it('rejects negative counter', () => {
    expect(() => deriveMessageKey(senderKey, -1)).toThrow();
  });

  it('rejects non-integer counter', () => {
    expect(() => deriveMessageKey(senderKey, 1.5)).toThrow();
  });

  it('rejects counter beyond JS safe integer', () => {
    expect(() => deriveMessageKey(senderKey, Number.MAX_SAFE_INTEGER + 1)).toThrow();
  });

  it('rejects K_S that is not exactly 32 bytes', () => {
    expect(() => deriveMessageKey(new Uint8Array(16), 0)).toThrow();
  });
});
