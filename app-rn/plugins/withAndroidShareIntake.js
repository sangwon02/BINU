const { withMainActivity } = require('@expo/config-plugins');

const { patchMainActivity: patchBackKeepsTask } = require('./withAndroidBackKeepsDeepLinkTask');

/**
 * 안드로이드 — 사진 앱에서 공유한 사진을 `MainActivity` 에서 받는다 (2026-11-05).
 *
 * ## 왜 여기서 받나
 *
 * - `ReactActivityLifecycleListener` 로는 놓친다. Expo 의 `ReactActivityDelegateWrapper` 는 앱 로딩이
 *   끝나기 전(`loadAppReady`)에는 `onNewIntent` 를 listener 에 넘기지 않아서, 앱이 켜지는 사이에 온
 *   공유가 사라진다.
 * - `withAndroidBackKeepsDeepLinkTask` 가 `onNewIntent` 에서 extras 를 뺀 사본을 `setIntent` 하므로
 *   사진 목록(`EXTRA_STREAM`)은 그 전에 읽어야 한다. 처음 켤 때는 `onCreate` 에서 읽는다.
 * - 저장된 상태로 다시 만들어질 때 · 최근 앱에서 다시 열 때는 이미 받은 공유라 또 읽지 않는다.
 *
 * ## 플러그인 순서
 *
 * 이 플러그인은 저 플러그인이 만든 `onNewIntent` 에 줄을 넣는다. 그런데 저 플러그인은 `onNewIntent` 가
 * 이미 있으면 멈춘다. 그래서 여기서 저 패치를 먼저 부른다 — 저 패치는 표시를 보고 한 번만 적용되므로,
 * 둘 중 어느 쪽이 먼저 돌아도 결과가 같다.
 *
 * ## 무엇을 바꾸나
 *
 * - `onNewIntent`: extras 를 지우기 전에 `ShareIntakeCapture.capture`.
 * - `onCreate`: 새로 켤 때만 `ShareIntakeCapture.capture`.
 */

const MARKER = '// @binu-share-intake';
const CAPTURE = 'com.binu.shareintake.ShareIntakeCapture.capture(this, intent)';

const NEW_INTENT_ANCHOR =
  /^([ \t]*)setIntent\(Intent\(intent\)\.apply \{ replaceExtras\(Bundle\(\)\) \}\)\n/m;
const ON_CREATE_ANCHOR = /^([ \t]*)super\.onCreate\(null\)\n/m;

function patchMainActivity(src) {
  if (src.includes(MARKER)) return src;
  const base = patchBackKeepsTask(src);
  if (!NEW_INTENT_ANCHOR.test(base) || !ON_CREATE_ANCHOR.test(base)) {
    throw new Error(
      '[withAndroidShareIntake] MainActivity 의 onNewIntent · onCreate 를 찾지 못했다 — ' +
        'withAndroidBackKeepsDeepLinkTask 나 Expo 템플릿이 바뀌었으면 이 플러그인을 확인할 것',
    );
  }
  let out = base.replace(
    NEW_INTENT_ANCHOR,
    (line, indent) =>
      `${indent}${MARKER}: 아래 setIntent 가 extras 를 지우기 전에 공유 사진을 받는다\n` +
      `${indent}// (plugins/withAndroidShareIntake.js)\n` +
      `${indent}${CAPTURE}\n` +
      line,
  );
  out = out.replace(
    ON_CREATE_ANCHOR,
    (line, indent) =>
      `${indent}${MARKER}: 새로 켤 때만 받는다. 저장된 상태 · 최근 앱에서 연 인텐트는 이미 받은 공유다\n` +
      `${indent}// (plugins/withAndroidShareIntake.js)\n` +
      `${indent}if (\n` +
      `${indent}  savedInstanceState == null &&\n` +
      `${indent}  ((intent?.flags ?: 0) and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) == 0\n` +
      `${indent}) {\n` +
      `${indent}  ${CAPTURE}\n` +
      `${indent}}\n` +
      line,
  );
  return out;
}

function withAndroidShareIntake(config) {
  return withMainActivity(config, (cfg) => {
    if (cfg.modResults.language !== 'kt') {
      throw new Error('[withAndroidShareIntake] Kotlin MainActivity 만 지원한다');
    }
    cfg.modResults.contents = patchMainActivity(cfg.modResults.contents);
    return cfg;
  });
}

module.exports = withAndroidShareIntake;
module.exports.patchMainActivity = patchMainActivity;
