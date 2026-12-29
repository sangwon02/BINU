/**
 * Media · Phase 1 M7 (PROTOCOL_SPEC § 11)
 *
 * 미디어 봉인 · CDN 무결성 · 파일 하나당 유일 media_key + media_nonce.
 * 봉인된 ciphertext 는 CDN 에 · media_key + attachment_id + digest 는 Signal 봉투 안에.
 *
 * 봉인 (Alice):
 *   media_key   = randomBytes(32)               // AES-256-GCM key · 봉투당 유일
 *   media_nonce = randomBytes(12)               // 유일 · nonce 재사용 금지 (T-CRYPTO-2)
 *   padded      = padMedia(file_bytes)          // 250B bucket · § 11.2
 *   AD          = messageId(16) || utf8(contentType) || uint64_be(originalSize)
 *   ciphertext  = AES-256-GCM.encrypt(media_key, media_nonce, padded, AD)
 *   digest      = SHA-256(ciphertext)           // CDN 위조·손상 감지
 *   body        = { contentType, originalSize, attachmentId, digest,
 *                   mediaKey, mediaNonce, thumbnail?, caption? }
 *
 * 복호 (Bob):
 *   1. SHA-256(ciphertext) === body.digest         → 실패 시 MediaDigestMismatch
 *   2. aeadDecrypt(mediaKey, mediaNonce, ct, AD)  → null 시 MediaDecryptFail
 *   3. plaintext = unpadMedia(padded)             → 실패 시 MediaInvalidPadding
 *   4. plaintext.length === body.originalSize     → 불일치 시 MediaInvalidPadding
 *
 * Wire format · body 는 JSON with base64 (SessionStore 관례 · § 12.1) 로 직렬화 · Signal
 * 봉투(Double Ratchet · Sender Keys) 의 plaintext 로 사용된다. Ciphertext 는 CDN 에 별도 업로드.
 *
 * Fail-closed:
 *   - digest 불일치 → MediaDigestMismatch
 *   - AEAD tag 실패 → MediaDecryptFail
 *   - Padding 위반 · size 불일치 → MediaInvalidPadding
 *   - JSON 파싱 실패 · 필수 필드 누락 → MediaInvalidBody
 *   - Thumbnail size > 10KB → MediaInvalidBody (encode 시 거부)
 */

import { fromBase64, toBase64 } from '@/crypto/encoding';
import {
  AES_GCM_KEY_LEN,
  AES_GCM_NONCE_LEN,
  aeadDecrypt,
  aeadEncrypt,
  randomBytes,
  sha256,
} from '@/crypto/normal/primitives';

import { padMedia, unpadMedia } from './padding';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** SHA-256 digest 크기. */
const DIGEST_LEN = 32;

/** messageId (UUID) 크기. */
const MESSAGE_ID_LEN = 16;

/** Thumbnail inline blob 상한 · § 11.5. */
export const THUMBNAIL_MAX_INLINE_BYTES = 10 * 1024;

/**
 * 크기 제한 · § 11.7 · 모든 · 타입 · 단일 · 상한.
 * `use-normal-media-send.ts` 가 · 업로드 · 직전에 · 강제 · 서버 · MediaUploadTicketReq
 * · Pydantic · Field(le=MEDIA_MAX_TOTAL_BYTES) 로 · 2차 · 게이트.
 *
 * 2026-08-16: 100MiB(Signal 등가) → 200MiB. 이 값을 바꿀 때는 **배포 nginx 의
 * `client_max_body_size` 도 함께** 봐야 한다(현재 210m). 그쪽이 더 낮으면 앱이
 * 이해할 수 있는 오류 대신 nginx 의 413 이 먼저 나서 사용자에게 원인이 안 보인다.
 * nginx 를 조금 더 높게 두는 이유는 실제 전송 바이트가 **암호문**이라 nonce·tag·
 * 헤더만큼 평문보다 크기 때문이다.
 */
