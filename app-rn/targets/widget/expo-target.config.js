/**
 * BINU 위젯 extension — 홈 화면 마스티콘 위젯 · 잠금화면 위젯 · Live Activity(다이내믹 아일랜드).
 * `@bacons/apple-targets` 가 prebuild 때 이 폴더를 Xcode 타깃으로 붙인다(`ios/` 는 CNG 산출물).
 *
 * App Group 은 앱(app.config.ts)과 같은 규칙 `group.<앱 번들 ID>` — 운영 · dev 앱이 서로의
 * 위젯 저장소를 보지 않는다. 계약은 modules/binu-widget/README.md.
 *
 * @type {import('@bacons/apple-targets/app.plugin').ConfigFunction}
 */
module.exports = (config) => ({
  type: 'widget',
  // 'BinuWidget' 은 네이티브 모듈 pod(modules/binu-widget/ios/BinuWidget.podspec)의 Swift 모듈
  // 이름과 같아서, 둘이 같은 BinuWidget.swiftmodule 을 만들고 앱이 extension(iOS 17) 쪽을 집어
  // "compiling for iOS 16.4, but module 'BinuWidget' has a minimum deployment target of iOS 17.0" 로 깨졌다.
  name: 'BinuWidgetExtension',
  displayName: 'BINU',
  bundleIdentifier: '.widget',
  // 인터랙티브 위젯(Button(intent:)) · containerBackground — iOS 17.
  deploymentTarget: '17.0',
  frameworks: ['SwiftUI', 'WidgetKit', 'ActivityKit', 'AppIntents'],
  colors: {
    $widgetBackground: '#000000',
    $accent: '#DDEB47',
  },
  entitlements: {
    'com.apple.security.application-groups': [`group.${config.ios.bundleIdentifier}`],
  },
});
