/**
 * Double Ratchet · 1:1 메시지 (PROTOCOL_SPEC § 6)
 *
 * Signal Double Ratchet 이식 · @noble primitive · BINU domain-separated HKDF info.
 *
 * 절차 요약:
 *   - Send (§6.2):
 *       message_key = HKDF(chain_key, ZERO_SALT, "binu-e2ee-msg-v1", 32)
 *       chain_key   = HKDF(chain_key, ZERO_SALT, "binu-e2ee-next-v1", 32)
 *       ciphertext  = AES-256-GCM(msg_key, nonce=0×12, padded_plaintext,
 *                                  aad = AD || serialize(header))
 *   - Recv (§6.3):
 *       skipped_key 우선 · 없으면 · header.dh_pub 다르면 DH ratchet step
 *       현재 recv chain 안에서 header.message_number 까지 skip · store skipped
 *       message_key 파생 · 복호 · unpadding (fail-closed)
 *
 * DH ratchet · 두 단계 HKDF (§6.3):
 *   (new_root, new_chain_key) = HKDF(
 *      ikm  = DH(shared_secret, 32B),
 *      salt = prev_root_key (32B),
 *      info = "binu-e2ee-root-v1",
 *      len  = 64) → split(32, 32)
 *
 * Header serialization (deterministic · AD 결합):
 *   dhPub(32B) || previousCounter(uint32 big-endian, 4B) || messageNumber(uint32 be, 4B)
 *   = 40 bytes
 *
 * Skipped keys 규율 (§6.4):
 *   - Key: base64(dhPub) + ":" + messageNumber
 *   - LRU cap: 1000 keys (Map insertion order · 초과 시 oldest 축출)
 *   - TTL: 7일 · SessionStore 계층에서 timestamp 관리 · 여기서는 cap 만 강제
 *
 * Fail-closed:
 *   - AEAD tag verify fail → DecryptFail
 *   - 잘못된 상태 (state corruption) → SessionCorrupt
 *   - Padding 잘못 → padding.ts 가 InvalidPadding throw · propagate
 *
 * Immutable session pattern:
 *   - 입력 session 은 절대 mutate 안 함
 *   - Return sessionNext · 파생 키들은 fresh Uint8Array (retry 안전)
 *   - skippedMessageKeys Map · 값 버퍼까지 복사하여 실패/소비 시 입력 상태를 보존
 *
 * Zeroize:
 *   - message_key · 사용 직후 fill(0)
 *   - 중간 DH · KDF 산출물 · fill(0)
 *   - 폐기된 chain_key · fill(0) (KDF forward 후 old chain_key 참조 안 됨)
 */

import type { SessionState } from '../session-store/session-store';
import { zeroizeSessionState } from '../session-store/serialization';
import {
  ZERO_SALT_32,
  aeadDecrypt,
  aeadEncrypt,
  hkdfSha256,
  x25519Dh,
  x25519GenerateKeyPair,
  zeroize,
} from '../primitives';
import { padPlaintext, unpadPlaintext } from '../padding/padding';

// ────────────────────────────────────────────────────────────────
// Constants · PROTOCOL_SPEC §6 · §2.3
// ────────────────────────────────────────────────────────────────

const INFO_MSG = 'binu-e2ee-msg-v1';
const INFO_NEXT = 'binu-e2ee-next-v1';
const INFO_ROOT = 'binu-e2ee-root-v1';

const NONCE_LEN = 12;
const KEY_LEN = 32;
const DH_PUB_LEN = 32;
const HEADER_LEN = 40;

const SKIPPED_MAX = 1000;

