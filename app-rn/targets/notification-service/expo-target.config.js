/**
 * BINU 알림 서비스 extension(Notification Service Extension) — 앱이 꺼져 있을 때 온 일반채팅 푸시로
 * 홈 위젯의 편지 수 · 보낸 사람을 바로 올리고(안드로이드 `LetterPushReceiver.kt` 의 iOS 짝), 보낸 사람
 * 프사를 알림에 붙인다(`SenderAvatar.swift` · 2026-11-06).
 * `@bacons/apple-targets` 가 prebuild 때 이 폴더를 Xcode 타깃으로 붙인다(`ios/` 는 CNG 산출물).
 *
 * 제목 · 본문은 바꾸지 않는다. 프사가 붙으려면 앱(app.config.ts)에 communication 권한과
 * `NSUserActivityTypes` 가 있어야 한다. 서버가 alert 푸시에
 * `mutable-content: 1` 을 실어야 이 extension 이 돈다(`server/binu_server/services/push.py` `FcmSender.send`).
 *
 * App Group 은 위젯(`targets/widget/expo-target.config.js`) · 앱(app.config.ts)과 같은 `group.<앱 번들 ID>`.
 * 계약은 modules/binu-widget/README.md(iOS · 앱이 꺼져 있을 때).
 *
 * @type {import('@bacons/apple-targets/app.plugin').ConfigFunction}
 */
module.exports = (config) => ({
  type: 'notification-service',
  // 앱 · 위젯 extension 의 Swift 모듈 이름(BinuWidget · BinuWidgetExtension)과 겹치지 않게.
  name: 'BinuNotificationService',
  displayName: 'BINU',
  // <앱 번들 ID>.notification-service — NotificationService.swift 가 이 접미로 앱 번들 ID 를 되찾는다.
  bundleIdentifier: '.notification-service',
  // 앱과 같은 최소 버전(Expo SDK 56 기본 iOS 16.4). 앱보다 높으면 그 아래 기기에서는 extension 이 돌지 않는다.
  deploymentTarget: '16.4',
  frameworks: ['UserNotifications', 'WidgetKit', 'Intents'],
  entitlements: {
    'com.apple.security.application-groups': [`group.${config.ios.bundleIdentifier}`],
  },
});
