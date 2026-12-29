const { withAndroidStyles } = require('@expo/config-plugins');

/**
 * 안드로이드 3버튼 내비바에 시스템이 깔아 주는 반투명 흰 스크림을 끈다.
 *
 * edge-to-edge 에서 내비바 색은 transparent 인데, API 29+ 는 대비 보장을 위해
 * 3버튼 내비바 뒤에 흰 스크림을 덧칠한다. 그래서 온보딩 라임 카드처럼 화면
 * 맨 아래까지 칠한 색이 내비바 영역에서만 뿌옇게 바래 보였다. 제스처 내비바는
 * 스크림이 없어 영향 없다.
 */
const ITEM = 'android:enforceNavigationBarContrast';

module.exports = function withAndroidNavBarNoScrim(config) {
  return withAndroidStyles(config, (config) => {
    const styles = config.modResults.resources.style ?? [];
    const appTheme = styles.find((style) => style.$.name === 'AppTheme');
    if (appTheme) {
      appTheme.item = (appTheme.item ?? []).filter((item) => item.$.name !== ITEM);
      appTheme.item.push({ $: { name: ITEM, 'tools:targetApi': '29' }, _: 'false' });
    }
    return config;
  });
};