/**
 * 한 프레임이 요구할 수 있는 최대 skip 횟수 (Signal Double Ratchet spec § 2.6
 * `MAX_SKIP`). 초과하면 즉시 거부한다.
 *
 * 왜 필요한가 — 이 상한이 없으면 **봉투 한 통으로 앱을 영구 정지**시킬 수 있다.
 * wire 의 message_number 는 uint32 라 최대 42억이 올 수 있고, skipRecvChain 은
 * 그 값까지 매 회 HKDF 를 2번 돌린다. RN 은 JS 단일 스레드라 그동안 UI 와 다른
 * 모든 수신이 멈추고, 실패하지 않았으니 ACK 도 안 나가 서버가 같은 프레임을
 * 계속 재전송한다 (재부팅해도 반복). 더 나쁜 것은 이 skip 이 **AEAD 복호 이전**
 * 이라 헤더가 인증되기 전에 실행된다는 점이다 — ciphertext 가 쓰레기여도 발생한다.
 *
 * 값 선택 — SKIPPED_MAX(보관 상한) 와는 **다른 축**이다. 보관 상한을 넘겨
 * 건너뛰어도 "가장 최근 메시지를 여는 것" 자체는 정상 동작이어야 한다 (상대가
 * 답장 없이 많이 보낸 뒤 내가 최신만 받는 흐름 · golden 테스트가 1499 skip 으로
 * 이를 고정한다). 그래서 상한은 그보다 넉넉한 5000 으로 두고, 막으려는 것은
 * 42억 같은 극단값이다. 5000 이면 최악에도 HKDF 1만 회(수십 ms)라 UI 가 멈추지
 * 않는다. 초과 시 그 프레임만 DecryptFail 로 버려지고 세션은 오염되지 않는다
 * (sessionNext 는 복호 성공 경로에서만 저장된다).
 */
const MAX_SKIP_PER_FRAME = 5000;

// ────────────────────────────────────────────────────────────────
// Types · Interface Contract
// ────────────────────────────────────────────────────────────────

export interface Header {
  /** 32B X25519 · 발송자 최신 ratchet public key */
  dhPub: Uint8Array;
  /** 이전 send chain 길이 · DH ratchet 시 상대가 skip 폭 판정 */
  previousCounter: number;
  /** 현 chain 안 순번 (0-based) */
  messageNumber: number;
}

export interface EncodedMessage {
  header: Header;
  /** AEAD output · 뒤에 16B GCM tag 포함 */
  ciphertext: Uint8Array;
}

export interface SendResult {
  envelope: EncodedMessage;
  sessionNext: SessionState;
}

export interface RecvResult {
  plaintext: Uint8Array;
  sessionNext: SessionState;
}

export interface RatchetInitInitiator {
  /** 32B · X3DH 산 SK */
  sk: Uint8Array;
  /** 32B · Bob signed_prekey_pub (Alice 초기 recv_chain 은 없음 · send DH 대상만) */
  bobSignedPrekeyPub: Uint8Array;
  /** 64B · identity_pub_A || identity_pub_B */
  associatedData: Uint8Array;
}

export interface RatchetInitResponder {
  /** 32B · X3DH 산 SK */
  sk: Uint8Array;
  /** 32B · Bob 자기 signed_prekey_priv */
  bobSignedPrekeyPriv: Uint8Array;
  /** 32B · Bob 자기 signed_prekey_pub */
  bobSignedPrekeyPub: Uint8Array;
  /** 64B · identity_pub_A || identity_pub_B */
  associatedData: Uint8Array;
}

// ────────────────────────────────────────────────────────────────
// Errors · fail-closed
// ────────────────────────────────────────────────────────────────

export class RatchetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RatchetError';
  }
}

export class DecryptFail extends RatchetError {
  constructor(message = 'DecryptFail: AEAD tag verify failed') {
    super(message);
    this.name = 'DecryptFail';
  }
}

export class SessionCorrupt extends RatchetError {
  constructor(message = 'SessionCorrupt: invalid session state') {
    super(message);
    this.name = 'SessionCorrupt';
  }
}

// ────────────────────────────────────────────────────────────────
// Helpers
// ────────────────────────────────────────────────────────────────

/**
 * Deterministic header serialization for AD binding.
 *
 * Layout:
 *   dhPub (32B) || previousCounter (uint32 big-endian) || messageNumber (uint32 be)
 *   = 40 bytes total.
 *
 * Big-endian는 wire byte order 관례 · Signal 규격에 명시 안 됨 · BINU 자체 결정 · 문서화.
 */
function serializeHeader(header: Header): Uint8Array {
  if (header.dhPub.length !== DH_PUB_LEN) {
    throw new SessionCorrupt(
      `serializeHeader: dhPub must be ${DH_PUB_LEN}B, got ${header.dhPub.length}`,
    );
  }
  if (!Number.isInteger(header.previousCounter) || header.previousCounter < 0) {
    throw new SessionCorrupt(`serializeHeader: previousCounter must be non-negative integer`);
  }
  if (!Number.isInteger(header.messageNumber) || header.messageNumber < 0) {
    throw new SessionCorrupt(`serializeHeader: messageNumber must be non-negative integer`);
  }

  const out = new Uint8Array(HEADER_LEN);
  out.set(header.dhPub, 0);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  view.setUint32(32, header.previousCounter, false); // big-endian
  view.setUint32(36, header.messageNumber, false);
  return out;
}

