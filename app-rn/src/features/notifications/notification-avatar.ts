import { cacheDirectory, downloadAsync, getInfoAsync } from 'expo-file-system/legacy';
import { requireOptionalNativeModule } from 'expo-modules-core';
import type { NotificationContentAttachmentIos } from 'expo-notifications';
import { Platform } from 'react-native';

/** 프사를 못 받아도 알림을 이 이상 늦추지 않는다. */
const AVATAR_WAIT_MS = 3000;

/** 안드로이드 — 예약한 알림이 아직 안 떴으면 이만큼 쉬고 다시 본다. */
const ANDROID_RETRY_MS = 200;
const ANDROID_RETRIES = 10;

/** `modules/binu-notification-avatar` (안드로이드 전용). */
export interface NotificationAvatarNativeModule {
  /** 그 알림이 떠 있으면 프사를 큰 아이콘으로 붙이고 true · 아직 안 떴으면 false. */
  apply(identifier: string, fileUri: string): Promise<boolean>;
}

const NativeAvatar =
  Platform.OS === 'android'
    ? requireOptionalNativeModule<NotificationAvatarNativeModule>('BinuNotificationAvatar')
    : null;

/** 프사 주소 하나를 받는다 — 시간 안에 못 받으면 null. */
async function download(uri: string, target: string): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), AVATAR_WAIT_MS);
    });
    const result = await Promise.race([downloadAsync(uri, target), timeout]);
    if (result === null || result.status !== 200) return null;
    return result.uri;
  } catch {
    return null;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * 앱이 직접 띄우는 아이폰 알림의 프사 첨부 — 알림 오른쪽에 작게 붙는다. 첨부는 로컬 파일만 받아서
 * 내려받아 넘긴다(시스템이 파일을 가져간다). 못 받으면 프사 없이 띄운다. 안드로이드는
 * `attachAndroidNotificationAvatar`.
 */
export async function notificationAvatarAttachments(
  uri: string | undefined,
): Promise<NotificationContentAttachmentIos[] | undefined> {
  if (Platform.OS !== 'ios' || uri === undefined || cacheDirectory === null) return undefined;
  const local = await download(uri, `${cacheDirectory}notification-avatar-${Date.now()}.jpg`);
  if (local === null) return undefined;
  return [{ identifier: 'sender-avatar', url: local, type: 'public.jpeg' }];
}

/** 같은 사람 알림이 이어질 때 다시 받지 않도록 — 주소마다 파일 하나. 주소가 바뀌면(새 사진) 새로 받는다. */
const androidFiles = new Map<string, string>();

function androidFileName(uri: string): string {
  let hash = 0;
  for (let i = 0; i < uri.length; i += 1) hash = (Math.imul(hash, 31) + uri.charCodeAt(i)) | 0;
  return `notification-avatar-${(hash >>> 0).toString(36)}.img`;
}

async function androidAvatarFile(uri: string): Promise<string | null> {
  if (cacheDirectory === null) return null;
  const known = androidFiles.get(uri);
  if (known !== undefined) {
    const info = await getInfoAsync(known).catch(() => null);
    if (info?.exists === true) return known;
    androidFiles.delete(uri);
  }
  const local = await download(uri, `${cacheDirectory}${androidFileName(uri)}`);
  if (local !== null) androidFiles.set(uri, local);
  return local;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * 안드로이드 — 이미 띄운 알림(`identifier`)에 보낸 사람 프사를 큰 아이콘으로 붙인다 (2026-11-09).
 * expo-notifications 의 로컬 알림에는 이미지 필드가 없어서, 알림은 먼저 바로 띄우고(늦추지 않는다)
 * 프사를 받는 대로 네이티브 모듈이 같은 알림을 소리 없이 다시 올린다. 못 받으면 앱 아이콘 그대로다.
 */
export async function attachAndroidNotificationAvatar(
  identifier: string,
  uri: string | undefined,
): Promise<void> {
  if (Platform.OS !== 'android' || uri === undefined || NativeAvatar === null) return;
  try {
    const file = await androidAvatarFile(uri);
    if (file === null) return;
    for (let attempt = 0; attempt < ANDROID_RETRIES; attempt += 1) {
      if (await NativeAvatar.apply(identifier, file)) return;
      await sleep(ANDROID_RETRY_MS);
    }
  } catch {
    // 프사는 덤이다 — 알림은 이미 떠 있다.
  }
}
