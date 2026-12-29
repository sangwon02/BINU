import fs from 'fs';

import type { ConfigContext, ExpoConfig } from 'expo/config';

/**
 * Dynamic config layered on top of app.json. Server target (mock / remote /
 * local LAN) is injected via EXPO_PUBLIC_* env vars instead of the legacy
 * Gradle build variants (debug/remoteSmoke/...). `extra` is read at runtime via
 * expo-constants.
 *
 * APP_VARIANT=development (eas.json `dev` 프로필) 이면 별도 번들 ID
 * (com.klstudio.binu.dev) 로 빌드돼 운영 앱과 한 기기에 동시 설치된다.
 * App Store Connect 에도 별도 앱("BINU Dev")으로 올라간다.
 */
const IS_DEV_VARIANT = process.env.APP_VARIANT === 'development';

const DEV_BUNDLE_ID = 'com.klstudio.binu.dev';

/**
 * 홈 화면 · 잠금화면 위젯과 앱이 함께 쓰는 App Group. 번들 ID 에서 만든다 — 운영 · dev 앱이
 * 서로의 위젯 저장소를 보지 않게(`targets/widget/expo-target.config.js` 도 같은 규칙).
 * Apple Developer 에 `group.<번들 ID>` 를 등록해 두어야 서명된다.
 */
function appGroupFor(bundleId: string): string {
  return `group.${bundleId}`;
}

export default ({ config }: ConfigContext): ExpoConfig => {
  const iosBundleId = IS_DEV_VARIANT
    ? DEV_BUNDLE_ID
    : (config.ios?.bundleIdentifier ?? 'com.klstudio.binu');
  return {
    ...config,
    name: IS_DEV_VARIANT ? 'BINU Dev' : (config.name ?? 'BINU'),
    slug: config.slug ?? 'binu',
    // 운영 앱과 딥링크가 서로 가로채지 않도록 scheme 도 분리
    scheme: IS_DEV_VARIANT ? 'binu-dev' : config.scheme,
    ios: {
      ...config.ios,
      entitlements: {
        ...config.ios?.entitlements,
        // 위젯 extension 이 같은 그룹을 미러링한다(@bacons/apple-targets).
        'com.apple.security.application-groups': [appGroupFor(iosBundleId)],
        // 알림에 보낸 사람 프사를 붙인다(`targets/notification-service/SenderAvatar.swift`).
        'com.apple.developer.usernotifications.communication': true,
      },
      infoPlist: {
        ...config.ios?.infoPlist,
        // 다이내믹 아일랜드 · 잠금화면 Live Activity(일정 카운트다운 · 편지 도착).
        NSSupportsLiveActivities: true,
        // 프사 알림이 쓰는 메시지 intent — 빠지면 프사 없이 뜬다.
        NSUserActivityTypes: ['INSendMessageIntent'],
      },
      ...(IS_DEV_VARIANT && {
        bundleIdentifier: DEV_BUNDLE_ID,
        // Firebase 콘솔에 com.klstudio.binu.dev iOS 앱을 추가하고 받은 plist.
        // 아직 없으면 운영 plist 로 폴백 — 빌드·실행은 되지만 dev 앱 푸시는 안 온다.
        googleServicesFile:
          process.env.GOOGLE_SERVICES_INFO_PLIST_DEV ??
          (fs.existsSync('./GoogleService-Info.dev.plist')
            ? './GoogleService-Info.dev.plist'
            : config.ios?.googleServicesFile),
      }),
    },
    android: {
      ...config.android,
      ...(IS_DEV_VARIANT && { package: DEV_BUNDLE_ID }),
    },
    extra: {
      ...config.extra,
      serverBaseUrl: process.env.EXPO_PUBLIC_SERVER_BASE_URL ?? 'http://localhost:8000',
      serverWsUrl: process.env.EXPO_PUBLIC_SERVER_WS_URL ?? 'ws://localhost:8000',
      drmBaseUrl: process.env.EXPO_PUBLIC_DRM_BASE_URL ?? 'http://127.0.0.1:18080',
    },
  };
};
