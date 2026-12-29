/**
 * Option B · 기기 인수(폰 교체) · QR 교환 계층 (Phase 3).
 *
 * 설계: docs/PHASE3_MODULE_BINDING_FSM.md § 8.2 · § 13.3.
 *
 * ## 왜 QR 이고, 왜 두 번 오가나
 *
 * 폰을 바꿀 때 **키를 옮기지 않는다.** 새 폰은 자기 device 키를 새로 만들고,
 * 옛 폰이 "이 새 공개키를 인가한다" 고 서명해 준다. 그래서 데이터가 **양방향으로
 * 두 번** 오간다 — 단방향이 아니다.
 *
 *   ① 새 폰 → 옛 폰 : 인수 요청 (새 device_pub + 모듈 identity_pub)
 *   ② 옛 폰 → 새 폰 : 인가 서명 64B
 *   ③ 새 폰 → 모듈  : 0x71 CLAIM_OWNER 로 그 서명 제시
 *
 * 서버 릴레이 대신 QR 을 쓰는 이유는 ① 단계 때문이다. 릴레이가 새 device_pub 을
 * 공격자 키로 바꿔치기하면 **옛 폰이 공격자 키에 서명**하게 된다. QR 은 사람이
 * 직접 상대 화면을 보고 찍으므로 중간에 끼어들 주체가 없다.
 *
 * ## 옛 폰은 모듈에 연결할 필요가 없다
 *
 * ②는 순수 서명 연산이다. 그래서 {@link signOwnershipClaim} 은 클라이언트 메서드가
 * 아니라 **독립 함수**다 — 옛 폰이 모듈 근처에 없어도, 심지어 블루투스가 꺼져
 * 있어도 인가해 줄 수 있다.
 *
 * ## UI 와의 관계
 *
 * 이 파일은 **문자열 in / 문자열 out** 으로 끝난다. 화면은 나중에 이 함수들을
 * 호출해 QR 로 그리고 읽기만 하면 된다 — 암호 로직이 화면 쪽으로 새지 않는다.
 */

import { fromBase64, toBase64 } from '@/crypto/encoding';

import { getDeviceKey, DEVICE_PUB_LEN } from './device-key';
import { buildClaimMsg } from './real-secret-module-client';
import { SecretModuleRequestError, type OwnershipClaimRequest } from './types';

/** Ed25519 서명 길이. 펌웨어 `owner_binding.c` 의 mode 0x01 proof 길이와 같다. */
export const CLAIM_SIGNATURE_LEN = 64;

/**
 * QR 종류 태그 (첫 1바이트).
 *
 * ⚠️ 인수 요청(32+32)과 인가 서명(64)이 **둘 다 64바이트**라 길이만으로는 구분되지
 * 않는다. 태그가 없으면 사용자가 QR 을 반대로 찍었을 때 앱이 알아채지 못하고,
 * 최악의 경우 **옛 폰이 서명 바이트를 공개키로 착각해 엉뚱한 값에 서명**한다.
 * 그래서 각 QR 이 자기 종류를 밝히게 한다.
 */
const TAG_REQUEST = 0x01;
const TAG_SIGNATURE = 0x02;

/** QR 에 실리는 인수 요청의 바이트 수 (태그 포함 · base64 디코드 후). */
const CLAIM_REQUEST_LEN = 1 + DEVICE_PUB_LEN + 32;
/** QR 에 실리는 인가 서명의 바이트 수 (태그 포함). */
const CLAIM_SIGNATURE_QR_LEN = 1 + CLAIM_SIGNATURE_LEN;

/**
 * 인수 요청을 QR 문자열로 인코딩한다.
 *
 * `newDevicePub(32) ‖ moduleIdentityPub(32)` 를 base64 로 만든다 (88자 내외).
 * QR 한 장에 넉넉히 들어가는 크기다.
 */
export function encodeClaimRequest(req: OwnershipClaimRequest): string {
  if (req.newDevicePub.length !== DEVICE_PUB_LEN) {
    throw new SecretModuleRequestError(
      'malformed',
      `encodeClaimRequest: newDevicePub must be ${DEVICE_PUB_LEN}B, got ${req.newDevicePub.length}`,
    );
  }
  if (req.moduleIdentityPub.length !== 32) {
    throw new SecretModuleRequestError(
      'malformed',
      `encodeClaimRequest: moduleIdentityPub must be 32B, got ${req.moduleIdentityPub.length}`,
    );
  }
  const out = new Uint8Array(CLAIM_REQUEST_LEN);
  out[0] = TAG_REQUEST;
  out.set(req.newDevicePub, 1);
  out.set(req.moduleIdentityPub, 1 + DEVICE_PUB_LEN);
  return toBase64(out);
}

