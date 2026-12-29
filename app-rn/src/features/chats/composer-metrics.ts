/**
 * 입력 바 치수 — 일반/비밀, 1:1/단톡 다섯 스레드가 같은 값을 쓴다.
 *
 * 예전엔 각 스레드가 자기 StyleSheet 안에 숫자를 따로 들고 있었고, 그래서
 * 입력창만 높이를 안 잡아 둔 채(패딩 8+8 + 기본 줄높이 ≈ 33pt) 옆의 +/전송
 * 버튼(36pt)보다 3pt 낮게 앉아 있었다. 한 줄 안에서 세 컨트롤의 높이가
 * 어긋나면 바로 눈에 띄므로 값을 여기 한 곳에 둔다.
 */

/**
 * `+` · 입력창 · `⏱` · 보내기가 **모두** 쓰는 높이. 넷이 같아야 한 줄로 읽힌다.
 *
 * 2026-11-02 Figma `Message Input Bar`(2537:15667): 버튼 = 아이콘 20 + 안쪽 2 = **24**,
 * 바는 높이 44(위아래 10). 예전 값은 36 이었다.
 *
 * ⚠️ 2026-08-31: 이 상수는 있었는데 정작 `ComposerBar` 가 안 쓰고 있었다 — 아이콘
 * 버튼은 40, 입력창은 38, 타이머만 36 이었다. 바가 `alignItems: 'flex-end'` 라 높이가
 * 다르면 **바닥만 맞고 아이콘 중심은 어긋난다**. 어느 한쪽만 다른 숫자로 되돌리지 마라.
 */
export const COMPOSER_CONTROL_HEIGHT = 24;

/**
 * 컴포저 아이콘(`+` · 이모티콘 · `⏱` · 보내기) 박스 크기 — 전부 Figma 그대로 20.
 *
 * 예전엔 `UiIcon`(24 그리드)을 써서 아이콘마다 박스를 채우는 비율이 달라 22 · 18 · 19 처럼
 * 따로 골라야 했다. 2026-11-02 부터 Figma SVG 를 그대로 쓰므로(`composer-icons.tsx`) 같은
 * 20 이면 맞는다.
 *
 * ⚠️ **정수만 써라.** react-native-svg 가 레이아웃 폭·높이만 `parseInt` 로 깎는다.
 * 회귀 방어: `__tests__/features/chats/composer-icon-alignment.test.tsx`.
 */
export const COMPOSER_ICON_SIZE = {
  attach: 20,
  timer: 20,
  send: 20,
} as const;

/** 입력 바 자체의 여백. 홈 인디케이터 인셋은 아래쪽에만 더해서 얹는다. */
export const COMPOSER_BAR_PAD = 8;