/** AD_full = session.associatedData || serialize(header) */
function buildAad(associatedData: Uint8Array, header: Header): Uint8Array {
  const headerBytes = serializeHeader(header);
  const aad = new Uint8Array(associatedData.length + headerBytes.length);
  aad.set(associatedData, 0);
  aad.set(headerBytes, associatedData.length);
  return aad;
}

function skippedKeyId(dhPub: Uint8Array, messageNumber: number): string {
  // base64 · Node/RN 공용 fallback (jest-expo · Buffer 사용 가능)
  const b64 = uint8ArrayToBase64(dhPub);
  return `${b64}:${messageNumber}`;
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  // Node · React Native 공용 · Buffer 우선 · fallback btoa
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i] as number);
  }
  // eslint-disable-next-line no-undef
  return btoa(binary);
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function copyBytes(src: Uint8Array): Uint8Array {
  const out = new Uint8Array(src.length);
  out.set(src);
  return out;
}

/**
 * Enforce LRU cap on skipped keys map (§6.4).
 * Map iteration order = insertion order (JS spec) · oldest first.
 * Cap 초과 시 · oldest entry 삭제 (zeroize 후).
 */
function enforceSkippedCap(map: Map<string, Uint8Array>): void {
  while (map.size > SKIPPED_MAX) {
    const first = map.keys().next();
    if (first.done) return;
    const oldestKey = first.value;
    const oldestVal = map.get(oldestKey);
    if (oldestVal) {
      zeroize(oldestVal);
    }
    map.delete(oldestKey);
  }
}

/**
 * Deep-clone SessionState for immutable update.
 * Failure cleanup, eviction and skipped-key consumption must never wipe caller-owned buffers.
 */
function cloneSession(session: SessionState): SessionState {
  return {
    rootKey: copyBytes(session.rootKey),
    sendChain: {
      dhPriv: copyBytes(session.sendChain.dhPriv),
      dhPub: copyBytes(session.sendChain.dhPub),
      chainKey: copyBytes(session.sendChain.chainKey),
      messageNumber: session.sendChain.messageNumber,
    },
    recvChain: session.recvChain
      ? {
          dhPub: copyBytes(session.recvChain.dhPub),
          chainKey: copyBytes(session.recvChain.chainKey),
          messageNumber: session.recvChain.messageNumber,
        }
      : null,
    skippedMessageKeys: new Map(
      [...session.skippedMessageKeys].map(([id, key]) => [id, copyBytes(key)]),
    ),
    previousCounter: session.previousCounter,
    associatedData: copyBytes(session.associatedData),
    // 받은 프레임을 열어도 표시는 남아야 한다 — 다음 발신이 X3DH 로 나갈 때까지 유효하다.
    ...(session.reinitOnNextSend === true && { reinitOnNextSend: true }),
  };
}

/**
 * chain_key · KDF forward (§6.2 step 6 · §6.3 step 4/5)
 *   next = HKDF(chain_key, ZERO_SALT, "binu-e2ee-next-v1", 32)
 */
function advanceChainKey(chainKey: Uint8Array): Uint8Array {
  return hkdfSha256(chainKey, ZERO_SALT_32, INFO_NEXT, KEY_LEN);
}

/**
 * message_key = HKDF(chain_key, ZERO_SALT, "binu-e2ee-msg-v1", 32)
 */
function deriveMessageKey(chainKey: Uint8Array): Uint8Array {
  return hkdfSha256(chainKey, ZERO_SALT_32, INFO_MSG, KEY_LEN);
}

/**
 * DH ratchet KDF (§6.3):
 *   (new_root, new_chain_key) = HKDF(ikm=DH, salt=prev_root, "binu-e2ee-root-v1", 64).split(32)
 */
function dhKdf(
  dh: Uint8Array,
  prevRoot: Uint8Array,
): { newRoot: Uint8Array; newChain: Uint8Array } {
  const out = hkdfSha256(dh, prevRoot, INFO_ROOT, 64);
  const newRoot = out.slice(0, KEY_LEN);
  const newChain = out.slice(KEY_LEN, 2 * KEY_LEN);
  zeroize(out);
  return { newRoot, newChain };
}

