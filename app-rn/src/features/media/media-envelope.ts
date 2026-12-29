import { bytesToUtf8, utf8ToBytes } from '@noble/ciphers/utils.js';

import { fromBase64, toBase64 } from '@/crypto/encoding';

/**
 * Secret-media wire envelope decode. Ported from the legacy
 * app/.../chats/model/MediaPayload.kt (`MediaPayload` JSON + `MediaEnvelopeCodec`
 * binary KLMD/KLM2). The wire format is FROZEN; the app only DECODES — media is
 * carried inside the encrypted message body (same MessageCrypto path as text),
 * not via any server binary endpoint.
 *
 * `enum` is banned by the skill conventions, so kinds are an `as const` map.
 */
export const MEDIA_KIND = {
  image: 'IMAGE',
  video: 'VIDEO',
  pdf: 'PDF',
  document: 'DOCUMENT',
} as const;
export type MediaKind = (typeof MEDIA_KIND)[keyof typeof MEDIA_KIND];

const TYPE_TO_KIND: Record<string, MediaKind> = {
  image: MEDIA_KIND.image,
  video: MEDIA_KIND.video,
  pdf: MEDIA_KIND.pdf,
  document: MEDIA_KIND.document,
};

/** Map a legacy media `type` string to a renderable kind, or null if unknown. */
export function mediaKindOfType(type: string): MediaKind | null {
  return TYPE_TO_KIND[type] ?? null;
}

/** Decoded raw media ready for the RAM cache. `bytes` is plaintext (RAM-only). */
export interface MediaSnapshot {
  kind: MediaKind;
  mime: string;
  name: string;
  bytes: Uint8Array;
}

// --- MediaPayload: JSON envelope with base64 `data` (legacy v1) ----------------

export interface MediaPayload {
  v: number;
  kind: string;
  type: string;
  mime: string;
  name: string;
  size: number;
  data: string;
}

const KIND_MEDIA = 'media';

function isMediaPayload(value: unknown): value is MediaPayload {
  if (typeof value !== 'object' || value === null) return false;
  const o = value as Record<string, unknown>;
  return (
    o.kind === KIND_MEDIA &&
    typeof o.type === 'string' &&
    typeof o.mime === 'string' &&
    typeof o.name === 'string' &&
    typeof o.size === 'number' &&
    typeof o.data === 'string'
  );
}

/**
 * Parse a decrypted plaintext string as a media envelope, or null if it is a
 * plain text message. Quick-rejects (must start with `{` and contain `"kind"`)
 * mirror the legacy fast path so normal text never round-trips through JSON.
 */
export function decodeMediaPayloadOrNull(plaintext: string): MediaPayload | null {
  const trimmed = plaintext.trim();
  if (!trimmed.startsWith('{')) return null;
  if (!trimmed.includes('"kind"')) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  return isMediaPayload(parsed) ? parsed : null;
}

/** Decode a MediaPayload's base64 `data` into a renderable snapshot, or null. */
export function mediaPayloadToSnapshot(payload: MediaPayload): MediaSnapshot | null {
  const kind = mediaKindOfType(payload.type);
  if (kind === null) return null;
  return { kind, mime: payload.mime, name: payload.name, bytes: fromBase64(payload.data) };
}

/** Classify a MIME string into the wire `type` token used inside envelopes. */
export function mediaTypeFromMime(mime: string): string {
  const lower = mime.toLowerCase();
  if (lower.startsWith('image/')) return 'image';
  if (lower.startsWith('video/')) return 'video';
  if (lower === 'application/pdf') return 'pdf';
  return 'document';
}

/**
 * Encode a raw picked-media (bytes) into the legacy JSON MediaPayload envelope
 * for secret-room send. Ports `MediaPayload.encode` (app/.../chats/model/MediaPayload.kt).
 * The returned STRING is UTF-8; callers feed it into `encrypt(...)` and post
 * the resulting `ciphertext_body` / `body_nonce` on the plain `kind="text"`
 * message channel — the server never sees the file.
 *
 * Wire is FROZEN: `{v, kind:"media", type, mime, name, size, data:base64(bytes)}`.
 */
export function encodeMediaPayload(params: {
  type: string;
  mime: string;
  name: string;
  bytes: Uint8Array;
}): string {
  const payload: MediaPayload = {
    v: 1,
    kind: KIND_MEDIA,
    type: params.type,
    mime: params.mime,
    name: params.name,
    size: params.bytes.length,
    data: toBase64(params.bytes),
  };
  return JSON.stringify(payload);
}

