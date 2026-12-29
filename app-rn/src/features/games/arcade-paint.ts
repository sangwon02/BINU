import type { ArcadeKind } from './arcade-engines';
import { ARCADE_COLOR, SPRITE, SPRITE_INK, type SpriteRows } from './components/sprites';
import { EMPTY_FRAME, type RenderFrame } from './render-frame';

/**
 * 오락실 3종 그리기 — 움직이는 것 전부를 **색마다 SVG 경로 하나**로 합친다.
 *
 * 처음엔 적 · 총알마다 자리(View)를 따로 깔고 Reanimated 로 옮겼다. 적 자리만 96개, 자리마다 움직임
 * 계산이 셋이라 화면마다 300개 넘게 돌았고, 움직이는 View 가 많을수록 UI 스레드가 밀려 실기기에서
 * 렉이 났다(2026-11). 경로로 합치면 계산은 색 수(10개 안팎)만큼만 돌고, 적이 늘어도 그대로이며
 * 자리가 모자라 안 보이는 적도 생기지 않는다.
 *
 * 경로의 좌표는 판의 칸이다 — 화면 크기는 SVG `viewBox` 가 맞춘다.
 */

type FrameList = 'foes' | 'foes1' | 'foes2' | 'items' | 'shots' | 'bombs' | 'booms';

export interface Paint {
  list: FrameList;
  color: string;
  /** 그림 두 모습. null 이면 상자 그대로 칠한다(총알 · 폭탄). */
  poses: readonly [Glyph, Glyph] | null;
}

/** 가로로 이어진 칸 묶음 `[x, y, 길이]` — 칸마다 그리면 경로가 몇 배로 길어진다. */
type Runs = readonly (readonly [number, number, number])[];

/**
 * 그림 한 모습을 미리 만든 경로 조각 — 첫 묶음의 자리(`x` · `y`)와, 그 뒤를 **상대 좌표**로 적은
 * 꼬리(`tail`). 물체 하나는 `M{자리}` + `tail` 이면 끝난다.
 *
 * 화면마다(초당 60 · 120번) 물체마다 묶음마다 숫자를 글자로 바꿔 이어 붙였더니 적이 많을 때 그것만으로
 * JS 스레드가 밀렸다(2026-11-09). 상대 좌표는 물체가 어디 있든 같으니 한 번만 만든다. `z` 로 닫으면
 * 지금 자리가 그 묶음의 시작으로 돌아가므로 다음 묶음은 시작끼리의 차이(`m`)로 옮긴다.
 */
export interface Glyph {
  x: number;
  y: number;
  tail: string;
}

function glyphOf(runs: Runs): Glyph {
  const [first, ...rest] = runs;
  if (!first) return { x: 0, y: 0, tail: '' };
  let tail = `h${first[2]}v1h${-first[2]}z`;
  let [px, py] = first;
  for (const [x, y, n] of rest) {
    tail += `m${x - px} ${y - py}h${n}v1h${-n}z`;
    px = x;
    py = y;
  }
  return { x: first[0], y: first[1], tail };
}

function runsOf(rows: SpriteRows, ink: string): Runs {
  const out: [number, number, number][] = [];
  rows.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      if (row[x] !== ink) {
        x += 1;
        continue;
      }
      const start = x;
      while (row[x] === ink) x += 1;
      out.push([start, y, x - start]);
    }
  });
  return out;
}

function paint(
  list: FrameList,
  poses: readonly [SpriteRows, SpriteRows],
  color: string,
  ink = '#',
): Paint {
  return {
    list,
    color,
    poses: [glyphOf(runsOf(poses[0], ink)), glyphOf(runsOf(poses[1], ink))],
  };
}

const still = (rows: SpriteRows): readonly [SpriteRows, SpriteRows] => [rows, rows];
const rect = (list: FrameList, color: string): Paint => ({ list, color, poses: null });
const RED_INK = SPRITE_INK.r ?? ARCADE_COLOR.red;

const SHOOTER_PAINTS: readonly Paint[] = [
  rect('shots', ARCADE_COLOR.white),
  rect('bombs', ARCADE_COLOR.red),
  paint('booms', still(SPRITE.boom), ARCADE_COLOR.yellow),
];

/** 게임마다 칠할 층. 뒤에 있는 층이 위에 그려진다. */
export const ARCADE_PAINTS: Record<ArcadeKind, readonly Paint[]> = {
  rush: [
    paint('foes', SPRITE.alienHorn, ARCADE_COLOR.magenta),
    paint('foes1', SPRITE.alienSaucer, ARCADE_COLOR.cyan),
    paint('foes2', SPRITE.alienEye, ARCADE_COLOR.green),
    paint('items', still(SPRITE.capsule), ARCADE_COLOR.yellow),
    ...SHOOTER_PAINTS,
  ],
  swarm: [
    paint('foes', SPRITE.raiderA, ARCADE_COLOR.yellow),
    paint('foes', SPRITE.raiderA, RED_INK, 'r'),
    paint('foes1', SPRITE.raiderB, ARCADE_COLOR.cyan),
    paint('foes2', SPRITE.raiderB, ARCADE_COLOR.magenta),
    ...SHOOTER_PAINTS,
  ],
  tower: [
    paint('foes', SPRITE.drone, ARCADE_COLOR.red),
    paint('items', still(SPRITE.gem), ARCADE_COLOR.yellow),
  ],
};

const tenth = (v: number) => Math.round(v * 10) / 10;

function layerPath(p: Paint, flat: readonly number[], pose: number): string {
  let d = '';
  const glyph = p.poses?.[pose];
  if (glyph && glyph.tail === '') return d;
  for (let i = 0; i + 3 < flat.length; i += 4) {
    if (glyph) {
      d += `M${tenth(flat[i]! + glyph.x)} ${tenth(flat[i + 1]! + glyph.y)}${glyph.tail}`;
    } else {
      const x = tenth(flat[i]!);
      const y = tenth(flat[i + 1]!);
      d += `M${x} ${y}h${flat[i + 2]}v${flat[i + 3]}h${-flat[i + 2]!}z`;
    }
  }
  return d;
}

/**
 * 그리기 값을 UI 스레드로 보낼 모양으로. 경로만 넘기고 숫자 배열은 비운다 — 화면마다 스레드를 건너는
 * 값이라 작을수록 좋다.
 */
export function toArcadePaint(kind: ArcadeKind, frame: RenderFrame): RenderFrame {
  return {
    ...EMPTY_FRAME,
    px: frame.px,
    py: frame.py,
    dim: frame.dim,
    scroll: frame.scroll,
    paths: ARCADE_PAINTS[kind].map((p) => layerPath(p, frame[p.list], frame.pose)),
  };
}
