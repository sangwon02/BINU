import { inflateSync } from 'zlib';

import { encodeRgbPng, hexToRgb } from '@/features/masticon-maker/maker-png';

import { renderCatFrame } from '../cat/cat-sprite';
import { forgetCoshowOriginals, rememberCoshowOriginals } from '../coshow-originals';
import { compose, TILE } from '../pixel-art';
import { catPhotoGrid, PROFILE_PNG_SIZE, renderCharacterPng } from '../pixel-png';
import { DEFAULT_RECIPE, sanitizeRecipe, type PixelRecipe } from '../pixel-recipe';

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function parsePng(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const chunks: { type: string; data: Uint8Array }[] = [];
  for (let o = 8; o < bytes.length; ) {
    const length = view.getUint32(o);
    chunks.push({
      type: String.fromCharCode(...bytes.subarray(o + 4, o + 8)),
      data: bytes.subarray(o + 8, o + 8 + length),
    });
    o += 12 + length;
  }
  const ihdr = chunks[0].data;
  const ihdrView = new DataView(ihdr.buffer, ihdr.byteOffset, ihdr.byteLength);
  const width = ihdrView.getUint32(0);
  const height = ihdrView.getUint32(4);
  const raw = inflateSync(chunks.find((c) => c.type === 'IDAT')!.data);
  const stride = width * 3 + 1;
  const pixel = (x: number, y: number) => [
    ...raw.subarray(y * stride + 1 + x * 3, y * stride + 4 + x * 3),
  ];
  return { chunks, width, height, bitDepth: ihdr[8], colorType: ihdr[9], raw, stride, pixel };
}

const RECIPE: PixelRecipe = { ...DEFAULT_RECIPE, hair: 'afro', tile: 3 };

describe('renderCharacterPng', () => {
  const bytes = renderCharacterPng(RECIPE);
  const png = parsePng(bytes);

  it('정확히 256×256 의 불투명 8비트 RGB PNG 다', () => {
    expect([...bytes.subarray(0, 8)]).toEqual(SIGNATURE);
    expect(png.chunks.map((c) => c.type)).toEqual(['IHDR', 'IDAT', 'IEND']);
    expect(PROFILE_PNG_SIZE).toBe(256);
    expect(png.width).toBe(256);
    expect(png.height).toBe(256);
    expect(png.bitDepth).toBe(8);
    expect(png.colorType).toBe(2); // 알파 없음
  });

  it('필터 없이 줄 수가 맞고 500KB 미만이다', () => {
    expect(png.raw.length).toBe(png.stride * 256);
    for (let y = 0; y < 256; y += 1) expect(png.raw[y * png.stride]).toBe(0);
    expect(bytes.length).toBeLessThan(500 * 1024);
  });

  it('위 24줄을 칸당 10px 로, 좌우 8px · 위 16px 여백에 그린다', () => {
    const grid = compose(RECIPE);
    const tile = hexToRgb(TILE[RECIPE.tile]);
    for (let y = 0; y < 256; y += 1) {
      for (let x = 0; x < 256; x += 1) {
        const inArt = x >= 8 && x < 248 && y >= 16;
        const cell = inArt ? grid[Math.floor((y - 16) / 10)][Math.floor((x - 8) / 10)] : null;
        expect(png.pixel(x, y)).toEqual(cell ? hexToRgb(cell) : tile);
      }
    }
  });

  it('고른 바탕색이 배경이 된다', () => {
    TILE.forEach((color, tile) => {
      const out = parsePng(renderCharacterPng(sanitizeRecipe({ ...RECIPE, tile })));
      expect(out.pixel(0, 0)).toEqual(hexToRgb(color));
    });
  });
});

describe('encodeRgbPng', () => {
  it('임의 크기를 받는다', () => {
    const rgb = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18]);
    const out = parsePng(encodeRgbPng(3, 2, rgb));
    expect([out.width, out.height]).toEqual([3, 2]);
    expect(out.pixel(0, 0)).toEqual([1, 2, 3]);
    expect(out.pixel(2, 1)).toEqual([16, 17, 18]);
  });

  it('크기와 맞지 않는 버퍼는 거부한다', () => {
    expect(() => encodeRgbPng(2, 2, new Uint8Array(11))).toThrow(RangeError);
  });
});

