/**
 * ct_double Codec · Phase D 왕복 · 에러 · 라우팅 테스트
 *
 * 커버리지:
 *   1. 왕복 · encode → decode · 원본 일치
 *   2. Nonce 랜덤성 · 같은 입력 2번 encode → 결과 다름
 *   3. AAD binding · authorId 변조 감지
 *   4. Version 검증 · 잘못된 version → throw
 *   5. Wrong key · 다른 K_author 로 decode → null (fail-closed)
 *   6. Corrupted ciphertext · bit flip → null
 *   7. peekAuthorIdFromCtDouble · 실제 decode 없이 authorId 만 추출
 *   8. 입력 검증 · 잘못된 크기 · throw
 *   9. UTF-8 authorId · 한글 · 유니코드 정상 처리
 */

import {
  AUTHOR_ID_MAX_LEN,
  ROOM_ID_MAX_LEN,
  CT_DOUBLE_VERSION,
  CT_DOUBLE_VERSION_V3,
  CtDoubleCodecError,
  decodeCtDouble,
  encodeCtDouble,
  peekAuthorIdFromCtDouble,
  peekCtDoubleHeader,
} from '@/crypto/normal/envelope';
import { randomBytes } from '@/crypto/normal/primitives';

describe('ct-double-codec · Phase D wire wrap', () => {
  const kAuthor = randomBytes(32);
  const authorId = 'alice';
  const inner = new TextEncoder().encode('this is inner Sealed Sender bytes payload');

  test('encode → decode round-trip · inner 원본 일치', () => {
    const { ctDouble } = encodeCtDouble(kAuthor, authorId, inner);
    expect(ctDouble.length).toBeGreaterThan(inner.length); // 헤더 + nonce + tag 오버헤드

    const decoded = decodeCtDouble(kAuthor, ctDouble);
    expect(decoded).not.toBeNull();
    expect(decoded!.inner).toEqual(inner);
    expect(decoded!.authorId).toBe(authorId);
  });

  test('nonce 랜덤성 · 같은 입력 2번 encode → ct 부분 다름', () => {
    const { ctDouble: a } = encodeCtDouble(kAuthor, authorId, inner);
    const { ctDouble: b } = encodeCtDouble(kAuthor, authorId, inner);
    // header (version + authorIdLen + authorId) 는 동일
    // nonce + ct + tag 는 매번 다름 (nonce 랜덤이라 ct 도 다름)
    const headerLen = 2 + authorId.length; // version(1) + len(1) + authorId
    expect(a.subarray(0, headerLen)).toEqual(b.subarray(0, headerLen));
    expect(a.subarray(headerLen)).not.toEqual(b.subarray(headerLen));
  });

  test('AAD binding · authorId len 변조 감지', () => {
    const { ctDouble } = encodeCtDouble(kAuthor, authorId, inner);
    const tampered = new Uint8Array(ctDouble);
    tampered[1] = (tampered[1] as number) + 1; // authorIdLen 변조
    // 변조된 authorIdLen 으로 · headerEnd/nonce 위치 shift · AAD 도 shift
    // 결과 · GCM auth fail (nonce 도 wrong · AAD 도 wrong) → null 반환
    const decoded = decodeCtDouble(kAuthor, tampered);
    expect(decoded).toBeNull();
  });

  test('AAD binding · authorId len 대폭 변조 · buffer 초과 · throw', () => {
    const { ctDouble } = encodeCtDouble(kAuthor, authorId, inner);
    const tampered = new Uint8Array(ctDouble);
    tampered[1] = 250; // authorIdLen 을 buffer 넘어가게
    expect(() => decodeCtDouble(kAuthor, tampered)).toThrow(CtDoubleCodecError);
  });

  test('AAD binding · authorId 바이트 변조 감지', () => {
    const { ctDouble } = encodeCtDouble(kAuthor, authorId, inner);
    const tampered = new Uint8Array(ctDouble);
    tampered[2] = (tampered[2] as number) ^ 0xff; // authorId 첫 바이트 flip
    // AAD 불일치 · GCM auth fail
    const decoded = decodeCtDouble(kAuthor, tampered);
    expect(decoded).toBeNull();
  });

  test('version mismatch · throw', () => {
    const { ctDouble } = encodeCtDouble(kAuthor, authorId, inner);
    const bad = new Uint8Array(ctDouble);
    bad[0] = 0x99;
    expect(() => decodeCtDouble(kAuthor, bad)).toThrow(CtDoubleCodecError);
    expect(() => peekAuthorIdFromCtDouble(bad)).toThrow(CtDoubleCodecError);
  });

  test('wrong K_author · null 반환 (fail-closed)', () => {
    const { ctDouble } = encodeCtDouble(kAuthor, authorId, inner);
    const otherKey = randomBytes(32);
    const decoded = decodeCtDouble(otherKey, ctDouble);
    expect(decoded).toBeNull();
  });

  test('corrupted ciphertext · bit flip → null', () => {
    const { ctDouble } = encodeCtDouble(kAuthor, authorId, inner);
    const bad = new Uint8Array(ctDouble);
    // ct 부분 flip (헤더 + nonce 뒤)
    const headerLen = 2 + authorId.length;
    const nonceEnd = headerLen + 12;
    bad[nonceEnd + 1] = (bad[nonceEnd + 1] as number) ^ 0xaa;
    const decoded = decodeCtDouble(kAuthor, bad);
    expect(decoded).toBeNull();
  });

  test('peekAuthorIdFromCtDouble · decode 없이 authorId 추출', () => {
    const { ctDouble } = encodeCtDouble(kAuthor, authorId, inner);
    const peeked = peekAuthorIdFromCtDouble(ctDouble);
    expect(peeked).toBe(authorId);
  });

  test('encode 입력 검증 · kAuthor 크기 오류 · throw', () => {
    expect(() => encodeCtDouble(new Uint8Array(31), authorId, inner)).toThrow(CtDoubleCodecError);
    expect(() => encodeCtDouble(new Uint8Array(33), authorId, inner)).toThrow(CtDoubleCodecError);
  });

  test('encode 입력 검증 · authorId 빈 문자열 · throw', () => {
    expect(() => encodeCtDouble(kAuthor, '', inner)).toThrow(CtDoubleCodecError);
  });

  test('encode 입력 검증 · inner 빈 · throw', () => {
    expect(() => encodeCtDouble(kAuthor, authorId, new Uint8Array(0))).toThrow(CtDoubleCodecError);
  });

  test('encode 입력 검증 · authorId 너무 김 · throw', () => {
    const longAuthorId = 'x'.repeat(AUTHOR_ID_MAX_LEN + 1);
    expect(() => encodeCtDouble(kAuthor, longAuthorId, inner)).toThrow(CtDoubleCodecError);
  });

  test('decode 입력 검증 · 너무 짧은 buffer · throw', () => {
    expect(() => decodeCtDouble(kAuthor, new Uint8Array(5))).toThrow(CtDoubleCodecError);
  });

  test('UTF-8 authorId · 한글 정상 처리', () => {
    const koreanAuthorId = '앨리스_한글🔒';
    const { ctDouble } = encodeCtDouble(kAuthor, koreanAuthorId, inner);
    const decoded = decodeCtDouble(kAuthor, ctDouble);
    expect(decoded!.authorId).toBe(koreanAuthorId);
    expect(peekAuthorIdFromCtDouble(ctDouble)).toBe(koreanAuthorId);
  });

  test('wire format · version 필드 = 0x02', () => {
    const { ctDouble } = encodeCtDouble(kAuthor, authorId, inner);
    expect(ctDouble[0]).toBe(CT_DOUBLE_VERSION);
    expect(ctDouble[0]).toBe(0x02);
  });

  test('wire format · authorId_len 필드 = UTF-8 length', () => {
    const koreanAuthorId = '앨리스'; // 한글 1 char = 3 bytes UTF-8 (총 9 bytes)
    const { ctDouble } = encodeCtDouble(kAuthor, koreanAuthorId, inner);
    const expectedLen = new TextEncoder().encode(koreanAuthorId).length;
    expect(ctDouble[1]).toBe(expectedLen);
  });

  test('큰 inner payload · 왕복', () => {
    const bigInner = randomBytes(10000); // 10KB
    const { ctDouble } = encodeCtDouble(kAuthor, authorId, bigInner);
    const decoded = decodeCtDouble(kAuthor, ctDouble);
    expect(decoded!.inner).toEqual(bigInner);
  });

  test('v2 decode · roomId 는 null (방장별 방 이전 데이터)', () => {
    const { ctDouble } = encodeCtDouble(kAuthor, authorId, inner);
    expect(decodeCtDouble(kAuthor, ctDouble)!.roomId).toBeNull();
    expect(peekCtDoubleHeader(ctDouble).roomId).toBeNull();
    expect(peekCtDoubleHeader(ctDouble).version).toBe(0x02);
  });
});

