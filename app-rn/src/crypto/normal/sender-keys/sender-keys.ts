/**
 * Sender Keys · 그룹 메시지 (PROTOCOL_SPEC § 7)
 *
 * Signal Sender Keys 이식 · @noble primitive · BINU domain-separated HKDF info.
 *
 * 절차 요약:
 *   - Send (§7.3):
 *       message_key = HKDF(chain_key, ZERO_SALT_32, "binu-e2ee-group-msg-v1", 32)
 *       chain_key   = HKDF(chain_key, ZERO_SALT_32, "binu-e2ee-group-chain-v1", 32)
 *       AD = utf8(groupId) || utf8(senderId) || uint32_be(messageNumber)
 *       ciphertext  = AES-256-GCM(msg_key, nonce=0x00×12, padded_plaintext, aad=AD)
 *       signature   = Ed25519_sign(signing_priv, serialize(header) || ciphertext)
 *
 *   - Recv (§7.4):
 *       otherChains.get(senderId) 없으면 → UnknownSender (fail-closed)
 *       Ed25519 verify · fail → SignatureInvalid
 *       messageNumber < chain.messageNumber → Replay
 *       chain.messageNumber < header.messageNumber → skip forward (KDF만 진행 · 저장 X)
 *       message_key 파생 · 복호 · unpadding (fail-closed)
 *
 * Header serialization (deterministic · AD binding용):
 *   Layout: utf8(groupId) || 0x00 || utf8(senderId) || 0x00 || uint32_be(messageNumber)
 *   NUL terminator 로 · groupId / senderId 경계 명확 분리 · length prefix 대안 대비 단순.
 *   groupId / senderId 내부에 NUL(0x00) 포함 금지 (validate).
 *
 * AD (§7.3 spec):
 *   AD = utf8(groupId) || utf8(senderId) || uint32_be(messageNumber)
 *   (spec 원문 · header serialize 와 다른 형태 · spec 명시 그대로 사용)
 *
 * Skipped keys 정책 (§7.4):
 *   FROZEN SenderChainState 는 · per-member skipped_map 필드 · 없음.
 *   따라서 · 옵션 1 (skip forward · 저장 X) 채택.
 *   Out-of-order 그룹 메시지 · 뒤에 온 · 이미 skip 된 messageNumber · Replay 로 실패.
 *   상한 (LRU cap 1000) · 이 실장에선 · 저장하지 않으므로 · 방어적으로 · skip 폭 상한만 강제.
 *
 * Fail-closed:
 *   - Unknown sender → UnknownSender
 *   - Signature invalid → SignatureInvalid
 *   - Replay (messageNumber 과거) → Replay
 *   - AEAD tag verify fail → DecryptFail
 *   - Padding invalid → padding.ts 에서 · InvalidPadding · propagate
 *
 * Immutable state 패턴:
 *   - 입력 state 는 절대 mutate 안 함
 *   - Return stateNext · 파생 chain_key 는 · fresh Uint8Array
 *   - otherChains Map · 새 Map · 관련 member entry 만 · 새 객체
 *
 * Zeroize:
 *   - message_key · 사용 직후 fill(0)
 *   - old chain_key · KDF forward 후 · fill(0)
 */

import { copyOtherChain } from '../session-store/serialization';
import type { SenderChainState } from '../session-store/session-store';
import {
  ZERO_SALT_32,
  aeadDecrypt,
  aeadEncrypt,
  ed25519GenerateKeyPair,
  ed25519Sign,
  ed25519Verify,
  hkdfSha256,
  randomBytes,
  zeroize,
} from '../primitives';
import { padPlaintext, unpadPlaintext } from '../padding/padding';

// ────────────────────────────────────────────────────────────────
// Constants · PROTOCOL_SPEC §7 · §2.3
// ────────────────────────────────────────────────────────────────

const INFO_MSG = 'binu-e2ee-group-msg-v1';
const INFO_CHAIN = 'binu-e2ee-group-chain-v1';

