/**
 * ct_double Codec · Phase D · K_author 로 감싼 이중 봉인 wire 형식
 *
 * ## 목적
 *
 * Signal Sealed Sender wire (또는 임의의 inner ciphertext) 를 · 작성자의
 * K_author 로 한 번 더 봉인. Bob 은 K_author 없이는 unwrap 자체가 불가능하므로
 * · Signal 복호를 시도조차 할 수 없음 (Race window 구조적 폐쇄).
 *
 * ## 형식 · v2 (Phase D)
 *
 * ```
 * ct_double = version(1B) || authorId_len(1B) || authorId(N B) || nonce(12B) || ct_and_tag
 * AAD       = version(1B) || authorId_len(1B) || authorId(N B)
 * ```
 *
 * ## 형식 · v3 (비밀 1:1 방장별 방)
 *
 * ```
 * ct_double = version(1B) || authorId_len(1B) || authorId(N B)
 *                        || roomId_len(1B)   || roomId(M B)
 *                        || nonce(12B) || ct_and_tag
 * AAD       = version || authorId_len || authorId || roomId_len || roomId
 * ```
 *
 * - `version` = `0x02` (v2) 또는 `0x03` (v3)
 * - `authorId_len` · 1B · 0..255 (사용 규모에서 충분 · user_id 는 짧음)
 * - `authorId` · UTF-8 인코딩 · 라우팅 정보 (평문)
 * - `roomId_len` / `roomId` · v3 에만 존재 · UTF-8 · 라우팅 정보 (평문)
 * - `nonce` · 12B TRNG · 매 봉인마다 새로 (재사용 금지)
 * - `ct_and_tag` · AES-256-GCM(K_author, inner) · 뒤에 16B GCM tag 포함
 * - `AAD` · 헤더 위조 방지 · GCM auth 로 검증
 *
 * ## 왜 authorId 를 평문으로?
 *
 * Bob 이 수신 시 · 어떤 K_author 로 unwrap 할지 라우팅 필요. 평문 authorId 로
 * 캐시 lookup 후 봉인 해제. 이 정보는 Signal Sealed Sender 로 이미 숨겨진 것과
 * 별개 (Sealed Sender wire 자체는 여전히 inner 로 보존).
 *
 * ## 왜 roomId 도 (v3)
 *
 * 비밀 1:1 이 **방장별 방**으로 갈리면, 수신 측은 unwrap 하기 **전에** 이 프레임이
 * 어느 방 것인지 알아야 한다 — authorId 를 평문으로 둔 것과 정확히 같은 이유의
 * 라우팅 정보다. 상대 username 만으로는 방이 둘(내가 방장 / 상대가 방장)이라
 * 구분이 안 된다.
 *
 * 이 헤더는 `envelope_base64` **안쪽**이라 서버에는 보이지 않고, AAD 로 인증되므로
 * 중간에서 roomId 만 바꿔치기하는 위조도 GCM tag 에서 걸린다.
 *
 * ## 호환
 *
 * - 인코더는 `roomId` 를 **optional** 로 받는다 — 안 주면 v2 를 그대로 낸다.
 *   기존 호출부는 한 글자도 안 바뀌고 wire 도 바이트 동일하다.
 * - 디코더는 v2·v3 **둘 다** 읽는다. v2 는 `roomId = null` 로 돌려준다.
 * - v3 로 봉인한 것은 v3 AAD 로만 열린다 (version·roomId 가 AAD 에 들어가므로
 *   v2 로 위장하거나 roomId 를 지우면 auth 실패).
 *
 * ## Fail-closed
 *
 * - 입력 크기 오류 · throw
 * - decode 시 · GCM auth 실패 · null 반환 (호출자가 fail-closed 처리)
 * - 알 수 없는 version · throw
 */

import {
  AES_GCM_NONCE_LEN,
  AES_GCM_KEY_LEN,
  aeadDecrypt,
  aeadEncrypt,
  randomBytes,
} from '@/crypto/normal/primitives';

/** ct_double wire version · Phase D v2 (roomId 없음 · 기본 인코딩 버전). */
export const CT_DOUBLE_VERSION = 0x02;

