/**
 * X3DH · Extended Triple Diffie-Hellman (PROTOCOL_SPEC § 5)
 *
 * Signal 규격 정확 이식. Alice(initiator) 와 Bob(responder) 이
 * 대칭적으로 같은 32B `SK` 를 도출한다.
 *
 * 절차 (PROTOCOL_SPEC § 5.2 · § 5.3):
 *   1. Alice: signed_prekey_signature 검증 · `0x05 || signed_prekey_pub` (Signal 관례)
 *   2. Alice: ephemeral X25519 keypair (EK) 생성
 *   3. 4개 DH 계산 · one_time_prekey 없을 시 DH4 생략:
 *        DH1 = x25519(identity_priv_x_A , signed_prekey_pub_B)
 *        DH2 = x25519(EK_priv,            identity_pub_x_B)
 *        DH3 = x25519(EK_priv,            signed_prekey_pub_B)
 *        DH4 = x25519(EK_priv,            one_time_prekey_pub_B)   // optional
 *      (Bob 은 각 항의 priv/pub 을 바꿔 대칭 재계산)
 *   4. ikm = 0xFF × 32 || DH1 || DH2 || DH3 [ || DH4 ]
 *   5. SK = HKDF-SHA256(ikm, ZERO_SALT_32, "binu-e2ee-x3dh-v1", 32)
 *   6. 모든 중간 DH · ephemeral priv · 변환된 identity priv 즉시 zeroize
 *
 * 실패-폐쇄(fail-closed):
 *   - signed_prekey 서명 검증 실패 → `X3dhSignatureInvalid` throw · partial SK 반환 금지
 *   - 잘못된 길이 입력 → `X3dhInvalidBundle`
 */

import {
  ZERO_SALT_32,
  ed25519PrivToX25519,
  ed25519PubToX25519,
  ed25519Verify,
  ed25519Sign,
  hkdfSha256,
  x25519Dh,
  x25519GenerateKeyPair,
  zeroize,
} from '@/crypto/normal/primitives';

/** X3DH HKDF info · PROTOCOL_SPEC § 2.3 */
const X3DH_HKDF_INFO = 'binu-e2ee-x3dh-v1';

/** X25519 pub 도메인 태그 (libsignal 관례 · signed_prekey 서명 대상 접두) */
const X25519_PUB_DOMAIN_TAG = 0x05;

/** 0xFF × 32 · X3DH ikm prefix (Signal Extended TDH § 3.3 · 소량 부분군 공격 방어) */
const IKM_PREFIX_LEN = 32;
const IKM_PREFIX_BYTE = 0xff;

const KEY_LEN = 32;
const SIG_LEN = 64;
const SK_LEN = 32;

/** X3DH 오류 서브타입 */
export type X3dhErrorKind = 'X3dhSignatureInvalid' | 'X3dhInvalidBundle';

/** X3DH 오류 · fail-closed */
export class X3dhError extends Error {
  readonly kind: X3dhErrorKind;
  constructor(kind: X3dhErrorKind, message: string) {
    super(`${kind}: ${message}`);
    this.name = 'X3dhError';
    this.kind = kind;
    // ES5 prototype 복구 (target=ES5 대응)
    Object.setPrototypeOf(this, X3dhError.prototype);
  }
}

export interface PreKeyBundle {
  userId: string;
  identityPub: Uint8Array; // 32B Ed25519
  signedPrekeyPub: Uint8Array; // 32B X25519
  signedPrekeySignature: Uint8Array; // 64B Ed25519 sig
  signedPrekeyTimestamp: number;
  oneTimePrekeyPub: Uint8Array | null; // 32B X25519 · null = 재고 소진
  oneTimePrekeyId: number | null;
}

export interface X3dhInitiatorResult {
  sharedSecret: Uint8Array; // 32B SK (root_key seed)
  ekPub: Uint8Array; // 32B · 첫 봉투에 포함 · Bob 이 대칭 재계산
  usedOneTimePrekeyId: number | null;
}