const KEY_LEN = 32;
const NONCE_LEN = 12;
const ED25519_PUB_LEN = 32;
const ED25519_PRIV_LEN = 32;
const ED25519_SIG_LEN = 64;

/**
 * Skip forward 상한 · 방어적 · out-of-order 큰 gap · 무한 KDF 회전 방지.
 * 저장(store) 안 함 · 따라서 Signal spec "1000 keys per session" 상한과 별개 · 실행 시간 상한만.
 */
const SKIP_FORWARD_MAX = 1000;

/**
 * 건너뛴 번호의 메시지 키를 체인마다 이만큼만 보관한다 (2026-11-11). 넘치면 가장 오래된(작은)
 * 번호부터 버린다. 키 하나가 32B 라 체인 하나에 약 6KB, 체인을 저장할 때마다 함께 저장된다.
 */
export const SKIPPED_KEYS_MAX = 200;

type OtherChain = SenderChainState['otherChains'] extends Map<string, infer V> ? V : never;

/** 건너뛴 키를 넣고, 넘치면 작은 번호부터 버린다. */
function keepSkipped(chain: OtherChain, n: number, key: Uint8Array): void {
  const skipped = chain.skipped ?? new Map<number, Uint8Array>();
  chain.skipped = skipped;
  skipped.set(n, key);
  while (skipped.size > SKIPPED_KEYS_MAX) {
    let smallest = Number.POSITIVE_INFINITY;
    for (const k of skipped.keys()) if (k < smallest) smallest = k;
    skipped.get(smallest)?.fill(0);
    skipped.delete(smallest);
  }
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

// ────────────────────────────────────────────────────────────────
// Types · Interface Contract
// ────────────────────────────────────────────────────────────────

export interface GroupHeader {
  groupId: string;
  senderId: string;
  messageNumber: number;
}

export interface GroupEncodedMessage {
  header: GroupHeader;
  /** AEAD output · 16B GCM tag 뒤에 포함 */
  ciphertext: Uint8Array;
  /** 64B Ed25519 · serialize(header) || ciphertext 위에 서명 */
  signature: Uint8Array;
}

export interface GroupSendResult {
  envelope: GroupEncodedMessage;
  stateNext: SenderChainState;
}

export interface GroupRecvResult {
  plaintext: Uint8Array;
  stateNext: SenderChainState;
}

/** 1:1 시그널 세션으로 배포되는 · sender chain seed (§7.2) */
export interface SenderKeyDistribution {
  groupId: string;
  senderId: string;
  chainKey: Uint8Array;
  signingPub: Uint8Array;
  messageNumber: number;
}

// ────────────────────────────────────────────────────────────────
// Errors · fail-closed
// ────────────────────────────────────────────────────────────────

export class SenderKeysError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SenderKeysError';
  }
}

export class UnknownSender extends SenderKeysError {
  constructor(message = 'UnknownSender: sender chain seed not received') {
    super(message);
    this.name = 'UnknownSender';
  }
}

export class SignatureInvalid extends SenderKeysError {
  constructor(message = 'SignatureInvalid: Ed25519 verify failed') {
    super(message);
    this.name = 'SignatureInvalid';
  }
}

export class Replay extends SenderKeysError {
  constructor(message = 'Replay: message number already consumed') {
    super(message);
    this.name = 'Replay';
  }
}

export class DecryptFail extends SenderKeysError {
  constructor(message = 'DecryptFail: AEAD tag verify failed') {
    super(message);
    this.name = 'DecryptFail';
  }
}

// ────────────────────────────────────────────────────────────────
// Helpers
// ────────────────────────────────────────────────────────────────

function copyBytes(src: Uint8Array): Uint8Array {
  const out = new Uint8Array(src.length);
  out.set(src);
  return out;
}

/**
 * Deterministic header serialization · AD binding & signature input용.
 *
 * Layout: utf8(groupId) || 0x00 || utf8(senderId) || 0x00 || uint32_be(messageNumber)
 *
 * NUL(0x00) 이 · 두 문자열 사이 경계 · length prefix 대안 대비 · 단순.
 * groupId / senderId · 내부 NUL 금지 (validate).
 */
