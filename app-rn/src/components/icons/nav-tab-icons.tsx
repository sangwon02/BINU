import Svg, { Path } from 'react-native-svg';

/**
 * 하단 네비게이션 바 아이콘 — Figma `Navigation Bar`(3630:27086, 2026-11-03 사용자 지정)의
 * SVG 를 그대로 옮겼다. 18×18 박스 · 선 1.41667(18 그리드 기준).
 *
 *   Contact 3630:27118 (사람 둘)
 *   Chat    3630:27095 (말풍선)
 */
export const NAV_TAB_ICON_SIZE = 18;

interface NavTabIconProps {
  color: string;
  testID?: string;
}

const STROKE = {
  strokeWidth: 1.41667,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
} as const;

export function NavContactIcon({ color, testID = 'nav-icon-contact' }: NavTabIconProps) {
  return (
    <Svg
      width={NAV_TAB_ICON_SIZE}
      height={NAV_TAB_ICON_SIZE}
      viewBox="0 0 18 18"
      fill="none"
      testID={testID}
    >
      <Path
        d="M12 15.75V14.25C12 13.4544 11.6839 12.6913 11.1213 12.1287C10.5587 11.5661 9.79565 11.25 9 11.25H4.5C3.70435 11.25 2.94129 11.5661 2.37868 12.1287C1.81607 12.6913 1.5 13.4544 1.5 14.25V15.75M16.5 15.75V14.25C16.4995 13.5853 16.2783 12.9396 15.871 12.4142C15.4638 11.8889 14.8936 11.5137 14.25 11.3475M12 2.3475C12.6453 2.51273 13.2173 2.88803 13.6257 3.41423C14.0342 3.94044 14.2559 4.58762 14.2559 5.25375C14.2559 5.91988 14.0342 6.56706 13.6257 7.09327C13.2173 7.61947 12.6453 7.99477 12 8.16M9.75 5.25C9.75 6.90685 8.40685 8.25 6.75 8.25C5.09315 8.25 3.75 6.90685 3.75 5.25C3.75 3.59315 5.09315 2.25 6.75 2.25C8.40685 2.25 9.75 3.59315 9.75 5.25Z"
        stroke={color}
        {...STROKE}
      />
    </Svg>
  );
}

export function NavChatIcon({ color, testID = 'nav-icon-chat' }: NavTabIconProps) {
  return (
    <Svg
      width={NAV_TAB_ICON_SIZE}
      height={NAV_TAB_ICON_SIZE}
      viewBox="0 0 18 18"
      fill="none"
      testID={testID}
    >
      <Path
        d="M15.75 11.25C15.75 11.6478 15.592 12.0294 15.3107 12.3107C15.0294 12.592 14.6478 12.75 14.25 12.75H5.25L2.25 15.75V3.75C2.25 3.35218 2.40804 2.97064 2.68934 2.68934C2.97064 2.40804 3.35218 2.25 3.75 2.25H14.25C14.6478 2.25 15.0294 2.40804 15.3107 2.68934C15.592 2.97064 15.75 3.35218 15.75 3.75V11.25Z"
        stroke={color}
        {...STROKE}
      />
    </Svg>
  );
}
