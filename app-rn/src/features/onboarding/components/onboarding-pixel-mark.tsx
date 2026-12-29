import Svg, { Path } from 'react-native-svg';

export interface OnboardingPixelMarkProps {
  /** Height, aspect-derived width (373:394). Ignored when `width`+`height` are both set. */
  size?: number;
  /** Explicit width/height — set both to size the mark independent of its native aspect. */
  width?: number;
  height?: number;
  color?: string;
  opacity?: number;
}

const VIEW_BOX = '0 0 373 394';
const NATIVE_WIDTH = 373;
const NATIVE_HEIGHT = 394;

const PATH =
  'M192.5 38.5C192.5 40.7091 190.709 42.5 188.5 42.5H111.5C109.291 42.5 107.5 44.2909 107.5 46.5V338.5C107.5 340.709 109.291 342.5 111.5 342.5H188.5C190.709 342.5 192.5 344.291 192.5 346.5V391C192.5 393.209 194.291 395 196.5 395H283.5C285.709 395 287.5 393.209 287.5 391V349C287.5 346.791 289.291 345 291.5 345H371C373.209 345 375 343.209 375 341V244C375 241.791 373.209 240 371 240H286.5C284.291 240 282.5 238.209 282.5 236V151.5C282.5 149.291 284.291 147.5 286.5 147.5H371C373.209 147.5 375 145.709 375 143.5V46.5C375 44.2909 373.209 42.5 371 42.5H291.5C289.291 42.5 287.5 40.7091 287.5 38.5V4C287.5 1.79086 285.709 0 283.5 0H196.5C194.291 0 192.5 1.79086 192.5 4V38.5ZM270 326C270 328.209 268.209 330 266 330H196.5C194.291 330 192.5 328.209 192.5 326V244C192.5 241.791 194.291 240 196.5 240H266C268.209 240 270 241.791 270 244V326ZM0 236C0 238.209 1.79086 240 4 240H61C63.2091 240 65 238.209 65 236V149C65 146.791 63.2091 145 61 145H4C1.79086 145 0 146.791 0 149V236ZM270 141C270 143.209 268.209 145 266 145H196.5C194.291 145 192.5 143.209 192.5 141V69C192.5 66.7909 194.291 65 196.5 65H266C268.209 65 270 66.7909 270 69V141Z';

/** 연결 시트의 픽셀 마크(`PixelMarkProgress`)가 같은 실루엣으로 자르려고 쓴다. */
export const ONBOARDING_MARK_VIEW_BOX = VIEW_BOX;
export const ONBOARDING_MARK_PATH = PATH;

/**
 * Onboarding brand mark (onboarding_Logo.svg, 2026-08 redesign) — kept local
 * to onboarding rather than in `@/components/icons`, whose path table is
 * byte-verified against legacy Android drawables and this mark has no legacy
 * counterpart.
 */
export function OnboardingPixelMark({
  size = 96,
  width: explicitWidth,
  height: explicitHeight,
  color = '#232321',
  opacity = 1,
}: OnboardingPixelMarkProps) {
  const height = explicitHeight ?? size;
  const width = explicitWidth ?? (size * NATIVE_WIDTH) / NATIVE_HEIGHT;
  return (
    <Svg width={width} height={height} viewBox={VIEW_BOX} fill="none" opacity={opacity}>
      <Path d={PATH} fill={color} />
    </Svg>
  );
}
