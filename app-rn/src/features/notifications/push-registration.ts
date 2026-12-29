import {
  getMessaging,
  getToken,
  isDeviceRegisteredForRemoteMessages,
  onTokenRefresh,
  registerDeviceForRemoteMessages,
} from '@react-native-firebase/messaging';
import * as Notifications from 'expo-notifications';
import { useEffect } from 'react';
import { AppState, Platform } from 'react-native';

import { apiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { useLanguageStore } from '@/features/i18n/language-store';
import { getOrCreateDeviceId } from '@/features/module/ble/module-binding';
import { AUTH_STATUS } from '@/store/auth';
import { useAuthStore } from '@/store/auth-store';

import { ensureNotificationPermission, pruneMessageChannels } from './chat-notifications';
import { appSoundReady, useAppSoundStore } from './app-sound-store';
import { areAllNotificationsOff, useNotificationMuteStore } from './notification-mute-store';
import { toPushRegisterBody } from './push-registration-model';

/**
 * FCM device-token registration (Issue #34) — the half that makes a notification
 * arrive while the app is KILLED.
 *
 * The server (`services/push.py`) talks to **FCM HTTP v1** directly and puts this
 * string in `message.token`, so what we upload must be an **FCM registration
 * token** on both platforms.
 *
 * ⚠️ This is why we do NOT use `Notifications.getDevicePushTokenAsync()`. On
 * Android it happens to return the FCM token, but on iOS it resolves from
 * `didRegisterForRemoteNotificationsWithDeviceToken` — i.e. the raw **APNs**
 * device token. FCM rejects an APNs token with 400 INVALID_ARGUMENT, which the
 * server maps to `PushTokenUnregistered` and then *deletes the row*. So iOS push
 * silently never worked, and each attempt threw the registration away.
 * `getToken()` from `@react-native-firebase/messaging` is the one API that is
 * defined to return an FCM registration token on both platforms; Firebase maps
 * it to APNs on the iOS side itself.
 *
 * The token is keyed server-side by (username × device_id), where `device_id` is
 * the same stable per-install id the BLE module registration uses
 * (`getOrCreateDeviceId`). FCM rotates tokens; the server upserts in place, so a
 * rotation never leaves a dead row behind.
 */

/**
 * The FCM registration token for this install.
 *
 * On iOS, Firebase can only mint one once the device holds an APNs token. That
 * normally happens automatically via method swizzling, but registration is
 * explicitly awaited here so a cold start can't race `getToken()` into throwing
 * "You must be registered for remote messages before calling getToken".
 */
async function getFcmToken(): Promise<string> {
  const messaging = getMessaging();
  if (Platform.OS === 'ios' && !isDeviceRegisteredForRemoteMessages(messaging)) {
    await registerDeviceForRemoteMessages(messaging);
  }
  return getToken(messaging);
}

/** Register this device's FCM token. Returns false when there is nothing to send
 *  (permission denied, unsupported platform, or no native module — Expo Go).
 *
 *  `askPermission: false` — 권한을 묻지 않고, 이미 허용돼 있을 때만 등록한다. 앱이 앞으로
 *  나올 때마다 다시 등록하는데, 그때마다 권한 창을 띄우면 안 된다. */
export async function registerPushToken(
  options: { askPermission?: boolean } = {},
): Promise<boolean> {
  // 알림 전체 끄기(2026-11-09) — 토큰을 올리지 않는다(서버에 없으면 앱이 꺼져 있을 때도 안 온다).
  // 저장된 값을 다 읽은 뒤에 본다 — 복원 전에 보면 꺼 둔 사람의 토큰을 다시 올린다.
  await useNotificationMuteStore.getState().hydrate();
  if (areAllNotificationsOff()) return false;
  const allowed =
    options.askPermission === false
      ? (await Notifications.getPermissionsAsync()).granted
      : await ensureNotificationPermission();
  if (!allowed) {
    console.warn('[push] not registering: notification permission not granted');
    return false;
  }
  const [token, deviceId] = await Promise.all([
    getFcmToken(),
    getOrCreateDeviceId(),
    // 저장된 알림음을 다 읽은 뒤에 — 복원 전에 보내면 서버가 기본(1번)으로 알린다.
    appSoundReady,
  ]);
  // 알림 문구 언어 — 보내는 순간의 앱 언어. 서버가 "새 메시지" · "친구 요청" 을 이 언어로 보낸다.
  // 알림음 — 서버가 원격 알림을 이 소리 · 안드로이드 채널로 보낸다 (2026-10-30).
  const notifySound = useAppSoundStore.getState().notify;
  const body = toPushRegisterBody(
    { type: Platform.OS, data: token },
    deviceId,
    useLanguageStore.getState().language,
    notifySound,
  );
  if (!body) {
    console.warn('[push] not registering: unusable token or device id');
    return false;
  }
  await apiClient.request(endpoints.pushRegister, { method: 'POST', body });
  // 서버가 이 알림음을 알게 됐다 — 이제 다른 번호의 안드로이드 채널을 지워도 된다 (2026-10-31). 등록하는
  // 사이 알림음을 또 바꿨으면 지우지 않는다(서버는 아직 이 번호를 안다 · 새 번호 등록이 끝나면 정리한다).
  // 알림음을 모르는 옛 서버는 예전 채널로 보내는데, 그 채널은 지우지 않는다(`pruneMessageChannels`).
  if (useAppSoundStore.getState().notify === notifySound) {
    void pruneMessageChannels(notifySound).catch(() => undefined);
  }
  return true;
}

/**
 * Drop this device's token so a logged-out (or swapped) user stops receiving the
 * previous account's notifications. Best-effort by contract — `performLogout`
 * must never be blocked by a network failure.
 */
export async function unregisterPushToken(): Promise<void> {
  const deviceId = await getOrCreateDeviceId();
  if (!deviceId) return;
  await apiClient.request(endpoints.pushUnregister, {
    method: 'POST',
    body: { device_id: deviceId },
  });
}

/** 성공한 뒤 다시 등록하기까지의 최소 간격 — 앱이 앞으로 나올 때마다 시도하되 이보다
 *  자주 서버를 두드리지 않는다. 실패했으면 다음 기회에 바로 다시 한다. */
export const PUSH_REREGISTER_INTERVAL_MS = 30 * 60 * 1000;

/**
 * Register on login, and again whenever it may have gone stale. Mount alongside
 * `useChatNotifications` in the authed shell. Failures are swallowed and logged:
 * a missing push token degrades to "no notification while killed", which must not
 * break the app.
 *
 * ⚠️ 예전엔 로그인한 세션에서 **한 번만** 등록했다 (2026-10-20). 그 한 번이 실패하거나
 * (부팅 순간 망 없음 · 권한을 나중에 설정에서 켬) FCM 이 토큰을 바꾸면, 다음에 앱을 새로
 * 켤 때까지 서버는 옛 토큰을 들고 있거나(→ FCM 거부 → 행 삭제) 아예 토큰이 없어서
 * 앱이 꺼져 있는 동안 알림이 하나도 안 왔다. 이제:
 *   - 앱이 앞으로 나올 때 다시 등록한다 (성공 후 30분 안이면 건너뛴다 · 권한은 묻지 않는다)
 *   - FCM 이 토큰을 바꾸면 바로 새 토큰을 올린다 (`onTokenRefresh`)
 *   - 설정에서 언어를 바꾸면 바로 다시 올린다 (2026-10-24) — 서버 알림 문구가 그 언어를
 *     따른다. 권한은 묻지 않는다. 등록이 진행 중이면 끝난 뒤 한 번만 다시 올린다.
 *   - 알림음을 바꿔도 같다 (2026-10-30) — 서버가 원격 알림 소리 · 채널을 그 소리로 고른다(보낼 때 ·
 *     받을 때 소리는 앱 안에서만 쓰여 다시 올리지 않는다).
 *   - 알림 전체 끄기 (2026-11-09) — 끄면 토큰을 내리고(`unregisterPushToken`) 끈 동안은 올리지
 *     않는다(`registerPushToken` 이 거른다). 다시 켜면 바로 올린다. 내리는 사이 등록이 돌고 있었으면
 *     그 등록이 끝난 뒤 한 번 더 내린다 — 늦게 끝난 등록이 토큰을 되살리지 않게.
 */
export function usePushTokenRegistration(): void {
  const status = useAuthStore((state) => state.status);
  useEffect(() => {
    if (status !== AUTH_STATUS.authenticated) return undefined;
    let lastSuccessAt = 0;
    let inFlight = false;
    let disposed = false;
    // 등록 중에 언어 · 알림음이 바뀌었다 — 그 등록은 옛 값을 실었을 수 있으니 끝나면 다시 올린다.
    let settingChangedInFlight = false;
    // 알림을 껐는데 토큰 내리기가 실패했다(망 없음 등) — 앱이 앞으로 나올 때 다시 내린다. 서버에 남아
    // 있으면 앱이 꺼져 있을 때 알림이 계속 온다.
    let dropPending = false;
    const dropToken = () => {
      dropPending = true;
      void unregisterPushToken()
        .then(() => {
          if (areAllNotificationsOff()) dropPending = false;
        })
        .catch((error: unknown) => {
          console.warn('[push] unregister on notifications-off failed:', error);
        });
    };
    const attempt = (
      reason: 'login' | 'foreground' | 'token-refresh' | 'language' | 'sound' | 'notifications-on',
    ) => {
      if (disposed) return;
      if (inFlight) {
        if (reason === 'language' || reason === 'sound') settingChangedInFlight = true;
        return;
      }
      if (lastSuccessAt !== 0 && Date.now() - lastSuccessAt < PUSH_REREGISTER_INTERVAL_MS) return;
      inFlight = true;
      settingChangedInFlight = false;
      let posted = false;
      void registerPushToken({ askPermission: reason === 'login' || reason === 'notifications-on' })
        .then((ok) => {
          posted = ok;
          // 도중에 언어가 바뀌었으면 이 성공은 치지 않는다 — 바로 아래에서 새 언어로 다시 올린다.
          if (ok && !settingChangedInFlight) lastSuccessAt = Date.now();
        })
        .catch((error: unknown) => {
          // Expo Go has no FCM native module, and a denied permission is a normal
          // user choice — neither is worth surfacing.
          console.warn(`[push] token registration skipped (${reason}):`, error);
        })
        .finally(() => {
          inFlight = false;
          if (areAllNotificationsOff()) {
            lastSuccessAt = 0;
            // 올리는 사이 껐다 · 로그인 때 이미 꺼져 있었다(지난 세션의 토큰이 남았을 수 있다).
            if (posted || reason === 'login') dropToken();
            return;
          }
          if (settingChangedInFlight) attempt('language');
        });
    };
    attempt('login');
    const appState = AppState.addEventListener('change', (next) => {
      if (next !== 'active') return;
      if (dropPending && areAllNotificationsOff()) {
        dropToken();
        return;
      }
      attempt('foreground');
    });
    const offLanguage = useLanguageStore.subscribe((state, prev) => {
      if (state.language === prev.language) return;
      // 실패해도 다음에 앱이 앞으로 나올 때 다시 올리도록 간격을 비운다.
      lastSuccessAt = 0;
      attempt('language');
    });
    const offSound = useAppSoundStore.subscribe((state, prev) => {
      if (state.notify === prev.notify) return;
      lastSuccessAt = 0;
      attempt('sound');
    });
    const offAllNotifications = useNotificationMuteStore.subscribe((state, prev) => {
      if (state.allOff === prev.allOff) return;
      lastSuccessAt = 0;
      if (state.allOff) {
        // 등록이 돌고 있으면 위 `finally` 가 끝난 뒤 내린다.
        if (!inFlight) dropToken();
        return;
      }
      dropPending = false;
      attempt('notifications-on');
    });
    let offRefresh: () => void = () => {};
    try {
      offRefresh = onTokenRefresh(getMessaging(), () => {
        lastSuccessAt = 0; // 새 토큰은 간격과 상관없이 바로 올린다.
        attempt('token-refresh');
      });
    } catch (error: unknown) {
      console.warn('[push] onTokenRefresh unavailable:', error); // Expo Go
    }
    return () => {
      disposed = true;
      appState.remove();
      offLanguage();
      offSound();
      offAllNotifications();
      offRefresh();
    };
  }, [status]);
}
