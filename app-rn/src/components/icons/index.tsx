import Svg, { Path } from 'react-native-svg';

import { ICON_PATHS, ICON_VIEWBOXES } from './icon-paths';

/**
 * binu icon library — 1:1 ports of the legacy Android vector drawables
 * (app/src/main/res/drawable/binu_*.xml) to react-native-svg. Path data is
 * byte-exact (see icon-paths.ts, verified against the source drawables by the
 * test). Each icon takes `size` (rendered height; width derives from the
 * drawable aspect ratio) and an optional `color` override.
 */

export interface IconProps {
  size?: number;
  color?: string;
}

interface PathRender {
  d: string;
  stroke?: boolean;
  strokeWidth?: number;
  evenOdd?: boolean;
}

interface IconSpec {
  viewBox: string;
  defaultColor: string;
  defaultSize: number;
  paths: PathRender[];
}

export type BinuIconName =
  | 'chatTab'
  | 'friendsTab'
  | 'tabLock'
  | 'loginLock'
  | 'lock'
  | 'logoMark'
  | 'menu'
  | 'plus'
  | 'search';

const SPECS: Record<BinuIconName, IconSpec> = {
  chatTab: {
    viewBox: ICON_VIEWBOXES.chatTab,
    defaultColor: '#FFFFFF',
    defaultSize: 24,
    paths: [{ d: ICON_PATHS.chatTab, stroke: true, strokeWidth: 2.5 }],
  },
  friendsTab: {
    viewBox: ICON_VIEWBOXES.friendsTab,
    defaultColor: '#D6FE51',
    defaultSize: 24,
    paths: [{ d: ICON_PATHS.friendsTab }],
  },
  tabLock: {
    viewBox: ICON_VIEWBOXES.tabLock,
    defaultColor: '#D6FE51',
    defaultSize: 24,
    paths: [{ d: ICON_PATHS.tabLock }],
  },
  loginLock: {
    viewBox: ICON_VIEWBOXES.loginLock,
    defaultColor: '#111111',
    defaultSize: 21,
    paths: [{ d: ICON_PATHS.loginLock, evenOdd: true }],
  },
  lock: {
    viewBox: ICON_VIEWBOXES.lock,
    defaultColor: '#D6FE51',
    defaultSize: 20,
    paths: [{ d: ICON_PATHS.lock }],
  },
  logoMark: {
    viewBox: ICON_VIEWBOXES.logoMark,
    defaultColor: '#D6FE51',
    defaultSize: 161,
    paths: [{ d: ICON_PATHS.logoMark, evenOdd: true }],
  },
  menu: {
    viewBox: ICON_VIEWBOXES.menuOuter,
    defaultColor: '#FFFFFF',
    defaultSize: 23,
    paths: [
      { d: ICON_PATHS.menuOuter, stroke: true, strokeWidth: 1.2 },
      { d: ICON_PATHS.menuPlus, stroke: true, strokeWidth: 1.2 },
    ],
  },
  plus: {
    viewBox: ICON_VIEWBOXES.plus,
    defaultColor: '#FFFFFF',
    defaultSize: 36,
    paths: [{ d: ICON_PATHS.plus }],
  },
  search: {
    viewBox: ICON_VIEWBOXES.search,
    defaultColor: '#FFFFFF',
    defaultSize: 36,
    paths: [{ d: ICON_PATHS.search }],
  },
};

function BinuIcon({ name, size, color }: IconProps & { name: BinuIconName }) {
  const spec = SPECS[name];
  const tint = color ?? spec.defaultColor;
  const height = size ?? spec.defaultSize;
  const [, , vw, vh] = spec.viewBox.split(' ').map(Number);
  const width = (height * vw) / vh;
  return (
    <Svg width={width} height={height} viewBox={spec.viewBox} fill="none">
      {spec.paths.map((p, index) =>
        p.stroke ? (
          <Path key={index} d={p.d} stroke={tint} strokeWidth={p.strokeWidth} fill="none" />
        ) : (
          <Path key={index} d={p.d} fill={tint} fillRule={p.evenOdd ? 'evenodd' : 'nonzero'} />
        ),
      )}
    </Svg>
  );
}

export const ChatTabIcon = (props: IconProps) => <BinuIcon name="chatTab" {...props} />;
export const FriendsTabIcon = (props: IconProps) => <BinuIcon name="friendsTab" {...props} />;
export const TabLockIcon = (props: IconProps) => <BinuIcon name="tabLock" {...props} />;
export const LoginLockIcon = (props: IconProps) => <BinuIcon name="loginLock" {...props} />;
export const LockIcon = (props: IconProps) => <BinuIcon name="lock" {...props} />;
export const LogoMarkIcon = (props: IconProps) => <BinuIcon name="logoMark" {...props} />;
export const MenuIcon = (props: IconProps) => <BinuIcon name="menu" {...props} />;
export const PlusIcon = (props: IconProps) => <BinuIcon name="plus" {...props} />;
export const SearchIcon = (props: IconProps) => <BinuIcon name="search" {...props} />;

export { ICON_PATHS, ICON_VIEWBOXES } from './icon-paths';