// ────────────────────────────────────────────────────────────────
// Session init · X3DH 이후 (§5.2 step 6 · §6.1)
// ────────────────────────────────────────────────────────────────

/**
 * Alice (initiator) 초기 세션.
 *   - X3DH 산 SK 로 root_key · 최초 send_chain_key 파생
 *   - Alice 는 · Bob signed_prekey_pub 을 · 첫 send DH 대상으로 사용
 *     (첫 send 시 · Alice 의 dh_pub 이 Bob 에게 노출 · Bob 은 recv 하며 DH ratchet)
 *   - recv_chain = null (아직 Bob 답장 없음)
 *   - previousCounter = 0
 *
 * DH 스킴 (Signal 관례):
 *   dh_priv_A_0 = random
 *   DH = x25519(dh_priv_A_0, bob_signed_prekey_pub)
 *   (root, chain) = HKDF(DH, sk_root_from_x3dh, "binu-e2ee-root-v1", 64)
 *
 * 여기서 · SK 를 · root 로 세팅 · 그 다음 · 첫 DH ratchet step 을 · init 안에서 · 실행.
 * (Signal libsignal 동일 · initiator 는 send chain 에 · 첫 DH 결과 · 반영)
 */
export function ratchetInitInitiator(input: RatchetInitInitiator): SessionState {
  if (input.sk.length !== KEY_LEN) {
    throw new SessionCorrupt(`ratchetInitInitiator: sk must be ${KEY_LEN}B`);
  }
  if (input.bobSignedPrekeyPub.length !== DH_PUB_LEN) {
    throw new SessionCorrupt(`ratchetInitInitiator: bobSignedPrekeyPub must be ${DH_PUB_LEN}B`);
  }
  if (input.associatedData.length !== 64) {
    throw new SessionCorrupt(
      `ratchetInitInitiator: associatedData must be 64B (id_pub_A || id_pub_B)`,
    );
  }

  // Alice 새 ratchet keypair · 첫 send DH 재료
  const kp = x25519GenerateKeyPair();
  const dh = x25519Dh(kp.priv, input.bobSignedPrekeyPub);
  const { newRoot, newChain } = dhKdf(dh, input.sk);
  zeroize(dh);

  const session: SessionState = {
    rootKey: newRoot,
    sendChain: {
      dhPriv: kp.priv,
      dhPub: kp.pub,
      chainKey: newChain,
      messageNumber: 0,
    },
    recvChain: null,
    skippedMessageKeys: new Map(),
    previousCounter: 0,
    associatedData: copyBytes(input.associatedData),
  };
  return session;
}

/**
 * Bob (responder) 초기 세션.
 *   - SK → root_key (KDF 없이 · 첫 recv 시 · Alice dh_pub 감지 · DH ratchet 발생)
 *   - send_chain: Bob 자기 signed_prekey_priv/pub 을 · 초기 send keypair 로 재활용
 *     chain_key 는 미정 (첫 recv 시 · Alice dh_pub 와 DH ratchet · Bob 은 새 keypair 발행 · 새 send chain 시작)
 *   - Bob 이 · Alice 의 첫 메시지 수신 시 · recv 로직 안에서 · 자동 DH ratchet · send chain 생성
 *
 * 초기 chain_key 는 · 사용 안 됨 · 그러나 · undefined 방지 · zero 32B 로 채움.
 * 첫 recv 후 · DH ratchet 이 · 새 send_chain 을 · 발행 · 이후 send 는 정상.
 */
export function ratchetInitResponder(input: RatchetInitResponder): SessionState {
  if (input.sk.length !== KEY_LEN) {
    throw new SessionCorrupt(`ratchetInitResponder: sk must be ${KEY_LEN}B`);
  }
  if (input.bobSignedPrekeyPriv.length !== KEY_LEN) {
    throw new SessionCorrupt(`ratchetInitResponder: bobSignedPrekeyPriv must be ${KEY_LEN}B`);
  }
  if (input.bobSignedPrekeyPub.length !== DH_PUB_LEN) {
    throw new SessionCorrupt(`ratchetInitResponder: bobSignedPrekeyPub must be ${DH_PUB_LEN}B`);
  }
  if (input.associatedData.length !== 64) {
    throw new SessionCorrupt(`ratchetInitResponder: associatedData must be 64B`);
  }

  const session: SessionState = {
    rootKey: copyBytes(input.sk),
    sendChain: {
      dhPriv: copyBytes(input.bobSignedPrekeyPriv),
      dhPub: copyBytes(input.bobSignedPrekeyPub),
      // 첫 send 전에 · 반드시 recv 하며 DH ratchet 이 · 새 chain_key 를 · 설정
      chainKey: new Uint8Array(KEY_LEN),
      messageNumber: 0,
    },
    recvChain: null,
    skippedMessageKeys: new Map(),
    previousCounter: 0,
    associatedData: copyBytes(input.associatedData),
  };
  return session;
}

