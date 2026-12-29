import QRCode from 'qrcode';

/**
 * 친구 QR 의 URL 규칙과 크기 계산. 순수 함수만 둔다.
 *
 * URL 은 `binu://find?u=<username>` 하나다. QR 은 **친구 추가 진입점**일 뿐이다 — 스캔하면
 * 기존 Add Contact 와 같은 확인 모달(상대 조회 → 친구 요청)을 거치고, 요청은 상대가 수락해야
 * 친구가 된다. 그래서 QR 에 담는 것은 @핸들로 친구를 찾을 때와 같은 공개 식별자(username)
 * 뿐이고, 서버 서명 코드나 만료가 필요 없다. 상대 조회(`useAddFriendTarget`)가 username 으로만
 * 매칭되므로 handle 이 아니라 username 을 싣는다.
 */

export const FIND_URL_SCHEME = 'binu';
export const FIND_URL_HOST = 'find';
export const MAX_FIND_URL_LENGTH = 256;
/** username 형식 — 영문 · 숫자 · `_` `.` `-`, 64자 이하. 이 밖의 값은 서버에 보내지도 않는다. */
const USERNAME_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;
/** ECC H. 화면 반사 · 흔들림에도 인식되게 여유를 둔다(QR 가운데는 비우지 않는다). */
export const QR_ERROR_CORRECTION = 'H';
/** 사방 여백(모듈 수). */
export const QR_QUIET_ZONE_MODULES = 4;
/** 목표 모듈 크기(pt). */
export const QR_TARGET_MODULE_PT = 4;
/** 좌우 화면 여백 20(Add Contact 와 같은 `FIND_LAYOUT.gutter`) + 카드 내부 여백 16, 양쪽. */
export const QR_HORIZONTAL_INSET_PT = 72;

// scheme://authority path ?query #fragment — URL 클래스는 RN 폴리필마다 동작이 달라 쓰지 않는다.
const URL_PATTERN = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^/?#]*)([^?#]*)(?:\?([^#]*))?(#.*)?$/;

/** username 자체의 형식 검사. 딥링크로 받은 `u` 처럼 이미 디코드된 값에 쓴다. */
export function normalizeFriendUsername(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  return USERNAME_PATTERN.test(value) ? value : null;
}

/**
 * 스캔한 문자열에서 username 을 꺼낸다. 규칙에 하나라도 어긋나면 null — 화면은 "BINU 친구
 * QR 이 아니에요" 를 보여주고, 어떤 URL 도 열지 않으며 외부 요청도 보내지 않는다.
 *
 * - scheme `binu`, host `find` (대소문자 무시), 경로는 비었거나 `/`.
 * - query 는 `u=<값>` 하나뿐. 중복 u · 다른 파라미터 · 빈 값 · fragment 는 거절한다.
 * - 잘못된 퍼센트 인코딩은 거절한다.
 */
export function parseFindUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_FIND_URL_LENGTH) return null;
  const match = URL_PATTERN.exec(raw);
  if (!match) return null;
  const [, scheme, host, path, query, fragment] = match;
  if (scheme.toLowerCase() !== FIND_URL_SCHEME || host.toLowerCase() !== FIND_URL_HOST) return null;
  if (path !== '' && path !== '/') return null;
  if (fragment !== undefined || !query) return null;

  const pairs = query.split('&');
  if (pairs.length !== 1) return null;
  const [name, value, ...rest] = pairs[0].split('=');
  if (name !== 'u' || value === undefined || rest.length > 0) return null;

  let decoded: string;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    return null;
  }
  return normalizeFriendUsername(decoded);
}

/** `parseFindUrl` 의 역방향. */
export function buildFindUrl(username: string): string {
  return `${FIND_URL_SCHEME}://${FIND_URL_HOST}?u=${encodeURIComponent(username)}`;
}

/**
 * QR 한 변의 모듈 수. react-native-qrcode-svg 가 쓰는 qrcode 인코더를 같은 payload · ECC 로
 * 호출한다 — 문자 수로 추정하지 않는다.
 */
export function moduleCount(url: string): number {
  return QRCode.create(url, { errorCorrectionLevel: QR_ERROR_CORRECTION }).modules.size;
}

export interface QrLayout {
  /** 모듈 한 칸(pt). 기기 픽셀 경계에 맞춰 내림했다. */
  module: number;
  /** `<QRCode size>` — QR 본체. */
  size: number;
  /** 부모 View 의 사방 padding — 4모듈 여백. 라이브러리 quietZone 은 0 으로 둔다. */
  padding: number;
  /** 여백 포함 한 변. */
  outer: number;
}

/**
 * 모듈 크기 = floor(min(4, (W - 72) / (N + 8)) × ratio) / ratio. 칸이 기기 픽셀 경계에 맞아야
 * 번지지 않아 인식이 잘 된다. 아주 좁은 화면에서도 0 이 되지 않게 최소 1 픽셀은 남긴다.
 */
export function qrLayout(modules: number, screenWidth: number, pixelRatio: number): QrLayout {
  const ratio = pixelRatio > 0 ? pixelRatio : 1;
  const fit = (screenWidth - QR_HORIZONTAL_INSET_PT) / (modules + 2 * QR_QUIET_ZONE_MODULES);
  const pixels = Math.max(1, Math.floor(Math.min(QR_TARGET_MODULE_PT, fit) * ratio));
  const module = pixels / ratio;
  const size = modules * module;
  const padding = QR_QUIET_ZONE_MODULES * module;
  return { module, size, padding, outer: size + 2 * padding };
}
