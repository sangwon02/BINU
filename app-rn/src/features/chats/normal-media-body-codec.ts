/**
 * Normal-chat media body sentinel codec · Phase 1 M9 B5 UI wiring.
 *
 * Signal 봉투 · plaintext (UTF-8 텍스트) 는 · 기존 · 순수 텍스트 메시지와 · 미디어
 * 메시지를 · 하나의 · `bodyText` 필드로 · 다뤄야 한다 (DAO 스키마 추가 없이).
 * 이 파일은 · 두 부류를 · 무손실 · 구분하기 위한 · 미미한 · sentinel 프리픽스
 * 규약과 · JSON 직렬화를 · 담당한다.
 *
 * 형식:
 *   text  : "<user 텍스트 그대로>"
 *   media : `\x1EMEDIA\x1E` || JSON(SerializedMediaBody)  (UTF-8)
 *
 * ⚠️ Sentinel 선정 규율 (2026-07-21 · 실기기 · 검증 후):
 *   • U+0000 (null) 은 · SQLite TEXT 컬럼 · 저장 시 · C-스타일 문자열 종료로 인식 ·
 *     bodyText 가 **전체 truncate** 되어 · 빈 문자열로 · 재기동 시 · 로드됨.
 *   • 대신 · U+001E (INFORMATION SEPARATOR TWO · Record Separator) 사용.
 *     - ASCII 제어 문자 · 정상 텍스트 입력에서 · 발생하지 않음.
 *     - SQLite / SQLCipher · non-null 바이트 · truncation 없음.
 *     - JSON.stringify · 결과에도 · 등장하지 않음 (제어 문자는 U+001E 로 escape).
 *   • 앞뒤 대칭 · 오탐 방지 · 파싱 안정.
 */

import { fromBase64, toBase64 } from '@/crypto/encoding';
import type { MediaBody } from '@/crypto/normal/media';
import { decodeMediaBody, encodeMediaBody } from '@/crypto/normal/media';
import { translate } from '@/features/i18n/language-store';
import { decodeMediaRefPayloadOrNull } from '@/features/media/media-envelope';

const MEDIA_SENTINEL = '\x1EMEDIA\x1E';

/** 한 번에 묶어 보낼 수 있는 사진 · 동영상 · 파일 수. 피커 선택 한도와 수신측 검증이 같은 값을 쓴다. */
export const MEDIA_ALBUM_MAX = 10;

/**
 * 묶음의 종류 (2026-11-07). 사진만 묶던 표식을 동영상 · 파일 묶음에도 쓰면서 생겼다.
 * 받는 쪽은 이 값으로 그리는 모양(그리드 · 목록)과 목록 미리보기 문구(`사진 N장` · `동영상 N개` ·
 * `파일 N개`)를 고른다. 칸이 없는 표식(이전 앱이 보낸 사진 묶음)은 사진이다.
 */
export const MEDIA_ALBUM_KIND = {
  photo: 'photo',
  video: 'video',
  file: 'file',
} as const;
export type MediaAlbumKind = (typeof MEDIA_ALBUM_KIND)[keyof typeof MEDIA_ALBUM_KIND];

const ALBUM_KINDS: readonly string[] = Object.values(MEDIA_ALBUM_KIND);

/**
 * 여러 개를 한 번에 보낸 묶음(사진 · 동영상 · 파일)의 표식.
 *
 * 첨부는 **한 개 = 메시지 한 통**으로 그대로 나가고(봉인 · 업로드 · 재시도 단위가
 * 바뀌지 않는다), 같은 `id` 를 단 메시지끼리 화면에서만 한 덩어리로 묶는다.
 * 표식을 모르는 구버전 앱은 JSON 의 모르는 칸을 무시하므로 예전처럼 한 개씩 그린다.
 */
