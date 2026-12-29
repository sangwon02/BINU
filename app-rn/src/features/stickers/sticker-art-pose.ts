import { STICKER_ART_GRID, type StickerArt, type StickerArtPart } from './sticker-art';

/**
 * 칸 그림(`sticker-art.ts`) 한 장면의 모습 — 그림을 통째로 흔드는 대신 **부위를 움직인다**:
 * 땀 · ? · zzz · 음표가 떠오르고, 눈을 깜빡이고, 눈물이 흐르고, 다리 · 꼬리 · 촉수가 흔들린다.
 * 모든 값은 칸 단위(80칸 격자, 몸통 블록 하나 = 8칸)라 픽셀이 또렷하게 떨어진다.
 */
export interface ArtPose {
  /** 장식(`art.parts[i]`)을 옮기거나 숨긴다. */
  parts?: Readonly<Record<number, PartPose>>;
  /**
   * 몸 안 검은 덩어리(`art.holes[i]`):
   * - `closed` 메운 뒤 아래쪽에 눈 폭만 한 2칸 선을 긋는다(눈 감기)
   * - `filled` 전부 메운다(반짝임 끄기 · 눈물 숨기기)
   * - `{ dx, dy }` 옮긴다(눈물 흐르기 · 눈동자 굴리기) — 몸 밖으로 나간 칸은 버린다
   */
  holes?: Readonly<Record<number, 'closed' | 'filled' | { dx?: number; dy?: number }>>;
  /** 이 사각형 안의 몸 칸을 옮긴다(다리 · 꼬리 · 촉수 흔들기). 원래 자리는 비운다. */
  moves?: readonly { x: number; y: number; w: number; h: number; dx?: number; dy?: number }[];
}

export interface PartPose {
  dx?: number;
  dy?: number;
  hidden?: boolean;
}

/** 그릴 준비가 된 한 장면 — 캐릭터 색 칸 · 검은 칸 · 장식. */
export interface ArtFrame {
  fill: string[];
  dark: string[];
  parts: StickerArtPart[];
}

const N = STICKER_ART_GRID;

export function applyPose(art: StickerArt, pose: ArtPose | undefined): ArtFrame {
  // 칸 상태: 0 투명 · 1 캐릭터 색 · 2 검정.
  const cells: number[][] = art.body.map((row) =>
    Array.from(row, (ch) => (ch === '#' ? 1 : ch === 'k' ? 2 : 0)),
  );

  for (const m of pose?.moves ?? []) {
    const lifted: [number, number, number][] = [];
    for (let y = m.y; y < m.y + m.h && y < N; y += 1) {
      for (let x = m.x; x < m.x + m.w && x < N; x += 1) {
        const v = cells[y]?.[x] ?? 0;
        if (v === 0) continue;
        lifted.push([x, y, v]);
        cells[y]![x] = 0;
      }
    }
    for (const [x, y, v] of lifted) {
      const nx = x + (m.dx ?? 0);
      const ny = y + (m.dy ?? 0);
      if (nx >= 0 && nx < N && ny >= 0 && ny < N) cells[ny]![nx] = v;
    }
  }

  art.holes.forEach((hole, i) => {
    const how = pose?.holes?.[i];
    if (how === undefined) return;
    const holeCells: [number, number][] = [];
    for (let y = hole.y; y < hole.y + hole.h; y += 1) {
      for (let x = hole.x; x < hole.x + hole.w; x += 1) {
        if (cells[y]?.[x] === 2) holeCells.push([x, y]);
      }
    }
    if (how === 'filled') {
      for (const [x, y] of holeCells) cells[y]![x] = 1;
      return;
    }
    if (how === 'closed') {
      // 감은 눈 = 눈 폭 전체에 걸친 2칸 선(아래쪽). 눈 모양이 ∩ · ㅅ 이어도 점이 아니라 선이 된다.
      for (const [x, y] of holeCells) cells[y]![x] = 1;
      const xs = holeCells.map(([x]) => x);
      const left = Math.min(...xs);
      const right = Math.max(...xs);
      const bottom = hole.y + hole.h - 1;
      for (let y = Math.max(hole.y, bottom - 1); y <= bottom; y += 1) {
        for (let x = left; x <= right; x += 1) {
          if (cells[y]?.[x] === 1) cells[y]![x] = 2;
        }
      }
      return;
    }
    for (const [x, y] of holeCells) cells[y]![x] = 1;
    for (const [x, y] of holeCells) {
      const nx = x + (how.dx ?? 0);
      const ny = y + (how.dy ?? 0);
      // 몸 안에서만 — 눈물이 몸 밖 허공에 뜨지 않게.
      if (cells[ny]?.[nx] === 1) cells[ny]![nx] = 2;
    }
  });

  const parts: StickerArtPart[] = [];
  art.parts.forEach((part, i) => {
    const p = pose?.parts?.[i];
    if (p?.hidden) return;
    parts.push({ x: part.x + (p?.dx ?? 0), y: part.y + (p?.dy ?? 0), rows: part.rows });
  });

  return {
    fill: cells.map((row) => row.map((v) => (v === 1 ? '#' : '.')).join('')),
    dark: cells.map((row) => row.map((v) => (v === 2 ? '#' : '.')).join('')),
    parts,
  };
}

/** 칸 줄 → SVG path. 가로로 이어진 칸은 사각형 하나로 묶는다(경계 틈 방지). */
export function rowsPath(rows: readonly string[], ox = 0, oy = 0): string {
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
      d += `M${start + ox},${y + oy}h${x - start}v1h${start - x}z`;
    }
  });
  return d;
}
