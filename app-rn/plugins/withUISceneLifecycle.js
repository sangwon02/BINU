const fs = require('node:fs');
const path = require('node:path');
const {
  IOSConfig,
  withAppDelegate,
  withDangerousMod,
  withInfoPlist,
  withXcodeProject,
} = require('@expo/config-plugins');

/**
 * iOS **UIScene 생명주기** 채택.
 *
 * ## 왜 필요한가
 *
 * iOS 27 SDK(Xcode 27)로 빌드한 앱은 UIScene 생명주기를 쓰지 않으면 **실행 즉시 종료**된다:
 *
 *   Application failed to launch: UIScene life cycle is required for apps built with this SDK.
 *
 * Expo SDK 56 의 AppDelegate 템플릿은 옛 방식(AppDelegate 가 `UIWindow(frame:)` 를 직접
 * 만들고 거기서 React Native 를 시작)이라 Xcode 27 로 Archive 한 TestFlight 빌드가
 * 켜자마자 죽었다(2026-09-25). 시뮬레이터 개발 빌드는 이 검사를 안 해서 멀쩡했다.
 *
 * ## 무엇을 바꾸나
 *
 * 1. Info.plist 에 `UIApplicationSceneManifest` — 창 하나짜리 앱, 델리게이트는 SceneDelegate.
 * 2. `SceneDelegate.swift` 를 만든다. 창은 여기서 `UIWindow(windowScene:)` 로 만들고 React
 *    Native 도 여기서 시작한다. 만든 창은 `AppDelegate.window` 에도 넣는다 — expo-system-ui ·
 *    RNFB messaging 이 아직 `UIApplication.shared.delegate.window` 로 창을 찾는다.
 * 3. AppDelegate 의 `didFinishLaunching` 에서 창 생성 · RN 시작을 뺀다(팩토리 생성은 남긴다).
 *
 * ⚠️ Firebase 플러그인은 `factory.startReactNative(` 줄을 기준으로 `FirebaseApp.configure()` 를
 * 끼워 넣고, 그 줄을 못 찾으면 **경고만 남기고 건너뛴다**. 이 플러그인이 그 줄을 옮기므로
 * 플러그인 실행 순서에 따라 Firebase 초기화가 조용히 빠질 수 있다 — 그래서 여기서
 * `FirebaseApp.configure()` 가 없으면 직접 넣는다. Firebase 플러그인은 이미 들어 있으면
 * 아무것도 안 하므로 순서와 무관하게 결과가 같다.
 *
 * Expo 가 Scene 템플릿을 내놓으면(SDK 업그레이드) 이 플러그인은 지워라.
 */

const MARKER = '// @binu-ui-scene';

const SCENE_DELEGATE = `import React
import UIKit

${MARKER}
/// iOS 27 SDK 는 UIScene 생명주기를 요구한다 — 창과 React Native 는 여기서 시작한다.
/// (plugins/withUISceneLifecycle.js 가 만든 파일 · 직접 고치면 prebuild 때 덮어쓴다)
class SceneDelegate: UIResponder, UIWindowSceneDelegate {
  var window: UIWindow?

  private var appDelegate: AppDelegate? {
    UIApplication.shared.delegate as? AppDelegate
  }

  func scene(
    _ scene: UIScene,
    willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    guard let windowScene = scene as? UIWindowScene,
          let appDelegate = appDelegate,
          let factory = appDelegate.reactNativeFactory
    else { return }

    let window = UIWindow(windowScene: windowScene)
    self.window = window
    // expo-system-ui · RNFB messaging 은 delegate.window 로 창을 찾는다.
    appDelegate.window = window

    // 콜드 스타트 딥링크 — Scene 방식에서는 launchOptions 가 아니라 여기로 온다.
    // Linking.getInitialURL() 이 읽을 수 있게 launchOptions 로 옮겨 준다.
    var launchOptions: [UIApplication.LaunchOptionsKey: Any] = [:]
    if let url = connectionOptions.urlContexts.first?.url {
      launchOptions[.url] = url
      // expo-router 는 iOS 에서 위 launchOptions 가 아니라 expo-linking 의 initialURL 을 읽는다.
      // 그 값은 AppDelegate 의 open url 을 거쳐야 채워진다 — 안 넘기면 앱이 꺼진 상태에서 위젯 ·
      // 딥링크로 켜도 링크가 버려지고 채팅 목록이 떴다(2026-10-27). RN 을 시작하기 전에 넘긴다.
      _ = appDelegate.application(UIApplication.shared, open: url, options: [:])
    }

    factory.startReactNative(
      withModuleName: "main",
      in: window,
      launchOptions: launchOptions)

    if let activity = connectionOptions.userActivities.first {
      _ = appDelegate.application(
        UIApplication.shared, continue: activity, restorationHandler: { _ in })
    }
  }

  // 앱이 떠 있을 때의 딥링크 · 유니버설 링크 — AppDelegate 의 기존 처리로 넘긴다.
  func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
    guard let context = URLContexts.first else { return }
    _ = appDelegate?.application(UIApplication.shared, open: context.url, options: [:])
  }

  func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
    _ = appDelegate?.application(
      UIApplication.shared, continue: userActivity, restorationHandler: { _ in })
  }

  // Scene 방식에서는 AppDelegate 의 applicationDidBecomeActive 류가 불리지 않는다.
  // Expo 구독자(ExpoAppDelegate)가 계속 받도록 그대로 전달한다.
  func sceneDidBecomeActive(_ scene: UIScene) {
    appDelegate?.applicationDidBecomeActive(UIApplication.shared)
  }

  func sceneWillResignActive(_ scene: UIScene) {
    appDelegate?.applicationWillResignActive(UIApplication.shared)
  }

  func sceneWillEnterForeground(_ scene: UIScene) {
    appDelegate?.applicationWillEnterForeground(UIApplication.shared)
  }

  func sceneDidEnterBackground(_ scene: UIScene) {
    appDelegate?.applicationDidEnterBackground(UIApplication.shared)
  }
}
`;

