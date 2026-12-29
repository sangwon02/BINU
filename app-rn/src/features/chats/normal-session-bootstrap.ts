/**
 * Normal 1:1 X3DH 부트스트랩 · Phase 1 M9 B2 (PROTOCOL_SPEC § 5).
 *
 * 목적:
 *   - 첫 발송 (Alice): peer prekey bundle 을 · 서버에서 · 받은 뒤 · X3DH init → SessionState 발행
 *   - 첫 수신 (Bob): 봉투에서 · ek_pub · one_time_prekey_id 를 · 뽑아 · X3DH respond → SessionState 발행
 *
 * 왜 · `x3dhInitiate` 를 · 그대로 · 못 쓰나?
 *   `x3dhInitiate(bundle, aliceIdentityPriv, aliceIdentityPub)` 는 · raw priv 를 · 요구.
 *   Prod 의 `KeystoreIdentityProvider` 는 · priv 를 · 하드웨어 · 봉인 · JS 층에 · 노출 안 함.
 *   IdentityKeyProvider 는 · `sign()` / `dh()` 만 · 노출.
 *
 *   DH1 = x25519(id_priv_x_A, bob_signed_prekey_pub) — 이건 · `provider.dh(spk_pub)` 그대로.
 *   DH2/3/4 는 · ephemeral EK 의 priv 를 · JS 에서 · 새로 생성해 · 로컬에서 · 계산.
 *   → 따라서 · provider-friendly · 헬퍼 (`initiateOutboundSession`) 를 · 아래 정의.
 *
 * 정확도:
 *   같은 bundle · 같은 identity 로 · `x3dhInitiate` 와 · `initiateOutboundSession` 이 · 동일 SK 를 · 생성.
 *   (테스트 `normal-session-bootstrap.test.ts` 가 · 라운드트립으로 검증.)
 *
 * 응답 (respond) 는 · `x3dhRespond` 가 · bob 자기 priv 를 · 받으므로 · 그대로 사용.
 *   prekey 는 · `PrekeyStore.popOneTimePrekey(id)` 로 · 원자적 pop · 사용 후 · zeroize.
 */

import type { IdentityKeyProvider } from '@/crypto/normal/identity';
import {
  ZERO_SALT_32,
  ed25519PubToX25519,
  ed25519Verify,
  hkdfSha256,
  randomBytes,
  x25519Dh,
  x25519GenerateKeyPair,
  zeroize,
} from '@/crypto/normal/primitives';
import type { PrekeyStore } from '@/crypto/normal/prekeys';
import { ratchetInitInitiator, ratchetInitResponder, ratchetSend } from '@/crypto/normal/ratchet';
import { sealSender, sealSenderViaProvider } from '@/crypto/normal/sealed-sender';
import type { SessionState } from '@/crypto/normal/session-store/session-store';
import {
  encodeInnerEnvelope,
  type InnerEnvelope,
  type OneToOnePayload,
} from '@/crypto/normal/wire';
import {
  X3dhError,
  x3dhRespond,
  x3dhRespondViaProvider,
  type PreKeyBundle,
} from '@/crypto/normal/x3dh';

/** X3DH 상수 · x3dh.ts 와 · 반드시 · 동일. */
const X3DH_HKDF_INFO = 'binu-e2ee-x3dh-v1';
const X25519_PUB_DOMAIN_TAG = 0x05;
const IKM_PREFIX_LEN = 32;
const IKM_PREFIX_BYTE = 0xff;
const KEY_LEN = 32;
const SK_LEN = 32;
const AD_LEN = 64;

/** signed_prekey 서명 대상 = `0x05 || signed_prekey_pub` (x3dh.ts 와 일치). */
function signedPrekeySigningInput(signedPrekeyPub: Uint8Array): Uint8Array {
  const out = new Uint8Array(1 + signedPrekeyPub.length);
  out[0] = X25519_PUB_DOMAIN_TAG;
  out.set(signedPrekeyPub, 1);
  return out;
}

/**
 * AD (associated data) 계약 · PROTOCOL_SPEC § 5.4 · § 6.
 *   AD = identity_pub_A(32) || identity_pub_B(32) · 64B · 방향성 있음
 *   Alice → Bob 방향은 · `alicePub || bobPub`.
 */
