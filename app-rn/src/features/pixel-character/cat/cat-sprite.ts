/**
 * 고양이 아바타 (2026-11-15) — 손으로 찍은 32 x 22 스프라이트(cat-sprite-data.ts, 시안에서 생성)를
 * 고른 털색 · 무늬 · 눈 색으로 칠하고 사람 아바타와 같은 finish()(음영 · 컬러 외곽선)를 씌운다.
 * 칸 단위로 시안(Python)과 같은지 `__tests__/cat-sprite.test.ts` 의 골든이 지킨다.
 */
import { finish, mix, type Cell, type PixelGrid } from '../pixel-art';
import {
  CAT_EARS,
  CAT_FACES,
  CAT_FRAME_LAYERS,
  CAT_HEAD,
  CAT_PARTS,
  type CatEars,
  type CatFace,
  type CatFrameId,
  type CatLayer,
} from './cat-sprite-data';

export type { CatFrameId, CatLayer } from './cat-sprite-data';

export const CAT_WIDTH = 32;
export const CAT_HEIGHT = 22;
/** 발바닥 줄 — 모든 프레임이 이 줄에 선다. */
export const CAT_FLOOR = 20;

export type CatPatternId = 'tabby-white' | 'tabby' | 'tuxedo' | 'solid';
/** 저장하는 고양이 조합 (recipe.cat). 털색 · 눈 색은 번호, 무늬는 ASCII id. */
export type CatLook = { fur: number; pattern: CatPatternId; iris: number };

/** 털색: 바탕 · 줄무늬 · 밝은 털(줄무늬 고양이 주둥이). dark 면 눈동자 · 감은 눈 선을 밝게 칠한다. */
export const CAT_FUR: readonly {
  readonly fur: string;
  readonly stripe: string;
  readonly light: string;
  readonly dark?: true;
}[] = [
  { fur: '#9c9ba3', stripe: '#7e7d88', light: '#d1cfce' }, // 회색
  { fur: '#e3a05a', stripe: '#b86a2c', light: '#f8e2bd' }, // 치즈
  { fur: '#ead6b4', stripe: '#c9a77c', light: '#f0e6d4' }, // 크림
  { fur: '#3a3540', stripe: '#26222b', light: '#726d73', dark: true }, // 검정
  { fur: '#f1eee7', stripe: '#d8d2c7', light: '#f3f0e9' }, // 흰색
  { fur: '#8b6650', stripe: '#5c4130', light: '#c0ac9d' }, // 갈색
  { fur: '#b9bcc4', stripe: '#7e8390', light: '#dcdcdb' }, // 은색
];
export const CAT_PATTERN_IDS: readonly CatPatternId[] = ['tabby-white', 'tabby', 'tuxedo', 'solid'];
export const CAT_IRIS: readonly string[] = ['#a6d64e', '#f2d24a', '#5aa0e0', '#c97a36', '#7cc0a8'];
export const DEFAULT_CAT: Readonly<CatLook> = Object.freeze({
  fur: 0,
  pattern: 'tabby-white',
  iris: 0,
});
export const CAT_FRAMES = Object.keys(CAT_FRAME_LAYERS) as CatFrameId[];

// 시안(Python round)은 .5 를 짝수 쪽으로 반올림한다 — 같은 규칙으로 섞어야 칸 색이 시안과 똑같다.
const roundHalfEven = (v: number) => {
  const r = Math.round(v);
  return r - v === 0.5 && r % 2 !== 0 ? r - 1 : r;
};
const tint = (a: string, b: string, t: number) => mix(a, b, t, roundHalfEven);

const WHITE = '#f4f1ea';
const SHADE = '#17121f';
const PUPIL = '#2a2330';
const DARK_LINE = '#958da3';
const FIXED: Readonly<Record<string, string>> = {
  k: '#221b28',
  p: '#f0a0a8',
  m: '#b8455a',
  b: '#f08a9a',
  // 소품
  H: '#ec5a74',
  h: '#ffb3c1',
  Y: '#fff1a8',
  B: '#7fb6e8',
  F: '#d9925a',
  C: '#fff6e6',
  G: '#a8683a',
  P: '#9b7be0',
};

