/**
 * 친구 QR PNG — 내 QR 화면의 `QR 공유` 가 공유 시트에 넘기는 그림.
 *
 * 지키는 것: 표준 PNG 다(서명 · 청크 CRC 가 맞고, zlib 스트림이 Node zlib 로 그대로 풀린다 —
 * Adler-32 까지 검사된다), 1비트 그레이스케일 정사각형, 한 변 1024px 이상, 모듈 한 칸이 정수
 * 픽셀, 사방 4모듈 흰 여백, 그리고 **모든 픽셀**이 화면 카드와 같은 인코더 행렬(같은 URL · ECC H)
 * 그대로다 — 검정 모듈, 흰 바탕.
 */
import { crc32, inflateSync } from 'node:zlib';
import QRCode from 'qrcode';

import { buildFindUrl, moduleCount } from '@/features/friend-qr/qr-model';
import { QR_IMAGE_MIN_PX, renderQrPng } from '@/features/friend-qr/qr-png';

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
// 스펙 값은 상수를 import 하지 않고 숫자로 박는다 — 인코더 상수가 바뀌면 여기서 걸린다.
/** 사방 여백(모듈 수). */
const QUIET = 4;
/** 한 변 최소 픽셀(받는 쪽이 줄이거나 다시 압축해도 읽히는 크기). */
const MIN_SIDE = 1024;

interface Chunk {
  type: string;
  data: Uint8Array;
  crc: number;
  /** CRC 가 덮는 범위 — 종류 4바이트 + 데이터. */
  covered: Uint8Array;
}

function readChunks(png: Uint8Array): Chunk[] {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const chunks: Chunk[] = [];
  let offset = SIGNATURE.length;
  while (offset < png.length) {
    const length = view.getUint32(offset);
    chunks.push({
      type: String.fromCharCode(...png.subarray(offset + 4, offset + 8)),
      data: png.subarray(offset + 8, offset + 8 + length),
      crc: view.getUint32(offset + 8 + length),
      covered: png.subarray(offset + 4, offset + 8 + length),
    });
    offset += 12 + length;
  }
  return chunks;
}

function decode(png: Uint8Array) {
  const chunks = readChunks(png);
  const ihdr = chunks.find((c) => c.type === 'IHDR')!.data;
  const header = new DataView(ihdr.buffer, ihdr.byteOffset, ihdr.byteLength);
  const width = header.getUint32(0);
  const height = header.getUint32(4);
  const raw = inflateSync(
    Buffer.concat(chunks.filter((c) => c.type === 'IDAT').map((c) => c.data)),
  );
  const stride = 1 + Math.ceil(width / 8);
  const isWhite = (x: number, y: number) =>
    ((raw[y * stride + 1 + (x >> 3)] >> (7 - (x & 7))) & 1) === 1;
  return { chunks, ihdr, width, height, raw, stride, isWhite };
}

describe('renderQrPng', () => {
  const url = buildFindUrl('u_jun');

  it('is a well-formed PNG — signature, chunk CRCs and a zlib stream Node inflates', () => {
    const png = renderQrPng(url);
    expect(Array.from(png.subarray(0, 8))).toEqual(SIGNATURE);

    const { chunks, raw, stride, height } = decode(png);
    expect(chunks.map((c) => c.type)).toEqual(['IHDR', 'IDAT', 'IEND']);
    for (const c of chunks) expect(c.crc).toBe(crc32(c.covered));
    expect(raw.length).toBe(stride * height);
    // 줄마다 필터 없음(0).
    for (let y = 0; y < height; y += 1) expect(raw[y * stride]).toBe(0);
  });

  it('is a 1-bit grayscale square of at least 1024px with whole pixels per module', () => {
    const { ihdr, width, height } = decode(renderQrPng(url));
    expect(width).toBe(height);
    expect(width).toBeGreaterThanOrEqual(MIN_SIDE);
    expect(QR_IMAGE_MIN_PX).toBe(MIN_SIDE);
    expect(Array.from(ihdr.subarray(8))).toEqual([1, 0, 0, 0, 0]);
    expect(width % (moduleCount(url) + 2 * QUIET)).toBe(0);
  });

  it('draws exactly the on-screen QR — black modules on white with a 4-module quiet zone', () => {
    const { width, height, isWhite } = decode(renderQrPng(url));
    const { modules } = QRCode.create(url, { errorCorrectionLevel: 'H' });
    expect(modules.size).toBe(moduleCount(url));
    const scale = width / (modules.size + 2 * QUIET);
    expect(Number.isInteger(scale)).toBe(true);
    const quiet = QUIET * scale;

    let mismatches = 0;
    let quietDark = 0;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const row = Math.floor(y / scale) - QUIET;
        const col = Math.floor(x / scale) - QUIET;
        const inside = row >= 0 && row < modules.size && col >= 0 && col < modules.size;
        const dark = inside && modules.get(row, col) === 1;
        if (isWhite(x, y) === dark) mismatches += 1;
        if (!inside && !isWhite(x, y)) quietDark += 1;
      }
    }
    expect(mismatches).toBe(0);
    expect(quietDark).toBe(0);
    // 왼쪽 위 파인더 패턴의 첫 칸은 여백 바로 안쪽에서 검정으로 시작한다.
    expect(isWhite(quiet - 1, quiet - 1)).toBe(true);
    expect(isWhite(quiet, quiet)).toBe(false);
  });

  it('keeps the longest username link within the same size budget', () => {
    const longest = buildFindUrl('a'.repeat(64));
    const png = renderQrPng(longest);
    const { width } = decode(png);
    const span = moduleCount(longest) + 2 * QUIET;
    expect(width).toBeGreaterThanOrEqual(MIN_SIDE);
    expect(width).toBeLessThan(MIN_SIDE + span);
    // 압축 없는 1비트라도 공유 시트에 넘기기 가벼운 크기다.
    expect(png.length).toBeLessThan(200 * 1024);
  });
});
