import { gcm } from '@noble/ciphers/aes.js';
import {
  encodeRoomAuthorRequest,
  ROOM_AUTHOR_OP,
  validateRoomAuthorResponse,
} from '@/features/module/option-b/room-author-wire-format';
import { SessionAead } from '@/features/module/option-b/session-aead';

const key = new Uint8Array(32).fill(7);
function response(op: number, payload: Uint8Array, status = 0, aad = true): Uint8Array {
  const header = Uint8Array.of(1, op, status, payload.length + 16);
  const nonce = new Uint8Array(12);
  nonce[0] = 1;
  const sealed = gcm(key, nonce, aad ? header : undefined).encrypt(payload);
  return Uint8Array.from([...header, ...sealed]);
}

describe('firmware room author profile 3', () => {
  it('matches the firmware byte layout with UTF-8 byte lengths in big endian', () => {
    expect(Array.from(encodeRoomAuthorRequest('방', 'Alice'))).toEqual([
      3, 1, 0, 3, 0xeb, 0xb0, 0xa9, 0, 5, 65, 108, 105, 99, 101,
    ]);
    expect(encodeRoomAuthorRequest('a'.repeat(96), 'b'.repeat(96))).toHaveLength(198);
    expect(encodeRoomAuthorRequest(' A ', 'a')).not.toEqual(encodeRoomAuthorRequest('A', 'a'));
  });

  it.each(['', 'a'.repeat(97), '방'.repeat(33), '\0', '\n', '\x7f', '\ud800', '\udfff', '\ud800a'])(
    'rejects invalid ID %p without encoding a replacement',
    (id) => {
      expect(() => encodeRoomAuthorRequest(id, 'alice')).toThrow();
      expect(() => encodeRoomAuthorRequest('room', id)).toThrow();
    },
  );

  it('requires exactly 32 key bytes or the empty deletion ACK, wiping malformed key material', () => {
    const valid = new Uint8Array(32).fill(2);
    expect(validateRoomAuthorResponse(ROOM_AUTHOR_OP.get, valid)).toBe(valid);
    expect(validateRoomAuthorResponse(ROOM_AUTHOR_OP.destroy, new Uint8Array())).toHaveLength(0);
    for (const op of [ROOM_AUTHOR_OP.get, ROOM_AUTHOR_OP.mint, ROOM_AUTHOR_OP.destroy]) {
      const malformed = new Uint8Array(33).fill(3);
      expect(() => validateRoomAuthorResponse(op, malformed)).toThrow();
      expect(malformed.every((value) => value === 0)).toBe(true);
    }
  });

  it.each(Object.values(ROOM_AUTHOR_OP))(
    'authenticates transmitted request header for op %p',
    (op) => {
      const payload = encodeRoomAuthorRequest('room', 'alice');
      const request = Uint8Array.from([1, op, payload.length, 0, ...payload]);
      const wire = new SessionAead(key).wrapRequestFrame(request);
      expect(wire.length).toBe(payload.length + 20);
      const nonce = new Uint8Array(12);
      expect(gcm(key, nonce, wire.subarray(0, 4)).decrypt(wire.subarray(4))).toEqual(payload);
      expect(() => gcm(key, nonce).decrypt(wire.subarray(4))).toThrow();
    },
  );

  it('opens key responses and empty authenticated error/deletion responses', () => {
    const bytes = new Uint8Array(32).fill(9);
    const get = new SessionAead(key);
    expect(get.unwrapResponseFrame(response(ROOM_AUTHOR_OP.get, bytes))?.slice(4)).toEqual(bytes);
    const deleted = new SessionAead(key);
    expect(deleted.unwrapResponseFrame(response(ROOM_AUTHOR_OP.destroy, new Uint8Array()))).toEqual(
      Uint8Array.of(1, ROOM_AUTHOR_OP.destroy, 0, 0),
    );
    const error = new SessionAead(key);
    expect(error.unwrapResponseFrame(response(ROOM_AUTHOR_OP.get, new Uint8Array(), 3))).toEqual(
      Uint8Array.of(1, ROOM_AUTHOR_OP.get, 3, 0),
    );
    expect(error.counters.recv).toBe(1n);
  });

  it.each([0, 1, 2, 3])(
    'rejects tampered response header byte %p without advancing nonce',
    (offset) => {
      const wire = response(ROOM_AUTHOR_OP.get, new Uint8Array(32));
      wire[offset] ^= 1;
      const session = new SessionAead(key);
      expect(session.unwrapResponseFrame(wire)).toBeNull();
      expect(session.counters.recv).toBe(0n);
    },
  );

  it('rejects room responses without AAD and preserves legacy no-AAD responses', () => {
    const payload = new Uint8Array(32);
    expect(
      new SessionAead(key).unwrapResponseFrame(response(ROOM_AUTHOR_OP.get, payload, 0, false)),
    ).toBeNull();
    expect(
      new SessionAead(key).unwrapResponseFrame(response(0x30, payload, 0, false))?.slice(4),
    ).toEqual(payload);
  });
});
