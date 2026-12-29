import { bytesToHex } from '@noble/hashes/utils.js';

import { deriveRoomKey } from '@/crypto/secret-epoch';

it('matches independent Node/OpenSSL Argon2id 64MiB/t3/p1 + HMAC-SHA256 extract vector', async () => {
  const authorKey = new Uint8Array(32).fill(1);
  const accountSecret = new Uint8Array(32).fill(2);
  const key = await deriveRoomKey({
    roomId: 'room-1',
    authorId: 'bob',
    password: ' pass 한글 ',
    passwordSalt: new Uint8Array(16).fill(3),
    authorKey,
    accountSecret,
  });
  try {
    // OpenSSL argon2Sync + createHmac reference; spaces and UTF-8 preserved.
    expect(bytesToHex(key)).toBe(
      '4d951db35e01a81507bd568fd7b2b0f2908cfdcab7d53a5ecd3da619c7d1066c',
    );
    expect(authorKey).toEqual(new Uint8Array(32).fill(1));
    expect(accountSecret).toEqual(new Uint8Array(32).fill(2));
  } finally {
    key.fill(0);
    authorKey.fill(0);
    accountSecret.fill(0);
  }
}, 60000);
