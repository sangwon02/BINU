const { withPodfile } = require('@expo/config-plugins');

/**
 * Pods 타깃의 최소 iOS 버전을 15.1 아래로 못 내려가게 올린다.
 *
 * ## 왜 필요한가
 *
 * Xcode 27 은 iOS 배포 대상 15.0 미만을 **에러**로 거절한다:
 *
 *   The iOS Simulator deployment target 'IPHONEOS_DEPLOYMENT_TARGET' is set to 9.0, but the
 *   range of supported deployment target versions is 15.0 to 27.1.x.
 *
 * 몇몇 pod 의 리소스 번들 타깃(…_Privacy · RNSVGFilters · react-native-blob-util 등)이 아직
 * 9.0~12.4 를 들고 있다. `ios/` 는 gitignore 라 Podfile 을 손으로 고쳐 두면 prebuild 로
 * 다시 만들 때 사라진다(2026-10-23 BINU Dev 로 ios/ 를 다시 만들다 실제로 잃었다) — 그래서
 * 플러그인으로 Podfile `post_install` 에 넣는다.
 *
 * 15.1 = React Native 0.85 의 최소 지원 버전. 그보다 높은 타깃은 건드리지 않는다.
 */
const MARKER = '# [withPodDeploymentTargetFloor]';
const FLOOR = '15.1';

const SNIPPET = `
    ${MARKER} Xcode 27 은 15.0 미만 배포 대상을 에러로 거절한다.
    installer.pods_project.targets.each do |target|
      target.build_configurations.each do |build_config|
        if build_config.build_settings['IPHONEOS_DEPLOYMENT_TARGET'].to_f < ${FLOOR}
          build_config.build_settings['IPHONEOS_DEPLOYMENT_TARGET'] = '${FLOOR}'
        end
      end
    end
`;

module.exports = function withPodDeploymentTargetFloor(config) {
  return withPodfile(config, (cfg) => {
    const contents = cfg.modResults.contents;
    if (contents.includes(MARKER)) return cfg;
    const anchor =
      /(post_install do \|installer\|\n[\s\S]*?react_native_post_install\([\s\S]*?\n\s*\)\n)/;
    if (!anchor.test(contents)) {
      throw new Error(
        'withPodDeploymentTargetFloor: Podfile 의 react_native_post_install 을 못 찾았다',
      );
    }
    cfg.modResults.contents = contents.replace(anchor, `$1${SNIPPET}`);
    return cfg;
  });
};
