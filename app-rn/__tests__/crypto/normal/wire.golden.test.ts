/**
 * Wire format round-trip + validation tests · Signal Protocol port.
 * PROTOCOL_SPEC § 12.
 *
 * Fixture sizes match spec (32B keys · 64B signatures · 16B UUIDs · 12B AES
 * nonce · 32B SHA-256 digest) so any accidental byte-order or wrapping bug
 * shows up as a mismatch rather than passing silently.
 */

import {
  InvalidWireFormat,
  WIRE_VERSION_V1,
  decodeInnerEnvelope,
  decodeMediaBody,
  decodeOuterEnvelope,
  decodePreKeyBundle,
  decodeSenderCert,
  encodeInnerEnvelope,
  encodeMediaBody,
  encodeOuterEnvelope,
  encodePreKeyBundle,
  encodeSenderCert,
  type GroupPayload,
  type InnerEnvelope,
  type MediaBody,
  type OneToOnePayload,
  type OuterEnvelope,
  type PreKeyBundle,
  type SenderCert,
} from '@/crypto/normal/wire';

// ---------------------------------------------------------------------------
// Fixture helpers
// ---------------------------------------------------------------------------

function bytes(size: number, fill: number): Uint8Array {
  const b = new Uint8Array(size);
  b.fill(fill);
  return b;
}

function bytesFrom(values: number[]): Uint8Array {
  return new Uint8Array(values);
}

function expectBytesEq(a: Uint8Array, b: Uint8Array): void {
  expect(a.length).toBe(b.length);
  for (let i = 0; i < a.length; i++) {
    expect(a[i]).toBe(b[i]);
  }
}

// ---------------------------------------------------------------------------
// OuterEnvelope
// ---------------------------------------------------------------------------

describe('wire · OuterEnvelope', () => {
  const fixture: OuterEnvelope = {
    version: WIRE_VERSION_V1,
    recipientId: 'user-bob@binu',
    timestamp: 1_700_000_000_000,
    messageId: bytes(16, 0xa1), // 16B UUID
    encryptedSenderCert: bytes(160, 0xc5),
    innerEnvelope: bytes(256, 0xee),
    deliveryToken: bytes(48, 0xd7),
  };

  it('round-trips including version prefix byte', () => {
    const wire = encodeOuterEnvelope(fixture);
    expect(wire[0]).toBe(WIRE_VERSION_V1);
    const decoded = decodeOuterEnvelope(wire);
    expect(decoded.version).toBe(WIRE_VERSION_V1);
    expect(decoded.recipientId).toBe(fixture.recipientId);
    expect(decoded.timestamp).toBe(fixture.timestamp);
    expectBytesEq(decoded.messageId, fixture.messageId);
    expectBytesEq(decoded.encryptedSenderCert, fixture.encryptedSenderCert);
    expectBytesEq(decoded.innerEnvelope, fixture.innerEnvelope);
    expect(decoded.deliveryToken).toBeDefined();
    expectBytesEq(decoded.deliveryToken as Uint8Array, fixture.deliveryToken as Uint8Array);
  });

  it('round-trips without optional delivery_token', () => {
    const noToken: OuterEnvelope = { ...fixture };
    delete noToken.deliveryToken;
    const wire = encodeOuterEnvelope(noToken);
    const decoded = decodeOuterEnvelope(wire);
    expect(decoded.deliveryToken).toBeUndefined();
  });

  it('rejects unknown wire version byte', () => {
    const wire = encodeOuterEnvelope(fixture);
    const tampered = new Uint8Array(wire);
    tampered[0] = 0x02; // v2 not defined in Phase 1
    expect(() => decodeOuterEnvelope(tampered)).toThrow(InvalidWireFormat);
  });

  it('rejects encode with wrong internal version', () => {
    const bad: OuterEnvelope = { ...fixture, version: 2 };
    expect(() => encodeOuterEnvelope(bad)).toThrow(InvalidWireFormat);
  });

  it('rejects wire bytes that are too short', () => {
    expect(() => decodeOuterEnvelope(new Uint8Array(0))).toThrow(InvalidWireFormat);
    expect(() => decodeOuterEnvelope(new Uint8Array([0x01]))).toThrow(InvalidWireFormat);
  });

  it('rejects payload with missing recipient_id', () => {
    // Encode a valid envelope, then re-encode without recipient_id via
    // constructing a minimal protobuf directly: easier — decode a valid
    // outer envelope where recipient is empty by tampering the fixture.
    const bad: OuterEnvelope = { ...fixture, recipientId: '' };
    expect(() => encodeOuterEnvelope(bad)).toThrow(InvalidWireFormat);
  });

  it('rejects corrupted body bytes', () => {
    const wire = encodeOuterEnvelope(fixture);
    // Zero out mid-payload — protobuf tag/varint corruption
    const corrupt = new Uint8Array(wire);
    for (let i = 3; i < Math.min(corrupt.length, 12); i++) corrupt[i] = 0xff;
    // Either protobuf decoder throws (wrapped) or field validation catches it.
    expect(() => decodeOuterEnvelope(corrupt)).toThrow(InvalidWireFormat);
  });

  it('decoded recipient_id survives non-ASCII UTF-8', () => {
    const utf8: OuterEnvelope = { ...fixture, recipientId: '테스트-유저@binu' };
    const wire = encodeOuterEnvelope(utf8);
    const decoded = decodeOuterEnvelope(wire);
    expect(decoded.recipientId).toBe('테스트-유저@binu');
  });
});

