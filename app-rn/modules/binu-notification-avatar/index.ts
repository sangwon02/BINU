/**
 * `modules/binu-notification-avatar` · Expo Module JS entry.
 *
 * 앱 코드에서는 `@/features/notifications/notification-avatar` 를 통해 접근 · 이 파일 자체를
 * import 하지 않는다. Expo autolinking 이 `expo-module.config.json` 을 스캔해 native 층을
 * 등록하기 위해서만 존재 (`modules/binu-widget` 와 같은 구조).
 */

import { requireOptionalNativeModule } from 'expo-modules-core';

import type { NotificationAvatarNativeModule } from '@/features/notifications/notification-avatar';

const BinuNotificationAvatar =
  requireOptionalNativeModule<NotificationAvatarNativeModule>('BinuNotificationAvatar');

export default BinuNotificationAvatar;
