/**
 * Sealed Sender · golden test (PROTOCOL_SPEC § 8).
 *
 * ⚠ Signal libsignal-service의 SealedSessionCipher 골든 벡터는 · Signal의 사설 인증서
 *   (server certificate + sender certificate 이중 서명)에 강결합되어 있다.
 *   BINU는 발신자 서명 단일(§1.5 · "자체 서명 · delivery_token") 정책이라 · 바이너리 호환 불가.
 *   따라서 자체 대칭 라운드트립 · fail-closed · 태퍼 · 다른 recipient 커버로 검증한다.
 *
 * 커버리지 (Task spec M6):
 *   1. sealSenderCert · 서명 검증 통과
 *   2. ECIES round-trip · Alice ↔ Bob
 *   3. ECIES tamper detection · ciphertext bit flip → SealedSenderInvalid
 *   4. ECIES wrong recipient · Carol의 priv로 복호 시도 → SealedSenderInvalid
 *   5. sealSender/unsealSender full round-trip · OuterEnvelope 왕복
 *   6. Malformed cert signature · 다른 키로 서명한 cert 봉인 → SealedSenderInvalid
 *   7. Wrong version byte · outer envelope corrupt → InvalidWireFormat 전파
 *   8. generateDeliveryToken · 32B random
 *   9. Empty innerEnvelope round-trip
 *  10. Large (10KB) innerEnvelope round-trip
 *  11. 다른 sender priv로 서명한 cert · recipient는 봉인 열어도 서명검증 실패
 *  12. 봉인 EK_pub bit flip · SealedSenderInvalid (AEAD tag or 다른 shared key)
 *  13. 봉인 nonce bit flip · SealedSenderInvalid
 *  14. 봉인 truncation · SealedSenderInvalid
 */

import { ed25519GenerateKeyPair, ed25519Sign } from '@/crypto/normal/primitives';
import {
  SealedSenderError,
  SealedSenderInvalid,
  eciesDecryptSenderCert,
  eciesEncryptSenderCert,
  generateDeliveryToken,
  sealSender,
  sealSenderCert,
  unsealSender,
  type SenderCert,
} from '@/crypto/normal/sealed-sender';
import { InvalidWireFormat, WIRE_VERSION_V1, decodeOuterEnvelope } from '@/crypto/normal/wire';

// ─── helpers ────────────────────────────────────────────────────────

function bytes(size: number, fill: number): Uint8Array {
  const b = new Uint8Array(size);
  b.fill(fill);
  return b;
}

function expectBytesEq(a: Uint8Array, b: Uint8Array): void {
  expect(a.length).toBe(b.length);
  for (let i = 0; i < a.length; i++) {
    expect(a[i]).toBe(b[i]);
  }
}

interface Party {
  edPriv: Uint8Array;
  edPub: Uint8Array;
  id: string;
}

function makeParty(id: string): Party {
  const kp = ed25519GenerateKeyPair();
  return { edPriv: kp.priv, edPub: kp.pub, id };
}

/**
 * Canonical body 재구성 · 테스트에서 서명 수동 검증용
 * (구현과 동일 규칙 · uint16_be(len) || utf8(id) || pub || int64_be(ts))
 */
function canonicalBody(
  senderId: string,
  senderIdentityPub: Uint8Array,
  timestamp: number,
): Uint8Array {
  const idBytes = new TextEncoder().encode(senderId);
  const out = new Uint8Array(2 + idBytes.length + 32 + 8);
  out[0] = (idBytes.length >>> 8) & 0xff;
  out[1] = idBytes.length & 0xff;
  out.set(idBytes, 2);
  out.set(senderIdentityPub, 2 + idBytes.length);
  const hi = Math.floor(timestamp / 0x1_0000_0000);
  const lo = timestamp >>> 0;
  const base = 2 + idBytes.length + 32;
  out[base + 0] = (hi >>> 24) & 0xff;
  out[base + 1] = (hi >>> 16) & 0xff;
  out[base + 2] = (hi >>> 8) & 0xff;
  out[base + 3] = hi & 0xff;
  out[base + 4] = (lo >>> 24) & 0xff;
  out[base + 5] = (lo >>> 16) & 0xff;
  out[base + 6] = (lo >>> 8) & 0xff;
  out[base + 7] = lo & 0xff;
  return out;
}

// ─── 1. sealSenderCert · signature verify ─────────────────────────

