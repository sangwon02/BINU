import { z } from 'zod';

/**
 * Protected-media access contract (P4). Source of truth = server `media` router
 * + `serialize_media_request` + `MediaAccess{Request,Decision}Payload`. The
 * approval workflow is metadata-only (binary delivery is not implemented
 * server-side yet — note the `todo` field on request-access). Non-strict;
 * optionals `.nullish()`.
 */

/** `POST /media/{id}/request-access` body — server `MediaAccessRequestPayload`. */
export const mediaAccessRequestPayloadSchema = z.object({
  device_id: z.string().nullish(),
});
export type MediaAccessRequestPayload = z.infer<typeof mediaAccessRequestPayloadSchema>;

/** `POST /media/{id}/approve|deny` body — server `MediaAccessDecisionPayload`. */
export const mediaAccessDecisionPayloadSchema = z.object({
  requester_username: z.string().nullish(),
  request_id: z.number().nullish(),
});
export type MediaAccessDecisionPayload = z.infer<typeof mediaAccessDecisionPayloadSchema>;

/**
 * 200 body for request-access / approve / deny — `serialize_media_request` plus
 * `message_access_status` (and a `todo` note only on request-access).
 */
export const mediaAccessRequestResponseSchema = z.object({
  request_id: z.number(),
  message_id: z.number(),
  conversation_id: z.string().nullish(),
  requester_username: z.string(),
  owner_username: z.string(),
  status: z.string(),
  requested_at: z.string().nullish(),
  resolved_at: z.string().nullish(),
  message_access_status: z.string().nullish(),
  todo: z.string().nullish(),
});
export type MediaAccessRequestResponse = z.infer<typeof mediaAccessRequestResponseSchema>;

/**
 * `POST /media` 업로드 응답(이슈 #10) — 서버 `MediaStorageMixin.upload_media`.
 * 바이너리를 파일 스토리지에 올리고 돌려주는 참조. media_url 은 "/media/{id}" 상대경로.
 */
export const mediaUploadResponseSchema = z.object({
  media_id: z.string(),
  media_url: z.string(),
  mime_type: z.string().nullish(),
  file_size: z.number().nullish(),
  thumbnail_url: z.string().nullish(),
});
export type MediaUploadResponse = z.infer<typeof mediaUploadResponseSchema>;

/**
 * 대용량 미디어 presigned 업로드 (비밀채팅 동영상) — 서버 `MediaUploadsMixin`.
 * blob 은 E2E 암호문이라 서버는 크기/수명주기만 안다. `requires_auth` 가 true 면
 * 서버 중계 URL(로컬 백엔드) — Bearer 를 붙여야 한다; false 면 presigned S3 URL.
 */
export const createMediaUploadResponseSchema = z.object({
  media_id: z.string(),
  upload: z.object({
    url: z.string(),
    headers: z.record(z.string(), z.string()).nullish(),
    requires_auth: z.boolean(),
  }),
  expires_in: z.number(),
});
export type CreateMediaUploadResponse = z.infer<typeof createMediaUploadResponseSchema>;

/** `POST /media/uploads/{id}/complete` 200 body. */
export const completeMediaUploadResponseSchema = z.object({
  media_id: z.string(),
  status: z.string(),
  file_size: z.number(),
});
export type CompleteMediaUploadResponse = z.infer<typeof completeMediaUploadResponseSchema>;

/** `GET /media/uploads/{id}/download-url` 200 body. */
export const mediaDownloadUrlResponseSchema = z.object({
  download_url: z.string(),
  requires_auth: z.boolean(),
  expires_in: z.number(),
  file_size: z.number(),
});
export type MediaDownloadUrlResponse = z.infer<typeof mediaDownloadUrlResponseSchema>;