export function computeAssociatedData(
  aliceIdentityPub: Uint8Array,
  bobIdentityPub: Uint8Array,
): Uint8Array {
  if (aliceIdentityPub.length !== KEY_LEN || bobIdentityPub.length !== KEY_LEN) {
    throw new X3dhError('X3dhInvalidBundle', `computeAssociatedData: pub keys must be ${KEY_LEN}B`);
  }
  const ad = new Uint8Array(AD_LEN);
  ad.set(aliceIdentityPub, 0);
  ad.set(bobIdentityPub, KEY_LEN);
  return ad;
}

/**
 * ikm = 0xFF × 32 || DH1 || DH2 || DH3 [ || DH4 ] → HKDF → 32B SK.
 * x3dh.ts 의 `deriveSk` 와 · 동일 계산.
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

// ---------------------------------------------------------------------------
// Outbound (Alice · initiator)
// ---------------------------------------------------------------------------

export interface InitiateOutboundInput {
  /** Bob 의 prekey bundle (`fetchPrekeyBundle` 결과). */
  bundle: PreKeyBundle;
  /** Alice 의 identity provider (DH1 = provider.dh(spk_pub)). */
  identityProvider: IdentityKeyProvider;
  /** Alice 의 Ed25519 identity_pub · 32B (AD 계산 · 상위에서 제공). */
  identityPub: Uint8Array;
}

export interface InitiateOutboundResult {
  /** 첫 send 를 · 위한 · 초기 SessionState (Ratchet Alice · initiator). */
  session: SessionState;
  /** 첫 봉투에 · 실어 · Bob 이 · X3DH respond 시 · 소비할 · Alice EK_pub · 32B. */
  ekPub: Uint8Array;
  /** 사용한 · one_time_prekey_id · Bob 이 · 재고에서 pop · null 이면 · 재고 소진 (DH4 생략). */
  usedOneTimePrekeyId: number | null;
  /** AD · 64B (Alice → Bob 방향 · Ratchet 세션에 · 그대로 · 재사용). */
  associatedData: Uint8Array;
}

/**
 * Alice · X3DH init + Ratchet initiator.
 *
 * 절차 (PROTOCOL_SPEC § 5.2):
 *   1. bundle.signed_prekey_signature 검증 (Ed25519 · fail-closed).
 *   2. ephemeral X25519 keypair (EK) 생성.
 *   3. DH1 = provider.dh(bundle.signedPrekeyPub) · Ed25519 → X25519 변환 · 하드웨어 봉인 유지.
 *   4. DH2 = x25519(EK.priv, ed25519PubToX25519(bundle.identityPub))
 *   5. DH3 = x25519(EK.priv, bundle.signedPrekeyPub)
 *   6. DH4 = x25519(EK.priv, bundle.oneTimePrekeyPub) · 재고 있을 때만.
 *   7. SK = HKDF(0xFF×32 || DH1 || DH2 || DH3 [ || DH4 ], ZERO_SALT_32, "binu-e2ee-x3dh-v1", 32).
 *   8. ratchetInitInitiator({ sk: SK, bobSignedPrekeyPub, associatedData }).
 *   9. zeroize · 중간 DH · EK.priv (public 만 · 반환).
 */
