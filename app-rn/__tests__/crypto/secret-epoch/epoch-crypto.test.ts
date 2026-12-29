import { createDecipheriv } from 'node:crypto';

import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';

import {
  createPasswordCheck,
  decodeInnerBody,
  decryptLocal,
  decryptWire,
  deriveContext,
  deriveEpochKey,
  deriveMessageKey,
  encodeInnerBody,
  encryptLocal,
  encryptWire,
  EPOCH_PROFILE,
  epochAt,
  localAad,
  parseWire,
  type PersonalMessageHeader,
  verifyPasswordCheck,
  wireAad,
} from '@/crypto/secret-epoch';

const roomKey = Uint8Array.from({ length: 32 }, (_, i) => i);
const header: PersonalMessageHeader = {
  profile: EPOCH_PROFILE,
  scope: 1,
  transportKind: 1,
  roomId: 'room-1',
  authorId: 'bob',
  recipientId: 'alice',
  secretVersion: 7,
  membershipEpoch: 0n,
  epochId: 5700000n,
  sentAtMs: 1710000000000n,
  messageId: Uint8Array.from({ length: 16 }, (_, i) => i),
  deliveryId: new Uint8Array(16).fill(9),
};
const key = () => deriveMessageKey(deriveEpochKey(roomKey, header), header, header.messageId);

describe('personal epoch cryptography', () => {
  it('matches independent Python hashlib/hmac canonical encoding and HKDF vectors', () => {
    expect(bytesToHex(deriveContext('room-1', 'bob'))).toBe(
      '7154c7d65c49109adeb803d641792892d589a9c2f9c82e286d714b8a4fe57c94',
    );
    expect(bytesToHex(deriveEpochKey(roomKey, header))).toBe(
      'f2cf170ca825acc7e7a18b1efb99829feb7187461bb830cbc95197e5e30f3733',
    );
    expect(bytesToHex(key())).toBe(
      'ce9fb377e44e3cd413cbb399fcfef95d3a355b90c2f5b36e00fb10c773bd65b2',
    );
  });

  it('separates recipient, room, author, epoch and secret version', () => {
    const baseline = deriveEpochKey(roomKey, header);
    for (const change of [
      { recipientId: 'bob' },
      { roomId: 'room-2' },
      { authorId: 'carol' },
      { epochId: 5700001n },
      { secretVersion: 8 },
    ]) {
      expect(deriveEpochKey(roomKey, { ...header, ...change })).not.toEqual(baseline);
    }
    expect(deriveMessageKey(baseline, header, new Uint8Array(16))).not.toEqual(key());
  });

  it('keeps timestamps above JS safe-number precision exact and rejects mismatch', () => {
    const time = (1n << 63n) + 19n;
    const changed = { ...header, sentAtMs: time, epochId: epochAt(time) };
    const frame = encryptWire(key(), changed, new Uint8Array([1]));
    expect(parseWire(frame).header.sentAtMs).toBe(time);
    expect(() => encryptWire(key(), { ...changed, epochId: 1n }, new Uint8Array())).toThrow(
      'mismatch',
    );
    expect(() => epochAt(-1n)).toThrow();
    expect(() => epochAt(1n << 64n)).toThrow();
  });

  it('authenticates every wire byte and interoperates with Node AES-256-GCM', () => {
    const plaintext = utf8ToBytes('opaque Signal ciphertext');
    const frame = encryptWire(key(), header, plaintext);
    const parsed = parseWire(frame);
    const decipher = createDecipheriv('aes-256-gcm', key(), parsed.nonce);
    decipher.setAAD(wireAad(header));
    decipher.setAuthTag(parsed.ciphertext.slice(-16));
    expect(
      Buffer.concat([decipher.update(parsed.ciphertext.slice(0, -16)), decipher.final()]),
    ).toEqual(Buffer.from(plaintext));
    expect(decryptWire(key(), frame).plaintext).toEqual(plaintext);
    for (let i = 0; i < frame.length; i += 1) {
      const tampered = frame.slice();
      tampered[i] ^= 1;
      expect(() => decryptWire(key(), tampered)).toThrow();
    }
    expect(() => decryptWire(new Uint8Array(32), frame)).toThrow();
    expect(() => parseWire(frame.slice(0, 10))).toThrow();
  });

  it('reseals with a different nonce, preserving the original inner recipient in the author copy', () => {
    const inner = encodeInnerBody(header, utf8ToBytes('안녕'));
    const received = parseWire(encryptWire(key(), header, inner));
    const local = encryptLocal(key(), header, 'alice', inner, [received.nonce]);
    expect(local.nonce).not.toEqual(received.nonce);
    expect(decodeInnerBody(header, decryptLocal(key(), header, 'alice', local))).toEqual(
      utf8ToBytes('안녕'),
    );
    expect(() => decryptLocal(key(), header, 'bob', local)).toThrow();
    expect(() => decryptLocal(key(), header, 'alice', received)).toThrow();
    expect(() => decodeInnerBody({ ...header, recipientId: 'carol' }, inner)).toThrow('context');
    const ownContext = { ...header, recipientId: 'bob' };
    const ownKey = deriveMessageKey(
      deriveEpochKey(roomKey, ownContext),
      ownContext,
      header.messageId,
    );
    const own = encryptLocal(ownKey, header, 'bob', inner);
    expect(decodeInnerBody(header, decryptLocal(ownKey, header, 'bob', own))).toEqual(
      utf8ToBytes('안녕'),
    );
    expect(() => localAad(header, 'carol')).toThrow();
  });

  it('binds delivery ID in wire AAD while retaining the same message key for reissue', () => {
    const reissued = { ...header, deliveryId: new Uint8Array(16).fill(8) };
    expect(
      deriveMessageKey(deriveEpochKey(roomKey, reissued), reissued, reissued.messageId),
    ).toEqual(key());
    expect(wireAad(reissued)).not.toEqual(wireAad(header));
    expect(localAad(reissued, 'alice')).toEqual(localAad(header, 'alice'));
  });

  it('verifies password checks only with the same key, author, room and secret version', () => {
    const check = createPasswordCheck(roomKey, 'room-1', 'bob', 7);
    expect(verifyPasswordCheck(roomKey, 'room-1', 'bob', 7, check)).toBe(true);
    expect(verifyPasswordCheck(new Uint8Array(32), 'room-1', 'bob', 7, check)).toBe(false);
    expect(verifyPasswordCheck(roomKey, 'room-2', 'bob', 7, check)).toBe(false);
    expect(verifyPasswordCheck(roomKey, 'room-1', 'alice', 7, check)).toBe(false);
    expect(verifyPasswordCheck(roomKey, 'room-1', 'bob', 8, check)).toBe(false);
    expect(
      verifyPasswordCheck(roomKey, 'room-1', 'bob', 7, { ...check, nonce: new Uint8Array(11) }),
    ).toBe(false);
  });

  it('rejects unsupported profiles, group context and noncanonical identifiers', () => {
    expect(() => deriveContext('room\u0000', 'bob')).toThrow();
    expect(() => deriveContext('\ud800', 'bob')).toThrow();
    expect(() => deriveEpochKey(roomKey, { ...header, membershipEpoch: 1n })).toThrow();
    expect(() => deriveEpochKey(roomKey, { ...header, secretVersion: 0x100000000 })).toThrow();
    expect(() =>
      encryptWire(
        key(),
        { ...header, profile: 'old-profile' as typeof EPOCH_PROFILE },
        new Uint8Array(),
      ),
    ).toThrow();
  });
});
