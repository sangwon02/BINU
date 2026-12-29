/**
 * Sealed Sender · Phase 1 M6 (PROTOCOL_SPEC § 8)
 *
 * 목적:
 *   - 서버가 발신자(sender_id)·관계 그래프를 볼 수 없도록 metadata 은닉
 *   - 발신자 인증서(SenderCert)를 recipient만 열 수 있게 ECIES(X25519 + HKDF-SHA256 + AES-256-GCM)로 봉인
 *   - OuterEnvelope(§12.3)로 wrap · InnerEnvelope는 그대로 통과(암호화 불변)
 *
 * 절차(§8.3):
 *   Alice → Bob
 *     1. bob_x_pub = ed25519PubToX25519(bob_ed_pub)
 *     2. ek = x25519GenerateKeyPair()
 *     3. shared = x25519Dh(ek.priv, bob_x_pub)
 *     4. key = HKDF-SHA256(shared, ZERO_SALT_32, "binu-e2ee-sealed-sender-v1", 32)
 *     5. nonce = randomBytes(12)
 *     6. cert_bytes = canonical(sender_cert)
 *     7. ct = AES-256-GCM.encrypt(key, nonce, cert_bytes)  (AAD 없음)
 *     8. sealed = ek.pub(32) || nonce(12) || ct(...tag16)
 *     9. zeroize(shared, key, ek.priv, bob_x_pub, cert_bytes)
 *
 *   Bob 복호:
 *     1. ek_pub = sealed[0..32], nonce = sealed[32..44], ct = sealed[44..]
 *     2. bob_x_priv = ed25519PrivToX25519(bob_ed_priv)
 *     3. shared = x25519Dh(bob_x_priv, ek_pub)
 *     4. key = HKDF-SHA256(shared, ZERO_SALT_32, "binu-e2ee-sealed-sender-v1", 32)
 *     5. cert_bytes = AES-256-GCM.decrypt(key, nonce, ct)  · null → SealedSenderInvalid
 *     6. cert = deserialize(cert_bytes)
 *     7. Ed25519_verify(cert.sender_identity_pub, cert.signature, canonical_body)
 *     8. zeroize(shared, key, bob_x_priv, cert_bytes)
 *
 * SenderCert canonical serialization (서명 및 봉인 대상):
 *
 *   canonical_cert_body =
 *     uint16_be(senderId.utf8_length)  // 2B (0..65535)
 *     utf8(senderId)                   // variable
 *     senderIdentityPub                // 32B Ed25519
 *     int64_be(timestamp)              // 8B (JS number, safe range 0..2^53-1)
 *
 *   signature = Ed25519_sign(senderIdentityPriv, canonical_cert_body)  // 64B
 *
 *   canonical_cert_wire =
 *     canonical_cert_body || signature (64B)
 *
 * Big-endian integers·짧은 length prefix로 deterministic serialization을 유지한다.
 * (PROTOCOL_SPEC §12.7의 protobuf SenderCert와는 별도 · 서명 대상은 non-ambiguous byte string이 필요하므로 자체 canonical 사용.)
 *
 * Fail-closed 규율:
 *   - AEAD tag verify 실패 → SealedSenderInvalid
 *   - Ed25519 signature verify 실패 → SealedSenderInvalid
 *   - Cert bytes malformed(길이 부족·잘못된 prefix) → SealedSenderInvalid
 *   - Sealed cert 길이 < 32+12+16 → SealedSenderInvalid
 *   - OuterEnvelope decode 실패는 wire 계층 InvalidWireFormat이 그대로 전파(호출측 책임)
 */

