import Svg, { G, Path } from 'react-native-svg';

import {
  MASTICON_COLOR,
  MASTICON_FRAME_PATHS,
  MASTICON_GRID,
  useMasticonFrame,
  type MasticonId,
} from '@/features/chats/veil-masticon';

export interface MasticonFigureProps {
  id: MasticonId;
  /** 한 마리 자리의 한 변(pt). 캐릭터는 자리의 절반 크기로 가운데에 그려진다. */
  size: number;
  testID?: string;
}

/**
 * 마스티콘 한 마리 — 가림 무늬(가려진 메시지)와 같은 그림 · 같은 색 · 같은 박자로 움직인다.
 * 친구 QR 화면에서 "나" 를 그린다. 그림 데이터는 40칸 자리 기준이라 `size` 에 맞춰 늘린다.
 * 시계는 가림 무늬와 같은 공용 시계라 타이머가 더 늘지 않고, 앱이 뒤로 가거나 '동작 줄이기'
 * 가 켜지면 첫 모습에 멈춘다(`useMasticonFrame`).
 */
export function MasticonFigure({ id, size, testID }: MasticonFigureProps) {
  const frame = useMasticonFrame(id);
  return (
    <Svg
      testID={testID}
      width={size}
      height={size}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <G scale={size / MASTICON_GRID}>
        <Path d={MASTICON_FRAME_PATHS[id][frame]} fill={MASTICON_COLOR[id]} />
      </G>
    </Svg>
  );
}
