import { mergePeerActivity, PEER_ACTIVITY } from '@/features/chats/peer-presence';

describe('mergePeerActivity (Option B · K_author 릴레이가 알려주는 상대 모듈 상태)', () => {
  it('module detached wins over any room presence (fail-closed)', () => {
    expect(mergePeerActivity(PEER_ACTIVITY.activeHere, 'detached')).toBe(PEER_ACTIVITY.inactive);
    expect(mergePeerActivity(PEER_ACTIVITY.activeOther, 'detached')).toBe(PEER_ACTIVITY.inactive);
    expect(mergePeerActivity(PEER_ACTIVITY.unknown, 'detached')).toBe(PEER_ACTIVITY.inactive);
  });

  it('module attached lights at least the away dot, even with no room signal yet', () => {
    expect(mergePeerActivity(PEER_ACTIVITY.unknown, 'attached')).toBe(PEER_ACTIVITY.activeOther);
    expect(mergePeerActivity(PEER_ACTIVITY.inactive, 'attached')).toBe(PEER_ACTIVITY.activeOther);
  });

  it('a more specific room signal still wins when the module is attached', () => {
    expect(mergePeerActivity(PEER_ACTIVITY.activeHere, 'attached')).toBe(PEER_ACTIVITY.activeHere);
  });

  it('unknown module state leaves the legacy room-only behavior untouched', () => {
    expect(mergePeerActivity(PEER_ACTIVITY.activeHere, 'unknown')).toBe(PEER_ACTIVITY.activeHere);
    expect(mergePeerActivity(PEER_ACTIVITY.activeOther, 'unknown')).toBe(PEER_ACTIVITY.activeOther);
    expect(mergePeerActivity(PEER_ACTIVITY.inactive, 'unknown')).toBe(PEER_ACTIVITY.inactive);
    expect(mergePeerActivity(PEER_ACTIVITY.unknown, 'unknown')).toBe(PEER_ACTIVITY.unknown);
  });
});
