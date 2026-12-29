/**
 * Phase 3 · 소유자 바인딩 · **와이어 골든 벡터**.
 *
 * 설계: docs/PHASE3_MODULE_BINDING_FSM.md § 8 · § 9.
 *
 * ## 이 테스트가 지키는 것
 *
 * 서명 대상 바이트열은 **펌웨어 C 와 앱 TS 가 각자 조립**한다. 한쪽에서 오프셋이나
 * 도메인 문자열이 1 바이트라도 어긋나면 서명 검증이 실패하는데, 그 증상은 실기기에서
 * "AUTH_FAIL" 한 줄로만 보여 원인 추적이 매우 비싸다. 그래서 레이아웃을 **하드코딩된
 * 기대값**으로 못박는다.
 *
 * 대응하는 펌웨어 상수:
 *   mutual_auth.c   APP_AUTH_DOMAIN "binu_ob_app_auth_v1" (19) · APP_AUTH_MSG_LEN 115
 *   owner_binding.c CLAIM_DOMAIN    "binu_ob_claim_v1"    (16) · CLAIM_MSG_LEN    80
 *   mutual_auth.c   AUTH_VERIFY_PAYLOAD_LEN 128
 */

import { ed25519 } from '@noble/curves/ed25519.js';

import {
  buildAppAuthMsg,
  buildClaimMsg,
} from '@/features/module/option-b/real-secret-module-client';
import {
  claimRequestFingerprint,
  decodeClaimRequest,
  decodeClaimSignature,
  encodeClaimRequest,
  encodeClaimSignature,
} from '@/features/module/option-b/ownership-transfer';
import { PEER_STATE } from '@/features/module/option-b/types';

/** 결정적 테스트 입력 — 값 자체에 의미는 없고 오프셋 검증용이다. */
function seq(start: number, len: number): Uint8Array {
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) out[i] = (start + i) & 0xff;
  return out;
}

const E_A_PUB = seq(0x10, 32);
const E_M_PUB = seq(0x40, 32);
const MODULE_ID_PUB = seq(0x70, 32);
const NEW_DEVICE_PUB = seq(0xa0, 32);

describe('Phase 3 · app_auth_msg (0x11 서명 대상)', () => {
  it('도메인 문자열이 펌웨어 APP_AUTH_DOMAIN 과 바이트 일치한다', () => {
    const msg = buildAppAuthMsg(E_A_PUB, E_M_PUB, MODULE_ID_PUB);
    const domain = msg.slice(0, 19);
    expect(new TextDecoder().decode(domain)).toBe('binu_ob_app_auth_v1');
    // 펌웨어는 memcpy(msg, APP_AUTH_DOMAIN, 19) 로 **NUL 을 넣지 않는다**.
    expect(domain).toHaveLength(19);
    expect(domain[18]).not.toBe(0x00);
  });

  it('전체 길이가 115B 다 (C: APP_AUTH_MSG_LEN)', () => {
    expect(buildAppAuthMsg(E_A_PUB, E_M_PUB, MODULE_ID_PUB)).toHaveLength(19 + 32 + 32 + 32);
  });

  it('필드 순서가 domain ‖ E_A_pub ‖ E_M_pub ‖ module_identity_pub 이다', () => {
    const msg = buildAppAuthMsg(E_A_PUB, E_M_PUB, MODULE_ID_PUB);
    expect(msg.slice(19, 51)).toEqual(E_A_PUB);
    expect(msg.slice(51, 83)).toEqual(E_M_PUB);
    expect(msg.slice(83, 115)).toEqual(MODULE_ID_PUB);
  });

  it('E_M_pub 가 논스 역할을 한다 — 모듈 임시키가 바뀌면 서명 대상도 바뀐다', () => {
    const a = buildAppAuthMsg(E_A_PUB, E_M_PUB, MODULE_ID_PUB);
    const b = buildAppAuthMsg(E_A_PUB, seq(0x41, 32), MODULE_ID_PUB);
    expect(a).not.toEqual(b);
  });

  it('모듈 identity 가 다르면 서명 대상도 달라진다 (다른 모듈로의 relay 차단)', () => {
    const a = buildAppAuthMsg(E_A_PUB, E_M_PUB, MODULE_ID_PUB);
    const b = buildAppAuthMsg(E_A_PUB, E_M_PUB, seq(0x71, 32));
    expect(a).not.toEqual(b);
  });

  it('Ed25519 서명·검증이 왕복한다 (펌웨어 psa_verify_message 와 같은 계약)', () => {
    const seed = ed25519.utils.randomSecretKey();
    const pub = ed25519.getPublicKey(seed);
    const msg = buildAppAuthMsg(E_A_PUB, E_M_PUB, MODULE_ID_PUB);
    const sig = ed25519.sign(msg, seed);
    expect(sig).toHaveLength(64);
    expect(ed25519.verify(sig, msg, pub)).toBe(true);
    // 한 바이트만 달라도 실패해야 한다 (펌웨어가 PSA_ERROR_INVALID_SIGNATURE 를 낸다).
    const tampered = buildAppAuthMsg(E_A_PUB, E_M_PUB, seq(0x71, 32));
    expect(ed25519.verify(sig, tampered, pub)).toBe(false);
  });
});

