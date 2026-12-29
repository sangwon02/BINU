/**
 * Pure FCM push-token registration logic (Issue #34). React-free and free of
 * `expo-notifications` runtime imports, same split as `chat-notification-model.ts`.
 *
 * Remote push is what makes a notification arrive when the app process is DEAD.
 * The WS-driven local notification (`chat-notifications.ts`) can't do that — no
 * process, no socket. Both paths exist and are mutually exclusive by construction:
 * the server only pushes to members with **no live WS connection**, so an online
 * app never gets both a local notification and an FCM one for the same message.
 */

import type { AppLanguage } from '@/features/i18n/language-store';

import type { AppSoundId } from './app-sounds';

/** Platforms the server's `platform` column accepts. Web has no FCM path here. */
export const PUSH_PLATFORMS = ['android', 'ios'] as const;
export type PushPlatform = (typeof PUSH_PLATFORMS)[number];

/** Body of `POST /push/register`. `username` is NOT sent — the server takes it
 *  from the Bearer token, so a client can't register a token onto someone else. */
export interface PushRegisterBody {
  token: string;
  platform: PushPlatform;
  device_id: string;
  /** 알림 문구 언어 (2026-10-24) — 서버가 "새 메시지" · "친구 요청" 을 이 언어로 보낸다.
   *  이 필드를 모르는 옛 서버는 무시한다(pydantic 기본값 extra=ignore). */
  language?: AppLanguage;
  /** 알림음 (2026-10-30 · 1번 ~ 6번) — 서버가 이 기기에 그 소리 · 안드로이드 채널로 보낸다
   *  (`app-sounds.ts`). 옛 서버는 무시하고 예전 채널(`binu_normal_messages`)로 보낸다 — 앱은 그 채널을
   *  지우지 않고 남겨 두므로(2026-10-31) 기본음으로 예전처럼 뜬다. */
  notify_sound?: AppSoundId;
}

/**
 * Shape of `Notifications.getDevicePushTokenAsync()`'s result, narrowed to what
 * we consume. `data` is typed `any` upstream; on native it's the FCM/APNs token
 * string, on web it's a subscription object — hence the runtime string check.
 */
export interface DevicePushTokenLike {
  type: string;
  data: unknown;
}

function isPushPlatform(value: string): value is PushPlatform {
  return (PUSH_PLATFORMS as readonly string[]).includes(value);
}

/**
 * Build the register body, or null when this token can't be registered — an
 * unsupported platform (web) or a non-string token payload. Returning null keeps
 * the caller from POSTing garbage the server would 422 on.
 */
export function toPushRegisterBody(
  token: DevicePushTokenLike,
  deviceId: string,
  language?: AppLanguage,
  notifySound?: AppSoundId,
): PushRegisterBody | null {
  if (!isPushPlatform(token.type)) return null;
  if (typeof token.data !== 'string' || token.data.length === 0) return null;
  if (!deviceId) return null;
  const body: PushRegisterBody = { token: token.data, platform: token.type, device_id: deviceId };
  if (language) body.language = language;
  if (notifySound) body.notify_sound = notifySound;
  return body;
}
