import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { View } from 'react-native';
import * as Reanimated from 'react-native-reanimated';

import { MotionSettings } from '../motion-settings';
import { framePaths, MotionSpacer, MotionStage } from '../motion-stage';
import { useMotionStore, type MotionPlayback } from '../motion-store';
import * as art from '../scene-frame';

const roomId = 'me\npeer';
const playback: Omit<MotionPlayback, 'token'> = {
  sceneId: 'cheer',
  look: art.CHAR,
  reduced: false,
  reserveSpace: true,
};

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(100_000);
  useMotionStore.setState({ enabled: true, rooms: {} });
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

it('mounts only while playing, updates at 15 fps and leaves the parent alone', async () => {
  let parentRenders = 0;
  function Parent() {
    parentRenders++;
    return (
      <View>
        <MotionStage roomId={roomId} />
      </View>
    );
  }
  const frame = jest.spyOn(art, 'sceneFrame');
  await render(<Parent />);
  expect(screen.queryByTestId('pixel-motion-stage', { includeHiddenElements: true })).toBeNull();
  await act(() => {
    useMotionStore.getState().play(roomId, playback, {});
  });
  expect(
    screen.getByTestId('pixel-motion-stage', { includeHiddenElements: true }).props.pointerEvents,
  ).toBe('none');
  await fireEvent(
    screen.getByTestId('pixel-motion-stage', { includeHiddenElements: true }),
    'layout',
    {
      nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 600 } },
    },
  );
  frame.mockClear();
  await act(() => {
    jest.advanceTimersByTime(66);
  });
  expect(frame).toHaveBeenCalledTimes(1);
  expect(frame.mock.calls[0][1]).toBeCloseTo(0.066);
  await act(() => {
    jest.advanceTimersByTime(3134);
  });
  expect(screen.queryByTestId('pixel-motion-stage', { includeHiddenElements: true })).toBeNull();
  expect(parentRenders).toBe(1);
  frame.mockClear();
  await act(() => {
    jest.advanceTimersByTime(1000);
  });
  expect(frame).not.toHaveBeenCalled();
});

it('holds the reduced-motion still for 1.5 seconds without switching frames', async () => {
  const frame = jest.spyOn(art, 'sceneFrame');
  useMotionStore.getState().play(roomId, { ...playback, reduced: true }, {});
  await render(<MotionStage roomId={roomId} />);
  expect(frame).toHaveBeenLastCalledWith('cheer', art.SCENES.cheer.still, art.CHAR);
  frame.mockClear();
  await act(() => {
    jest.advanceTimersByTime(1499);
  });
  expect(frame).not.toHaveBeenCalled();
  expect(screen.getByTestId('pixel-motion-stage', { includeHiddenElements: true })).toBeTruthy();
  await act(() => {
    jest.advanceTimersByTime(1);
  });
  expect(screen.queryByTestId('pixel-motion-stage', { includeHiddenElements: true })).toBeNull();
});

it.each(['cheer', 'wave'] as const)(
  'restarts a replacement %s at frame zero and ignores the old completion',
  async (sceneId) => {
    const frame = jest.spyOn(art, 'sceneFrame');
    const timeout = jest.spyOn(global, 'setTimeout');
    const interval = jest.spyOn(global, 'setInterval');
    const clearTimeoutSpy = jest.spyOn(global, 'clearTimeout');
    const clearIntervalSpy = jest.spyOn(global, 'clearInterval');
    const view = await render(<MotionStage roomId={roomId} />);
    await act(() => useMotionStore.getState().play(roomId, playback, {}));
    const oldTimeoutIndex = timeout.mock.calls.findIndex(([, delay]) => delay === 3200);
    const oldFinish = timeout.mock.calls[oldTimeoutIndex][0];
    const oldTimeout = timeout.mock.results[oldTimeoutIndex].value;
    const oldInterval = interval.mock.results.at(-1)!.value;
    expect(typeof oldFinish).toBe('function');
    await act(() => jest.advanceTimersByTime(1000));
    expect(frame.mock.calls.at(-1)![1]).toBeGreaterThan(0);
    frame.mockClear();
    await act(() => useMotionStore.getState().play(roomId, { ...playback, sceneId }, {}));
    const replacement = useMotionStore.getState().rooms[roomId].playing;
    const replacementInterval = interval.mock.results.at(-1)!.value;
    expect(clearTimeoutSpy).toHaveBeenCalledWith(oldTimeout);
    expect(clearIntervalSpy).toHaveBeenCalledWith(oldInterval);
    expect(frame).toHaveBeenLastCalledWith(sceneId, 0, art.CHAR);
    await act(() => {
      if (typeof oldFinish === 'function') oldFinish();
    });
    expect(useMotionStore.getState().rooms[roomId].playing).toBe(replacement);
    await act(() => jest.advanceTimersByTime(2200));
    expect(useMotionStore.getState().rooms[roomId].playing).toBe(replacement);
    await act(() => jest.advanceTimersByTime(art.SCENES[sceneId].T * 1000 - 2200));
    expect(useMotionStore.getState().rooms[roomId].playing).toBeNull();
    expect(clearIntervalSpy).toHaveBeenCalledWith(replacementInterval);
    await act(() => useMotionStore.getState().play(roomId, playback, {}));
    expect(useMotionStore.getState().rooms[roomId].playing).not.toBeNull();
    const unmountedTimeout = timeout.mock.results.at(-1)!.value;
    const unmountedInterval = interval.mock.results.at(-1)!.value;
    await view.unmount();
    expect(clearTimeoutSpy).toHaveBeenCalledWith(unmountedTimeout);
    expect(clearIntervalSpy).toHaveBeenCalledWith(unmountedInterval);
    frame.mockClear();
    await act(() => jest.advanceTimersByTime(5000));
    expect(frame).not.toHaveBeenCalled();
  },
);

