import { aesGcm } from '@/crypto/aes-gcm';

/**
 * BLE KEK-characteristic session encryption, ported 1:1 from
 * `app/.../crypto/SessionCipher.kt` (작업 B). The module used to notify the
 * unwrapped 32B room key back as plaintext `[0x04][K]`, which a BLE sniffer
 * could capture; both directions of KEK traffic are now AES-256-GCM sealed
 * under a session key derived at mutual-auth time (see
 * `deriveSessionKey` in `@/crypto/public-key-crypto`).
 *
 * Wire format (identical both ways — MUST stay byte-for-byte in step with the
 * firmware `auth_session.c`):
 *
 *   [ver 1B = 0x01][nonce 12B][AES-256-GCM ciphertext ‖ tag 16B]
 *   nonce = [direction 4B big-endian][counter 8B big-endian]
 *
 * - direction: phone→module 0x00000001, module→phone 0x00000002.
 * - counter: starts at 0, +1 per message, NEVER reused — the session key is
 *   salted by the per-session challenges so each (nonce, key) pair is unique.
 * - the receiver checks the direction byte and a strictly-increasing counter
 *   (replay guard). No GCM AAD. A tag failure fails the request (fail-closed).
 *
 * An instance is single-direction: the send instance (phone→module) only
 * `encrypt`s, the receive instance (module→phone) only `decrypt`s. Call
 * {@link destroy} at session teardown to zero-fill the key copy.
 */

const DIRECTION_PHONE_TO_MODULE = 0x00000001;
const DIRECTION_MODULE_TO_PHONE = 0x00000002;
const WIRE_VERSION = 0x01;

const KEY_SIZE = 32;
const NONCE_SIZE = 12;
const TAG_SIZE = 16;
const MIN_WIRE_SIZE = 1 + NONCE_SIZE + TAG_SIZE; // 29B (empty plaintext)

/**
 * 8-byte big-endian counter, written the same way as `sender-key-ratchet`'s
 * `encodeCounter` (Number-based, avoids BigInt for Hermes parity). Counters are
 * tiny in practice; the safe-integer ceiling is enforced to refuse nonce reuse.
 */
function buildNonce(direction: number, counter: number): Uint8Array {
  const nonce = new Uint8Array(NONCE_SIZE);
  const high = Math.floor(counter / 0x100000000);
  const low = counter >>> 0;
  // direction 4B BE
  nonce[0] = (direction >>> 24) & 0xff;
  nonce[1] = (direction >>> 16) & 0xff;
  nonce[2] = (direction >>> 8) & 0xff;
  nonce[3] = direction & 0xff;
  // counter 8B BE
  nonce[4] = (high >>> 24) & 0xff;
  nonce[5] = (high >>> 16) & 0xff;
  nonce[6] = (high >>> 8) & 0xff;
  nonce[7] = high & 0xff;
  nonce[8] = (low >>> 24) & 0xff;
  nonce[9] = (low >>> 16) & 0xff;
  nonce[10] = (low >>> 8) & 0xff;
  nonce[11] = low & 0xff;
  return nonce;
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] * 0x1000000 +
      (bytes[offset + 1] << 16) +
      (bytes[offset + 2] << 8) +
      bytes[offset + 3]) >>>
    0
  );
}

/** Parse [direction 4B BE][counter 8B BE] out of a 12B nonce. */
function parseNonce(nonce: Uint8Array): { direction: number; counter: number } {
  const direction = readUint32BE(nonce, 0);
  const high = readUint32BE(nonce, 4);
  const low = readUint32BE(nonce, 8);
  return { direction, counter: high * 0x100000000 + low };
}

export class SessionCipher {
  static readonly DIRECTION_PHONE_TO_MODULE = DIRECTION_PHONE_TO_MODULE;
  static readonly DIRECTION_MODULE_TO_PHONE = DIRECTION_MODULE_TO_PHONE;
  static readonly WIRE_VERSION = WIRE_VERSION;

