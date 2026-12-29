import { composeCat, type CatFrameId, type CatLayer, type CatLook } from '../cat/cat-sprite';
import { CAT_FRAME_LAYERS, type CatPart } from '../cat/cat-sprite-data';

export type Role = 'a' | 'b';
export type MotionRect = readonly [x: number, y: number, width: number, height: number];
export interface ColorRun {
  readonly color: string;
  readonly rects: MotionRect[];
}
export interface ChibiLook {
  readonly skin: string;
  readonly hair: string;
  readonly sleeve: (y: number) => string;
  readonly torso: (x: number, y: number) => string;
  readonly leg: (y: number) => string;
  readonly shoe: string;
  readonly back: readonly (readonly [number, number, number, number])[];
  readonly front: readonly (readonly [number, number, number, number])[];
  /**
   * CO-SHOW 캐릭터 (2026-11-12 · `chibi-pack.ts`) — 머리카락을 칸별 색으로 받는다. [x, y, 색].
   * 있으면 `back` · `front` 사각형 대신 이것을 같은 순서(뒷머리는 몸 아래, 앞머리는 얼굴 위)로 칠한다.
   */
  readonly hairCells?: {
    readonly back: readonly (readonly [number, number, string])[];
    readonly front: readonly (readonly [number, number, string])[];
  };
  /** CO-SHOW 캐릭터 — 눈 색. 없으면 INK. */
  readonly eye?: string;
  /** 고양이 (2026-11-15) — 있으면 사람 대신 손으로 찍은 고양이 프레임(cat/cat-sprite)으로 그린다. */
  readonly cat?: CatLook;
}
export type SceneLook = Readonly<Record<Role, ChibiLook>>;
type Arm = keyof typeof ARMS;
export interface Pose {
  a1?: Arm;
  a2?: Arm;
  legs?: 'stand' | 'w1' | 'w2' | 'jump';
  eye?: 'open' | 'blink' | 'happy' | 'wow';
  mouth?: 'none' | 'smile' | 'open' | 'shout';
  look?: number;
  sit?: boolean;
  droop?: number;
}
interface Painter {
  readonly look: SceneLook;
  /** 지금 그리는 장면과 시각 — 고양이가 장면에 맞는 프레임을 고르는 데 쓴다. */
  readonly scene: string;
  readonly t: number;
  /** 고양이 — 조금 뒤(t + DT) 각자의 x. 가는 쪽과 걸음을 정한다. */
  readonly ahead?: Partial<Record<Role, number>>;
  /** 있으면 그리지 않고 x 만 적는다(ahead 를 재는 용도). */
  readonly probe?: Partial<Record<Role, number>>;
  fillStyle: string;
  fillRect(x: number, y: number, w: number, h: number): void;
}
export const SCENE_WIDTH = 390,
  SCENE_HEIGHT = 844,
  SCENE_FLOOR = 746;
export const SCENE_FPS = 15;

