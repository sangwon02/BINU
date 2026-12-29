import {
  BLUSH,
  CLOTH,
  EYE_IDS,
  HAIR_IDS,
  HAIRC,
  IRISC,
  OUTFIT_IDS,
  PRESETS,
  SKIN,
  TILE,
  type PixelLook,
} from './pixel-art';
import { CAT_FUR, CAT_IRIS, CAT_PATTERN_IDS, DEFAULT_CAT, type CatLook } from './cat/cat-sprite';
import { sanitizeChibiPack, type ChibiPack } from './chibi-pack';

/**
 * 저장하는 캐릭터 조합. 머리 · 눈 · 옷은 ASCII id, 나머지는 팔레트 번호.
 * `chibi` (2026-11-12) — CO-SHOW 에서 받은 캐릭터를 골랐으면 그 칸 데이터. 채팅 모션 · 콕 화면 ·
 * 프로필 사진이 옵션 조합 대신 이것으로 그린다. 옵션을 다시 고르면 빠진다.
 * `cat` (2026-11-15) — 고양이 아바타(cat/cat-sprite.ts). 있으면 사람 대신 고양이로 그린다. 이 칸을
 * 모르는 옛 앱은 버리고 사람 조합으로 그린다(사람 칸은 그대로 남아 있다).
 */
export type PixelRecipe = Required<PixelLook> & { chibi?: ChibiPack; cat?: CatLook };

/** 시안의 시작 상태. 저장값이 망가졌을 때 칸별로 이 값으로 돌아간다. */
export const DEFAULT_RECIPE: Readonly<PixelRecipe> = Object.freeze({ ...PRESETS[1], blush: 1 });

function pickId<T extends string>(value: unknown, ids: readonly T[], fallback: T): T {
  return ids.includes(value as T) ? (value as T) : fallback;
}

function pickIndex(value: unknown, palette: readonly unknown[], fallback: number): number {
  return Number.isInteger(value) && (value as number) >= 0 && (value as number) < palette.length
    ? (value as number)
    : fallback;
}

/**
 * 저장값을 안전한 조합으로 고친다. 다음 빌드에서 옵션이 바뀌어도(다운그레이드 포함) 앱이
 * 죽지 않게, 틀린 칸만 시작 상태로 돌리고 멀쩡한 칸은 그대로 둔다.
 */
export function sanitizeRecipe(input: unknown): PixelRecipe {
  const raw = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
  const d = DEFAULT_RECIPE;
  const chibi = sanitizeChibiPack(raw.chibi);
  // 둘 다 오면(망가진 값) 어디서나 이기는 CO-SHOW 캐릭터만 남긴다 — 편집 화면 탭이 엇갈리지 않게
  const cat = chibi ? undefined : sanitizeCat(raw.cat);
  return {
    ...(chibi ? { chibi } : {}),
    ...(cat ? { cat } : {}),
    skin: pickIndex(raw.skin, SKIN, d.skin),
    hair: pickId(raw.hair, HAIR_IDS, d.hair),
    hairC: pickIndex(raw.hairC, HAIRC, d.hairC),
    eye: pickId(raw.eye, EYE_IDS, d.eye),
    iris: pickIndex(raw.iris, IRISC, d.iris),
    outfit: pickId(raw.outfit, OUTFIT_IDS, d.outfit),
    cloth: pickIndex(raw.cloth, CLOTH, d.cloth),
    tile: pickIndex(raw.tile, TILE, d.tile),
    blush: pickIndex(raw.blush, BLUSH, d.blush),
  };
}

/** 고양이 칸 — 객체가 아니면 없는 것(사람), 틀린 칸만 기본값으로. 예전 시안의 eye 칸은 버린다. */
export function sanitizeCat(input: unknown): CatLook | undefined {
  if (typeof input !== 'object' || input === null) return undefined;
  const raw = input as Record<string, unknown>;
  const d = DEFAULT_CAT;
  return {
    fur: pickIndex(raw.fur, CAT_FUR, d.fur),
    pattern: pickId(raw.pattern, CAT_PATTERN_IDS, d.pattern),
    iris: pickIndex(raw.iris, CAT_IRIS, d.iris),
  };
}

/** 고양이 랜덤 조합 (랜덤 버튼이 고양이일 때). */
export function randomCat(random: () => number = Math.random): CatLook {
  const index = (list: readonly unknown[]) => Math.floor(random() * list.length);
  return {
    fur: index(CAT_FUR),
    pattern: CAT_PATTERN_IDS[index(CAT_PATTERN_IDS)],
    iris: index(CAT_IRIS),
  };
}

/** 시안의 `랜덤 조합` 과 같은 뽑기. 뽑는 순서도 같다. `random` 은 테스트에서 주입한다. */
export function randomRecipe(random: () => number = Math.random): PixelRecipe {
  const index = (list: readonly unknown[]) => Math.floor(random() * list.length);
  const item = <T>(list: readonly T[]) => list[index(list)];
  return {
    skin: index(SKIN),
    blush: index(BLUSH),
    hair: item(HAIR_IDS),
    hairC: index(HAIRC),
    outfit: item(OUTFIT_IDS),
    cloth: index(CLOTH),
    eye: item(EYE_IDS),
    iris: index(IRISC),
    tile: index(TILE),
  };
}
