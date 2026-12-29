const { withMainActivity } = require('@expo/config-plugins');

/**
 * 안드로이드 — 위젯 · 딥링크 · 알림으로 켠 앱도 뒤로 가기에 **닫지 않고 뒤로 보낸다**, 그리고
 * 나중에 받은 링크를 앱이 읽게 한다 (2026-10-27).
 *
 * ## 왜 필요한가
 *
 * 1. **뒤로 가기.** Android 14+ 는 마지막 뒤로 가기에 앱을 뒤로 보내는 것을 **홈 화면 아이콘으로
 *    켰을 때만** 한다. 위젯 편지(`binu://chat/…`) · 알림 탭으로 켠 앱은 화면이 닫힌다. 프로세스는
 *    살아 있어서 다음에 화면을 새로 만들 때 expo-router 가 안드로이드에서 직전 화면을 되살리는데
 *    (`useStore` 의 storeRef 복원), 그러면 그 사이 위젯에서 누른 **새 방 링크는 버려졌다.**
 *    화면을 닫지 않으면 다음 위젯 탭은 살아 있는 화면에 새 링크로 들어가 그 방으로 간다
 *    (singleTask · onNewIntent). Android 11 이하는 Expo 템플릿이 이미 이렇게 한다.
 * 2. **새 링크.** 시스템이 프로세스를 정리한 뒤 위젯 · 아이콘을 누르면, 안드로이드는 처음 켤 때의
 *    인텐트(예전 방 링크)로 화면을 다시 만들고 새 인텐트는 `onNewIntent` 로 따로 준다. 앱(RN)은
 *    시작 링크를 `getIntent()` 에서 읽으므로 예전 방이 열렸다. 새 인텐트의 **링크(action · data)만**
 *    `setIntent` 해 둔다 — 알림 extras 까지 담아 두면 화면이 다시 만들어질 때(글꼴 · 언어 변경 등)
 *    지난 알림 탭이 다시 처리돼 그 방이 또 열린다.
 * 3. **지난 알림.** 저장된 상태로 화면이 다시 만들어질 때(설정 변경 · 프로세스 정리 후) `getIntent()` 는
 *    처음 켤 때의 인텐트라, 알림으로 켠 앱이면 그 알림 탭이 다시 처리됐다. 이미 처리한 것이니
 *    그 표시(`google.message_id`)를 지운다. 알림으로 처음 켤 때는 저장된 상태가 없어 그대로 처리된다.
 *
 * ## 무엇을 바꾸나 (Expo 템플릿 MainActivity)
 *
 * - `invokeDefaultOnBackPressed`: 태스크의 첫 화면이면 `moveTaskToBack`.
 * - `onNewIntent`: extras 를 뺀 사본을 `setIntent` 한 뒤 원래 처리(원본 인텐트로).
 * - `onCreate`: 저장된 상태가 있으면 `google.message_id` 를 지운 뒤 원래 처리.
 */

const MARKER = '// @binu-back-keeps-deeplink-task';

const BACK_ANCHOR = /^([ \t]*)\/\/ Use the default back button implementation on Android S\n/m;
const NEW_INTENT_ANCHOR = /^([ \t]*)override fun getMainComponentName\(\): String = "main"\n/m;
const ON_CREATE_ANCHOR = /^([ \t]*)super\.onCreate\(null\)\n/m;

function patchMainActivity(src) {
  if (src.includes(MARKER)) return src;
  if (
    !BACK_ANCHOR.test(src) ||
    !NEW_INTENT_ANCHOR.test(src) ||
    !ON_CREATE_ANCHOR.test(src) ||
    !/override fun onCreate\(savedInstanceState: Bundle\?\)/.test(src)
  ) {
    throw new Error(
      '[withAndroidBackKeepsDeepLinkTask] MainActivity 의 invokeDefaultOnBackPressed / ' +
        'getMainComponentName / onCreate 를 찾지 못했다 — Expo 템플릿이 바뀌었으면 이 플러그인을 확인할 것',
    );
  }
  if (/override fun onNewIntent\(/.test(src)) {
    throw new Error(
      '[withAndroidBackKeepsDeepLinkTask] MainActivity 에 이미 onNewIntent 가 있다 — 합칠 것',
    );
  }
  let out = src.replace(
    BACK_ANCHOR,
    (line, indent) =>
      `${indent}${MARKER}: 위젯 · 딥링크 · 알림으로 켠 앱도 닫지 않고 뒤로 보낸다\n` +
      `${indent}// (plugins/withAndroidBackKeepsDeepLinkTask.js)\n` +
      `${indent}if (isTaskRoot) {\n` +
      `${indent}    moveTaskToBack(false)\n` +
      `${indent}    return\n` +
      `${indent}}\n\n` +
      line,
  );
  out = out.replace(
    NEW_INTENT_ANCHOR,
    (line, indent) =>
      line +
      `\n` +
      `${indent}${MARKER}: 나중에 받은 링크(위젯 · 아이콘)를 시작 링크로 읽게 한다.\n` +
      `${indent}// 링크만 남기고 알림 extras 는 뺀다 (plugins/withAndroidBackKeepsDeepLinkTask.js)\n` +
      `${indent}override fun onNewIntent(intent: Intent) {\n` +
      `${indent}  setIntent(Intent(intent).apply { replaceExtras(Bundle()) })\n` +
      `${indent}  super.onNewIntent(intent)\n` +
      `${indent}}\n`,
  );
  out = out.replace(
    ON_CREATE_ANCHOR,
    (line, indent) =>
      `${indent}${MARKER}: 저장된 상태로 다시 만들어지면 처음 인텐트의 알림 탭은 이미 처리했다\n` +
      `${indent}// (plugins/withAndroidBackKeepsDeepLinkTask.js)\n` +
      `${indent}if (savedInstanceState != null) intent?.removeExtra("google.message_id")\n` +
      line,
  );
  if (!/^import android\.content\.Intent$/m.test(out)) {
    out = out.replace(
      /^import android\.os\.Build$/m,
      'import android.content.Intent\nimport android.os.Build',
    );
  }
  if (!/^import android\.content\.Intent$/m.test(out)) {
    throw new Error(
      '[withAndroidBackKeepsDeepLinkTask] android.content.Intent import 를 넣지 못했다',
    );
  }
  return out;
}

function withAndroidBackKeepsDeepLinkTask(config) {
  return withMainActivity(config, (cfg) => {
    if (cfg.modResults.language !== 'kt') {
      throw new Error('[withAndroidBackKeepsDeepLinkTask] Kotlin MainActivity 만 지원한다');
    }
    cfg.modResults.contents = patchMainActivity(cfg.modResults.contents);
    return cfg;
  });
}

module.exports = withAndroidBackKeepsDeepLinkTask;
module.exports.patchMainActivity = patchMainActivity;
