import type { MasticonId } from '@/features/chats/veil-masticon';
import type { MasticonFrame } from '@/features/jumpjump/masticon-frames';
import type { CatLook } from '@/features/pixel-character/cat/cat-sprite';
import type { CatFrameId } from '@/features/pixel-character/cat/cat-sprite-data';
import type { Pose } from '@/features/pixel-character/motion/scene-frame';

import { STICKER_ART, type StickerArt } from './sticker-art';
import type { ArtPose } from './sticker-art-pose';
import type { Deco } from './sticker-deco';
import {
  AVATAR_MOTIONS,
  CAT_EXTRA_IDS,
  CAT_EXTRA_LABEL,
  CAT_EXTRA_MOTIONS,
  MASCOT_MOTIONS,
  MOTION_IDS,
  MOTION_LABEL,
  type MotionId,
} from './sticker-motions';

/**
 * 이모티콘 — **캐릭터(팩) 4종 · 캐릭터마다 모션 여러 개**. 판에서 캐릭터를 먼저 고르고, 그 안에서
 * 모션을 고른다(2026-10-28).
 *
 * - 라임: 받은 GIF 동작(두리번 · "!" · 쏙 · 잠 · 실눈)을 장면 이어 달리기로 엮은 **스프라이트**.
 *   그림은 채팅방 마스티콘과 같은 프레임(`masticon-frames.ts`)이다. 팩 id 는 예전 그대로 `masticon`.
 * - 핑크 · 주황 · 문어: 받은 그림(`assets/stickers/<캐릭터>/<id>.png`)을 칸 데이터로 바꿔
 *   (`sticker-art.ts` · 배경을 뺀 누끼) **부위를 움직인다** — 땀이 흐르고, ? 가 튀어나오고, zz 가
 *   떠오르고, 눈을 깜빡이고, 눈물이 흐르고, 꼬리 · 촉수가 흔들린다(`ArtPose`).
 * - 마스티콘 캐릭터(2026-11-30): 채팅방 마스티콘 9종 그림(`veil-masticon-art.ts`)에 공통 움직임
 *   8가지(`sticker-motions.ts`)를 입힌다. 빨강 · 크림 · 보라 · 청록 · 노랑은 새 팩으로 8개씩, 핑크 ·
 *   주황 · 문어 팩에는 받은 그림 4개 뒤에 4개를 더해 8개씩이다.
 * - 내 아바타(2026-11-30): **보낸 사람의** 아바타(아바타 화면의 사람 캐릭터)가 같은 8가지로 움직인다.
 *   받는 쪽은 보낸 사람의 아바타로 그린다(`peer-recipes`) — 아바타를 바꾸면 예전에 보낸 것도 바뀐다.
 * - 고양이(2026-11-30): 디자인이 정해진 고양이 2종(치즈냥 · 턱시도냥)이 공통 8가지 + 고양이만 하는
 *   8가지로 움직인다.
 *
 * 새 이모티콘은 여기 장면만 더하면 된다. **팩 · id 는 바꾸지 않는다** — 보낸 메시지 본문에 그대로
 * 남는다(`sticker-body.ts`). 지우면 옛 메시지가 "(이모티콘)" 으로 보인다.
 */

/**
 * 한 장면 — `ms` 동안 이 모습. 위치 · 기울기 · 배율은 다음 장면 값까지 이어서 바뀐다.
 * `frame` 은 스프라이트(라임), `pose` 는 칸 그림(핑크 · 주황 · 문어)의 부위 움직임.
 */
export interface StickerKeyframe {
  frame?: MasticonFrame;
  pose?: ArtPose;
  ms: number;
  /** 위아래(몸 높이에 대한 비율, 위가 -). 크기와 상관없이 같은 동작이 되게 비율로 둔다. */
  dy?: number;
  /** 기울기(도). */
  tilt?: number;
  sx?: number;
  sy?: number;
  /** 마스티콘 캐릭터 — 그 캐릭터 GIF 순서의 몇 번째 장인가. */
  look?: number;
  /** 장식(하트 · ? · zz …). 없으면 장식 없음. */
  decos?: readonly Deco[];
  /** 내 아바타(사람)의 자세. */
  avatar?: Pose;
  /** 내 아바타(고양이)의 프레임. */
  cat?: CatFrameId;
}