describe('이벤트(CO-SHOW) 아바타 프로필 사진 (2026-11-12)', () => {
  const PACK = {
    v: 1 as const,
    id: 'evt-profile',
    skin: '#f3c6a5',
    hair: '#1d1d22',
    hairFront: [],
    hairBack: [],
    torso: Array.from({ length: 4 }, () => Array<string>(6).fill('#00dcb0')),
    sleeve: ['#00dcb0', '#00dcb0', '#00dcb0', '#00dcb0'],
    leg: ['#4585be', '#4585be', '#4585be'],
    shoe: '#fafdff',
  };
  afterEach(() => forgetCoshowOriginals());

  it('원래 그림을 알면 거기서 머리·어깨 자리(85칸)를 잘라 칸당 3px 로 만든다', () => {
    // 바탕 #112233, 캐릭터 덩어리 (x 40..90, y 20..120), 머리 꼭대기 가운데에 표시 칸
    const grid: (string | null)[][] = Array.from({ length: 128 }, (_, y) =>
      Array.from({ length: 128 }, (_, x): string | null =>
        y >= 20 && y <= 120 && x >= 40 && x <= 90 ? '#aa0000' : '#112233',
      ),
    );
    grid[20][65] = '#00ff00';
    rememberCoshowOriginals([{ id: 'evt-profile', original: grid }]);
    const png = parsePng(renderCharacterPng({ ...DEFAULT_RECIPE, chibi: PACK }));
    expect(png.width).toBe(256);
    // 자르기: 머리 가운데 x 65 → x0 23, 꼭대기 20 에서 조금 위 → y0 15
    expect(png.pixel((65 - 23) * 3 + 1, (20 - 15) * 3 + 1)).toEqual([0, 0xff, 0]);
    expect(png.pixel(0, 0)).toEqual([0x11, 0x22, 0x33]);
    expect(png.pixel(128, 200)).toEqual([0xaa, 0, 0]);
  });

  it('원래 그림을 모르면 앱용 캐릭터로 만든다', () => {
    const png = parsePng(renderCharacterPng({ ...DEFAULT_RECIPE, chibi: PACK }));
    expect(png.width).toBe(256);
    expect(png.pixel(0, 0)).toEqual(hexToRgb(TILE[DEFAULT_RECIPE.tile]));
  });
});

describe('고양이 프로필 사진 (2026-11-15)', () => {
  const CAT = { fur: 1, pattern: 'tabby' as const, iris: 3 };
  const recipe: PixelRecipe = { ...DEFAULT_RECIPE, tile: 4, cat: CAT };

  it('앉은 그림의 칠한 칸만 감싸 자른다 (20 x 19칸)', () => {
    const grid = catPhotoGrid(CAT);
    expect([grid[0].length, grid.length]).toEqual([20, 19]);
    expect(grid[0].some(Boolean)).toBe(true); // 귀 끝 줄
    expect(grid.at(-1)!.some(Boolean)).toBe(true); // 발 아래 외곽선 줄
    expect(grid.some((r) => r[0])).toBe(true);
    expect(grid.some((r) => r.at(-1))).toBe(true);
    // 칠한 칸 수가 원래 프레임과 같다 = 잘려 나간 칸이 없다
    const count = (g: (string | null)[][]) => g.flat().filter(Boolean).length;
    expect(count(grid)).toBe(count(renderCatFrame('sit_idle_A', CAT)));
  });

  it('256 PNG 에 칸당 12px · 가운데로 그리고 바탕은 고른 타일이다', () => {
    const png = parsePng(renderCharacterPng(recipe));
    expect([png.width, png.height]).toEqual([256, 256]);
    const grid = catPhotoGrid(CAT);
    const tile = hexToRgb(TILE[4]);
    // 20 x 19칸 x 12px = 240 x 228 → 좌우 8 · 위아래 14 여백
    for (let y = 0; y < 256; y += 1)
      for (let x = 0; x < 256; x += 1) {
        const inArt = x >= 8 && x < 248 && y >= 14 && y < 242;
        const cell = inArt ? grid[Math.floor((y - 14) / 12)][Math.floor((x - 8) / 12)] : null;
        expect(png.pixel(x, y)).toEqual(cell ? hexToRgb(cell) : tile);
      }
  });

  it('사람 칸(머리 · 옷)은 고양이 사진에 영향이 없다', () => {
    expect(renderCharacterPng({ ...recipe, hair: 'afro', outfit: 'track-suit' })).toEqual(
      renderCharacterPng(recipe),
    );
  });
});