export async function initiateOutboundSession(
  input: InitiateOutboundInput,
): Promise<InitiateOutboundResult> {
  const { bundle, identityProvider, identityPub } = input;

  // Step 0 · Alice / Bob identity_pub 형태 검증 (bundle 자체는 x3dh.ts assertBundleShape 와 등가로 재사용).
  if (bundle.identityPub.length !== KEY_LEN) {
    throw new X3dhError(
      'X3dhInvalidBundle',
      `initiateOutboundSession: bundle.identityPub must be ${KEY_LEN}B, got ${bundle.identityPub.length}`,
    );
  }
  if (identityPub.length !== KEY_LEN) {
    throw new X3dhError(
      'X3dhInvalidBundle',
      `initiateOutboundSession: identityPub must be ${KEY_LEN}B, got ${identityPub.length}`,
    );
  }
  if (bundle.signedPrekeyPub.length !== KEY_LEN) {
    throw new X3dhError(
      'X3dhInvalidBundle',
      `initiateOutboundSession: signedPrekeyPub must be ${KEY_LEN}B`,
    );
  }
  if (bundle.signedPrekeySignature.length !== 64) {
    throw new X3dhError(
      'X3dhInvalidBundle',
      `initiateOutboundSession: signedPrekeySignature must be 64B`,
    );
  }
  const hasOtpKey = bundle.oneTimePrekeyPub !== null;
  const hasOtpId = bundle.oneTimePrekeyId !== null;
  if (hasOtpKey !== hasOtpId) {
    throw new X3dhError(
      'X3dhInvalidBundle',
      'initiateOutboundSession: oneTimePrekeyPub and oneTimePrekeyId must both be present or both null',
    );
  }
  if (bundle.oneTimePrekeyPub !== null && bundle.oneTimePrekeyPub.length !== KEY_LEN) {
    throw new X3dhError(
      'X3dhInvalidBundle',
      `initiateOutboundSession: oneTimePrekeyPub must be ${KEY_LEN}B`,
    );
  }

  // Step 1 · signed_prekey 서명 검증 (fail-closed).
  const sigInput = signedPrekeySigningInput(bundle.signedPrekeyPub);
  const sigOk = ed25519Verify(bundle.identityPub, sigInput, bundle.signedPrekeySignature);
  if (!sigOk) {
    throw new X3dhError('X3dhSignatureInvalid', 'signed_prekey_signature verification failed');
  }

  // Step 2 · ephemeral X25519 EK 생성.
  const ek = x25519GenerateKeyPair();

  // Step 3 · DH1 · provider.dh (하드웨어 · 봉인 유지).
  const dh1 = await identityProvider.dh(bundle.signedPrekeyPub);
  // Step 4-6 · Ed25519 identity_pub → X25519 변환 후 · DH2/3/4 (모두 · ephemeral EK.priv 만 사용).
  const bobIdentityPubX = ed25519PubToX25519(bundle.identityPub);
  const dh2 = x25519Dh(ek.priv, bobIdentityPubX);
  const dh3 = x25519Dh(ek.priv, bundle.signedPrekeyPub);
  const dh4 = bundle.oneTimePrekeyPub !== null ? x25519Dh(ek.priv, bundle.oneTimePrekeyPub) : null;

  // Step 7 · SK 도출.
  const sk = deriveSk(dh1, dh2, dh3, dh4);

  // Step 8 · Ratchet initiator · SK + bob spk_pub + AD.
  const associatedData = computeAssociatedData(identityPub, bundle.identityPub);
  const session = ratchetInitInitiator({
    sk,
    bobSignedPrekeyPub: bundle.signedPrekeyPub,
    associatedData,
  });

  // Step 9 · zeroize (public 은 caller 소유).
  zeroize(dh1, dh2, dh3, bobIdentityPubX, ek.priv, sk);
  if (dh4 !== null) {
    zeroize(dh4);
  }

  return {
    session,
    ekPub: ek.pub,
    usedOneTimePrekeyId: bundle.oneTimePrekeyId,
    associatedData,
  };
}

// ---------------------------------------------------------------------------
// Inbound (Bob · responder)
// ---------------------------------------------------------------------------

/**
 * Common shape for `respondInboundSession` — the caller supplies **either**
 * `bobIdentityPriv` (Jest / golden tests · raw priv path) **or**
 * `bobIdentityProvider` (production · Keystore-safe · priv never in JS). The
 * SK derivation is identical either way.
 */
interface RespondInboundInputCommon {
  /** Alice EK_pub · 첫 봉투에서 · 뽑음 · 32B. */
  ekPub: Uint8Array;
  /** Alice identity_pub · sender cert 에서 · 뽑음 · 32B (Ed25519). */
  senderIdentityPub: Uint8Array;
  /** 봉투에서 · 뽑은 · one_time_prekey_id · null 이면 · Alice 가 · DH4 없이 · 보냄. */
  usedOneTimePrekeyId: number | null;
  /** Bob 자기 identity_pub · 32B Ed25519 · AD 계산 · caller 소유. */
  bobIdentityPub: Uint8Array;
  /** Bob 자기 signed_prekey_priv · 32B X25519 · caller 소유. */
  bobSignedPrekeyPriv: Uint8Array;
  /** Bob 자기 signed_prekey_pub · 32B X25519 · Ratchet init 에 필요. */
  bobSignedPrekeyPub: Uint8Array;
  /**
   * Bob 자기 one_time_prekey (있으면 · id 로 · prekeyStore.popOneTimePrekey 로 pop).
   * usedOneTimePrekeyId 가 · null 이면 · 이 값도 · null 이어야 함.
   * 사용 후 · caller 가 · zeroize.
   */
  bobOneTimePrekeyPriv: Uint8Array | null;
}

