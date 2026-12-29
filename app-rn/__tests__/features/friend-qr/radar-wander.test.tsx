/**
 * 레이더 마스티콘 돌아다니기 — 다음 자리 고르기, Find 화면에서 걷고 멈추는 때.
 *
 * 지키는 것: 받침 원은 셋째 링 안(바깥 링 반지름의 60% 이하)에서만 움직이고 한 걸음 · 걷는 시간 ·
 * 서 있는 시간이 정한 범위다, 가장자리에서는 가운데 쪽으로 돌아선다, 레이더 모드에서만 걷는다
 * (내 QR 로 바꾸면 레이더가 빠지며 멈추고, 스캐너가 덮거나 화면이 안 보이면 멈췄다 다시 걷는다),
 * '동작 줄이기' 면 가운데에 가만히 선다(걷는 중에 켜도 멈추고 가운데로, 끄면 다시 걷는다).
 *
 * '동작 줄이기' 는 시스템 알림(AccessibilityInfo 'reduceMotionChanged')으로 바꾼다 — 그림 시계와
 * 받침 원이 같은 값을 따르는지 실기기에서 설정을 바꾼 것처럼 본다.
 *
 * reanimated 는 공식 mock 이다(jest.setup.ts) — withTiming 은 곧바로 끝값을 돌려주고, 공유 값은
 * 렌더마다 새로 만들어져 다시 그려도 옮긴 자리가 남지 않는다. 그래서 걷기는 withTiming 호출(도착
 * 자리)로, 멈춤은 cancelAnimation 과 그 뒤로 호출이 없는 것으로 본다.
 *
 * ⚠️ 이 저장소의 RNTL 설정은 render/act 가 비동기다(await 필수).
 */
import { act, render, screen } from '@testing-library/react-native';
import React from 'react';
import { AccessibilityInfo, StyleSheet, View } from 'react-native';
import * as Reanimated from 'react-native-reanimated';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';

import { FIND_LAYOUT } from '@/features/friend-qr/components/find-theme';
import { FIND_MODE, FindView, type FindViewProps } from '@/features/friend-qr/components/find-view';
import {
  nextWanderStep,
  RADAR_WANDER,
  type WanderPoint,
} from '@/features/friend-qr/components/radar-wander';

const OUTER_RADIUS = FIND_LAYOUT.ringRadii[FIND_LAYOUT.ringRadii.length - 1];
const DISC_RADIUS = FIND_LAYOUT.characterDisc / 2;
/** 한 걸음이 끝나고 다음 걸음을 떼기까지 가장 긴 시간. */
const LONGEST_STEP_MS = RADAR_WANDER.maxMoveMs + RADAR_WANDER.maxPauseMs;

/**
 * 시스템이 '동작 줄이기' 를 켜고 끌 때 부르는 알림 — 마스티콘 공용 시계(veil-masticon)가 모듈을
 * 불러올 때 건다. 테스트에 들어가기 전에 꺼내 둔다(그 뒤에 걸리는 것과 섞이지 않게).
 */
const reduceMotionListeners = (
  jest.mocked(AccessibilityInfo.addEventListener).mock.calls as unknown as [
    string,
    (enabled: boolean) => void,
  ][]
)
  .filter(([event]) => event === 'reduceMotionChanged')
  .map(([, listener]) => listener);

/** 앱을 켠 채로 시스템 설정의 '동작 줄이기' 를 바꾼다. */
async function setSystemReduceMotion(enabled: boolean) {
  expect(reduceMotionListeners).toHaveLength(1);
  await act(async () => {
    reduceMotionListeners.forEach((listener) => listener(enabled));
  });
}