export const MEDIA_MAX_TOTAL_BYTES = 200 * 1024 * 1024; // 200MiB
/**
 * **인라인 경로**(파일 전체를 메모리에 올려 봉투에 싣는 길)로 보낼 수 있는 상한.
 *
 * {@link MEDIA_MAX_TOTAL_BYTES}(200MiB · 서버·nginx 와 맞춘 값)와 **다른 축**이다.
 * 그쪽은 "서버가 받아 주는 최대"고, 이 값은 "이 기기 메모리가 버티는 최대"다.
 *
 * ⚠️ 왜 이렇게 작은가 — `readPickedBytes` 는 파일을 **base64 문자열로 통째로 읽은 뒤**
 * 디코딩한다. 그래서 순간 점유는 파일 크기의 3배 안팎이 된다(Hermes 문자열은 UTF-16
 * 이라 base64 자체가 파일의 ~2.7배). 안드로이드 힙 상한은 기기마다 다르지만 흔히
 * 256MB 안팎이라, 200MiB 파일은 시도조차 못 한다.
 *
 * 2026-09-02 갤럭시 노트8 실측 — 377MB 동영상:
 *   OutOfMemoryError: Failed to allocate a 377608779 byte allocation
 *   with 15415719 free bytes and 241MB until OOM, growth limit 268435456
 *
 * 이 값을 넘는 동영상은 **스트리밍 경로**(`media_ref` · 16MiB 청크 암호화 · 디스크
 * 임시파일 · 네이티브 업로드)로 보낸다. 그 길은 파일 전체를 메모리에 올리지 않아
 * {@link LARGE_VIDEO_MAX_PLAIN_BYTES}(2GiB)까지 간다.
 *
 * 48MiB 로 잡은 근거: 최악 3배여도 순간 ~150MB 로 256MB 힙 안에 남는다.
 */
export const INLINE_MEDIA_MAX_BYTES = 48 * 1024 * 1024;

export const MEDIA_MAX_SIZE = {
  image: MEDIA_MAX_TOTAL_BYTES,
  video: MEDIA_MAX_TOTAL_BYTES,
  audio: MEDIA_MAX_TOTAL_BYTES,
  document: MEDIA_MAX_TOTAL_BYTES,
} as const;

/** 초과 · error · 상위 · UI 가 · 유저에게 · 표시. */
export class MediaSizeExceeded extends Error {
  /** 넘긴 한도 — 실패 문구에 그대로 쓴다. */
  readonly maxBytes: number;
  constructor(actualBytes: number, maxBytes: number = MEDIA_MAX_TOTAL_BYTES) {
    super(
      `Media size ${Math.ceil(actualBytes / (1024 * 1024))}MB exceeds limit ${Math.ceil(maxBytes / (1024 * 1024))}MB`,
    );
    this.name = 'MediaSizeExceeded';
    this.maxBytes = maxBytes;
  }
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** Media 계층 base error. */
export class MediaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MediaError';
  }
}

/** CDN 다운로드 ciphertext 의 SHA-256 digest 불일치 · 위조·손상 감지. */
export class MediaDigestMismatch extends MediaError {
  constructor(message = 'Media digest mismatch') {
    super(message);
    this.name = 'MediaDigestMismatch';
  }
}

/** AES-GCM 복호 실패 · media_key 불일치 · AD tamper · tag verify fail. */
export class MediaDecryptFail extends MediaError {
  constructor(message = 'Media decrypt failed') {
    super(message);
    this.name = 'MediaDecryptFail';
  }
}

/** Padding 위반 · originalSize 불일치. */
export class MediaInvalidPadding extends MediaError {
  constructor(message = 'Media padding invalid') {
    super(message);
    this.name = 'MediaInvalidPadding';
  }
}