// ---------------------------------------------------------------------------
// InnerEnvelope
// ---------------------------------------------------------------------------

describe('wire · InnerEnvelope · one_to_one', () => {
  const one: OneToOnePayload = {
    ekPub: bytes(32, 0x11),
    oneTimePrekeyId: 4242,
    dhPub: bytes(32, 0x22),
    previousCounter: 0,
    messageNumber: 7,
    ciphertext: bytes(128, 0xef), // includes 16B GCM tag
  };

  it('round-trips first-message payload with all optionals', () => {
    const wire = encodeInnerEnvelope({ oneToOne: one });
    const decoded = decodeInnerEnvelope(wire);
    expect(decoded.oneToOne).toBeDefined();
    expect(decoded.group).toBeUndefined();
    const p = decoded.oneToOne!;
    expectBytesEq(p.ekPub as Uint8Array, one.ekPub as Uint8Array);
    expect(p.oneTimePrekeyId).toBe(one.oneTimePrekeyId);
    expectBytesEq(p.dhPub, one.dhPub);
    expect(p.previousCounter).toBe(0);
    expect(p.messageNumber).toBe(7);
    expectBytesEq(p.ciphertext, one.ciphertext);
  });

  it('round-trips follow-up payload without X3DH optionals', () => {
    const follow: OneToOnePayload = {
      dhPub: bytes(32, 0x33),
      previousCounter: 12,
      messageNumber: 3,
      ciphertext: bytes(64, 0xab),
    };
    const wire = encodeInnerEnvelope({ oneToOne: follow });
    const decoded = decodeInnerEnvelope(wire);
    expect(decoded.oneToOne).toBeDefined();
    expect(decoded.oneToOne!.ekPub).toBeUndefined();
    expect(decoded.oneToOne!.oneTimePrekeyId).toBeUndefined();
    expect(decoded.oneToOne!.previousCounter).toBe(12);
    expect(decoded.oneToOne!.messageNumber).toBe(3);
  });

  it('rejects payload with missing dh_pub in one-to-one', () => {
    // dh_pub is required · encode side check
    const bad = { oneToOne: { ...one, dhPub: undefined as unknown as Uint8Array } };
    expect(() => encodeInnerEnvelope(bad as InnerEnvelope)).toThrow(InvalidWireFormat);
  });
});