describe('sealed-sender · SenderCert', () => {
  it('sealSenderCert produces a signature valid over canonical body', () => {
    const alice = makeParty('user-alice@binu');
    const ts = 1_700_000_000_123;
    const cert = sealSenderCert({
      senderId: alice.id,
      senderIdentityPriv: alice.edPriv,
      senderIdentityPub: alice.edPub,
      timestamp: ts,
    });
    expect(cert.senderId).toBe(alice.id);
    expect(cert.timestamp).toBe(ts);
    expectBytesEq(cert.senderIdentityPub, alice.edPub);
    expect(cert.signature.length).toBe(64);

    // Manual verify with @noble via primitives — using ed25519Verify indirectly
    // through ed25519Sign of same message and length check is not enough, so use
    // eciesEncrypt/Decrypt (which asserts signature) as ground truth: encrypt +
    // decrypt with the paired recipient key, and confirm round-trip yields same fields.
    const bob = makeParty('user-bob@binu');
    const sealed = eciesEncryptSenderCert(bob.edPub, cert);
    const decoded = eciesDecryptSenderCert(bob.edPriv, sealed);
    expect(decoded.senderId).toBe(alice.id);
    expectBytesEq(decoded.senderIdentityPub, alice.edPub);
    expect(decoded.timestamp).toBe(ts);
    expectBytesEq(decoded.signature, cert.signature);

    // Sanity: signature is deterministic Ed25519 · same body should verify.
    // We reconstruct body and re-sign, confirming byte-level equality
    // (Ed25519 is deterministic RFC 8032 · same priv+msg = same sig).
    const body = canonicalBody(alice.id, alice.edPub, ts);
    const resigned = ed25519Sign(alice.edPriv, body);
    expectBytesEq(resigned, cert.signature);
  });

  it('rejects empty senderId', () => {
    const alice = makeParty('x');
    expect(() =>
      sealSenderCert({
        senderId: '',
        senderIdentityPriv: alice.edPriv,
        senderIdentityPub: alice.edPub,
        timestamp: 1,
      }),
    ).toThrow(SealedSenderError);
  });
});

// ─── 2. ECIES round-trip ─────────────────────────────────────────

describe('sealed-sender · ECIES', () => {
  it('round-trip · Alice encrypts cert for Bob, Bob decrypts', () => {
    const alice = makeParty('alice');
    const bob = makeParty('bob');
    const cert = sealSenderCert({
      senderId: alice.id,
      senderIdentityPriv: alice.edPriv,
      senderIdentityPub: alice.edPub,
      timestamp: 111,
    });
    const sealed = eciesEncryptSenderCert(bob.edPub, cert);

    // sealed layout: 32B ek_pub || 12B nonce || ct(with 16B tag)
    expect(sealed.length).toBeGreaterThanOrEqual(32 + 12 + 16);
    // ek_pub is public · so it must not be all zeros
    expect(sealed.slice(0, 32).every((b) => b === 0)).toBe(false);

    const decoded = eciesDecryptSenderCert(bob.edPriv, sealed);
    expect(decoded.senderId).toBe(alice.id);
    expect(decoded.timestamp).toBe(111);
    expectBytesEq(decoded.senderIdentityPub, alice.edPub);
    expectBytesEq(decoded.signature, cert.signature);
  });

  // ─── 3. Tamper: ciphertext bit flip ─────────────────────────────
  it('tamper · flip bit in ciphertext → SealedSenderInvalid', () => {
    const alice = makeParty('alice');
    const bob = makeParty('bob');
    const cert = sealSenderCert({
      senderId: alice.id,
      senderIdentityPriv: alice.edPriv,
      senderIdentityPub: alice.edPub,
      timestamp: 222,
    });
    const sealed = eciesEncryptSenderCert(bob.edPub, cert);
    // Flip first ct byte (after ek_pub + nonce = 44).
    const tampered = sealed.slice();
    tampered[44] = (tampered[44] as number) ^ 0x01;
    expect(() => eciesDecryptSenderCert(bob.edPriv, tampered)).toThrow(SealedSenderInvalid);
  });

  // ─── 4. Wrong recipient ────────────────────────────────────────
  it('wrong recipient · Carol cannot decrypt · SealedSenderInvalid', () => {
    const alice = makeParty('alice');
    const bob = makeParty('bob');
    const carol = makeParty('carol');
    const cert = sealSenderCert({
      senderId: alice.id,
      senderIdentityPriv: alice.edPriv,
      senderIdentityPub: alice.edPub,
      timestamp: 333,
    });
    const sealed = eciesEncryptSenderCert(bob.edPub, cert);
    expect(() => eciesDecryptSenderCert(carol.edPriv, sealed)).toThrow(SealedSenderInvalid);
  });

  // ─── 12. EK pub bit flip ────────────────────────────────────────
  it('tamper · flip bit in ek_pub → SealedSenderInvalid', () => {
    const alice = makeParty('alice');
    const bob = makeParty('bob');
    const cert = sealSenderCert({
      senderId: alice.id,
      senderIdentityPriv: alice.edPriv,
      senderIdentityPub: alice.edPub,
      timestamp: 400,
    });
    const sealed = eciesEncryptSenderCert(bob.edPub, cert);
    const tampered = sealed.slice();
    tampered[0] = (tampered[0] as number) ^ 0x80;
    expect(() => eciesDecryptSenderCert(bob.edPriv, tampered)).toThrow(SealedSenderInvalid);
  });

  // ─── 13. Nonce bit flip ─────────────────────────────────────────
  it('tamper · flip bit in nonce → SealedSenderInvalid', () => {
    const alice = makeParty('alice');
    const bob = makeParty('bob');
    const cert = sealSenderCert({
      senderId: alice.id,
      senderIdentityPriv: alice.edPriv,
      senderIdentityPub: alice.edPub,
      timestamp: 401,
    });
    const sealed = eciesEncryptSenderCert(bob.edPub, cert);
    const tampered = sealed.slice();
    tampered[32] = (tampered[32] as number) ^ 0x01;
    expect(() => eciesDecryptSenderCert(bob.edPriv, tampered)).toThrow(SealedSenderInvalid);
  });

  // ─── 14. Truncation ─────────────────────────────────────────────
  it('malformed · sealed cert too short → SealedSenderInvalid', () => {
    const bob = makeParty('bob');
    const tooShort = new Uint8Array(20);
    expect(() => eciesDecryptSenderCert(bob.edPriv, tooShort)).toThrow(SealedSenderInvalid);
  });
});

