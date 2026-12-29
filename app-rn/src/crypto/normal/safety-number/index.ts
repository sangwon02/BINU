/**
 * `crypto/normal/safety-number` · 진입점
 *
 * Safety Number · MITM 방어 (PROTOCOL_SPEC § 9).
 *
 * Split:
 *   • `safety-number.ts` — 5200-iter SHA-512 fingerprint · 60자리 base10 (§ 9.1)
 *   • `qr.ts`            — QR payload 인코딩 · 검증 (§ 9.2)
 */

export {
  computeFingerprint,
  computeSafetyNumber,
  SAFETY_NUMBER_DIGITS,
  SAFETY_NUMBER_FINGERPRINT_LEN,
  SAFETY_NUMBER_ITERATIONS,
  SAFETY_NUMBER_PUB_LEN,
} from './safety-number';

export { computeQrPayload, QR_PAYLOAD_BYTES, verifyQrPayload } from './qr';
