import type { Deco } from './sticker-deco';
import type { StickerKeyframe } from './sticker-catalog';

/**
 * 공통 움직임 8가지(2026-11-30) — 마스티콘 캐릭터 이모티콘과 내 아바타 이모티콘이 같은 이름 · 같은
 * 느낌으로 움직인다. 캐릭터마다 그림만 다르다.
 *
 * - 마스티콘: `look` 은 그 캐릭터 GIF 순서(`MASTICON_ART[id].sequence`)의 몇 번째 장인가 — 캐릭터마다
 *   장 수가 달라도 같은 움직임이 그 캐릭터다운 모습으로 나온다.
 * - 아바타: `avatar` 는 사람 자세(팔 · 다리 · 눈 · 입), `cat` 은 고양이 프레임.
 *
 * 안녕에는 장식을 붙이지 않는다 — 작은 반짝이가 "+" 로 읽혔다(2026-11-30). 장식 좌표는 이모티콘 상자 백분율(`sticker-deco.ts`). 마스티콘은 몸이 상자 가로 17~83% · 세로
 * 23~90% 에 선다(`MascotFigure` 의 viewBox).
 */

export const MOTION_IDS = [
  'hello',
  'surprise',
  'huh',
  'sleepy',
  'love',
  'yay',
  'sweat',
  'sad',
] as const;
export type MotionId = (typeof MOTION_IDS)[number];

export const MOTION_LABEL: Record<MotionId, string> = {
  hello: '안녕',
  surprise: '깜짝',
  huh: '갸웃',
  sleepy: '졸려',
  love: '좋아',
  yay: '신나',
  sweat: '당황',
  sad: '슬퍼',
};

const d = (g: Deco['g'], x: number, y: number, s?: number): Deco =>
  s === undefined ? { g, x, y } : { g, x, y, s };

/** 마스티콘 움직임. 판에 보일 장면(`poster`)은 그 움직임이 가장 잘 드러나는 장. */
export const MASCOT_MOTIONS: Record<
  MotionId,
  { poster: number; keyframes: readonly StickerKeyframe[] }
> = {
  hello: {
    poster: 0,
    keyframes: [
      { ms: 200, tilt: -8, look: 0 },
      { ms: 200, tilt: 8, dy: -0.04, look: 1 },
      { ms: 200, tilt: -8, look: 2 },
      { ms: 200, tilt: 8, dy: -0.04, look: 1 },
      { ms: 240, look: 0 },
    ],
  },
  surprise: {
    poster: 1,
    keyframes: [
      { ms: 140, sy: 0.86, sx: 1.08, look: 0 },
      { ms: 200, dy: -0.14, look: 1, decos: [d('bang', 46, 0)] },
      { ms: 200, dy: -0.14, look: 1, decos: [d('bang', 46, 0)] },
      { ms: 180, look: 0, decos: [d('bang', 46, 3)] },
      { ms: 400, look: 0, decos: [d('bang', 46, 3)] },
    ],
  },
  huh: {
    poster: 1,
    keyframes: [
      { ms: 300, tilt: -12, look: 0 },
      { ms: 500, tilt: -12, look: 0, decos: [d('question', 74, 4)] },
      { ms: 300, tilt: -12, look: 1, decos: [d('question', 74, 1)] },
      { ms: 300, look: 0 },
    ],
  },
  sleepy: {
    poster: 2,
    keyframes: [
      { ms: 400, tilt: 6, sy: 0.96, look: 0, decos: [d('z', 70, 18, 2)] },
      { ms: 400, tilt: 6, sy: 0.96, look: 0, decos: [d('z', 70, 18, 2), d('z', 78, 6, 3)] },
      { ms: 400, look: 0, decos: [d('z', 78, 6, 3)] },
      { ms: 400, look: 1 },
    ],
  },
  love: {
    poster: 2,
    keyframes: [
      { ms: 200, sy: 0.92, sx: 1.05, look: 0, decos: [d('heart', 42, 10, 2)] },
      { ms: 200, dy: -0.05, look: 1, decos: [d('heart', 40, 5, 2.5)] },
      { ms: 250, look: 0, decos: [d('heart', 38, 0, 3)] },
      { ms: 250, dy: -0.05, look: 1, decos: [d('heart', 38, 0, 3), d('heart', 76, 14, 2)] },
      { ms: 300, look: 0, decos: [d('heart', 76, 8, 2)] },
    ],
  },
  yay: {
    poster: 0,
    keyframes: [
      { ms: 160, tilt: -10, dy: -0.06, look: 1, decos: [d('note', 6, 10)] },
      { ms: 160, sy: 0.92, look: 0 },
      { ms: 160, tilt: 10, dy: -0.06, look: 2, decos: [d('note', 80, 10)] },
      { ms: 160, sy: 0.92, look: 0 },
      { ms: 160, tilt: -10, dy: -0.06, look: 1, decos: [d('note', 6, 6)] },
      { ms: 160, sy: 0.92, look: 0 },
      { ms: 160, tilt: 10, dy: -0.06, look: 2, decos: [d('note', 80, 6)] },
      { ms: 200, look: 0 },
    ],
  },
  sweat: {
    poster: 2,
    keyframes: [
      { ms: 120, tilt: -4, look: 0, decos: [d('sweat', 78, 18)] },
      { ms: 120, tilt: 4, look: 0, decos: [d('sweat', 78, 20)] },
      { ms: 120, tilt: -4, look: 0, decos: [d('sweat', 78, 23)] },
      { ms: 120, tilt: 4, look: 0, decos: [d('sweat', 78, 26)] },
      { ms: 300, look: 0, decos: [d('sweat', 78, 30)] },
      { ms: 200, look: 0 },
    ],
  },
  sad: {
    poster: 1,
    keyframes: [
      { ms: 300, dy: 0.03, sy: 0.95, look: 0, decos: [d('tear', 28, 44), d('tear', 64, 44)] },
      { ms: 300, dy: 0.03, sy: 0.95, look: 0, decos: [d('tear', 28, 51), d('tear', 64, 51)] },
      { ms: 300, dy: 0.03, sy: 0.95, look: 0, decos: [d('tear', 28, 58), d('tear', 64, 58)] },
      { ms: 300, dy: 0.03, sy: 0.95, look: 0, decos: [d('tear', 28, 44), d('tear', 64, 44)] },
      { ms: 300, look: 0 },
    ],
  },
};