interface StickerBase {
  id: string;
  /** 사람이 읽는 이름 — 접근성 · 옛 앱 폴백 · 목록 미리보기. */
  label: string;
  /** 한 바퀴 — 틀 때마다 `STICKER_REPEATS` 번 연달아 돈다. */
  keyframes: readonly StickerKeyframe[];
}

/** 마스티콘 프레임으로 그리는 이모티콘(라임). */
export interface SpriteStickerDef extends StickerBase {
  kind: 'sprite';
  /** 다 돌고 멈춰 있을 그림(판에서 보이는 그림도 이것). */
  rest: MasticonFrame;
}

/** 칸 그림 + 부위 움직임(핑크 · 주황 · 문어). */
export interface ArtStickerDef extends StickerBase {
  kind: 'art';
  art: StickerArt;
}

/** 마스티콘 캐릭터 그림 + 공통 움직임. */
export interface MascotStickerDef extends StickerBase {
  kind: 'mascot';
  character: MasticonId;
  /** 판에 보일 장면(`keyframes` 번호) — 움직임마다 달라 보이게. */
  poster: number;
}

/** 보낸 사람의 아바타(사람) + 공통 움직임. */
export interface AvatarStickerDef extends StickerBase {
  kind: 'avatar';
  poster: number;
}

/** 디자인이 정해진 고양이 + 움직임 — 누가 보내든 같은 고양이다. */
export interface CatStickerDef extends StickerBase {
  kind: 'cat';
  cat: CatLook;
  poster: number;
}

export type StickerDef =
  | SpriteStickerDef
  | ArtStickerDef
  | MascotStickerDef
  | AvatarStickerDef
  | CatStickerDef;

export interface StickerPack {
  id: string;
  label: string;
  /** 캐릭터 색 — 스프라이트는 이 색으로 그린다. 보낼 때 본문 `tint` 로도 싣는다. */
  tint: MasticonId;
  stickers: readonly StickerDef[];
}

const range = (prefix: string, from: number, to: number): MasticonFrame[] => {
  const step = from <= to ? 1 : -1;
  const out: MasticonFrame[] = [];
  for (let i = from; i !== to + step; i += step) out.push(`${prefix}${i}` as MasticonFrame);
  return out;
};

const each = (frames: readonly MasticonFrame[], ms: number): StickerKeyframe[] =>
  frames.map((frame) => ({ frame, ms }));

function art(key: string, id: string, label: string, keyframes: StickerKeyframe[]): ArtStickerDef {
  const data = STICKER_ART[key];
  if (!data) throw new Error(`sticker art missing: ${key}`);
  return { kind: 'art', id, label, art: data, keyframes };
}

/** 눈 둘 감기 — 구멍 0 · 1 이 두 눈인 그림에 쓴다. */
const BLINK: ArtPose['holes'] = { 0: 'closed', 1: 'closed' };

/** 문어 촉수 — 왼쪽 · 오른쪽 아래 덩어리. */
const LEFT_ARM = { x: 0, y: 56, w: 26, h: 24 };
const RIGHT_ARM = { x: 54, y: 56, w: 26, h: 24 };

