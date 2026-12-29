import QRCode from 'qrcode';

import { QR_ERROR_CORRECTION, QR_QUIET_ZONE_MODULES } from './qr-model';

/**
 * 친구 QR 을 PNG 로 — 내 QR 화면의 `QR 공유` 가 OS 공유 시트(카카오톡 등)에 넘기는 그림.
 *
 * 화면의 QR 을 찍지 않고 인코더의 모듈 행렬에서 바로 그린다. 마스티콘 저장(`maker-png.ts`)과
 * 같은 이유다 — 화면 캡처는 배율에 따라 칸 경계가 번지고, 캡처 라이브러리(네이티브)를 넣으면
 * 앱을 다시 빌드해야 한다. 행렬은 화면 카드와 같은 인코더 · 같은 payload · 같은 ECC 라 같은 QR 이다.
 *
 * 화면 카드는 라임 바탕이지만 그림은 **흰 바탕 · 순흑 모듈 · 사방 4모듈 여백**이다. 받은 사람이
 * 다른 기기 화면이나 인쇄물로 비추고, 메신저가 줄이거나 다시 압축해도 읽히게 하려는 것이다.
 * 모듈 한 칸은 정수 픽셀이라 경계가 번지지 않는다.
 *
 * 형식: 1비트 그레이스케일(0 검정 · 1 흰색)에 압축 없는(stored) deflate 블록이라 zlib 없이
 * JS 만으로 된다. 한 변 1024px 남짓에 140KB 안팎.
 */

/** 그림 한 변의 최소 픽셀. 모듈 한 칸이 정수 픽셀이 되도록 이 값 이상에서 맞춘다. */
export const QR_IMAGE_MIN_PX = 1024;

export function renderQrPng(value: string): Uint8Array {
  const { modules } = QRCode.create(value, { errorCorrectionLevel: QR_ERROR_CORRECTION });
  const count = modules.size;
  const span = count + 2 * QR_QUIET_ZONE_MODULES;
  const scale = Math.ceil(QR_IMAGE_MIN_PX / span);
  const side = span * scale;

  // 줄마다 필터 바이트(0) + 8픽셀씩 묶은 바이트(왼쪽 픽셀이 높은 비트). 비트 1 = 흰색.
  // 모듈 한 줄을 그려 두고 scale 번 복사한다 — 픽셀마다 행렬을 찾지 않는다.
  const stride = 1 + Math.ceil(side / 8);
  const raw = new Uint8Array(stride * side);
  const line = new Uint8Array(stride);
  for (let moduleRow = 0; moduleRow < span; moduleRow += 1) {
    line.fill(0xff, 1);
    const row = moduleRow - QR_QUIET_ZONE_MODULES;
    if (row >= 0 && row < count) {
      for (let col = 0; col < count; col += 1) {
        if (!modules.get(row, col)) continue;
        const left = (col + QR_QUIET_ZONE_MODULES) * scale;
        for (let x = left; x < left + scale; x += 1) line[1 + (x >> 3)] &= ~(0x80 >> (x & 7));
      }
    }
    for (let k = 0; k < scale; k += 1) raw.set(line, (moduleRow * scale + k) * stride);
  }

  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, side);
  view.setUint32(4, side);
  ihdr[8] = 1; // 비트 깊이
  ihdr[9] = 0; // 그레이스케일. 압축 · 필터 · 인터레이스는 0(기본)

  return concat([
    PNG_SIGNATURE,
    chunk('IHDR', ihdr),
    chunk('IDAT', zlibStored(raw)),
    chunk('IEND', new Uint8Array(0)),
  ]);
}

const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** 압축 없는 deflate 블록(최대 65535바이트씩)을 zlib 머리 · Adler-32 꼬리로 감싼다. */
function zlibStored(data: Uint8Array): Uint8Array {
  const MAX_BLOCK = 0xffff;
  const blocks = Math.max(1, Math.ceil(data.length / MAX_BLOCK));
  const out = new Uint8Array(2 + blocks * 5 + data.length + 4);
  // CMF 0x78(deflate · 32K 창) + FLG 0x01 — 0x7801 은 31 의 배수라 머리 검사를 통과한다.
  out[0] = 0x78;
  out[1] = 0x01;
  let offset = 2;
  for (let i = 0; i < blocks; i += 1) {
    const part = data.subarray(i * MAX_BLOCK, Math.min(data.length, (i + 1) * MAX_BLOCK));
    out[offset] = i === blocks - 1 ? 1 : 0; // BFINAL, BTYPE 00(stored)
    out[offset + 1] = part.length & 0xff;
    out[offset + 2] = part.length >>> 8;
    out[offset + 3] = ~part.length & 0xff;
    out[offset + 4] = (~part.length >>> 8) & 0xff;
    out.set(part, offset + 5);
    offset += 5 + part.length;
  }
  new DataView(out.buffer).setUint32(offset, adler32(data));
  return out;
}

function adler32(data: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (let i = 0; i < data.length; i += 1) {
    a = (a + data[i]) % 65521;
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
  for (let i = 0; i < bytes.length; i += 1) crc = crcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** 길이 · 종류 · 데이터 · CRC(종류 + 데이터). */
function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}