export interface X3dhResponderInput {
  ekPub: Uint8Array;
  senderIdentityPub: Uint8Array; // Alice's Ed25519 identity_pub
  usedOneTimePrekeyId: number | null;
  bobIdentityPriv: Uint8Array; // Ed25519 priv
  bobIdentityPub: Uint8Array; // Ed25519 pub (미사용 · 향후 AD 계산용)
  bobSignedPrekeyPriv: Uint8Array; // X25519 priv
  bobOneTimePrekeyPriv: Uint8Array | null;
}

/**
 * Provider-based responder input · Phase 1 M9 refactor.
 *
 * Instead of the raw `bobIdentityPriv` bytes, the caller supplies a `dh`
 * callback that returns `x25519(bob_ed_to_x_priv, peerPub)` — exactly what the
 * BinuIdentity native module's `computeDh` (Android Keystore / iOS Keychain)
 * exposes. `bobIdentityPriv` never leaves the TEE.
 *
 * All other keys (signed_prekey_priv · one_time_prekey_priv) are ephemeral /
 * generated in JS · caller already owns them · fine as raw bytes.
 */
export interface X3dhResponderInputViaProvider {
  ekPub: Uint8Array;
  senderIdentityPub: Uint8Array; // Alice's Ed25519 identity_pub
  usedOneTimePrekeyId: number | null;
  /**
   * DH callback · MUST implement `x25519(bob_id_to_x_priv, peerPub)`.
   * Used exactly ONCE per respond call · for `DH2 = x25519(bob_id_priv_x, ek_pub)`.
   */
  bobIdentityDh: (peerPub: Uint8Array) => Promise<Uint8Array>;
  bobIdentityPub: Uint8Array;
  bobSignedPrekeyPriv: Uint8Array;
  bobOneTimePrekeyPriv: Uint8Array | null;
}

/**
 * signed_prekey 서명 대상 바이트 · `0x05 || signed_prekey_pub` (32+1=33B).
 * PROTOCOL_SPEC § 4.3 · § 5.2 Step 2.
 */
function signedPrekeySigningInput(signedPrekeyPub: Uint8Array): Uint8Array {
  const out = new Uint8Array(1 + signedPrekeyPub.length);
  out[0] = X25519_PUB_DOMAIN_TAG;
  out.set(signedPrekeyPub, 1);
  return out;
}

/**
 * Signed prekey 서명 · Ed25519.
 * PROTOCOL_SPEC § 4.3 · B4 (prekey rotation) 및 테스트가 소비.
 */
export function signSignedPrekey(
  identityPriv: Uint8Array,
  signedPrekeyPub: Uint8Array,
): Uint8Array {
  if (identityPriv.length !== KEY_LEN) {
    throw new X3dhError(
      'X3dhInvalidBundle',
      `identityPriv must be ${KEY_LEN}B, got ${identityPriv.length}`,
    );
  }
  if (signedPrekeyPub.length !== KEY_LEN) {
    throw new X3dhError(
      'X3dhInvalidBundle',
      `signedPrekeyPub must be ${KEY_LEN}B, got ${signedPrekeyPub.length}`,
    );
  }
  const msg = signedPrekeySigningInput(signedPrekeyPub);
  return ed25519Sign(identityPriv, msg);
}

/**
 * PreKeyBundle 형태 · 크기 검증. fail-closed.
 */
function assertBundleShape(bundle: PreKeyBundle): void {
  if (bundle.identityPub.length !== KEY_LEN) {
    throw new X3dhError(
      'X3dhInvalidBundle',
      `identityPub must be ${KEY_LEN}B, got ${bundle.identityPub.length}`,
    );
  }
  if (bundle.signedPrekeyPub.length !== KEY_LEN) {
    throw new X3dhError(
      'X3dhInvalidBundle',
      `signedPrekeyPub must be ${KEY_LEN}B, got ${bundle.signedPrekeyPub.length}`,
    );
  }
  if (bundle.signedPrekeySignature.length !== SIG_LEN) {
    throw new X3dhError(
      'X3dhInvalidBundle',
      `signedPrekeySignature must be ${SIG_LEN}B, got ${bundle.signedPrekeySignature.length}`,
    );
  }
  const hasOtpKey = bundle.oneTimePrekeyPub !== null;
  const hasOtpId = bundle.oneTimePrekeyId !== null;
  if (hasOtpKey !== hasOtpId) {
    throw new X3dhError(
      'X3dhInvalidBundle',
      'oneTimePrekeyPub and oneTimePrekeyId must both be present or both null',
    );
  }
  if (bundle.oneTimePrekeyPub !== null && bundle.oneTimePrekeyPub.length !== KEY_LEN) {
    throw new X3dhError(
      'X3dhInvalidBundle',
      `oneTimePrekeyPub must be ${KEY_LEN}B, got ${bundle.oneTimePrekeyPub.length}`,
    );
  }
}

