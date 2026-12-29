import { wsModuleHeartbeat, wsModuleOff, wsRoomActive, wsRoomInactive } from '@/api/ws/outbound';

describe('ws outbound v3 context-gate builders', () => {
  it('room_active / room_inactive carry {room_id}', () => {
    expect(wsRoomActive('r_1a2b3c4d')).toEqual({ type: 'room_active', room_id: 'r_1a2b3c4d' });
    expect(wsRoomInactive('r_1a2b3c4d')).toEqual({ type: 'room_inactive', room_id: 'r_1a2b3c4d' });
  });

  it('module_off / module_heartbeat are bare {type} frames (global signals)', () => {
    expect(wsModuleOff()).toEqual({ type: 'module_off' });
    expect(wsModuleHeartbeat()).toEqual({ type: 'module_heartbeat' });
  });
});