export interface MediaAlbumTag {
  /** 묶음마다 새로 뽑는 무작위 id. */
  id: string;
  /** 고른 순서(0부터). 그리드 칸 순서다. */
  index: number;
  /** 고른 개수. 일부가 실패해도 그대로 둔다. */
  count: number;
  /** 묶음 종류. 없으면 사진 묶음(이전 앱 · 2026-11-07 이전). */
  kind?: MediaAlbumKind;
}

/** 표식의 종류 — 칸이 없으면 사진이다. */
export function mediaAlbumKindOf(tag: MediaAlbumTag): MediaAlbumKind {
  return tag.kind ?? MEDIA_ALBUM_KIND.photo;
}

interface SentinelJson {
  /** Base64 · encoded MediaBody bytes (from `encodeMediaBody`). */
  body: string;
  /** 옵션 · 원본 filename · doc/audio bubble 라벨. */
  filename?: string;
  /** 옵션 · 여러 장 묶음 표식. */
  album?: MediaAlbumTag;
  /** 동영상 · 파일 묶음의 표식 — 옛 앱이 사진 묶음으로 읽지 않게 칸을 나눴다. */
  bundle?: MediaAlbumTag;
}

/**
 * 봉투에서 꺼낸 값을 믿기 전에 모양을 확인한다 — 이상하면 묶지 않고 한 장으로 그린다.
 * 모르는 종류 값은 버린다(사진으로 본다) — 종류 하나 때문에 묶음 전체를 버리지 않는다.
 */
export function parseAlbumTag(value: unknown): MediaAlbumTag | null {
  if (typeof value !== 'object' || value === null) return null;
  const { id, index, count, kind } = value as Record<string, unknown>;
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) return null;
  if (!Number.isInteger(count) || (count as number) < 2 || (count as number) > MEDIA_ALBUM_MAX)
    return null;
  if (!Number.isInteger(index) || (index as number) < 0 || (index as number) >= (count as number))
    return null;
  const tag: MediaAlbumTag = { id, index: index as number, count: count as number };
  if (typeof kind === 'string' && ALBUM_KINDS.includes(kind)) tag.kind = kind as MediaAlbumKind;
  return tag;
}

/** 봉투에 실을 표식 — 받은 값을 그대로 옮기지 않고 아는 칸만 다시 만든다. */
export function albumTagJson(album: MediaAlbumTag): MediaAlbumTag {
  return {
    id: album.id,
    index: album.index,
    count: album.count,
    ...(album.kind !== undefined && { kind: album.kind }),
  };
}

/** sentinel 본문의 JSON 부분. 미디어가 아니거나 깨졌으면 null. */
function sentinelJsonOf(text: string): unknown {
  if (!text.startsWith(MEDIA_SENTINEL)) return null;
  try {
    return JSON.parse(text.slice(MEDIA_SENTINEL.length)) as unknown;
  } catch {
    return null;
  }
}

/**
 * 봉투 JSON 의 묶음 표식. 사진 묶음은 `album`, 동영상 · 파일 묶음은 `bundle` 칸에 있다
 * ({@link encodeMediaBodyText}).
 */
function bundleTagOfJson(json: object): MediaAlbumTag | null {
  if ('bundle' in json) return parseAlbumTag(json.bundle);
  return 'album' in json ? parseAlbumTag(json.album) : null;
}

/**
 * 메시지 본문에서 묶음 표식만 읽는다. 봉투(protobuf)는 풀지 않으므로 목록 전체를
 * 훑어 묶을 때 써도 가볍다.
 *
 * 큰 동영상(`media_ref` 봉투 JSON)도 같은 표식을 싣는다(2026-11-07 · 동영상 묶음) — 작은 영상과
 * 큰 영상이 섞인 묶음도 한 덩어리로 묶여야 한다.
 */
export function mediaAlbumOf(text: string): MediaAlbumTag | null {
  const json = sentinelJsonOf(text);
  if (typeof json === 'object' && json !== null) return bundleTagOfJson(json);
  const ref = decodeMediaRefPayloadOrNull(text);
  return ref?.album === undefined ? null : parseAlbumTag(ref.album);
}

