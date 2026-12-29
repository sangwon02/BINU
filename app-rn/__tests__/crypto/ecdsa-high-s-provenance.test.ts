import { hexToBytes } from '@noble/ciphers/utils.js';
import { p256 } from '@noble/curves/nist.js';

import { verify } from '@/crypto/public-key-crypto';

import vectors from './vectors.json';

/**
 * PROVENANCE guard for the high-S ECDSA golden vector (#9).
 *
 * We cannot run Android JCE here, so the ECDSA vectors are generated from an
 * independent reference (Node's built-in `crypto`) that any conformant P-256
 * implementation — JCE/@noble alike — must match byte-for-byte by standard.
 * `sig_der_hex` is that golden (low-S) signature. The high-S vector must NOT be
 * an arbitrary "looks high-S" blob: it has to be the *canonical twin* of the
 * golden signature, i.e. the same R with S replaced by (n − S). For ECDSA,
 * (r, n − s) is mathematically a valid signature for the very same (message,
 * key), so this twin is golden by construction — provably derived, not fabricated.
 *
 * This test pins that relationship in-suite, so the high-S vector can never be
 * silently edited to an unrelated value, and documents WHY `verify()` runs with
 * `lowS:false` (legacy Kotlin / JCE / the module do not low-S normalize).
 *
 * Out of scope here (needs a dev build / JVM, Phase 4/6): on-device RNG and any
 * vector literally captured from a running Kotlin/JCE process.
 */

const sig = vectors.ecdsa;
const N = p256.Point.Fn.ORDER; // P-256 group order n
const HALF_N = N >> 1n;

/** Minimal DER ECDSA parse → { r, s } as BigInts. */
function parseDerSig(hex: string): { r: bigint; s: bigint } {
  const b = hexToBytes(hex);
  let i = 0;
  if (b[i++] !== 0x30) throw new Error('not a DER SEQUENCE');
  i++; // total length (single byte for these vectors)
  if (b[i++] !== 0x02) throw new Error('R not an INTEGER');
  const rLen = b[i++];
  const r = BigInt('0x' + Buffer.from(b.subarray(i, i + rLen)).toString('hex'));
  i += rLen;
  if (b[i++] !== 0x02) throw new Error('S not an INTEGER');
  const sLen = b[i++];
  const s = BigInt('0x' + Buffer.from(b.subarray(i, i + sLen)).toString('hex'));
  return { r, s };
}

describe('high-S ECDSA vector provenance (canonical n−S twin of the golden sig)', () => {
  const low = parseDerSig(sig.sig_der_hex);
  const high = parseDerSig(sig.sig_high_s_der_hex);

  it("uses @noble's actual P-256 order (sanity: n is the standard NIST value)", () => {
    expect(N.toString(16)).toBe('ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551');
  });

  it('shares the SAME r as the golden low-S signature', () => {
    expect(high.r).toBe(low.r);
  });

  it('has S == n − S(golden) — the canonical high-S twin, not an arbitrary value', () => {
    expect(high.s).toBe(N - low.s);
  });

  it('golden sig is genuinely low-S (S < n/2) and the twin is genuinely high-S (S > n/2)', () => {
    expect(low.s < HALF_N).toBe(true);
    expect(high.s > HALF_N).toBe(true);
  });

  it('both signatures verify under our lowS:false verifier (legacy/JCE parity)', () => {
    const data = Buffer.from(sig.data_utf8, 'utf8');
    const pub = hexToBytes(sig.pub_uncompressed_hex);
    expect(verify(data, hexToBytes(sig.sig_der_hex), pub)).toBe(true);
    expect(verify(data, hexToBytes(sig.sig_high_s_der_hex), pub)).toBe(true);
  });
});
