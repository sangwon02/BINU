import Svg, { Path } from 'react-native-svg';

/** 검색 돋보기 — Figma `Search Bar` 의 `search`(3593:40385) SVG 그대로. 20×20 · 선 2. */
export function SearchIcon({ color, size = 20 }: { color: string; size?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 20 20" fill="none">
      <Path
        d="M17.5 17.5L13.9167 13.9167M15.8333 9.16667C15.8333 12.8486 12.8486 15.8333 9.16667 15.8333C5.48477 15.8333 2.5 12.8486 2.5 9.16667C2.5 5.48477 5.48477 2.5 9.16667 2.5C12.8486 2.5 15.8333 5.48477 15.8333 9.16667Z"
        stroke={color}
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

/** 검색 모드의 뒤로 — Figma `Close Button`(3593:40433) 의 chevron-left. 28×28 · 선 2.44444. */
export function SearchBackIcon({ color }: { color: string }) {
  return (
    <Svg width={28} height={28} viewBox="0 0 28 28" fill="none">
      <Path
        d="M17.5 21L10.5 14L17.5 7"
        stroke={color}
        strokeWidth={2.44444}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

/** 검색어 지우기 X — Figma 검색칸의 `x`(I3593:40436;2516:15165). 20×20 · 선 2. */
export function SearchClearIcon({ color }: { color: string }) {
  return (
    <Svg width={20} height={20} viewBox="0 0 20 20" fill="none">
      <Path
        d="M15 5L5 15M5 5L15 15"
        stroke={color}
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}