export function mix(a: string, b: string, t: number) {
  const p = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const [x, y] = [p(a), p(b)];
  return (
    '#' +
    x
      .map((v, i) =>
        Math.round(v + (y[i] - v) * t)
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')
  );
}
export const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
export const seg = (t: number, a: number, b: number) => clamp((t - a) / (b - a));
export const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
export const inT = (t: number, a: number, b: number) => t >= a && t < b;
export const hopY = (t: number, a: number, b: number, h: number) =>
  inT(t, a, b) ? Math.sin(seg(t, a, b) * Math.PI) * h : 0;
export const P = 4,
  SW = 22,
  SH = 20,
  OFF = 2,
  W = 390,
  FLOOR = 746,
  INK = '#1d1d22';
export const LINE = 2,
  LINEC = '#e9e6dd'; // 얇은 외곽선: 2px, 한 칸의 절반

// ── 캐릭터 ──
export const CHAR: Readonly<Record<Role, ChibiLook>> = {
  a: {
    skin: '#fbdcc8',
    hair: '#1d1d22',
    sleeve: () => '#cdb796',
    torso: (x) => (x === 8 || x === 9 ? '#ffffff' : '#cdb796'),
    leg: (y) => (y === 14 ? '#8f8a6c' : y === 15 ? '#fbdcc8' : '#ffffff'),
    shoe: '#3a3a42',
    back: [[4, 13, 4, 13]],
    front: [
      [1, 1, 5, 12],
      [2, 2, 4, 13],
      [3, 3, 3, 14],
      [4, 4, 3, 7],
      [4, 4, 10, 14],
      [5, 5, 3, 5],
      [5, 5, 12, 14],
      [6, 13, 3, 4],
      [6, 13, 13, 14],
    ],
  },
  b: {
    skin: '#f3c6a5',
    hair: '#1d1d22',
    sleeve: (y) => (y === 12 ? '#ffffff' : '#2b3350'),
    torso: (x, y) => (y === 12 ? '#ffffff' : '#2b3350'),
    leg: () => '#4a4a55',
    shoe: '#1d1d22',
    back: [],
    front: [
      [1, 1, 5, 12],
      [2, 2, 4, 13],
      [3, 3, 4, 13],
      [4, 4, 4, 13],
      [5, 5, 4, 6],
      [5, 5, 8, 9],
      [5, 5, 11, 13],
      [6, 6, 4, 4],
      [6, 6, 13, 13],
    ],
  },
};
export const ARMS = {
  down: [
    [5, 10],
    [5, 11],
    [5, 12],
    [5, 13, 1],
  ],
  up: [
    [5, 10],
    [4, 9],
    [3, 8],
    [3, 7],
    [3, 6, 1],
  ],
  wave: [
    [5, 10],
    [4, 10],
    [3, 9],
    [2, 8],
    [1, 7, 1],
    [1, 6, 1],
  ],
  chin: [
    [5, 10],
    [5, 11],
    [6, 11],
    [7, 10],
    [7, 9, 1],
  ],
  cup: [
    [5, 10],
    [5, 9],
    [6, 9],
    [6, 8, 1],
    [7, 8, 1],
  ],
  pat: [
    [5, 10],
    [4, 9],
    [3, 8],
    [2, 7],
    [1, 6],
    [0, 5],
    [-1, 5, 1],
    [-1, 4, 1],
  ],
  pat2: [
    [5, 10],
    [4, 9],
    [3, 8],
    [2, 7],
    [1, 7],
    [0, 6],
    [-1, 6, 1],
    [-1, 5, 1],
  ],
  // 콕 찌르기 (2026-11-11 · features/poke) — 팔을 옆으로 쭉 뻗어 손끝이 몸 밖으로 나간다.
  poke: [
    [5, 10],
    [4, 10],
    [3, 10],
    [2, 10],
    [1, 10],
    [0, 10, 1],
    [-1, 10, 1],
  ],
} satisfies Record<string, [number, number, number?][]>;

export function cells(ch: ChibiLook, pose: Pose): (string | null)[][] {
  const p: Required<Pose> = {
    a1: 'down',
    a2: 'down',
    legs: 'stand',
    eye: 'open',
    mouth: 'none',
    look: 0,
    sit: false,
    droop: 0,
    ...pose,
  };
  const grid: (string | null)[][] = Array.from({ length: SH }, () =>
    Array<string | null>(SW).fill(null),
  );
  const put = (x: number, y: number, c: string) => {
    if (y >= 0 && y < SH && x + OFF >= 0 && x + OFF < SW) grid[y][x + OFF] = c;
  };
  const fill = (
    y0: number,
    y1: number,
    x0: number,
    x1: number,
    c: string | ((x: number, y: number) => string),
  ) => {
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) put(x, y, typeof c === 'function' ? c(x, y) : c);
  };
  const dy = p.sit ? 3 : 0,
    hy = dy + p.droop,
    hc = ch.hair,
    sk = ch.skin,
    L = ch.leg;
  if (ch.hairCells) ch.hairCells.back.forEach(([x, y, c]) => put(x, y + hy, c));
  else ch.back.forEach(([a, b, c, d]) => fill(a + hy, b + hy, c, d, mix(hc, '#000000', 0.2)));
  if (p.sit) {
    fill(17, 17, 6, 11, L(14));
    fill(17, 17, 4, 5, ch.shoe);
    fill(17, 17, 12, 13, ch.shoe);
  } else {
    fill(14, 14, 6, 11, L(14));
    const leg = (a: number, b: number, lift: boolean) => {
      if (!lift) {
        fill(15, 15, a, b, L(15));
        fill(16, 16, a, b, L(16));
        fill(17, 17, a, b, ch.shoe);
      } else {
        fill(15, 15, a, b, L(15));
        fill(16, 16, a, b, ch.shoe);
      }
    };
    const l = p.legs === 'w2' || p.legs === 'jump',
      r = p.legs === 'w1' || p.legs === 'jump';
    leg(6, 7, l);
    leg(10, 11, r);
  }
  for (let y = 10; y <= 13; y++) for (let x = 6; x <= 11; x++) put(x, y + dy, ch.torso(x, y));
  [
    [2, 2, 5, 12],
    [3, 8, 4, 13],
    [9, 9, 5, 12],
  ].forEach(([a, b, c, d]) => fill(a + hy, b + hy, c, d, sk));
  const E = (x: number, y: number, c = ch.eye ?? INK) => put(x + p.look, y + hy, c);
  if (p.eye === 'open') {
    E(6, 6);
    E(6, 7);
    E(11, 6);
    E(11, 7);
  }
  if (p.eye === 'blink') {
    E(6, 7);
    E(7, 7);
    E(10, 7);
    E(11, 7);
  }
  if (p.eye === 'happy') {
    E(6, 6);
    E(7, 7);
    E(11, 6);
    E(10, 7);
  }
  if (p.eye === 'wow') {
    E(6, 6);
    E(7, 6);
    E(6, 7);
    E(7, 7);
    E(10, 6);
    E(11, 6);
    E(10, 7);
    E(11, 7);
    put(6 + p.look, 6 + hy, '#ffffff');
    put(10 + p.look, 6 + hy, '#ffffff');
  }
  const blush = mix(sk, '#ff5d7a', 0.3);
  put(5, 8 + hy, blush);
  put(12, 8 + hy, blush);
  const m = p.mouth,
    MO = '#7a2638',
    k = p.look;
  if (m === 'smile') {
    put(8 + k, 8 + hy, MO);
    put(9 + k, 8 + hy, MO);
  }
  if (m === 'open') {
    fill(8 + hy, 8 + hy, 8 + k, 9 + k, MO);
    fill(9 + hy, 9 + hy, 8 + k, 9 + k, '#e8566b');
  }
  if (m === 'shout') {
    fill(7 + hy, 9 + hy, 7 + k, 10 + k, MO);
    fill(9 + hy, 9 + hy, 8 + k, 9 + k, '#e8566b');
  }
  if (ch.hairCells) ch.hairCells.front.forEach(([x, y, c]) => put(x, y + hy, c));
  else ch.front.forEach(([a, b, c, d]) => fill(a + hy, b + hy, c, d, hc));
  const arm = (t: Arm, side: number) =>
    ARMS[t].forEach(([x, y, h]) => {
      const X = side < 0 ? x : 17 - x;
      put(X, y + dy, h ? sk : ch.sleeve(y));
    });
  arm(p.a1, -1);
  arm(p.a2, 1);
  return grid;
}
// 외곽선은 원본처럼 여덟 방향으로 2px씩 밀어 합친다.
const spriteCache = new WeakMap<ChibiLook, Map<string, ColorRun[]>>();
export function sprite(ch: ChibiLook, pose: Pose): ColorRun[] {
  let cache = spriteCache.get(ch);
  if (!cache) {
    cache = new Map();
    spriteCache.set(ch, cache);
  }
  const key = JSON.stringify(pose);
  const saved = cache.get(key);
  if (saved) return saved;
  const runs = gridRuns(cells(ch, pose));
  // 걷기와 표정 조합만 보관해 긴 세션에서도 캐시가 커지지 않게 한다.
  if (cache.size >= 128) cache.clear();
  cache.set(key, runs);
  return runs;
}
function gridRuns(grid: readonly (readonly (string | null)[])[]): ColorRun[] {
  const w = grid[0].length * 2 + 2,
    h = grid.length * 2 + 2;
  const mask = new Uint8Array(w * h);
  grid.forEach((row, y) =>
    row.forEach((color, x) => {
      if (!color) return;
      for (let dy = 0; dy < 4; dy++)
        for (let dx = 0; dx < 4; dx++) mask[(y * 2 + dy) * w + x * 2 + dx] = 1;
    }),
  );
  const outline: MotionRect[] = [];
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const gx = Math.floor((x - 1) / 2),
        gy = Math.floor((y - 1) / 2);
      if (mask[y * w + x] && !grid[gy]?.[gx]) outline.push([x * LINE, y * LINE, LINE, LINE]);
    }
  const runs: ColorRun[] = [{ color: LINEC, rects: outline }];
  const byColor = new Map<string, MotionRect[]>();
  grid.forEach((row, y) =>
    row.forEach((color, x) => {
      if (!color) return;
      let rects = byColor.get(color);
      if (!rects) {
        rects = [];
        byColor.set(color, rects);
        runs.push({ color, rects });
      }
      rects.push([LINE + x * P, LINE + y * P, P, P]);
    }),
  );
  return runs;
}

// ── 고양이 (2026-11-15) — 시안 cat_sprites.py 프레임, 동선은 scenes.py ──
// 32 x 22 칸을 사람과 같은 P 로 그린다(앉은 키 17칸 = 사람 키). 발바닥 줄(20)을 사람 발(17)에, 머리
// 가운데(16열)를 사람 가운데(x + 44)에 맞춘다. 뒤집어도 같은 축이라 말풍선 자리가 그대로다.
const CAT_DX = -5,
  CAT_DY = -3,
  DT = 1 / 30;
