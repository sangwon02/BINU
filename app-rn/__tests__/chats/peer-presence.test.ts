import { palette } from '@/theme/colors';
import {
  PEER_ACTIVITY,
  peerActivityDotColor,
  peerActivityFromSignal,
} from '@/features/chats/peer-presence';

describe('peerActivityDotColor', () => {
  it('lime in-room, away-gray elsewhere, no dot when inactive/unknown', () => {
    expect(peerActivityDotColor(PEER_ACTIVITY.activeHere)).toBe(palette.binuLime);
    expect(peerActivityDotColor(PEER_ACTIVITY.activeOther)).toBe(palette.binuChatStatusAway);
    expect(peerActivityDotColor(PEER_ACTIVITY.inactive)).toBeNull();
    expect(peerActivityDotColor(PEER_ACTIVITY.unknown)).toBeNull();
  });
});

describe('peerActivityFromSignal', () => {
  it('maps the context-gate signals to presence', () => {
    expect(peerActivityFromSignal('room_active')).toBe(PEER_ACTIVITY.activeHere);
    expect(peerActivityFromSignal('room_inactive')).toBe(PEER_ACTIVITY.activeOther);
    expect(peerActivityFromSignal('module_heartbeat')).toBe(PEER_ACTIVITY.activeOther);
    expect(peerActivityFromSignal('module_off')).toBe(PEER_ACTIVITY.inactive);
  });

  it('returns null (no change) for non-presence signals', () => {
    expect(peerActivityFromSignal('delete')).toBeNull();
    expect(peerActivityFromSignal('room_blast')).toBeNull();
    expect(peerActivityFromSignal(null)).toBeNull();
    expect(peerActivityFromSignal(undefined)).toBeNull();
  });
});
