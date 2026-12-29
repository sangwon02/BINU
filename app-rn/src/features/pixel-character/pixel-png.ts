import { encodeRgbPng, hexToRgb } from '@/features/masticon-maker/maker-png';

import { DEFAULT_CAT, renderCatFrame, type CatFrameId, type CatLook } from './cat/cat-sprite';
import { compose, GRID_WIDTH, TILE, type PixelGrid } from './pixel-art';
import { chibiLookFromPack } from './chibi-pack';
import { coshowOriginalOf, cropGrid, originalHeadCrop } from './coshow-originals';
import { sprite } from './motion/scene-frame';
import type { PixelRecipe } from './pixel-recipe';

/**
 * 캐릭터를 프로필 사진용 PNG 로 — 머리와 어깨만.
 *
 * 256×256 · 정수 칸 크기를 지켜야 한다: 서버가 256 JPEG 로 다시 인코딩하면서 LANCZOS 로
 * 줄이므로, 크기가 다르면 칸 경계가 번진다. 압축 없는 RGB 라 크기는 약 197KB 로 고정이다.
 */

export const PROFILE_PNG_SIZE = 256;
const PROFILE_ROWS = 24;
const CELL_PX = 10;
const MARGIN_X = (PROFILE_PNG_SIZE - GRID_WIDTH * CELL_PX) / 2;
// 어깨가 아래 끝에 닿도록 남는 16px 은 모두 위로 보낸다.
const MARGIN_TOP = PROFILE_PNG_SIZE - PROFILE_ROWS * CELL_PX;

/**
 * CO-SHOW 캐릭터(`recipe.chibi`, 2026-11-12) — 채팅 모션 캐릭터 전신을 3배로 (칸 4px x 3 = 12px).
 * 92x84 그림이 276x252 가 되므로 좌우 10px 씩 잘린다(팔 끝 여백뿐이다).
 */
const CHIBI_SCALE = 3;
function renderChibiPng(recipe: PixelRecipe): Uint8Array {
  const size = PROFILE_PNG_SIZE;
  const rgb = new Uint8Array(size * size * 3);
  const [bgR, bgG, bgB] = hexToRgb(TILE[recipe.tile]);
  for (let o = 0; o < rgb.length; o += 3) {
    rgb[o] = bgR;
    rgb[o + 1] = bgG;
    rgb[o + 2] = bgB;
  }
  const ox = -10,
    oy = 2;
  for (const run of sprite(chibiLookFromPack(recipe.chibi!), { mouth: 'smile' })) {
    const [r, g, b] = hexToRgb(run.color);
    for (const [rx, ry, rw, rh] of run.rects) {
      const x0 = Math.max(0, ox + rx * CHIBI_SCALE),
        x1 = Math.min(size, ox + (rx + rw) * CHIBI_SCALE);
      const y0 = Math.max(0, oy + ry * CHIBI_SCALE),
        y1 = Math.min(size, oy + (ry + rh) * CHIBI_SCALE);
      for (let y = y0; y < y1; y += 1)
        for (let x = x0; x < x1; x += 1) {
          const o = (y * size + x) * 3;
          rgb[o] = r;
          rgb[o + 1] = g;
          rgb[o + 2] = b;
        }
    }
  }
  return encodeRgbPng(size, size, rgb);
}

/**
 * CO-SHOW 원래 그림 → 256 PNG (2026-11-12). 이벤트 아바타의 프로필 사진은 내가 꾸민 캐릭터처럼
 * 머리와 어깨만 — 원래 그림에서 얼굴 자리(85칸)를 잘라 칸당 3px 로 키운다. 투명 칸은 바탕색으로.
 */
function renderOriginalPng(full: PixelGrid): Uint8Array {
  return renderGridPng(cropGrid(full, originalHeadCrop(full)), full[0]?.[0] ?? '#17171a');
}

