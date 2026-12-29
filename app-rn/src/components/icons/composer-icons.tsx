import Svg, { Circle, Path } from 'react-native-svg';

/**
 * 채팅 입력칸 아이콘 — Figma `Message Input Bar`(2537:15667, 2026-11-02 사용자 지정)의 SVG 를
 * 그대로 옮겼다. 셋 다 20×20 박스 · 선 굵기 2(20 그리드 기준)다.
 *
 *   plus    2537:15649
 *   clock-4 2537:15698
 *   send    2537:15632 (`Vapor/SendIcon` — 속이 찬 화살표, 선 없음)
 *
 * 이모티콘(smile)은 Figma 에 없다. 사용자 지시("이모티콘 아이콘도 저거 맞춰서")로 같은 lucide
 * 계열 `smile` 을 같은 박스 · 같은 선 굵기로 그렸다 — lucide 24 그리드에서 선 2.4 를 20 으로
 * 줄이면 화면 굵기가 2 가 되어 옆의 plus · clock 과 같아진다.
 *
 * ⚠️ 박스(size)를 바꾸지 마라. 예전엔 `UiIcon`(24 그리드 · 선 1.75)을 22 · 20 으로 따로 골라
 * 그려지는 높이를 맞췄는데, 이 아이콘들은 Figma 박스 그대로라 같은 20 이면 맞는다.
 */
export const COMPOSER_GLYPH_SIZE = 20;

interface ComposerIconProps {
  color: string;
  testID?: string;
}

export function ComposerPlusIcon({ color, testID = 'composer-icon-plus' }: ComposerIconProps) {
  return (
    <Svg
      width={COMPOSER_GLYPH_SIZE}
      height={COMPOSER_GLYPH_SIZE}
      viewBox="0 0 20 20"
      fill="none"
      testID={testID}
    >
      <Path
        d="M4.16667 10H15.8333M10 4.16667V15.8333"
        stroke={color}
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function ComposerClockIcon({ color, testID = 'composer-icon-clock' }: ComposerIconProps) {
  return (
    <Svg
      width={COMPOSER_GLYPH_SIZE}
      height={COMPOSER_GLYPH_SIZE}
      viewBox="0 0 20 20"
      fill="none"
      testID={testID}
    >
      <Path
        d="M10 5V10L13.3333 11.6667M18.3333 10C18.3333 14.6024 14.6024 18.3333 10 18.3333C5.39763 18.3333 1.66667 14.6024 1.66667 10C1.66667 5.39763 5.39763 1.66667 10 1.66667C14.6024 1.66667 18.3333 5.39763 18.3333 10Z"
        stroke={color}
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function ComposerSendIcon({ color, testID = 'composer-icon-send' }: ComposerIconProps) {
  return (
    <Svg
      width={COMPOSER_GLYPH_SIZE}
      height={COMPOSER_GLYPH_SIZE}
      viewBox="0 0 20 20"
      fill="none"
      testID={testID}
    >
      <Path
        d="M3.66667 16.1875C3.38889 16.2986 3.125 16.2743 2.875 16.1146C2.625 15.9549 2.5 15.7222 2.5 15.4167V11.6667L9.16667 10L2.5 8.33333V4.58333C2.5 4.27778 2.625 4.04514 2.875 3.88542C3.125 3.72569 3.38889 3.70139 3.66667 3.8125L16.5 9.22917C16.8472 9.38194 17.0208 9.63889 17.0208 10C17.0208 10.3611 16.8472 10.6181 16.5 10.7708L3.66667 16.1875Z"
        fill={color}
      />
    </Svg>
  );
}

export function ComposerSmileIcon({ color, testID = 'composer-icon-smile' }: ComposerIconProps) {
  return (
    <Svg
      width={COMPOSER_GLYPH_SIZE}
      height={COMPOSER_GLYPH_SIZE}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={2.4}
      strokeLinecap="round"
      strokeLinejoin="round"
      testID={testID}
    >
      <Circle cx={12} cy={12} r={10} />
      <Path d="M8 14s1.5 2 4 2 4-2 4-2M9 9h.01M15 9h.01" />
    </Svg>
  );
}