/**
 * QR 로 읽은 인수 요청 문자열을 파싱한다.
 *
 * 길이가 맞지 않으면 던진다 — 다른 QR 을 잘못 찍었을 때 조용히 진행하면
 * 옛 폰이 **엉뚱한 값에 서명**하게 되므로 여기서 막는다.
 */
export function decodeClaimRequest(encoded: string): OwnershipClaimRequest {
  let raw: Uint8Array;
  try {
    raw = fromBase64(encoded.trim());
  } catch {
    throw new SecretModuleRequestError('malformed', 'decodeClaimRequest: base64 파싱 실패');
  }
  if (raw.length !== CLAIM_REQUEST_LEN || raw[0] !== TAG_REQUEST) {
    throw new SecretModuleRequestError(
      'malformed',
      'decodeClaimRequest: 인수 요청 QR 이 아니다 (새 폰 화면의 QR 을 찍었는지 확인)',
    );
  }
  return {
    newDevicePub: raw.slice(1, 1 + DEVICE_PUB_LEN),
    moduleIdentityPub: raw.slice(1 + DEVICE_PUB_LEN),
  };
}

/**
 * ② **옛 폰**이 인수를 인가한다. 모듈 연결이 필요 없는 순수 서명 연산이다.
 *
 * 서명 대상은 `buildClaimMsg(newDevicePub, moduleIdentityPub)` 이며, 펌웨어
 * `owner_binding.c` 가 저장된 이전 인가 공개키로 이 서명을 검증한다.
 *
 * @returns 64B 서명 · {@link encodeClaimSignature} 로 QR 문자열을 만든다.
 */
export async function signOwnershipClaim(req: OwnershipClaimRequest): Promise<Uint8Array> {
  if (req.newDevicePub.length !== DEVICE_PUB_LEN || req.moduleIdentityPub.length !== 32) {
    throw new SecretModuleRequestError('malformed', 'signOwnershipClaim: 공개키 길이 오류');
  }
  const msg = buildClaimMsg(req.newDevicePub, req.moduleIdentityPub);
  const sig = await getDeviceKey().sign(msg);
  if (sig.length !== CLAIM_SIGNATURE_LEN) {
    throw new SecretModuleRequestError(
      'auth_fail',
      `signOwnershipClaim: 서명이 ${CLAIM_SIGNATURE_LEN}B 여야 하는데 ${sig.length}B`,
    );
  }
  return sig;
}

/** 인가 서명을 QR 문자열로. */
export function encodeClaimSignature(sig: Uint8Array): string {
  if (sig.length !== CLAIM_SIGNATURE_LEN) {
    throw new SecretModuleRequestError(
      'malformed',
      `encodeClaimSignature: ${CLAIM_SIGNATURE_LEN}B 여야 하는데 ${sig.length}B`,
    );
  }
  const out = new Uint8Array(CLAIM_SIGNATURE_QR_LEN);
  out[0] = TAG_SIGNATURE;
  out.set(sig, 1);
  return toBase64(out);
}

/** QR 로 읽은 인가 서명 문자열을 파싱한다. */
export function decodeClaimSignature(encoded: string): Uint8Array {
  let raw: Uint8Array;
  try {
    raw = fromBase64(encoded.trim());
  } catch {
    throw new SecretModuleRequestError('malformed', 'decodeClaimSignature: base64 파싱 실패');
  }
  if (raw.length !== CLAIM_SIGNATURE_QR_LEN || raw[0] !== TAG_SIGNATURE) {
    throw new SecretModuleRequestError(
      'malformed',
      'decodeClaimSignature: 인가 서명 QR 이 아니다 (옛 폰 화면의 QR 을 찍었는지 확인)',
    );
  }
  return raw.slice(1);
}

/**
 * 사용자에게 보여줄 **지문 6자리**. 두 폰 화면의 값이 같은지 눈으로 대조한다.
 *
 * ⚠️ 이것이 QR 흐름의 마지막 안전장치다. QR 자체는 사람이 직접 찍으므로 중간자가
 * 끼기 어렵지만, 만약 나중에 전달 수단을 서버 릴레이 등으로 넓힌다면 이 대조가
 * **옛 폰이 공격자 키에 서명하는 것**을 막는 유일한 방어선이 된다.
 *
 * 앱의 안전번호(safety number) 화면과 같은 성격이라 UX 패턴을 재사용할 수 있다.
 */
export function claimRequestFingerprint(req: OwnershipClaimRequest): string {
  // 두 공개키를 그대로 이어 base64 로 만든 뒤 앞 6자를 대문자로 — 사람이 읽기 쉬운
  // 형태면 충분하다 (충돌 저항이 아니라 '같은 값인가' 대조가 목적).
  const s = encodeClaimRequest(req).replace(/[^A-Za-z0-9]/g, '');
  return s.slice(0, 6).toUpperCase();
}