function serializeHeader(header: GroupHeader): Uint8Array {
  validateGroupId(header.groupId);
  validateSenderId(header.senderId);
  if (
    !Number.isInteger(header.messageNumber) ||
    header.messageNumber < 0 ||
    header.messageNumber > 0xffffffff
  ) {
    throw new SenderKeysError(
      `serializeHeader: messageNumber must be uint32, got ${header.messageNumber}`,
    );
  }

  const enc = new TextEncoder();
  const groupBytes = enc.encode(header.groupId);
  const senderBytes = enc.encode(header.senderId);

  const totalLen = groupBytes.length + 1 + senderBytes.length + 1 + 4;
  const out = new Uint8Array(totalLen);
  let offset = 0;
  out.set(groupBytes, offset);
  offset += groupBytes.length;
  out[offset] = 0x00;
  offset += 1;
  out.set(senderBytes, offset);
  offset += senderBytes.length;
  out[offset] = 0x00;
  offset += 1;
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  view.setUint32(offset, header.messageNumber, false); // big-endian
  return out;
}

/**
 * AD (§7.3 spec 원문): group_id || member_id || counter(uint32_be)
 * serializeHeader 와 다른 · 별도 layout · spec 명시 형태 그대로.
 */
function buildAad(header: GroupHeader): Uint8Array {
  validateGroupId(header.groupId);
  validateSenderId(header.senderId);

  const enc = new TextEncoder();
  const groupBytes = enc.encode(header.groupId);
  const senderBytes = enc.encode(header.senderId);

  const totalLen = groupBytes.length + senderBytes.length + 4;
  const out = new Uint8Array(totalLen);
  let offset = 0;
  out.set(groupBytes, offset);
  offset += groupBytes.length;
  out.set(senderBytes, offset);
  offset += senderBytes.length;
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  view.setUint32(offset, header.messageNumber, false);
  return out;
}

function validateGroupId(groupId: string): void {
  if (typeof groupId !== 'string' || groupId.length === 0) {
    throw new SenderKeysError('groupId must be non-empty string');
  }
  if (groupId.includes('\0')) {
    throw new SenderKeysError('groupId must not contain NUL byte');
  }
}

function validateSenderId(senderId: string): void {
  if (typeof senderId !== 'string' || senderId.length === 0) {
    throw new SenderKeysError('senderId must be non-empty string');
  }
  if (senderId.includes('\0')) {
    throw new SenderKeysError('senderId must not contain NUL byte');
  }
}

/**
 * Shallow-clone SenderChainState · immutable update용.
 * ownChain · 파생 키는 새 Uint8Array 로 복사.
 * otherChains Map · 새 Map · 각 entry 도 · 새 Uint8Array 로 복사.
 */
function cloneState(state: SenderChainState): SenderChainState {
  const otherChains: SenderChainState['otherChains'] = new Map();
  for (const [k, v] of state.otherChains) {
    otherChains.set(k, copyOtherChain(v));
  }
  return {
    ownChain: {
      chainKey: copyBytes(state.ownChain.chainKey),
      signingPriv: copyBytes(state.ownChain.signingPriv),
      signingPub: copyBytes(state.ownChain.signingPub),
      messageNumber: state.ownChain.messageNumber,
    },
    otherChains,
  };
}

/** message_key = HKDF(chain_key, ZERO_SALT_32, "binu-e2ee-group-msg-v1", 32) */
function deriveMessageKey(chainKey: Uint8Array): Uint8Array {
  return hkdfSha256(chainKey, ZERO_SALT_32, INFO_MSG, KEY_LEN);
}

/** chain_key_next = HKDF(chain_key, ZERO_SALT_32, "binu-e2ee-group-chain-v1", 32) */
function advanceChainKey(chainKey: Uint8Array): Uint8Array {
  return hkdfSha256(chainKey, ZERO_SALT_32, INFO_CHAIN, KEY_LEN);
}