/**
 * `ikm = 0xFF × 32 || DH1 || DH2 || DH3 [ || DH4 ]` → HKDF → 32B SK.
 * ikm 은 이 함수 안에서 · HKDF 계산 후 zeroize.
 */
function deriveSk(
  dh1: Uint8Array,
  dh2: Uint8Array,
  dh3: Uint8Array,
  dh4: Uint8Array | null,
): Uint8Array {
  const dhCount = dh4 === null ? 3 : 4;
  const ikm = new Uint8Array(IKM_PREFIX_LEN + KEY_LEN * dhCount);
  ikm.fill(IKM_PREFIX_BYTE, 0, IKM_PREFIX_LEN);
  let off = IKM_PREFIX_LEN;
  ikm.set(dh1, off);
  off += KEY_LEN;
  ikm.set(dh2, off);
  off += KEY_LEN;
  ikm.set(dh3, off);
  off += KEY_LEN;
  if (dh4 !== null) {
    ikm.set(dh4, off);
  }

  const sk = hkdfSha256(ikm, ZERO_SALT_32, X3DH_HKDF_INFO, SK_LEN);
  zeroize(ikm);
  return sk;
}

/**
 * Alice · X3DH 초기화 · PROTOCOL_SPEC § 5.2.
 *
 * @param bundle             Bob 의 prekey bundle (서버에서 다운로드)
 * @param aliceIdentityPriv  Alice 의 Ed25519 priv · caller 소유 · zeroize 안 함
 * @param aliceIdentityPub   Alice 의 Ed25519 pub · caller 소유
 * @returns { sharedSecret, ekPub, usedOneTimePrekeyId }
 * @throws {X3dhError} 서명 검증 실패 (`X3dhSignatureInvalid`) · 형태 오류 (`X3dhInvalidBundle`)
 */
export async function x3dhInitiate(
  bundle: PreKeyBundle,
  aliceIdentityPriv: Uint8Array,
  aliceIdentityPub: Uint8Array,
): Promise<X3dhInitiatorResult> {
  assertBundleShape(bundle);
  if (aliceIdentityPriv.length !== KEY_LEN) {
    throw new X3dhError(
      'X3dhInvalidBundle',
      `aliceIdentityPriv must be ${KEY_LEN}B, got ${aliceIdentityPriv.length}`,
    );
  }
  if (aliceIdentityPub.length !== KEY_LEN) {
    throw new X3dhError(
      'X3dhInvalidBundle',
      `aliceIdentityPub must be ${KEY_LEN}B, got ${aliceIdentityPub.length}`,
    );
  }

  // Step 1 · signed_prekey 서명 검증 (fail-closed)
  const sigInput = signedPrekeySigningInput(bundle.signedPrekeyPub);
  const sigOk = ed25519Verify(bundle.identityPub, sigInput, bundle.signedPrekeySignature);
  if (!sigOk) {
    throw new X3dhError('X3dhSignatureInvalid', 'signed_prekey_signature verification failed');
  }

  // Step 2 · ephemeral X25519 keypair
  const ek = x25519GenerateKeyPair();

  // Step 3 · Ed25519 identity → X25519 변환
  const alicePrivX = ed25519PrivToX25519(aliceIdentityPriv);
  const bobIdentityPubX = ed25519PubToX25519(bundle.identityPub);

  // Step 4 · 4개 DH (DH4 는 one-time prekey 있을 시)
  const dh1 = x25519Dh(alicePrivX, bundle.signedPrekeyPub);
  const dh2 = x25519Dh(ek.priv, bobIdentityPubX);
  const dh3 = x25519Dh(ek.priv, bundle.signedPrekeyPub);
  const dh4 = bundle.oneTimePrekeyPub !== null ? x25519Dh(ek.priv, bundle.oneTimePrekeyPub) : null;

  // Step 5 · SK 도출
  const sk = deriveSk(dh1, dh2, dh3, dh4);

  // Step 6 · zeroize 중간 재료 (ekPub 만 반환 · ekPriv 폐기)
  zeroize(dh1, dh2, dh3, alicePrivX, bobIdentityPubX, ek.priv);
  if (dh4 !== null) {
    zeroize(dh4);
  }

  return {
    sharedSecret: sk,
    ekPub: ek.pub,
    usedOneTimePrekeyId: bundle.oneTimePrekeyId,
  };
}