/** 칸 그림을 정수 칸 크기로 256 에 가득 · 가운데에. 빈 칸은 바탕색. */
function renderGridPng(grid: PixelGrid, bgHex: string): Uint8Array {
  const size = PROFILE_PNG_SIZE;
  const rows = grid.length;
  const cols = grid[0]?.length ?? 0;
  const cell = Math.max(1, Math.floor(size / Math.max(rows, cols)));
  const top = Math.floor((size - rows * cell) / 2);
  const left = Math.floor((size - cols * cell) / 2);
  const bg = hexToRgb(bgHex);
  const rgb = new Uint8Array(size * size * 3);
  for (let o = 0; o < rgb.length; o += 3) {
    rgb[o] = bg[0];
    rgb[o + 1] = bg[1];
    rgb[o + 2] = bg[2];
  }
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const color = grid[row][col];
      if (!color) continue;
      const [r, g, b] = hexToRgb(color);
      for (let y = top + row * cell; y < top + (row + 1) * cell; y += 1)
        for (let x = left + col * cell; x < left + (col + 1) * cell; x += 1) {
          const o = (y * size + x) * 3;
          rgb[o] = r;
          rgb[o + 1] = g;
          rgb[o + 2] = b;
        }
    }
  }
  return encodeRgbPng(size, size, rgb);
}

let catBox: { x0: number; y0: number; x1: number; y1: number } | undefined;

/**
 * 고양이 프로필 사진 자리 (2026-11-15) — 앉은 그림(sit_idle_A)의 칠한 칸을 감싸는 사각형으로 자른다.
 * 모양은 조합과 상관없이 같다. 미리보기는 꼬리가 흔들려도 같은 자리를 잘라 사진과 맞춘다.
 */
export function catPhotoGrid(look: CatLook, frame: CatFrameId = 'sit_idle_A'): PixelGrid {
  if (!catBox) {
    const g = renderCatFrame('sit_idle_A', DEFAULT_CAT);
    const ys = g.flatMap((r, y) => (r.some(Boolean) ? [y] : []));
    const xs = g.flatMap((r) => r.flatMap((c, x) => (c ? [x] : [])));
    catBox = { x0: Math.min(...xs), y0: ys[0], x1: Math.max(...xs) + 1, y1: ys[ys.length - 1] + 1 };
  }
  const { x0, y0, x1, y1 } = catBox;
  return renderCatFrame(frame, look)
    .slice(y0, y1)
    .map((r) => r.slice(x0, x1));
}

export function renderCharacterPng(recipe: PixelRecipe): Uint8Array {
  if (recipe.chibi) {
    // 원래 그림을 알면 그걸로, 모르면(목록을 못 받았을 때) 앱용 캐릭터로
    const original = coshowOriginalOf(recipe.chibi.id);
    return original ? renderOriginalPng(original) : renderChibiPng(recipe);
  }
  // 고양이는 앉은 전신을 꽉 차게 (머리 · 어깨만 자르면 귀와 얼굴만 남는다)
  if (recipe.cat) return renderGridPng(catPhotoGrid(recipe.cat), TILE[recipe.tile]);
  const grid = compose(recipe);
  const size = PROFILE_PNG_SIZE;
  const rgb = new Uint8Array(size * size * 3);

  const [bgR, bgG, bgB] = hexToRgb(TILE[recipe.tile]);
  for (let o = 0; o < rgb.length; o += 3) {
    rgb[o] = bgR;
    rgb[o + 1] = bgG;
    rgb[o + 2] = bgB;
  }

  for (let row = 0; row < PROFILE_ROWS; row += 1) {
    for (let col = 0; col < GRID_WIDTH; col += 1) {
      const color = grid[row][col];
      if (!color) continue;
      const [r, g, b] = hexToRgb(color);
      const top = MARGIN_TOP + row * CELL_PX;
      const left = MARGIN_X + col * CELL_PX;
      for (let y = top; y < top + CELL_PX; y += 1) {
        for (let x = left; x < left + CELL_PX; x += 1) {
          const o = (y * size + x) * 3;
          rgb[o] = r;
          rgb[o + 1] = g;
          rgb[o + 2] = b;
        }
      }
    }
  }

  return encodeRgbPng(size, size, rgb);
}