// 칸 좌표는 80칸 격자 기준(몸통 블록 하나 = 8칸). 장식 · 구멍 번호는 `sticker-art.ts` 의 순서.
const ART_STICKERS = {
  pink: [
    // 땀 삐질 — 양옆 땀방울이 흘러내려 사라지고, 몸은 움찔, 눈을 깜빡인다.
    art('pink/nervous', 'nervous', '당황', [
      { ms: 160 },
      { ms: 140, tilt: -2, pose: { parts: { 0: { dy: 1 }, 1: { dy: 1 } } } },
      { ms: 140, tilt: 2, pose: { parts: { 0: { dy: 3 }, 1: { dy: 3 } } } },
      { ms: 140, tilt: -2, pose: { parts: { 0: { dy: 5 }, 1: { dy: 5 } } } },
      { ms: 160, tilt: 0, pose: { parts: { 0: { hidden: true }, 1: { hidden: true } } } },
      { ms: 120, pose: { parts: { 0: { hidden: true }, 1: { hidden: true } }, holes: BLINK } },
      { ms: 240, pose: { parts: { 0: { hidden: true }, 1: { hidden: true } } } },
    ]),
    // 갸웃 — ? 가 퐁 튀어나오고 고개를 기울인 채 한 번 깜빡.
    art('pink/huh', 'huh', '갸웃', [
      { ms: 220, pose: { parts: { 0: { hidden: true }, 1: { hidden: true } } } },
      { ms: 90, pose: { parts: { 0: { dy: 3 }, 1: { hidden: true } } } },
      { ms: 110, tilt: 4, pose: { parts: { 0: { dy: -2 }, 1: { dy: -2 } } } },
      { ms: 420, tilt: 7 },
      { ms: 120, tilt: 7, pose: { holes: { 1: 'closed' } } },
      { ms: 420, tilt: 7 },
      { ms: 260, tilt: 0 },
    ]),
    // 부글 — 머리 위 김이 번갈아 피어오르고 몸이 부르르 떤다.
    art('pink/angry', 'angry', '부글', [
      { ms: 90, tilt: -1.5, pose: { parts: { 1: { dy: -1 } } } },
      { ms: 90, tilt: 1.5, pose: { parts: { 0: { dy: -1 }, 2: { dy: -1 } } } },
      {
        ms: 90,
        tilt: -1.5,
        pose: { parts: { 0: { hidden: true }, 1: { dy: -2 }, 2: { hidden: true } } },
      },
      { ms: 90, tilt: 1.5, pose: { parts: { 1: { hidden: true } } } },
      { ms: 90, tilt: -1.5, pose: { parts: { 0: { dy: -2 }, 1: { dy: -1 }, 2: { dy: -2 } } } },
      { ms: 90, tilt: 1.5, pose: { parts: { 0: { hidden: true }, 2: { hidden: true } } } },
      { ms: 240, tilt: 0, sx: 1.04, sy: 0.96 },
      { ms: 200, sx: 1, sy: 1 },
    ]),
    // 히힛 — 꼬리를 살랑살랑, 몸은 콩콩, 한 번 깜빡.
    art('pink/hehe', 'hehe', '히힛', [
      { ms: 180, dy: 0, pose: { moves: [{ x: 40, y: 52, w: 24, h: 28, dx: 2 }] } },
      { ms: 180, dy: -0.03, pose: { moves: [{ x: 40, y: 52, w: 24, h: 28, dx: -1 }] } },
      { ms: 180, dy: 0, pose: { moves: [{ x: 40, y: 52, w: 24, h: 28, dx: 2 }] } },
      {
        ms: 120,
        dy: -0.03,
        pose: { holes: BLINK, moves: [{ x: 40, y: 52, w: 24, h: 28, dx: -1 }] },
      },
      { ms: 260, dy: 0 },
    ]),
  ],
  orange: [
    // 엉엉 — 눈물이 뚝뚝 흘러내리고 어깨가 들썩인다.
    art('orange/cry', 'cry', '엉엉', [
      { ms: 160, sy: 1 },
      {
        ms: 160,
        sy: 0.97,
        pose: { holes: { 2: { dy: 2 }, 3: { dy: 2 }, 4: { dy: 2 }, 5: { dy: 2 } } },
      },
      {
        ms: 160,
        sy: 1,
        pose: { holes: { 2: { dy: 4 }, 3: { dy: 4 }, 4: { dy: 4 }, 5: { dy: 4 } } },
      },
      {
        ms: 160,
        sy: 0.97,
        pose: { holes: { 2: { dy: 6 }, 3: { dy: 6 }, 4: { dy: 6 }, 5: { dy: 6 } } },
      },
      { ms: 200, sy: 1, pose: { holes: { 2: 'filled', 3: 'filled', 4: 'filled', 5: 'filled' } } },
    ]),
    // 글썽 — 눈망울이 반짝반짝, 입술을 파르르.
    art('orange/teary', 'teary', '글썽', [
      { ms: 220 },
      { ms: 160, tilt: -1, pose: { holes: { 2: 'filled', 4: 'filled' } } },
      { ms: 160, tilt: 1, pose: { holes: { 3: 'filled', 5: 'filled' } } },
      { ms: 160, tilt: -1, pose: { holes: { 2: 'filled', 4: 'filled' } } },
      { ms: 300, tilt: 0 },
    ]),
    // 쿨쿨 — z 가 하나씩 떠올라 사라지고, 숨 쉴 때마다 몸이 부풀었다 가라앉는다.
    art('orange/sleepy', 'sleepy', '쿨쿨', [
      { ms: 420, sx: 1, sy: 1, pose: { parts: { 1: { hidden: true } } } },
      { ms: 420, sx: 1.03, sy: 0.97, pose: { parts: { 0: { dx: 1, dy: -2 } } } },
      { ms: 420, sx: 1, sy: 1, pose: { parts: { 0: { dx: 2, dy: -4 }, 1: { dx: 1, dy: -1 } } } },
      {
        ms: 420,
        sx: 1.03,
        sy: 0.97,
        pose: { parts: { 0: { hidden: true }, 1: { dx: 2, dy: -3 } } },
      },
    ]),
    // 갸웃 — 몸 위 ? 가 들썩이고, 고개를 기울이며 한쪽 눈을 깜빡.
    art('orange/huh', 'huh', '갸웃', [
      { ms: 200 },
      {
        ms: 160,
        tilt: -3,
        pose: {
          holes: {
            1: { dy: -1 },
            2: { dy: -1 },
            3: { dy: -1 },
            4: { dy: -1 },
            6: { dy: -1 },
            7: { dy: -1 },
            8: { dy: -1 },
            9: { dy: -1 },
          },
        },
      },
      { ms: 400, tilt: -6 },
      { ms: 120, tilt: -6, pose: { holes: { 5: 'closed' } } },
      { ms: 400, tilt: -6 },
      { ms: 260, tilt: 0 },
    ]),
  ],
  octopus: [
    // 안녕 — 촉수를 번갈아 들어 흔들고 웃으며 깜빡.
    art('octopus/hello', 'hello', '안녕', [
      { ms: 200, pose: { moves: [{ ...LEFT_ARM, dy: -5 }] } },
      { ms: 200, pose: { moves: [{ ...RIGHT_ARM, dy: -5 }] } },
      { ms: 200, pose: { moves: [{ ...LEFT_ARM, dy: -5 }] } },
      { ms: 120, pose: { holes: BLINK, moves: [{ ...RIGHT_ARM, dy: -5 }] } },
      { ms: 280 },
    ]),
    // 휴 — 입김이 후 빠져나가고 몸이 털썩 내려앉는다.
    art('octopus/sigh', 'sigh', '휴', [
      {
        ms: 260,
        pose: { parts: { 0: { hidden: true }, 1: { hidden: true }, 2: { hidden: true } } },
      },
      {
        ms: 200,
        dy: 0.03,
        sx: 1.04,
        sy: 0.95,
        pose: { parts: { 0: { dx: 1 }, 1: { hidden: true }, 2: { hidden: true } } },
      },
      {
        ms: 200,
        dy: 0.04,
        sx: 1.05,
        sy: 0.94,
        pose: { parts: { 0: { dx: -1 }, 1: { dx: -1, dy: -1 }, 2: { dx: -1, dy: 1 } } },
      },
      {
        ms: 240,
        dy: 0.04,
        sx: 1.05,
        sy: 0.94,
        pose: { parts: { 0: { dx: -3 }, 1: { dx: -3, dy: -2 }, 2: { dx: -3, dy: 2 } } },
      },
      {
        ms: 300,
        dy: 0,
        sx: 1,
        sy: 1,
        pose: { parts: { 0: { hidden: true }, 1: { hidden: true }, 2: { hidden: true } } },
      },
    ]),
    // 깜짝 — 웅크렸다 펄쩍, !! 가 튀어나오고 눈동자가 위로 쏠린다.
    art('octopus/surprise', 'surprise', '깜짝', [
      {
        ms: 160,
        sx: 1.08,
        sy: 0.92,
        pose: { parts: { 2: { hidden: true }, 3: { hidden: true } } },
      },
      {
        ms: 160,
        dy: -0.22,
        sx: 0.94,
        sy: 1.08,
        pose: { parts: { 0: { dy: -1 }, 1: { dy: -1 }, 2: { dy: 3 }, 3: { hidden: true } } },
      },
      {
        ms: 140,
        dy: 0,
        sx: 1.06,
        sy: 0.94,
        pose: { parts: { 0: { dy: -1 }, 1: { dy: -1 }, 2: { dy: -1 }, 3: { dy: -1 } } },
      },
      { ms: 500, sx: 1, sy: 1 },
    ]),
    // 룰루 — 음표가 번갈아 떠오르고, 촉수 박자에 맞춰 몸을 흔든다.
    art('octopus/groove', 'groove', '룰루', [
      {
        ms: 220,
        tilt: -5,
        pose: { parts: { 1: { hidden: true } }, moves: [{ ...LEFT_ARM, dy: -2 }] },
      },
      { ms: 220, tilt: 0, pose: { parts: { 0: { dy: -2 }, 1: { dy: 2 } } } },
      {
        ms: 220,
        tilt: 5,
        pose: { parts: { 0: { hidden: true } }, moves: [{ ...RIGHT_ARM, dy: -2 }] },
      },
      { ms: 220, tilt: 0, pose: { parts: { 0: { dy: 2 }, 1: { dy: -2 } } } },
    ]),
  ],
} as const;

