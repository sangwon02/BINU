import Svg, { Path } from 'react-native-svg';

/** 콕 손가락 — 2026-11-11 목업(binu-poke)의 선 아이콘 그대로. 헤더 아이콘과 같은 1.8 선. */
export function PokeHandIcon({ size = 24, color }: { size?: number; color: string }) {
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <Path d="M9.2 8.4H19.6a1.75 1.75 0 0 1 0 3.5H13.2a1.6 1.6 0 0 1 0 3.2a1.5 1.5 0 0 1-.2 3a1.4 1.4 0 0 1-.6 2.7H8a4.6 4.6 0 0 1-4.6-4.6V12.6A4.2 4.2 0 0 1 7.6 8.4" />
      <Path d="M7.6 8.4L6.4 6.1a1.35 1.35 0 0 1 2.2-1.5L11.6 8.4" />
      <Path d="M13.2 15.1H10.8M13 18.1H10.8" />
    </Svg>
  );
}
