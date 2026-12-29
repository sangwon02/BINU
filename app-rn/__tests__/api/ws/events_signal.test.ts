import { wsSignalEventSchema } from '@/api/ws/events';

import signalRoomActive from '../fixtures/ws/signal_room_active.json';
import signalModuleOff from '../fixtures/ws/signal_module_off.json';
import signalDelete from '../fixtures/ws/signal_delete.json';

/**
 * The v3 context-gate `signal` frame. signal_type ∈ room_active | room_inactive
 * | module_off | module_heartbeat | delete | room_blast. Room-scoped signals
 * carry room/room_id/conversation_id; the global module_* signals do not.
 */
describe('wsSignalEventSchema', () => {
  it('parses a room-scoped room_active signal', () => {
    const parsed = wsSignalEventSchema.parse(signalRoomActive);
    expect(parsed.signal_type).toBe('room_active');
    expect(parsed.room_id).toBe('r_1a2b3c4d');
    expect(parsed.sender).toBe('alice');
  });

  it('parses a global module_off signal (no room fields)', () => {
    const parsed = wsSignalEventSchema.parse(signalModuleOff);
    expect(parsed.signal_type).toBe('module_off');
    expect(parsed.sender).toBe('alice');
    expect(parsed.room_id).toBeUndefined();
    expect(parsed.conversation_id).toBeUndefined();
  });

  it('parses a delete signal carrying local_message_id', () => {
    const parsed = wsSignalEventSchema.parse(signalDelete);
    expect(parsed.signal_type).toBe('delete');
    expect(parsed.local_message_id).toBe('1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed');
  });

  it('rejects a frame whose type is not "signal"', () => {
    expect(() => wsSignalEventSchema.parse({ type: 'message' })).toThrow();
  });
});