// --- MediaRefPayload: v2 JSON envelope referencing an uploaded blob ------------
//
// Large secret videos cannot ride the message body (2GB inline = OOM), so the
// sender chunk-encrypts the file with a fresh 32-byte fileKey, uploads the
// ciphertext blob via presigned URL, and sends THIS tiny envelope through the
// normal encrypted-text channel. The server only ever sees the blob ciphertext
// and this envelope's ciphertext — the fileKey exists solely inside E2E bodies.
// New in v2 — old clients cannot decode it; existing v1/KLMD/KLM2 stay FROZEN.

const KIND_MEDIA_REF = 'media_ref';

export interface MediaRefPayload {
  v: number;
  kind: string;
  type: string;
  mime: string;
  name: string;
  /** Plaintext size in bytes (framing input for chunk decrypt). */
  size: number;
  media_id: string;
  /** base64(32-byte single-use file key). */
  file_key: string;
  chunk_size: number;
  chunk_count: number;
  /**
   * 일반채팅 동영상의 말풍선 미리보기 (2026-10-21 · 선택). 받는 쪽은 이 칸으로 원본을 받기
   * 전에 포스터 · 길이를 그린다. 옛 앱은 모르는 칸이라 무시한다(필수 칸만 검사한다).
   * 비밀채팅은 싣지 않는다 — 미리보기가 잠금 없이 말풍선에 보이면 안 된다.
   */
  duration_ms?: number;
  preview?: MediaRefPreview;
  /**
   * 여러 개를 한 번에 보낸 묶음의 표식 (2026-11-07 · 선택). 작은 첨부 봉투(`MEDIA` sentinel)의
   * `album` 칸과 같은 모양이다 — 큰 동영상도 같은 묶음 id 로 한 덩어리로 그려진다. 옛 앱은
   * 모르는 칸이라 무시하고 한 개씩 그린다. 값은 믿기 전에 `parseAlbumTag` 로 확인한다.
   */
  album?: MediaRefAlbum;
}

/** `album` 칸 — `MediaAlbumTag` 와 같은 모양(이 모듈이 chats 코덱을 import 하면 순환이 된다). */
export interface MediaRefAlbum {
  id: string;
  index: number;
  count: number;
  kind?: string;
}

/** `preview` 칸 — 봉투의 인라인 썸네일(`MediaThumbnail`)과 같은 뜻 · 크기 상한(10KB). */
export interface MediaRefPreview {
  /** base64(썸네일 바이트). */
  thumb: string;
  /** 'image'(JPEG 등) · 'thumbhash'. 생략 시 image. */
  format?: string;
  width: number;
  height: number;
}

function isMediaRefPayload(value: unknown): value is MediaRefPayload {
  if (typeof value !== 'object' || value === null) return false;
  const o = value as Record<string, unknown>;
  return (
    o.kind === KIND_MEDIA_REF &&
    typeof o.type === 'string' &&
    typeof o.mime === 'string' &&
    typeof o.name === 'string' &&
    typeof o.size === 'number' &&
    typeof o.media_id === 'string' &&
    typeof o.file_key === 'string' &&
    typeof o.chunk_size === 'number' &&
    typeof o.chunk_count === 'number'
  );
}

/**
 * Parse a decrypted plaintext string as a media_ref envelope, or null for
 * plain text / other envelope kinds. Same quick-reject fast path as
 * {@link decodeMediaPayloadOrNull}.
 */
export function decodeMediaRefPayloadOrNull(plaintext: string): MediaRefPayload | null {
  const trimmed = plaintext.trim();
  if (!trimmed.startsWith('{')) return null;
  if (!trimmed.includes('"kind"')) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  return isMediaRefPayload(parsed) ? parsed : null;
}

