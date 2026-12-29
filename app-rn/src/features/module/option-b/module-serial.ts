/**
 * Option B · 모듈 번호 (serial) — 최초 등록 대상 지정.
 *
 * 설계: docs/PHASE3_MODULE_BINDING_FSM.md § 8.1a.
 * 펌웨어 대응: `firmware_optb/src/module_serial.c`.
 *
 * ## 무엇을 푸는가
 *
 * 팝업스토어처럼 여러 사람이 동시에 개봉·등록하는 자리에서 **어느 모듈에 붙을지**
 * 확정한다. 사용자가 제품에 각인된 6자를 입력하면, 앱은 그 번호를 광고하는 모듈
 * 에만 연결한다.
 *
 * 이전에는 신호 세기(RSSI)로 골랐다. 그런데 두 사람의 폰+모듈이 밀착하면 거리
 * 차이가 1cm 남짓이라 RSSI 차이가 ~6dB 로 노이즈(±5~10dB)에 묻혀 **판별 자체가
 * 불가능**했다. 번호는 거리와 무관하다.
 *
 * ## 광고에서 읽는다 — 연결해서 확인하지 않는다
 *
 * BLE 주변기기는 보통 한 번에 한 연결만 받는다. "연결해서 번호를 보고 아니면 끊기"
 * 방식이면, 내가 남의 모듈을 확인하는 동안 **그 사람은 자기 모듈에 붙지 못한다.**
 * 혼잡한 자리에서 서로를 막게 되므로, 연결 없이 광고만으로 거른다.
 *
 * ## 보안상의 성격 — 인증이 아니다
 *
 * 번호는 비밀이 아니다. 제품에 각인되어 있고 광고에도 실린다. 광고에는 서명이
 * 없으므로 임의 펌웨어 장치가 남의 번호를 위조해 광고할 수 있다. 이 값은
 * **오연결 방지**용이며, 상대 인증은 0x11 상호 인증과 0x70 바인딩이 담당한다.
 */

import { fromBase64 } from '@/crypto/encoding';

import { SecretModuleRequestError } from './types';

/**
 * 표시 알파벳 — base36 (0-9 · A-Z). 펌웨어 `SERIAL_ALPHABET` 과 반드시 같아야 한다.
 *
 * ⚠️ `0`/`O` · `1`/`I`/`L` 이 **둘 다 유효한 서로 다른 값**이라, 초기화 코드처럼
 * 입력 정규화로 오독을 구제할 수 없다. 각인 폰트에서 구분해 주어야 한다.
 * 혼동을 없애려면 Crockford base32 로 바꾸면 되고(6자 기준 31.0→30.0비트),
 * 그 경우 이 상수와 {@link SERIAL_RADIX} 만 고치면 된다 — 단, **이미 각인된
 * 제품의 번호가 전부 달라지므로** 출하 전에만 가능하다.
 */
const SERIAL_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const SERIAL_RADIX = 36;

/** 사람이 읽는 번호의 길이 (문자 수). */
export const SERIAL_TEXT_LEN = 6;
const SERIAL_SPACE = SERIAL_RADIX ** SERIAL_TEXT_LEN;

/** 광고에 실리는 이진 표현 길이 (big-endian). */
export const SERIAL_BIN_LEN = 4;

/**
 * 광고 제조사 데이터의 회사 식별자 (little-endian 2B 선두).
 *
 * ⚠️ `0xFFFF` 는 Bluetooth SIG 가 **테스트용으로 예약**한 값이다. 상용 출시 전
 * 할당받은 식별자로 교체해야 하며, 펌웨어의 `BINU_OB_ADV_COMPANY_ID_*` 도 함께
 * 바꿔야 한다.
 */
const COMPANY_ID_BYTES = [0xff, 0xff] as const;

/**
 * 사용자가 입력한 번호를 정규화한다 (대문자 · 공백/하이픈 제거).
 *
 * ⚠️ 초기화 코드와 달리 **글자 치환을 하지 않는다.** base36 에서는 `O` 와 `0`,
 * `I`/`L` 과 `1` 이 모두 유효한 서로 다른 값이라, 치환하면 멀쩡한 번호를 다른
 * 번호로 바꿔 버린다.
 *
 * @throws 길이가 다르거나 알파벳 밖의 글자가 있으면
 */
