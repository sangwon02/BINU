import { PEER_ACTIVITY, peerActivityUpdate } from '@/features/chats/peer-presence';

const peer = (over: Record<string, unknown>) => ({ signal_type: null, sender: 'bob', ...over });

describe('peerActivityUpdate (room-scoping guard — R-3 #102 nit)', () => {
  it("a peer's room_active for THIS room → ACTIVE_HERE", () => {
    expect(
      peerActivityUpdate(
        peer({ signal_type: 'room_active', conversation_id: 'r1' }),
        'r1',
        'alice',
      ),
    ).toBe(PEER_ACTIVITY.activeHere);
  });

  it("a peer's room_active for ANOTHER room is IGNORED (won't light this room's dot)", () => {
    expect(
      peerActivityUpdate(
        peer({ signal_type: 'room_active', conversation_id: 'r2' }),
        'r1',
        'alice',
      ),
    ).toBeNull();
    expect(
      peerActivityUpdate(peer({ signal_type: 'room_inactive', room_id: 'r2' }), 'r1', 'alice'),
    ).toBeNull();
  });

  it('room_inactive for THIS room → ACTIVE_OTHER (peer left the room, module still on)', () => {
    expect(
      peerActivityUpdate(
        peer({ signal_type: 'room_inactive', conversation_id: 'r1' }),
        'r1',
        'alice',
      ),
    ).toBe(PEER_ACTIVITY.activeOther);
  });

  it('module_* stay GLOBAL — applied with no room filter', () => {
    expect(peerActivityUpdate(peer({ signal_type: 'module_off' }), 'r1', 'alice')).toBe(
      PEER_ACTIVITY.inactive,
    );
    expect(peerActivityUpdate(peer({ signal_type: 'module_heartbeat' }), 'r1', 'alice')).toBe(
      PEER_ACTIVITY.activeOther,
    );
  });

  it('never updates from our OWN signal, or a sender-less signal', () => {
    expect(
      peerActivityUpdate(
        peer({ signal_type: 'room_active', conversation_id: 'r1', sender: 'alice' }),
        'r1',
        'alice',
      ),
    ).toBeNull();
    expect(
      peerActivityUpdate(peer({ signal_type: 'module_off', sender: null }), 'r1', 'alice'),
    ).toBeNull();
  });

  it('ignores non-presence signals (delete / room_blast)', () => {
    expect(
      peerActivityUpdate(peer({ signal_type: 'delete', conversation_id: 'r1' }), 'r1', 'alice'),
    ).toBeNull();
    expect(
      peerActivityUpdate(peer({ signal_type: 'room_blast', conversation_id: 'r1' }), 'r1', 'alice'),
    ).toBeNull();
  });
});