/**
 * v3 · roomId 헤더 (비밀 1:1 방장별 방).
 *
 * 커버리지:
 *   1. roomId 를 안 주면 v2 바이트 그대로 (기존 동작 무변화의 핵심)
 *   2. v3 왕복 · roomId 왕복 · peek
 *   3. v3 AAD 위조 (roomId 변조 · version 위장 · roomId_len 변조) → 실패
 *   4. 경계 · 잘린 입력 · 알 수 없는 version
 *   5. 골든 벡터 · 독립 구현으로 만든 wire 를 코덱이 연다 + 바이트 고정
 */
describe('ct-double-codec · v3 roomId 헤더', () => {
  const kAuthor = new Uint8Array(32).fill(0x11);
  const authorId = 'alice';
  const roomId = `sd_${'0123456789abcdef'.repeat(4)}`; // sd_ + hex64 · 67자
  const inner = new TextEncoder().encode('phase-d inner sealed sender payload');

  test('roomId 미지정 · v2 그대로 (호출부 무변경 · wire 무변화)', () => {
    const { ctDouble } = encodeCtDouble(kAuthor, authorId, inner);
    expect(ctDouble[0]).toBe(CT_DOUBLE_VERSION);
    expect(ctDouble[0]).toBe(0x02);

    // undefined / null 둘 다 v2 로 떨어진다.
    expect(encodeCtDouble(kAuthor, authorId, inner, undefined).ctDouble[0]).toBe(0x02);
    expect(encodeCtDouble(kAuthor, authorId, inner, null).ctDouble[0]).toBe(0x02);
  });

  test('roomId 지정 · v3 왕복', () => {
    const { ctDouble } = encodeCtDouble(kAuthor, authorId, inner, roomId);
    expect(ctDouble[0]).toBe(CT_DOUBLE_VERSION_V3);
    expect(ctDouble[0]).toBe(0x03);

    const decoded = decodeCtDouble(kAuthor, ctDouble);
    expect(decoded).not.toBeNull();
    expect(decoded!.inner).toEqual(inner);
    expect(decoded!.authorId).toBe(authorId);
    expect(decoded!.roomId).toBe(roomId);
  });

  test('v3 wire 레이아웃 · authorId_len || authorId || roomId_len || roomId', () => {
    const { ctDouble } = encodeCtDouble(kAuthor, authorId, inner, roomId);
    const authorBytes = new TextEncoder().encode(authorId);
    const roomBytes = new TextEncoder().encode(roomId);
    expect(ctDouble[1]).toBe(authorBytes.length);
    expect(ctDouble.subarray(2, 2 + authorBytes.length)).toEqual(authorBytes);
    expect(ctDouble[2 + authorBytes.length]).toBe(roomBytes.length);
    expect(
      ctDouble.subarray(3 + authorBytes.length, 3 + authorBytes.length + roomBytes.length),
    ).toEqual(roomBytes);
    // 총 길이 = 헤더 + nonce(12) + inner + tag(16)
    expect(ctDouble.length).toBe(
      3 + authorBytes.length + roomBytes.length + 12 + inner.length + 16,
    );
  });

  test('peek · unwrap 없이 authorId + roomId 추출', () => {
    const { ctDouble } = encodeCtDouble(kAuthor, authorId, inner, roomId);
    expect(peekAuthorIdFromCtDouble(ctDouble)).toBe(authorId);
    const header = peekCtDoubleHeader(ctDouble);
    expect(header.version).toBe(0x03);
    expect(header.authorId).toBe(authorId);
    expect(header.roomId).toBe(roomId);
  });

  test('AAD 위조 · roomId 바이트 변조 → null (fail-closed)', () => {
    const { ctDouble } = encodeCtDouble(kAuthor, authorId, inner, roomId);
    const roomIdStart = 3 + authorId.length;
    const tampered = new Uint8Array(ctDouble);
    tampered[roomIdStart + 5] = (tampered[roomIdStart + 5] as number) ^ 0xff;
    expect(decodeCtDouble(kAuthor, tampered)).toBeNull();
  });

  test('AAD 위조 · roomId_len 변조 → null 또는 throw (열리지는 않는다)', () => {
    const { ctDouble } = encodeCtDouble(kAuthor, authorId, inner, roomId);
    const roomIdLenOffset = 2 + authorId.length;
    const tampered = new Uint8Array(ctDouble);
    tampered[roomIdLenOffset] = (tampered[roomIdLenOffset] as number) - 1;
    expect(decodeCtDouble(kAuthor, tampered)).toBeNull();

    const wayOff = new Uint8Array(ctDouble);
    wayOff[roomIdLenOffset] = 254; // buffer 초과
    expect(() => decodeCtDouble(kAuthor, wayOff)).toThrow(CtDoubleCodecError);
  });

  test('AAD 위조 · v3 을 v2 로 위장 → null (version 이 AAD 에 들어간다)', () => {
    const { ctDouble } = encodeCtDouble(kAuthor, authorId, inner, roomId);
    const downgraded = new Uint8Array(ctDouble);
    downgraded[0] = CT_DOUBLE_VERSION; // 0x03 → 0x02
    // v2 로 읽히면 roomId 구간이 nonce/ct 로 밀려 AAD 도 nonce 도 어긋난다.
    expect(decodeCtDouble(kAuthor, downgraded)).toBeNull();
  });

  test('AAD 위조 · v2 를 v3 로 위장 → null 또는 throw', () => {
    const { ctDouble } = encodeCtDouble(kAuthor, authorId, inner);
    const upgraded = new Uint8Array(ctDouble);
    upgraded[0] = CT_DOUBLE_VERSION_V3;
    let opened: unknown = 'threw';
    try {
      opened = decodeCtDouble(kAuthor, upgraded);
    } catch (err) {
      expect(err).toBeInstanceOf(CtDoubleCodecError);
    }
    expect(opened === null || opened === 'threw').toBe(true);
  });

  test('v3 · 잘린 입력 · roomId_len 필드 자체가 없음 → throw', () => {
    const { ctDouble } = encodeCtDouble(kAuthor, authorId, inner, roomId);
    const cut = ctDouble.subarray(0, 2 + authorId.length); // roomId_len 직전에서 절단
    expect(() => decodeCtDouble(kAuthor, cut)).toThrow(CtDoubleCodecError);
  });

  test('v3 · 잘린 입력 · nonce 뒤에 ct 없음 → throw', () => {
    const { ctDouble } = encodeCtDouble(kAuthor, authorId, inner, roomId);
    const headerEnd = 3 + authorId.length + roomId.length;
    const cut = ctDouble.subarray(0, headerEnd + 12); // nonce 까지만
    expect(() => decodeCtDouble(kAuthor, cut)).toThrow(CtDoubleCodecError);
  });

  test('알 수 없는 version (0x01 · 0x04) → throw · v1 거부 유지', () => {
    const { ctDouble } = encodeCtDouble(kAuthor, authorId, inner, roomId);
    for (const v of [0x00, 0x01, 0x04, 0x99]) {
      const bad = new Uint8Array(ctDouble);
      bad[0] = v;
      expect(() => decodeCtDouble(kAuthor, bad)).toThrow(CtDoubleCodecError);
      expect(() => peekAuthorIdFromCtDouble(bad)).toThrow(CtDoubleCodecError);
    }
  });

  test('encode 입력 검증 · roomId 빈 문자열 · throw (v2 로 조용히 떨어지지 않는다)', () => {
    expect(() => encodeCtDouble(kAuthor, authorId, inner, '')).toThrow(CtDoubleCodecError);
  });

  test('encode 입력 검증 · roomId 너무 김 · throw', () => {
    const longRoomId = 'x'.repeat(ROOM_ID_MAX_LEN + 1);
    expect(() => encodeCtDouble(kAuthor, authorId, inner, longRoomId)).toThrow(CtDoubleCodecError);
  });

  test('UTF-8 roomId · 한글 왕복', () => {
    const koreanRoomId = '방_한글🔒';
    const { ctDouble } = encodeCtDouble(kAuthor, authorId, inner, koreanRoomId);
    const decoded = decodeCtDouble(kAuthor, ctDouble);
    expect(decoded!.roomId).toBe(koreanRoomId);
    expect(ctDouble[2 + authorId.length]).toBe(new TextEncoder().encode(koreanRoomId).length);
  });

  test('nonce 랜덤성 · v3 헤더는 같고 나머지는 매번 다름', () => {
    const a = encodeCtDouble(kAuthor, authorId, inner, roomId).ctDouble;
    const b = encodeCtDouble(kAuthor, authorId, inner, roomId).ctDouble;
    const headerLen = 3 + authorId.length + roomId.length;
    expect(a.subarray(0, headerLen)).toEqual(b.subarray(0, headerLen));
    expect(a.subarray(headerLen)).not.toEqual(b.subarray(headerLen));
  });

  /**
   * 골든 벡터 · 코덱을 참조하지 않고 스펙에서 직접 재구성한 바이트.
   *
   *   K_author = 0x11×32 · nonce = 01 02 .. 0c (고정)
   *   authorId = "alice" · roomId = "sd_" + "0123456789abcdef"×4 (67자)
   *   inner    = "phase-d inner sealed sender payload"
   *
   * 헤더/AAD 레이아웃이 조용히 바뀌면 여기서 즉시 깨진다.
   */
  test('골든 벡터 · v3 wire 바이트 고정 + 코덱이 그대로 연다', () => {
    const GOLDEN_V3_HEX =
      '0305616c6963654373645f3031323334353637383961626364656630313233343536373839616263646566303132333435363738396162636465663031323334353637383961626364656601020304050607' +
      '08090a0b0c8d970ddc0f5b9691f037f32564b29422e88dabdee1cc5288ba46625d87119c76dae7c1f012f50592d20e8ac1143f985b2e5d74';
    const goldenWire = unhex(GOLDEN_V3_HEX);
    expect(goldenWire).toHaveLength(138); // 3 + 5 + 67 + 12 + 35 + 16

    // 1) 독립 재구성 · 헤더(=AAD) 를 스펙대로 손으로 쌓아 golden 과 대조.
    const authorBytes = new TextEncoder().encode(authorId);
    const roomBytes = new TextEncoder().encode(roomId);
    const expectedAad = new Uint8Array(2 + authorBytes.length + 1 + roomBytes.length);
    expectedAad[0] = 0x03;
    expectedAad[1] = authorBytes.length;
    expectedAad.set(authorBytes, 2);
    expectedAad[2 + authorBytes.length] = roomBytes.length;
    expectedAad.set(roomBytes, 3 + authorBytes.length);
    expect(goldenWire.subarray(0, expectedAad.length)).toEqual(expectedAad);

    const expectedNonce = new Uint8Array(12);
    for (let i = 0; i < 12; i++) expectedNonce[i] = i + 1;
    expect(goldenWire.subarray(expectedAad.length, expectedAad.length + 12)).toEqual(expectedNonce);

    // 2) 코덱이 이 고정 바이트를 그대로 연다.
    const decoded = decodeCtDouble(kAuthor, goldenWire);
    expect(decoded).not.toBeNull();
    expect(decoded!.authorId).toBe(authorId);
    expect(decoded!.roomId).toBe(roomId);
    expect(new TextDecoder().decode(decoded!.inner)).toBe('phase-d inner sealed sender payload');
    expect(peekCtDoubleHeader(goldenWire)).toEqual({
      version: 0x03,
      authorId,
      roomId,
    });
  });
});

function unhex(s: string): Uint8Array {
  const clean = s.replace(/\s+/g, '');
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}
