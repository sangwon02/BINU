/**
 * Safety Number 골든 벡터 · Signal 5200-iter SHA-512 fingerprint (PROTOCOL_SPEC § 9).
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * ▶ 골든 벡터 출처
 * ─────────────────────────────────────────────────────────────────────────────
 * Signal 공식 `libsignal-service-java` · `NumericFingerprintGeneratorTest` 벡터는
 * (a) `stableIdentifier` 를 phone number 문자열로 사용 · (b) `identityKey.serialize()`
 * (33B = 0x05 || 32B pub) 를 사용해서 · 우리 규격 (PROTOCOL_SPEC § 9.1: `initial =
 * ver || myPub(32B) || theirPub(32B)`) 과 직접 비교 불가.
 *
 * → 우리 규격에 맞춰 · 결정적 seed 입력으로 로컬 golden 을 lock-in 하는 회귀 게이트로
 *    운영한다. Signal 원본 벡터 재현이 필요해지면 · `_teammate-apk/` 참조 · Option B
 *    (`0x05 || pub`) 로 전환 후 별도 벡터 파일 추가.
 *
 * TODO M9: 필요 시 Signal 원본 벡터 재현 (33B serialized identityKey · phone stableId)
 * ─────────────────────────────────────────────────────────────────────────────
 */

