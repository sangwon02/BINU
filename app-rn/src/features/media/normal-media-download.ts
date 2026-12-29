/**
 * Normal-chat media download orchestrator · Phase 1 M9 B5 (PROTOCOL_SPEC § 11.3).
 *
 * 흐름 (§ 11.3):
 *   1. GET /media/download/{attachment_id} (307 → CDN) 또는 · /media/blob (local)
 *   2. Ciphertext raw bytes 수신
 *   3. mediaOpen(body, ciphertext, messageId) → plaintext
 *      · digest 검증 → MediaDigestMismatch
 *      · AEAD 실패    → MediaDecryptFail
 *      · padding 위반 → MediaInvalidPadding
 *   4. { bytes, contentType } 반환
 *
 * Fail-closed · 어떤 실패든 · MediaError 계열로 · propagate.
 */

import { mediaOpen, type MediaBody } from '@/crypto/normal/media/media';

import { fetchCiphertext, type MediaTransferProgressFn } from './normal-media-api';

export interface DownloadedNormalMedia {
  bytes: Uint8Array;
  contentType: string;
}

/**
 * 진행률 배선 — "받는 중 → 푸는 중" 두 단계를 하나로 묶는 자리가 여기라, 단계 전환의
 * 소유자도 여기다.
 *
 * ⚠️ `onDecryptStart` 뒤에 오는 복호(`mediaOpen`)는 **완전히 동기**다(sha256 1회 +
 * AES-GCM 1회 + unpad). 청크 루프가 없어 중간 지점이 물리적으로 존재하지 않으므로
 * 복호 진행률은 **만들지 않는다** — 호출부는 이 단계를 불확정 링으로 그린다.
 */
export interface DownloadNormalMediaHooks {
  onDownloadProgress?: MediaTransferProgressFn;
  /** 다운로드가 끝나고 복호가 시작되기 직전 1회. */
  onDecryptStart?: () => void;
  /** 취소 — 네이티브 다운로드 task 를 끊는다(복호는 시작되면 못 끊는다). */
  signal?: AbortSignal;
}

/**
 * Bob · normal-chat media 수신 · 복호.
 *
 * @param body       Signal 봉투에서 · 꺼낸 · MediaBody
 * @param messageId  outer 봉투의 · 16B UUID (AD 재조립 필요)
 * @throws {MediaDigestMismatch|MediaDecryptFail|MediaInvalidPadding|MediaError}
 * @throws {ApiRequestError} 네트워크 · 서버 오류
 */
export async function downloadNormalMedia(
  body: MediaBody,
  messageId: Uint8Array,
  hooks?: DownloadNormalMediaHooks,
): Promise<DownloadedNormalMedia> {
  // 훅이 없으면 옵션 인자 자체를 넘기지 않는다 — 빈 객체를 넘겨 두면 호출부 계약이
  // "항상 2번째 인자가 있다" 로 바뀌어, 진행률을 전혀 안 쓰는 경로까지 끌려간다.
  const ciphertext =
    hooks === undefined
      ? await fetchCiphertext(body.attachmentId)
      : await fetchCiphertext(body.attachmentId, {
          ...(hooks.onDownloadProgress !== undefined && { onProgress: hooks.onDownloadProgress }),
          ...(hooks.signal !== undefined && { signal: hooks.signal }),
        });
  if (hooks?.onDecryptStart !== undefined) {
    hooks.onDecryptStart();
    // 한 프레임 양보한다. mediaOpen 은 동기라 JS 스레드를 통째로 잡는데, 바로 이어
    // 호출하면 '푸는 중' 링은 **그려질 기회를 얻지 못한 채** 끝난다(사용자는 다운로드
    // 100% 에서 화면이 멈춘 것으로 본다). 대용량 경로가 청크마다 하는 pacedYield 과
    // 같은 이유의 한 번짜리 양보다.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  // mediaOpen 은 · digest 검증부터 · fail-closed. throws 는 · 그대로 · propagate.
  const plaintext = mediaOpen(body, ciphertext, messageId);
  // Ciphertext 는 · 참조 폐기 · 즉시 · zeroize.
  ciphertext.fill(0);
  return { bytes: plaintext, contentType: body.contentType };
}
