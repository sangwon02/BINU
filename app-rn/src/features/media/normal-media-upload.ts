/**
 * Normal-chat media upload orchestrator · Phase 1 M9 B5 (PROTOCOL_SPEC § 11.2).
 *
 * 흐름 (§ 11.2 STEP 4·5):
 *   1. POST /media/upload_ticket { size, content_type } → { attachment_id, upload_url }
 *   2. mediaSeal({ fileBytes, contentType, messageId, thumbnail? }, attachment_id)
 *      → { body: MediaBody, ciphertext }
 *   3. PUT {upload_url} · body = ciphertext
 *   4. 성공 → body 반환 (호출자가 · Signal 봉투 plaintext 로 · 삽입).
 *   5. 실패 (PUT 실패) → DELETE /media/{attachment_id} · best-effort cleanup ·
 *      원래 오류를 · rethrow.
 *
 * ⚠️ attachment_id 순서
 *   PROTOCOL_SPEC § 11.2 STEP 4 는 · `upload_ticket` 이 · seal 이전에 · 발급.
 *   attachment_id 는 · CDN 물리 위치의 · opaque id 로서 · MediaBody 안에 · 들어가
 *   `mediaOpen(body, ct, msgId)` 이 · body.attachmentId 로 · 재조회를 · 하기 때문.
 *   AD 는 · attachment_id 를 · 포함하지 · 않음 (msgId ‖ contentType ‖ originalSize 뿐).
 */

import { aesGcm } from '@/crypto/aes-gcm';
import { mediaSeal, type MediaBody, type MediaThumbnail } from '@/crypto/normal/media/media';

import { deleteMedia, postUploadTicket, putCiphertext } from './normal-media-api';

/** upload 입력 · 순서는 · § 11.2 그대로. */
export interface UploadNormalMediaInput {
  /** 원본 파일 바이트. */
  fileBytes: Uint8Array;
  /** MIME · 예: "image/jpeg" · "audio/opus" · "application/pdf". */
  contentType: string;
  /** 16B UUID · outer 봉투 messageId · AD 에 · 포함. */
  messageId: Uint8Array;
  /** 옵션 · 봉투 안 · inline preview (< 10KB). */
  thumbnail?: MediaThumbnail;
  /** 옵션 · caption · 봉투 안 · 자막. */
  caption?: string;
}

/**
 * 전송 단계 알림.
 *
 * ⚠️ **두 단계 모두 진행률(%)이 없다.** 그 이유를 여기 남겨 둔다:
 *   - 봉인(`mediaSeal`)은 청크 루프가 없는 단일 AES-GCM 호출이다 — 중간 지점이
 *     물리적으로 존재하지 않는다. 100MB 상한이라 네이티브에서는 수백 ms 급이다.
 *   - 업로드(`putCiphertext`)는 `fetch` PUT 이고 RN fetch 에는 **송신 진행률이 없다.**
 *     실측 %를 내려면 암호문을 캐시 임시 파일로 떨군 뒤 `createUploadTask` 로 올려야
 *     하는데(대용량 경로가 그렇게 한다), 그건 인라인 경로의 I/O 형태를 바꾸는 별개
 *     작업이다. 그 전까지는 **지어낸 진행률 대신 불확정 링**을 보여 준다.
 * 그래서 콜백은 fraction 없이 단계만 넘긴다.
 */
export interface UploadNormalMediaHooks {
  onSealStart?: () => void;
  onUploadStart?: () => void;
}

/**
 * Alice · normal-chat media 발송.
 *
 * @returns 성공 시 · MediaBody · 봉투 plaintext 로 · embed.
 * @throws  PUT 실패 · postUploadTicket 실패 시 · original error · propagate ·
 *          PUT 실패 시엔 · 서버측 attachment 자원을 · DELETE (best-effort) 후 · throw.
 */
export async function uploadNormalMedia(
  input: UploadNormalMediaInput,
  hooks?: UploadNormalMediaHooks,
): Promise<MediaBody> {
  // STEP 1 · upload_ticket 발급.
  // Phase 6 (2026-08-03) · content_type 은 · 티켓에 · 실지 않는다 · 봉인 MediaBody
  // 안에만 · 존재. input.contentType 은 · seal 단계에서만 · 사용.
  const ticket = await postUploadTicket({
    size: input.fileBytes.length,
  });

  if (hooks?.onSealStart !== undefined) {
    hooks.onSealStart();
    // mediaSeal 은 동기라 JS 스레드를 통째로 잡는다 — 바로 이어 부르면 '암호화 중'
    // 링이 그려질 기회를 얻지 못한다. 한 프레임만 양보한다
    // (`downloadNormalMedia` 의 복호 직전 양보와 같은 이유).
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }

  // STEP 2 · 봉인.
  //   attachmentId 가 · 결정된 뒤에만 · seal 이 · 실행 · MediaBody 안에 · 들어가야 함.
  //
  // ⚠️ 계측을 남긴다. 이 경로는 대용량 경로와 달리 **실측 진행률이 없어서**(ratio: null)
  // 느릴 때 사용자에게도 개발자에게도 아무 단서가 없었다 — "18MB인데 왜 이렇게
  // 오래 걸리지" 를 로그로 답할 수 없었다. 봉인과 업로드를 나눠 재면 어느 쪽이
  // 병목인지 바로 갈린다(대용량 경로의 encrypted/uploaded 로그와 같은 규율).
  const sealStartedAt = Date.now();
  const seal = mediaSeal(
    {
      fileBytes: input.fileBytes,
      contentType: input.contentType,
      messageId: input.messageId,
      ...(input.thumbnail !== undefined ? { thumbnail: input.thumbnail } : {}),
      ...(input.caption !== undefined ? { caption: input.caption } : {}),
    },
    ticket.attachmentId,
  );

  const sealSeconds = (Date.now() - sealStartedAt) / 1000;
  const mb = input.fileBytes.length / 1e6;
  console.log(
    `[inline-media] sealed ${mb.toFixed(1)} MB in ${sealSeconds.toFixed(1)}s` +
      ` (${(mb / Math.max(sealSeconds, 0.001)).toFixed(1)} MB/s, crypto=${aesGcm.name})`,
  );

  // STEP 3 · CDN 업로드. 실패 시 · cleanup.
  hooks?.onUploadStart?.();
  const uploadStartedAt = Date.now();
  try {
    await putCiphertext(ticket.uploadUrl, seal.ciphertext);
    const upSeconds = (Date.now() - uploadStartedAt) / 1000;
    console.log(
      `[inline-media] uploaded ${mb.toFixed(1)} MB in ${upSeconds.toFixed(1)}s` +
        ` (${(mb / Math.max(upSeconds, 0.001)).toFixed(1)} MB/s)`,
    );
  } catch (err) {
    // Ciphertext 자체는 · 참조 폐기 · GC 대상.
    seal.ciphertext.fill(0);
    // Best-effort · cleanup · 실패해도 · 원래 오류를 · propagate.
    await deleteMedia(ticket.attachmentId);
    throw err;
  }

  // ciphertext 는 · 이미 · 서버로 · 나간 · 참조. 로컬 사본은 · zeroize.
  seal.ciphertext.fill(0);

  return seal.body;
}