/** Encode a media_ref envelope (UTF-8 string → feed into `encrypt(...)`). */
export function encodeMediaRefPayload(params: {
  type: string;
  mime: string;
  name: string;
  size: number;
  mediaId: string;
  fileKey: Uint8Array;
  chunkSize: number;
  chunkCount: number;
  /** 동영상 길이(ms) — 일반채팅만 (`MediaRefPayload.duration_ms`). */
  durationMs?: number;
  /** 말풍선 미리보기 — 일반채팅만 (`MediaRefPayload.preview`). */
  preview?: { bytes: Uint8Array; format?: string; width: number; height: number };
  /** 여러 개를 한 번에 보낸 묶음 표식 (`MediaRefPayload.album`). */
  album?: MediaRefAlbum;
}): string {
  const payload: MediaRefPayload = {
    v: 2,
    kind: KIND_MEDIA_REF,
    type: params.type,
    mime: params.mime,
    name: params.name,
    size: params.size,
    media_id: params.mediaId,
    file_key: toBase64(params.fileKey),
    chunk_size: params.chunkSize,
    chunk_count: params.chunkCount,
  };
  if (
    params.durationMs !== undefined &&
    Number.isFinite(params.durationMs) &&
    params.durationMs > 0
  ) {
    payload.duration_ms = Math.round(params.durationMs);
  }
  const preview = params.preview;
  if (
    preview !== undefined &&
    preview.bytes.length > 0 &&
    preview.bytes.length <= MEDIA_REF_PREVIEW_MAX_BYTES &&
    preview.width > 0 &&
    preview.height > 0
  ) {
    payload.preview = {
      thumb: toBase64(preview.bytes),
      ...(preview.format !== undefined && { format: preview.format }),
      width: preview.width,
      height: preview.height,
    };
  }
  if (params.album !== undefined) {
    const { id, index, count, kind } = params.album;
    payload.album = { id, index, count, ...(kind !== undefined && { kind }) };
  }
  return JSON.stringify(payload);
}

/** media_ref 미리보기 상한 — 봉투 인라인 썸네일과 같은 10KB. */
export const MEDIA_REF_PREVIEW_MAX_BYTES = 10 * 1024;

/**
 * 받은 media_ref 의 미리보기 · 길이를 말풍선용으로 꺼낸다. 형식이 틀린 칸은 버린다 —
 * 미리보기가 없을 뿐 동영상 자체는 그대로 재생된다.
 */
export function mediaRefPreviewOf(payload: MediaRefPayload): {
  durationMs?: number;
  thumbnail?: {
    inlineBlob: Uint8Array;
    width: number;
    height: number;
    format?: 'image' | 'thumbhash';
  };
} {
  const out: ReturnType<typeof mediaRefPreviewOf> = {};
  const d = payload.duration_ms;
  if (typeof d === 'number' && Number.isFinite(d) && d > 0) out.durationMs = d;
  const p = payload.preview;
  if (
    typeof p === 'object' &&
    p !== null &&
    typeof p.thumb === 'string' &&
    typeof p.width === 'number' &&
    typeof p.height === 'number' &&
    p.width > 0 &&
    p.height > 0
  ) {
    try {
      const bytes = fromBase64(p.thumb);
      if (bytes.length > 0 && bytes.length <= MEDIA_REF_PREVIEW_MAX_BYTES) {
        out.thumbnail = {
          inlineBlob: bytes,
          width: p.width,
          height: p.height,
          ...(p.format === 'thumbhash'
            ? { format: 'thumbhash' as const }
            : { format: 'image' as const }),
        };
      }
    } catch {
      // 깨진 base64 — 미리보기만 버린다.
    }
  }
  return out;
}

/** Decode the base64 file key from a media_ref envelope, or null if malformed. */
export function mediaRefFileKey(payload: MediaRefPayload): Uint8Array | null {
  try {
    const key = fromBase64(payload.file_key);
    return key.length === 32 ? key : null;
  } catch {
    return null;
  }
}

// --- MediaEnvelopeCodec: binary KLMD (single) / KLM2 (multipart) ---------------

export interface MediaHeader {
  v: number;
  type: string;
  mime: string;
  name: string;
  size: number;
}

export interface MediaPart {
  header: MediaHeader;
  bytes: Uint8Array;
}

export interface MediaBundle {
  parts: MediaPart[];
}

const MAGIC_V1 = [0x4b, 0x4c, 0x4d, 0x44]; // 'KLMD'
const MAGIC_V2 = [0x4b, 0x4c, 0x4d, 0x32]; // 'KLM2'
const MAX_HEADER_LEN = 4_096;
const MAX_MANIFEST_LEN = 65_536;

function matchesMagic(bytes: Uint8Array, magic: number[]): boolean {
  if (bytes.length < magic.length) return false;
  for (let i = 0; i < magic.length; i += 1) {
    if (bytes[i] !== magic[i]) return false;
  }
  return true;
}

function readBigEndianInt(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) |
      (bytes[offset + 1] << 16) |
      (bytes[offset + 2] << 8) |
      bytes[offset + 3]) >>>
    0
  );
}

function writeBigEndianInt(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = (value >>> 24) & 0xff;
  bytes[offset + 1] = (value >>> 16) & 0xff;
  bytes[offset + 2] = (value >>> 8) & 0xff;
  bytes[offset + 3] = value & 0xff;
}

