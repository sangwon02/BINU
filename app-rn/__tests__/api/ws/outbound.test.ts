import {
  wsCreateRoom,
  wsHistory,
  wsJoinById,
  wsJoinByName,
  wsLeave,
  wsMsg,
  wsMyRooms,
  wsRoomDm,
} from '@/api/ws/outbound';

/**
 * Outbound builders (client → server) for the P1 room/message loop. They emit
 * the exact snake_case wire shape the legacy ChatSocketClient sent. Null/absent
 * optionals are omitted (mirrors kotlinx explicitNulls=false).
 */
describe('ws outbound builders', () => {
  it('create_room / join / leave carry the right keys', () => {
    expect(wsCreateRoom('lobby')).toEqual({ type: 'create_room', name: 'lobby' });
    expect(wsJoinById('r_1a2b3c4d')).toEqual({ type: 'join', room_id: 'r_1a2b3c4d' });
    expect(wsJoinByName('lobby')).toEqual({ type: 'join', room: 'lobby' });
    expect(wsLeave('r_1a2b3c4d')).toEqual({ type: 'leave', room_id: 'r_1a2b3c4d' });
  });

  it('msg / room_dm / my_rooms carry the right keys', () => {
    expect(wsMsg('r_1a2b3c4d', 'hi')).toEqual({
      type: 'msg',
      room_id: 'r_1a2b3c4d',
      text: 'hi',
    });
    expect(wsRoomDm('r_1a2b3c4d', 'bob', 'hi')).toEqual({
      type: 'room_dm',
      room_id: 'r_1a2b3c4d',
      to: 'bob',
      text: 'hi',
    });
    expect(wsMyRooms()).toEqual({ type: 'my_rooms' });
  });

  it('history applies limit/format defaults and omits absent cursors', () => {
    const frame = wsHistory('r_1a2b3c4d');
    expect(frame).toEqual({
      type: 'history',
      room_id: 'r_1a2b3c4d',
      limit: 20,
      format: 'json',
    });
    expect(frame).not.toHaveProperty('before');
    expect(frame).not.toHaveProperty('after');
  });

  it('history includes cursors when supplied', () => {
    expect(wsHistory('r_1a2b3c4d', { limit: 50, before: '2026-06-24T10:00:00+00:00' })).toEqual({
      type: 'history',
      room_id: 'r_1a2b3c4d',
      limit: 50,
      format: 'json',
      before: '2026-06-24T10:00:00+00:00',
    });
  });
});