describe('Phase 3 · claim_msg (0x71 mode 0x01 서명 대상)', () => {
  it('도메인 문자열이 펌웨어 CLAIM_DOMAIN 과 바이트 일치한다', () => {
    const msg = buildClaimMsg(NEW_DEVICE_PUB, MODULE_ID_PUB);
    expect(new TextDecoder().decode(msg.slice(0, 16))).toBe('binu_ob_claim_v1');
  });

  it('전체 길이가 80B 다 (C: CLAIM_MSG_LEN)', () => {
    expect(buildClaimMsg(NEW_DEVICE_PUB, MODULE_ID_PUB)).toHaveLength(16 + 32 + 32);
  });

  it('필드 순서가 domain ‖ new_device_pub ‖ module_identity_pub 이다', () => {
    const msg = buildClaimMsg(NEW_DEVICE_PUB, MODULE_ID_PUB);
    expect(msg.slice(16, 48)).toEqual(NEW_DEVICE_PUB);
    expect(msg.slice(48, 80)).toEqual(MODULE_ID_PUB);
  });

  it('인가 토큰은 그 기기 키에만 유효하다', () => {
    // 옛 폰이 폰 B 를 인가했는데, 공격자 폰 C 가 그 서명을 가로채도 못 쓴다.
    const oldSeed = ed25519.utils.randomSecretKey();
    const oldPub = ed25519.getPublicKey(oldSeed);

    const forPhoneB = buildClaimMsg(NEW_DEVICE_PUB, MODULE_ID_PUB);
    const sig = ed25519.sign(forPhoneB, oldSeed);

    const attackerPub = seq(0xd0, 32);
    const forAttacker = buildClaimMsg(attackerPub, MODULE_ID_PUB);
    expect(ed25519.verify(sig, forAttacker, oldPub)).toBe(false);
  });

  it('한 모듈용 인가 토큰을 다른 모듈에 재사용할 수 없다', () => {
    const oldSeed = ed25519.utils.randomSecretKey();
    const oldPub = ed25519.getPublicKey(oldSeed);

    const sig = ed25519.sign(buildClaimMsg(NEW_DEVICE_PUB, MODULE_ID_PUB), oldSeed);
    const otherModule = buildClaimMsg(NEW_DEVICE_PUB, seq(0x99, 32));
    expect(ed25519.verify(sig, otherModule, oldPub)).toBe(false);
  });
});

describe('Phase 3 · QR 인수 교환 (ownership-transfer)', () => {
  const req = { newDevicePub: NEW_DEVICE_PUB, moduleIdentityPub: MODULE_ID_PUB };

  it('인수 요청이 QR 문자열로 왕복한다', () => {
    const s = encodeClaimRequest(req);
    const back = decodeClaimRequest(s);
    expect(back.newDevicePub).toEqual(NEW_DEVICE_PUB);
    expect(back.moduleIdentityPub).toEqual(MODULE_ID_PUB);
  });

  it('인가 서명이 QR 문자열로 왕복한다', () => {
    const sig = seq(0xc0, 64);
    expect(decodeClaimSignature(encodeClaimSignature(sig))).toEqual(sig);
  });

  it('길이가 틀린 QR 은 거부한다 — 옛 폰이 엉뚱한 값에 서명하면 안 된다', () => {
    expect(() => decodeClaimRequest(encodeClaimSignature(seq(0xc0, 64)))).toThrow();
    expect(() => decodeClaimSignature(encodeClaimRequest(req))).toThrow();
  });

  it('두 폰이 같은 지문을 본다 (눈 대조용)', () => {
    // 같은 요청이면 같은 지문 · 다른 요청이면 다른 지문이어야 대조가 의미를 갖는다.
    expect(claimRequestFingerprint(req)).toBe(claimRequestFingerprint({ ...req }));
    expect(claimRequestFingerprint(req)).not.toBe(
      claimRequestFingerprint({ newDevicePub: seq(0xd0, 32), moduleIdentityPub: MODULE_ID_PUB }),
    );
    expect(claimRequestFingerprint(req)).toHaveLength(6);
  });

  it('QR 로 받은 요청에 서명한 값이 펌웨어 검증 대상과 일치한다 (종단 정합)', () => {
    // 옛 폰: QR 을 찍어 디코드 → buildClaimMsg 로 서명 대상 조립 → 서명
    const oldSeed = ed25519.utils.randomSecretKey();
    const oldPub = ed25519.getPublicKey(oldSeed);

    const decoded = decodeClaimRequest(encodeClaimRequest(req));
    const msg = buildClaimMsg(decoded.newDevicePub, decoded.moduleIdentityPub);
    const sig = ed25519.sign(msg, oldSeed);

    // 모듈: 저장된 이전 인가 공개키로 검증 (owner_binding.c 와 같은 계약)
    expect(ed25519.verify(sig, buildClaimMsg(NEW_DEVICE_PUB, MODULE_ID_PUB), oldPub)).toBe(true);
  });
});

describe('Phase 3 · peer_state 값 (펌웨어 binu_ob_peer_state_t 정합)', () => {
  it('OWNER=0x00 · UNBOUND=0x01 · STRANGER=0x02', () => {
    expect(PEER_STATE.owner).toBe(0x00);
    expect(PEER_STATE.unbound).toBe(0x01);
    expect(PEER_STATE.stranger).toBe(0x02);
  });
});

describe('Phase 3 · 0x11 요청 payload 레이아웃', () => {
  it('E_A_pub(32) ‖ device_pub(32) ‖ app_sig(64) = 128B (C: AUTH_VERIFY_PAYLOAD_LEN)', () => {
    // 클라이언트가 조립하는 것과 같은 방식으로 재현해 길이·오프셋을 못박는다.
    const devicePub = seq(0xb0, 32);
    const appSig = seq(0xc0, 64);
    const payload = new Uint8Array(32 + 32 + 64);
    payload.set(E_A_PUB, 0);
    payload.set(devicePub, 32);
    payload.set(appSig, 64);

    expect(payload).toHaveLength(128);
    expect(payload.slice(0, 32)).toEqual(E_A_PUB);
    expect(payload.slice(32, 64)).toEqual(devicePub);
    expect(payload.slice(64, 128)).toEqual(appSig);
  });
});
