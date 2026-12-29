import { createMMKV } from 'react-native-mmkv';

import { EMPTY_ROOM, useMotionStore, type MotionPlayback } from '../motion-store';
import { CHAR } from '../scene-frame';

const initiallyEnabled = useMotionStore.getState().enabled;
const playback: Omit<MotionPlayback, 'token'> = {
  sceneId: 'wave',
  look: CHAR,
  reduced: false,
  reserveSpace: true,
};
const mark = { m1: { kind: 'wave' as const, digest: 'digest-only' } };

beforeEach(() => {
  useMotionStore.setState({ enabled: true, rooms: {} });
});

it('defaults on and persists only the global switch', () => {
  expect(initiallyEnabled).toBe(true);
  const storage = createMMKV({ id: 'binu.pixel-motion' });
  useMotionStore.getState().setEnabled(false);
  expect(storage.getBoolean('enabled.v1')).toBe(false);
  useMotionStore.getState().setEnabled(true);
  useMotionStore.getState().play('me\npeer', playback, mark);
  expect(storage.getAllKeys()).toEqual(['enabled.v1']);
});

it('replaces the current play with a new token and keeps both messages marked', () => {
  const store = useMotionStore.getState();
  expect(store.play('me\npeer', playback, mark)).toBe(true);
  const first = useMotionStore.getState().rooms['me\npeer'].playing!;
  expect(store.play('me\npeer', playback, { m2: mark.m1 })).toBe(true);
  const second = useMotionStore.getState().rooms['me\npeer'].playing!;
  expect(second.sceneId).toBe('wave');
  expect(second.token).not.toBe(first.token);
  store.finish('me\npeer', first.token);
  expect(useMotionStore.getState().rooms['me\npeer'].playing).toBe(second);
  expect(useMotionStore.getState().rooms['me\npeer'].marks).toEqual({ ...mark, m2: mark.m1 });
  store.finish('me\npeer', second.token);
  expect(useMotionStore.getState().rooms['me\npeer'].playing).toBeNull();
});

it('keeps room/account marks separate and rejects stale finish tokens', () => {
  const store = useMotionStore.getState();
  store.play('me\npeer', playback, mark);
  const token = useMotionStore.getState().rooms['me\npeer'].playing!.token;
  store.finish('me\npeer', token + 1);
  expect(useMotionStore.getState().rooms['me\npeer'].playing).not.toBeNull();
  store.finish('me\npeer', token);
  expect(useMotionStore.getState().rooms['me\npeer'].playing).toBeNull();
  expect(useMotionStore.getState().rooms['me\npeer'].marks).toEqual(mark);
  expect(useMotionStore.getState().rooms['other\npeer']).toBeUndefined();
});

it('turning off cancels all rooms and rejects subsequent play', () => {
  const store = useMotionStore.getState();
  store.play('one', playback, mark);
  store.play('two', playback, mark);
  store.setEnabled(false);
  expect(
    Object.values(useMotionStore.getState().rooms).every((room) => room.playing === null),
  ).toBe(true);
  expect(store.play('three', playback, mark)).toBe(false);
  expect(useMotionStore.getState().rooms.three).toBeUndefined();
});

it('updates the leaf bottom state without discarding marks', () => {
  const store = useMotionStore.getState();
  expect(EMPTY_ROOM.nearBottom).toBe(true);
  store.setNearBottom('one', false);
  store.play('one', playback, mark);
  store.setNearBottom('one', true);
  expect(useMotionStore.getState().rooms.one.nearBottom).toBe(true);
  expect(useMotionStore.getState().rooms.one.marks).toEqual(mark);
});

it('initializes the opened room at the bottom before any scroll event', () => {
  const store = useMotionStore.getState();
  expect(EMPTY_ROOM.nearBottom).toBe(true);
  store.setNearBottom('fresh-room', true);
  expect(useMotionStore.getState().rooms['fresh-room']?.nearBottom).toBe(true);
  expect(useMotionStore.getState().rooms['fresh-room']?.playing).toBeNull();
});
