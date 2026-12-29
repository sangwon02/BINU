import {
  parseWsFrame,
  wsDmEventSchema,
  wsEnvelopeSchema,
  wsHistoryEventSchema,
  wsMessageEventSchema,
  wsMyRoomsEventSchema,
  wsOpenEventSchema,
  wsSystemEventSchema,
} from '@/api/ws/events';

import messageNormal from '../fixtures/ws/message_normal.json';
import messageSecret from '../fixtures/ws/message_secret.json';
import dmFrame from '../fixtures/ws/dm.json';
import historyFrame from '../fixtures/ws/history.json';
import systemFrame from '../fixtures/ws/system.json';
import myRoomsFrame from '../fixtures/ws/my_rooms.json';
import wsOpenFrame from '../fixtures/ws/ws_open.json';
import unknownFrame from '../fixtures/ws/unknown_event.json';

/**
 * The wire boundary parser MUST stay permissive: unknown event types are a
 * normal occurrence (the legacy app tolerates frames it doesn't model). So the
 * envelope passes unknown keys through and never discriminates on `type`.
 */
describe('wsEnvelopeSchema (permissive boundary)', () => {
  it('tolerates an unknown event type and passes extra keys through', () => {
    const parsed = wsEnvelopeSchema.parse(unknownFrame);
    expect(parsed.type).toBe('future_event_xyz');
    expect((parsed as Record<string, unknown>).some_field).toBe('value');
  });

  it('parseWsFrame returns the typed envelope for any frame', () => {
    expect(parseWsFrame(unknownFrame).type).toBe('future_event_xyz');
  });

  it('rejects a frame with no type', () => {
    expect(() => wsEnvelopeSchema.parse({ ts: '2026-06-24T10:00:00+00:00' })).toThrow();
  });
});

describe('wsMessageEventSchema', () => {
  it('parses the normal-room message; message_id is a NUMBER on the wire', () => {
    const parsed = wsMessageEventSchema.parse(messageNormal);
    expect(parsed.message_id).toBe(42);
    expect(typeof parsed.message_id).toBe('number');
    expect(parsed.text).toBe('hello world');
  });

  it('parses the secret-room message (ciphertext form, no message_id)', () => {
    const parsed = wsMessageEventSchema.parse(messageSecret);
    expect(parsed.local_id).toBe('1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed');
    expect(parsed.ciphertext_body).toBe('Y2lwaGVydGV4dC1iYXNlNjQ=');
    expect(parsed.room_key_version).toBe(1);
    expect(parsed.message_id).toBeUndefined();
  });
});

describe('other P1 inbound events', () => {
  it('parses a dm frame', () => {
    const parsed = wsDmEventSchema.parse(dmFrame);
    expect(parsed.to).toBe('bob');
    expect(parsed.text).toBe('direct hello');
  });

  it('parses a history frame (no ts envelope field) with its items', () => {
    const parsed = wsHistoryEventSchema.parse(historyFrame);
    expect(parsed.ts).toBeUndefined();
    expect(parsed.items).toHaveLength(2);
    expect(parsed.items[1].to).toBe('bob');
  });

  it('parses a system join frame', () => {
    const parsed = wsSystemEventSchema.parse(systemFrame);
    expect(parsed.event).toBe('joined');
    expect(parsed.user).toBe('bob');
  });

  it('parses a my_rooms frame with rooms + rooms_info', () => {
    const parsed = wsMyRoomsEventSchema.parse(myRoomsFrame);
    expect(parsed.rooms).toEqual(['r_1a2b3c4d']);
    expect(parsed.rooms_info[0].members).toHaveLength(2);
    expect(parsed.rooms_info[0].last?.text).toBe('hello world');
  });

  it('parses the client-synthesized ws_open frame', () => {
    expect(wsOpenEventSchema.parse(wsOpenFrame).type).toBe('ws_open');
  });
});