/** MediaBody JSON 파싱 실패 · 필드 누락 · thumbnail 크기 초과. */
export class MediaInvalidBody extends MediaError {
  constructor(message = 'Media body invalid') {
    super(message);
    this.name = 'MediaInvalidBody';
  }
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/**
 * inlineBlob 이 **무엇인지** 알려주는 태그.
 *
 * 왜 필요한가 — 이 앱에는 사진을 축소해 JPEG 로 다시 굽는 네이티브 모듈이 없다
 * (`expo-image-manipulator` 미의존). 대신 `expo-image` 가 제공하는 thumbhash 를 쓴다:
 * 20~30 바이트짜리 해시 하나로 원본의 색과 구도를 흐릿하게 복원하는 포맷이라, 봉투
 * 안에 실어도 메시지가 사실상 커지지 않는다. 다만 그건 **이미지 바이트가 아니라서**
 * `data:` URI 로 그릴 수 없다 — 받는 쪽이 둘을 구분해야 하므로 태그를 같이 싣는다.
 */
export const MEDIA_THUMBNAIL_FORMAT = {
  /** inlineBlob = 실제 이미지 바이트(JPEG/PNG…) · `data:<mime>;base64,…` 로 렌더. */
  image: 'image',
  /** inlineBlob = thumbhash 바이트 · expo-image `source={{ thumbhash }}` 로 렌더. */
  thumbhash: 'thumbhash',
} as const;
export type MediaThumbnailFormat =
  (typeof MEDIA_THUMBNAIL_FORMAT)[keyof typeof MEDIA_THUMBNAIL_FORMAT];

export interface MediaThumbnail {
  /** 저해상도 미리보기 blob · 봉투 안에 inline · 반드시 < 10KB. */
  inlineBlob: Uint8Array;
  /**
   * 원본의 가로·세로(픽셀). 썸네일 자체 크기가 아니라 **비율**로 쓰인다 — 말풍선이
   * 다운로드 전에 제 크기를 잡아야 이미지가 도착할 때 화면이 튀지 않는다.
   */
  width: number;
  height: number;
  /** 생략 시 `image` (구버전 봉투 호환). */
  format?: MediaThumbnailFormat;
  /**
   * 동영상 길이(ms). 픽커가 알려줄 때만 싣는다.
   *
   * 미디어 종류마다 따로 필드를 파는 대신 여기 둔 이유: 이 객체는 "받는 쪽이 파일을
   * 내려받기 **전에** 말풍선을 그리는 데 필요한 것" 묶음이고, 재생시간은 정확히 그
   * 용도(카톡처럼 썸네일 위에 0:14 를 찍는다)로만 쓰인다.
   */
  durationMs?: number;
}

export interface MediaBody {
  /** MIME · 예: "image/jpeg", "audio/opus". */
  contentType: string;
  /** Padding 전 원본 바이트 수. */
  originalSize: number;
  /** CDN 서버가 발급한 opaque id. */
  attachmentId: string;
  /** 32B · SHA-256(ciphertext) · CDN 무결성 검증용. */
  digest: Uint8Array;
  /** 32B · AES-256-GCM key. */
  mediaKey: Uint8Array;
  /** 12B · AES-256-GCM nonce (봉투당 유일). */
  mediaNonce: Uint8Array;
  /** 옵션 · 저해상도 미리보기. */
  thumbnail?: MediaThumbnail;
  /** 옵션 · 자막·설명 (봉투 안 plaintext · outer 는 봉인됨). */
  caption?: string;
}

export interface MediaSealInput {
  /** 원본 파일 바이트. */
  fileBytes: Uint8Array;
  /** MIME. */
  contentType: string;
  /** 16B UUID · outer 봉투의 messageId · AD 에 포함. */
  messageId: Uint8Array;
  /** 옵션 · 봉투 안에 inline 될 저해상도 preview. */
  thumbnail?: MediaThumbnail;
  /** 옵션 · 자막. */
  caption?: string;
}

export interface MediaSealResult {
  /** Signal 봉투 안 plaintext 로 삽입될 body. */
  body: MediaBody;
  /** CDN 에 업로드될 ciphertext. */
  ciphertext: Uint8Array;
}

// ---------------------------------------------------------------------------
// AD (Associated Data) 조립
// ---------------------------------------------------------------------------

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder('utf-8', { fatal: true });

function writeUint64BE(out: Uint8Array, offset: number, value: number): void {
  if (!Number.isFinite(value) || value < 0 || value > Number.MAX_SAFE_INTEGER) {
    throw new MediaError(`originalSize out of safe range: ${value}`);
  }
  const hi = Math.floor(value / 0x1_0000_0000);
  const lo = value >>> 0;
  out[offset] = (hi >>> 24) & 0xff;
  out[offset + 1] = (hi >>> 16) & 0xff;
  out[offset + 2] = (hi >>> 8) & 0xff;
  out[offset + 3] = hi & 0xff;
  out[offset + 4] = (lo >>> 24) & 0xff;
  out[offset + 5] = (lo >>> 16) & 0xff;
  out[offset + 6] = (lo >>> 8) & 0xff;
  out[offset + 7] = lo & 0xff;
}

/**
 * AD = messageId(16) || utf8(contentType) || uint64_be(originalSize)
 */
function buildAD(messageId: Uint8Array, contentType: string, originalSize: number): Uint8Array {
  if (messageId.length !== MESSAGE_ID_LEN) {
    throw new MediaError(`messageId must be ${MESSAGE_ID_LEN}B, got ${messageId.length}`);
  }
  const ctBytes = TEXT_ENCODER.encode(contentType);
  const ad = new Uint8Array(MESSAGE_ID_LEN + ctBytes.length + 8);
  ad.set(messageId, 0);
  ad.set(ctBytes, MESSAGE_ID_LEN);
  writeUint64BE(ad, MESSAGE_ID_LEN + ctBytes.length, originalSize);
  return ad;
}

// ---------------------------------------------------------------------------
// Seal · Open
// ---------------------------------------------------------------------------

/**
 * Alice · 파일 봉인.
 *
 * @param input   fileBytes + contentType + messageId + optional thumbnail/caption
 * @param attachmentId CDN 서버가 발급한 opaque id (upload_ticket 응답)
 * @returns { body, ciphertext } · body → Signal 봉투 안 plaintext,
 *                                  ciphertext → CDN 업로드 대상
 */
export function mediaSeal(input: MediaSealInput, attachmentId: string): MediaSealResult {
  if (typeof attachmentId !== 'string' || attachmentId.length === 0) {
    throw new MediaError('mediaSeal: attachmentId empty');
  }
  if (typeof input.contentType !== 'string' || input.contentType.length === 0) {
    throw new MediaError('mediaSeal: contentType empty');
  }
  if (input.thumbnail && input.thumbnail.inlineBlob.length > THUMBNAIL_MAX_INLINE_BYTES) {
    throw new MediaInvalidBody(
      `thumbnail inlineBlob > ${THUMBNAIL_MAX_INLINE_BYTES}B (got ${input.thumbnail.inlineBlob.length})`,
    );
  }

  const mediaKey = randomBytes(AES_GCM_KEY_LEN);
  const mediaNonce = randomBytes(AES_GCM_NONCE_LEN);
  const padded = padMedia(input.fileBytes);
  const ad = buildAD(input.messageId, input.contentType, input.fileBytes.length);
  const ciphertext = aeadEncrypt(mediaKey, mediaNonce, padded, ad);
  const digest = sha256(ciphertext);

  const body: MediaBody = {
    contentType: input.contentType,
    originalSize: input.fileBytes.length,
    attachmentId,
    digest,
    mediaKey,
    mediaNonce,
  };
  if (input.thumbnail !== undefined) {
    body.thumbnail = {
      inlineBlob: new Uint8Array(input.thumbnail.inlineBlob),
      width: input.thumbnail.width,
      height: input.thumbnail.height,
      ...(input.thumbnail.format !== undefined ? { format: input.thumbnail.format } : {}),
      ...(input.thumbnail.durationMs !== undefined
        ? { durationMs: input.thumbnail.durationMs }
        : {}),
    };
  }
  if (input.caption !== undefined) {
    body.caption = input.caption;
  }

  // padded 는 지역 변수 · 참조 폐기 · 명시적 zeroize (T-APP-2).
  padded.fill(0);

  return { body, ciphertext };
}

/**
 * Bob · CDN 다운로드 ciphertext 복호.
 *
 * @param body       Signal 봉투에서 꺼낸 MediaBody
 * @param ciphertext CDN 에서 다운로드한 봉인 바이트
 * @param messageId  outer 봉투의 16B UUID
 * @returns 원본 파일 바이트
 * @throws {MediaDigestMismatch}   digest 불일치
 * @throws {MediaDecryptFail}      AEAD tag 실패 · media_key/AD tamper
 * @throws {MediaInvalidPadding}   padding 위반 · originalSize 불일치
 */
export function mediaOpen(
  body: MediaBody,
  ciphertext: Uint8Array,
  messageId: Uint8Array,
): Uint8Array {
  if (body.digest.length !== DIGEST_LEN) {
    throw new MediaError(`digest must be ${DIGEST_LEN}B, got ${body.digest.length}`);
  }
  if (body.mediaKey.length !== AES_GCM_KEY_LEN) {
    throw new MediaError(`mediaKey must be ${AES_GCM_KEY_LEN}B, got ${body.mediaKey.length}`);
  }
  if (body.mediaNonce.length !== AES_GCM_NONCE_LEN) {
    throw new MediaError(`mediaNonce must be ${AES_GCM_NONCE_LEN}B, got ${body.mediaNonce.length}`);
  }

  // 1. Digest 검증 · CDN 위조·손상 감지 (§ 11.3 STEP 3).
  const computed = sha256(ciphertext);
  if (!constantTimeEqual(computed, body.digest)) {
    throw new MediaDigestMismatch();
  }

  // 2. AEAD 복호 · fail-closed (§ 11.3 STEP 4).
  const ad = buildAD(messageId, body.contentType, body.originalSize);
  const padded = aeadDecrypt(body.mediaKey, body.mediaNonce, ciphertext, ad);
  if (padded === null) {
    throw new MediaDecryptFail();
  }

  // 3. Padding 제거 (§ 11.3 STEP 5).
  let plaintext: Uint8Array;
  try {
    plaintext = unpadMedia(padded);
  } catch {
    padded.fill(0);
    throw new MediaInvalidPadding();
  }

  // 4. originalSize 검증 · defense in depth.
  if (plaintext.length !== body.originalSize) {
    padded.fill(0);
    throw new MediaInvalidPadding(
      `size mismatch: expected ${body.originalSize}, got ${plaintext.length}`,
    );
  }

  padded.fill(0);
  return plaintext;
}

/**
 * 상수시간 비교 · digest 타이밍 sidechannel 방어.
 * (Node/RN 은 SubtleCrypto 노출이 불완전하므로 · 자체 구현.)
 */
function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= (a[i] as number) ^ (b[i] as number);
  }
  return diff === 0;
}