// ────────────────────────────────────────────────────────────────
// Send (§6.2)
// ────────────────────────────────────────────────────────────────

export async function ratchetSend(
  session: SessionState,
  plaintext: Uint8Array,
): Promise<SendResult> {
  if (session.sendChain.chainKey.length !== KEY_LEN) {
    throw new SessionCorrupt('ratchetSend: sendChain.chainKey must be 32B');
  }

  const next = cloneSession(session);

  const header: Header = {
    dhPub: copyBytes(next.sendChain.dhPub),
    previousCounter: next.previousCounter,
    messageNumber: next.sendChain.messageNumber,
  };

  const messageKey = deriveMessageKey(next.sendChain.chainKey);
  const aad = buildAad(next.associatedData, header);
  const nonce = new Uint8Array(NONCE_LEN); // 0×12
  const padded = padPlaintext(plaintext);
  const ciphertext = aeadEncrypt(messageKey, nonce, padded, aad);

  // Chain forward · old chain_key zeroize
  const oldChain = next.sendChain.chainKey;
  next.sendChain.chainKey = advanceChainKey(oldChain);
  zeroize(oldChain);
  next.sendChain.messageNumber += 1;

  // padded 는 plaintext 사본 포함 · zeroize (호출자의 원본 plaintext 는 손대지 않음)
  zeroize(padded);
  zeroize(messageKey);

  return {
    envelope: { header, ciphertext },
    sessionNext: next,
  };
}

// ────────────────────────────────────────────────────────────────
// Recv (§6.3)
// ────────────────────────────────────────────────────────────────

/**
 * DH ratchet step (§6.3 step 3).
 * old recv chain 에서 skip 후 · 새 DH ratchet 수행 · 새 recv chain · 새 send chain 발행.
 *
 * mutate 대상 · 이미 clone 된 sessionNext.
 */
function dhRatchetStep(next: SessionState, header: Header): void {
  // 1. Skip forward on OLD recv chain up to header.previousCounter
  if (next.recvChain !== null) {
    skipRecvChain(next, header.previousCounter);
  }

  // 2. DH1 · with peer 새 dh_pub
  const dh1 = x25519Dh(next.sendChain.dhPriv, header.dhPub);
  const step1 = dhKdf(dh1, next.rootKey);
  zeroize(dh1);
  const oldRoot1 = next.rootKey;
  next.rootKey = step1.newRoot;
  zeroize(oldRoot1);

  next.recvChain = {
    dhPub: copyBytes(header.dhPub),
    chainKey: step1.newChain,
    messageNumber: 0,
  };

  // 3. 새 send keypair · DH2 · 새 send chain
  const newKp = x25519GenerateKeyPair();
  const dh2 = x25519Dh(newKp.priv, header.dhPub);
  const step2 = dhKdf(dh2, next.rootKey);
  zeroize(dh2);
  const oldRoot2 = next.rootKey;
  next.rootKey = step2.newRoot;
  zeroize(oldRoot2);

  // 이전 send chain 관련 zeroize
  zeroize(next.sendChain.dhPriv);
  zeroize(next.sendChain.chainKey);

  next.previousCounter = next.sendChain.messageNumber;
  next.sendChain = {
    dhPriv: newKp.priv,
    dhPub: newKp.pub,
    chainKey: step2.newChain,
    messageNumber: 0,
  };
}

/**
 * Skip recv chain forward until messageNumber == untilMsgNum,
 * storing each intermediate message_key into skippedMessageKeys.
 *
 * mutate 대상 · 이미 clone 된 sessionNext (recvChain non-null 전제).
 */