describe('wire · InnerEnvelope · group', () => {
  const grp: GroupPayload = {
    groupId: 'grp-01HZY',
    senderId: 'user-alice@binu',
    messageNumber: 42,
    ciphertext: bytes(96, 0x77),
    signature: bytes(64, 0x99), // Ed25519 raw
  };

  it('round-trips group payload', () => {
    const wire = encodeInnerEnvelope({ group: grp });
    const decoded = decodeInnerEnvelope(wire);
    expect(decoded.group).toBeDefined();
    expect(decoded.oneToOne).toBeUndefined();
    const g = decoded.group!;
    expect(g.groupId).toBe(grp.groupId);
    expect(g.senderId).toBe(grp.senderId);
    expect(g.messageNumber).toBe(grp.messageNumber);
    expectBytesEq(g.ciphertext, grp.ciphertext);
    expectBytesEq(g.signature, grp.signature);
  });

  it('rejects both variants set (oneof invariant)', () => {
    const both = {
      oneToOne: {
        dhPub: bytes(32, 1),
        previousCounter: 0,
        messageNumber: 0,
        ciphertext: bytes(1, 0),
      },
      group: grp,
    };
    expect(() => encodeInnerEnvelope(both as InnerEnvelope)).toThrow(InvalidWireFormat);
  });

  it('rejects neither variant set (oneof invariant)', () => {
    expect(() => encodeInnerEnvelope({} as InnerEnvelope)).toThrow(InvalidWireFormat);
  });

  it('rejects garbage bytes', () => {
    expect(() => decodeInnerEnvelope(bytesFrom([0xff, 0xff, 0xff, 0xff]))).toThrow(
      InvalidWireFormat,
    );
  });
});

// ---------------------------------------------------------------------------
// PreKeyBundle
// ---------------------------------------------------------------------------

describe('wire · PreKeyBundle', () => {
  const bundle: PreKeyBundle = {
    userId: 'user-bob@binu',
    identityPub: bytes(32, 0xb0), // Ed25519
    signedPrekeyPub: bytes(32, 0xb1), // X25519
    signedPrekeySignature: bytes(64, 0xb2), // Ed25519 sig
    oneTimePrekeyPub: bytes(32, 0xb3),
    oneTimePrekeyId: 91,
    signedPrekeyTimestamp: 1_700_000_000_000,
  };

  it('round-trips fully populated bundle', () => {
    const wire = encodePreKeyBundle(bundle);
    const decoded = decodePreKeyBundle(wire);
    expect(decoded.userId).toBe(bundle.userId);
    expectBytesEq(decoded.identityPub, bundle.identityPub);
    expectBytesEq(decoded.signedPrekeyPub, bundle.signedPrekeyPub);
    expectBytesEq(decoded.signedPrekeySignature, bundle.signedPrekeySignature);
    expectBytesEq(decoded.oneTimePrekeyPub as Uint8Array, bundle.oneTimePrekeyPub as Uint8Array);
    expect(decoded.oneTimePrekeyId).toBe(91);
    expect(decoded.signedPrekeyTimestamp).toBe(bundle.signedPrekeyTimestamp);
  });

  it('round-trips bundle with drained one-time prekey inventory', () => {
    const drained: PreKeyBundle = { ...bundle };
    delete drained.oneTimePrekeyPub;
    delete drained.oneTimePrekeyId;
    const wire = encodePreKeyBundle(drained);
    const decoded = decodePreKeyBundle(wire);
    expect(decoded.oneTimePrekeyPub).toBeUndefined();
    expect(decoded.oneTimePrekeyId).toBeUndefined();
  });

  it('rejects missing identity_pub on encode', () => {
    const bad: PreKeyBundle = { ...bundle, identityPub: undefined as unknown as Uint8Array };
    expect(() => encodePreKeyBundle(bad)).toThrow(InvalidWireFormat);
  });

  it('rejects garbage bytes', () => {
    expect(() => decodePreKeyBundle(bytesFrom([0xff, 0xee, 0xdd]))).toThrow(InvalidWireFormat);
  });
});

// ---------------------------------------------------------------------------
// MediaBody
// ---------------------------------------------------------------------------