const MASTICON_STICKERS: readonly StickerDef[] = [
  {
    kind: 'sprite',
    // 좌우로 고개를 돌리며 몸을 흔든다 — 손 흔들기.
    id: 'hello',
    label: '안녕',
    keyframes: [
      { frame: 'idle_l_0', ms: 240, tilt: -10 },
      { frame: 'idle_r_0', ms: 240, tilt: 10 },
      { frame: 'idle_l_1', ms: 240, tilt: -10 },
      { frame: 'idle_r_1', ms: 240, tilt: 10 },
    ],
    rest: 'idle_r_0',
  },
  {
    kind: 'sprite',
    // 납작 엎드려 있다가 "!" → 펄쩍.
    id: 'surprise',
    label: '깜짝',
    keyframes: [
      { frame: 'wake_0', ms: 320 },
      { frame: 'wake_1', ms: 520 },
      { frame: 'wake_2', ms: 90, sx: 1.1, sy: 0.9 },
      { frame: 'wake_3', ms: 160, dy: -0.28, sx: 0.92, sy: 1.1 },
      { frame: 'wake_3', ms: 120, dy: 0, sx: 1.08, sy: 0.92 },
      { frame: 'idle_l_0', ms: 420 },
    ],
    rest: 'idle_l_0',
  },
  {
    kind: 'sprite',
    // 꾸벅꾸벅 zzz.
    id: 'sleepy',
    label: '졸려',
    keyframes: each(range('sleep_', 0, 5), 300),
    rest: 'sleep_3',
  },
  {
    kind: 'sprite',
    // 쏙 숨었다가 고개만 빼꼼.
    id: 'hide',
    label: '쏙',
    keyframes: [
      { frame: 'idle_l_0', ms: 260 },
      ...each(range('sink_', 0, 11), 55),
      { frame: 'sink_11', ms: 420 },
      ...each(range('sink_', 11, 7), 90),
      { frame: 'sink_7', ms: 600 },
    ],
    rest: 'sink_7',
  },
  {
    kind: 'sprite',
    // 아래에서 빼꼼 올라와 두리번.
    id: 'peek',
    label: '빼꼼',
    keyframes: [
      ...each(range('sink_l_', 11, 5), 80),
      { frame: 'sink_l_5', ms: 360, tilt: -6 },
      { frame: 'sink_l_5', ms: 360, tilt: 6 },
      { frame: 'sink_l_5', ms: 300 },
    ],
    rest: 'sink_l_5',
  },
  {
    kind: 'sprite',
    // 실눈 뜨고 몸을 배배 꼰다.
    id: 'shy',
    label: '부끄',
    keyframes: [
      { frame: 'sink_l_2', ms: 160 },
      { frame: 'sink_l_3', ms: 220, tilt: -7 },
      { frame: 'sink_l_3', ms: 220, tilt: 7 },
      { frame: 'sink_l_3', ms: 220, tilt: -7 },
      { frame: 'sink_l_3', ms: 220, tilt: 7 },
      { frame: 'sink_l_2', ms: 260 },
    ],
    rest: 'sink_l_3',
  },
  {
    kind: 'sprite',
    // 둠칫둠칫 — 좌우 번갈아 들썩.
    id: 'dance',
    label: '둠칫',
    keyframes: [
      { frame: 'idle_l_0', ms: 170, dy: 0 },
      { frame: 'idle_l_1', ms: 170, dy: -0.08, tilt: -6 },
      { frame: 'idle_r_0', ms: 170, dy: 0 },
      { frame: 'idle_r_1', ms: 170, dy: -0.08, tilt: 6 },
    ],
    rest: 'idle_l_0',
  },
  {
    kind: 'sprite',
    // 웅크렸다가 펄쩍 — 신나!
    id: 'yay',
    label: '신나',
    keyframes: [
      { frame: 'idle_r_1', ms: 160, sx: 1.16, sy: 0.84 },
      { frame: 'idle_r_0', ms: 170, dy: -0.4, sx: 0.9, sy: 1.12 },
      { frame: 'idle_r_0', ms: 130, dy: -0.46 },
      { frame: 'idle_r_0', ms: 150, dy: 0, sx: 0.94, sy: 1.06 },
      { frame: 'idle_r_1', ms: 120, sx: 1.14, sy: 0.86 },
      { frame: 'idle_r_0', ms: 220 },
    ],
    rest: 'idle_r_0',
  },
];