/** ct_double wire version · v3 (roomId 헤더 포함). */
export const CT_DOUBLE_VERSION_V3 = 0x03;

const VERSION_LEN = 1;
const AUTHOR_ID_LEN_FIELD = 1;
const ROOM_ID_LEN_FIELD = 1;
/** version + authorId_len · v2/v3 공통 · 이 뒤부터 버전별로 갈린다. */
const HEADER_MIN_LEN = VERSION_LEN + AUTHOR_ID_LEN_FIELD; // 2

/** authorId 최대 길이 (UTF-8 bytes) · 1B 길이 필드 · 넉넉 */
export const AUTHOR_ID_MAX_LEN = 255;

/**
 * roomId 최대 길이 (UTF-8 bytes) · 1B 길이 필드.
 * 실제 방 id 는 `sd_`+hex64 = 67B · 서버 ROOM_ID_MAX_LENGTH(80) 보다도 넉넉하다.
 */
export const ROOM_ID_MAX_LEN = 255;

/** 에러 클래스 · fail-closed 전파 */
export class CtDoubleCodecError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CtDoubleCodecError';
  }
}

export interface CtDoubleEncoded {
  /** wire bytes · 네트워크로 전송할 최종 형태 */
  ctDouble: Uint8Array;
}

export interface CtDoubleDecoded {
  /** unwrap 된 inner · Sealed Sender wire (또는 임의 payload) */
  inner: Uint8Array;
  /** 봉투 안에 명시된 작성자 · 라우팅 검증용 */
  authorId: string;
  /** 봉투 안에 명시된 방 · v2 봉투에는 없어 `null` (방장별 방 이전 데이터). */
  roomId: string | null;
}

/** 헤더(=AAD 구간) 파싱 결과. v2/v3 공통 경로. */
interface CtDoubleHeader {
  version: number;
  authorId: string;
  roomId: string | null;
  /** AAD 끝 = nonce 시작 offset. */
  headerEnd: number;
}

/**
 * version 별로 헤더(=AAD 구간)를 파싱한다. 길이 필드가 버퍼를 넘어가면 throw
 * (잘린/위조된 입력 방어 · 기존 v2 수준 유지).
 */
function parseCtDoubleHeader(ctDouble: Uint8Array, fnName: string): CtDoubleHeader {
  const version = ctDouble[0] as number;
  if (version !== CT_DOUBLE_VERSION && version !== CT_DOUBLE_VERSION_V3) {
    throw new CtDoubleCodecError(
      `${fnName}: unexpected version 0x${version.toString(16)} (want 0x${CT_DOUBLE_VERSION.toString(16)} or 0x${CT_DOUBLE_VERSION_V3.toString(16)})`,
    );
  }
  const authorIdLen = ctDouble[1] as number;
  const authorIdEnd = HEADER_MIN_LEN + authorIdLen;

  if (version === CT_DOUBLE_VERSION) {
    if (ctDouble.length < authorIdEnd + AES_GCM_NONCE_LEN) {
      throw new CtDoubleCodecError(
        `${fnName}: truncated · claimed authorIdLen=${authorIdLen} but buffer too small`,
      );
    }
    return {
      version,
      authorId: new TextDecoder().decode(ctDouble.subarray(HEADER_MIN_LEN, authorIdEnd)),
      roomId: null,
      headerEnd: authorIdEnd,
    };
  }

  // v3 · authorId 뒤에 roomId_len(1B) || roomId 가 더 붙는다.
  if (ctDouble.length < authorIdEnd + ROOM_ID_LEN_FIELD) {
    throw new CtDoubleCodecError(
      `${fnName}: truncated · claimed authorIdLen=${authorIdLen} but roomId_len field missing`,
    );
  }
  const roomIdLen = ctDouble[authorIdEnd] as number;
  const roomIdEnd = authorIdEnd + ROOM_ID_LEN_FIELD + roomIdLen;
  if (ctDouble.length < roomIdEnd + AES_GCM_NONCE_LEN) {
    throw new CtDoubleCodecError(
      `${fnName}: truncated · claimed roomIdLen=${roomIdLen} but buffer too small`,
    );
  }
  return {
    version,
    authorId: new TextDecoder().decode(ctDouble.subarray(HEADER_MIN_LEN, authorIdEnd)),
    roomId: new TextDecoder().decode(ctDouble.subarray(authorIdEnd + ROOM_ID_LEN_FIELD, roomIdEnd)),
    headerEnd: roomIdEnd,
  };
}