// ─── 5. Full sealSender / unsealSender round-trip ───────────────

describe('sealed-sender · sealSender/unsealSender', () => {
  it('round-trip · full OuterEnvelope wrap and unwrap', () => {
    const alice = makeParty('user-alice@binu');
    const bob = makeParty('user-bob@binu');
    const messageId = bytes(16, 0xa5);
    const innerBytes = bytes(200, 0xee);
    const deliveryToken = generateDeliveryToken();
    const ts = 1_700_000_000_555;

    const wire = sealSender({
      recipientId: bob.id,
      recipientIdentityPub: bob.edPub,
      senderId: alice.id,
      senderIdentityPub: alice.edPub,
      senderIdentityPriv: alice.edPriv,
      innerEnvelopeBytes: innerBytes,
      timestamp: ts,
      messageId,
      deliveryToken,
    });

    // First byte must be the wire version.
    expect(wire[0]).toBe(WIRE_VERSION_V1);

    // Server can see (recipient, timestamp, messageId, sealed cert opaque, inner opaque, token)
    const outer = decodeOuterEnvelope(wire);
    expect(outer.recipientId).toBe(bob.id);
    expect(outer.timestamp).toBe(ts);
    expectBytesEq(outer.messageId, messageId);
    expect(outer.encryptedSenderCert.length).toBeGreaterThan(32 + 12 + 16);
    expectBytesEq(outer.innerEnvelope, innerBytes);
    expect(outer.deliveryToken).toBeDefined();
    expectBytesEq(outer.deliveryToken as Uint8Array, deliveryToken);

    // Bob unseals
    const result = unsealSender(wire, bob.edPriv);
    expect(result.recipientId).toBe(bob.id);
    expect(result.timestamp).toBe(ts);
    expectBytesEq(result.messageId, messageId);
    expectBytesEq(result.innerEnvelopeBytes, innerBytes);
    expect(result.cert.senderId).toBe(alice.id);
    expectBytesEq(result.cert.senderIdentityPub, alice.edPub);
    expect(result.cert.timestamp).toBe(ts);
    expect(result.cert.signature.length).toBe(64);
    expect(result.deliveryToken).toBeDefined();
    expectBytesEq(result.deliveryToken as Uint8Array, deliveryToken);
  });

  // ─── 9. Minimal-size innerEnvelope ─────────────────────────────
  // Note: the outer wire codec (§12.3) treats inner_envelope as a required
  // non-empty bytes field · proto3 collapses empty bytes to "absent" which the
  // codec rejects with InvalidWireFormat. sealed-sender therefore cannot carry
  // a 0-byte inner envelope · verify both directions of that guardrail.
  it('edge · 1-byte innerEnvelope round-trips (smallest valid inner)', () => {
    const alice = makeParty('alice');
    const bob = makeParty('bob');
    const wire = sealSender({
      recipientId: bob.id,
      recipientIdentityPub: bob.edPub,
      senderId: alice.id,
      senderIdentityPub: alice.edPub,
      senderIdentityPriv: alice.edPriv,
      innerEnvelopeBytes: new Uint8Array([0x7f]),
      timestamp: 1,
      messageId: bytes(16, 0x11),
    });
    const result = unsealSender(wire, bob.edPriv);
    expect(result.innerEnvelopeBytes.length).toBe(1);
    expect(result.innerEnvelopeBytes[0]).toBe(0x7f);
  });

  it('edge · 0-byte innerEnvelope rejected by outer wire codec (InvalidWireFormat)', () => {
    const alice = makeParty('alice');
    const bob = makeParty('bob');
    // sealSender encodes fine (proto encoder allows empty bytes),
    // but decode side treats empty bytes as absent and refuses.
    const wire = sealSender({
      recipientId: bob.id,
      recipientIdentityPub: bob.edPub,
      senderId: alice.id,
      senderIdentityPub: alice.edPub,
      senderIdentityPriv: alice.edPriv,
      innerEnvelopeBytes: new Uint8Array(0),
      timestamp: 1,
      messageId: bytes(16, 0x11),
    });
    expect(() => unsealSender(wire, bob.edPriv)).toThrow(InvalidWireFormat);
  });

  // ─── 10. Large innerEnvelope ────────────────────────────────────
  it('edge · 10KB innerEnvelope round-trip', () => {
    const alice = makeParty('alice');
    const bob = makeParty('bob');
    const inner = new Uint8Array(10 * 1024);
    for (let i = 0; i < inner.length; i++) inner[i] = i & 0xff;
    const wire = sealSender({
      recipientId: bob.id,
      recipientIdentityPub: bob.edPub,
      senderId: alice.id,
      senderIdentityPub: alice.edPub,
      senderIdentityPriv: alice.edPriv,
      innerEnvelopeBytes: inner,
      timestamp: 2,
      messageId: bytes(16, 0x22),
    });
    const result = unsealSender(wire, bob.edPriv);
    expectBytesEq(result.innerEnvelopeBytes, inner);
  });

  it('sealSender without deliveryToken · outer.deliveryToken absent', () => {
    const alice = makeParty('alice');
    const bob = makeParty('bob');
    const wire = sealSender({
      recipientId: bob.id,
      recipientIdentityPub: bob.edPub,
      senderId: alice.id,
      senderIdentityPub: alice.edPub,
      senderIdentityPriv: alice.edPriv,
      innerEnvelopeBytes: bytes(64, 0x33),
      timestamp: 3,
      messageId: bytes(16, 0x33),
    });
    const outer = decodeOuterEnvelope(wire);
    expect(outer.deliveryToken).toBeUndefined();
    const result = unsealSender(wire, bob.edPriv);
    expect(result.deliveryToken).toBeUndefined();
  });
});