/** 판의 캐릭터 순서 — 라임 · 핑크 · 주황 · 문어. */
function mascot(character: MasticonId, ids: readonly MotionId[]): MascotStickerDef[] {
  return ids.map((id) => ({
    kind: 'mascot',
    id,
    label: MOTION_LABEL[id],
    character,
    ...MASCOT_MOTIONS[id],
  }));
}

const AVATAR_STICKERS: readonly AvatarStickerDef[] = MOTION_IDS.map((id) => ({
  kind: 'avatar',
  id,
  label: MOTION_LABEL[id],
  ...AVATAR_MOTIONS[id],
}));

/** 고양이 16개 — 공통 8가지 + 고양이만 하는 8가지. */
function cats(cat: CatLook): CatStickerDef[] {
  const base = { kind: 'cat', cat } as const;
  return [
    ...MOTION_IDS.map((id) => ({ ...base, id, label: MOTION_LABEL[id], ...AVATAR_MOTIONS[id] })),
    ...CAT_EXTRA_IDS.map((id) => ({
      ...base,
      id,
      label: CAT_EXTRA_LABEL[id],
      ...CAT_EXTRA_MOTIONS[id],
    })),
  ];
}

/**
 * 팩 순서 = 판의 탭 순서 — 내 아바타 · 고양이 2종이 맨 앞이다. 핑크 · 주황 · 문어에 더한 4개는 받은 그림과 겹치지 않는 움직임이다
 * (id 도 겹치지 않는다 — 팩 + id 로 찾는다).
 */