it('a frame failure cancels only the stage', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  jest.spyOn(art, 'sceneFrame').mockImplementation(() => {
    throw new Error('broken frame');
  });
  useMotionStore.getState().play(roomId, playback, {});
  await render(
    <View testID="chat-room">
      <MotionStage roomId={roomId} />
    </View>,
  );
  expect(screen.getByTestId('chat-room')).toBeTruthy();
  expect(screen.queryByTestId('pixel-motion-stage', { includeHiddenElements: true })).toBeNull();
  expect(useMotionStore.getState().rooms[roomId].playing).toBeNull();
});

it('reserves the mock space with 200ms easing and freezes while reading history', async () => {
  const timing = jest.spyOn(Reanimated, 'withTiming');
  await render(<MotionSpacer roomId={roomId} />);
  timing.mockClear();
  await act(() => {
    useMotionStore.getState().play(roomId, playback, {});
  });
  expect(timing).toHaveBeenLastCalledWith(
    expect.any(Number),
    expect.objectContaining({ duration: 200 }),
  );
  expect(Number(timing.mock.calls.at(-1)![0])).toBeGreaterThan(0);
  await act(() => {
    useMotionStore.getState().setNearBottom(roomId, false);
  });
  timing.mockClear();
  await act(() => {
    useMotionStore.getState().finish(roomId);
  });
  expect(timing).not.toHaveBeenCalled();
  await act(() => {
    useMotionStore.getState().setNearBottom(roomId, true);
  });
  expect(timing).toHaveBeenLastCalledWith(0, expect.objectContaining({ duration: 200 }));
});

it('does not expand for an own send while away from the bottom', async () => {
  const timing = jest.spyOn(Reanimated, 'withTiming');
  useMotionStore.getState().setNearBottom(roomId, false);
  useMotionStore.getState().play(roomId, { ...playback, reserveSpace: false }, {});
  await render(<MotionSpacer roomId={roomId} />);
  expect(timing).not.toHaveBeenCalled();
});

it('turns the global switch off through Settings and cancels the stage', async () => {
  useMotionStore.getState().play(roomId, playback, {});
  await render(
    <View>
      <MotionSettings />
      <MotionStage roomId={roomId} />
    </View>,
  );
  expect(screen.getByText('Chat avatar motions')).toBeTruthy();
  expect(screen.getByTestId('settings-pixel-motion-toggle').props.accessibilityState).toEqual({
    checked: true,
  });
  await fireEvent.press(screen.getByTestId('settings-pixel-motion-toggle'));
  expect(screen.getByTestId('settings-pixel-motion-toggle').props.accessibilityState).toEqual({
    checked: false,
  });
  expect(screen.queryByTestId('pixel-motion-stage', { includeHiddenElements: true })).toBeNull();
});

it('keeps ordered colors and adjoining edges on the device pixel grid', () => {
  const paths = framePaths(
    [
      { color: 'red', rects: [[0, 746, 4, 4]] },
      { color: 'blue', rects: [[4, 746, 4, 4]] },
      { color: 'red', rects: [[4, 746, 2, 2]] },
    ],
    393,
    600,
    2.625,
  );
  expect(paths.map((p) => p.color)).toEqual(['red', 'blue', 'red']);
  const nums = paths.map((p) => p.d.match(/-?\d+(?:\.\d+)?/g)!.map(Number));
  expect(nums[0][2]).toBe(nums[1][0]);
  nums.flat().forEach((n) => expect(n * 2.625).toBeCloseTo(Math.round(n * 2.625)));
});
