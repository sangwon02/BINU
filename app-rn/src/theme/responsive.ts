import { useWindowDimensions } from 'react-native';

/**
 * 리디자인 목업(Figma)의 기준 프레임 — iPhone 15/16 (393×852pt).
 *
 * 목업 수치를 그대로 박으면 기준 프레임과 폭·높이가 다른 기기(특히 안드로이드:
 * 갤럭시 S22 Ultra 는 384×824dp 에 3버튼 내비바 48dp)에서 줄바꿈이 달라지고
 * 고정 높이 영역이 넘쳐 글자가 잘린다. 목업 값을 이 프레임 대비 비율로 늘리고
 * 줄여서 어느 기기에서든 같은 비율로 보이게 한다.
 */
export const DESIGN_FRAME = { width: 393, height: 852 } as const;

/**
 * 비율 상·하한 — 태블릿/폴드처럼 기준과 크게 다른 화면에서 글자가 과하게
 * 커지거나 작아지지 않게 막는다.
 */
const MIN_RATIO = 0.8;
const MAX_RATIO = 1.25;

export interface Responsive {
  readonly width: number;
  readonly height: number;
  /** 가로 비율로 키운다 — 폭에 맞춰야 하는 글자·가로 간격·아이콘. */
  scale: (size: number) => number;
  /** 세로 비율로 키운다 — 화면 높이에 맞춰야 하는 세로 여백·영역 높이. */
  verticalScale: (size: number) => number;
  /** 가로 비율을 `factor` 만큼만 반영한다 (0 = 고정, 1 = scale 과 같음). */
  moderateScale: (size: number, factor?: number) => number;
}

function clampRatio(ratio: number): number {
  return Math.min(Math.max(ratio, MIN_RATIO), MAX_RATIO);
}

/** 0.5 단위로 반올림 — 소수점 레이아웃 값이 기기마다 흐릿하게 찍히지 않게. */
function roundHalf(value: number): number {
  return Math.round(value * 2) / 2;
}

/** 순수 계산부 — 훅 없이 단위 테스트할 수 있게 분리했다. */
export function createResponsive(width: number, height: number): Responsive {
  const widthRatio = clampRatio(width / DESIGN_FRAME.width);
  const heightRatio = clampRatio(height / DESIGN_FRAME.height);
  return {
    width,
    height,
    scale: (size) => roundHalf(size * widthRatio),
    verticalScale: (size) => roundHalf(size * heightRatio),
    moderateScale: (size, factor = 0.5) => roundHalf(size + (size * widthRatio - size) * factor),
  };
}

/** 현재 창 크기 기준 반응형 헬퍼. 회전·분할화면에도 따라간다. */
export function useResponsive(): Responsive {
  const { width, height } = useWindowDimensions();
  return createResponsive(width, height);
}