export const STICKER_PACKS: readonly StickerPack[] = [
  { id: 'avatar', label: '내 아바타', tint: 'lime', stickers: AVATAR_STICKERS },
  // 디자인이 정해진 고양이 2종 — 털색 · 무늬 · 눈 색은 아바타 고양이 꾸미기의 선택지(`cat-sprite`).
  {
    id: 'cat-cheese',
    label: '치즈냥',
    tint: 'orange',
    stickers: cats({ fur: 1, pattern: 'tabby', iris: 1 }),
  },
  {
    id: 'cat-tuxedo',
    label: '턱시도냥',
    tint: 'cream',
    stickers: cats({ fur: 3, pattern: 'tuxedo', iris: 0 }),
  },
  { id: 'masticon', label: '라임', tint: 'lime', stickers: MASTICON_STICKERS },
  {
    id: 'pink',
    label: '핑크',
    tint: 'pink',
    stickers: [...ART_STICKERS.pink, ...mascot('pink', ['hello', 'surprise', 'sleepy', 'love'])],
  },
  {
    id: 'orange',
    label: '주황',
    tint: 'orange',
    stickers: [...ART_STICKERS.orange, ...mascot('orange', ['hello', 'surprise', 'love', 'yay'])],
  },
  {
    id: 'octopus',
    label: '문어',
    tint: 'octopus',
    stickers: [...ART_STICKERS.octopus, ...mascot('octopus', ['huh', 'sleepy', 'love', 'sad'])],
  },
  { id: 'red', label: '빨강', tint: 'red', stickers: mascot('red', MOTION_IDS) },
  { id: 'cream', label: '크림', tint: 'cream', stickers: mascot('cream', MOTION_IDS) },
  { id: 'purple', label: '보라', tint: 'purple', stickers: mascot('purple', MOTION_IDS) },
  { id: 'teal', label: '청록', tint: 'teal', stickers: mascot('teal', MOTION_IDS) },
  { id: 'yellow', label: '노랑', tint: 'yellow', stickers: mascot('yellow', MOTION_IDS) },
];

export function findPack(pack: string): StickerPack | null {
  return STICKER_PACKS.find((p) => p.id === pack) ?? null;
}

export function findSticker(pack: string, id: string): StickerDef | null {
  return STICKER_PACKS.find((p) => p.id === pack)?.stickers.find((s) => s.id === id) ?? null;
}

/** 한 번 틀 때(처음 보일 때 · 누를 때) 연달아 도는 바퀴 수. */
export const STICKER_REPEATS = 3;

/** 한 바퀴 시간(ms). */
export function stickerCycleMs(def: StickerDef): number {
  return def.keyframes.reduce((sum, k) => sum + k.ms, 0);
}
