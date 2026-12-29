import { gcm } from '@noble/ciphers/aes.js';

import { SessionCipher } from '@/features/module/ble/session-cipher';

/**
 * Ported from `app/.../crypto/SessionCipherTest.kt`. The wire format
 * ([ver][nonce = dir4B ‖ ctr8B BE][ct‖tag]) MUST stay byte-for-byte in step
 * with the firmware, so the reference frames here are built independently with
 * @noble's raw GCM (the same role JCE plays in the Kotlin test), NOT with a
 * second SessionCipher.
 */

const KEY = Uint8Array.from({ length: 32 }, (_, i) => i);

function nonceOf(direction: number, counter: number): Uint8Array {
  const nonce = new Uint8Array(12);
  const view = new DataView(nonce.buffer);
  view.setUint32(0, direction, false); // direction, big-endian
  view.setUint32(4, Math.floor(counter / 0x100000000), false); // counter high, BE
  view.setUint32(8, counter >>> 0, false); // counter low, BE
  return nonce;
}

/** Build a module→phone wire frame the way the firmware would. */
function buildWire(
  counter: number,
  plaintext: Uint8Array,
  direction: number = SessionCipher.DIRECTION_MODULE_TO_PHONE,
  version: number = SessionCipher.WIRE_VERSION,
  key: Uint8Array = KEY,
): Uint8Array {
  const nonce = nonceOf(direction, counter);
  const sealed = gcm(key, nonce).encrypt(plaintext); // ct‖tag
  const wire = new Uint8Array(1 + 12 + sealed.length);
  wire[0] = version;
  wire.set(nonce, 1);
  wire.set(sealed, 13);
  return wire;
}

const phoneTx = () => new SessionCipher(KEY, SessionCipher.DIRECTION_PHONE_TO_MODULE);
/** A receiver view of the phone→module direction — plays the module's role. */
const moduleRxView = () => new SessionCipher(KEY, SessionCipher.DIRECTION_PHONE_TO_MODULE);
const phoneRx = () => new SessionCipher(KEY, SessionCipher.DIRECTION_MODULE_TO_PHONE);

function bytes(...values: number[]): Uint8Array {
  return Uint8Array.from(values);
}

describe('SessionCipher', () => {
  it('round-trips encrypt→decrypt (phone→module direction)', () => {
    const tx = phoneTx();
    const rx = moduleRxView();
    const plaintext = Uint8Array.from({ length: 200 }, (_, i) => (i * 7) & 0xff);

    const wire = tx.encrypt(plaintext);

    expect(wire[0]).toBe(SessionCipher.WIRE_VERSION);
    expect(wire.length).toBe(plaintext.length + 29); // ver 1 + nonce 12 + tag 16
    expect(Array.from(rx.decrypt(wire))).toEqual(Array.from(plaintext));
  });

  it('increments the counter per message and decrypts them in order', () => {
    const tx = phoneTx();
    const rx = moduleRxView();

    const wire0 = tx.encrypt(bytes(1));
    const wire1 = tx.encrypt(bytes(2));
    const wire2 = tx.encrypt(bytes(3));

    // nonce = [dir 4B][counter 8B BE] → low word at offset 9..12.
    const counterLow = (w: Uint8Array) => new DataView(w.buffer, w.byteOffset).getUint32(9, false);
    expect(counterLow(wire0)).toBe(0);
    expect(counterLow(wire1)).toBe(1);
    expect(counterLow(wire2)).toBe(2);

    expect(Array.from(rx.decrypt(wire0))).toEqual([1]);
    expect(Array.from(rx.decrypt(wire1))).toEqual([2]);
    expect(Array.from(rx.decrypt(wire2))).toEqual([3]);
  });

  it('rejects a tampered tag (forged ciphertext)', () => {
    const rx = phoneRx();
    const wire = buildWire(0, bytes(0x04, 0x01, 0x02));
    wire[wire.length - 1] ^= 0x01; // flip the last tag byte

    expect(() => rx.decrypt(wire)).toThrow();
  });

  it('rejects a wrong direction byte (anti-reflection)', () => {
    const rx = phoneRx(); // only accepts module→phone (0x02) frames
    const reflected = buildWire(0, bytes(0x04), SessionCipher.DIRECTION_PHONE_TO_MODULE);

    expect(() => rx.decrypt(reflected)).toThrow(/방향/);
  });

  it('rejects a reused or backwards counter (replay guard)', () => {
    const rx = phoneRx();
    const wire0 = buildWire(0, bytes(1));
    const wire1 = buildWire(1, bytes(2));

    rx.decrypt(wire0);
    rx.decrypt(wire1);

    expect(() => rx.decrypt(wire1)).toThrow(/카운터/); // replay of counter 1
    expect(() => rx.decrypt(wire0)).toThrow(/카운터/); // backwards to counter 0
  });

  it('tolerates counter gaps (strictly-increasing, not exactly +1)', () => {
    const rx = phoneRx();
    expect(Array.from(rx.decrypt(buildWire(0, bytes(1))))).toEqual([1]);
    // A dropped frame (counter 1 never arrives) must not wedge later traffic.
    expect(Array.from(rx.decrypt(buildWire(5, bytes(2))))).toEqual([2]);
  });

  it('does not advance the counter when tag verification fails', () => {
    const rx = phoneRx();
    const forged = buildWire(99, bytes(1));
    forged[forged.length - 1] ^= 0x01;

    expect(() => rx.decrypt(forged)).toThrow();

    // The forged high counter (99) must not have stuck — a genuine counter-0
    // frame still decrypts.
    expect(Array.from(rx.decrypt(buildWire(0, bytes(7))))).toEqual([7]);
  });

  it('rejects an unsupported version byte', () => {
    const rx = phoneRx();
    const wire = buildWire(0, bytes(1), SessionCipher.DIRECTION_MODULE_TO_PHONE, 0x02);

    expect(() => rx.decrypt(wire)).toThrow(/버전/);
  });

  it('rejects a below-minimum-length frame', () => {
    const rx = phoneRx();
    expect(() => rx.decrypt(new Uint8Array(28))).toThrow();
  });

  it('throws on encrypt/decrypt after destroy', () => {
    const tx = phoneTx();
    const rx = phoneRx();
    tx.destroy();
    rx.destroy();

    expect(() => tx.encrypt(bytes(1))).toThrow(/destroy/);
    expect(() => rx.decrypt(buildWire(0, bytes(1)))).toThrow(/destroy/);
  });

  it('rejects a non-32-byte key', () => {
    expect(
      () => new SessionCipher(new Uint8Array(16), SessionCipher.DIRECTION_PHONE_TO_MODULE),
    ).toThrow();
  });

  it('rejects an unknown direction', () => {
    expect(() => new SessionCipher(KEY, 0x03)).toThrow();
  });

  it('keeps a private copy of the key (destroy does not corrupt the caller buffer)', () => {
    const key = Uint8Array.from({ length: 32 }, () => 0xab);
    const cipher = new SessionCipher(key, SessionCipher.DIRECTION_PHONE_TO_MODULE);
    cipher.destroy();
    expect(Array.from(key)).toEqual(Array.from(new Uint8Array(32).fill(0xab)));
  });
});
