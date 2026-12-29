import { sha256 } from '@noble/hashes/sha2.js';
import { utf8ToBytes } from '@noble/hashes/utils.js';

import { CLOTH, HAIRC, SKIN, type HairId, type OutfitId } from '../pixel-art';
import { chibiLookFromPack } from '../chibi-pack';
import { sanitizeRecipe, type PixelRecipe } from '../pixel-recipe';

import { CHAR, mix, type ChibiLook } from './scene-frame';

type HairTemplate = Pick<ChibiLook, 'back' | 'front'>;
type Clothes = Pick<ChibiLook, 'sleeve' | 'torso' | 'leg' | 'shoe'>;

// 짧은 장면에서도 긴 머리·묶은 머리·민 머리의 실루엣이 구분되게 한다.
const HAIR_TEMPLATES = {
  long: { back: CHAR.a.back, front: CHAR.a.front },
  short: { back: CHAR.b.back, front: CHAR.b.front },
  bald: { back: [], front: [] },
  buzz: {
    back: [],
    front: [
      [2, 2, 5, 12],
      [3, 3, 4, 13],
      [4, 4, 4, 5],
      [4, 4, 12, 13],
    ],
  },
  tied: {
    back: [
      [3, 5, 13, 16],
      [6, 11, 15, 16],
    ],
    front: [
      [0, 1, 8, 11],
      [1, 1, 5, 12],
      [2, 2, 4, 13],
      [3, 3, 4, 13],
      [4, 4, 4, 6],
      [4, 4, 11, 13],
      [5, 6, 4, 4],
      [5, 6, 13, 13],
    ],
  },
} as const satisfies Record<string, HairTemplate>;

const HAIR_TEMPLATE_BY_ID = {
  'long-straight': 'long',
  'long-c-curl': 'long',
  'hush-cut': 'long',
  bob: 'long',
  'see-through-bob': 'long',
  ponytail: 'tied',
  updo: 'tied',
  dandy: 'short',
  'side-part': 'short',
  'leaf-cut': 'short',
  'two-block-up': 'short',
  'buzz-cut': 'buzz',
  perm: 'short',
  shaved: 'bald',
  afro: 'short',
  dreads: 'long',
  'dreads-up': 'tied',
  'reggae-braids': 'long',
  cornrows: 'buzz',
  mohawk: 'tied',
} as const satisfies Record<HairId, keyof typeof HAIR_TEMPLATES>;

const WHITE = '#f2f0ea';
const BLACK = '#1d1d22';

// 작은 몸에서는 재단 대신 시안의 배색과 소매 길이로 옷을 구분한다.
const CLOTHES_BY_ID: Record<OutfitId, (main: string, skin: string) => Clothes> = {
  'tee-denim': (m, sk) => ({
    sleeve: (y) => (y <= 11 ? m : sk),
    torso: () => m,
    leg: () => '#3f5f96',
    shoe: WHITE,
  }),
  'hoodie-jogger': (m) => ({
    sleeve: () => m,
    torso: (x, y) => (y >= 12 && x >= 7 && x <= 10 ? mix(m, '#000000', 0.2) : m),
    leg: (y) => (y === 16 ? mix('#3a3a42', '#000000', 0.3) : '#3a3a42'),
    shoe: WHITE,
  }),
  'stripe-knit-slacks': (m) => ({
    sleeve: (y) => (y % 2 === 0 ? WHITE : m),
    torso: (_x, y) => (y % 2 === 0 ? WHITE : m),
    leg: () => '#34343c',
    shoe: BLACK,
  }),
  'tee-overall': (m, sk) => ({
    sleeve: (y) => (y <= 11 ? WHITE : sk),
    torso: (x, y) => (y >= 12 || x === 7 || x === 10 ? m : WHITE),
    leg: () => m,
    shoe: '#2a2a2e',
  }),
  'coach-wide': (m) => ({
    sleeve: () => m,
    torso: (x) => (x === 8 || x === 9 ? WHITE : m),
    leg: () => '#cdb796',
    shoe: BLACK,
  }),
  'blazer-shirt-slacks': (m) => ({
    sleeve: () => m,
    torso: (x, y) => ((x === 8 || x === 9) && y <= 11 ? WHITE : m),
    leg: () => m,
    shoe: BLACK,
  }),
  'varsity-black-jeans': (m) => ({
    sleeve: (y) => (y === 13 ? '#23232a' : WHITE),
    torso: (x, y) => (y === 13 ? '#23232a' : x === 8 || x === 9 ? WHITE : m),
    leg: () => '#23232a',
    shoe: WHITE,
  }),
  'belted-long-coat': (m) => ({
    sleeve: () => m,
    torso: (x, y) => (y === 12 || x === 9 ? mix(m, '#000000', 0.24) : m),
    leg: (y) => (y === 14 ? m : '#23232a'),
    shoe: '#3a2a22',
  }),
  'cardigan-shorts': (m, sk) => ({
    sleeve: () => m,
    torso: (x) => (x === 8 || x === 9 ? WHITE : m),
    leg: (y) => (y === 14 ? '#9a9478' : y === 15 ? sk : WHITE),
    shoe: '#2a2a2e',
  }),
  'track-suit': (m) => ({
    sleeve: (y) => (y === 12 ? WHITE : m),
    torso: (x) => (x === 9 ? WHITE : m),
    leg: () => m,
    shoe: WHITE,
  }),
};