/** signature 입력 · serialize(header) || ciphertext */
function buildSignatureInput(header: GroupHeader, ciphertext: Uint8Array): Uint8Array {
  const hb = serializeHeader(header);
  const out = new Uint8Array(hb.length + ciphertext.length);
  out.set(hb, 0);
  out.set(ciphertext, hb.length);
  return out;
}

// ────────────────────────────────────────────────────────────────
// Public API · Chain init · Seed install
// ────────────────────────────────────────────────────────────────

/**
 * 자기 sender chain 새로 생성 (§7.2 step 1).
 *
 * 사용:
 *   - 방 생성 시 · owner
 *   - 초대받은 참가자 · 자기 seed 발행
 *
 * 반환값을 · state.ownChain 초기값으로 사용 · 또한 · 배포 봉투 (SenderKeyDistribution) 의 chainKey · signingPub 로 사용.
 * signingPriv 는 · 자기만 보유 · 남에게 배포 X.
 */
export function initOwnSenderChain(): {
  chainKey: Uint8Array;
  signingPriv: Uint8Array;
  signingPub: Uint8Array;
  messageNumber: number;
} {
  const chainKey = randomBytes(KEY_LEN);
  const kp = ed25519GenerateKeyPair();
  return {
    chainKey,
    signingPriv: kp.priv,
    signingPub: kp.pub,
    messageNumber: 0,
  };
}

/**
 * 상대 sender chain seed 를 · state.otherChains 에 install (§7.2 step 3).
 *
 * 순수 함수 · 입력 state 미변경 · 새 state 반환.
 * 같은 memberId 재호출 시 · 기존 chain 덮어씀 (seed 재수신 · lifecycle 에서 판단).
 */
export function installSenderChainSeed(
  state: SenderChainState,
  memberId: string,
  seed: {
    chainKey: Uint8Array;
    signingPub: Uint8Array;
    messageNumber: number;
  },
): SenderChainState {
  if (typeof memberId !== 'string' || memberId.length === 0) {
    throw new SenderKeysError('installSenderChainSeed: memberId must be non-empty string');
  }
  if (seed.chainKey.length !== KEY_LEN) {
    throw new SenderKeysError(
      `installSenderChainSeed: chainKey must be ${KEY_LEN}B, got ${seed.chainKey.length}`,
    );
  }
  if (seed.signingPub.length !== ED25519_PUB_LEN) {
    throw new SenderKeysError(
      `installSenderChainSeed: signingPub must be ${ED25519_PUB_LEN}B, got ${seed.signingPub.length}`,
    );
  }
  if (
    !Number.isInteger(seed.messageNumber) ||
    seed.messageNumber < 0 ||
    seed.messageNumber > 0xffffffff
  ) {
    throw new SenderKeysError(
      `installSenderChainSeed: messageNumber must be uint32, got ${seed.messageNumber}`,
    );
  }

  const next = cloneState(state);
  const current = next.otherChains.get(memberId);
  // 같은 체인(같은 서명 키)의 키를 다시 받았다 (2026-11-11).
  if (current !== undefined && sameBytes(current.signingPub, seed.signingPub)) {
    // 이미 이보다 앞에 있다 — 늦게 도착한 옛 키로 체인을 되돌리지 않는다. 되돌리면 이미 연
    // 번호를 다시 열 수 있게 된다. 다만 이 체인을 처음 깐 번호(`firstNumber`)보다 앞 구간은 한 번도
    // 본 적이 없으니, 그 구간의 키만 옛 키에서 만들어 보관한다(최신 키가 먼저 오고 처음 키가 늦게
    // 온 경우 · 그 앞 메시지를 연다). 처음 번호를 모르는 예전 체인은 그대로 둔다.
    if (seed.messageNumber <= current.messageNumber) {
      const first = current.firstNumber;
      if (
        first !== undefined &&
        seed.messageNumber < first &&
        first - seed.messageNumber <= SKIP_FORWARD_MAX
      ) {
        let ck = copyBytes(seed.chainKey);
        for (let n = seed.messageNumber; n < first; n++) {
          keepSkipped(current, n, deriveMessageKey(ck));
          const old = ck;
          ck = advanceChainKey(old);
          zeroize(old);
        }
        zeroize(ck);
        current.firstNumber = seed.messageNumber;
      }
      return next;
    }
    // 이보다 뒤의 키다 — 그 사이 번호의 키를 내 체인에서 이어 만들어 보관한 뒤 새 키를 쓴다.
    // 예전엔 그냥 덮어써서 그 사이 메시지는 영영 못 열었다.
    const gap = seed.messageNumber - current.messageNumber;
    if (gap <= SKIP_FORWARD_MAX) {
      let ck = copyBytes(current.chainKey);
      for (let n = current.messageNumber; n < seed.messageNumber; n++) {
        keepSkipped(current, n, deriveMessageKey(ck));
        const old = ck;
        ck = advanceChainKey(old);
        zeroize(old);
      }
      zeroize(ck);
    }
    zeroize(current.chainKey);
    current.chainKey = copyBytes(seed.chainKey);
    current.messageNumber = seed.messageNumber;
    return next;
  }
  // 처음 받거나 다른 체인(새 설치 · 새 서명 키)이다 — 예전처럼 새로 깐다.
  for (const k of current?.skipped?.values() ?? []) zeroize(k);
  next.otherChains.set(memberId, {
    chainKey: copyBytes(seed.chainKey),
    signingPub: copyBytes(seed.signingPub),
    messageNumber: seed.messageNumber,
    firstNumber: seed.messageNumber,
  });
  return next;
}