// 옆모습은 4칸 바깥에 그린다 — 달려와 정면으로 앉을 때 머리가 덜 튄다(시안 fs).
const CAT_SIDE: ReadonlySet<CatFrameId> = new Set<CatFrameId>([
  'stand',
  'walk_1',
  'walk_2',
  'walk_3',
  'walk_4',
  'run_A',
  'run_B',
  'eat_A',
  'eat_B',
]);
const CAT_WALK = ['walk_1', 'walk_2', 'walk_3', 'walk_4'] as const;
// 앉은 꼬리는 늘 흔든다 (시안 SWAY, 12fps 한 장씩).
const SIT_TAILS: ReadonlySet<CatPart> = new Set<CatPart>(['tailA', 'tailB', 'tailB2', 'tailC']);
// prettier-ignore
const SWAY: readonly CatPart[] = [
  'tailA', 'tailA', 'tailA', 'tailB', 'tailB', 'tailB2', 'tailB2', 'tailB2',
  'tailB', 'tailB', 'tailA', 'tailA', 'tailC', 'tailC', 'tailC',
];
// 글자 소품은 장면이 따로 그린다 — 뒤집혀도 글자가 거꾸로 되지 않게.
const TEXT_PROPS: ReadonlySet<CatPart> = new Set<CatPart>(['qmark', 'bang', 'zS', 'zL', 'heartS']);

/** 프레임 이름, 또는 [이름, 머리 x 이동, 머리 y 이동] (사랑해: 서로 기대기). */
export type CatAct = CatFrameId | readonly [frame: CatFrameId, hx: number, hy: number];

const catCache = new Map<string, ColorRun[]>();
/**
 * 고양이 한 장. 사람 sprite() 와 같은 기준이라 drawChar 의 dx · dy 를 그대로 더한다.
 * tick = 꼬리 흔들기 박자, shift = 칸 단위 가로 이동.
 */
export function catSprite(cat: CatLook, act: CatAct, flip: boolean, tick = 0, shift = 0) {
  const [frame, hx, hy] = typeof act === 'string' ? [act, 0, 0] : act;
  const sideSway = frame === 'stand' || frame === 'eat_A' || frame === 'eat_B';
  const layers = CAT_FRAME_LAYERS[frame].flatMap((L): CatLayer[] => {
    if (L[0] === 'head') return [hx || hy ? ['head', L[1] + hx, L[2] + hy, L[3], L[4], L[5]] : L];
    const [, part, x, y] = L;
    if (TEXT_PROPS.has(part)) return [];
    if (SIT_TAILS.has(part)) return [['spr', SWAY[tick % SWAY.length], x, y]];
    if (sideSway && (part === 'stailA' || part === 'stailB'))
      return [['spr', Math.floor(tick / 4) % 2 ? 'stailB' : 'stailA', x, y]];
    return [L];
  });
  const key = JSON.stringify([cat, layers, flip, shift]);
  let runs = catCache.get(key);
  if (!runs) {
    const ox = (CAT_DX + shift) * P,
      oy = CAT_DY * P;
    runs = gridRuns(composeCat(layers, cat, flip)).map(({ color, rects }) => ({
      color,
      rects: rects.map(([x, y, w, h]): MotionRect => [x + ox, y + oy, w, h]),
    }));
    if (catCache.size >= 256) catCache.clear();
    catCache.set(key, runs);
  }
  return runs;
}

/**
 * 고양이 걸음 — 사람이 뛰는 자세(w1 · w2)이고 실제로 움직일 때만. v 는 초당 px.
 * 빠르면 달리기 두 장을 사람 다리 박자대로, 느리면 걷기 네 장을 간 거리로 골라 발이 미끄러지지 않는다.
 */
export function catGait(legs: Pose['legs'], v: number, x: number): CatFrameId | null {
  if ((legs !== 'w1' && legs !== 'w2') || Math.abs(v) < 24) return null;
  if (Math.abs(v) >= 150) return legs === 'w1' ? 'run_A' : 'run_B';
  const step = Math.floor((Math.sign(v) * x) / 10); // 10px = 2.5칸마다 한 장 (시안 gait)
  return CAT_WALK[((step % 4) + 4) % 4];
}

/**
 * sprite() 대신 쓰는 고양이 한 장. home = 원래 서는 쪽 — 왼쪽 자리는 오른쪽을 보고 옆모습을 왼쪽으로
 * 물린다. 걷는 중이면 가는 쪽을, 아니면 face(기본: 마주 보는 쪽)를 본다.
 */
export function catChar(
  cat: CatLook,
  pose: Pose,
  act: CatAct,
  x: number,
  v: number,
  home: 'left' | 'right',
  t: number,
  face = home === 'left' ? 1 : -1,
) {
  const walk = catGait(pose.legs, v, x);
  const frame = walk ?? (typeof act === 'string' ? act : act[0]);
  const shift = CAT_SIDE.has(frame) ? (home === 'left' ? -4 : 4) : 0;
  const tick = Math.floor(t * 12) + (home === 'left' ? 0 : 7);
  return catSprite(cat, walk ?? act, walk ? v < 0 : face < 0, tick, shift);
}