function skipRecvChain(next: SessionState, untilMsgNum: number): void {
  if (next.recvChain === null) return;
  if (!Number.isInteger(untilMsgNum) || untilMsgNum < 0) {
    throw new SessionCorrupt('skipRecvChain: untilMsgNum must be non-negative integer');
  }
  // MAX_SKIP 게이트 — 루프에 들어가기 **전에** 거부한다 (spec § 2.6).
  // 헤더는 아직 인증 전이므로 이 값은 전적으로 공격자 통제 하에 있다고 봐야 한다.
  const skipCount = untilMsgNum - next.recvChain.messageNumber;
  if (skipCount > MAX_SKIP_PER_FRAME) {
    throw new DecryptFail(
      `ratchetRecv: skip count ${skipCount} exceeds MAX_SKIP ${MAX_SKIP_PER_FRAME}`,
    );
  }
  // untilMsgNum 이 · 현재 messageNumber 보다 작으면 · 아무 것도 안 함 (out-of-order past · 이미 진행됨)
  while (next.recvChain.messageNumber < untilMsgNum) {
    const mk = deriveMessageKey(next.recvChain.chainKey);
    const id = skippedKeyId(next.recvChain.dhPub, next.recvChain.messageNumber);
    next.skippedMessageKeys.set(id, mk);
    enforceSkippedCap(next.skippedMessageKeys);

    const oldChain = next.recvChain.chainKey;
    next.recvChain.chainKey = advanceChainKey(oldChain);
    zeroize(oldChain);
    next.recvChain.messageNumber += 1;
  }
}

export async function ratchetRecv(
  session: SessionState,
  envelope: EncodedMessage,
): Promise<RecvResult> {
  const { header, ciphertext } = envelope;
  if (header.dhPub.length !== DH_PUB_LEN) {
    throw new SessionCorrupt('ratchetRecv: header.dhPub must be 32B');
  }

  const next = cloneSession(session);
  try {
    const nonce = new Uint8Array(NONCE_LEN);
    const aad = buildAad(next.associatedData, header);

    // 1. Try skipped keys first
    const skipId = skippedKeyId(header.dhPub, header.messageNumber);
    const skippedKey = next.skippedMessageKeys.get(skipId);
    if (skippedKey) {
      next.skippedMessageKeys.delete(skipId);
      let padded: Uint8Array | null;
      try {
        padded = aeadDecrypt(skippedKey, nonce, ciphertext, aad);
      } finally {
        zeroize(skippedKey);
      }
      if (padded === null) {
        throw new DecryptFail();
      }
      let plaintext: Uint8Array;
      try {
        plaintext = unpadPlaintext(padded);
      } finally {
        zeroize(padded);
      }
      return { plaintext, sessionNext: next };
    }

    // 2. DH ratchet if new dh_pub
    const needRatchet = next.recvChain === null || !bytesEqual(header.dhPub, next.recvChain.dhPub);
    if (needRatchet) {
      dhRatchetStep(next, header);
    }

    // 3. Skip forward on current recv chain up to header.messageNumber
    if (next.recvChain === null) {
      // 방어 · dhRatchetStep 후에는 non-null 이어야 함
      throw new SessionCorrupt('ratchetRecv: recvChain unexpectedly null');
    }
    if (header.messageNumber < next.recvChain.messageNumber) {
      // Old msg on current chain · skipped 에 없었음 · replay 또는 이미 consumed
      throw new DecryptFail(
        `DecryptFail: message ${header.messageNumber} already consumed on current chain (chain at ${next.recvChain.messageNumber})`,
      );
    }
    skipRecvChain(next, header.messageNumber);

    // 4. Derive current messageKey · advance chain
    const messageKey = deriveMessageKey(next.recvChain.chainKey);
    const oldChain = next.recvChain.chainKey;
    next.recvChain.chainKey = advanceChainKey(oldChain);
    zeroize(oldChain);
    next.recvChain.messageNumber += 1;

    // 5. Decrypt
    let padded: Uint8Array | null;
    try {
      padded = aeadDecrypt(messageKey, nonce, ciphertext, aad);
    } finally {
      zeroize(messageKey);
    }
    if (padded === null) {
      throw new DecryptFail();
    }
    let plaintext: Uint8Array;
    try {
      plaintext = unpadPlaintext(padded);
    } finally {
      zeroize(padded);
    }

    return { plaintext, sessionNext: next };
  } catch (error) {
    // Failed authentication/skip/padding cannot leave an abandoned cloned ratchet in RAM.
    zeroizeSessionState(next);
    throw error;
  }
}
