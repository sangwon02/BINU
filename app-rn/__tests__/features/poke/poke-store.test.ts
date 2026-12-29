import { roomWithPeer, usePokeStore, type PokeRoomState } from '@/features/poke/poke-store';
import { pokeTargetFromNotificationData } from '@/features/notifications/chat-notification-model';

const room = (over: Partial<PokeRoomState> = {}): PokeRoomState => ({
  roomId: 'pk_1',
  peerUserId: 'harin',
  openedBy: 'harin',
  createdAt: '2026-11-11T00:00:00Z',
  messages: [],
  lastPoke: null,
  lastSpeak: null,
  ...over,
});

beforeEach(() => usePokeStore.getState().reset());

describe('usePokeStore', () => {
  it('opening a room clears the poke both ways for that friend', () => {
    const s = usePokeStore.getState();
    s.markOutgoing('harin', 'now');
    s.addIncoming({ pokeId: 'p1', fromUserId: 'harin', publicKey: 'k', at: 'now' });
    s.upsertRoom(room());
    const after = usePokeStore.getState();
    expect(after.outgoing).toEqual({});
    expect(after.incoming).toEqual([]);
    expect(roomWithPeer(after.rooms, 'harin')?.roomId).toBe('pk_1');
  });

  it('a poke message cues the stage, a text cues talking, duplicates are dropped', () => {
    const s = usePokeStore.getState();
    s.upsertRoom(room());
    s.appendMessage('pk_1', { id: 'm1', fromUserId: 'harin', kind: 'poke', text: null, at: 'x' });
    s.appendMessage('pk_1', { id: 'm1', fromUserId: 'harin', kind: 'poke', text: null, at: 'x' });
    s.appendMessage('pk_1', { id: 'm2', fromUserId: 'me', kind: 'text', text: '안녕', at: 'y' });
    const r = usePokeStore.getState().rooms.pk_1;
    expect(r.messages.map((m) => m.id)).toEqual(['m1', 'm2']);
    expect(r.lastPoke?.by).toBe('harin');
    expect(r.lastSpeak?.by).toBe('me');
  });

  it('closing a room removes it and its banner', () => {
    const s = usePokeStore.getState();
    s.upsertRoom(room());
    s.showBanner({ kind: 'opened', roomId: 'pk_1', fromUserId: 'harin' });
    s.removeRoom('pk_1');
    expect(usePokeStore.getState().rooms).toEqual({});
    expect(usePokeStore.getState().banner).toBeNull();
  });
});

describe('pokeTargetFromNotificationData', () => {
  it('reads poke and poke_room pushes and ignores others', () => {
    expect(pokeTargetFromNotificationData({ type: 'poke', pokeId: 'p1' })).toEqual({
      kind: 'poke',
      pokeId: 'p1',
    });
    expect(pokeTargetFromNotificationData({ type: 'poke_room', roomId: 'pk_1' })).toEqual({
      kind: 'room',
      roomId: 'pk_1',
    });
    expect(pokeTargetFromNotificationData({ type: 'friend_request' })).toBeNull();
    expect(pokeTargetFromNotificationData(null)).toBeNull();
  });
});