import {
  ZERO_SALT_32,
  aeadDecrypt,
  aeadEncrypt,
  ed25519PrivToX25519,
  ed25519PubToX25519,
  ed25519Sign,
  ed25519Verify,
  hkdfSha256,
  randomBytes,
  x25519Dh,
  x25519GenerateKeyPair,
  zeroize,
} from '@/crypto/normal/primitives';
import {
  WIRE_VERSION_V1,
  decodeOuterEnvelope,
  encodeOuterEnvelope,
  type OuterEnvelope,
} from '@/crypto/normal/wire';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** HKDF info string · Sealed Sender ECIES (PROTOCOL_SPEC § 2.3). */
const HKDF_INFO_SEALED_SENDER = 'binu-e2ee-sealed-sender-v1';

/** ECIES 컴포넌트 크기. */
const ECIES_EK_PUB_LEN = 32;
const ECIES_NONCE_LEN = 12;
const ECIES_TAG_LEN = 16;
/** sealed_cert 최소 길이 = ek_pub(32) + nonce(12) + tag(16) + cert body 최소(uint16=2 + 32 + 8 + sig 64 = 106) */
const ECIES_MIN_SEALED_LEN = ECIES_EK_PUB_LEN + ECIES_NONCE_LEN + ECIES_TAG_LEN;

const ED25519_PUB_LEN = 32;
const ED25519_PRIV_LEN = 32;
const ED25519_SIG_LEN = 64;

const CERT_TIMESTAMP_LEN = 8;
const CERT_MIN_BODY_LEN = 2 /* uint16 senderId len */ + 0 + ED25519_PUB_LEN + CERT_TIMESTAMP_LEN;
const CERT_MIN_WIRE_LEN = CERT_MIN_BODY_LEN + ED25519_SIG_LEN;

/** Delivery token 길이 (PROTOCOL_SPEC § 8.5 · 32B random). */
const DELIVERY_TOKEN_LEN = 32;

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** Sealed Sender 계층 base error. */
export class SealedSenderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SealedSenderError';
  }
}

/**
 * Fail-closed: AEAD tag 실패·서명 검증 실패·malformed cert 등 모든 봉인/인증서 이상.
 * 서버·중간자가 어떤 조작을 했든 이 하나의 에러로 통일 → oracle 공격 회피.
 */
