import { useSyncExternalStore } from 'react';
import { AccessibilityInfo, AppState } from 'react-native';

import { MASTICON_ART, type MasticonArt } from '@/features/chats/veil-masticon-art';

/**
 * 가림 무늬 '마스티콘' — 픽셀 캐릭터 9종이 시안 GIF 대로 움직인다(2026-10-02 시안).
 *
 * 2026-09-27 에는 문어 하나뿐이었다(20칸 격자 · 칸 2pt). 9종 시안에는 반 칸씩 움직이는
 * 모습(보라 · 크림)이 있어 격자를 **40칸 · 칸 1pt** 로 바꿨다 — 한 마리 40pt 는 그대로다.
 * 2026-10-16 부터 캐릭터는 자리의 절반 크기다(`MASTICON_PIXEL`) — 자리 40pt 는 그대로.
 * 그림은 `veil-masticon-art.ts`, 색은 시안의 색상 코드 표 그대로.
 *
 * 평문과 무관한 고정 그림이다 — 무늬에서 내용이 새지 않는다(`MasticonVeil` 주석).
 */

/** 시안 색상 코드 표의 순서(가로로 읽기) — 설정 시트도 이 순서로 보여준다. */
export const MASTICON_IDS = [
  'lime',
  'octopus',
  'red',
  'pink',
  'cream',
  'purple',
  'orange',
  'teal',
  'yellow',
] as const;
export type MasticonId = (typeof MASTICON_IDS)[number];

/**
 * 캐릭터 색 — 시안 표의 값. 가려진 **내** 말풍선 · 내 말풍선 · 헤더 방패 · 상대 온라인 표시가
 * 이 색이다. 가려진 **상대** 말풍선은 캐릭터와 상관없이 회색(`MasticonVeil` 주석).
 */
export const MASTICON_COLOR: Record<MasticonId, string> = {
  lime: '#E0EC63',
  octopus: '#3659DD',
  red: '#E5414D',
  pink: '#FB80FB',
  cream: '#EDE7D7',
  purple: '#A670FC',
  orange: '#FC7800',
  teal: '#8BD4CD',
  yellow: '#FFE255',
};

/** 한 마리의 한 변(칸 수). */
export const MASTICON_GRID = 40;

/**
 * 칸 하나의 크기(pt). 마스티콘 줄은 **말풍선 자리를 대신한다** — 세로 40pt 고정
 * (한 줄 말풍선 실측 38.4 ≈ 40). 정수라 2배·3배 화면 모두 칸 경계가 번지지 않는다.
 */
export const MASTICON_CELL = 1;

/** 한 마리의 한 변(pt) — 가로 반복 주기이자 줄 높이. */
export const MASTICON_SIZE = MASTICON_GRID * MASTICON_CELL;

/** 가려진 말풍선에 늘 같은 수만 그린다 — 폭이 본문 길이를 따라가면 길이가 샌다. */
export const MASTICON_COUNT = 5;

/**
 * 시안 1픽셀을 몇 pt 로 그리나(40칸 = 40pt 기준) — **9종 공통**(2026-10-16 라임 시안 GIF). 한 마리
 * 자리 40pt 에 캐릭터 폭 8픽셀 = 20pt, 즉 자리의 절반이다. 그 전에는 1픽셀 = 4pt(자리의 80%)였다.
 *
 * 그림 데이터는 줄이지 않고 그릴 때 줄인다 — 문어·보라에는 시안 픽셀의 1/4 만큼 움직이는 모습이
 * 있어서, 격자를 줄이면 그 움직임이 사라진다. 그래서 좌표가 소수(0.625pt 단위)가 된다.
 */
export const MASTICON_PIXEL = 2.5;

/**
 * 격자를 SVG path 하나로. 가로로 이어진 칸은 한 사각형으로 묶는다 — 칸마다 따로 그리면
 * 경계마다 안티에일리어싱 틈이 비친다. 칸은 `MASTICON_PIXEL` 크기로 줄여 자리 가운데에 둔다.
 */
function framePath(rows: readonly string[], pixel: number): string {
  const u = MASTICON_PIXEL / pixel;
  // 그림 격자의 가운데를 한 마리 자리(40칸)의 가운데에 둔다.
  const o = (MASTICON_GRID - rows.length * u) / 2;
  let d = '';
  rows.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      if (row[x] !== '#') {
        x += 1;
        continue;
      }
      const start = x;
      while (x < row.length && row[x] === '#') x += 1;
      d += `M${o + start * u} ${o + y * u}h${(x - start) * u}v${u}h${(start - x) * u}z`;
    }
  });
  return d;
}

/**
 * 캐릭터별 모습 path(칸 단위 — 그릴 때 칸 크기로 늘린다) — 매 렌더마다 만들 이유가 없어
 * 모듈 로드 때 한 번.
 */