/**
 * 미디어 메시지 · MediaBody + 옵션 filename → sentinel 프리픽스 UTF-8 문자열.
 */
export function encodeMediaBodyText(
  body: MediaBody,
  options?: { filename?: string; album?: MediaAlbumTag },
): string {
  const bodyBytes = encodeMediaBody(body);
  const json: SentinelJson = { body: toBase64(bodyBytes) };
  if (options?.filename !== undefined && options.filename.length > 0) {
    json.filename = options.filename;
  }
  if (options?.album !== undefined) {
    // ⚠️ 동영상 · 파일 묶음을 `album` 칸에 싣지 마라. 옛 앱은 `album` 을 전부 사진 묶음으로 읽어 바둑판에
    // 넣는데 그 뷰어는 사진만 그려서, 영상을 재생하지 못하고 문서도 열지 못한다. 모르는 칸인 `bundle` 에
    // 실으면 옛 앱은 무시하고 예전처럼 한 개씩 그린다.
    const tag = albumTagJson(options.album);
    if (mediaAlbumKindOf(options.album) === MEDIA_ALBUM_KIND.photo) json.album = tag;
    else json.bundle = tag;
  }
  return MEDIA_SENTINEL + JSON.stringify(json);
}

/** 순수 텍스트인지 · 미디어 봉투인지 · 판정 (O(1) · prefix 비교). */
export function isMediaBodyText(text: string): boolean {
  return text.startsWith(MEDIA_SENTINEL);
}

/**
 * 목록 미리보기 재료 — 봉투 바깥 JSON 에서 **묶음 장수 · 파일명**만 꺼낸다.
 *
 * 문구가 아니라 값으로 돌려준다. 예전엔 `'사진 N장'` · `'파일'` 문자열을 돌려주고 호출부가
 * 정규식 · 문자열 비교로 다시 갈랐는데, 표시 언어가 둘이 되면서 그 비교가 언어마다 달라졌다.
 */
export interface MediaPreviewInfo {
  /** 여러 장 묶음이면 장수. 아니면 null. */
  albumCount: number | null;
  /** 묶음 종류(`albumCount` 가 있을 때만 의미가 있다). */
  albumKind?: MediaAlbumKind;
  /** `.binu` 를 뗀 원본 파일명. 없거나 봉투가 깨졌으면 null. */
  filename: string | null;
}

/** 대화 목록에는 암호화된 미디어 봉투 대신 원본 파일명을 표시한다 — 그 재료. 미디어 봉투가 아니면 null. */
export function mediaPreviewInfo(text: string): MediaPreviewInfo | null {
  // 구버전 메시지는 앞뒤 RS 없이 MEDIA{...} 형태로 저장되기도 했다.
  const json = text.startsWith(MEDIA_SENTINEL)
    ? text.slice(MEDIA_SENTINEL.length)
    : text.startsWith('MEDIA{')
      ? text.slice('MEDIA'.length)
      : null;
  if (json === null) return null;
  const none: MediaPreviewInfo = { albumCount: null, filename: null };
  try {
    const parsed: unknown = JSON.parse(json);
    if (typeof parsed !== 'object' || parsed === null || !('body' in parsed)) return none;
    // 여러 장 묶음은 마지막 한 장의 파일명 대신 장수를 보여 준다.
    const album = bundleTagOfJson(parsed);
    if (album !== null) {
      return { albumCount: album.count, albumKind: mediaAlbumKindOf(album), filename: null };
    }
    const name =
      'filename' in parsed && typeof parsed.filename === 'string'
        ? parsed.filename.replace(/\.binu$/i, '').trim()
        : '';
    return { albumCount: null, filename: name || null };
  } catch {
    // 깨진 봉투여도 원문 JSON/base64를 목록에 노출하지 않는다.
    return none;
  }
}