export type RespondInboundInput = RespondInboundInputCommon &
  (
    | {
        /** Legacy raw-priv path · Jest · golden tests only. */
        bobIdentityPriv: Uint8Array;
        bobIdentityProvider?: never;
      }
    | {
        /** Production · Keystore-safe. `provider.dh(ek_pub)` supplies DH2. */
        bobIdentityProvider: IdentityKeyProvider;
        bobIdentityPriv?: never;
      }
  );

export interface RespondInboundResult {
  /** 첫 recv 완료 후 · Ratchet 세션 · Bob 측 · 초기 상태. */
  session: SessionState;
  /** AD · 64B (Alice → Bob 방향 · Ratchet 세션에 · 그대로 · 재사용). */
  associatedData: Uint8Array;
}

/**
 * Bob · X3DH respond + Ratchet responder.
 *
 * 절차 (PROTOCOL_SPEC § 5.3):
 *   1. `x3dhRespond` / `x3dhRespondViaProvider` 로 · SK 재계산 (대칭 · Alice 와 · 같은 SK).
 *   2. AD = identity_pub_A(alice) || identity_pub_B(bob).
 *   3. `ratchetInitResponder({ sk, bobSignedPrekeyPriv, bobSignedPrekeyPub, associatedData })`.
 *   4. SK · zeroize (Ratchet 이 · 이미 · root_key 로 · 복사 함).
 *
 * 두 경로 모두 · KDF chain 은 · 완전 동일 (`x3dhRespond` 와 · `x3dhRespondViaProvider`
 * 는 · DH2 를 · 얻는 위치만 · 다름 — · 나머지 산술은 · 같음).
 */
export async function respondInboundSession(
  input: RespondInboundInput,
): Promise<RespondInboundResult> {
  let sk: Uint8Array;
  if (input.bobIdentityProvider !== undefined) {
    // Keystore-safe · production 기본 경로.
    const provider = input.bobIdentityProvider;
    sk = await x3dhRespondViaProvider({
      ekPub: input.ekPub,
      senderIdentityPub: input.senderIdentityPub,
      usedOneTimePrekeyId: input.usedOneTimePrekeyId,
      bobIdentityDh: (peerPub) => provider.dh(peerPub),
      bobIdentityPub: input.bobIdentityPub,
      bobSignedPrekeyPriv: input.bobSignedPrekeyPriv,
      bobOneTimePrekeyPriv: input.bobOneTimePrekeyPriv,
    });
  } else {
    // Legacy raw-priv · Jest golden vectors only.
    sk = await x3dhRespond({
      ekPub: input.ekPub,
      senderIdentityPub: input.senderIdentityPub,
      usedOneTimePrekeyId: input.usedOneTimePrekeyId,
      bobIdentityPriv: input.bobIdentityPriv as Uint8Array,
      bobIdentityPub: input.bobIdentityPub,
      bobSignedPrekeyPriv: input.bobSignedPrekeyPriv,
      bobOneTimePrekeyPriv: input.bobOneTimePrekeyPriv,
    });
  }

  const associatedData = computeAssociatedData(input.senderIdentityPub, input.bobIdentityPub);
  const session = ratchetInitResponder({
    sk,
    bobSignedPrekeyPriv: input.bobSignedPrekeyPriv,
    bobSignedPrekeyPub: input.bobSignedPrekeyPub,
    associatedData,
  });

  zeroize(sk);
  return { session, associatedData };
}