// 장면별 고양이 연기. 사람 자세(팔 · 눈 · 입)가 이미 장면 박자를 담고 있어 그것을 시안 프레임으로 바꾼다.
function catAct(scene: string, id: Role, t: number, p: Pose): CatAct {
  const arm = p.a1 && p.a1 !== 'down' ? p.a1 : (p.a2 ?? 'down'),
    beat = (hz: number) => Math.floor(t * hz) % 2 === 1,
    idle = p.eye === 'blink' ? 'sit_blink_closed' : 'sit_idle_A',
    nuzzle: CatAct = beat(4) ? ['love_B', 1, 1] : ['love_A', 1, 0];
  // 앞발 들기 · 내리기 두 장씩 (시안 wave_seq · ok_seq)
  const lift = (s: number, e: number, hold: CatFrameId): CatFrameId =>
    t < s + 0.07
      ? 'wave_raise1'
      : t < s + 0.14
        ? 'wave_raise2'
        : t >= e - 0.07
          ? 'wave_lower'
          : t >= e - 0.14
            ? 'wave_raise2'
            : hold;
  switch (scene) {
    case 'wave':
      return arm === 'down' ? idle : lift(0.55, 2.6, arm === 'wave' ? 'wave_A' : 'wave_B');
    case 'thanks': {
      if (arm === 'down') return idle;
      // 꾸벅 — 1초에 한 번 숙였다 든다
      const k = (t - 0.55) % 1;
      return k < 0.1 || inT(k, 0.7, 0.8) ? 'thanks_A' : k < 0.7 ? 'thanks_B' : 'sit_idle_A';
    }
    case 'sleep':
      // 졸린 눈 → 감은 눈 → 식빵 숨쉬기(귀 까딱) → 깨기
      if (!inT(t, 0.55, 2.6)) return idle;
      if (t < 1.15) return 'sit_blink_half';
      if (t < 1.55) return 'sit_blink_closed';
      if (t >= 2.5) return 'sit_blink_half';
      if (inT(t, 2.25, 2.33)) return 'sleep_flick';
      return Math.floor(t * 3 + (id === 'b' ? 1 : 0)) % 2 ? 'sleep_B' : 'sleep_A';
    case 'what':
      if (p.eye === 'wow') return 'what_B';
      if (arm === 'wave') return 'wave_A';
      return id === 'a' && inT(t, 0.55, 1.6) ? 'what_A' : idle;
    case 'love':
      return p.eye === 'happy' ? nuzzle : idle;
    case 'miss':
      return p.droop ? 'sit_ear_down' : arm === 'up' ? nuzzle : idle;
    case 'fight':
      return p.eye === 'happy' ? (arm === 'up' ? 'cheer_B' : 'cheer_A') : idle;
    case 'cheer':
      return p.eye === 'happy' ? (p.legs === 'jump' ? 'cheer_B' : 'cheer_A') : idle;
    case 'food':
      return p.sit ? (p.mouth === 'open' ? 'eat_B' : 'eat_A') : idle;
    case 'bday':
      if (p.eye !== 'happy') return idle;
      if (p.mouth === 'shout') return 'blow';
      if (arm === 'up') return beat(4) ? 'cheer_B' : 'cheer_A';
      return beat(3) ? 'laugh_B' : 'laugh_A';
    case 'laugh':
      return p.eye === 'happy' ? (p.legs === 'jump' ? 'laugh_A' : 'laugh_B') : idle;
    case 'ok':
      return arm === 'up' ? lift(0.55, 2, 'ok') : idle;
    case 'think':
      // 상대를 볼 땐 그냥 앉고, 딴 데를 볼 땐 갸웃
      return arm === 'chin' && p.look !== (id === 'a' ? 1 : -1) ? 'what_A' : idle;
    case 'callOut':
      return arm === 'cup' ? 'shout' : idle;
    case 'callIn':
      return p.eye === 'blink' ? 'sit_blink_closed' : 'what_A';
    case 'pat':
      if (p.sit) return p.droop ? 'thanks_B' : 'sit_blink_closed';
      return arm === 'pat' ? 'pat_A' : arm === 'pat2' ? 'pat_B' : idle;
  }
  return idle;
}

function drawChar(g: Painter, id: Role, pose: Pose, x: number, base: number) {
  if (g.probe) {
    g.probe[id] = x;
    return;
  }
  const dx = Math.round(x / P) * P - LINE,
    dy = Math.round((base - 18 * P) / P) * P - LINE;
  const { cat } = g.look[id];
  const runs = cat
    ? catChar(
        cat,
        pose,
        catAct(g.scene, id, g.t, pose),
        x,
        ((g.ahead?.[id] ?? x) - x) / DT,
        id === 'a' ? 'left' : 'right',
        g.t,
        // 기웃거리기는 화면 양끝을 오가서 보는 쪽이 바뀐다
        g.scene === 'callIn' ? pose.look : undefined,
      )
    : sprite(g.look[id], pose);
  for (const run of runs) {
    g.fillStyle = run.color;
    for (const [x, y, w, h] of run.rects) g.fillRect(x + dx, y + dy, w, h);
  }
}

