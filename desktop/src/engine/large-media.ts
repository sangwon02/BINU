/**
 * 큰 영상(8 MiB 넘는 일반 1:1 영상 · media_ref) — 휴대폰과 같은 청크 암호(`app-rn/src/crypto/chunked-file-crypto.ts`):
 *   암호문 = 청크ᵢ(AES-256-GCM, 파일 열쇠, nonce = 12바이트 빅엔디언 i) ‖ 태그16 를 이어 붙인 것.
 * 받기: 암호문을 그대로 디스크 캐시에 받고(암호문이라 안전), 재생기가 원하는 구간의 청크만 그때그때 푼다 —
 * 평문은 디스크에 남지 않는다. 보내기: 파일을 청크씩 읽어 봉인 → /media/uploads 에 올리고 media_ref 글을 만든다.
 */

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { createWriteStream, existsSync } from 'node:fs';
import { open, rename, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { fromBase64 } from '@/crypto/encoding';
import {
  decodeMediaRefPayloadOrNull,
  encodeMediaRefPayload,
  type MediaRefPayload,
} from '@/features/media/media-envelope';

const TAG = 16;
/** 휴대폰과 같은 청크 크기(새로 보낼 때). 받을 때는 글에 적힌 값을 쓴다. */
export const LARGE_CHUNK = 16 * 1024 * 1024;
/** 휴대폰 대용량 상한(`LARGE_VIDEO_MAX_PLAIN_BYTES`). */
export const LARGE_MAX = 2 * 1024 ** 3;

const nonceOf = (i: number) => {
  const n = Buffer.alloc(12);
  n.writeUInt32BE(i, 8);
  return n;
};
const sealedSize = (ref: Pick<MediaRefPayload, 'size' | 'chunk_count'>) =>
  ref.size + ref.chunk_count * TAG;

export function largeRefOf(text: string | null): MediaRefPayload | null {
  return text === null ? null : decodeMediaRefPayloadOrNull(text);
}

/** 암호문을 캐시 파일로 받는다(이미 있으면 그대로). 크기가 안 맞으면 버린다. */
export async function fetchLargeCiphertext(
  server: string,
  token: string,
  ref: MediaRefPayload,
  cacheDir: string,
): Promise<string> {
  if (!/^[0-9a-f]{32}$/.test(ref.media_id)) throw new Error('bad media id');
  const path = join(cacheDir, `${ref.media_id}.enc`);
  if (existsSync(path) && (await stat(path)).size === sealedSize(ref)) return path;
  const auth = { authorization: `Bearer ${token}` };
  const r = await fetch(`${server}/media/uploads/${ref.media_id}/download-url`, {
    headers: auth,
    signal: AbortSignal.timeout(15_000),
  });
  if (!r.ok) throw new Error(`download-url ${r.status}`);
  const { download_url, requires_auth } = (await r.json()) as {
    download_url: string;
    requires_auth: boolean;
  };
  const to = new URL(download_url, server);
  const ours = to.origin === new URL(server).origin;
  const res = await fetch(to, { headers: requires_auth && ours ? auth : {} });
  if (!res.ok || res.body === null) throw new Error(`large download ${res.status}`);
  const part = `${path}.part`;
  await pipeline(Readable.fromWeb(res.body as never), createWriteStream(part));
  if ((await stat(part)).size !== sealedSize(ref)) {
    await unlink(part).catch(() => undefined);
    throw new Error('large download size mismatch');
  }
  await rename(part, path);
  return path;
}

/** 캐시된 암호문에서 평문 [start, end] 구간만 풀어 돌려준다. 청크 하나를 기억해 이어지는 요청을 빠르게. */
export function largeReader(path: string, ref: MediaRefPayload) {
  const key = Buffer.from(fromBase64(ref.file_key));
  const chunk = ref.chunk_size;
  let last: { i: number; plain: Buffer } | null = null;
  const plainChunk = async (i: number): Promise<Buffer> => {
    if (last?.i === i) return last.plain;
    const len = Math.min(chunk, ref.size - i * chunk);
    const sealed = Buffer.alloc(len + TAG);
    const fh = await open(path, 'r');
    try {
      await fh.read(sealed, 0, sealed.length, i * (chunk + TAG));
    } finally {
      await fh.close();
    }
    const d = createDecipheriv('aes-256-gcm', key, nonceOf(i));
    d.setAuthTag(sealed.subarray(len));
    const plain = Buffer.concat([d.update(sealed.subarray(0, len)), d.final()]);
    last = { i, plain };
    return plain;
  };
  return async (start: number, end: number): Promise<Buffer> => {
    const parts: Buffer[] = [];
    for (let i = Math.floor(start / chunk); i <= Math.floor(end / chunk); i++) {
      const p = await plainChunk(i);
      const from = i * chunk;
      parts.push(p.subarray(Math.max(0, start - from), Math.min(p.length, end - from + 1)));
    }
    return Buffer.concat(parts);
  };
}

/**
 * 큰 영상 보내기 — 휴대폰과 같은 청크 봉인으로 올리고 media_ref 글을 돌려준다.
 * shortcut: 암호문을 메모리에 모아 한 번에 올린다(최대 2 GB + 태그), 넘치면 임시 파일 · 스트리밍 업로드로.
 */
export async function uploadLargeVideo(
  server: string,
  token: string,
  peer: string,
  file: { path: string; size: number; mime: string; name: string },
  preview?: { bytes: Uint8Array; width: number; height: number },
): Promise<string> {
  const auth = { authorization: `Bearer ${token}` };
  const fileKey = randomBytes(32);
  const count = Math.max(1, Math.ceil(file.size / LARGE_CHUNK));
  const sealed: Buffer[] = [];
  const fh = await open(file.path, 'r');
  try {
    for (let i = 0; i < count; i++) {
      const len = Math.min(LARGE_CHUNK, file.size - i * LARGE_CHUNK);
      const plain = Buffer.alloc(len);
      await fh.read(plain, 0, len, i * LARGE_CHUNK);
      const c = createCipheriv('aes-256-gcm', fileKey, nonceOf(i));
      sealed.push(c.update(plain), c.final(), c.getAuthTag());
    }
  } finally {
    await fh.close();
  }
  const body = Buffer.concat(sealed);
  const created = await fetch(`${server}/media/uploads`, {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({ conversation_id: peer, file_size: body.length }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!created.ok) throw new Error(`large create ${created.status}`);
  const { media_id, upload } = (await created.json()) as {
    media_id: string;
    upload: { url: string; headers: Record<string, string>; requires_auth: boolean };
  };
  const to = new URL(upload.url, server);
  const put = await fetch(to, {
    method: 'PUT',
    headers: { ...upload.headers, ...(upload.requires_auth ? auth : {}) },
    body,
  });
  if (!put.ok) throw new Error(`large upload ${put.status}`);
  const done = await fetch(`${server}/media/uploads/${media_id}/complete`, {
    method: 'POST',
    headers: auth,
  });
  if (!done.ok) throw new Error(`large complete ${done.status}`);
  return encodeMediaRefPayload({
    type: 'video',
    mime: file.mime,
    name: file.name,
    size: file.size,
    mediaId: media_id,
    fileKey,
    chunkSize: LARGE_CHUNK,
    chunkCount: count,
    ...(preview ? { preview: { ...preview, format: 'image' } } : {}),
  });
}