/**
 * PrekeyStore 에서 used one_time_prekey 원자적 pop.
 *   - id 가 null 이면 Alice 가 DH4 없이 보냈으므로 null 반환.
 *   - id 가 있으나 재고에 없으면 null (이미 사용 또는 저장 안 됨) — 상위에서 fail-closed 결정.
 *   - 반환 priv 32B caller 소유 사용 후 caller 가 zeroize.
 *
 * 동시 pop 코얼레싱: 같은 SKDM 프레임을 1:1 subscription 과 그룹 subscription 이
 * 같은 소켓에서 병렬 처리하며 각자 X3DH respond 를 수행한다. 두 handler 가 동시에
 * 같은 otpId 로 popOneTimePrekey 를 호출하면 SQLite 트랜잭션은 첫 호출만 실제
 * pop, 두 번째는 null → "OTP consumed" fail-closed → SKDM install 실패 → 그룹
 * 메시지 UnknownGroup 무한 재시도. 아래 코얼레싱은 짧은 창 안의 같은 (store,id)
 * 호출들에게 priv 의 사본을 나눠주어 두 handler 모두 X3DH 를 완성할 수 있게
 * 한다. 각 caller 는 사본을 독립 zeroize · 원본 캐시는 창 만료 시 zeroize.
 *
 * 캐시 키가 (prekeyStore 인스턴스, otpId) 인 이유: 테스트 격리를 위해서다. 모듈
 * 전역 Map<id, ...> 하나로 두면 각 테스트가 같은 otpId 를 재사용할 때 (예: 501)
 * 이전 테스트의 priv 가 다음 테스트에 새어 들어와 wrong X3DH 를 유발한다. WeakMap
 * 은 store 인스턴스가 GC 되면 관련 entry 도 자동 해제.
 *
 * 근본 아키텍처 fix (단일 dispatcher) 는 별도 태스크로 추적.
 */
interface InflightPop {
  priv: Uint8Array | null;
}
const POP_COALESCE_WINDOW_MS = 30_000;
const inflightPopsByStore = new WeakMap<PrekeyStore, Map<number, Promise<InflightPop>>>();

export async function popOneTimePrekeyForRespond(
  prekeyStore: PrekeyStore,
  id: number | null,
): Promise<Uint8Array | null> {
  if (id === null) return null;

  let storeMap = inflightPopsByStore.get(prekeyStore);
  if (storeMap === undefined) {
    storeMap = new Map();
    inflightPopsByStore.set(prekeyStore, storeMap);
  }

  let inflight = storeMap.get(id);
  if (inflight === undefined) {
    inflight = (async (): Promise<InflightPop> => {
      const record = await prekeyStore.popOneTimePrekey(id);
      return { priv: record === null ? null : record.privateKey };
    })();
    storeMap.set(id, inflight);
    // 창 만료 시 캐시 evict + 원본 priv zeroize (남은 raw material 흔적 제거).
    // Node 환경 (Jest) 에서는 setTimeout 반환값이 Timeout 객체 · unref 로 이벤트
    // 루프 유지 방지. RN JS 엔진에서는 setTimeout 이 number 를 반환하므로 unref
    // 메서드는 존재하지 않음 · optional chain 으로 안전 처리.
    const storeMapRef = storeMap;
    void inflight.then((entry) => {
      const handle = setTimeout(() => {
        storeMapRef.delete(id);
        if (entry.priv !== null) zeroize(entry.priv);
      }, POP_COALESCE_WINDOW_MS);
      (handle as unknown as { unref?: () => void }).unref?.();
    });
  }

  const entry = await inflight;
  if (entry.priv === null) return null;
  // 사본 반환 · 각 caller 가 독립 zeroize · 원본은 창 만료 시 evict-zeroize.
  return new Uint8Array(entry.priv);
}

// ---------------------------------------------------------------------------
// First-envelope encoder · X3DH boot metadata embedded in InnerEnvelope
// ---------------------------------------------------------------------------

/**
 * SignalEnvelopeCodec 은 · Phase 1 에서 · ekPub · oneTimePrekeyId 를 · InnerEnvelope 에 · 실지 않는다
 * (파일 헤더 · X3DH bootstrap 은 별도 채널). 첫 봉투에는 · Bob 이 · X3DH respond 를 · 수행하기 위해
 * · Alice EK_pub 와 · one_time_prekey_id 가 · 반드시 · 필요하다. 이 helper 는 · 첫 봉투를 · 직접
 * 조립 · 이후 봉투들은 · SignalEnvelopeCodec 이 · 그대로 처리 (ekPub 없이).
 *
 * 절차:
 *   1. ratchetSend(session, plaintext) → { envelope, sessionNext }
 *   2. InnerEnvelope.oneToOne = { ekPub, oneTimePrekeyId?, dhPub, previousCounter, messageNumber, ciphertext }
 *   3. encodeInnerEnvelope → innerBytes
 *   4. sealSender({ recipientId, recipientIdentityPub, senderId, senderIdentityPub, senderIdentityPriv,
 *                    innerEnvelopeBytes, timestamp, messageId }) → wire
 *
 * 반환된 · sessionNext 를 · caller 가 · sessionStore 에 · 저장.
 */