export class SealedSenderInvalid extends SealedSenderError {
  constructor(message: string) {
    super(message);
    this.name = 'SealedSenderInvalid';
  }
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface SenderCert {
  senderId: string;
  senderIdentityPub: Uint8Array; // 32B Ed25519
  timestamp: number;
  signature: Uint8Array; // 64B Ed25519 over canonical_cert_body
}

export interface SealSenderInput {
  recipientId: string;
  recipientIdentityPub: Uint8Array; // 32B Ed25519 (내부에서 X25519로 변환)
  senderId: string;
  senderIdentityPub: Uint8Array; // 32B Ed25519
  senderIdentityPriv: Uint8Array; // 32B Ed25519 (cert 서명용)
  innerEnvelopeBytes: Uint8Array; // 이미 봉인된 Signal envelope (ratchet / sender-keys 출력)
  timestamp: number;
  messageId: Uint8Array; // 16B UUID (호출자 생성)
  deliveryToken?: Uint8Array; // opaque · Sealed Sender 경로에서만
}

export interface UnsealResult {
  cert: SenderCert;
  innerEnvelopeBytes: Uint8Array;
  recipientId: string;
  timestamp: number;
  messageId: Uint8Array;
  deliveryToken?: Uint8Array;
}

/**
 * Delivery Token descriptor (PROTOCOL_SPEC § 8.5).
 * 실제 발급/회수는 서버 API 담당 · 여기서는 타입과 32B random 생성 헬퍼만 제공.
 */
export interface DeliveryToken {
  tokenBytes: Uint8Array; // 32B opaque · recipient 발급
  issuedTo: string; // 이 token을 받은 senderId
  issuedBy: string; // 발급한 recipient userId
  expiresAt: number | null; // ms since epoch · null = 무기한
}

// ---------------------------------------------------------------------------
// Canonical SenderCert serialization
// ---------------------------------------------------------------------------

function writeUint16BE(out: Uint8Array, offset: number, value: number): void {
  if (value < 0 || value > 0xffff) {
    throw new SealedSenderError(`canonicalCert: uint16 out of range: ${value}`);
  }
  out[offset] = (value >>> 8) & 0xff;
  out[offset + 1] = value & 0xff;
}

function readUint16BE(buf: Uint8Array, offset: number): number {
  return ((buf[offset] as number) << 8) | (buf[offset + 1] as number);
}

function writeInt64BE(out: Uint8Array, offset: number, value: number): void {
  if (!Number.isFinite(value) || value < 0 || value > Number.MAX_SAFE_INTEGER) {
    throw new SealedSenderError(`canonicalCert: timestamp out of safe range: ${value}`);
  }
  // JS number → 8B BE (상위 4B는 Math.floor(v / 2^32), 하위 4B는 v >>> 0)
  const hi = Math.floor(value / 0x1_0000_0000);
  const lo = value >>> 0;
  out[offset] = (hi >>> 24) & 0xff;
  out[offset + 1] = (hi >>> 16) & 0xff;
  out[offset + 2] = (hi >>> 8) & 0xff;
  out[offset + 3] = hi & 0xff;
  out[offset + 4] = (lo >>> 24) & 0xff;
  out[offset + 5] = (lo >>> 16) & 0xff;
  out[offset + 6] = (lo >>> 8) & 0xff;
  out[offset + 7] = lo & 0xff;
}

function readInt64BE(buf: Uint8Array, offset: number): number {
  const hi =
    ((buf[offset] as number) << 24) |
    ((buf[offset + 1] as number) << 16) |
    ((buf[offset + 2] as number) << 8) |
    (buf[offset + 3] as number);
  const lo =
    (((buf[offset + 4] as number) << 24) >>> 0) +
    (((buf[offset + 5] as number) << 16) >>> 0) +
    (((buf[offset + 6] as number) << 8) >>> 0) +
    (buf[offset + 7] as number);
  // 상위 부호 없이 결합 (JS number safe range 안 필요조건은 write 측에서 확인).
  return (hi >>> 0) * 0x1_0000_0000 + (lo >>> 0);
}

/**
 * canonical_cert_body:
 *   uint16_be(senderId.utf8_length) || utf8(senderId) || senderIdentityPub(32) || int64_be(timestamp)
 */
function encodeCertBody(
  senderId: string,
  senderIdentityPub: Uint8Array,
  timestamp: number,
): Uint8Array {
  if (senderIdentityPub.length !== ED25519_PUB_LEN) {
    throw new SealedSenderError(
      `canonicalCert: senderIdentityPub must be ${ED25519_PUB_LEN}B, got ${senderIdentityPub.length}`,
    );
  }
  const idBytes = new TextEncoder().encode(senderId);
  if (idBytes.length > 0xffff) {
    throw new SealedSenderError(`canonicalCert: senderId too long (${idBytes.length}B)`);
  }
  const out = new Uint8Array(2 + idBytes.length + ED25519_PUB_LEN + CERT_TIMESTAMP_LEN);
  let o = 0;
  writeUint16BE(out, o, idBytes.length);
  o += 2;
  out.set(idBytes, o);
  o += idBytes.length;
  out.set(senderIdentityPub, o);
  o += ED25519_PUB_LEN;
  writeInt64BE(out, o, timestamp);
  return out;
}

/**
 * canonical_cert_wire = canonical_cert_body || signature(64B).
 * 서명 자체가 body를 커버하므로 · signature는 wire 뒤에 붙는 opaque tag.
 */
function encodeCertWire(cert: SenderCert): Uint8Array {
  if (cert.signature.length !== ED25519_SIG_LEN) {
    throw new SealedSenderError(
      `canonicalCert: signature must be ${ED25519_SIG_LEN}B, got ${cert.signature.length}`,
    );
  }
  const body = encodeCertBody(cert.senderId, cert.senderIdentityPub, cert.timestamp);
  const wire = new Uint8Array(body.length + ED25519_SIG_LEN);
  wire.set(body, 0);
  wire.set(cert.signature, body.length);
  return wire;
}

interface DecodedCert {
  cert: SenderCert;
  body: Uint8Array;
}

function decodeCertWire(wire: Uint8Array): DecodedCert {
  if (wire.length < CERT_MIN_WIRE_LEN) {
    throw new SealedSenderInvalid('SenderCert: wire too short');
  }
  const senderIdLen = readUint16BE(wire, 0);
  const expected = 2 + senderIdLen + ED25519_PUB_LEN + CERT_TIMESTAMP_LEN + ED25519_SIG_LEN;
  if (wire.length !== expected) {
    throw new SealedSenderInvalid(
      `SenderCert: length mismatch (got ${wire.length}, expected ${expected} for senderIdLen=${senderIdLen})`,
    );
  }
  let o = 2;
  const idBytes = wire.subarray(o, o + senderIdLen);
  o += senderIdLen;
  const senderIdentityPub = wire.slice(o, o + ED25519_PUB_LEN);
  o += ED25519_PUB_LEN;
  const timestamp = readInt64BE(wire, o);
  o += CERT_TIMESTAMP_LEN;
  const signature = wire.slice(o, o + ED25519_SIG_LEN);

  let senderId: string;
  try {
    senderId = new TextDecoder('utf-8', { fatal: true }).decode(idBytes);
  } catch {
    throw new SealedSenderInvalid('SenderCert: senderId not valid utf-8');
  }
  if (senderId.length === 0) {
    throw new SealedSenderInvalid('SenderCert: senderId empty');
  }

  // body는 signature 앞까지
  const body = wire.subarray(0, wire.length - ED25519_SIG_LEN);

  return {
    cert: {
      senderId,
      senderIdentityPub,
      timestamp,
      signature,
    },
    body,
  };
}

// ---------------------------------------------------------------------------
// SenderCert · sign / verify
// ---------------------------------------------------------------------------

/**
 * 새로운 SenderCert를 생성 · senderIdentityPriv로 canonical_cert_body에 서명한다.
 * 반환된 cert는 그대로 ECIES 봉인 대상이 된다.
 */
export function sealSenderCert(input: {
  senderId: string;
  senderIdentityPriv: Uint8Array;
  senderIdentityPub: Uint8Array;
  timestamp: number;
}): SenderCert {
  if (input.senderIdentityPriv.length !== ED25519_PRIV_LEN) {
    throw new SealedSenderError(`sealSenderCert: senderIdentityPriv must be ${ED25519_PRIV_LEN}B`);
  }
  if (input.senderIdentityPub.length !== ED25519_PUB_LEN) {
    throw new SealedSenderError(`sealSenderCert: senderIdentityPub must be ${ED25519_PUB_LEN}B`);
  }
  if (input.senderId.length === 0) {
    throw new SealedSenderError('sealSenderCert: senderId empty');
  }
  const body = encodeCertBody(input.senderId, input.senderIdentityPub, input.timestamp);
  const signature = ed25519Sign(input.senderIdentityPriv, body);
  return {
    senderId: input.senderId,
    senderIdentityPub: input.senderIdentityPub,
    timestamp: input.timestamp,
    signature,
  };
}

/**
 * cert.signature를 cert.senderIdentityPub 로 검증. false → SealedSenderInvalid 던짐 (fail-closed).
 * (encoded body를 이미 갖고 있으면 그대로 재사용 · 없으면 encodeCertBody로 재계산.)
 */
function assertCertSignature(cert: SenderCert, body?: Uint8Array): void {
  const b = body ?? encodeCertBody(cert.senderId, cert.senderIdentityPub, cert.timestamp);
  const ok = ed25519Verify(cert.senderIdentityPub, b, cert.signature);
  if (!ok) {
    throw new SealedSenderInvalid('SenderCert: signature verify failed');
  }
}

// ---------------------------------------------------------------------------
// ECIES encrypt / decrypt
// ---------------------------------------------------------------------------

/**
 * ECIES encrypt · SenderCert → sealed bytes.
 *
 * sealed = ek_pub(32) || nonce(12) || ciphertext(with 16B tag)
 *
 * 재사용 안전성: nonce는 매 호출 랜덤 12B · key는 ephemeral shared 유래 · 봉투당 고유.
 */
export function eciesEncryptSenderCert(
  recipientEd25519Pub: Uint8Array,
  cert: SenderCert,
): Uint8Array {
  if (recipientEd25519Pub.length !== ED25519_PUB_LEN) {
    throw new SealedSenderError(
      `eciesEncryptSenderCert: recipientEd25519Pub must be ${ED25519_PUB_LEN}B`,
    );
  }

  let bobXPub: Uint8Array | null = null;
  let ekPriv: Uint8Array | null = null;
  let shared: Uint8Array | null = null;
  let key: Uint8Array | null = null;
  let certBytes: Uint8Array | null = null;
  try {
    bobXPub = ed25519PubToX25519(recipientEd25519Pub);
    const ek = x25519GenerateKeyPair();
    ekPriv = ek.priv;
    shared = x25519Dh(ekPriv, bobXPub);
    key = hkdfSha256(shared, ZERO_SALT_32, HKDF_INFO_SEALED_SENDER, 32);

    const nonce = randomBytes(ECIES_NONCE_LEN);
    certBytes = encodeCertWire(cert);
    const ct = aeadEncrypt(key, nonce, certBytes);

    // sealed = ek.pub || nonce || ct
    const sealed = new Uint8Array(ECIES_EK_PUB_LEN + ECIES_NONCE_LEN + ct.length);
    sealed.set(ek.pub, 0);
    sealed.set(nonce, ECIES_EK_PUB_LEN);
    sealed.set(ct, ECIES_EK_PUB_LEN + ECIES_NONCE_LEN);
    return sealed;
  } finally {
    // 중간재료 zeroize · pub·nonce·ct는 sealed로 이관되었으므로 안전.
    if (shared !== null) zeroize(shared);
    if (key !== null) zeroize(key);
    if (ekPriv !== null) zeroize(ekPriv);
    if (bobXPub !== null) zeroize(bobXPub);
    if (certBytes !== null) zeroize(certBytes);
  }
}

/**
 * ECIES decrypt · sealed bytes → SenderCert (서명 검증 포함).
 * Fail-closed: AEAD tag / 서명 / cert 파싱 실패 모두 SealedSenderInvalid.
 */
export function eciesDecryptSenderCert(
  recipientEd25519Priv: Uint8Array,
  encrypted: Uint8Array,
): SenderCert {
  if (recipientEd25519Priv.length !== ED25519_PRIV_LEN) {
    throw new SealedSenderError(
      `eciesDecryptSenderCert: recipientEd25519Priv must be ${ED25519_PRIV_LEN}B`,
    );
  }
  if (encrypted.length < ECIES_MIN_SEALED_LEN) {
    throw new SealedSenderInvalid('sealed cert: too short');
  }
  const ekPub = encrypted.subarray(0, ECIES_EK_PUB_LEN);
  const nonce = encrypted.subarray(ECIES_EK_PUB_LEN, ECIES_EK_PUB_LEN + ECIES_NONCE_LEN);
  const ct = encrypted.subarray(ECIES_EK_PUB_LEN + ECIES_NONCE_LEN);

  let bobXPriv: Uint8Array | null = null;
  let shared: Uint8Array | null = null;
  let key: Uint8Array | null = null;
  let certBytes: Uint8Array | null = null;
  try {
    bobXPriv = ed25519PrivToX25519(recipientEd25519Priv);
    shared = x25519Dh(bobXPriv, ekPub);
    key = hkdfSha256(shared, ZERO_SALT_32, HKDF_INFO_SEALED_SENDER, 32);

    const pt = aeadDecrypt(key, nonce, ct);
    if (pt === null) {
      throw new SealedSenderInvalid('sealed cert: AEAD tag verify failed');
    }
    certBytes = pt;

    const { cert, body } = decodeCertWire(certBytes);
    assertCertSignature(cert, body);
    return cert;
  } finally {
    if (shared !== null) zeroize(shared);
    if (key !== null) zeroize(key);
    if (bobXPriv !== null) zeroize(bobXPriv);
    if (certBytes !== null) zeroize(certBytes);
  }
}

// ---------------------------------------------------------------------------
// OuterEnvelope wrap / unwrap
// ---------------------------------------------------------------------------

/**
 * 전체 sealed-sender 봉인 · Alice 측.
 *
 * 순서:
 *   1. sealSenderCert(...)로 서명된 cert 생성
 *   2. eciesEncryptSenderCert(...)로 봉인
 *   3. OuterEnvelope에 담아 wire 인코딩 (WIRE_VERSION_V1 prefix 포함)
 *
 * @returns OuterEnvelope wire bytes (encodeOuterEnvelope 결과 · 첫 바이트 = 0x01)
 */
export function sealSender(input: SealSenderInput): Uint8Array {
  if (input.messageId.length === 0) {
    throw new SealedSenderError('sealSender: messageId empty');
  }
  if (input.recipientId.length === 0) {
    throw new SealedSenderError('sealSender: recipientId empty');
  }
  const cert = sealSenderCert({
    senderId: input.senderId,
    senderIdentityPriv: input.senderIdentityPriv,
    senderIdentityPub: input.senderIdentityPub,
    timestamp: input.timestamp,
  });

  const sealed = eciesEncryptSenderCert(input.recipientIdentityPub, cert);

  const outer: OuterEnvelope = {
    version: WIRE_VERSION_V1,
    recipientId: input.recipientId,
    timestamp: input.timestamp,
    messageId: input.messageId,
    encryptedSenderCert: sealed,
    innerEnvelope: input.innerEnvelopeBytes,
    ...(input.deliveryToken !== undefined && { deliveryToken: input.deliveryToken }),
  };
  return encodeOuterEnvelope(outer);
}

/**
 * 전체 sealed-sender 봉인 해제 · Bob 측.
 *
 * 순서:
 *   1. decodeOuterEnvelope(bytes) — 실패 시 InvalidWireFormat 전파 (SealedSenderInvalid 아님)
 *   2. eciesDecryptSenderCert(recipientPriv, outer.encryptedSenderCert) — 실패 시 SealedSenderInvalid
 *   3. UnsealResult 반환 (inner envelope는 그대로 · ratchet/sender-keys가 다음 단계 담당)
 */
export function unsealSender(
  outerEnvelopeBytes: Uint8Array,
  recipientEd25519Priv: Uint8Array,
): UnsealResult {
  const outer = decodeOuterEnvelope(outerEnvelopeBytes);
  const cert = eciesDecryptSenderCert(recipientEd25519Priv, outer.encryptedSenderCert);
  const result: UnsealResult = {
    cert,
    innerEnvelopeBytes: outer.innerEnvelope,
    recipientId: outer.recipientId,
    timestamp: typeof outer.timestamp === 'bigint' ? Number(outer.timestamp) : outer.timestamp,
    messageId: outer.messageId,
  };
  if (outer.deliveryToken !== undefined) {
    result.deliveryToken = outer.deliveryToken;
  }
  return result;
}

// ---------------------------------------------------------------------------
// Delivery Token helpers
// ---------------------------------------------------------------------------

/**
 * 32B random delivery token 생성 (PROTOCOL_SPEC § 8.5).
 * 실제 발급·저장·회수는 서버 API 담당 · 여기서는 순수 생성만.
 */
export function generateDeliveryToken(): Uint8Array {
  return randomBytes(DELIVERY_TOKEN_LEN);
}

// ---------------------------------------------------------------------------
// Provider-based variants · Phase 1 M9 refactor (Keystore-safe)
// ---------------------------------------------------------------------------
//
// The raw-priv APIs above (`sealSenderCert`, `eciesDecryptSenderCert`,
// `sealSender`, `unsealSender`) require Ed25519 identity_priv bytes in the JS
// heap. This is incompatible with the Android Keystore / iOS Keychain backed
// identity module (see `modules/binu-identity/…` and PROTOCOL_SPEC § 3.2) that
// keeps the private seed inside the TEE and only exposes:
//
//   ● `sign(alias, message)`      · Ed25519 signature
//   ● `computeDh(alias, peerPub)` · x25519(ed_to_x_priv, peerPub)
//
// The variants below accept just those two operations (as async callbacks) and
// perform every priv-touching step through them. Golden vectors continue to use
// the raw APIs (they generate keypairs in-test, priv exposure is intrinsic to
// the fixture). Production wiring MUST use the provider variants.
//
// Both variants preserve the exact byte layout and KDF chain of the raw APIs —
// the switch is purely about WHERE the identity_priv contribution comes from
// (JS heap vs native TEE). The wire is bit-identical.

/**
 * Sign a canonical cert body via the identity provider (Ed25519 stays in the
 * hardware). No raw priv exposure.
 */
export async function sealSenderCertViaSign(input: {
  senderId: string;
  senderIdentityPub: Uint8Array;
  timestamp: number;
  sign: (message: Uint8Array) => Promise<Uint8Array>;
}): Promise<SenderCert> {
  if (input.senderIdentityPub.length !== ED25519_PUB_LEN) {
    throw new SealedSenderError(
      `sealSenderCertViaSign: senderIdentityPub must be ${ED25519_PUB_LEN}B`,
    );
  }
  if (input.senderId.length === 0) {
    throw new SealedSenderError('sealSenderCertViaSign: senderId empty');
  }
  const body = encodeCertBody(input.senderId, input.senderIdentityPub, input.timestamp);
  const signature = await input.sign(body);
  if (signature.length !== ED25519_SIG_LEN) {
    throw new SealedSenderError(
      `sealSenderCertViaSign: sign() returned ${signature.length}B, expected ${ED25519_SIG_LEN}`,
    );
  }
  return {
    senderId: input.senderId,
    senderIdentityPub: input.senderIdentityPub,
    timestamp: input.timestamp,
    signature,
  };
}

/**
 * ECIES decrypt · sealed bytes → SenderCert (서명 검증 포함).
 *
 * The DH step (`shared = x25519(recipient_ed_to_x_priv, ek_pub)`) runs inside
 * `dh(peerPub)` — i.e., in the native identity module. The KDF, AEAD, and cert
 * signature verify all run in JS on the shared 32B secret.
 */
export async function eciesDecryptSenderCertViaDh(
  dh: (peerPub: Uint8Array) => Promise<Uint8Array>,
  encrypted: Uint8Array,
): Promise<SenderCert> {
  if (encrypted.length < ECIES_MIN_SEALED_LEN) {
    throw new SealedSenderInvalid('sealed cert: too short');
  }
  const ekPub = encrypted.subarray(0, ECIES_EK_PUB_LEN);
  const nonce = encrypted.subarray(ECIES_EK_PUB_LEN, ECIES_EK_PUB_LEN + ECIES_NONCE_LEN);
  const ct = encrypted.subarray(ECIES_EK_PUB_LEN + ECIES_NONCE_LEN);

  let shared: Uint8Array | null = null;
  let key: Uint8Array | null = null;
  let certBytes: Uint8Array | null = null;
  try {
    // ek_pub is a copy on the wire — pass a defensive copy so provider impls
    // that assume they own the input can safely mutate/zeroize.
    shared = await dh(new Uint8Array(ekPub));
    if (shared.length !== 32) {
      throw new SealedSenderInvalid(`sealed cert: dh() returned ${shared.length}B, expected 32`);
    }
    key = hkdfSha256(shared, ZERO_SALT_32, HKDF_INFO_SEALED_SENDER, 32);

    const pt = aeadDecrypt(key, nonce, ct);
    if (pt === null) {
      throw new SealedSenderInvalid('sealed cert: AEAD tag verify failed');
    }
    certBytes = pt;

    const { cert, body } = decodeCertWire(certBytes);
    assertCertSignature(cert, body);
    return cert;
  } finally {
    if (shared !== null) zeroize(shared);
    if (key !== null) zeroize(key);
    if (certBytes !== null) zeroize(certBytes);
  }
}

/**
 * Provider-based sealSender · Alice 측. Replaces `sealSender` for callers that
 * only hold an IdentityKeyProvider (hardware-backed priv).
 *
 * Wire is bit-identical to `sealSender(...)` for the same inputs.
 */
export interface SealSenderViaProviderInput {
  recipientId: string;
  recipientIdentityPub: Uint8Array; // 32B Ed25519
  senderId: string;
  senderIdentityPub: Uint8Array; // 32B Ed25519
  /** Signs SenderCert canonical body · usually `identityProvider.sign.bind(identityProvider)`. */
  senderSign: (message: Uint8Array) => Promise<Uint8Array>;
  innerEnvelopeBytes: Uint8Array;
  timestamp: number;
  messageId: Uint8Array;
  deliveryToken?: Uint8Array;
}

export async function sealSenderViaProvider(
  input: SealSenderViaProviderInput,
): Promise<Uint8Array> {
  if (input.messageId.length === 0) {
    throw new SealedSenderError('sealSenderViaProvider: messageId empty');
  }
  if (input.recipientId.length === 0) {
    throw new SealedSenderError('sealSenderViaProvider: recipientId empty');
  }
  const cert = await sealSenderCertViaSign({
    senderId: input.senderId,
    senderIdentityPub: input.senderIdentityPub,
    timestamp: input.timestamp,
    sign: input.senderSign,
  });

  const sealed = eciesEncryptSenderCert(input.recipientIdentityPub, cert);

  const outer: OuterEnvelope = {
    version: WIRE_VERSION_V1,
    recipientId: input.recipientId,
    timestamp: input.timestamp,
    messageId: input.messageId,
    encryptedSenderCert: sealed,
    innerEnvelope: input.innerEnvelopeBytes,
    ...(input.deliveryToken !== undefined && { deliveryToken: input.deliveryToken }),
  };
  return encodeOuterEnvelope(outer);
}

/**
 * Provider-based unsealSender · Bob 측. Replaces `unsealSender` for callers
 * that only hold an IdentityKeyProvider.
 *
 * `dh(peerPub)` MUST implement `x25519(recipient_ed_to_x_priv, peerPub)` — the
 * exact operation exposed by BinuIdentity native module's `computeDh`.
 */
export async function unsealSenderViaProvider(
  outerEnvelopeBytes: Uint8Array,
  dh: (peerPub: Uint8Array) => Promise<Uint8Array>,
): Promise<UnsealResult> {
  const outer = decodeOuterEnvelope(outerEnvelopeBytes);
  const cert = await eciesDecryptSenderCertViaDh(dh, outer.encryptedSenderCert);
  const result: UnsealResult = {
    cert,
    innerEnvelopeBytes: outer.innerEnvelope,
    recipientId: outer.recipientId,
    timestamp: typeof outer.timestamp === 'bigint' ? Number(outer.timestamp) : outer.timestamp,
    messageId: outer.messageId,
  };
  if (outer.deliveryToken !== undefined) {
    result.deliveryToken = outer.deliveryToken;
  }
  return result;
}
