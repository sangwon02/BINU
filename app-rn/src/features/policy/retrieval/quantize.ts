/**
 * 검색 벡터 int8 — 규격 5절 · B200 `src/policy/retrieve.py` 와 같은 셈.
 *
 * B200 은 카드 벡터와 질의 벡터를 **둘 다** `clamp(torch.round(v × 127), −127, 127) / 127` 로 바꾼 뒤 그 점곱으로 점수를
 * 낸다(다시 정규화하지 않는다). τ 를 그 점수로 정했으므로 앱도 같은 값을 내야 한다 — `torch.round` 는 반올림이
 * 아니라 짝수 쪽 맞춤(0.5 → 0, 1.5 → 2)이다.
 */

export const INT8_SCALE = 127;

/** 두 int8 벡터 점곱을 점수로 — (a/127)·(b/127). */
export const INT8_SCORE_DIVISOR = INT8_SCALE * INT8_SCALE;

/** `torch.nn.functional.normalize` 와 같다 — 길이가 0 이면 0 벡터(1e-12 로 나눈다). */
export function l2Normalize(v: ArrayLike<number>): Float32Array {
  let sum = 0;
  for (let i = 0; i < v.length; i += 1) sum += v[i] * v[i];
  const norm = Math.max(Math.sqrt(sum), 1e-12);
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i += 1) out[i] = v[i] / norm;
  return out;
}

/** 짝수 쪽 맞춤 반올림(`torch.round`) — 딱 반이면 짝수로. */
export function roundHalfEven(x: number): number {
  const floor = Math.floor(x);
  const diff = x - floor;
  if (diff < 0.5) return floor;
  if (diff > 0.5) return floor + 1;
  return floor % 2 === 0 ? floor : floor + 1;
}

/** 정규화 → ×127 → 짝수 쪽 맞춤 → −127~127. 곱은 B200 처럼 float32 로 한다. */
export function quantizeInt8(v: ArrayLike<number>): Int8Array {
  const n = l2Normalize(v);
  const out = new Int8Array(n.length);
  for (let i = 0; i < n.length; i += 1) {
    const q = roundHalfEven(Math.fround(n[i] * INT8_SCALE));
    out[i] = Math.max(-INT8_SCALE, Math.min(INT8_SCALE, q));
  }
  return out;
}

/** 점곱 — `b` 는 이어 붙인 벡터 묶음일 수 있어 시작 자리(`bOffset`)를 받는다. */
export function int8Dot(a: Int8Array, b: Int8Array, bOffset = 0): number {
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) sum += a[i] * b[bOffset + i];
  return sum;
}