/** AppDelegate.swift 에서 창 생성 · RN 시작을 빼고, Firebase 초기화는 보장한다. 멱등. */
function patchAppDelegate(src) {
  if (src.includes(MARKER)) return src;
  let out = src;

  // Firebase — 위 ⚠️ 참조. 없으면 didFinishLaunching 맨 앞에 넣는다.
  if (!out.includes('FirebaseApp.configure()')) {
    if (!out.includes('import FirebaseCore')) {
      out = out.replace(/import Expo\n/, 'import Expo\nimport FirebaseCore\n');
    }
    out = out.replace(
      /(didFinishLaunchingWithOptions launchOptions:[^{]*\{\n)/,
      `$1    FirebaseApp.configure()\n`,
    );
  }

  const windowLine = /^[ \t]*window = UIWindow\(frame: UIScreen\.main\.bounds\)\n/m;
  const startCall =
    /^[ \t]*factory\.startReactNative\(\s*withModuleName:\s*"main",\s*in:\s*window,\s*launchOptions:\s*launchOptions\)\n/m;
  if (!windowLine.test(out) || !startCall.test(out)) {
    throw new Error(
      '[withUISceneLifecycle] AppDelegate.swift 의 창 생성/RN 시작 줄을 찾지 못했다 — ' +
        'Expo 템플릿이 바뀌었으면 이 플러그인을 확인할 것',
    );
  }
  out = out.replace(windowLine, '');
  out = out.replace(
    startCall,
    `    ${MARKER}: 창 생성 · React Native 시작은 SceneDelegate 로 옮겼다 (iOS 27 SDK · UIScene 필수)\n`,
  );
  return out;
}

function withUISceneLifecycle(config) {
  config = withInfoPlist(config, (cfg) => {
    cfg.modResults.UIApplicationSceneManifest = {
      UIApplicationSupportsMultipleScenes: false,
      UISceneConfigurations: {
        UIWindowSceneSessionRoleApplication: [
          {
            UISceneConfigurationName: 'Default Configuration',
            UISceneDelegateClassName: '$(PRODUCT_MODULE_NAME).SceneDelegate',
          },
        ],
      },
    };
    return cfg;
  });

  config = withAppDelegate(config, (cfg) => {
    if (cfg.modResults.language !== 'swift') {
      throw new Error('[withUISceneLifecycle] Swift AppDelegate 만 지원한다');
    }
    cfg.modResults.contents = patchAppDelegate(cfg.modResults.contents);
    return cfg;
  });

  config = withDangerousMod(config, [
    'ios',
    (cfg) => {
      const projectName = IOSConfig.XcodeUtils.getProjectName(cfg.modRequest.projectRoot);
      const file = path.join(cfg.modRequest.platformProjectRoot, projectName, 'SceneDelegate.swift');
      fs.writeFileSync(file, SCENE_DELEGATE);
      return cfg;
    },
  ]);

  config = withXcodeProject(config, (cfg) => {
    const projectName = IOSConfig.XcodeUtils.getProjectName(cfg.modRequest.projectRoot);
    const filepath = `${projectName}/SceneDelegate.swift`;
    if (!cfg.modResults.hasFile(filepath)) {
      IOSConfig.XcodeUtils.addBuildSourceFileToGroup({
        filepath,
        groupName: projectName,
        project: cfg.modResults,
      });
    }
    return cfg;
  });

  return config;
}

module.exports = withUISceneLifecycle;
module.exports.patchAppDelegate = patchAppDelegate;
module.exports.SCENE_DELEGATE = SCENE_DELEGATE;
