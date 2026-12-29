import { submitContestEntry } from '@/features/masticon-maker/contest-api';
import {
  commit,
  emptyCells,
  filledBounds,
  historyOf,
  isBlank,
  isValidCells,
  MAKER_COLS,
  MAKER_ROWS,
  paintCell,
  redo,
  undo,
} from '@/features/masticon-maker/maker-grid';
import { MAKER_PRESETS } from '@/features/masticon-maker/maker-presets';
import { renderMasticonPng } from '@/features/masticon-maker/maker-png';
import { MASTICON_IDS } from '@/features/chats/veil-masticon';

describe('maker-grid — 칠하기', () => {
  it('누르면 칠하고, 같은 값이면 그대로(같은 배열)', () => {
    const a = emptyCells();
    const b = paintCell(a, 2, 3, true, false);
    expect(b[2]).toBe('...#......');
    expect(paintCell(b, 2, 3, true, false)).toBe(b);
    expect(paintCell(b, 2, 3, false, false)[2]).toBe('.'.repeat(MAKER_COLS));
  });

  it('좌우대칭이면 맞은편 칸도', () => {
    const c = paintCell(emptyCells(), 0, 1, true, true);
    expect(c[0]).toBe('.#......#.');
  });

  it('판 밖은 무시', () => {
    const a = emptyCells();
    expect(paintCell(a, -1, 0, true, false)).toBe(a);
    expect(paintCell(a, 0, MAKER_COLS, true, false)).toBe(a);
  });

  it('되돌리기 · 앞으로 — 새로 그리면 앞으로는 사라진다', () => {
    const one = paintCell(emptyCells(), 0, 0, true, false);
    const two = paintCell(one, 1, 1, true, false);
    let h = commit(commit(historyOf(emptyCells()), one), two);
    h = undo(h);
    expect(h.present).toBe(one);
    h = redo(h);
    expect(h.present).toBe(two);
    h = commit(undo(h), paintCell(one, 5, 5, true, false));
    expect(h.future).toHaveLength(0);
    expect(commit(h, h.present)).toBe(h);
  });
});

describe('maker-presets — 기본 마스티콘 9종', () => {
  it('9종 모두 판 안에, 비어 있지 않게', () => {
    expect(MAKER_PRESETS.map((p) => p.id)).toEqual([...MASTICON_IDS]);
    for (const p of MAKER_PRESETS) {
      expect(isValidCells(p.cells)).toBe(true);
      expect(isBlank(p.cells)).toBe(false);
    }
  });

  it('라임은 시안 그대로(8×9, 첫 줄 ".#.##.#.")', () => {
    const lime = MAKER_PRESETS.find((p) => p.id === 'lime')!;
    const box = filledBounds(lime.cells)!;
    expect(box.right - box.left + 1).toBe(8);
    expect(box.bottom - box.top + 1).toBe(9);
    expect(lime.cells[box.top]!.slice(box.left, box.right + 1)).toBe('.#.##.#.');
  });
});

describe('maker-png', () => {
  it('PNG 서명 · 512×512 · 팔레트에 고른 색', () => {
    const png = renderMasticonPng(MAKER_PRESETS[0]!.cells, '#E0EC63');
    expect(Array.from(png.slice(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const v = new DataView(png.buffer);
    expect(v.getUint32(16)).toBe(512);
    expect(v.getUint32(20)).toBe(512);
    const text = Array.from(png.slice(0, 64), (b) => String.fromCharCode(b)).join('');
    const plte = text.indexOf('PLTE');
    expect(Array.from(png.slice(plte + 4, plte + 10))).toEqual([0, 0, 0, 0xe0, 0xec, 0x63]);
  });
});

describe('contest-api (목업)', () => {
  it('이름 없거나 빈 그림이면 거절', async () => {
    const base = { description: '', color: 'lime' as const, basedOn: null };
    await expect(
      submitContestEntry({ ...base, name: ' ', cells: MAKER_PRESETS[0]!.cells }),
    ).rejects.toThrow();
    await expect(
      submitContestEntry({ ...base, name: '둠칫이', cells: emptyCells() }),
    ).rejects.toThrow();
  });

  it('받으면 영수증', async () => {
    jest.spyOn(console, 'info').mockImplementation(() => undefined);
    const r = await submitContestEntry({
      name: '둠칫이',
      description: '',
      cells: MAKER_PRESETS[0]!.cells,
      color: 'pink',
      basedOn: 'lime',
    });
    expect(r.id).toMatch(/^mock-/);
  });
});

it('판 크기', () => {
  expect([MAKER_ROWS, MAKER_COLS]).toEqual([10, 10]);
});
