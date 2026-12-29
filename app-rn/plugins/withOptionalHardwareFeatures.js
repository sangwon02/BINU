const { withAndroidManifest } = require('@expo/config-plugins');

/**
 * 권한 · 화면 고정에서 Android 가 **필수**로 추론하는 하드웨어 기능을 선택사항으로 표시한다
 * (2026-11-22 · Play Console "필수 하드웨어 기능 선언으로 인해 앱의 사용 가능 여부가 제한됨").
 *
 * - `android.hardware.screen.portrait` — `app.json` 의 `"orientation": "portrait"` 가 메인
 *   화면을 `screenOrientation="portrait"` 로 고정해 생긴다. 가로 전용 화면(일부 태블릿 ·
 *   Chromebook · XR)에는 설치되지 않았다. 세로 고정 자체는 그대로다.
 * - `android.hardware.wifi` — react-native-blob-util 이 넣는 `ACCESS_WIFI_STATE` 가 만든다.
 *   앱은 Wi-Fi 하드웨어가 꼭 있어야 하는 기능이 없다(셀룰러 · 유선으로도 된다).
 *
 * `required="false"` 는 "있으면 쓰되 없어도 설치" 라는 뜻이고 앱 동작은 바꾸지 않는다.
 */
const OPTIONAL_FEATURES = ['android.hardware.screen.portrait', 'android.hardware.wifi'];

module.exports = function withOptionalHardwareFeatures(config) {
  return withAndroidManifest(config, (config) => {
    const manifest = config.modResults.manifest;
    const features = (manifest['uses-feature'] ?? []).filter(
      (feature) => !OPTIONAL_FEATURES.includes(feature.$['android:name']),
    );
    for (const name of OPTIONAL_FEATURES) {
      features.push({ $: { 'android:name': name, 'android:required': 'false' } });
    }
    manifest['uses-feature'] = features;
    return config;
  });
};