describe('wire · MediaBody', () => {
  const media: MediaBody = {
    contentType: 'image/jpeg',
    originalSize: 1_234_567,
    attachmentId: 'att-01HZYQ',
    digest: bytes(32, 0x5a), // SHA-256
    mediaKey: bytes(32, 0x6b),
    mediaNonce: bytes(12, 0x7c), // AES-GCM nonce
    thumbnail: {
      inlineBlob: bytes(2048, 0x88),
      width: 320,
      height: 240,
    },
    caption: '테스트 · 사진 · caption',
  };

  it('round-trips with thumbnail + caption', () => {
    const wire = encodeMediaBody(media);
    const decoded = decodeMediaBody(wire);
    expect(decoded.contentType).toBe('image/jpeg');
    expect(decoded.originalSize).toBe(1_234_567);
    expect(decoded.attachmentId).toBe('att-01HZYQ');
    expectBytesEq(decoded.digest, media.digest);
    expectBytesEq(decoded.mediaKey, media.mediaKey);
    expectBytesEq(decoded.mediaNonce, media.mediaNonce);
    expect(decoded.thumbnail).toBeDefined();
    expectBytesEq(decoded.thumbnail!.inlineBlob, media.thumbnail!.inlineBlob);
    expect(decoded.thumbnail!.width).toBe(320);
    expect(decoded.thumbnail!.height).toBe(240);
    expect(decoded.caption).toBe(media.caption);
  });

  it('round-trips minimal body without thumbnail or caption', () => {
    const minimal: MediaBody = {
      contentType: 'application/pdf',
      originalSize: 512,
      attachmentId: 'att-min',
      digest: bytes(32, 0x01),
      mediaKey: bytes(32, 0x02),
      mediaNonce: bytes(12, 0x03),
    };
    const wire = encodeMediaBody(minimal);
    const decoded = decodeMediaBody(wire);
    expect(decoded.thumbnail).toBeUndefined();
    expect(decoded.caption).toBeUndefined();
  });

  it('rejects missing digest', () => {
    const bad: MediaBody = { ...media, digest: undefined as unknown as Uint8Array };
    expect(() => encodeMediaBody(bad)).toThrow(InvalidWireFormat);
  });
});

// ---------------------------------------------------------------------------
// SenderCert
// ---------------------------------------------------------------------------

describe('wire · SenderCert', () => {
  const cert: SenderCert = {
    senderId: 'user-alice@binu',
    senderIdentityPub: bytes(32, 0xaa), // Ed25519
    timestamp: 1_700_000_042_000,
    signature: bytes(64, 0xbb),
  };

  it('round-trips sender certificate', () => {
    const wire = encodeSenderCert(cert);
    const decoded = decodeSenderCert(wire);
    expect(decoded.senderId).toBe(cert.senderId);
    expectBytesEq(decoded.senderIdentityPub, cert.senderIdentityPub);
    expect(decoded.timestamp).toBe(cert.timestamp);
    expectBytesEq(decoded.signature, cert.signature);
  });

  it('rejects missing sender_id', () => {
    const bad: SenderCert = { ...cert, senderId: '' };
    expect(() => encodeSenderCert(bad)).toThrow(InvalidWireFormat);
  });

  it('rejects garbage bytes', () => {
    expect(() => decodeSenderCert(bytesFrom([0xff, 0xff]))).toThrow(InvalidWireFormat);
  });
});

// ---------------------------------------------------------------------------
// End-to-end · nested encode: sealed cert bytes → OuterEnvelope → back
// ---------------------------------------------------------------------------

describe('wire · nested composition', () => {
  it('composes SenderCert bytes into OuterEnvelope round-trip', () => {
    const cert: SenderCert = {
      senderId: 'user-alice@binu',
      senderIdentityPub: bytes(32, 0x10),
      timestamp: 1_700_000_100_000,
      signature: bytes(64, 0x20),
    };
    const certBytes = encodeSenderCert(cert);

    const inner: InnerEnvelope = {
      oneToOne: {
        dhPub: bytes(32, 0x40),
        previousCounter: 0,
        messageNumber: 0,
        ciphertext: bytes(64, 0x50),
      },
    };
    const innerBytes = encodeInnerEnvelope(inner);

    const outer: OuterEnvelope = {
      version: WIRE_VERSION_V1,
      recipientId: 'user-bob@binu',
      timestamp: 1_700_000_200_000,
      messageId: bytes(16, 0x60),
      encryptedSenderCert: certBytes, // treated as opaque bytes at outer layer
      innerEnvelope: innerBytes,
    };
    const wire = encodeOuterEnvelope(outer);

    const decodedOuter = decodeOuterEnvelope(wire);
    expectBytesEq(decodedOuter.encryptedSenderCert, certBytes);
    expectBytesEq(decodedOuter.innerEnvelope, innerBytes);

    // Sealed sender in real use is ECIES-wrapped · here we just verify the
    // opaque cert bytes decode back into the same struct.
    const decodedCert = decodeSenderCert(decodedOuter.encryptedSenderCert);
    expect(decodedCert.senderId).toBe(cert.senderId);
    const decodedInner = decodeInnerEnvelope(decodedOuter.innerEnvelope);
    expect(decodedInner.oneToOne).toBeDefined();
    expect(decodedInner.oneToOne!.messageNumber).toBe(0);
  });
});