/** 늘 같은 수열을 내는 난수(mulberry32) — 테스트가 매번 같은 길을 걷는다. */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('nextWanderStep', () => {
  it('keeps the disc inside the rings, clear of the outer band', () => {
    expect(RADAR_WANDER.maxOffset).toBeLessThanOrEqual(OUTER_RADIUS * 0.6);
    expect(RADAR_WANDER.maxOffset + DISC_RADIUS).toBeLessThanOrEqual(FIND_LAYOUT.ringRadii[2]);
  });

  it('wanders all around the inside in steps of the set length and pace', () => {
    const random = seededRandom(171);
    let at: WanderPoint = { x: 0, y: 0 };
    const broken: string[] = [];
    const reach = { far: 0, left: 0, right: 0, up: 0, down: 0 };
    for (let i = 0; i < 1000; i += 1) {
      const step = nextWanderStep(at, random);
      const offset = Math.hypot(step.x, step.y);
      const walked = Math.hypot(step.x - at.x, step.y - at.y);
      if (offset > RADAR_WANDER.maxOffset) broken.push(`#${i} outside (${offset})`);
      // 도착 자리를 정수 pt 로 맞추면서 한 걸음이 1pt 안쪽만큼 달라질 수 있다.
      if (walked < RADAR_WANDER.minStep - 1 || walked > RADAR_WANDER.maxStep + 1) {
        broken.push(`#${i} step ${walked}`);
      }
      if (!Number.isInteger(step.x) || !Number.isInteger(step.y)) {
        broken.push(`#${i} not on whole points`);
      }
      if (step.moveMs < RADAR_WANDER.minMoveMs || step.moveMs > RADAR_WANDER.maxMoveMs) {
        broken.push(`#${i} move ${step.moveMs}ms`);
      }
      if (step.pauseMs < RADAR_WANDER.minPauseMs || step.pauseMs > RADAR_WANDER.maxPauseMs) {
        broken.push(`#${i} pause ${step.pauseMs}ms`);
      }
      reach.far = Math.max(reach.far, offset);
      reach.left = Math.min(reach.left, step.x);
      reach.right = Math.max(reach.right, step.x);
      reach.up = Math.min(reach.up, step.y);
      reach.down = Math.max(reach.down, step.y);
      at = step;
    }
    expect(broken).toEqual([]);
    // 한쪽에 갇히지 않고 사방을 돌아다닌다.
    const half = RADAR_WANDER.maxOffset / 2;
    expect(reach.far).toBeGreaterThan(RADAR_WANDER.maxOffset * 0.9);
    expect(reach.left).toBeLessThan(-half);
    expect(reach.right).toBeGreaterThan(half);
    expect(reach.up).toBeLessThan(-half);
    expect(reach.down).toBeGreaterThan(half);
  });

  it('turns back toward the middle when every try at the edge points outward', () => {
    // random() 이 늘 0 — 걸음은 가장 짧고(24pt) 방향은 늘 오른쪽, 곧 바깥이다.
    expect(nextWanderStep({ x: 70, y: 0 }, () => 0)).toEqual({
      x: 46,
      y: 0,
      moveMs: RADAR_WANDER.minMoveMs,
      pauseMs: RADAR_WANDER.minPauseMs,
    });
  });
});

const Insets = ({ children }: { children: React.ReactNode }) => (
  <SafeAreaInsetsContext.Provider value={{ top: 47, right: 0, bottom: 34, left: 0 }}>
    {children}
  </SafeAreaInsetsContext.Provider>
);
const renderIn = (ui: React.ReactElement) => render(ui, { wrapper: Insets });

function findProps(over: Partial<FindViewProps> = {}): FindViewProps {
  return {
    mode: FIND_MODE.radar,
    masticon: 'octopus',
    active: true,
    interactive: true,
    onToggleQr: jest.fn(),
    onOpenScanner: jest.fn(),
    onBack: jest.fn(),
    ...over,
  };
}

function MockSlot({ id }: { id: string }) {
  return <View testID={`slot-${id}`} />;
}

/** 받침 원의 transform — mock 의 useAnimatedStyle 은 렌더 때 값을 읽는다. */
function discTransform(): unknown {
  return StyleSheet.flatten(screen.getByTestId('find-my-masticon').props.style).transform;
}

/** withTiming 으로 보낸 걸음들 — 한 걸음에 x · y 두 번 부른다. */
function stepsOf(timing: { mock: { calls: unknown[][] } }): WanderPoint[] {
  const calls = timing.mock.calls;
  const steps: WanderPoint[] = [];
  for (let i = 0; i + 1 < calls.length; i += 2) {
    steps.push({ x: calls[i][0] as number, y: calls[i + 1][0] as number });
  }
  return steps;
}

const wait = (ms: number) =>
  act(async () => {
    jest.advanceTimersByTime(ms);
  });