// ── 픽셀 소품 ──
export const F: Readonly<Record<string, readonly string[]>> = {
  A: ['.###.', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  C: ['.###.', '#...#', '#....', '#....', '#....', '#...#', '.###.'],
  G: ['.###.', '#...#', '#....', '#.###', '#...#', '#...#', '.####'],
  H: ['#...#', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  I: ['.###.', '..#..', '..#..', '..#..', '..#..', '..#..', '.###.'],
  N: ['#...#', '#...#', '##..#', '#.#.#', '#..##', '#...#', '#...#'],
  O: ['.###.', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  R: ['####.', '#...#', '#...#', '####.', '#.#..', '#..#.', '#...#'],
  S: ['.####', '#....', '#....', '.###.', '....#', '....#', '####.'],
  T: ['#####', '..#..', '..#..', '..#..', '..#..', '..#..', '..#..'],
  // THANKS! (2026-11-10) — 같은 5x7 칸 글꼴.
  K: ['#...#', '#..#.', '#.#..', '##...', '#.#..', '#..#.', '#...#'],
  '!': ['..#..', '..#..', '..#..', '..#..', '..#..', '.....', '..#..'],
  '?': ['.###.', '#...#', '....#', '...#.', '..#..', '.....', '..#..'],
  // 잘자 (2026-11-13) — 머리 위로 떠오르는 Z.
  Z: ['#####', '....#', '...#.', '..#..', '.#...', '#....', '#####'],
  // LOVE · FIGHTING · MISS U · YUM · HBD (2026-11-13)
  B: ['####.', '#...#', '#...#', '####.', '#...#', '#...#', '####.'],
  D: ['####.', '#...#', '#...#', '#...#', '#...#', '#...#', '####.'],
  E: ['#####', '#....', '#....', '####.', '#....', '#....', '#####'],
  F: ['#####', '#....', '#....', '####.', '#....', '#....', '#....'],
  L: ['#....', '#....', '#....', '#....', '#....', '#....', '#####'],
  M: ['#...#', '##.##', '#.#.#', '#.#.#', '#...#', '#...#', '#...#'],
  U: ['#...#', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  V: ['#...#', '#...#', '#...#', '#...#', '#...#', '.#.#.', '..#..'],
  Y: ['#...#', '#...#', '.#.#.', '..#..', '..#..', '..#..', '..#..'],
  ' ': ['.....', '.....', '.....', '.....', '.....', '.....', '.....'],
  야: ['.##..#.', '#..#.##', '#..#.#.', '#..#.##', '.##..#.', '.....#.', '.....#.'],
};
function rows(
  g: Painter,
  rs: readonly string[],
  pal: Readonly<Record<string, string>>,
  x: number,
  y: number,
  p: number,
) {
  rs.forEach((r, j) => {
    for (let i = 0; i < r.length; i++) {
      const c = pal[r[i]];
      if (r[i] === '.' || !c) continue;
      g.fillStyle = c;
      g.fillRect(Math.round(x) + i * p, Math.round(y) + j * p, p, p);
    }
  });
}
const adv = (ch: string) => (ch === '야' ? 8 : 6);
function text(g: Painter, s: string, x: number, y: number, p: number, col: string) {
  let cx = x;
  for (const ch of s) {
    rows(g, F[ch], { '#': col }, cx, y, p);
    cx += adv(ch) * p;
  }
}
const textW = (s: string, p: number) => ([...s].reduce((a, c) => a + adv(c), 0) - 1) * p;
function balloon(g: Painter, s: string, cx: number, bottom: number, p = 2) {
  const w = textW(s, p) + 14,
    h = 7 * p + 12,
    x = Math.round(cx - w / 2),
    y = Math.round(bottom - h - 8);
  g.fillStyle = '#ffffff';
  g.fillRect(x + 3, y, w - 6, h);
  g.fillRect(x, y + 3, w, h - 6);
  const tx = Math.round(cx);
  g.fillRect(tx - 4, y + h, 8, 4);
  g.fillRect(tx - 1, y + h + 4, 4, 4);
  text(g, s, x + 7, y + 6, p, INK);
}
const STAR = ['...#...', '...#...', '.#####.', '#######', '..###..', '.##.##.', '.#...#.'];
const star = (g: Painter, x: number, y: number, p = 3, c = '#ffe45c') =>
  rows(g, STAR, { '#': c }, x, y, p);
function confetti(g: Painter, t: number, t0: number, t1: number, n = 52) {
  if (t < t0) return;
  const cols = ['#dcf563', '#ff6b8a', '#ffe45c', '#7fc8f0', '#b79cff', '#ffffff', '#3ac18e'];
  for (let i = 0; i < n; i++) {
    const sp = 240 + ((i * 53) % 170),
      x0 = (i * 83) % W,
      delay = (i * 0.07) % 1.1,
      tt = t - t0 - delay;
    if (tt < 0) continue;
    const yy = 110 + ((tt * sp) % (FLOOR - 104));
    if (t > t1 && yy < 300) continue;
    const xx = x0 + Math.sin(tt * 3 + i) * 10;
    g.fillStyle = cols[i % cols.length];
    g.fillRect(
      Math.round(xx / 2) * 2,
      Math.round(yy / 2) * 2,
      Math.floor(tt * 6 + i) % 2 ? 6 : 3,
      6,
    );
  }
}
function shoutWaves(g: Painter, t: number, x: number, y: number) {
  for (let i = 0; i < 3; i++) {
    const d = (t * 110 + i * 30) % 90,
      dx = Math.round((x - 16 - d) / 4) * 4,
      h = Math.round((6 + d * 0.26) / 4) * 4;
    if (d > 74) continue;
    g.fillStyle = '#dcf563';
    g.fillRect(dx, y - h, 4, h * 2);
    g.fillRect(dx + 4, y - h - 4, 4, 4);
    g.fillRect(dx + 4, y + h, 4, 4);
  }
}
export const run = (t: number) => (Math.floor(t * 10) % 2 ? 'w1' : 'w2');
export const blink = (t: number, o = 0) => ((t + o) % 1.9 < 0.13 ? 'blink' : 'open');

/** 서로 손을 흔드는 장면 — 말풍선 글자만 다르다(인사 HI! · 감사 THANKS!). */
function waveScene(label: string) {
  return {
    T: 3,
    space: 130,
    still: 1.5,
    draw(g: Painter, t: number) {
      const out = seg(t, 2.6, 3),
        ax = lerp(-100, 92, seg(t, 0, 0.5)) - out * 210,
        bx = lerp(W + 10, 210, seg(t, 0.05, 0.55)) + out * 210;
      const w = inT(t, 0.55, 2.6),
        wv = Math.floor(t * 5) % 2 ? 'up' : 'wave';
      const pose = (k: 'a1' | 'a2', look: number, o: number): Pose => ({
        [k]: w ? wv : 'down',
        legs: t < 0.55 || out > 0 ? run(t + o) : 'stand',
        look,
        eye: w ? 'happy' : 'open',
        mouth: w ? 'open' : 'none',
      });
      drawChar(g, 'a', pose('a1', 1, 0), ax, FLOOR);
      drawChar(g, 'b', pose('a2', -1, 0.05), bx, FLOOR);
      if (inT(t, 0.65, 2.45)) {
        // 고양이는 HI! 대신 NYA!
        const say = (r: Role) => (label === 'HI!' && g.look[r].cat ? 'NYA!' : label);
        balloon(g, say('a'), ax + 44, FLOOR - 72);
        balloon(g, say('b'), bx + 44, FLOOR - 72);
      }
    },
  };
}

const MOON = ['..###..', '.##....', '##.....', '##.....', '##.....', '.##....', '..###..'];

/** 잘자 (2026-11-13) — 둘이 들어와 NIGHT! 하고, 하품하며 눈을 감는다. 달 · 별 · 떠오르는 Z. */
const sleepScene = {
  T: 3,
  space: 130,
  still: 1.2,
  draw(g: Painter, t: number) {
    const out = seg(t, 2.6, 3),
      ax = lerp(-100, 92, seg(t, 0, 0.5)) - out * 210,
      bx = lerp(W + 10, 210, seg(t, 0.05, 0.55)) + out * 210;
    const on = inT(t, 0.55, 2.6),
      night = inT(t, 0.65, 1.55),
      yawn = inT(t, 1.55, 2.0),
      dozing = inT(t, 1.55, 2.6);
    if (on) {
      rows(g, MOON, { '#': '#ffe45c' }, W / 2 - 14, FLOOR - 210, 4);
      if (Math.floor(t * 3) % 2) star(g, W / 2 - 70, FLOOR - 186, 2);
      else star(g, W / 2 + 44, FLOOR - 196, 2);
    }
    const pose = (k: 'a1' | 'a2', look: number, o: number): Pose => ({
      [k]: night ? 'wave' : yawn ? 'up' : 'down',
      legs: t < 0.55 || out > 0 ? run(t + o) : 'stand',
      look,
      eye: dozing ? 'blink' : night ? 'happy' : 'open',
      mouth: yawn ? 'open' : night ? 'smile' : 'none',
    });
    drawChar(g, 'a', pose('a1', 1, 0), ax, FLOOR);
    drawChar(g, 'b', pose('a2', -1, 0.05), bx, FLOOR);
    if (night) {
      balloon(g, 'NIGHT!', ax + 44, FLOOR - 72);
      balloon(g, 'NIGHT!', bx + 44, FLOOR - 72);
    }
    if (dozing) {
      for (let k = 0; k < 3; k++) {
        const ph = (t * 0.9 + k / 3) % 1,
          y = FLOOR - 92 - ph * 56;
        text(g, 'Z', ax + 48 + ph * 14, y, 2, '#b79cff');
        text(g, 'Z', bx + 48 + ph * 14, y - 8, 2, '#b79cff');
      }
    }
  },
};

/**
 * 뭐해? (2026-11-13) — 한 명이 앉아 있으면 다른 한 명이 다가와 "?" 하고 기웃거린다. 앉아 있던
 * 쪽이 깜짝 놀라 "!" 하고 일어나 손을 흔든다.
 */
const whatScene = {
  T: 3,
  space: 120,
  still: 1.0,
  draw(g: Painter, t: number) {
    const out = seg(t, 2.6, 3),
      ax = lerp(-100, 104, seg(t, 0, 0.5)) - out * 220,
      bx = lerp(W + 10, 206, seg(t, 0.05, 0.4)) + out * 220;
    const asking = inT(t, 0.55, 1.6),
      caught = inT(t, 1.6, 2.6),
      seated = inT(t, 0.4, 1.6),
      peek = asking && Math.floor(t * 4) % 2 ? 4 : 0;
    drawChar(
      g,
      'a',
      {
        a1: caught ? 'wave' : 'down',
        legs: t < 0.55 || out > 0 ? run(t) : 'stand',
        look: asking ? (Math.floor(t * 2.5) % 2 ? 1 : 0) : 1,
        eye: caught ? 'happy' : blink(t),
        mouth: caught ? 'smile' : 'none',
      },
      ax + peek,
      FLOOR,
    );
    drawChar(
      g,
      'b',
      seated
        ? { sit: true, look: 0, eye: blink(t, 0.4) }
        : {
            a2: caught ? 'wave' : 'down',
            legs: t < 0.4 || out > 0 ? run(t + 0.05) : 'stand',
            look: -1,
            eye: caught ? 'wow' : 'open',
            mouth: caught ? 'open' : 'none',
          },
      bx,
      FLOOR,
    );
    if (asking) balloon(g, '?', ax + 44, FLOOR - 72, 3);
    if (inT(t, 1.6, 2.3)) balloon(g, '!', bx + 44, FLOOR - 72, 3);
  },
};

// ── 2026-11-13 장면 묶음: 사랑해 · 화이팅 · 보고 싶어 · 배고파 · 생일 · ㅋㅋㅋ · ㅇㅋ ──
const HEART = ['.##.##.', '#######', '#######', '.#####.', '..###..', '...#...'];
const heart = (g: Painter, x: number, y: number, p = 3, c = '#ff6b8a') =>
  rows(g, HEART, { '#': c }, x, y, p);
const BOWL = ['..rrrrr..', '.rrrrrrr.', 'bbbbbbbbb', '.bbbbbbb.', '..bbbbb..'];
const CAKE = [
  '..c...c...c..',
  '..c...c...c..',
  '.ppppppppppp.',
  'wwswwwwwswwww',
  'wwwwwswwwwwsw',
  'wwwwwwwwwwwww',
  'ggggggggggggg',
];
const FLAME = ['..f...f...f..', '..o...o...o..'];

/** 둘이 양쪽에서 걸어 들어와 마주 서고, 끝에 다시 나간다(인사 장면과 같은 동선). */
function pair(t: number, T: number, aStop = 92, bStop = 210) {
  const out = seg(t, T - 0.4, T),
    ax = lerp(-100, aStop, seg(t, 0, 0.5)) - out * 210,
    bx = lerp(W + 10, bStop, seg(t, 0.05, 0.55)) + out * 210,
    moving = t < 0.55 || out > 0;
  return { ax, bx, moving, on: !moving };
}

const loveScene = {
  T: 3,
  space: 130,
  still: 1.4,
  draw(g: Painter, t: number) {
    const { ax, bx, moving, on } = pair(t, 3, 84, 218);
    const pose = (look: number, o: number): Pose => ({
      legs: moving ? run(t + o) : 'stand',
      look,
      eye: on ? 'happy' : 'open',
      mouth: on ? 'smile' : 'none',
    });
    drawChar(g, 'a', pose(1, 0), ax, FLOOR);
    drawChar(g, 'b', pose(-1, 0.05), bx, FLOOR);
    if (!on) return;
    for (let k = 0; k < 5; k++) {
      const ph = (t * 0.7 + k / 5) % 1,
        x = (ax + bx) / 2 + 34 + Math.sin(ph * 6 + k) * 14,
        y = FLOOR - 40 - ph * 150;
      heart(g, x, y, ph < 0.15 ? 2 : 3);
    }
    if (inT(t, 0.65, 1.6)) balloon(g, 'LOVE', (ax + bx) / 2 + 44, FLOOR - 92);
  },
};

const fightScene = {
  T: 3,
  space: 140,
  still: 1.2,
  draw(g: Painter, t: number) {
    const { ax, bx, moving, on } = pair(t, 3);
    const pump = on && Math.floor(t * 4) % 2 === 0,
      jump = on ? hopY(t % 0.5, 0, 0.5, 18) : 0;
    const pose = (k: 'a1' | 'a2', look: number, o: number): Pose => ({
      [k]: on ? (pump ? 'up' : 'down') : 'down',
      legs: moving ? run(t + o) : jump > 2 ? 'jump' : 'stand',
      look,
      eye: on ? 'happy' : 'open',
      mouth: on ? 'shout' : 'none',
    });
    drawChar(g, 'a', pose('a1', 1, 0), ax, FLOOR - jump);
    drawChar(g, 'b', pose('a2', -1, 0.05), bx, FLOOR - jump);
    if (on) {
      balloon(g, 'FIGHTING!', (ax + bx) / 2 + 44, FLOOR - 100);
      if (pump) star(g, ax + 4, FLOOR - 120, 2);
      else star(g, bx + 60, FLOOR - 124, 2);
    }
  },
};

const missScene = {
  T: 3.2,
  space: 130,
  still: 2.2,
  draw(g: Painter, t: number) {
    const out = seg(t, 2.8, 3.2),
      run1 = seg(t, 1.3, 1.9),
      ax = lerp(lerp(-100, 20, seg(t, 0, 0.4)), 128, run1) - out * 240,
      bx = lerp(lerp(W + 10, 290, seg(t, 0.05, 0.45)), 178, run1) + out * 240;
    const sad = inT(t, 0.45, 1.3),
      hug = inT(t, 1.9, 2.8),
      moving = t < 0.45 || inT(t, 1.3, 1.9) || out > 0;
    const pose = (k: 'a1' | 'a2', look: number, o: number): Pose => ({
      [k]: hug ? 'up' : 'down',
      legs: moving ? run(t + o) : 'stand',
      look: sad ? 0 : look,
      eye: hug ? 'happy' : sad ? 'blink' : 'open',
      mouth: hug ? 'smile' : 'none',
      droop: sad ? 1 : 0,
    });
    drawChar(g, 'a', pose('a1', 1, 0), ax, FLOOR);
    drawChar(g, 'b', pose('a2', -1, 0.05), bx, FLOOR);
    if (inT(t, 0.55, 1.3)) balloon(g, 'MISS U', ax + 44, FLOOR - 72);
    if (hug) heart(g, (ax + bx) / 2 + 30, FLOOR - 110 - hopY(t, 1.9, 2.5, 10), 4);
  },
};

const foodScene = {
  T: 3,
  space: 130,
  still: 1.6,
  draw(g: Painter, t: number) {
    const { ax, bx, moving, on } = pair(t, 3, 100, 202);
    const chomp = on && Math.floor(t * 6) % 2 === 0;
    const pose = (look: number, o: number): Pose =>
      on
        ? { sit: true, look, eye: 'happy', mouth: chomp ? 'open' : 'smile' }
        : { legs: moving ? run(t + o) : 'stand', look };
    // 고양이는 제 그릇(eat 프레임)에 머리를 박는다 — 둘 다 고양이면 가운데 그릇은 뺀다.
    if (on && !(g.look.a.cat && g.look.b.cat)) {
      const cx = (ax + bx) / 2 + 26;
      rows(g, BOWL, { r: '#ffffff', b: '#e07a3f' }, cx, FLOOR - 22, 4);
      for (let k = 0; k < 3; k++) {
        const ph = (t * 1.2 + k / 3) % 1;
        g.fillStyle = '#d8d8d8';
        g.fillRect(
          Math.round((cx + 6 + k * 10) / 2) * 2,
          Math.round((FLOOR - 32 - ph * 26) / 2) * 2,
          2,
          6,
        );
      }
    }
    drawChar(g, 'a', pose(1, 0), ax, FLOOR);
    drawChar(g, 'b', pose(-1, 0.05), bx, FLOOR);
    if (inT(t, 1.1, 2.4)) balloon(g, 'YUM!', ax + 44, FLOOR - 66);
  },
};

const birthdayScene = {
  T: 3.2,
  space: 150,
  still: 1.2,
  draw(g: Painter, t: number) {
    const { ax, bx, moving, on } = pair(t, 3.2, 70, 232);
    const blown = t >= 1.9,
      cx = (ax + bx) / 2 + 44;
    const pose = (k: 'a1' | 'a2', look: number, o: number): Pose => ({
      [k]: blown && on ? 'up' : 'down',
      legs: moving ? run(t + o) : 'stand',
      look,
      eye: on ? 'happy' : 'open',
      mouth: on ? (inT(t, 1.6, 1.9) ? 'shout' : 'smile') : 'none',
    });
    if (on) {
      rows(
        g,
        CAKE,
        { c: '#7fc8f0', p: '#ff9fb5', w: '#fff3e0', s: '#ff6b8a', g: '#d0d0d8' },
        cx - 26,
        FLOOR - 28,
        4,
      );
      if (!blown)
        rows(
          g,
          Math.floor(t * 8) % 2 ? FLAME : FLAME.slice().reverse(),
          { f: '#ffe45c', o: '#ff9f40' },
          cx - 26,
          FLOOR - 36,
          4,
        );
    }
    drawChar(g, 'a', pose('a1', 1, 0), ax, FLOOR);
    drawChar(g, 'b', pose('a2', -1, 0.05), bx, FLOOR);
    if (inT(t, 0.6, 1.6)) balloon(g, 'HBD!', cx, FLOOR - 70);
    confetti(g, t, 1.9, 2.8, 36);
  },
};

const laughScene = {
  T: 2.6,
  space: 120,
  still: 1.0,
  draw(g: Painter, t: number) {
    const { ax, bx, moving, on } = pair(t, 2.6);
    const ha = on ? hopY(t % 0.3, 0, 0.3, 10) : 0,
      hb = on ? hopY((t + 0.15) % 0.3, 0, 0.3, 10) : 0;
    const pose = (look: number, o: number, h: number): Pose => ({
      a1: on ? 'chin' : 'down',
      legs: moving ? run(t + o) : h > 2 ? 'jump' : 'stand',
      look,
      eye: on ? 'happy' : 'open',
      mouth: on ? 'open' : 'none',
    });
    drawChar(g, 'a', pose(1, 0, ha), ax, FLOOR - ha);
    drawChar(g, 'b', pose(-1, 0.05, hb), bx, FLOOR - hb);
    if (on) {
      if (Math.floor(t * 3) % 2) balloon(g, 'HAHA', ax + 44, FLOOR - 76);
      else balloon(g, 'HAHA', bx + 44, FLOOR - 76);
    }
  },
};

const okScene = {
  T: 2.4,
  space: 120,
  still: 1.0,
  draw(g: Painter, t: number) {
    const { ax, bx, moving, on } = pair(t, 2.4);
    const wink = on && Math.floor(t * 3) % 2 === 0;
    drawChar(
      g,
      'a',
      {
        a1: on ? 'up' : 'down',
        legs: moving ? run(t) : 'stand',
        look: 1,
        eye: wink ? 'happy' : 'open',
        mouth: on ? 'smile' : 'none',
      },
      ax,
      FLOOR,
    );
    drawChar(
      g,
      'b',
      {
        a2: on ? 'up' : 'down',
        legs: moving ? run(t + 0.05) : 'stand',
        look: -1,
        eye: on ? 'happy' : 'open',
        mouth: on ? 'smile' : 'none',
      },
      bx,
      FLOOR,
    );
    if (inT(t, 0.6, 2.0)) {
      balloon(g, 'OK!', ax + 44, FLOOR - 72);
      balloon(g, 'OK!', bx + 44, FLOOR - 72);
    }
  },
};

// ── 장면 ─ 대화에 맞춰 왼쪽이 June, 오른쪽이 나 ──
export const SCENES = {
  wave: waveScene('HI!'),
  // 감사 · 고마워 (2026-11-10) — 인사와 같은 몸짓, 말풍선만 THANKS!.
  thanks: waveScene('THANKS!'),
  // 잘자 · 뭐해? (2026-11-13)
  sleep: sleepScene,
  what: whatScene,
  love: loveScene,
  fight: fightScene,
  miss: missScene,
  food: foodScene,
  bday: birthdayScene,
  laugh: laughScene,
  ok: okScene,
  think: {
    T: 3,
    space: 120,
    still: 1.5,
    draw(g: Painter, t: number) {
      const out = seg(t, 2.6, 3),
        ax = lerp(-100, 100, seg(t, 0, 0.4)) - out * 220,
        bx = lerp(W + 10, 204, seg(t, 0.05, 0.45)) + out * 220;
      const on = inT(t, 0.45, 2.6),
        s = on ? Math.sin((t - 0.45) * 3.4) : 0,
        step = on && Math.abs(Math.cos((t - 0.45) * 3.4)) > 0.45;
      // 고양이는 서성이지 않고 앉아서 갸웃한다 — 앉은 채 옆으로 미끄러지지 않게.
      const sa = g.look.a.cat ? 0 : s * 8,
        sb = g.look.b.cat ? 0 : s * 8;
      const la = on ? (Math.floor(t / 0.6) % 2 ? 1 : -1) : 1,
        lb = on ? (Math.floor((t + 0.3) / 0.6) % 2 ? -1 : 1) : -1;
      drawChar(
        g,
        'a',
        { a2: on ? 'chin' : 'down', legs: !on || step ? run(t) : 'stand', look: la, eye: blink(t) },
        ax - sa,
        FLOOR,
      );
      drawChar(
        g,
        'b',
        {
          a1: on ? 'chin' : 'down',
          legs: !on || step ? run(t + 0.1) : 'stand',
          look: lb,
          eye: blink(t, 0.7),
        },
        bx + sb,
        FLOOR,
      );
      if (on) {
        const a = Math.floor(t * 2.5) % 2 === 0,
          bob = Math.floor(t * 5) % 2 ? 4 : 0;
        text(g, '?', ax - sa + (a ? 28 : 40), FLOOR - 104 - bob, 3, '#dcf563');
        text(g, '?', bx + sb + (a ? 44 : 30), FLOOR - 104 - (4 - bob), 3, '#dcf563');
      }
    },
  },
  // 발신자 화면: 내가 "야!" 하고 부른다
  callOut: {
    T: 3,
    space: 130,
    still: 1.2,
    draw(g: Painter, t: number) {
      const out = seg(t, 2.6, 3),
        bx = lerp(W + 10, 232, seg(t, 0, 0.4)) + out * 180;
      const on = inT(t, 0.45, 2.6),
        jit = on && Math.floor(t * 12) % 2 ? 4 : 0;
      drawChar(
        g,
        'b',
        {
          a1: on ? 'cup' : 'down',
          a2: on ? 'cup' : 'down',
          legs: !on ? run(t) : 'stand',
          look: -1,
          eye: on ? 'happy' : 'open',
          mouth: on ? 'shout' : 'none',
        },
        bx + jit,
        FLOOR,
      );
      if (on) {
        shoutWaves(g, t, bx + 22, FLOOR - 44);
        if (Math.floor((t - 0.45) * 2.6) % 2 === 0) balloon(g, '야!', bx + 40, FLOOR - 72, 3);
      }
    },
  },
  // 수신자 화면: 상대 캐릭터가 화면 가장자리에서 기웃거린다
  callIn: {
    T: 3,
    space: 110,
    still: 0.75,
    draw(g: Painter, t: number) {
      if (t < 1.5) {
        const k = seg(t, 0.05, 0.4) - seg(t, 1.05, 1.4),
          wob = inT(t, 0.4, 1.05) && Math.floor(t * 5) % 2 ? 4 : 0;
        drawChar(g, 'b', { look: -1, eye: blink(t) }, lerp(W + 8, W - 64, k) - wob, FLOOR);
      } else {
        const k = seg(t, 1.55, 1.9) - seg(t, 2.55, 2.95),
          wob = inT(t, 1.9, 2.55) && Math.floor(t * 5) % 2 ? 4 : 0;
        drawChar(g, 'b', { look: 1, eye: blink(t, 0.8) }, lerp(-96, -24, k) + wob, FLOOR);
      }
    },
  },
  cheer: {
    T: 3.2,
    space: 165,
    still: 1.6,
    draw(g: Painter, t: number) {
      // 고양이는 만세 앞발이 양옆으로 넓어 두 칸씩 물러선다(겹치지 않고 하이파이브에서 닿게).
      const out = seg(t, 2.85, 3.2),
        ax = lerp(-100, 110, seg(t, 0, 0.35)) - out * 230 - (g.look.a.cat ? 8 : 0),
        bx = lerp(W + 10, 180, seg(t, 0.05, 0.4)) + out * 230 + (g.look.b.cat ? 8 : 0);
      const on = inT(t, 0.4, 2.85),
        five = inT(t, 1.35, 1.8);
      const aA = on && !five ? Math.abs(Math.sin((t - 0.4) * 5)) * 26 : 0,
        aB = on && !five ? Math.abs(Math.cos((t - 0.4) * 5)) * 26 : 0;
      const f = hopY(t, 1.35, 1.8, 30),
        ay = aA + f,
        by = aB + f;
      drawChar(
        g,
        'a',
        {
          a1: on ? (five ? 'down' : 'up') : 'down',
          a2: on ? 'up' : 'down',
          legs: !on ? run(t) : ay > 2 ? 'jump' : 'stand',
          look: 1,
          eye: on ? 'happy' : 'open',
          mouth: on ? 'open' : 'none',
        },
        ax,
        FLOOR - ay,
      );
      drawChar(
        g,
        'b',
        {
          a1: on ? 'up' : 'down',
          a2: on ? (five ? 'down' : 'up') : 'down',
          legs: !on ? run(t + 0.05) : by > 2 ? 'jump' : 'stand',
          look: -1,
          eye: on ? 'happy' : 'open',
          mouth: on ? 'open' : 'none',
        },
        bx,
        FLOOR - by,
      );
      confetti(g, t, 0.25, 2.75);
      if (inT(t, 1.5, 2)) {
        const k = seg(t, 1.5, 2);
        star(g, 186, FLOOR - 112, 3 + Math.round(k));
        [
          [-44, -6],
          [44, -6],
        ].forEach(([dx, dy]) => star(g, 192 + dx * (1 + k * 0.4), FLOOR - 112 + dy, 2));
      }
      if (on) {
        const s = 'CONGRATS!';
        text(g, s, W / 2 - textW(s, 3) / 2, FLOOR - 158, 3, '#dcf563');
      }
    },
  },
  pat: {
    T: 3.2,
    space: 115,
    still: 1.6,
    draw(g: Painter, t: number) {
      const out = seg(t, 2.8, 3.2),
        ax = lerp(-100, 112, seg(t, 0, 0.35)) - out * 230;
      // 고양이는 머리가 넓고 앞발이 짧다 — 고양이를 토닥이거나 고양이가 토닥일 땐 조금 떨어진다.
      const bStop = g.look.b.cat ? 170 : g.look.a.cat ? 162 : 150,
        bx = lerp(W + 10, bStop, seg(t, 0.2, 0.7)) + out * 260;
      const sit = inT(t, 0.4, 2.8),
        pat = inT(t, 0.75, 2.75),
        tok = Math.floor(t * 3.4) % 2;
      drawChar(
        g,
        'a',
        sit
          ? { sit: true, droop: pat && tok ? 1 : 0, eye: 'blink', look: 0 }
          : { legs: run(t), look: 1 },
        ax,
        FLOOR,
      );
      drawChar(
        g,
        'b',
        pat
          ? { a1: tok ? 'pat' : 'pat2', look: -1, eye: 'happy', mouth: 'smile' }
          : { legs: run(t + 0.05), look: -1 },
        bx,
        FLOOR,
      );
    },
  },
};

export type SceneId = keyof typeof SCENES;

/** 화면 밖으로 들어오고 나가는 부분은 캔버스처럼 잘라 낸다. 색 순서는 겹침 순서다. */
export function sceneFrame(sceneId: SceneId, t: number, look: SceneLook = CHAR): ColorRun[] {
  const runs: ColorRun[] = [];
  const tt = Number.isFinite(t) ? clamp(t, 0, SCENES[sceneId].T) : 0;
  // 고양이는 가는 쪽을 보고 간 거리만큼 걷는다 — 조금 뒤 자리를 먼저 재 둔다.
  let ahead: Partial<Record<Role, number>> | undefined;
  if (look.a.cat || look.b.cat) {
    ahead = {};
    const probe = { look, scene: sceneId, t: tt + DT, probe: ahead, fillStyle: INK, fillRect() {} };
    SCENES[sceneId].draw(probe, tt + DT);
  }
  const g: Painter = {
    look,
    scene: sceneId,
    t: tt,
    ahead,
    fillStyle: INK,
    fillRect(x, y, w, h) {
      const right = Math.min(SCENE_WIDTH, x + w),
        bottom = Math.min(SCENE_HEIGHT, y + h);
      x = Math.max(0, x);
      y = Math.max(0, y);
      if (right <= x || bottom <= y) return;
      let run = runs[runs.length - 1];
      if (!run || run.color !== this.fillStyle) {
        run = { color: this.fillStyle, rects: [] };
        runs.push(run);
      }
      run.rects.push([x, y, right - x, bottom - y]);
    },
  };
  SCENES[sceneId].draw(g, tt);
  return runs;
}
