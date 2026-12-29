/**
 * BINU 공유 extension — 사진 앱 공유 시트에서 고른 사진을 App Group 저장소에 넣고 앱을 연다.
 * `@bacons/apple-targets` 가 prebuild 때 이 폴더를 Xcode 타깃으로 붙인다(`ios/` 는 CNG 산출물).
 *
 * App Group 은 앱(app.config.ts)과 같은 규칙 `group.<앱 번들 ID>` — 운영 · dev 앱이 서로의 사진을
 * 보지 않는다. Apple Developer 에 `<앱 번들 ID>.share` App ID 와 이 그룹이 등록돼 있어야 서명된다.
 * 저장소 계약은 modules/binu-share-intake/README.md.
 *
 * @type {import('@bacons/apple-targets/app.plugin').ConfigFunction}
 */
module.exports = (config) => ({
  type: 'share',
  // 앱의 네이티브 모듈 pod(BinuShareIntake)와 Swift 모듈 이름이 겹치지 않게.
  name: 'BinuShareExtension',
  // 공유 시트에 보이는 이름 — dev 앱은 'BINU Dev'.
  displayName: config.name,
  // <앱 번들 ID>.share — ShareInbox.swift 가 이 접미로 앱 번들 ID 를 되찾는다.
  bundleIdentifier: '.share',
  // 앱과 같은 최소 버전. @bacons/apple-targets 기본값(18.0)이면 그 아래 기기에서 공유 시트에 안 나온다.
  deploymentTarget: '16.4',
  frameworks: ['UIKit', 'ImageIO', 'UniformTypeIdentifiers'],
  entitlements: {
    'com.apple.security.application-groups': [`group.${config.ios.bundleIdentifier}`],
  },
});