/**
 * 내 아바타 움직임 — 사람(`avatar` 자세)과 고양이(`cat` 프레임)를 한 장면에 함께 적는다. 그리는 쪽이
 * 보낸 사람의 아바타가 사람이면 `avatar`, 고양이면 `cat` 을 쓴다. 고양이 프레임은 고양이 시안에 있는
 * 동작(인사 · 만세 · 사랑 · 갸웃 · 잠)을 그대로 쓴다.
 */
export const AVATAR_MOTIONS: Record<
  MotionId,
  { poster: number; keyframes: readonly StickerKeyframe[] }
> = {
  hello: {
    poster: 0,
    keyframes: [
      { ms: 220, avatar: { a1: 'wave', eye: 'happy', mouth: 'smile' }, cat: 'wave_A' },
      { ms: 220, avatar: { a1: 'up', eye: 'happy', mouth: 'smile' }, cat: 'wave_B' },
      { ms: 220, avatar: { a1: 'wave', eye: 'happy', mouth: 'smile' }, cat: 'wave_A' },
      { ms: 220, avatar: { a1: 'up', eye: 'happy', mouth: 'smile' }, cat: 'wave_B' },
      { ms: 240, avatar: { eye: 'open', mouth: 'smile' }, cat: 'wave_lower' },
    ],
  },
  surprise: {
    poster: 1,
    keyframes: [
      { ms: 140, sy: 0.9, avatar: { eye: 'open' }, cat: 'hop_squash' },
      {
        ms: 260,
        dy: -0.1,
        avatar: { a1: 'up', a2: 'up', eye: 'wow', mouth: 'shout', legs: 'jump' },
        cat: 'shout',
        decos: [d('bang', 47, 0)],
      },
      {
        ms: 600,
        avatar: { eye: 'wow', mouth: 'open' },
        cat: 'shout',
        decos: [d('bang', 47, 2)],
      },
    ],
  },
  huh: {
    poster: 1,
    keyframes: [
      { ms: 300, tilt: -8, avatar: { a1: 'chin', eye: 'open' }, cat: 'what_A' },
      {
        ms: 700,
        tilt: -8,
        avatar: { a1: 'chin', eye: 'open', look: -1 },
        cat: 'what_B',
        decos: [d('question', 76, 2)],
      },
      { ms: 300, avatar: { eye: 'blink' }, cat: 'sit_idle_A' },
    ],
  },
  sleepy: {
    poster: 1,
    keyframes: [
      { ms: 400, avatar: { eye: 'blink', droop: 1 }, cat: 'sleep_A', decos: [d('z', 72, 14, 2)] },
      {
        ms: 400,
        avatar: { eye: 'blink', droop: 2 },
        cat: 'sleep_B',
        decos: [d('z', 72, 14, 2), d('z', 80, 2, 3)],
      },
      { ms: 400, avatar: { eye: 'blink', droop: 1 }, cat: 'sleep_A', decos: [d('z', 80, 2, 3)] },
      { ms: 400, avatar: { eye: 'blink', droop: 1 }, cat: 'sleep_flick' },
    ],
  },
  love: {
    poster: 1,
    keyframes: [
      {
        ms: 260,
        avatar: { a1: 'cup', a2: 'cup', eye: 'happy', mouth: 'smile' },
        cat: 'love_A',
        decos: [d('heart', 42, 8, 2)],
      },
      {
        ms: 260,
        dy: -0.04,
        avatar: { a1: 'cup', a2: 'cup', eye: 'happy', mouth: 'smile' },
        cat: 'love_B',
        decos: [d('heart', 40, 2, 3)],
      },
      {
        ms: 260,
        avatar: { a1: 'cup', a2: 'cup', eye: 'happy', mouth: 'smile' },
        cat: 'love_A',
        decos: [d('heart', 40, 0, 3), d('heart', 78, 12, 2)],
      },
      {
        ms: 320,
        avatar: { eye: 'happy', mouth: 'smile' },
        cat: 'love_B',
        decos: [d('heart', 78, 6, 2)],
      },
    ],
  },
  yay: {
    poster: 1,
    keyframes: [
      { ms: 160, sy: 0.9, avatar: { eye: 'happy', mouth: 'open' }, cat: 'hop_squash' },
      {
        ms: 220,
        dy: -0.14,
        avatar: { a1: 'up', a2: 'up', eye: 'happy', mouth: 'open', legs: 'jump' },
        cat: 'hop_apex',
        decos: [d('note', 6, 8)],
      },
      { ms: 160, sy: 0.9, avatar: { eye: 'happy', mouth: 'open' }, cat: 'hop_land' },
      {
        ms: 220,
        dy: -0.14,
        avatar: { a1: 'up', a2: 'up', eye: 'happy', mouth: 'open', legs: 'jump' },
        cat: 'hop_apex',
        decos: [d('note', 80, 8)],
      },
      { ms: 200, avatar: { eye: 'happy', mouth: 'smile' }, cat: 'cheer_A' },
    ],
  },
  sweat: {
    poster: 2,
    keyframes: [
      {
        ms: 140,
        tilt: -3,
        avatar: { a1: 'chin', eye: 'open', mouth: 'none' },
        cat: 'sit_ear_down',
        decos: [d('sweat', 76, 16)],
      },
      {
        ms: 140,
        tilt: 3,
        avatar: { a1: 'chin', eye: 'open', mouth: 'none' },
        cat: 'sit_ear_down',
        decos: [d('sweat', 76, 20)],
      },
      {
        ms: 140,
        tilt: -3,
        avatar: { a1: 'chin', eye: 'open', mouth: 'none' },
        cat: 'sit_ear_down',
        decos: [d('sweat', 76, 24)],
      },
      {
        ms: 400,
        avatar: { a1: 'chin', eye: 'blink', mouth: 'none' },
        cat: 'sit_ear_down',
        decos: [d('sweat', 76, 28)],
      },
    ],
  },
  sad: {
    poster: 1,
    keyframes: [
      {
        ms: 320,
        avatar: { eye: 'blink', mouth: 'none', droop: 1 },
        cat: 'sit_ear_down',
        decos: [d('tear', 36, 34)],
      },
      {
        ms: 320,
        avatar: { eye: 'blink', mouth: 'none', droop: 1 },
        cat: 'sit_ear_down',
        decos: [d('tear', 36, 42), d('tear', 58, 34)],
      },
      {
        ms: 320,
        avatar: { eye: 'blink', mouth: 'none', droop: 1 },
        cat: 'sit_ear_down',
        decos: [d('tear', 36, 50), d('tear', 58, 42)],
      },
      { ms: 320, avatar: { eye: 'open', mouth: 'none' }, cat: 'sit_idle_A' },
    ],
  },
};

