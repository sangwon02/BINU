/**
 * FLAG_SECURE parity for the secure media viewer (legacy SecureMediaViewerScreen).
 *
 * Legacy applied `WindowManager.LayoutParams.FLAG_SECURE` on the window while the
 * viewer was on screen — blocking screenshots, screen recording, and the recent-
 * apps thumbnail — unless the debug demo build set
 * `BuildConfig.BINU_ALLOW_SCREEN_CAPTURE`. The RN equivalent calls
 * expo-screen-capture `preventScreenCaptureAsync` on focus and
 * `allowScreenCaptureAsync` on blur.
 *
 * Platform limit (documented per docs/architecture mapping table): on Android
 * FLAG_SECURE fully PREVENTS capture; on iOS expo-screen-capture cannot fully
 * prevent a screenshot — it can only DETECT one after the fact. The viewer still
 * enables the guard on both platforms; iOS coverage is best-effort by design.
 */

/** Tag pairing prevent/allow calls so nested guards don't clear each other. */
export const SECURE_MEDIA_CAPTURE_TAG = 'secure-media-viewer';

/**
 * Distinct tag for the secret (E2EE) chat thread. Kept separate from the media
 * viewer tag so opening the viewer from inside a secret room (nested guards)
 * can't release the room's capture block when the viewer blurs.
 */
export const SECRET_CHAT_CAPTURE_TAG = 'secret-chat-thread';

/**
 * Distinct tag for the 비밀 단체채팅 thread. 1:1 과 태그를 분리해서 두 화면이
 * 동시에 mount 되어도 서로의 capture block 을 해제하지 않는다.
 */
export const SECRET_GROUP_CHAT_CAPTURE_TAG = 'secret-group-chat-thread';

/**
 * 화면 캡처 차단 **opt-in** 스위치 — 기본값은 "캡처 허용" 이다.
 *
 * ## 2026-09-04 정책 뒤집기
 *
 * 원래는 기본이 차단이었고, 문서·발표용으로 열려면 `.env`
 * (`EXPO_PUBLIC_ALLOW_SCREEN_CAPTURE`) 나 설정 화면의 런타임 스위치를 켜야 했다.
 * 두 경로 다 실사용에서 값을 못 했다:
 *
 *   1. `.env` 는 gitignore 라 EAS 빌드 머신에 올라가지 않는다 → 설치된 빌드에서는
 *      **애초에 먹지 않는** 스위치였다.
 *   2. 그래서 설정 화면에 런타임 스위치를 뒀더니, 캡처할 때마다 설정에 들어가 켜고
 *      끝나면 다시 꺼야 했다. 켜 둔 채 잊으면 보호가 없는 것과 같아서, "기본 차단"
 *      이 주는 안전은 실제로 얻지 못하면서 조작 비용만 남았다.
 *
 * 그래서 **기본을 허용으로 뒤집고 스위치는 하나만 남긴다.** 다시 잠글 땐 빌드 시
 * `EXPO_PUBLIC_BLOCK_SCREEN_CAPTURE=1` 한 줄이면 된다 — eas.json 의 `env` 는 `.env`
 * 와 달리 EAS 빌드 머신에 실제로 전달되므로 거기에 넣어라. 차단 배선(호출부의
 * `useScreenCaptureGuard`)은 그대로 살아 있어서, 이 플래그만 켜면 비밀 1:1 · 비밀
 * 그룹 · 보안 미디어 뷰어가 다시 FLAG_SECURE 를 건다.
 */
const CAPTURE_BLOCKED_BY_ENV = process.env.EXPO_PUBLIC_BLOCK_SCREEN_CAPTURE === '1';

/**
 * Whether the viewer should block screen capture. **Default OFF**(캡처 허용).
 * 위 {@link CAPTURE_BLOCKED_BY_ENV} 로 빌드한 경우에만 차단하고, 그 빌드에서도
 * 호출부가 `allowCaptureOverride === true` 를 넘기면(legacy
 * BuildConfig.BINU_ALLOW_SCREEN_CAPTURE 데모 경로) 열어 준다.
 */
export function shouldPreventScreenCapture(allowCaptureOverride?: boolean): boolean {
  if (!CAPTURE_BLOCKED_BY_ENV) return false;
  return allowCaptureOverride !== true;
}