/** 스프라이트 글자 → 색. 글자 뜻은 시안 cat_sprites.py 의 palette() 와 같다. */
export function catPalette(look: CatLook): Record<string, string> {
  const c = CAT_FUR[look.fur] ?? CAT_FUR[0];
  const iris = CAT_IRIS[look.iris] ?? CAT_IRIS[0];
  const { fur } = c;
  const striped = look.pattern === 'tabby-white' || look.pattern === 'tabby';
  const stripe = striped ? c.stripe : fur;
  // 흰 무늬(주둥이 · 가슴 · 발)는 흰색, 아니면 줄무늬는 밝은 털 · 단색은 그보다 덜 밝은 털
  const muzzle =
    look.pattern === 'tabby-white' || look.pattern === 'tuxedo'
      ? WHITE
      : striped
        ? c.light
        : tint(fur, c.light, 0.5);
  return {
    ...FIXED,
    f: fur,
    s: stripe,
    w: muzzle,
    q: muzzle,
    t: look.pattern === 'tuxedo' ? WHITE : stripe,
    d: tint(fur, SHADE, 0.45),
    D: tint(fur, SHADE, 0.3),
    Q: tint(muzzle, SHADE, 0.25),
    S: tint(stripe, SHADE, 0.3),
    e: iris,
    E: c.dark ? iris : PUPIL,
    L: c.dark ? DARK_LINE : PUPIL,
  };
}

function headCells(face: CatFace, ears: CatEars, tilt: number): [number, number, string][] {
  const g = new Map<string, [number, number, string]>();
  CAT_HEAD.forEach((r, y) =>
    [...r].forEach((ch, x) => {
      if (ch !== '.') g.set(`${x},${y}`, [x, y, ch]);
    }),
  );
  for (const [x, y, ch] of [...CAT_EARS[ears], ...CAT_FACES[face]]) {
    if (ch === null) g.delete(`${x},${y}`);
    else g.set(`${x},${y}`, [x, y, ch]);
  }
  const cells = [...g.values()];
  // 1px 갸웃: 오른쪽 반(6..10열)만 한 칸 위로
  return tilt ? cells.map(([x, y, ch]) => [x, x >= 6 ? y - 1 : y, ch]) : cells;
}

/**
 * 레이어를 차례로 찍고(뒤가 앞을 덮는다) 마무리한다. 장면이 꼬리 · 머리 자리를 바꿔 낄 때 쓴다.
 * flip 은 음영 · 외곽선 전에 뒤집어서, 마주 본 고양이도 오른쪽 · 아래가 어둡다.
 */
export function composeCat(layers: readonly CatLayer[], look: CatLook, flip = false): PixelGrid {
  const pal = catPalette(look);
  let G: PixelGrid = Array.from({ length: CAT_HEIGHT }, () => Array<Cell>(CAT_WIDTH).fill(null));
  const put = (x: number, y: number, ch: string) => {
    if (ch !== '.' && x >= 0 && x < CAT_WIDTH && y >= 0 && y < CAT_HEIGHT) G[y][x] = pal[ch];
  };
  for (const L of layers) {
    if (L[0] === 'spr') {
      const [, part, x0, y0] = L;
      CAT_PARTS[part].forEach((r, j) => [...r].forEach((ch, i) => put(x0 + i, y0 + j, ch)));
    } else {
      const [, x0, y0, face, ears, tilt = 0] = L;
      headCells(face, ears, tilt).forEach(([x, y, ch]) => put(x0 + x, y0 + y, ch));
    }
  }
  if (flip) G = G.map((r) => r.slice().reverse());
  return finish(G, roundHalfEven);
}

const cache = new Map<string, PixelGrid>();

/** 이름 붙은 프레임 한 장. 같은 (조합, 프레임, flip) 은 같은 격자를 돌려준다 — 고치지 말고 읽기만. */
export function renderCatFrame(frame: CatFrameId, look: CatLook, flip = false): PixelGrid {
  const key = `${frame}|${look.fur}|${look.pattern}|${look.iris}|${flip ? 1 : 0}`;
  let grid = cache.get(key);
  if (!grid) {
    grid = composeCat(CAT_FRAME_LAYERS[frame], look, flip);
    // 조합을 이것저것 눌러 봐도 캐시가 끝없이 커지지 않게 (받아 간 격자는 그대로 쓸 수 있다)
    if (cache.size >= 512) cache.clear();
    cache.set(key, grid);
  }
  return grid;
}