/**
 * 고양이만 하는 움직임 8가지(2026-11-30) — 고양이 시안에 있는 동작(고마워 · 웃음 · 윙크 · 화이팅 ·
 * 뽀뽀 · 상자에서 빼꼼 · 밥 먹기 · 꾸벅 인사)을 이모티콘으로. 고양이 탭들은 공통 8가지 뒤에 이것까지
 * 16개다.
 */
export const CAT_EXTRA_IDS = [
  'thanks',
  'laugh',
  'ok',
  'fight',
  'kiss',
  'peek',
  'eat',
  'bow',
] as const;
export type CatExtraId = (typeof CAT_EXTRA_IDS)[number];

export const CAT_EXTRA_LABEL: Record<CatExtraId, string> = {
  thanks: '고마워',
  laugh: '하하',
  ok: '오케이',
  fight: '화이팅',
  kiss: '쪽',
  peek: '빼꼼',
  eat: '냠냠',
  bow: '꾸벅',
};

export const CAT_EXTRA_MOTIONS: Record<
  CatExtraId,
  { poster: number; keyframes: readonly StickerKeyframe[] }
> = {
  thanks: {
    poster: 2,
    keyframes: [
      { ms: 300, cat: 'thanks_A' },
      { ms: 400, dy: 0.02, cat: 'thanks_B' },
      { ms: 300, cat: 'thanks_A', decos: [d('heart', 70, 14, 2)] },
      { ms: 300, cat: 'thanks_A', decos: [d('heart', 72, 8, 2)] },
    ],
  },
  laugh: {
    poster: 0,
    keyframes: [
      { ms: 180, dy: -0.03, cat: 'laugh_A' },
      { ms: 180, cat: 'laugh_B' },
      { ms: 180, dy: -0.03, cat: 'laugh_A' },
      { ms: 180, cat: 'laugh_B' },
      { ms: 180, dy: -0.03, cat: 'laugh_A' },
      { ms: 240, cat: 'laugh_B' },
    ],
  },
  ok: {
    poster: 1,
    keyframes: [
      { ms: 240, cat: 'sit_idle_A' },
      { ms: 160, dy: -0.04, cat: 'ok' },
      { ms: 700, cat: 'ok' },
    ],
  },
  fight: {
    poster: 1,
    keyframes: [
      { ms: 200, cat: 'fight_A' },
      { ms: 200, dy: -0.04, cat: 'fight_B', decos: [d('bang', 47, 2)] },
      { ms: 200, cat: 'fight_A' },
      { ms: 300, dy: -0.04, cat: 'fight_B', decos: [d('bang', 47, 2)] },
    ],
  },
  kiss: {
    poster: 2,
    keyframes: [
      { ms: 300, cat: 'sit_idle_A' },
      { ms: 300, cat: 'blow', decos: [d('heart', 66, 30, 2)] },
      { ms: 300, cat: 'blow', decos: [d('heart', 76, 20, 2.5)] },
      { ms: 300, cat: 'blow', decos: [d('heart', 82, 10, 3)] },
    ],
  },
  peek: {
    poster: 2,
    keyframes: [
      { ms: 400, cat: 'peek_ears' },
      { ms: 400, cat: 'peek_eyes' },
      { ms: 600, cat: 'peek_tilt', decos: [d('question', 76, 6)] },
      { ms: 300, cat: 'peek_eyes' },
    ],
  },
  eat: {
    poster: 0,
    keyframes: [
      { ms: 250, cat: 'eat_A' },
      { ms: 250, cat: 'eat_B' },
      { ms: 250, cat: 'eat_A' },
      { ms: 250, cat: 'eat_B', decos: [d('heart', 70, 12, 2)] },
      { ms: 250, cat: 'eat_A', decos: [d('heart', 72, 6, 2)] },
    ],
  },
  bow: {
    poster: 2,
    keyframes: [
      { ms: 300, cat: 'bow_A' },
      { ms: 300, cat: 'bow_L' },
      { ms: 400, cat: 'bow_W' },
      { ms: 300, cat: 'bow_R' },
    ],
  },
};