// ────────────────────────────────────────────────────────────────
// Send (§7.3)
// ────────────────────────────────────────────────────────────────

export async function groupSend(
  state: SenderChainState,
  groupId: string,
  senderId: string,
  plaintext: Uint8Array,
): Promise<GroupSendResult> {
  validateGroupId(groupId);
  validateSenderId(senderId);

  if (state.ownChain.chainKey.length !== KEY_LEN) {
    throw new SenderKeysError('groupSend: ownChain.chainKey must be 32B');
  }
  if (state.ownChain.signingPriv.length !== ED25519_PRIV_LEN) {
    throw new SenderKeysError('groupSend: ownChain.signingPriv must be 32B');
  }

  const next = cloneState(state);

  const header: GroupHeader = {
    groupId,
    senderId,
    messageNumber: next.ownChain.messageNumber,
  };

  const messageKey = deriveMessageKey(next.ownChain.chainKey);
  const aad = buildAad(header);
  const nonce = new Uint8Array(NONCE_LEN); // 0x00 × 12 · chain 안 message_key 유일
  const padded = padPlaintext(plaintext);
  const ciphertext = aeadEncrypt(messageKey, nonce, padded, aad);

  const sigInput = buildSignatureInput(header, ciphertext);
  const signature = ed25519Sign(next.ownChain.signingPriv, sigInput);

  // Chain forward · old chain_key zeroize
  const oldChain = next.ownChain.chainKey;
  next.ownChain.chainKey = advanceChainKey(oldChain);
  zeroize(oldChain);
  next.ownChain.messageNumber += 1;

  // padded · plaintext 사본 · zeroize
  zeroize(padded);
  zeroize(messageKey);

  return {
    envelope: { header, ciphertext, signature },
    stateNext: next,
  };
}

// ────────────────────────────────────────────────────────────────
// Recv (§7.4)
// ────────────────────────────────────────────────────────────────

