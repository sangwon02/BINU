import { bytesToHex, hexToBytes } from '@noble/ciphers/utils.js';

import {
  buildRoomOpenPayload,
  parseEnrollResponse,
  parseRoomOpenResponse,
} from '@/features/module/ble/ble-protocol';

describe('buildRoomOpenPayload', () => {
  it('lays out [idLen][id][ver][wrapLen BE][wrap] exactly (golden vector)', () => {
    // conversationId "r_abc" = 72 5f 61 62 63 (5B); version 1; wrapped "0401" (2B).
    const payload = buildRoomOpenPayload('r_abc', '0401');
    expect(bytesToHex(payload)).toBe('05' + '725f616263' + '01' + '0002' + '0401');
  });

  it('encodes the wrapped-key length as 16-bit big-endian', () => {
    const wrapped = 'ab'.repeat(125); // a real ECIES blob is 125 bytes → len 0x007d
    const payload = buildRoomOpenPayload('x', wrapped);
    // [01]['x'=78][01][00 7d][125 bytes...]
    expect(bytesToHex(payload.slice(0, 5))).toBe('01' + '78' + '01' + '007d');
    expect(payload.length).toBe(1 + 1 + 1 + 2 + 125);
  });

  it('rejects an empty conversation id', () => {
    expect(() => buildRoomOpenPayload('', '0401')).toThrow();
  });

  it('rejects odd / non-hex wrapped keys', () => {
    expect(() => buildRoomOpenPayload('r', '040')).toThrow();
    expect(() => buildRoomOpenPayload('r', '')).toThrow();
  });
});

describe('parseRoomOpenResponse', () => {
  it('accepts [0x04][32B key] and returns the key', () => {
    const key = hexToBytes('11'.repeat(32));
    const frame = new Uint8Array([0x04, ...key]);
    const res = parseRoomOpenResponse(frame);
    expect(res.ok).toBe(true);
    if (res.ok) expect(bytesToHex(res.roomKey)).toBe('11'.repeat(32));
  });

  it('rejects an OK frame of the wrong length', () => {
    const res = parseRoomOpenResponse(new Uint8Array([0x04, 0x01, 0x02]));
    expect(res.ok).toBe(false);
  });

  it('maps a FAIL reason to its label', () => {
    const res = parseRoomOpenResponse(new Uint8Array([0x05, 0x09]));
    expect(res).toMatchObject({ ok: false, reason: 0x09, reasonLabel: 'UNWRAP_GCM_DECRYPT' });
  });

  it('handles empty and unknown opcodes without throwing', () => {
    expect(parseRoomOpenResponse(new Uint8Array([])).ok).toBe(false);
    expect(parseRoomOpenResponse(new Uint8Array([0x99])).ok).toBe(false);
  });
});

describe('parseEnrollResponse', () => {
  it('accepts [0x21] as OK', () => {
    expect(parseEnrollResponse(new Uint8Array([0x21]))).toEqual({ ok: true });
  });
  it('maps [0x22][reason] to a labelled failure', () => {
    expect(parseEnrollResponse(new Uint8Array([0x22, 0x02]))).toMatchObject({
      ok: false,
      reason: 0x02,
      reasonLabel: 'ALREADY_BOUND',
    });
  });
  it('treats empty / unknown as failure', () => {
    expect(parseEnrollResponse(new Uint8Array([])).ok).toBe(false);
    expect(parseEnrollResponse(new Uint8Array([0x77])).ok).toBe(false);
  });
});