/**
 * inner wire (예: Signal Sealed Sender bytes) 를 K_author 로 봉인.
 *
 * @param kAuthor 32B · 작성자의 K_author
 * @param authorId 작성자 user_id · UTF-8 인코딩 시 1..255B
 * @param inner 봉인 대상 · 임의 길이 bytes (Signal Sealed Sender wire 등)
 * @param roomId **optional** · 주면 v3 (roomId 헤더 포함) · 안 주면 v2 그대로.
 *   기존 호출부 무변경 · wire 무변화를 위해 일부러 optional 이다.
 * @returns ct_double bytes
 * @throws {CtDoubleCodecError} 파라미터 오류
 */
export function encodeCtDouble(
  kAuthor: Uint8Array,
  authorId: string,
  inner: Uint8Array,
  roomId?: string | null,
): CtDoubleEncoded {
  if (kAuthor.length !== AES_GCM_KEY_LEN) {
    throw new CtDoubleCodecError(
      `encodeCtDouble: kAuthor must be ${AES_GCM_KEY_LEN}B, got ${kAuthor.length}`,
    );
  }
  if (typeof authorId !== 'string' || authorId.length === 0) {
    throw new CtDoubleCodecError('encodeCtDouble: authorId must be non-empty string');
  }
  const authorIdBytes = new TextEncoder().encode(authorId);
  if (authorIdBytes.length > AUTHOR_ID_MAX_LEN) {
    throw new CtDoubleCodecError(
      `encodeCtDouble: authorId UTF-8 length ${authorIdBytes.length} exceeds max ${AUTHOR_ID_MAX_LEN}`,
    );
  }
  if (!(inner instanceof Uint8Array) || inner.length === 0) {
    throw new CtDoubleCodecError('encodeCtDouble: inner must be non-empty Uint8Array');
  }

  // roomId 를 "안 준 것"(undefined/null · v2)과 "빈 문자열로 준 것"(호출 실수)은
  // 구분한다. 빈 방 id 로 v3 을 내면 라우팅이 조용히 망가지므로 throw.
  const wantV3 = roomId !== undefined && roomId !== null;
  let roomIdBytes: Uint8Array | null = null;
  if (wantV3) {
    if (typeof roomId !== 'string' || roomId.length === 0) {
      throw new CtDoubleCodecError('encodeCtDouble: roomId must be non-empty string when provided');
    }
    roomIdBytes = new TextEncoder().encode(roomId);
    if (roomIdBytes.length > ROOM_ID_MAX_LEN) {
      throw new CtDoubleCodecError(
        `encodeCtDouble: roomId UTF-8 length ${roomIdBytes.length} exceeds max ${ROOM_ID_MAX_LEN}`,
      );
    }
  }

  // AAD = 헤더 전체 (v2: version||len||authorId · v3: + roomId_len||roomId)
  const aadLen =
    HEADER_MIN_LEN +
    authorIdBytes.length +
    (roomIdBytes === null ? 0 : ROOM_ID_LEN_FIELD + roomIdBytes.length);
  const aad = new Uint8Array(aadLen);
  aad[0] = roomIdBytes === null ? CT_DOUBLE_VERSION : CT_DOUBLE_VERSION_V3;
  aad[1] = authorIdBytes.length;
  aad.set(authorIdBytes, HEADER_MIN_LEN);
  if (roomIdBytes !== null) {
    const roomIdLenOffset = HEADER_MIN_LEN + authorIdBytes.length;
    aad[roomIdLenOffset] = roomIdBytes.length;
    aad.set(roomIdBytes, roomIdLenOffset + ROOM_ID_LEN_FIELD);
  }

  const nonce = randomBytes(AES_GCM_NONCE_LEN);
  const ctAndTag = aeadEncrypt(kAuthor, nonce, inner, aad);

  // ct_double = aad || nonce || ct_and_tag
  const out = new Uint8Array(aad.length + nonce.length + ctAndTag.length);
  out.set(aad, 0);
  out.set(nonce, aad.length);
  out.set(ctAndTag, aad.length + nonce.length);

  return { ctDouble: out };
}