// ---------------------------------------------------------------------------
// MediaBody · JSON with base64 (§ 12.1 · SessionStore 관례)
// ---------------------------------------------------------------------------

/** On-disk · on-wire JSON shape · Uint8Array 는 base64 로. */
interface MediaBodyJson {
  contentType: string;
  originalSize: number;
  attachmentId: string;
  digest: string; // base64 · 32B
  mediaKey: string; // base64 · 32B
  mediaNonce: string; // base64 · 12B
  thumbnail?: {
    inlineBlob: string; // base64
    width: number;
    height: number;
    format?: string;
    durationMs?: number;
  };
  caption?: string;
}

/**
 * MediaBody → utf8 JSON 바이트 · Signal 봉투 plaintext 로 삽입.
 * Thumbnail 크기 초과 시 · MediaInvalidBody.
 */
export function encodeMediaBody(body: MediaBody): Uint8Array {
  if (body.digest.length !== DIGEST_LEN) {
    throw new MediaInvalidBody(`digest must be ${DIGEST_LEN}B, got ${body.digest.length}`);
  }
  if (body.mediaKey.length !== AES_GCM_KEY_LEN) {
    throw new MediaInvalidBody(`mediaKey must be ${AES_GCM_KEY_LEN}B, got ${body.mediaKey.length}`);
  }
  if (body.mediaNonce.length !== AES_GCM_NONCE_LEN) {
    throw new MediaInvalidBody(
      `mediaNonce must be ${AES_GCM_NONCE_LEN}B, got ${body.mediaNonce.length}`,
    );
  }
  if (
    body.thumbnail !== undefined &&
    body.thumbnail.inlineBlob.length > THUMBNAIL_MAX_INLINE_BYTES
  ) {
    throw new MediaInvalidBody(
      `thumbnail inlineBlob > ${THUMBNAIL_MAX_INLINE_BYTES}B (got ${body.thumbnail.inlineBlob.length})`,
    );
  }
  if (!Number.isInteger(body.originalSize) || body.originalSize < 0) {
    throw new MediaInvalidBody(`originalSize invalid: ${body.originalSize}`);
  }

  const json: MediaBodyJson = {
    contentType: body.contentType,
    originalSize: body.originalSize,
    attachmentId: body.attachmentId,
    digest: toBase64(body.digest),
    mediaKey: toBase64(body.mediaKey),
    mediaNonce: toBase64(body.mediaNonce),
  };
  if (body.thumbnail !== undefined) {
    json.thumbnail = {
      inlineBlob: toBase64(body.thumbnail.inlineBlob),
      width: body.thumbnail.width,
      height: body.thumbnail.height,
      ...(body.thumbnail.format !== undefined ? { format: body.thumbnail.format } : {}),
      ...(body.thumbnail.durationMs !== undefined ? { durationMs: body.thumbnail.durationMs } : {}),
    };
  }
  if (body.caption !== undefined) {
    json.caption = body.caption;
  }

  return TEXT_ENCODER.encode(JSON.stringify(json));
}