// ─── 6. Cert signature forgery ──────────────────────────────────

describe('sealed-sender · signature forgery rejected', () => {
  it('cert with signature from wrong key · unsealSender rejects', () => {
    const alice = makeParty('alice');
    const attacker = makeParty('mallory');
    const bob = makeParty('bob');

    // Attacker builds a cert claiming to be Alice's senderIdentityPub, but signs
    // with their own private key. The signature will not verify under Alice's pub.
    const ts = 42;
    // Manually construct — sealSenderCert always uses its own priv, so we craft.
    const forgedCert: SenderCert = {
      senderId: alice.id,
      senderIdentityPub: alice.edPub, // claim Alice
      timestamp: ts,
      // Sign canonical body with attacker's key (won't verify under Alice's pub)
      signature: ed25519Sign(attacker.edPriv, canonicalBody(alice.id, alice.edPub, ts)),
    };
    const sealed = eciesEncryptSenderCert(bob.edPub, forgedCert);
    expect(() => eciesDecryptSenderCert(bob.edPriv, sealed)).toThrow(SealedSenderInvalid);
  });

  it('cert whose senderIdentityPub differs from signing key · rejected', () => {
    const alice = makeParty('alice');
    const other = makeParty('other');
    const bob = makeParty('bob');
    const ts = 43;
    // Cert says pub = alice.pub but is signed with other.priv.
    const cert: SenderCert = {
      senderId: alice.id,
      senderIdentityPub: alice.edPub,
      timestamp: ts,
      signature: ed25519Sign(other.edPriv, canonicalBody(alice.id, alice.edPub, ts)),
    };
    const sealed = eciesEncryptSenderCert(bob.edPub, cert);
    expect(() => eciesDecryptSenderCert(bob.edPriv, sealed)).toThrow(SealedSenderInvalid);
  });
});