import {
  computeFingerprint,
  computeQrPayload,
  computeSafetyNumber,
  QR_PAYLOAD_BYTES,
  SAFETY_NUMBER_DIGITS,
  SAFETY_NUMBER_FINGERPRINT_LEN,
  SAFETY_NUMBER_ITERATIONS,
  SAFETY_NUMBER_PUB_LEN,
  verifyQrPayload,
} from '@/crypto/normal/safety-number';
import { fromBase64, toBase64 } from '@/crypto/encoding';

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function toHex(u: Uint8Array): string {
  return Array.from(u)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/** 결정적 pub 생성 · 재현 가능한 LCG · BigInt 로 64bit wrap */
function seededPub(seed: bigint): Uint8Array {
  const out = new Uint8Array(32);
  let x = seed;
  const MASK = 0xffffffffffffffffn;
  for (let i = 0; i < 32; i++) {
    x = (x * 6364136223846793005n + 1442695040888963407n) & MASK;
    out[i] = Number((x >> 32n) & 0xffn);
  }
  return out;
}

// ---------------------------------------------------------------------------
// 골든 벡터 · 3세트 · 우리 규격 (PROTOCOL_SPEC § 9.1) 로 lock-in
// ---------------------------------------------------------------------------

// V1 · 단순 · 32B × 0xa1 vs 32B × 0xb2
const ALICE_PUB_V1 = new Uint8Array(32).fill(0xa1);
const BOB_PUB_V1 = new Uint8Array(32).fill(0xb2);
const EXPECTED_FP_AB_V1 = '8206601b5813f2645ee3362a21873f7ac95f0ac7ebd5263cd82541d67a0a';
const EXPECTED_FP_BA_V1 = '6fcf59b493572452970bd6a0e400d0531b62da4a099e8acf3fab07de0b45';
const EXPECTED_SN_V1 = '32499 47147 98320 48810 02815 00005 10232 42787 74367 59207 67512 64938';

// V2 · seeded LCG · 실전 스러운 랜덤 · 결정적
const ALICE_PUB_V2 = seededPub(0x1234567890abcdefn);
const BOB_PUB_V2 = seededPub(0xdeadbeefcafebaben);
const EXPECTED_FP_AB_V2 = '26325c7130dcd4b404731eaa103c7b905918276cae9ab22867c8e9483cbe';
const EXPECTED_FP_BA_V2 = '534b3988fe444b7dd82c55cbfbca7f7a4060d1a07ea35fbb40133f8b98ed';
const EXPECTED_SN_V2 = '76336 72531 09659 45804 76519 84670 47390 14668 96383 97056 39360 91885';

// V3 · 극단값 · all zero vs all 0xff
const ALICE_PUB_V3 = new Uint8Array(32).fill(0x00);
const BOB_PUB_V3 = new Uint8Array(32).fill(0xff);
const EXPECTED_FP_AB_V3 = 'cf1b13a3b40429b9f290e8744d5360c520f2a9c6c0fea2e1591693e59e91';
const EXPECTED_FP_BA_V3 = '1eedf8726e931f156d14e4c239d8537a89567ca355bc549b97386166ca32';
const EXPECTED_SN_V3 = '01294 90388 14323 56707 81623 94962 02196 21296 37344 31398 08217 79601';

const VECTORS = [
  {
    name: 'V1 · all 0xa1 vs all 0xb2',
    alicePub: ALICE_PUB_V1,
    bobPub: BOB_PUB_V1,
    expectedFpAB: EXPECTED_FP_AB_V1,
    expectedFpBA: EXPECTED_FP_BA_V1,
    expectedSN: EXPECTED_SN_V1,
  },
  {
    name: 'V2 · seeded LCG (0x1234... / 0xdead...)',
    alicePub: ALICE_PUB_V2,
    bobPub: BOB_PUB_V2,
    expectedFpAB: EXPECTED_FP_AB_V2,
    expectedFpBA: EXPECTED_FP_BA_V2,
    expectedSN: EXPECTED_SN_V2,
  },
  {
    name: 'V3 · all 0x00 vs all 0xff',
    alicePub: ALICE_PUB_V3,
    bobPub: BOB_PUB_V3,
    expectedFpAB: EXPECTED_FP_AB_V3,
    expectedFpBA: EXPECTED_FP_BA_V3,
    expectedSN: EXPECTED_SN_V3,
  },
];

describe('Safety Number · 상수', () => {
  it('상수는 PROTOCOL_SPEC § 9.1 을 따른다', () => {
    expect(SAFETY_NUMBER_ITERATIONS).toBe(5200);
    expect(SAFETY_NUMBER_FINGERPRINT_LEN).toBe(30);
    expect(SAFETY_NUMBER_DIGITS).toBe(60);
    expect(SAFETY_NUMBER_PUB_LEN).toBe(32);
    expect(QR_PAYLOAD_BYTES).toBe(64);
  });
});

describe('Safety Number · 골든 벡터 (로컬 lock-in · § 9.1)', () => {
  for (const v of VECTORS) {
    describe(v.name, () => {
      it('computeFingerprint(alice, bob) · 30B · 정확한 hex', () => {
        const fp = computeFingerprint(v.alicePub, v.bobPub);
        expect(fp.length).toBe(SAFETY_NUMBER_FINGERPRINT_LEN);
        expect(toHex(fp)).toBe(v.expectedFpAB);
      });

      it('computeFingerprint(bob, alice) · 30B · 정확한 hex', () => {
        const fp = computeFingerprint(v.bobPub, v.alicePub);
        expect(fp.length).toBe(SAFETY_NUMBER_FINGERPRINT_LEN);
        expect(toHex(fp)).toBe(v.expectedFpBA);
      });

      it('fp(a,b) 와 fp(b,a) 는 · 서로 다르다 (비대칭)', () => {
        const fpAB = computeFingerprint(v.alicePub, v.bobPub);
        const fpBA = computeFingerprint(v.bobPub, v.alicePub);
        expect(toHex(fpAB)).not.toBe(toHex(fpBA));
      });

      it('computeSafetyNumber(a, b) · 정확한 60자리 문자열', () => {
        expect(computeSafetyNumber(v.alicePub, v.bobPub)).toBe(v.expectedSN);
      });

      it('computeSafetyNumber(a, b) === computeSafetyNumber(b, a) · 사전순 정렬 대칭', () => {
        expect(computeSafetyNumber(v.alicePub, v.bobPub)).toBe(
          computeSafetyNumber(v.bobPub, v.alicePub),
        );
      });
    });
  }
});

describe('computeFingerprint · 결정성 · 형식', () => {
  it('동일 입력 · 여러 호출 · 동일 출력 (결정적)', () => {
    const fp1 = computeFingerprint(ALICE_PUB_V1, BOB_PUB_V1);
    const fp2 = computeFingerprint(ALICE_PUB_V1, BOB_PUB_V1);
    const fp3 = computeFingerprint(ALICE_PUB_V1, BOB_PUB_V1);
    expect(toHex(fp1)).toBe(toHex(fp2));
    expect(toHex(fp2)).toBe(toHex(fp3));
  });

  it('출력 길이 · 정확히 30B', () => {
    for (const v of VECTORS) {
      expect(computeFingerprint(v.alicePub, v.bobPub).length).toBe(30);
    }
  });

  it('입력 32B 아니면 · throw', () => {
    const short = new Uint8Array(31);
    const long = new Uint8Array(33);
    const ok = new Uint8Array(32);
    expect(() => computeFingerprint(short, ok)).toThrow(/32B/);
    expect(() => computeFingerprint(ok, long)).toThrow(/32B/);
    expect(() => computeFingerprint(new Uint8Array(0), ok)).toThrow(/32B/);
    // @ts-expect-error · 런타임 방어 확인
    expect(() => computeFingerprint(null, ok)).toThrow(/Uint8Array/);
  });
});

describe('computeSafetyNumber · 형식 · 대칭', () => {
  const SN = computeSafetyNumber(ALICE_PUB_V1, BOB_PUB_V1);

  it('12블록 × 5자리 · 공백 구분 · 정확히 71 문자 (60 digits + 11 spaces)', () => {
    expect(SN.length).toBe(71); // 60 digits + 11 spaces
    const blocks = SN.split(' ');
    expect(blocks.length).toBe(12);
    for (const b of blocks) {
      expect(b.length).toBe(5);
      expect(b).toMatch(/^[0-9]{5}$/);
    }
  });

  it('모든 문자 · 숫자 또는 공백만', () => {
    expect(SN).toMatch(/^[0-9 ]+$/);
  });

  it('사전순 정렬 대칭 · Alice · Bob 어느 쪽 관점이든 같은 결과', () => {
    expect(computeSafetyNumber(ALICE_PUB_V1, BOB_PUB_V1)).toBe(
      computeSafetyNumber(BOB_PUB_V1, ALICE_PUB_V1),
    );
  });

  it('다른 상대 pub → 다른 Safety Number', () => {
    const carolPub = new Uint8Array(32).fill(0xc3);
    const snAB = computeSafetyNumber(ALICE_PUB_V1, BOB_PUB_V1);
    const snAC = computeSafetyNumber(ALICE_PUB_V1, carolPub);
    expect(snAB).not.toBe(snAC);
  });

  it('입력 검증 · 32B 아니면 throw', () => {
    const ok = new Uint8Array(32);
    expect(() => computeSafetyNumber(new Uint8Array(31), ok)).toThrow(/32B/);
    expect(() => computeSafetyNumber(ok, new Uint8Array(33))).toThrow(/32B/);
  });
});

describe('QR payload · 인코딩 · 검증 (§ 9.2)', () => {
  it('computeQrPayload · base64 · 64B → 88 char (padding 포함 · 실제 =0)', () => {
    const s = computeQrPayload(ALICE_PUB_V1, BOB_PUB_V1);
    // 64B / 3 = 21 rem 1 → 22 * 4 = 88 char · padding "="
    expect(s.length).toBe(88);
    expect(s.endsWith('=')).toBe(true);
    const decoded = fromBase64(s);
    expect(decoded.length).toBe(QR_PAYLOAD_BYTES);
  });

  it('computeQrPayload · Alice · Bob 어느 쪽에서 만들어도 · 동일 (사전순 정렬)', () => {
    const p1 = computeQrPayload(ALICE_PUB_V1, BOB_PUB_V1);
    const p2 = computeQrPayload(BOB_PUB_V1, ALICE_PUB_V1);
    expect(p1).toBe(p2);
  });

  it('사전순 첫 pub 이 앞 · 두 번째 pub 이 뒤에 배치', () => {
    // ALICE_V1 = 0xa1..., BOB_V1 = 0xb2... → alice 가 사전순 앞
    const decoded = fromBase64(computeQrPayload(ALICE_PUB_V1, BOB_PUB_V1));
    expect(toHex(decoded.slice(0, 32))).toBe(toHex(ALICE_PUB_V1));
    expect(toHex(decoded.slice(32, 64))).toBe(toHex(BOB_PUB_V1));
  });

  it('round-trip · encode → decode → 원본 pub 두 개 복원 가능', () => {
    const encoded = computeQrPayload(ALICE_PUB_V2, BOB_PUB_V2);
    const decoded = fromBase64(encoded);
    expect(decoded.length).toBe(64);
    // 사전순 정렬 후에 concat
    const [aFirst, aSecond] =
      compareBytesLocal(ALICE_PUB_V2, BOB_PUB_V2) <= 0
        ? [ALICE_PUB_V2, BOB_PUB_V2]
        : [BOB_PUB_V2, ALICE_PUB_V2];
    expect(toHex(decoded.slice(0, 32))).toBe(toHex(aFirst));
    expect(toHex(decoded.slice(32, 64))).toBe(toHex(aSecond));
  });

  it('verifyQrPayload · 정상 payload · true', () => {
    const encoded = computeQrPayload(ALICE_PUB_V1, BOB_PUB_V1);
    expect(
      verifyQrPayload(encoded, {
        myIdentityPub: ALICE_PUB_V1,
        theirIdentityPub: BOB_PUB_V1,
      }),
    ).toBe(true);
    // 순서 뒤집어도 통과 (사전순 정렬)
    expect(
      verifyQrPayload(encoded, {
        myIdentityPub: BOB_PUB_V1,
        theirIdentityPub: ALICE_PUB_V1,
      }),
    ).toBe(true);
  });

  it('verifyQrPayload · 다른 상대 pub · false', () => {
    const encoded = computeQrPayload(ALICE_PUB_V1, BOB_PUB_V1);
    const carolPub = new Uint8Array(32).fill(0xc3);
    expect(
      verifyQrPayload(encoded, {
        myIdentityPub: ALICE_PUB_V1,
        theirIdentityPub: carolPub,
      }),
    ).toBe(false);
  });

  it('verifyQrPayload · 1비트 tamper · false', () => {
    const encoded = computeQrPayload(ALICE_PUB_V1, BOB_PUB_V1);
    const decoded = fromBase64(encoded);
    decoded[0] ^= 0x01;
    const tampered = toBase64(decoded);
    expect(
      verifyQrPayload(tampered, {
        myIdentityPub: ALICE_PUB_V1,
        theirIdentityPub: BOB_PUB_V1,
      }),
    ).toBe(false);
  });

  it('verifyQrPayload · 잘못된 base64 · throw 없이 false', () => {
    expect(
      verifyQrPayload('not-base64-@@@', {
        myIdentityPub: ALICE_PUB_V1,
        theirIdentityPub: BOB_PUB_V1,
      }),
    ).toBe(false);
  });

  it('verifyQrPayload · 길이 부족 · false', () => {
    const short = toBase64(new Uint8Array(32)); // 32B · not 64B
    expect(
      verifyQrPayload(short, {
        myIdentityPub: ALICE_PUB_V1,
        theirIdentityPub: BOB_PUB_V1,
      }),
    ).toBe(false);
  });

  it('verifyQrPayload · 빈 문자열 · false', () => {
    expect(
      verifyQrPayload('', {
        myIdentityPub: ALICE_PUB_V1,
        theirIdentityPub: BOB_PUB_V1,
      }),
    ).toBe(false);
  });

  it('computeQrPayload · 입력 32B 아니면 · throw', () => {
    const ok = new Uint8Array(32);
    expect(() => computeQrPayload(new Uint8Array(31), ok)).toThrow(/32B/);
    expect(() => computeQrPayload(ok, new Uint8Array(0))).toThrow(/32B/);
  });
});

describe('성능 smoke', () => {
  it('computeFingerprint · 5200 iter · 500ms 미만 완료', () => {
    const start = Date.now();
    computeFingerprint(ALICE_PUB_V1, BOB_PUB_V1);
    const elapsed = Date.now() - start;
    // 문서화: dev 머신에서 20~30ms · React Native 실기기 100-200ms 예상
    // eslint-disable-next-line no-console
    console.log(`  [perf] computeFingerprint: ${elapsed}ms`);
    expect(elapsed).toBeLessThan(500);
  });

  it('computeSafetyNumber · 두 fingerprint · 1000ms 미만 완료', () => {
    const start = Date.now();
    computeSafetyNumber(ALICE_PUB_V1, BOB_PUB_V1);
    const elapsed = Date.now() - start;
    // eslint-disable-next-line no-console
    console.log(`  [perf] computeSafetyNumber: ${elapsed}ms`);
    expect(elapsed).toBeLessThan(1000);
  });
});

// helper: local byte compare · verifyQrPayload 내부 순서 확인용
function compareBytesLocal(a: Uint8Array, b: Uint8Array): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
}
