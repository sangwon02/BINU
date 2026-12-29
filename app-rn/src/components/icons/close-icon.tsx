import Svg, { Path } from 'react-native-svg';

/**
 * 닫기 X — Figma 모달 헤더 `x`(3630:25653 Edit Info 등)의 SVG 를 그대로 옮겼다. 24×24 · 선 2.
 * `UiIcon` 의 `x` 는 선 1.75 · 끝점이 안쪽이라 Figma 와 굵기가 다르다.
 */
export function CloseIcon({
  color,
  size = 24,
  testID,
}: {
  color: string;
  size?: number;
  testID?: string;
}) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" testID={testID}>
      <Path
        d="M18 6L6 18M6 6L18 18"
        stroke={color}
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}