/**
 * Bob · X3DH 응답 · PROTOCOL_SPEC § 5.3.
 * Alice 와 대칭 재계산 → 같은 32B SK.
 *
 * @param input · Alice EK_pub · Alice identity_pub (Ed25519) · Bob 자신의 키들
 * @returns 32B shared secret (SK)
 * @throws {X3dhError} 입력 크기 오류
 */
export async function x3dhRespond(input: X3dhResponderInput): Promise<Uint8Array> {
  if (input.ekPub.length !== KEY_LEN) {
    throw new X3dhError(
      'X3dhInvalidBundle',
      `ekPub must be ${KEY_LEN}B, got ${input.ekPub.length}`,
    );
  }
  if (input.senderIdentityPub.length !== KEY_LEN) {
    throw new X3dhError(
      'X3dhInvalidBundle',
      `senderIdentityPub must be ${KEY_LEN}B, got ${input.senderIdentityPub.length}`,
    );
  }
  if (input.bobIdentityPriv.length !== KEY_LEN) {
    throw new X3dhError(
      'X3dhInvalidBundle',
      `bobIdentityPriv must be ${KEY_LEN}B, got ${input.bobIdentityPriv.length}`,
    );
  }
  if (input.bobIdentityPub.length !== KEY_LEN) {
    throw new X3dhError(
      'X3dhInvalidBundle',
      `bobIdentityPub must be ${KEY_LEN}B, got ${input.bobIdentityPub.length}`,
    );
  }
  if (input.bobSignedPrekeyPriv.length !== KEY_LEN) {
    throw new X3dhError(
      'X3dhInvalidBundle',
      `bobSignedPrekeyPriv must be ${KEY_LEN}B, got ${input.bobSignedPrekeyPriv.length}`,
    );
  }
  const hasOtpKey = input.bobOneTimePrekeyPriv !== null;
  const hasOtpId = input.usedOneTimePrekeyId !== null;
  if (hasOtpKey !== hasOtpId) {
    throw new X3dhError(
      'X3dhInvalidBundle',
      'bobOneTimePrekeyPriv and usedOneTimePrekeyId must both be present or both null',
    );
  }
  if (input.bobOneTimePrekeyPriv !== null && input.bobOneTimePrekeyPriv.length !== KEY_LEN) {
    throw new X3dhError(
      'X3dhInvalidBundle',
      `bobOneTimePrekeyPriv must be ${KEY_LEN}B, got ${input.bobOneTimePrekeyPriv.length}`,
    );
  }

  // Ed25519 identity → X25519 변환 (대칭 · 순서만 반대)
  const bobPrivX = ed25519PrivToX25519(input.bobIdentityPriv);
  const alicePubX = ed25519PubToX25519(input.senderIdentityPub);

  // 대칭 DH · § 5.3 Step 2
  //   Alice DH1 = x25519(alicePrivX, bobSignedPrekeyPub)
  //   Bob   DH1 = x25519(bobSignedPrekeyPriv, alicePubX)
  const dh1 = x25519Dh(input.bobSignedPrekeyPriv, alicePubX);
  const dh2 = x25519Dh(bobPrivX, input.ekPub);
  const dh3 = x25519Dh(input.bobSignedPrekeyPriv, input.ekPub);
  const dh4 =
    input.bobOneTimePrekeyPriv !== null ? x25519Dh(input.bobOneTimePrekeyPriv, input.ekPub) : null;

  const sk = deriveSk(dh1, dh2, dh3, dh4);

  zeroize(dh1, dh2, dh3, bobPrivX, alicePubX);
  if (dh4 !== null) {
    zeroize(dh4);
  }

  return sk;
}

