import { useEffect } from 'react';
import {
  cancelAnimation,
  Easing,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';

import { useMasticonReduceMotion } from '@/features/chats/veil-masticon';

import { FIND_LAYOUT } from './find-theme';

/**
 * 레이더 안을 돌아다니는 내 마스티콘 — 친구를 찾아 두리번거리는 시늉이다(2026-10-23 "QR에서
 * 돌아다니게"). 받침 원째로 레이더 안쪽의 아무 자리로 천천히 걸어가 잠깐 서고, 또 다른 쪽으로
 * 간다. 링은 움직이지 않는다.
 *
 * 다음 자리는 JS 타이머가 한 걸음에 한 번(1~3초에 한 번) 고르고, 걷는 모습은 UI 스레드의
 * withTiming 이 그린다. 공유 값만 바꾸므로 걸음마다 리렌더가 없다.
 *
 * 걸을 때 그림을 좌우로 뒤집지 않는다. 마스티콘 9종은 모두 정면을 본다 — 왼쪽 · 오른쪽을 보는
 * 모습이 서로 좌우 반전 짝이라(`veil-masticon-art.ts`) 뒤집어도 보는 방향이 생기지 않는다.
 */
export const RADAR_WANDER = {
  /**
   * 받침 원 가운데가 레이더 가운데에서 가장 멀리 가는 거리(pt). 받침 원 가장자리가 셋째 링 안에
   * 머물러 바깥 링 띠는 늘 비어 있다 — 136 − 64 = 72pt, 바깥 링 반지름(164)의 44%.
   */
  maxOffset: FIND_LAYOUT.ringRadii[2] - FIND_LAYOUT.characterDisc / 2,
  /** 한 걸음의 길이(pt). 짧으면 떨리는 것 같고, 길면 쫓기는 것 같다. */
  minStep: 24,
  maxStep: 56,
  /** 걷는 빠르기(pt/ms) — 한 걸음에 0.7~1.6초. */
  speed: 0.036,
  minMoveMs: 700,
  maxMoveMs: 1800,
  /** 도착해 서 있는 시간(ms). 서 있는 동안 마스티콘의 제자리 모습이 두리번거리는 것처럼 보인다. */
  minPauseMs: 600,
  maxPauseMs: 1600,
  /** 화면이 뜬 뒤 · 스캐너를 닫고 돌아온 뒤 첫 걸음까지(ms). */
  firstPauseMs: 800,
} as const;

/** 레이더 밖으로 나가는 방향이 나오면 몇 번까지 다시 고르나. */
const DIRECTION_TRIES = 8;

/** 걷기 시작과 멈춤을 부드럽게 — 섰다 걷다 하는 느낌. */
const WANDER_EASING = Easing.inOut(Easing.quad);

/** 레이더 가운데 기준 자리(pt). 오른쪽 · 아래가 +. */
export interface WanderPoint {
  x: number;
  y: number;
}

/** 한 걸음 — 도착 자리와 걷는 · 서 있는 시간. 다음 걸음은 moveMs + pauseMs 뒤에 뗀다. */
export interface WanderStep extends WanderPoint {
  moveMs: number;
  pauseMs: number;
}

/**
 * 다음 걸음. 지금 자리에서 아무 방향으로 한 걸음 간다 — 레이더 안쪽을 벗어나는 방향이면 다시
 * 고르고, 가장자리에서 바깥쪽만 거듭 나오면 가운데 쪽으로 돌아선다. 도착 자리는 정수 pt 로
 * 맞춘다 — 서 있을 때 픽셀 그림의 칸 경계가 가운데에 있을 때처럼 또렷하다.
 * `random` 은 테스트가 같은 길을 걷도록 바꿔 끼운다.
 */
export function nextWanderStep(from: WanderPoint, random: () => number = Math.random): WanderStep {
  const length = RADAR_WANDER.minStep + random() * (RADAR_WANDER.maxStep - RADAR_WANDER.minStep);
  // 반올림으로 밀려도 넘지 않게 1pt 안쪽에서 고른다.
  const limit = RADAR_WANDER.maxOffset - 1;
  let target: WanderPoint | null = null;
  for (let i = 0; i < DIRECTION_TRIES && target === null; i += 1) {
    const angle = random() * 2 * Math.PI;
    const x = from.x + Math.cos(angle) * length;
    const y = from.y + Math.sin(angle) * length;
    if (Math.hypot(x, y) <= limit) target = { x, y };
  }
  if (target === null) {
    const distance = Math.hypot(from.x, from.y) || 1;
    target = {
      x: from.x - (from.x / distance) * length,
      y: from.y - (from.y / distance) * length,
    };
  }
  const x = Math.round(target.x);
  const y = Math.round(target.y);
  const walked = Math.hypot(x - from.x, y - from.y);
  return {
    x,
    y,
    moveMs: Math.round(
      Math.min(
        Math.max(walked / RADAR_WANDER.speed, RADAR_WANDER.minMoveMs),
        RADAR_WANDER.maxMoveMs,
      ),
    ),
    pauseMs: Math.round(
      RADAR_WANDER.minPauseMs + random() * (RADAR_WANDER.maxPauseMs - RADAR_WANDER.minPauseMs),
    ),
  };
}

/**
 * 받침 원에 거는 transform 스타일. `enabled` 가 false 면(레이더가 아닌 모드 · 화면이 안 보임 ·
 * 앱이 뒤) 타이머와 애니메이션을 멈추고 그 자리에 선다 — 다시 켜지면 그 자리에서 이어 걷는다.
 * '동작 줄이기' 가 켜져 있으면 걷지 않고 가운데에 가만히 선다. 걷는 중에 켜도 바로 멈추고
 * 가운데로 돌아온다 — 그림 시계와 같은 값(`useMasticonReduceMotion`)이라 그림과 받침 원이 같이
 * 멈춘다.
 */
export function useRadarWander(enabled: boolean) {
  const reduceMotion = useMasticonReduceMotion();
  const x = useSharedValue(0);
  const y = useSharedValue(0);

  useEffect(() => {
    if (reduceMotion) {
      x.set(0);
      y.set(0);
      return;
    }
    if (!enabled) return;
    let from: WanderPoint = { x: x.get(), y: y.get() };
    let timer: ReturnType<typeof setTimeout> | undefined;
    function walk() {
      const step = nextWanderStep(from);
      // '동작 줄이기' 는 위에서 이미 막았다. withTiming 기본값(System)은 앱을 켤 때 읽은 값이라,
      // 켠 채로 앱을 열고 쓰는 중에 끄면 걸음마다 끝자리로 순간이동한다 — 그래서 Never.
      const config = {
        duration: step.moveMs,
        easing: WANDER_EASING,
        reduceMotion: ReduceMotion.Never,
      };
      x.set(withTiming(step.x, config));
      y.set(withTiming(step.y, config));
      from = step;
      timer = setTimeout(walk, step.moveMs + step.pauseMs);
    }
    timer = setTimeout(walk, RADAR_WANDER.firstPauseMs);
    return () => {
      clearTimeout(timer);
      cancelAnimation(x);
      cancelAnimation(y);
    };
  }, [enabled, reduceMotion, x, y]);

  return useAnimatedStyle(() => ({
    transform: [{ translateX: x.get() }, { translateY: y.get() }],
  }));
}