/**
 * ct_double 바이트에서 authorId 만 미리 추출 (K_author 캐시 lookup 용).
 * unwrap 시도 전에 · 어떤 K_author 를 써야 할지 결정하는 데 사용.
 *
 * v2·v3 둘 다 읽는다.
 *
 * @param ctDouble wire bytes
 * @returns authorId 문자열
 * @throws {CtDoubleCodecError} 형식 오류
 */
export function peekAuthorIdFromCtDouble(ctDouble: Uint8Array): string {
  return peekCtDoubleHeader(ctDouble).authorId;
}

/**
 * ct_double 바이트에서 평문 헤더(작성자 + 방)를 unwrap 없이 추출.
 *
 * 방장별 방에서는 **어느 방인지**도 unwrap 전에 알아야 해서, authorId 만 뽑던
 * {@link peekAuthorIdFromCtDouble} 의 상위 버전이 필요하다. v2 봉투는
 * `roomId = null`.
 *
 * @throws {CtDoubleCodecError} 형식 오류
 */
export function peekCtDoubleHeader(ctDouble: Uint8Array): {
  version: number;
  authorId: string;
  roomId: string | null;
} {
  if (!(ctDouble instanceof Uint8Array)) {
    throw new CtDoubleCodecError('peekCtDoubleHeader: ctDouble must be Uint8Array');
  }
  if (ctDouble.length < HEADER_MIN_LEN) {
    throw new CtDoubleCodecError(
      `peekCtDoubleHeader: too short (${ctDouble.length} < ${HEADER_MIN_LEN})`,
    );
  }
  const header = parseCtDoubleHeader(ctDouble, 'peekCtDoubleHeader');
  return { version: header.version, authorId: header.authorId, roomId: header.roomId };
}

/**
 * ct_double 을 K_author 로 unwrap. v2·v3 둘 다 읽는다.
 *
 * @param kAuthor 32B · 작성자의 K_author
 * @param ctDouble wire bytes
 * @returns inner + authorId + roomId(v2 는 null) · unwrap 실패 시 null
 *   (GCM auth fail · fail-closed)
 * @throws {CtDoubleCodecError} 형식 오류 (auth 실패는 null 반환 · throw 아님)
 */
export function decodeCtDouble(kAuthor: Uint8Array, ctDouble: Uint8Array): CtDoubleDecoded | null {
  if (kAuthor.length !== AES_GCM_KEY_LEN) {
    throw new CtDoubleCodecError(
      `decodeCtDouble: kAuthor must be ${AES_GCM_KEY_LEN}B, got ${kAuthor.length}`,
    );
  }
  if (!(ctDouble instanceof Uint8Array)) {
    throw new CtDoubleCodecError('decodeCtDouble: ctDouble must be Uint8Array');
  }
  if (ctDouble.length < HEADER_MIN_LEN + AES_GCM_NONCE_LEN) {
    throw new CtDoubleCodecError(
      `decodeCtDouble: too short (${ctDouble.length} < ${HEADER_MIN_LEN + AES_GCM_NONCE_LEN})`,
    );
  }

  const header = parseCtDoubleHeader(ctDouble, 'decodeCtDouble');
  const nonceEnd = header.headerEnd + AES_GCM_NONCE_LEN;
  if (ctDouble.length <= nonceEnd) {
    throw new CtDoubleCodecError('decodeCtDouble: truncated · no ciphertext after nonce');
  }

  const aad = ctDouble.subarray(0, header.headerEnd);
  const nonce = ctDouble.subarray(header.headerEnd, nonceEnd);
  const ctAndTag = ctDouble.subarray(nonceEnd);

  const inner = aeadDecrypt(kAuthor, nonce, ctAndTag, aad);
  if (inner === null) {
    // GCM auth fail · fail-closed · null 반환
    return null;
  }

  return { inner, authorId: header.authorId, roomId: header.roomId };
}
