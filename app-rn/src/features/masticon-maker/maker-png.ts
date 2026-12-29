import { filledBounds, type MakerCells } from './maker-grid';

/**
 * 만든 마스티콘을 PNG 로 — 갤러리 저장용.
 *
 * 화면을 찍지 않고 판 데이터에서 바로 그린다: 픽셀 그림이라 화면 캡처는 배율에 따라 칸 경계가
 * 번지고, 캡처 라이브러리(네이티브)를 새로 넣으면 앱을 다시 빌드해야 한다. 팔레트 PNG(색 2개)에
 * 압축 없는(stored) deflate 블록이라 zlib 없이 JS 만으로 된다 — 512×512 에 260KB 남짓.
 */

/** 저장 그림 한 변(px). 캐릭터는 가운데, 둘레에 한 칸 이상 여백. */
const IMAGE_SIZE = 512;

export function renderMasticonPng(cells: MakerCells, color: string): Uint8Array {
  const box = filledBounds(cells);
  const w = box ? box.right - box.left + 1 : 1;
  const h = box ? box.bottom - box.top + 1 : 1;
  // 캐릭터 + 사방 한 칸 여백이 그림에 들어가는 가장 큰 정수 칸 크기.
  const cell = Math.floor(IMAGE_SIZE / (Math.max(w, h) + 2));
  const ox = Math.floor((IMAGE_SIZE - w * cell) / 2);
  const oy = Math.floor((IMAGE_SIZE - h * cell) / 2);

  // 줄마다 필터 바이트(0) + 픽셀 인덱스(0 배경 · 1 캐릭터).
  const stride = IMAGE_SIZE + 1;
  const raw = new Uint8Array(stride * IMAGE_SIZE);
  if (box) {
    for (let y = 0; y < IMAGE_SIZE; y += 1) {
      const cy = Math.floor((y - oy) / cell);
      if (y < oy || cy >= h) continue;
      const line = cells[box.top + cy] ?? '';
      for (let x = 0; x < IMAGE_SIZE; x += 1) {
        const cx = Math.floor((x - ox) / cell);
        if (x < ox || cx >= w) continue;
        if (line[box.left + cx] === '#') raw[y * stride + 1 + x] = 1;
      }
    }
  }

  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, IMAGE_SIZE);
  v.setUint32(4, IMAGE_SIZE);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 3; // 팔레트
  const plte = new Uint8Array([0, 0, 0, ...hexToRgb(color)]);

  return concat([
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('PLTE', plte),
    chunk('IDAT', zlibStored(raw)),
    chunk('IEND', new Uint8Array(0)),
  ]);
}

export function hexToRgb(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.replace('#', ''), 16);
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

/**
 * 색이 많은 그림(픽셀 캐릭터 등)을 PNG 로. `rgb` 는 왼쪽 위부터 픽셀당 3바이트.
 * 팔레트 PNG 는 256색이 한계라 8비트 RGB 로 쓴다. 압축은 없다.
 */
export function encodeRgbPng(width: number, height: number, rgb: Uint8Array): Uint8Array {
  const rowBytes = width * 3;
  if (rgb.length !== rowBytes * height) throw new RangeError('rgb length mismatch');
  const stride = rowBytes + 1;
  const raw = new Uint8Array(stride * height); // 줄 맨 앞 필터 바이트는 0
  for (let y = 0; y < height; y += 1) {
    raw.set(rgb.subarray(y * rowBytes, (y + 1) * rowBytes), y * stride + 1);
  }

  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, width);
  v.setUint32(4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB

  return concat([
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlibStored(raw)),
    chunk('IEND', new Uint8Array(0)),
  ]);
}

function zlibStored(data: Uint8Array): Uint8Array {
  const MAX = 0xffff;
  const blocks = Math.max(1, Math.ceil(data.length / MAX));
  const out = new Uint8Array(2 + blocks * 5 + data.length + 4);
  out[0] = 0x78;
  out[1] = 0x01;
  let o = 2;
  for (let i = 0; i < blocks; i += 1) {
    const part = data.subarray(i * MAX, Math.min(data.length, (i + 1) * MAX));
    out[o] = i === blocks - 1 ? 1 : 0;
    out[o + 1] = part.length & 0xff;
    out[o + 2] = part.length >> 8;
    out[o + 3] = ~part.length & 0xff;
    out[o + 4] = (~part.length >> 8) & 0xff;
    out.set(part, o + 5);
    o += 5 + part.length;
  }
  new DataView(out.buffer).setUint32(o, adler32(data));
  return out;
}

function adler32(data: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (const byte of data) {
    a = (a + byte) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

let crcTable: Uint32Array | null = null;
function crc32(bytes: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crcTable[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const v = new DataView(out.buffer);
  v.setUint32(0, data.length);
  for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  v.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
