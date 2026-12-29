/**
 * Zeroize · Phase 1 규율 (PROTOCOL_SPEC § 17 · THREAT_MODEL T-APP-2)
 *
 * 사용 완료된 크립토 값 · 즉시 `.fill(0)` · RAM 잔여 최소화.
 * ⚠️ JS 엔진 특성상 · 완전 zeroize 불가 (문자열 사본 · GC 이전 참조).
 * 그래도 · 정직히 `.fill(0)` 는 지키자 · 규율 위반 감지 리뷰용.
 */

/** 단일 · 여러 Uint8Array 를 `.fill(0)` */
export function zeroize(...arrays: Uint8Array[]): void {
  for (const arr of arrays) {
    arr.fill(0);
  }
}