interface ManifestPart {
  type: string;
  mime: string;
  name: string;
  size: number;
}

function isManifestPart(value: unknown): value is ManifestPart {
  if (typeof value !== 'object' || value === null) return false;
  const o = value as Record<string, unknown>;
  return (
    typeof o.type === 'string' &&
    typeof o.mime === 'string' &&
    typeof o.name === 'string' &&
    typeof o.size === 'number'
  );
}

/** Decode a KLMD single envelope → one part, or null. */
function decodeV1(bytes: Uint8Array): MediaBundle | null {
  if (bytes.length < MAGIC_V1.length + 4) return null;
  const headerLen = readBigEndianInt(bytes, 4);
  if (headerLen <= 0 || headerLen > MAX_HEADER_LEN) return null;
  const headerStart = MAGIC_V1.length + 4;
  const headerEnd = headerStart + headerLen;
  if (bytes.length < headerEnd) return null;
  let header: unknown;
  try {
    header = JSON.parse(bytesToUtf8(bytes.slice(headerStart, headerEnd)));
  } catch {
    return null;
  }
  if (!isManifestPart(header)) return null;
  const h = header as ManifestPart & { v?: number };
  return {
    parts: [
      {
        header: { v: typeof h.v === 'number' ? h.v : 1, ...partHeader(h) },
        bytes: bytes.slice(headerEnd),
      },
    ],
  };
}

function partHeader(p: ManifestPart): Omit<MediaHeader, 'v'> {
  return { type: p.type, mime: p.mime, name: p.name, size: p.size };
}

/** Decode a KLM2 multipart bundle, validating that declared sizes fit the body. */
function decodeV2(bytes: Uint8Array): MediaBundle | null {
  const manifestLen = readBigEndianInt(bytes, 4);
  if (manifestLen <= 0 || manifestLen > MAX_MANIFEST_LEN) return null;
  const manifestStart = MAGIC_V2.length + 4;
  const manifestEnd = manifestStart + manifestLen;
  if (bytes.length < manifestEnd) return null;
  let manifest: unknown;
  try {
    manifest = JSON.parse(bytesToUtf8(bytes.slice(manifestStart, manifestEnd)));
  } catch {
    return null;
  }
  if (typeof manifest !== 'object' || manifest === null) return null;
  const rawParts = (manifest as Record<string, unknown>).parts;
  if (!Array.isArray(rawParts) || rawParts.length === 0) return null;

  const parts: MediaPart[] = [];
  let cursor = manifestEnd;
  for (const rp of rawParts) {
    if (!isManifestPart(rp) || rp.size < 0) return null;
    if (cursor + rp.size > bytes.length) return null; // size-sum exceeds body
    parts.push({
      header: { v: 1, ...partHeader(rp) },
      bytes: bytes.slice(cursor, cursor + rp.size),
    });
    cursor += rp.size;
  }
  return { parts };
}

/** Decode a binary media envelope (KLMD single or KLM2 multipart), or null. */
export function decodeMediaBundleOrNull(bytes: Uint8Array): MediaBundle | null {
  if (bytes.length < 8) return null;
  if (matchesMagic(bytes, MAGIC_V1)) return decodeV1(bytes);
  if (matchesMagic(bytes, MAGIC_V2)) return decodeV2(bytes);
  return null;
}

/**
 * Encode a single media file into the binary KLMD (v1) envelope — the exact
 * inverse of {@link decodeMediaBundleOrNull}'s v1 path and a byte-for-byte match
 * of the legacy `MediaEnvelopeCodec.encode` (app/.../MediaPayload.kt):
 *
 *   [4B 'KLMD'][4B header-json length BE][header JSON UTF-8][raw file bytes]
 *
 * Unlike the JSON `MediaPayload` form ({@link encodeMediaPayload}), the file
 * bytes are carried RAW — never base64'd into a JSON string. That avoids the
 * ~4× size blow-up (base64 → JSON.stringify → utf8ToBytes over the whole file)
 * that froze the app when a 20 MB video was sent; the sender feeds the returned
 * bytes straight into `encryptBytes(...)`. The header is tiny (~100 B).
 */