export const MASTICON_FRAME_PATHS = MASTICON_IDS.reduce(
  (paths, id) => {
    const art: MasticonArt = MASTICON_ART[id];
    return { ...paths, [id]: art.frames.map((rows) => framePath(rows, art.pixel ?? 4)) };
  },
  {} as Record<MasticonId, readonly string[]>,
);

/** 시안 GIF 의 한 장 길이 — 9종 모두 같다. */
const FRAME_MS = 1100;

// ── 공용 시계 ──────────────────────────────────────────────────────────────
//
// 가려진 말풍선이 화면에 여럿이어도 타이머는 **하나**다. 말풍선마다 돌리면 박자가 서로
// 어긋나 화면이 어수선하고, 목록이 길수록 타이머가 늘어난다. 보는 곳이 하나라도 있을
// 때만 돌고, 앱이 뒤로 가거나 '동작 줄이기' 가 켜져 있으면 첫 모습에 멈춘다.
//
// 시계는 장 번호만 센다. 캐릭터마다 순서 길이가 6 또는 8 이라, 각자 `step % 길이` 로
// 자기 순서를 읽는다(최소공배수 24 에서 되돌려 숫자가 커지지 않게 한다).

const STEP_CYCLE = 24;
let step = 0;
let timer: ReturnType<typeof setInterval> | null = null;
// 'background' 일 때만 멈춘다. 앱이 막 켜질 때는 상태가 아직 'unknown' 일 수 있고,
// 'inactive'(제어 센터를 내린 순간 등)는 화면이 그대로 보이는 중이다.
let appActive = AppState.currentState !== 'background';
let reduceMotion = false;
// 게임을 하는 동안(`setMasticonClockPaused`) — 뒤에 깔린 대화방이 박자마다 다시 그려지지 않게 멈춘다.
let paused = false;
const listeners = new Set<() => void>();
// '동작 줄이기' 값만 보는 곳(`useMasticonReduceMotion`). 이것만으로는 시계를 돌리지 않으므로
// `listeners` 와 따로 둔다.
const reduceMotionListeners = new Set<() => void>();

function emit() {
  listeners.forEach((listener) => listener());
}

function sync() {
  const shouldRun = listeners.size > 0 && appActive && !reduceMotion && !paused;
  if (shouldRun && timer === null) {
    timer = setInterval(() => {
      step = (step + 1) % STEP_CYCLE;
      emit();
    }, FRAME_MS);
  } else if (!shouldRun && timer !== null) {
    clearInterval(timer);
    timer = null;
  }
  if (reduceMotion && step !== 0) {
    step = 0;
    emit();
  }
}

AppState.addEventListener('change', (state) => {
  appActive = state !== 'background';
  sync();
});
/** 전체 화면 게임처럼 마스티콘이 안 보이는 동안 시계를 멈춘다. 풀면 멈춘 장에서 이어 간다. */
export function setMasticonClockPaused(next: boolean) {
  paused = next;
  sync();
}
function setReduceMotion(enabled: boolean) {
  if (enabled !== reduceMotion) {
    reduceMotion = enabled;
    reduceMotionListeners.forEach((listener) => listener());
  }
  sync();
}

AccessibilityInfo.addEventListener('reduceMotionChanged', setReduceMotion);
void AccessibilityInfo.isReduceMotionEnabled()
  .then(setReduceMotion)
  .catch(() => undefined);

function subscribe(listener: () => void) {
  listeners.add(listener);
  sync();
  return () => {
    listeners.delete(listener);
    sync();
  };
}

function currentStep(): number {
  return step;
}

/** 지금 그릴 모습 번호. 쓰는 컴포넌트가 하나라도 있으면 시계가 돈다. */
export function useMasticonFrame(id: MasticonId): number {
  const s = useSyncExternalStore(subscribe, currentStep, currentStep);
  const sequence = MASTICON_ART[id].sequence;
  return sequence[s % sequence.length];
}

function subscribeReduceMotion(listener: () => void) {
  reduceMotionListeners.add(listener);
  return () => {
    reduceMotionListeners.delete(listener);
  };
}

function currentReduceMotion(): boolean {
  return reduceMotion;
}

/**
 * '동작 줄이기' 가 켜져 있나 — 이 시계가 첫 모습에 멈출 때와 같은 값이다. 앱을 쓰는 중에 설정을
 * 바꿔도 바로 따른다(Reanimated `useReducedMotion` 은 앱을 켤 때 읽은 값 그대로다). 마스티콘을
 * 통째로 옮기는 곳(QR 화면 레이더)이 그림과 같이 멈추려고 쓴다.
 */
export function useMasticonReduceMotion(): boolean {
  return useSyncExternalStore(subscribeReduceMotion, currentReduceMotion, currentReduceMotion);
}
