import { gcm } from '@noble/ciphers/aes.js';
import { equalBytes } from '@noble/ciphers/utils.js';
import { argon2idAsync } from '@noble/hashes/argon2.js';
import { expand, extract } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { concatBytes, randomBytes, utf8ToBytes } from '@noble/hashes/utils.js';

import { fixed, integer, textField, u64, validateIdentifier } from './encoding';
import { type EpochContext, type SealedBytes, validateEpochContext } from './types';

export const ROOM_PASSWORD_KDF = Object.freeze({
  algorithm: 'argon2id',
  m: 65536,
  t: 3,
  p: 1,
  dkLen: 32,
  version: 0x13,
});
const CHECK_TEXT = utf8ToBytes('BINU/PASSWORD-OK/v4-room');

interface NativeArgon2Module {
  argon2(
    algorithm: string,
    params: {
      message: Uint8Array;
      nonce: Uint8Array;
      parallelism: number;
      tagLength: number;
      memory: number;
      passes: number;
      version: number;
    },
    callback: (error: Error | null, result: Uint8Array) => void,
  ): void;
}

async function derivePasswordKey(password: Uint8Array, salt: Uint8Array): Promise<Uint8Array> {
  // Jest has no Nitro runtime. Keep the independent JS implementation for the
  // existing cryptographic golden vectors, but never silently use it on a phone:
  // 64 MiB / three passes took minutes under Hermes in real-device testing.
  if (typeof process !== 'undefined' && process.env?.JEST_WORKER_ID !== undefined) {
    return argon2idAsync(password, salt, { ...ROOM_PASSWORD_KDF, asyncTick: 10 });
  }

  // The narrow submodule avoids loading unrelated QuickCrypto hybrid objects.
  // Its async entry point runs OpenSSL Argon2id off the JS thread.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const native = require('react-native-quick-crypto/src/argon2') as NativeArgon2Module;
  if (typeof native.argon2 !== 'function') throw new Error('epoch_native_argon2_unavailable');
  return new Promise<Uint8Array>((resolve, reject) => {
    native.argon2(
      'argon2id',
      {
        message: password,
        nonce: salt,
        parallelism: ROOM_PASSWORD_KDF.p,
        tagLength: ROOM_PASSWORD_KDF.dkLen,
        memory: ROOM_PASSWORD_KDF.m,
        passes: ROOM_PASSWORD_KDF.t,
        version: ROOM_PASSWORD_KDF.version,
      },
      (error, result) => {
        try {
          if (error) throw error;
          if (!(result instanceof Uint8Array) || result.length !== ROOM_PASSWORD_KDF.dkLen)
            throw new Error('epoch_native_argon2_invalid_result');
          resolve(Uint8Array.from(result));
        } catch (failure) {
          reject(failure);
        } finally {
          result?.fill(0);
        }
      },
    );
  });
}

export function deriveContext(roomId: string, authorId: string, scope: 1 | 2 = 1): Uint8Array {
  validateIdentifier(roomId);
  validateIdentifier(authorId);
  return sha256(
    concatBytes(
      textField('BINU/CONTEXT/v4-room'),
      integer(scope, 1),
      textField(roomId),
      textField(authorId),
    ),
  );
}

export interface RoomKeyInput {
  scope?: 1 | 2;
  roomId: string;
  authorId: string;
  password: string;
  passwordSalt: Uint8Array;
  authorKey: Uint8Array;
  accountSecret: Uint8Array;
}

/** Caller retains ownership of input buffers and must erase them after use. */
export async function deriveRoomKey(input: RoomKeyInput): Promise<Uint8Array> {
  fixed(input.authorKey, 32);
  fixed(input.accountSecret, 32);
  fixed(input.passwordSalt, 16);
  const ctx = deriveContext(input.roomId, input.authorId, input.scope ?? 1);
  const salt = sha256(concatBytes(textField('BINU/PW-SALT/v4-room'), ctx, input.passwordSalt));
  const password = utf8ToBytes(input.password);
  const ikm = concatBytes(input.authorKey, input.accountSecret);
  let passwordKey: Uint8Array | undefined;
  try {
    const startedAt = Date.now();
    passwordKey = await derivePasswordKey(password, salt);
    if (__DEV__ && !(typeof process !== 'undefined' && process.env?.JEST_WORKER_ID !== undefined)) {
      console.info(`[epoch-kdf] native Argon2id completed in ${Date.now() - startedAt}ms`);
    }
    // Noble's extract order is (hash, IKM, salt), unlike the notation in the design.
    return extract(sha256, ikm, passwordKey);
  } finally {
    password.fill(0);
    passwordKey?.fill(0);
    ikm.fill(0);
    salt.fill(0);
  }
}

function epochInfo(context: EpochContext): Uint8Array {
  validateEpochContext(context);
  return concatBytes(
    deriveContext(context.roomId, context.authorId, context.scope ?? 1),
    textField(context.recipientId),
    integer(context.secretVersion, 4),
    u64(context.membershipEpoch),
    u64(context.epochId),
  );
}

export function deriveEpochKey(roomKey: Uint8Array, context: EpochContext): Uint8Array {
  return expand(
    sha256,
    fixed(roomKey, 32),
    concatBytes(textField('BINU/EPOCH/v1'), epochInfo(context)),
    32,
  );
}

export function deriveMessageKey(
  epochKey: Uint8Array,
  context: EpochContext,
  messageId: Uint8Array,
): Uint8Array {
  return expand(
    sha256,
    fixed(epochKey, 32),
    concatBytes(textField('BINU/MESSAGE/v1-epoch'), epochInfo(context), fixed(messageId, 16)),
    32,
  );
}

function checkKey(
  roomKey: Uint8Array,
  roomId: string,
  authorId: string,
  scope: 1 | 2 = 1,
): Uint8Array {
  return expand(
    sha256,
    fixed(roomKey, 32),
    concatBytes(textField('BINU/CHECK-KEY/v4-room'), deriveContext(roomId, authorId, scope)),
    32,
  );
}

function checkAad(
  roomId: string,
  authorId: string,
  secretVersion: number,
  scope: 1 | 2 = 1,
): Uint8Array {
  return concatBytes(
    textField('BINU/CHECK/v4-room'),
    deriveContext(roomId, authorId, scope),
    integer(secretVersion, 4),
  );
}

export function createPasswordCheck(
  roomKey: Uint8Array,
  roomId: string,
  authorId: string,
  secretVersion: number,
  scope: 1 | 2 = 1,
): SealedBytes {
  const key = checkKey(roomKey, roomId, authorId, scope);
  try {
    const nonce = randomBytes(12);
    return {
      nonce,
      ciphertext: gcm(key, nonce, checkAad(roomId, authorId, secretVersion, scope)).encrypt(
        CHECK_TEXT,
      ),
    };
  } finally {
    key.fill(0);
  }
}

export function verifyPasswordCheck(
  roomKey: Uint8Array,
  roomId: string,
  authorId: string,
  secretVersion: number,
  record: SealedBytes,
  scope: 1 | 2 = 1,
): boolean {
  const key = checkKey(roomKey, roomId, authorId, scope);
  let plaintext: Uint8Array | undefined;
  try {
    plaintext = gcm(
      key,
      fixed(record.nonce, 12),
      checkAad(roomId, authorId, secretVersion, scope),
    ).decrypt(record.ciphertext);
    return equalBytes(plaintext, CHECK_TEXT);
  } catch {
    return false;
  } finally {
    key.fill(0);
    plaintext?.fill(0);
  }
}
