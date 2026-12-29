/**
 * X25519 골든 벡터 · RFC 7748 §5.2, §6.1 (PROTOCOL_SPEC § 2.1).
 *
 * 참조:
 * - RFC 7748 §5.2 · Test vectors (scalar × u-coordinate → shared u)
 * - RFC 7748 §6.1 · Diffie-Hellman example (Alice/Bob keypair, shared secret K)
 *
 * 우리 primitive:
 *   `x25519Dh(priv, peerPub) → 32B shared secret`
 *   `x25519PubFromPriv(priv) → 32B public key`
 *
 * @noble/curves 의 clamp 는 내부 자동 · RFC 7748 §5 규격 준수.
 */

import { x25519Dh, x25519PubFromPriv } from '@/crypto/normal/primitives';

function hex(s: string): Uint8Array {
  const clean = s.replace(/\s+/g, '');
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}
function toHex(u: Uint8Array): string {
  return Array.from(u)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

describe('X25519 · RFC 7748 골든 벡터', () => {
  // ---------------------------------------------------------------------------
  // RFC 7748 §5.2 · Test vector 1 · scalar × u-coordinate
  //
  //   Input scalar:   a546e36bf0527c9d3b16154b82465edd62144c0ac1fc5a18506a2244ba449ac4
  //   Input u-coord:  e6db6867583030db3594c1a424b15f7c726624ec26b3353b10a903a6d0ab1c4c
  //   Output u-coord: c3da55379de9c6908e94ea4df28d084f32eccf03491c71f754b4075577a28552
  //
  // primitive · `x25519Dh(scalar, u)` 로 검증.
  // ---------------------------------------------------------------------------
  it('§5.2 · Test vector 1 · scalar × u-coordinate', () => {
    const scalar = hex('a546e36bf0527c9d3b16154b82465edd62144c0ac1fc5a18506a2244ba449ac4');
    const uCoord = hex('e6db6867583030db3594c1a424b15f7c726624ec26b3353b10a903a6d0ab1c4c');
    const expected = 'c3da55379de9c6908e94ea4df28d084f32eccf03491c71f754b4075577a28552';

    const out = x25519Dh(scalar, uCoord);
    expect(out.length).toBe(32);
    expect(toHex(out)).toBe(expected);
  });

  // ---------------------------------------------------------------------------
  // RFC 7748 §5.2 · Test vector 2
  //
  //   Input scalar:   4b66e9d4d1b4673c5ad22691957d6af5c11b6421e0ea01d42ca4169e7918ba0d
  //   Input u-coord:  e5210f12786811d3f4b7959d0538ae2c31dbe7106fc03c3efc4cd549c715a493
  //   Output u-coord: 95cbde9476e8907d7aade45cb4b873f88b595a68799fa152e6f8f7647aac7957
  // ---------------------------------------------------------------------------
  it('§5.2 · Test vector 2 · scalar × u-coordinate', () => {
    const scalar = hex('4b66e9d4d1b4673c5ad22691957d6af5c11b6421e0ea01d42ca4169e7918ba0d');
    const uCoord = hex('e5210f12786811d3f4b7959d0538ae2c31dbe7106fc03c3efc4cd549c715a493');
    const expected = '95cbde9476e8907d7aade45cb4b873f88b595a68799fa152e6f8f7647aac7957';

    const out = x25519Dh(scalar, uCoord);
    expect(toHex(out)).toBe(expected);
  });

  // ---------------------------------------------------------------------------
  // RFC 7748 §6.1 · Diffie-Hellman · X25519 end-to-end
  //
  //   Alice's private key, f:
  //     77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a
  //   Alice's public key, X25519(f, 9):
  //     8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a
  //   Bob's private key, g:
  //     5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb
  //   Bob's public key, X25519(g, 9):
  //     de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f
  //   Shared secret:
  //     4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742
  // ---------------------------------------------------------------------------
  describe('§6.1 · Diffie-Hellman · end-to-end', () => {
    const alicePriv = hex('77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a');
    const alicePubExpected = '8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a';
    const bobPriv = hex('5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb');
    const bobPubExpected = 'de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f';
    const sharedExpected = '4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742';

    it('Alice public = X25519(alicePriv, 9)', () => {
      const pub = x25519PubFromPriv(alicePriv);
      expect(toHex(pub)).toBe(alicePubExpected);
    });

    it('Bob public = X25519(bobPriv, 9)', () => {
      const pub = x25519PubFromPriv(bobPriv);
      expect(toHex(pub)).toBe(bobPubExpected);
    });

    it('shared secret · Alice(priv) × Bob(pub) 일치', () => {
      const bobPub = hex(bobPubExpected);
      const shared = x25519Dh(alicePriv, bobPub);
      expect(toHex(shared)).toBe(sharedExpected);
    });

    it('shared secret · Bob(priv) × Alice(pub) 일치 · DH 대칭', () => {
      const alicePub = hex(alicePubExpected);
      const shared = x25519Dh(bobPriv, alicePub);
      expect(toHex(shared)).toBe(sharedExpected);
    });
  });
});
