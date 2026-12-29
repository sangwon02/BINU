import type { PixelGrid } from './pixel-art';

/**
 * CO-SHOW 원래 그림(앱용으로 바꾸기 전) 기억 (2026-11-12).
 *
 * 보관함 목록을 받으면 여기 넣어 둔다. 이벤트 아바타로 "프로필로 설정"하면 프로필 사진은 앱용
 * 캐릭터가 아니라 이 원래 그림으로 만든다(`renderCharacterPng`). 메모리에만 둔다 — 프로필 사진은
 * 내 아바타 화면에서 저장할 때 만들고, 그 화면은 열 때 목록을 받는다.
 */
const originals = new Map<string, PixelGrid>();

export function rememberCoshowOriginals(
  items: readonly { id: string; original: PixelGrid | null }[],
) {
  for (const item of items) if (item.original) originals.set(item.id, item.original);
}

export function coshowOriginalOf(id: string | undefined): PixelGrid | null {
  return id ? (originals.get(id) ?? null) : null;
}

export function forgetCoshowOriginals(): void {
  originals.clear();
}

/**
 * 프로필 얼굴 자르기 한 변 — 128칸 그림의 2/3 쯤(머리·어깨가 여유 있게 들어간다).
 * 256 PNG 에 칸당 3px(255px)로 들어간다. 64(칸당 4px)는 너무 확대돼 보였다.
 */
export const HEAD_CROP = 85;

/**
 * 원래 그림에서 머리·어깨 자리(정사각형) — 내가 꾸민 캐릭터의 프로필(머리와 어깨만)과 같은 구도.
 * 바탕(왼쪽 위 색)·바닥(맨 아래 줄 색)이 아닌 칸으로 캐릭터를 찾고, 머리 꼭대기 조금 위부터
 * `HEAD_CROP` 칸을 머리 가운데에 맞춰 자른다. 그림 밖으로 나가지 않게 민다.
 */
export function originalHeadCrop(grid: PixelGrid): { x0: number; y0: number; size: number } {
  const n = grid.length;
  const size = Math.min(HEAD_CROP, n);
  const bg = grid[0]?.[0] ?? null;
  const floor = grid[n - 1]?.[Math.floor(n / 2)] ?? null;
  const isFg = (c: string | null) => c !== null && c !== bg && c !== floor;
  let top = -1;
  for (let y = 0; y < n && top < 0; y += 1) if (grid[y].some(isFg)) top = y;
  if (top < 0) return { x0: Math.floor((n - size) / 2), y0: 0, size };
  // 머리 가운데: 꼭대기부터 자르기 높이의 60% 안에 있는 캐릭터 칸의 가로 가운데
  let sum = 0,
    count = 0;
  for (let y = top; y < Math.min(n, top + size * 0.6); y += 1)
    for (let x = 0; x < n; x += 1)
      if (isFg(grid[y][x])) {
        sum += x;
        count += 1;
      }
  const cx = count ? sum / count : n / 2;
  const clamp = (v: number) => Math.max(0, Math.min(n - size, Math.round(v)));
  return { x0: clamp(cx - size / 2), y0: clamp(top - size * 0.06), size };
}

/** 자른 칸 그리드 */
export function cropGrid(
  grid: PixelGrid,
  crop: { x0: number; y0: number; size: number },
): PixelGrid {
  return grid
    .slice(crop.y0, crop.y0 + crop.size)
    .map((row) => row.slice(crop.x0, crop.x0 + crop.size));
}