export function chibiLookFromRecipe(recipe: PixelRecipe): ChibiLook {
  const safe = sanitizeRecipe(recipe);
  // CO-SHOW 캐릭터를 골랐으면 그 칸 데이터로 그린다 (2026-11-12)
  if (safe.chibi) return chibiLookFromPack(safe.chibi);
  const skin = SKIN[safe.skin];
  const human: ChibiLook = {
    skin,
    hair: HAIRC[safe.hairC],
    ...HAIR_TEMPLATES[HAIR_TEMPLATE_BY_ID[safe.hair]],
    ...CLOTHES_BY_ID[safe.outfit](CLOTH[safe.cloth], skin),
  };
  // 고양이 (2026-11-15) — 장면이 cat 을 보고 고양이 프레임으로 그린다. 사람 칸은 그대로 둔다.
  return safe.cat ? { ...human, cat: safe.cat } : human;
}

// 옵션이 추가되어도 기존 사용자의 기본 모습이 다시 뽑히지 않게 풀을 고정한다.
const DEFAULT_POOL_V1 = {
  skin: [0, 1, 2, 3, 4],
  hair: [
    'long-straight',
    'long-c-curl',
    'hush-cut',
    'bob',
    'see-through-bob',
    'ponytail',
    'updo',
    'dandy',
    'side-part',
    'leaf-cut',
    'two-block-up',
    'buzz-cut',
    'perm',
    'shaved',
    'afro',
    'dreads',
    'dreads-up',
    'reggae-braids',
    'cornrows',
    'mohawk',
  ],
  hairC: [0, 1, 2, 3, 4, 5, 6, 7],
  eye: ['soft', 'sharp', 'sleepy', 'button', 'small'],
  iris: [0, 1, 2, 3, 4, 5, 6, 7],
  outfit: [
    'tee-denim',
    'hoodie-jogger',
    'stripe-knit-slacks',
    'tee-overall',
    'coach-wide',
    'blazer-shirt-slacks',
    'varsity-black-jeans',
    'belted-long-coat',
    'cardigan-shorts',
    'track-suit',
  ],
  cloth: [0, 1, 2, 3, 4, 5, 6, 7],
  tile: [0, 1, 2, 3, 4, 5],
  blush: [0, 1, 2],
} as const;
const DEFAULT_SALT_V1 = 'binu.character.default.v1\n';

export function defaultRecipeFor(username: string): PixelRecipe {
  const normalized = username.trim().toLowerCase().normalize('NFC');
  const digest = sha256(utf8ToBytes(DEFAULT_SALT_V1 + normalized));
  const pick = <T>(pool: readonly T[], byte: number): T => pool[byte % pool.length];
  return {
    skin: pick(DEFAULT_POOL_V1.skin, digest[0]),
    hair: pick(DEFAULT_POOL_V1.hair, digest[1]),
    hairC: pick(DEFAULT_POOL_V1.hairC, digest[2]),
    eye: pick(DEFAULT_POOL_V1.eye, digest[3]),
    iris: pick(DEFAULT_POOL_V1.iris, digest[4]),
    outfit: pick(DEFAULT_POOL_V1.outfit, digest[5]),
    cloth: pick(DEFAULT_POOL_V1.cloth, digest[6]),
    tile: pick(DEFAULT_POOL_V1.tile, digest[7]),
    blush: pick(DEFAULT_POOL_V1.blush, digest[8]),
  };
}