export function encodeMediaEnvelopeV1(
  header: { type: string; mime: string; name: string; size: number },
  fileBytes: Uint8Array,
): Uint8Array {
  const headerJson = utf8ToBytes(
    JSON.stringify({
      v: 1,
      type: header.type,
      mime: header.mime,
      name: header.name,
      size: header.size,
    }),
  );
  const out = new Uint8Array(MAGIC_V1.length + 4 + headerJson.length + fileBytes.length);
  out.set(MAGIC_V1, 0);
  writeBigEndianInt(out, MAGIC_V1.length, headerJson.length);
  out.set(headerJson, MAGIC_V1.length + 4);
  out.set(fileBytes, MAGIC_V1.length + 4 + headerJson.length);
  return out;
}

/** Map a decoded bundle to renderable snapshots, dropping unknown-kind parts. */
export function mediaBundleToSnapshots(bundle: MediaBundle): MediaSnapshot[] {
  const snaps: MediaSnapshot[] = [];
  for (const part of bundle.parts) {
    const kind = mediaKindOfType(part.header.type);
    if (kind === null) continue;
    snaps.push({ kind, mime: part.header.mime, name: part.header.name, bytes: part.bytes });
  }
  return snaps;
}

/**
 * Decode decrypted plaintext BYTES into renderable snapshots, trying the binary
 * envelope (KLMD/KLM2) first and falling back to the JSON MediaPayload. Returns
 * `[]` for a non-media (plain text) body. This is the single entry the viewer
 * uses after `decryptToBytes`, so it handles both legacy wire forms uniformly.
 */
export function decodeSecretMediaSnapshots(plaintextBytes: Uint8Array): MediaSnapshot[] {
  const bundle = decodeMediaBundleOrNull(plaintextBytes);
  if (bundle) return mediaBundleToSnapshots(bundle);
  let text: string;
  try {
    text = bytesToUtf8(plaintextBytes);
  } catch {
    return [];
  }
  const payload = decodeMediaPayloadOrNull(text);
  if (!payload) return [];
  const snap = mediaPayloadToSnapshot(payload);
  return snap ? [snap] : [];
}

// --- Thread-side media marker (cheap classify of the decrypted STRING) ---------

/** A media message in the timeline — metadata only; plaintext bytes stay in the cache. */
export interface ChatMediaMarker {
  kind: MediaKind;
  name: string;
}

/** Preview label for a media bubble (legacy MediaPayload.previewLabel). */
export function mediaPreviewLabel(marker: ChatMediaMarker): string {
  if (marker.kind === MEDIA_KIND.video) return '🎬 동영상';
  if (marker.kind === MEDIA_KIND.pdf) return `📕 ${marker.name}`;
  if (marker.kind === MEDIA_KIND.document) return `📄 ${marker.name}`;
  return '🖼️ 사진';
}

/**
 * Classify a decrypted plaintext STRING as a media envelope (JSON form), or null
 * for plain text. The timeline shows a preview label instead of the raw JSON; the
 * viewer does the full byte decode. Binary KLMD/KLM2 bodies are not string-typed
 * and classify in the viewer (decodeSecretMediaSnapshots), not here.
 */
export function classifyMediaMarker(plaintext: string): ChatMediaMarker | null {
  const payload = decodeMediaPayloadOrNull(plaintext);
  if (payload) {
    const kind = mediaKindOfType(payload.type);
    return kind === null ? null : { kind, name: payload.name };
  }
  // v2 media_ref (large video via uploaded blob): same bubble marker — the
  // timeline never needs the blob, only the kind/name for the preview label.
  const ref = decodeMediaRefPayloadOrNull(plaintext);
  if (ref) {
    const kind = mediaKindOfType(ref.type);
    return kind === null ? null : { kind, name: ref.name };
  }
  return null;
}

/**
 * Classify decrypted plaintext BYTES as a media envelope for the thread bubble,
 * covering BOTH wire forms: the binary KLMD/KLM2 envelope (video, first part's
 * header) and — via UTF-8 fallback — the legacy JSON `MediaPayload` (photo).
 * Returns null for a plain-text body. This is the bytes-level companion to
 * {@link classifyMediaMarker}; the secret thread decrypts to bytes and calls
 * this so a binary video body renders as "(동영상)" instead of garbage text.
 */
export function classifyMediaMarkerBytes(plaintextBytes: Uint8Array): ChatMediaMarker | null {
  const bundle = decodeMediaBundleOrNull(plaintextBytes);
  if (bundle && bundle.parts.length > 0) {
    const part = bundle.parts[0];
    const kind = mediaKindOfType(part.header.type);
    return kind === null ? null : { kind, name: part.header.name };
  }
  let text: string;
  try {
    text = bytesToUtf8(plaintextBytes);
  } catch {
    return null;
  }
  return classifyMediaMarker(text);
}