/**
 * `encodeFirstEnvelope` input — the caller supplies **either** raw
 * `senderIdentityPriv` (Jest / golden tests) **or** `senderIdentityProvider`
 * (production · Keystore-safe · sign() only). Every other field is identical.
 */
interface EncodeFirstEnvelopeInputCommon {
  session: SessionState;
  plaintext: Uint8Array;
  ekPub: Uint8Array;
  usedOneTimePrekeyId: number | null;
  senderId: string;
  senderIdentityPub: Uint8Array;
  recipientId: string;
  recipientIdentityPub: Uint8Array;
  timestamp: number;
  /** 16B UUID · caller 가 · 제공 · 미제공 시 · random. */
  messageId?: Uint8Array;
  deliveryToken?: Uint8Array;
}

export type EncodeFirstEnvelopeInput = EncodeFirstEnvelopeInputCommon &
  (
    | {
        senderIdentityPriv: Uint8Array;
        senderIdentityProvider?: never;
      }
    | {
        senderIdentityProvider: IdentityKeyProvider;
        senderIdentityPriv?: never;
      }
  );

export interface EncodeFirstEnvelopeResult {
  wire: Uint8Array;
  sessionNext: SessionState;
  messageId: Uint8Array;
}

/**
 * 첫 봉투를 · 직접 · 조립. `SignalEnvelopeCodec` 을 · 우회 · InnerEnvelope 에 · X3DH boot metadata 포함.
 *
 * Signature path:
 *   • provider 경로 = `provider.sign(cert_body)` → Keystore stays with the priv.
 *   • legacy priv 경로 = 원본 `sealSender` — Jest 골든 벡터 · 하위호환.
 */
export async function encodeFirstEnvelope(
  input: EncodeFirstEnvelopeInput,
): Promise<EncodeFirstEnvelopeResult> {
  const sendResult = await ratchetSend(input.session, input.plaintext);
  const oneToOne: OneToOnePayload = {
    ekPub: input.ekPub,
    dhPub: sendResult.envelope.header.dhPub,
    previousCounter: sendResult.envelope.header.previousCounter,
    messageNumber: sendResult.envelope.header.messageNumber,
    ciphertext: sendResult.envelope.ciphertext,
  };
  if (input.usedOneTimePrekeyId !== null) {
    oneToOne.oneTimePrekeyId = input.usedOneTimePrekeyId;
  }
  const inner: InnerEnvelope = { oneToOne };
  const innerBytes = encodeInnerEnvelope(inner);
  const messageId = input.messageId ?? randomBytes(16);

  let wire: Uint8Array;
  if (input.senderIdentityProvider !== undefined) {
    const provider = input.senderIdentityProvider;
    wire = await sealSenderViaProvider({
      recipientId: input.recipientId,
      recipientIdentityPub: input.recipientIdentityPub,
      senderId: input.senderId,
      senderIdentityPub: input.senderIdentityPub,
      senderSign: (msg) => provider.sign(msg),
      innerEnvelopeBytes: innerBytes,
      timestamp: input.timestamp,
      messageId,
      ...(input.deliveryToken !== undefined && { deliveryToken: input.deliveryToken }),
    });
  } else {
    wire = sealSender({
      recipientId: input.recipientId,
      recipientIdentityPub: input.recipientIdentityPub,
      senderId: input.senderId,
      senderIdentityPub: input.senderIdentityPub,
      senderIdentityPriv: input.senderIdentityPriv as Uint8Array,
      innerEnvelopeBytes: innerBytes,
      timestamp: input.timestamp,
      messageId,
      ...(input.deliveryToken !== undefined && { deliveryToken: input.deliveryToken }),
    });
  }
  return { wire, sessionNext: sendResult.sessionNext, messageId };
}
