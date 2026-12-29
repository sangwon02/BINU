import { z } from 'zod';

/**
 * Devices / keys contract (P4). Source of truth = server `devices_keys` router
 * + `DeviceRegisterReq` (binu_server/schemas.py) + legacy `DeviceRemoteDtos`.
 * Optionals use `.nullish()` and the schemas stay non-strict (unknown keys are
 * stripped, never rejected) so server-side additions don't break the client.
 */

/** `POST /devices/register` body — server `DeviceRegisterReq`.
 *  `chat_enc_public_key`: 일반채팅 E2E 전용 디바이스 공개키(모듈 키와 별개, 모듈 없이도
 *  항상 등록). 방키 ECIES wrap 수신용. 서버 additive 필드 — 구서버는 무시(strip). */
export const deviceRegisterRequestSchema = z.object({
  device_name: z.string(),
  device_enc_public_key: z.string().nullish(),
  chat_enc_public_key: z.string().nullish(),
  phone_binding_public_key: z.string().nullish(),
  device_id: z.string().nullish(),
  module_id: z.string().nullish(),
  module_public_key_fingerprint: z.string().nullish(),
});
export type DeviceRegisterRequest = z.infer<typeof deviceRegisterRequestSchema>;

/** `POST /devices/register` 200 body. */
export const deviceRegisterResponseSchema = z.object({
  device_id: z.string(),
  user_id: z.string(),
  device_name: z.string(),
  module_id: z.string().nullish(),
  module_public_key_fingerprint: z.string().nullish(),
  bound_at: z.string().nullish(),
});
export type DeviceRegisterResponse = z.infer<typeof deviceRegisterResponseSchema>;

/** `GET /keys/{device_id}` and `GET /keys/by-user/{username}` 200 body.
 *  `chat_enc_public_key`: 일반채팅 방키를 이 사용자에게 wrap 할 때 쓰는 공개키
 *  (모듈 키 `device_enc_public_key`와 별개 — 문맥에 맞는 키를 골라야 함). */
export const devicePublicKeyResponseSchema = z.object({
  device_id: z.string(),
  user_id: z.string(),
  device_enc_public_key: z.string().nullish(),
  chat_enc_public_key: z.string().nullish(),
  phone_binding_public_key: z.string().nullish(),
});
export type DevicePublicKeyResponse = z.infer<typeof devicePublicKeyResponseSchema>;

/** `DELETE /devices/binding` 200 body (dev-only module-binding reset). */
export const deviceBindingResetResponseSchema = z.object({
  status: z.string(),
  message: z.string().nullish(),
});
export type DeviceBindingResetResponse = z.infer<typeof deviceBindingResetResponseSchema>;
