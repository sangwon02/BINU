import { z } from 'zod';

/**
 * Profile contract. Source of truth = server `binu_server/api/routers/me.py` +
 * `services/profile.py` (`_serialize_me`), plus `services/profile_validation.py`.
 *
 * Endpoints: GET /me, PATCH /me/handle|nickname|bio, POST/DELETE /me/profile-image,
 * GET /handle/suggest, GET /username/check.
 */

/** `GET /me` 200 body. `profile_image_url` is a relative path or null. */
export const meResponseSchema = z.object({
  username: z.string(),
  handle: z.string().nullish(),
  nickname: z.string().default(''),
  bio: z.string().default(''),
  phone: z.string().nullish(),
  profile_image_url: z.string().nullish(),
  handle_changed_at: z.string().nullish(),
  /**
   * 비공개 계정 — 켜면 나를 추가할 때 내 승인이 필요하다 (2026-10-27).
   *
   * ⚠️ **옛 서버는 이 칸이 없다.** 그래서 이 값이 있느냐 없느냐가 곧 "서버가 한쪽 추가 · 차단을
   * 아는가" 의 신호다(`useSocialCapability`). 기본값을 주면 그 신호가 사라지니 주지 마라.
   */
  is_private: z.boolean().optional(),
  /**
   * 서버가 아는 기능 (2026-10-31) — 예: `'contacts_sync'`(연락처로 친구 자동 추가).
   *
   * 옛 서버는 이 칸이 없다 = 그 기능이 없다. 시험 요청으로 알아보지 않으려고 `/me` 에 싣는다
   * (연락처 맞추기는 시험 한 번에도 하루 한도를 쓴다). 모르는 값은 그냥 무시한다.
   */
  features: z.array(z.string()).optional(),
});
export type MeResponse = z.infer<typeof meResponseSchema>;

/** `PATCH /me/privacy` body · 200 body (2026-10-27). */
export const privacyRequestSchema = z.object({
  is_private: z.boolean(),
});
export type PrivacyRequest = z.infer<typeof privacyRequestSchema>;

export const privacyResponseSchema = z.object({
  is_private: z.boolean(),
});
export type PrivacyResponse = z.infer<typeof privacyResponseSchema>;

/** `PATCH /me/handle` body. */
export const changeHandleRequestSchema = z.object({
  handle: z.string(),
});
export type ChangeHandleRequest = z.infer<typeof changeHandleRequestSchema>;

/** `PATCH /me/handle` 200 body. */
export const changeHandleResponseSchema = z.object({
  handle: z.string(),
  handle_changed_at: z.string().nullish(),
});
export type ChangeHandleResponse = z.infer<typeof changeHandleResponseSchema>;

/** `PATCH /me/nickname` body. */
export const changeNicknameRequestSchema = z.object({
  nickname: z.string(),
});
export type ChangeNicknameRequest = z.infer<typeof changeNicknameRequestSchema>;

/** `PATCH /me/nickname` 200 body. */
export const changeNicknameResponseSchema = z.object({
  nickname: z.string(),
});
export type ChangeNicknameResponse = z.infer<typeof changeNicknameResponseSchema>;

/** `PATCH /me/bio` body — 빈 문자열이면 서버에서 NULL 로 저장(=삭제). */
export const changeBioRequestSchema = z.object({
  bio: z.string().nullish(),
});
export type ChangeBioRequest = z.infer<typeof changeBioRequestSchema>;

/** `PATCH /me/bio` 200 body. */
export const changeBioResponseSchema = z.object({
  bio: z.string(),
});
export type ChangeBioResponse = z.infer<typeof changeBioResponseSchema>;

/** `POST /me/profile-image` / `DELETE /me/profile-image` 200 body. */
export const profileImageResponseSchema = z.object({
  profile_image_url: z.string().nullish(),
});
export type ProfileImageResponse = z.infer<typeof profileImageResponseSchema>;

/** `GET /handle/suggest` 200 body — 가입 화면 "랜덤" 버튼 응답. */
export const handleSuggestResponseSchema = z.object({
  handle: z.string(),
});
export type HandleSuggestResponse = z.infer<typeof handleSuggestResponseSchema>;

/**
 * `GET /username/check?username=...` 200 body. `reason` 은 `available=false`일 때만
 * 의미가 있으며, 클라가 안내 문구를 분기한다.
 */
export const usernameCheckResponseSchema = z.object({
  available: z.boolean(),
  // 'INVALID' 는 서버 validate_username 의 정책 위반(대문자·허용문자·길이) 사유다.
  // 예전엔 enum 에 빠져 있어서 대문자가 섞인 아이디를 넣으면 응답 parse 가 그대로
  // 터졌고, checkUsernameAction 의 catch 가 이를 삼켜 중복확인이 조용히 무력화됐다.
  reason: z.enum(['EMPTY', 'TOO_SHORT', 'TAKEN', 'INVALID']).nullish(),
  /** 'INVALID' 일 때 서버가 주는 구체 사유(한국어). 없을 수도 있다. */
  message: z.string().nullish(),
});
export type UsernameCheckResponse = z.infer<typeof usernameCheckResponseSchema>;
/**
 * `GET /handle/check` 200 body — @핸들 사전 중복확인.
 *
 * ⚠️ 소유자 정보(username·nickname·프로필)는 **응답에 없다.** 있으면 핸들 하나로
 * "그게 누구인지" 를 캐낼 수 있어 이 엔드포인트가 곧 사용자 열거 수단이 된다.
 */
export const handleCheckResponseSchema = z.object({
  available: z.boolean(),
  /** EMPTY | INVALID | SELF | TAKEN | null(사용 가능) */
  reason: z.string().nullish(),
  /** 서버가 고른 한국어 사유. 클라가 다시 판정하지 않게 그대로 보여 준다. */
  message: z.string().nullish(),
});
export type HandleCheckResponse = z.infer<typeof handleCheckResponseSchema>;
