import {
  clearActiveSecretRoom,
  getActiveSecretRoom,
  orderRoomsByFocus,
  setActiveSecretRoom,
} from '@/features/module/option-b/active-secret-room';

describe('orderRoomsByFocus', () => {
  it('puts the focused room first and keeps the rest in order', () => {
    expect(orderRoomsByFocus(['r1', 'r2', 'r3'], 'r3')).toEqual(['r3', 'r1', 'r2']);
  });

  it('is a no-op ordering when the focused room is not in the list', () => {
    expect(orderRoomsByFocus(['r1', 'r2'], 'r9')).toEqual(['r1', 'r2']);
    expect(orderRoomsByFocus(['r1', 'r2'], null)).toEqual(['r1', 'r2']);
  });

  it('drops duplicates and anything that is not a non-empty string', () => {
    expect(orderRoomsByFocus(['r1', 'r1', '', null, 7, 'r2'], null)).toEqual(['r1', 'r2']);
    expect(orderRoomsByFocus(['r1', 'r2', 'r1'], 'r1')).toEqual(['r1', 'r2']);
  });

  it('handles an empty list', () => {
    expect(orderRoomsByFocus([], 'r1')).toEqual([]);
  });
});

describe('active secret room registry', () => {
  afterEach(() => {
    const current = getActiveSecretRoom();
    if (current !== null) clearActiveSecretRoom(current);
  });

  it('tracks the room the user is looking at', () => {
    setActiveSecretRoom('r1');
    expect(getActiveSecretRoom()).toBe('r1');
    clearActiveSecretRoom('r1');
    expect(getActiveSecretRoom()).toBeNull();
  });

  it('ignores a blank room id', () => {
    setActiveSecretRoom('r1');
    setActiveSecretRoom('');
    expect(getActiveSecretRoom()).toBe('r1');
  });

  it('a stale unmount does not steal focus from the room that just mounted', () => {
    // React 는 방 B 를 마운트한 뒤 방 A 의 cleanup 을 돌릴 수 있다.
    setActiveSecretRoom('rA');
    setActiveSecretRoom('rB');
    clearActiveSecretRoom('rA');
    expect(getActiveSecretRoom()).toBe('rB');
  });
});
