/** Firmware contract: firmware_optb/ROOM_AUTHOR_PROTOCOL.md (scope 1 only). */
import { SecretModuleRequestError } from './types';

export const ROOM_AUTHOR_OP = { get: 0x43, mint: 0x44, destroy: 0x45 } as const;
export const ROOM_AUTHOR_PROFILE = 0x03;

export function isRoomAuthorOp(op: number): boolean {
  return op === ROOM_AUTHOR_OP.get || op === ROOM_AUTHOR_OP.mint || op === ROOM_AUTHOR_OP.destroy;
}

function encodeId(id: string): Uint8Array {
  // TextEncoder replaces unpaired UTF-16 surrogates; reject them instead of silently changing IDs.
  for (let i = 0; i < id.length; i += 1) {
    const code = id.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      throw new SecretModuleRequestError(
        'malformed',
        'room author ID contains a control character',
      );
    }
    if (code >= 0xd800 && code <= 0xdbff) {
      const low = id.charCodeAt(++i);
      if (!(low >= 0xdc00 && low <= 0xdfff)) {
        throw new SecretModuleRequestError('malformed', 'room author ID contains invalid Unicode');
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      throw new SecretModuleRequestError('malformed', 'room author ID contains invalid Unicode');
    }
  }
  const bytes = new TextEncoder().encode(id);
  if (bytes.length < 1 || bytes.length > 96) {
    throw new SecretModuleRequestError('malformed', 'room author ID must be 1..96 UTF-8 bytes');
  }
  const encoded = new Uint8Array(2 + bytes.length);
  new DataView(encoded.buffer).setUint16(0, bytes.length, false);
  encoded.set(bytes, 2);
  return encoded;
}

export function encodeRoomAuthorRequest(roomId: string, authorId: string): Uint8Array {
  const room = encodeId(roomId);
  const author = encodeId(authorId);
  const payload = new Uint8Array(2 + room.length + author.length);
  payload.set([ROOM_AUTHOR_PROFILE, 1]);
  payload.set(room, 2);
  payload.set(author, 2 + room.length);
  return payload;
}

/** Payload ownership passes to the caller only when its exact protocol length is valid. */
export function validateRoomAuthorResponse(op: number, payload: Uint8Array): Uint8Array {
  if (!isRoomAuthorOp(op) || payload.length !== (op === ROOM_AUTHOR_OP.destroy ? 0 : 32)) {
    payload.fill(0);
    throw new SecretModuleRequestError('malformed', 'invalid room author response length');
  }
  return payload;
}