describe('Find radar — my masticon wanders', () => {
  let timing: jest.SpyInstance;
  let cancel: jest.SpyInstance;

  beforeEach(() => {
    jest.useFakeTimers();
    timing = jest.spyOn(Reanimated, 'withTiming');
    cancel = jest.spyOn(Reanimated, 'cancelAnimation');
  });
  afterEach(async () => {
    timing.mockRestore();
    cancel.mockRestore();
    await setSystemReduceMotion(false);
    jest.useRealTimers();
  });

  it('starts in the middle of the radar, then keeps walking to spots inside the rings', async () => {
    const view = await renderIn(<FindView {...findProps()} />);
    // 받침 원째로 옮긴다 — 걸음은 받침 원의 transform 이다.
    expect(screen.getByTestId('find-my-masticon')).toBeTruthy();
    expect(discTransform()).toEqual([{ translateX: 0 }, { translateY: 0 }]);
    expect(timing).not.toHaveBeenCalled();

    await wait(RADAR_WANDER.firstPauseMs);
    const [first] = stepsOf(timing);
    expect(timing).toHaveBeenCalledTimes(2);
    expect(Math.hypot(first.x, first.y)).toBeGreaterThan(0);
    expect(Math.hypot(first.x, first.y)).toBeLessThanOrEqual(RADAR_WANDER.maxOffset);

    await wait(LONGEST_STEP_MS * 3);
    const steps = stepsOf(timing);
    expect(steps.length).toBeGreaterThanOrEqual(4);
    for (const step of steps) {
      expect(Math.hypot(step.x, step.y)).toBeLessThanOrEqual(RADAR_WANDER.maxOffset);
    }
    await view.unmount();
  });

  it('stays still in the middle when Reduce Motion is on', async () => {
    await setSystemReduceMotion(true);
    const view = await renderIn(<FindView {...findProps()} />);
    expect(screen.getByTestId('find-my-masticon')).toBeTruthy();
    expect(discTransform()).toEqual([{ translateX: 0 }, { translateY: 0 }]);
    await wait(LONGEST_STEP_MS * 3);
    expect(timing).not.toHaveBeenCalled();
    await view.unmount();
  });

  it('stops in the middle as soon as Reduce Motion is turned on mid-walk, and walks on once it is off', async () => {
    const view = await renderIn(<FindView {...findProps()} />);
    await wait(RADAR_WANDER.firstPauseMs);
    expect(timing).toHaveBeenCalledTimes(2);

    // 앱을 켠 채로 설정을 켠다 — 그림 시계와 같은 알림을 받아 받침 원도 바로 멈추고 가운데에 선다.
    await setSystemReduceMotion(true);
    expect(cancel).toHaveBeenCalledTimes(2);
    expect(discTransform()).toEqual([{ translateX: 0 }, { translateY: 0 }]);
    timing.mockClear();
    await wait(LONGEST_STEP_MS * 3);
    expect(timing).not.toHaveBeenCalled();

    // 끄면 다시 걷는다. 걸음은 시스템 기본값(앱을 켤 때 읽은 값)을 따르지 않는다 — 켠 채로 앱을
    // 열었다가 끈 경우에도 걸음마다 순간이동하지 않는다.
    await setSystemReduceMotion(false);
    await wait(RADAR_WANDER.firstPauseMs);
    expect(timing).toHaveBeenCalledTimes(2);
    expect(timing).toHaveBeenLastCalledWith(
      expect.any(Number),
      expect.objectContaining({ reduceMotion: Reanimated.ReduceMotion.Never }),
    );
    await view.unmount();
  });

  it('stops walking when I switch to my QR — the radar leaves with it', async () => {
    const view = await renderIn(<FindView {...findProps()} />);
    await wait(RADAR_WANDER.firstPauseMs);
    expect(timing).toHaveBeenCalledTimes(2);

    await view.rerender(
      <FindView {...findProps({ mode: FIND_MODE.myQr })} qrSlot={<MockSlot id="qr" />} />,
    );
    expect(screen.getByTestId('slot-qr')).toBeTruthy();
    expect(screen.queryByTestId('find-my-masticon')).toBeNull();
    expect(cancel).toHaveBeenCalledTimes(2);
    timing.mockClear();
    await wait(LONGEST_STEP_MS * 3);
    expect(timing).not.toHaveBeenCalled();
    await view.unmount();
  });

  it('pauses under the scanner and while the screen is not active, then walks on', async () => {
    const view = await renderIn(<FindView {...findProps()} />);
    await wait(RADAR_WANDER.firstPauseMs);

    await view.rerender(
      <FindView
        {...findProps({ mode: FIND_MODE.scanner })}
        scannerSlot={<MockSlot id="scanner" />}
      />,
    );
    // 스캐너는 레이더를 그대로 둔 채 위를 덮는다 — 걷기만 멈춘다.
    expect(screen.getByTestId('find-my-masticon')).toBeTruthy();
    expect(cancel).toHaveBeenCalledTimes(2);
    timing.mockClear();
    await wait(LONGEST_STEP_MS * 3);
    expect(timing).not.toHaveBeenCalled();

    // 스캐너를 닫으면 다시 걷는다.
    await view.rerender(<FindView {...findProps()} />);
    await wait(RADAR_WANDER.firstPauseMs);
    expect(timing).toHaveBeenCalledTimes(2);

    // 다른 화면이 위에 오거나 앱이 뒤로 가면(라우트의 active) 멈춘다.
    await view.rerender(<FindView {...findProps({ active: false })} />);
    expect(cancel).toHaveBeenCalledTimes(4);
    timing.mockClear();
    await wait(LONGEST_STEP_MS * 3);
    expect(timing).not.toHaveBeenCalled();
    await view.unmount();
  });
});
