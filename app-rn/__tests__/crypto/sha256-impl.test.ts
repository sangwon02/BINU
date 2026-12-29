import { sha256 as nobleSha256 } from '@noble/hashes/sha2.js';

import { jsSha256, sha256Impl } from '@/crypto/sha256-impl';
import { sha256 } from '@/crypto/normal/primitives';

/**
 * SHA-256 구현 교체가 **결과를 바꾸지 않는다**는 것을 못박는다.
 *
 * 왜 중요한가: `mediaSeal` 이 암호문 다이제스트를 봉투에 싣고 수신 측이 그걸로
 * 무결성을 본다. 해시가 한 바이트라도 달라지면 미디어가 통째로 거절되는데, 그
 * 실패는 "동영상을 준비하지 못했습니다" 로만 보여서 원인을 짚기 어렵다.
 *
 * Jest 에는 네이티브 런타임이 없어 `sha256Impl` 은 JS 로 떨어진다 — 그래도 이
 * 스위트는 의미가 있다. 크기 분기(`NATIVE_SHA256_MIN_BYTES`)가 큰 입력에서 다른
 * 코드 경로를 타는데, 그 경로가 같은 값을 내는지 확인하기 때문이다.
 */
describe('sha256 구현 선택', () => {
  it('빈 입력·짧은 입력 모두 @noble 과 바이트 동일하다', () => {
    for (const input of [new Uint8Array(0), Uint8Array.from([0x62, 0x69, 0x6e, 0x75])]) {
      expect(Array.from(sha256Impl.hash(input))).toEqual(Array.from(nobleSha256(input)));
    }
  });

  it('네이티브 분기 임계(64KiB) 위아래가 같은 값을 낸다', () => {
    // 임계 바로 아래 / 위 / 훌쩍 위 — 분기 경계를 정확히 짚는다.
    for (const size of [64 * 1024 - 1, 64 * 1024, 64 * 1024 + 1, 300 * 1024]) {
      const data = new Uint8Array(size);
      // 0 으로만 채우면 구현 차이를 못 잡는다 — 위치마다 다른 값을 넣는다.
      for (let i = 0; i < size; i += 1) data[i] = (i * 31 + 7) & 0xff;
      expect(Array.from(sha256(data))).toEqual(Array.from(nobleSha256(data)));
    }
  });

  it('jsSha256 는 언제나 사용 가능한 참조 구현이다', () => {
    expect(jsSha256.name).toBe('js');
    const data = Uint8Array.from([1, 2, 3]);
    expect(Array.from(jsSha256.hash(data))).toEqual(Array.from(nobleSha256(data)));
  });
});