export function normalizeSerial(input: string): string {
  const flat = input.toUpperCase().replace(/[\s-]/g, '');
  if (flat.length !== SERIAL_TEXT_LEN) {
    throw new SecretModuleRequestError(
      'malformed',
      `모듈 번호는 ${SERIAL_TEXT_LEN}자리입니다 (입력: ${flat.length}자리)`,
    );
  }
  for (const ch of flat) {
    if (!SERIAL_ALPHABET.includes(ch)) {
      throw new SecretModuleRequestError('malformed', `모듈 번호에 쓸 수 없는 글자: ${ch}`);
    }
  }
  return flat;
}

/**
 * 번호 문자열 → 광고에 실리는 4바이트 (big-endian).
 *
 * 펌웨어가 `serial_value` 를 4B big-endian 으로 싣고 같은 값을 base36 6자로 찍으므로,
 * 앱은 사용자 입력을 같은 방식으로 되돌려 광고 바이트와 그대로 비교할 수 있다.
 */
export function serialTextToBytes(text: string): Uint8Array {
  const normalized = normalizeSerial(text);
  let v = 0;
  for (const ch of normalized) {
    v = v * SERIAL_RADIX + SERIAL_ALPHABET.indexOf(ch);
  }
  if (v === 0) {
    throw new SecretModuleRequestError(
      'malformed',
      '모듈 번호 000000은 예약되어 사용할 수 없습니다',
    );
  }
  // 36^6 = 2,176,782,336 < 2^32 이라 4바이트에 정확히 들어간다.
  const out = new Uint8Array(SERIAL_BIN_LEN);
  out[0] = (v >>> 24) & 0xff;
  out[1] = (v >>> 16) & 0xff;
  out[2] = (v >>> 8) & 0xff;
  out[3] = v & 0xff;
  return out;
}

/** 광고 4바이트 → 사람이 읽는 6자. 로그·디버그용. */
export function serialBytesToText(bytes: Uint8Array): string {
  if (bytes.length !== SERIAL_BIN_LEN) {
    throw new SecretModuleRequestError(
      'malformed',
      `serialBytesToText: ${SERIAL_BIN_LEN}B 여야 하는데 ${bytes.length}B`,
    );
  }
  // `<<24` 는 부호 있는 32비트로 접혀 음수가 될 수 있으므로 곱셈으로 만든다.
  const v = bytes[0] * 0x1000000 + bytes[1] * 0x10000 + bytes[2] * 0x100 + bytes[3];
  if (v >= SERIAL_SPACE) {
    throw new SecretModuleRequestError(
      'malformed',
      `serialBytesToText: 36^${SERIAL_TEXT_LEN} 범위 밖 값: ${v}`,
    );
  }
  let out = '';
  let t = v;
  for (let i = 0; i < SERIAL_TEXT_LEN; i += 1) {
    out = SERIAL_ALPHABET[t % SERIAL_RADIX] + out;
    t = Math.floor(t / SERIAL_RADIX);
  }
  return out;
}

/**
 * ble-plx 의 `device.manufacturerData` (base64) 에서 모듈 번호 4바이트를 뽑는다.
 *
 * 형식: `[company_lo][company_hi][serial 4B]` — 총 6바이트.
 *
 * @returns 유효한 번호면 4B · 아니면 null (다른 제조사 · 형식 불일치 · 번호 미계산)
 */
export function serialFromManufacturerData(base64: string | null): Uint8Array | null {
  if (base64 === null || base64.length === 0) return null;
  let raw: Uint8Array;
  try {
    raw = fromBase64(base64);
  } catch {
    return null;
  }
  if (raw.length < 2 + SERIAL_BIN_LEN) return null;
  if (raw[0] !== COMPANY_ID_BYTES[0] || raw[1] !== COMPANY_ID_BYTES[1]) return null;

  const serial = raw.slice(2, 2 + SERIAL_BIN_LEN);
  // 펌웨어가 번호 계산에 실패하면 0 으로 남는다. 0 을 유효한 번호로 보면 계산에
  // 실패한 모듈 전부가 "번호 000000" 으로 뭉쳐 서로 구분되지 않는다.
  if (serial.every((b) => b === 0)) return null;
  const value = serial[0] * 0x1000000 + serial[1] * 0x10000 + serial[2] * 0x100 + serial[3];
  if (value >= SERIAL_SPACE) return null;
  return serial;
}

/** 두 번호가 같은가 (짧은 고정 길이라 조기 반환으로 충분 — 비밀이 아니다). */
export function serialEquals(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}
