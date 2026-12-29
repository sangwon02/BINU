import { MASTICON_ART } from '@/features/chats/veil-masticon-art';
import { MASTICON_IDS, type MasticonId } from '@/features/chats/veil-masticon';

import { MAKER_COLS, MAKER_ROWS, type MakerCells } from './maker-grid';

/**
 * 기본 마스티콘 9종을 만들기 판(10×10, 한 칸 = 시안 1픽셀)으로 옮긴 것 — "만들기 싫으면 기존
 * 캐릭터를 고르고 색만 바꾼다".
 *
 * 그림 데이터(`veil-masticon-art.ts`)의 첫 모습을 시안 픽셀 단위로 줄인다. 시안 1픽셀 = 그림
 * `pixel` 칸 네모 하나라, 네모 안이 반 넘게 칠해졌으면 칠한 칸으로 친다 — 반 픽셀짜리 디테일
 * (크림 눈 · 노랑 다리)은 이때 가장 가까운 칸으로 붙는다. 손으로 옮겨 적지 않고 매번 계산한다:
 * 시안이 바뀌어 그림을 다시 뽑으면 여기도 따라온다.
 */

export interface MakerPreset {
  id: MasticonId;
  cells: MakerCells;
}

function toMakerCells(frame: readonly string[], pixel: number): MakerCells {
  let top = -1;
  let bottom = -1;
  let left = Number.POSITIVE_INFINITY;
  frame.forEach((r, y) => {
    const first = r.indexOf('#');
    if (first < 0) return;
    if (top < 0) top = y;
    bottom = y;
    left = Math.min(left, first);
  });
  if (top < 0) return Array.from({ length: MAKER_ROWS }, () => '.'.repeat(MAKER_COLS));

  // 시안 픽셀 단위 그림 — 테두리 상자 왼쪽 위에서부터 pixel 칸씩.
  const rows: string[] = [];
  for (let y = top; y <= bottom; y += pixel) {
    let line = '';
    for (let x = left; x < (frame[0]?.length ?? 0); x += pixel) {
      let filled = 0;
      for (let dy = 0; dy < pixel; dy += 1) {
        for (let dx = 0; dx < pixel; dx += 1) {
          if (frame[y + dy]?.[x + dx] === '#') filled += 1;
        }
      }
      line += filled * 2 >= pixel * pixel ? '#' : '.';
    }
    rows.push(line.replace(/\.+$/, ''));
  }
  const width = Math.max(...rows.map((r) => r.length));

  // 판 가운데에 둔다(남는 한 칸은 위 · 왼쪽으로).
  const offX = Math.max(0, Math.floor((MAKER_COLS - width) / 2));
  const offY = Math.max(0, Math.floor((MAKER_ROWS - rows.length) / 2));
  return Array.from({ length: MAKER_ROWS }, (_, y) => {
    const src = rows[y - offY] ?? '';
    return ('.'.repeat(offX) + src).padEnd(MAKER_COLS, '.').slice(0, MAKER_COLS);
  });
}

export const MAKER_PRESETS: readonly MakerPreset[] = MASTICON_IDS.map((id) => {
  const art = MASTICON_ART[id];
  const frame = art.frames[0] ?? [];
  return { id, cells: toMakerCells(frame, 'pixel' in art && art.pixel ? art.pixel : 4) };
});