// ─── 7. Wrong version byte on outer envelope ────────────────────

describe('sealed-sender · outer envelope wire failures', () => {
  it('corrupted version byte → InvalidWireFormat (not SealedSenderInvalid)', () => {
    const alice = makeParty('alice');
    const bob = makeParty('bob');
    const wire = sealSender({
      recipientId: bob.id,
      recipientIdentityPub: bob.edPub,
      senderId: alice.id,
      senderIdentityPub: alice.edPub,
      senderIdentityPriv: alice.edPriv,
      innerEnvelopeBytes: bytes(32, 0x77),
      timestamp: 77,
      messageId: bytes(16, 0x77),
    });
    const bad = wire.slice();
    bad[0] = 0xff; // unknown version
    expect(() => unsealSender(bad, bob.edPriv)).toThrow(InvalidWireFormat);
  });

  it('truncated wire → InvalidWireFormat', () => {
    const bob = makeParty('bob');
    expect(() => unsealSender(new Uint8Array([WIRE_VERSION_V1]), bob.edPriv)).toThrow(
      InvalidWireFormat,
    );
  });
});

// ─── 8. generateDeliveryToken ───────────────────────────────────

describe('sealed-sender · deliveryToken', () => {
  it('generateDeliveryToken returns 32B random', () => {
    const t1 = generateDeliveryToken();
    const t2 = generateDeliveryToken();
    expect(t1.length).toBe(32);
    expect(t2.length).toBe(32);
    // Two 32B random tokens should differ.
    let differ = false;
    for (let i = 0; i < 32; i++) {
      if (t1[i] !== t2[i]) {
        differ = true;
        break;
      }
    }
    expect(differ).toBe(true);
    // Not all zero
    expect(t1.every((b) => b === 0)).toBe(false);
  });
});

// ─── 11. Cross-party non-verification ───────────────────────────

describe('sealed-sender · cross-party isolation', () => {
  it("Alice's cert does not verify against Bob's identity_pub (senderIdentityPub swap)", () => {
    const alice = makeParty('alice');
    const bob = makeParty('bob');
    const carol = makeParty('carol');
    const ts = 555;

    // Cert signed by Alice for Alice — valid.
    const cert = sealSenderCert({
      senderId: alice.id,
      senderIdentityPriv: alice.edPriv,
      senderIdentityPub: alice.edPub,
      timestamp: ts,
    });

    // Swap the embedded senderIdentityPub to Bob's pub · signature no longer verifies.
    const swapped: SenderCert = {
      ...cert,
      senderIdentityPub: bob.edPub,
    };
    const sealed = eciesEncryptSenderCert(carol.edPub, swapped);
    expect(() => eciesDecryptSenderCert(carol.edPriv, sealed)).toThrow(SealedSenderInvalid);
  });

  it('cert with senderId modified after signing · signature fails', () => {
    const alice = makeParty('alice');
    const bob = makeParty('bob');
    const ts = 666;
    const cert = sealSenderCert({
      senderId: alice.id,
      senderIdentityPriv: alice.edPriv,
      senderIdentityPub: alice.edPub,
      timestamp: ts,
    });
    // Modify senderId · same signature will no longer cover the new canonical body.
    const modified: SenderCert = { ...cert, senderId: 'attacker' };
    const sealed = eciesEncryptSenderCert(bob.edPub, modified);
    expect(() => eciesDecryptSenderCert(bob.edPriv, sealed)).toThrow(SealedSenderInvalid);
  });
});