export async function groupRecv(
  state: SenderChainState,
  envelope: GroupEncodedMessage,
): Promise<GroupRecvResult> {
  const { header, ciphertext, signature } = envelope;
  validateGroupId(header.groupId);
  validateSenderId(header.senderId);
  if (
    !Number.isInteger(header.messageNumber) ||
    header.messageNumber < 0 ||
    header.messageNumber > 0xffffffff
  ) {
    throw new SenderKeysError(
      `groupRecv: header.messageNumber must be uint32, got ${header.messageNumber}`,
    );
  }
  if (signature.length !== ED25519_SIG_LEN) {
    throw new SenderKeysError(
      `groupRecv: signature must be ${ED25519_SIG_LEN}B, got ${signature.length}`,
    );
  }

  // 1. sender chain 확인 (fail-closed)
  const existing = state.otherChains.get(header.senderId);
  if (existing === undefined) {
    throw new UnknownSender();
  }

  // 2. Signature verify · fail-closed
  const sigInput = buildSignatureInput(header, ciphertext);
  const validSig = ed25519Verify(existing.signingPub, sigInput, signature);
  if (!validSig) {
    throw new SignatureInvalid();
  }

  // 3. Replay 방어 — 단, 건너뛰며 보관해 둔 번호면 그 키로 연다 (2026-11-11). 한 번 연 번호는
  // 보관함에서 지우므로 같은 메시지가 두 번 열리지 않는다(진짜 재전송은 그대로 Replay).
  if (header.messageNumber < existing.messageNumber) {
    const kept = existing.skipped?.get(header.messageNumber);
    if (kept === undefined) {
      throw new Replay(
        `Replay: header.messageNumber=${header.messageNumber} < chain.messageNumber=${existing.messageNumber}`,
      );
    }
    const keptKey = copyBytes(kept);
    const keptPadded = aeadDecrypt(
      keptKey,
      new Uint8Array(NONCE_LEN),
      ciphertext,
      buildAad(header),
    );
    if (keptPadded === null) {
      zeroize(keptKey);
      throw new DecryptFail();
    }
    let keptPlain: Uint8Array;
    try {
      keptPlain = unpadPlaintext(keptPadded);
    } finally {
      zeroize(keptPadded);
      zeroize(keptKey);
    }
    const afterKept = cloneState(state);
    const keptChain = afterKept.otherChains.get(header.senderId)!;
    keptChain.skipped?.get(header.messageNumber)?.fill(0);
    keptChain.skipped?.delete(header.messageNumber);
    return { plaintext: keptPlain, stateNext: afterKept };
  }

  // 4. Skip forward (저장 X · §7.4 · FROZEN shape 상 skipped_map 없음)
  const skipDistance = header.messageNumber - existing.messageNumber;
  if (skipDistance > SKIP_FORWARD_MAX) {
    // 실행 시간 · KDF loop 방어 (Signal spec 상한 1000 참고)
    throw new SenderKeysError(
      `groupRecv: skip distance ${skipDistance} exceeds ${SKIP_FORWARD_MAX}`,
    );
  }

  // Clone state · immutable pattern
  const next = cloneState(state);
  const senderChain = next.otherChains.get(header.senderId)!;

  // Skip forward · KDF advance — 건너뛴 번호의 키는 보관한다 (2026-11-11 · `SKIPPED_KEYS_MAX`).
  // 예전엔 바로 지워서, 늦게 도착한 앞 번호 메시지는 영영 못 열었다.
  while (senderChain.messageNumber < header.messageNumber) {
    keepSkipped(senderChain, senderChain.messageNumber, deriveMessageKey(senderChain.chainKey));
    const oldCk = senderChain.chainKey;
    senderChain.chainKey = advanceChainKey(oldCk);
    zeroize(oldCk);
    senderChain.messageNumber += 1;
  }

  // 5. Derive message_key · 현재 messageNumber
  const messageKey = deriveMessageKey(senderChain.chainKey);
  const oldCk = senderChain.chainKey;
  senderChain.chainKey = advanceChainKey(oldCk);
  zeroize(oldCk);
  senderChain.messageNumber += 1;

  // 6. AD 재구성 · 복호
  const aad = buildAad(header);
  const nonce = new Uint8Array(NONCE_LEN);
  const padded = aeadDecrypt(messageKey, nonce, ciphertext, aad);
  if (padded === null) {
    zeroize(messageKey);
    throw new DecryptFail();
  }

  // 7. Unpadding · InvalidPadding propagate (fail-closed)
  let plaintext: Uint8Array;
  try {
    plaintext = unpadPlaintext(padded);
  } finally {
    zeroize(padded);
    zeroize(messageKey);
  }

  return { plaintext, stateNext: next };
}