/** 묶음 라벨 — `사진 N장` · `동영상 N개` · `파일 N개`. 종류를 모르면 사진이다. */
export function albumPreviewLabel(
  count: number,
  kind: MediaAlbumKind = MEDIA_ALBUM_KIND.photo,
): string {
  if (kind === MEDIA_ALBUM_KIND.video) return translate(`${count} videos`, `동영상 ${count}개`);
  if (kind === MEDIA_ALBUM_KIND.file) return translate(`${count} files`, `파일 ${count}개`);
  return translate(`${count} photos`, `사진 ${count}장`);
}

/** 대화 목록에는 암호화된 미디어 봉투 대신 원본 파일명을 표시한다. */
export function mediaMessagePreview(text: string): string {
  // 구버전 메시지는 앞뒤 RS 없이 MEDIA{...} 형태로 저장되기도 했다.
  const json = text.startsWith(MEDIA_SENTINEL)
    ? text.slice(MEDIA_SENTINEL.length)
    : text.startsWith('MEDIA{')
      ? text.slice('MEDIA'.length)
      : null;
  if (json === null) return text;
  try {
    const parsed: unknown = JSON.parse(json);
    if (typeof parsed !== 'object' || parsed === null || !('body' in parsed)) return '파일';
    const name =
      'filename' in parsed && typeof parsed.filename === 'string'
        ? parsed.filename.replace(/\.binu$/i, '').trim()
        : '';
    return name || '파일';
  } catch {
    // 깨진 봉투여도 원문 JSON/base64를 목록에 노출하지 않는다.
    return '파일';
  }
}

export interface DecodedMediaBodyText {
  body: MediaBody;
  filename?: string;
}

/**
 * sentinel 프리픽스 · UTF-8 문자열 → MediaBody + 옵션 filename.
 * `isMediaBodyText` 로 · 먼저 · 필터 후 · 호출. 실패 시 · throw.
 */
export function decodeMediaBodyText(text: string): DecodedMediaBodyText {
  if (!isMediaBodyText(text)) {
    throw new Error('normal-media-body-codec: text missing MEDIA sentinel');
  }
  const jsonStr = text.slice(MEDIA_SENTINEL.length);
  const parsed = JSON.parse(jsonStr) as SentinelJson;
  if (typeof parsed !== 'object' || parsed === null || typeof parsed.body !== 'string') {
    throw new Error('normal-media-body-codec: malformed sentinel json');
  }
  const bodyBytes = fromBase64(parsed.body);
  const body = decodeMediaBody(bodyBytes);
  const decoded: DecodedMediaBodyText = { body };
  if (typeof parsed.filename === 'string' && parsed.filename.length > 0) {
    decoded.filename = parsed.filename;
  }
  // 묶음 표식은 여기서 꺼내지 않는다 — 화면 묶기는 봉투를 풀지 않는 `mediaAlbumOf` 로 읽는다.
  return decoded;
}

/** 16B messageId · Uint8Array → 소문자 hex 32글자. */
export function messageIdBytesToHex(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i] as number;
    s += (b < 16 ? '0' : '') + b.toString(16);
  }
  return s;
}

/**
 * hex 32글자 → 16B messageId · Uint8Array. 재구성 실패 시 · null (수신측 렌더가
 * 자체적으로 · 게이트).
 */
export function messageIdHexToBytes(hex: string): Uint8Array | null {
  if (typeof hex !== 'string' || hex.length !== 32) return null;
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i++) {
    const hi = parseHexNibble(hex.charCodeAt(i * 2));
    const lo = parseHexNibble(hex.charCodeAt(i * 2 + 1));
    if (hi < 0 || lo < 0) return null;
    bytes[i] = (hi << 4) | lo;
  }
  return bytes;
}

function parseHexNibble(code: number): number {
  if (code >= 48 && code <= 57) return code - 48; // '0'-'9'
  if (code >= 97 && code <= 102) return code - 87; // 'a'-'f'
  if (code >= 65 && code <= 70) return code - 55; // 'A'-'F'
  return -1;
}
