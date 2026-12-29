import { toBase64 } from '@/crypto/encoding';

import { chibiKey, chibiLookFromPack, sanitizeChibiPack } from '../chibi-pack';
import { parsePreviewGrid } from '../coshow-characters';
import { chibiLookFromRecipe } from '../motion/chibi-look';
import { cells, OFF } from '../motion/scene-frame';
import { renderCharacterPng } from '../pixel-png';
import { DEFAULT_RECIPE, sanitizeRecipe } from '../pixel-recipe';

const PACK = {
  v: 1,
  id: 'abc123',
  skin: '#F3C6A5',
  hair: '#1d1d22',
  hairFront: [
    [4, 1, '#1d1d22'],
    [5, 1, '#2a2a30'],
  ],
  hairBack: [[4, 11, '#111111']],
  torso: Array.from({ length: 4 }, () => Array(6).fill('#00dcb0')),
  sleeve: ['#00dcb0', '#00dcb0', '#f3c6a5', '#f3c6a5'],
  leg: ['#4585be', '#4585be', '#4585be'],
  shoe: '#fafdff',
};

describe('sanitizeChibiPack', () => {
  it('keeps a valid pack and lowercases colors', () => {
    const pack = sanitizeChibiPack(PACK)!;
    expect(pack.skin).toBe('#f3c6a5');
    expect(pack.id).toBe('abc123');
    expect(pack.hairFront).toEqual(PACK.hairFront);
  });

  it.each([
    ['version', { ...PACK, v: 2 }],
    ['torso shape', { ...PACK, torso: [['#000000']] }],
    ['cell out of range', { ...PACK, hairFront: [[40, 1, '#000000']] }],
    ['bad color', { ...PACK, skin: 'red' }],
    ['not an object', 'nope'],
  ])('drops a pack with a bad %s', (_name, input) => {
    expect(sanitizeChibiPack(input)).toBeUndefined();
  });

  it('drops an unsafe id but keeps the pack', () => {
    expect(sanitizeChibiPack({ ...PACK, id: '../../x' })?.id).toBeUndefined();
  });
});

describe('recipe with a CO-SHOW character', () => {
  it('survives sanitizeRecipe and a broken one is removed', () => {
    expect(sanitizeRecipe({ ...DEFAULT_RECIPE, chibi: PACK }).chibi?.id).toBe('abc123');
    expect(sanitizeRecipe({ ...DEFAULT_RECIPE, chibi: { v: 9 } }).chibi).toBeUndefined();
    // 고양이 칸이 같이 와도 CO-SHOW 캐릭터만 남고, 망가진 chibi 면 고양이가 남는다
    const cat = { fur: 1, pattern: 'tabby', iris: 2 };
    expect(sanitizeRecipe({ ...DEFAULT_RECIPE, chibi: PACK, cat }).cat).toBeUndefined();
    expect(sanitizeRecipe({ ...DEFAULT_RECIPE, chibi: { v: 9 }, cat }).cat).toEqual(cat);
  });

  it('draws hair cell by cell in the motion engine', () => {
    const look = chibiLookFromRecipe({ ...DEFAULT_RECIPE, chibi: sanitizeChibiPack(PACK) });
    expect(look.hairCells?.front).toHaveLength(2);
    const grid = cells(look, {});
    expect(grid[1][5 + OFF]).toBe('#2a2a30');
    expect(grid[10][6 + OFF]).toBe('#00dcb0'); // 몸통 칸
    expect(grid[11][4 + OFF]).toBe('#111111'); // 뒷머리는 몸 옆에
  });

  it('falls back to the option avatar without a pack', () => {
    expect(chibiLookFromRecipe(DEFAULT_RECIPE).hairCells).toBeUndefined();
  });

  it('renders a 256 profile PNG from the pack', () => {
    const png = renderCharacterPng({ ...DEFAULT_RECIPE, chibi: sanitizeChibiPack(PACK) });
    expect(Array.from(png.slice(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  });

  it('chibiKey tells packs apart', () => {
    const a = sanitizeChibiPack(PACK)!;
    expect(chibiKey(a)).toBe('abc123');
    expect(chibiKey(undefined)).toBe('');
    expect(chibiLookFromPack(a).eye).toBeUndefined();
  });
});

describe('parsePreviewGrid', () => {
  // 크기 2 는 너무 작아서 거절된다 (8 이상만)
  const raw = {
    size: 2,
    palette: ['#ff0000', '#0000ff'],
    indices: toBase64(new Uint8Array([0, 1, 2, 1])),
  };
  it('decodes palette indices into a grid', () => {
    expect(
      parsePreviewGrid({ ...raw, size: 8, indices: toBase64(new Uint8Array(64)) })?.length,
    ).toBe(8);
    expect(parsePreviewGrid({ ...raw, size: 8 })).toBeNull(); // 칸 수가 안 맞는다
  });
  it('rejects broken data', () => {
    expect(parsePreviewGrid(null)).toBeNull();
    expect(parsePreviewGrid({ ...raw, palette: ['red'] })).toBeNull();
  });
  it('maps 0 to transparent', () => {
    const g = parsePreviewGrid({
      size: 8,
      palette: ['#ff0000'],
      indices: toBase64(new Uint8Array(64).map((_, i) => (i === 9 ? 1 : 0))),
    })!;
    expect(g[0][0]).toBeNull();
    expect(g[1][1]).toBe('#ff0000');
  });
});