  private readonly key: Uint8Array;
  private readonly direction: number;
  private sendCounter = 0;
  private lastReceivedCounter = -1;
  private destroyed = false;

  constructor(sessionKey: Uint8Array, direction: number) {
    if (sessionKey.length !== KEY_SIZE) {
      throw new Error(`세션키는 ${KEY_SIZE}바이트(AES-256)여야 합니다 (got=${sessionKey.length}).`);
    }
    if (direction !== DIRECTION_PHONE_TO_MODULE && direction !== DIRECTION_MODULE_TO_PHONE) {
      throw new Error(`Unknown session direction: ${direction}`);
    }
    // Own copy so callers can wipe the derived key immediately after construction.
    this.key = sessionKey.slice();
    this.direction = direction;
  }

  /** plaintext → [ver][nonce][ct‖tag]. Bumps the send counter on each call. */
  encrypt(plaintext: Uint8Array): Uint8Array {
    this.checkNotDestroyed();
    if (this.sendCounter >= Number.MAX_SAFE_INTEGER) {
      // Nonce reuse would completely break GCM — refuse before we get there.
      throw new Error('세션 nonce 카운터가 고갈되었습니다. 재연결이 필요합니다.');
    }
    const nonce = buildNonce(this.direction, this.sendCounter);
    const sealed = aesGcm.seal(this.key, nonce, plaintext); // ct‖tag16
    this.sendCounter += 1;

    const wire = new Uint8Array(1 + NONCE_SIZE + sealed.length);
    wire[0] = WIRE_VERSION;
    wire.set(nonce, 1);
    wire.set(sealed, 1 + NONCE_SIZE);
    return wire;
  }

  /**
   * [ver][nonce][ct‖tag] → plaintext. Validates version, direction and a
   * strictly-increasing counter before AES-GCM open. Any failure throws — the
   * caller fails the request closed.
   */
  decrypt(wire: Uint8Array): Uint8Array {
    this.checkNotDestroyed();
    if (wire.length < MIN_WIRE_SIZE) {
      throw new Error(`세션 프레임이 너무 짧습니다 (${wire.length}B < ${MIN_WIRE_SIZE}B).`);
    }
    if (wire[0] !== WIRE_VERSION) {
      throw new Error(
        `지원하지 않는 세션 와이어 버전입니다 (0x${wire[0].toString(16).padStart(2, '0')}).`,
      );
    }
    const nonce = wire.subarray(1, 1 + NONCE_SIZE);
    const { direction: wireDirection, counter: wireCounter } = parseNonce(nonce);
    if (wireDirection !== this.direction) {
      throw new Error(
        `세션 방향 바이트 불일치 (expected=${this.direction} got=${wireDirection}) — reflection 의심.`,
      );
    }
    if (wireCounter <= this.lastReceivedCounter) {
      throw new Error(
        `세션 카운터 역행 (last=${this.lastReceivedCounter} got=${wireCounter}) — replay 의심.`,
      );
    }

    let plaintext: Uint8Array;
    try {
      plaintext = aesGcm.open(this.key, nonce, wire.subarray(1 + NONCE_SIZE));
    } catch (error) {
      throw new Error('세션 복호화 실패 (GCM 태그 검증 실패)', { cause: error });
    }
    // Advance the counter only AFTER the tag verifies — a forged frame with a
    // high counter must not be able to wedge out later genuine traffic (DoS).
    this.lastReceivedCounter = wireCounter;
    return plaintext;
  }

  /** Session teardown: zero-fill the key. Subsequent encrypt/decrypt throw. */
  destroy(): void {
    this.key.fill(0);
    this.destroyed = true;
  }

  private checkNotDestroyed(): void {
    if (this.destroyed) {
      throw new Error('SessionCipher 는 이미 destroy 되었습니다.');
    }
  }
}