/**
 * 썸네일 format 판정 · 없으면 구버전 봉투로 보고 `image`.
 * 아는 값이 아니면 null → 호출부가 썸네일을 통째로 버린다.
 */
function thumbnailFormatOrNull(raw: unknown): MediaThumbnailFormat | null {
  if (raw === undefined || raw === null) return MEDIA_THUMBNAIL_FORMAT.image;
  if (raw === MEDIA_THUMBNAIL_FORMAT.image) return MEDIA_THUMBNAIL_FORMAT.image;
  if (raw === MEDIA_THUMBNAIL_FORMAT.thumbhash) return MEDIA_THUMBNAIL_FORMAT.thumbhash;
  return null;
}

/**
 * utf8 JSON 바이트 → MediaBody · Signal 봉투 plaintext 에서 꺼낸 뒤 호출.
 * Malformed JSON · 필수 필드 누락 · 잘못된 크기 → MediaInvalidBody.
 */
export function decodeMediaBody(bytes: Uint8Array): MediaBody {
  let text: string;
  try {
    text = TEXT_DECODER.decode(bytes);
  } catch {
    throw new MediaInvalidBody('utf-8 decode failed');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new MediaInvalidBody('json parse failed');
  }

  if (parsed === null || typeof parsed !== 'object') {
    throw new MediaInvalidBody('not an object');
  }
  const j = parsed as Record<string, unknown>;

  const contentType = j.contentType;
  const originalSize = j.originalSize;
  const attachmentId = j.attachmentId;
  const digestB64 = j.digest;
  const mediaKeyB64 = j.mediaKey;
  const mediaNonceB64 = j.mediaNonce;

  if (typeof contentType !== 'string' || contentType.length === 0) {
    throw new MediaInvalidBody('contentType missing or empty');
  }
  if (typeof originalSize !== 'number' || !Number.isInteger(originalSize) || originalSize < 0) {
    throw new MediaInvalidBody('originalSize missing or invalid');
  }
  if (typeof attachmentId !== 'string' || attachmentId.length === 0) {
    throw new MediaInvalidBody('attachmentId missing or empty');
  }
  if (typeof digestB64 !== 'string') {
    throw new MediaInvalidBody('digest missing');
  }
  if (typeof mediaKeyB64 !== 'string') {
    throw new MediaInvalidBody('mediaKey missing');
  }
  if (typeof mediaNonceB64 !== 'string') {
    throw new MediaInvalidBody('mediaNonce missing');
  }

  let digest: Uint8Array;
  let mediaKey: Uint8Array;
  let mediaNonce: Uint8Array;
  try {
    digest = fromBase64(digestB64);
    mediaKey = fromBase64(mediaKeyB64);
    mediaNonce = fromBase64(mediaNonceB64);
  } catch {
    throw new MediaInvalidBody('base64 decode failed');
  }
  if (digest.length !== DIGEST_LEN) {
    throw new MediaInvalidBody(`digest length ${digest.length} != ${DIGEST_LEN}`);
  }
  if (mediaKey.length !== AES_GCM_KEY_LEN) {
    throw new MediaInvalidBody(`mediaKey length ${mediaKey.length} != ${AES_GCM_KEY_LEN}`);
  }
  if (mediaNonce.length !== AES_GCM_NONCE_LEN) {
    throw new MediaInvalidBody(`mediaNonce length ${mediaNonce.length} != ${AES_GCM_NONCE_LEN}`);
  }

  const body: MediaBody = {
    contentType,
    originalSize,
    attachmentId,
    digest,
    mediaKey,
    mediaNonce,
  };

  if (j.thumbnail !== undefined && j.thumbnail !== null) {
    const t = j.thumbnail;
    if (typeof t !== 'object') {
      throw new MediaInvalidBody('thumbnail not an object');
    }
    const tj = t as Record<string, unknown>;
    if (typeof tj.inlineBlob !== 'string') {
      throw new MediaInvalidBody('thumbnail.inlineBlob missing');
    }
    if (typeof tj.width !== 'number' || !Number.isInteger(tj.width) || tj.width < 0) {
      throw new MediaInvalidBody('thumbnail.width invalid');
    }
    if (typeof tj.height !== 'number' || !Number.isInteger(tj.height) || tj.height < 0) {
      throw new MediaInvalidBody('thumbnail.height invalid');
    }
    let inlineBlob: Uint8Array;
    try {
      inlineBlob = fromBase64(tj.inlineBlob);
    } catch {
      throw new MediaInvalidBody('thumbnail.inlineBlob base64 decode failed');
    }
    if (inlineBlob.length > THUMBNAIL_MAX_INLINE_BYTES) {
      throw new MediaInvalidBody(
        `thumbnail.inlineBlob > ${THUMBNAIL_MAX_INLINE_BYTES}B (got ${inlineBlob.length})`,
      );
    }
    // format 은 **관대하게** 다룬다. 미리보기는 장식이라, 모르는 포맷 하나 때문에
    // 메시지 전체를 MediaInvalidBody 로 떨구면 첨부를 아예 못 여는 쪽이 손해다.
    // 모르는 값이면 썸네일만 버리고(= 구버전처럼 미리보기 없음) 본문은 살린다.
    const format = thumbnailFormatOrNull(tj.format);
    if (format !== null) {
      body.thumbnail = {
        inlineBlob,
        width: tj.width,
        height: tj.height,
        format,
        ...(typeof tj.durationMs === 'number' && Number.isFinite(tj.durationMs) && tj.durationMs > 0
          ? { durationMs: tj.durationMs }
          : {}),
      };
    }
  }

  if (j.caption !== undefined && j.caption !== null) {
    if (typeof j.caption !== 'string') {
      throw new MediaInvalidBody('caption not a string');
    }
    body.caption = j.caption;
  }

  return body;
}

// ---------------------------------------------------------------------------
// Zeroize
// ---------------------------------------------------------------------------

/**
 * Best-effort zeroize · MediaBody 안 민감 바이트를 `.fill(0)` (T-APP-2).
 * mediaKey/mediaNonce/digest 사용 완료 후 호출 권장.
 * JS 특성상 완전 zeroize 는 불가 · 규율 지키자.
 */
export function zeroizeMediaBody(body: MediaBody): void {
  body.mediaKey.fill(0);
  body.mediaNonce.fill(0);
  body.digest.fill(0);
  if (body.thumbnail !== undefined) {
    body.thumbnail.inlineBlob.fill(0);
  }
}