/**
 * Provider-based responder · Phase 1 M9 refactor.
 *
 * Identical KDF chain to `x3dhRespond` — only difference is DH2 (the one that
 * uses `bob_identity_priv`) is computed via the `bobIdentityDh` callback,
 * keeping the seed inside the native TEE (Android Keystore / iOS Keychain).
 *
 * Golden vector parity: for the same inputs, `x3dhRespond` and
 * `x3dhRespondViaProvider` produce the same 32B SK (proven by the
 * `normal-session-bootstrap.test.ts` round-trip tests).
 */
export async function x3dhRespondViaProvider(
  input: X3dhResponderInputViaProvider,
): Promise<Uint8Array> {
  if (input.ekPub.length !== KEY_LEN) {
    throw new X3dhError(
      'X3dhInvalidBundle',
      `ekPub must be ${KEY_LEN}B, got ${input.ekPub.length}`,
    );
  }
  if (input.senderIdentityPub.length !== KEY_LEN) {
    throw new X3dhError(
      'X3dhInvalidBundle',
      `senderIdentityPub must be ${KEY_LEN}B, got ${input.senderIdentityPub.length}`,
    );
  }
  if (input.bobIdentityPub.length !== KEY_LEN) {
    throw new X3dhError(
      'X3dhInvalidBundle',
      `bobIdentityPub must be ${KEY_LEN}B, got ${input.bobIdentityPub.length}`,
    );
  }
  if (input.bobSignedPrekeyPriv.length !== KEY_LEN) {
    throw new X3dhError(
      'X3dhInvalidBundle',
      `bobSignedPrekeyPriv must be ${KEY_LEN}B, got ${input.bobSignedPrekeyPriv.length}`,
    );
  }
  const hasOtpKey = input.bobOneTimePrekeyPriv !== null;
  const hasOtpId = input.usedOneTimePrekeyId !== null;
  if (hasOtpKey !== hasOtpId) {
    throw new X3dhError(
      'X3dhInvalidBundle',
      'bobOneTimePrekeyPriv and usedOneTimePrekeyId must both be present or both null',
    );
  }
  if (input.bobOneTimePrekeyPriv !== null && input.bobOneTimePrekeyPriv.length !== KEY_LEN) {
    throw new X3dhError(
      'X3dhInvalidBundle',
      `bobOneTimePrekeyPriv must be ${KEY_LEN}B, got ${input.bobOneTimePrekeyPriv.length}`,
    );
  }

  // Alice identity_pub Ed25519 → X25519 · used for DH1 (bob's signed prekey priv
  // does the DH · caller has that priv).
  const alicePubX = ed25519PubToX25519(input.senderIdentityPub);

  //   Alice DH1 = x25519(alicePrivX, bobSignedPrekeyPub)   →  Bob mirrors:
  //   Bob   DH1 = x25519(bobSignedPrekeyPriv, alicePubX)
  const dh1 = x25519Dh(input.bobSignedPrekeyPriv, alicePubX);
  //   Alice DH2 = x25519(EK.priv, bobIdentityPubX)         →  Bob mirrors:
  //   Bob   DH2 = x25519(bobIdentityPrivX, EK.pub)  · via native computeDh.
  //   We defensive-copy ekPub before handing it to the provider — some native
  //   implementations may mutate/zero their peerPub buffer.
  const dh2 = await input.bobIdentityDh(new Uint8Array(input.ekPub));
  if (dh2.length !== KEY_LEN) {
    throw new X3dhError(
      'X3dhInvalidBundle',
      `bobIdentityDh returned ${dh2.length}B, expected ${KEY_LEN}`,
    );
  }
  const dh3 = x25519Dh(input.bobSignedPrekeyPriv, input.ekPub);
  const dh4 =
    input.bobOneTimePrekeyPriv !== null ? x25519Dh(input.bobOneTimePrekeyPriv, input.ekPub) : null;

  const sk = deriveSk(dh1, dh2, dh3, dh4);

  zeroize(dh1, dh2, dh3, alicePubX);
  if (dh4 !== null) {
    zeroize(dh4);
  }

  return sk;
}
