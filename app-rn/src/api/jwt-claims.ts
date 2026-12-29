/**
 * 액세스 토큰(JWT)의 payload 를 **서명 검증 없이** 읽는다 (2026-10-27).
 *
 * 앱은 서명 키를 모르고, 알 필요도 없다 — 토큰이 진짜인지는 서버가 요청마다 가린다. 여기서
 * 읽는 값은 "언제 갱신할까"(`iat` · `exp`)와 "같은 로그인의 토큰인가"(`sub` · `ses`) 같은
 * **앱 쪽 판단**에만 쓴다. 이 값으로 권한을 정하면 안 된다.
 *
 * 형식이 어긋나면 던지지 않고 null 을 돌려준다. 호출부는 null 을 "모른다" 로 보고 예전
 * 동작(갱신 안 함 · 다른 토큰으로 취급)을 그대로 따른다.
 */

/** 단일 세션 정책의 로그인 세대 클레임 (서버: `security/tokens.py::SESSION_EPOCH_CLAIM`). */
const SESSION_EPOCH_CLAIM = 'ses';

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/**
 * base64url → 바이트. `atob` · `Buffer` 에 기대지 않는다 — Hermes 와 jest(Node) 가 제공하는
 * 것이 달라, 기기에서만 조용히 null 이 나오면 갱신이 영영 안 돈다. 패딩이 빠진 형식(JWT 는
 * `=` 를 떼고 보낸다)도 받는다.
 */
function base64UrlToBytes(input: string): Uint8Array | null {
  const b64 = input.replace(/-/g, '+').replace(/_/g, '/');
  if (b64.length % 4 === 1) return null;
  const out: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const ch of b64) {
    if (ch === '=') break;
    const value = BASE64_ALPHABET.indexOf(ch);
    if (value < 0) return null;
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((buffer >> bits) & 0xff);
    }
  }
  return Uint8Array.from(out);
}

function bytesToText(bytes: Uint8Array): string | null {
  // 서버(PyJWT)는 payload 를 ASCII 로 직렬화한다(json.dumps 기본값이 비ASCII 를 \u 로
  // 이스케이프). 그 밖의 바이트가 섞이면 UTF-8 로 읽어 본다.
  let ascii = true;
  for (const b of bytes) {
    if (b >= 0x80) {
      ascii = false;
      break;
    }
  }
  if (ascii) return String.fromCharCode(...bytes);
  if (typeof TextDecoder === 'undefined') return null;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** JWT 의 payload(가운데 조각)를 객체로 읽는다. 형식이 어긋나면 null. */
export function decodeJwtPayload(token: string | null | undefined): Record<string, unknown> | null {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) return null;
  const bytes = base64UrlToBytes(parts[1]);
  if (bytes === null) return null;
  const text = bytesToText(bytes);
  if (text === null) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

export interface JwtTimes {
  /** 발급 시각(ms). */
  issuedAtMs: number;
  /** 만료 시각(ms). */
  expiresAtMs: number;
}

/** 발급 · 만료 시각. 둘 중 하나라도 없거나 숫자가 아니면 null. */
export function readJwtTimes(token: string | null | undefined): JwtTimes | null {
  const payload = decodeJwtPayload(token);
  if (payload === null) return null;
  const { iat, exp } = payload;
  if (typeof iat !== 'number' || typeof exp !== 'number') return null;
  if (!Number.isFinite(iat) || !Number.isFinite(exp)) return null;
  return { issuedAtMs: iat * 1000, expiresAtMs: exp * 1000 };
}

/** `ses` 가 없는 토큰은 정책 도입 전 것이라 서버와 같은 규칙으로 0 으로 읽는다. */
function sessionEpochOf(payload: Record<string, unknown>): number | null {
  const raw = payload[SESSION_EPOCH_CLAIM];
  if (raw === undefined) return 0;
  return typeof raw === 'number' && Number.isInteger(raw) ? raw : null;
}

/**
 * 두 토큰이 **같은 로그인**의 것인가 — 같은 계정(`sub`)에 같은 로그인 세대(`ses`).
 *
 * 토큰 갱신(`/auth/refresh`)은 같은 로그인을 이어 가는 것이라 문자열만 바뀐다. 토큰 문자열이
 * 바뀌면 "다른 세션" 으로 보고 소켓을 갈아 끼우거나 보호 파일 뷰어를 닫던 곳들이, 갱신만으로
 * 그런 일을 하지 않도록 이걸로 비교한다. 계정이 바뀌거나 다시 로그인하면(세대 +1) 여전히
 * 다른 세션이다. 하나라도 읽지 못하면 다른 세션으로 본다 — 예전 동작 그대로다.
 */
export function isSameLoginSession(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const pa = decodeJwtPayload(a);
  const pb = decodeJwtPayload(b);
  if (pa === null || pb === null) return false;
  if (typeof pa.sub !== 'string' || pa.sub.length === 0 || pa.sub !== pb.sub) return false;
  const ea = sessionEpochOf(pa);
  const eb = sessionEpochOf(pb);
  return ea !== null && ea === eb;
}
