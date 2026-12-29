import { useEffect, useId, useState } from 'react';
import Animated, {
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import Svg, { ClipPath, Defs, G, Path } from 'react-native-svg';

import {
  PIXEL_MARK_BAND_FRAMES,
  PIXEL_MARK_FILL_FRAMES,
  PIXEL_MARK_FULL,
  PIXEL_MARK_STEP_MS,
} from '@/features/module/pixel-mark-frames';
import {
  ONBOARDING_MARK_PATH,
  ONBOARDING_MARK_VIEW_BOX,
} from '@/features/onboarding/components/onboarding-pixel-mark';

/**
 * 연결 시트의 브랜드 마크 — 연결 단계를 마크 하나로 보여 준다.
 *
 *  - `connecting`: 회색 마크 위로 빛 띠가 대각선으로 지나간다 (1.1초 주기)
 *  - `verifying`: 빛이 두 걸음에 걸쳐 잦아들고, 아래부터 라임으로 차오른다 (800ms)
 *  - `done`: 다 찬 마크가 한 번 튀어 오른다
 *
 * 스피너 → 아이콘으로 바꿔 끼우지 않고 같은 마크가 이어지므로, 연결됨으로 넘어갈 때
 * 끊기는 느낌이 없다. 프레임은 `pixel-mark-frames.ts` 가 미리 만든 path 를 걸음마다 바꿔
 * 끼울 뿐이다. 모션 줄이기가 켜져 있으면 걸음 없이 각 단계의 마지막 모습만 보인다.
 */

export type PixelMarkStage = 'connecting' | 'verifying' | 'done';

const BASE = '#3C3C39';
const SHINE = '#6A6A64';
/** 보안 확인으로 넘어간 뒤 빛 띠가 남는 걸음별 투명도. */
const BAND_FADE = [0.66, 0.33] as const;
/** 보안 확인으로 넘어간 뒤 채움이 시작되는 걸음. 빛이 먼저 잦아들기 시작한다. */
const FILL_START = 1;
const FILL_STEPS = PIXEL_MARK_FILL_FRAMES.length;

export function PixelMarkProgress({
  stage,
  width,
  height,
  color,
}: {
  stage: PixelMarkStage;
  width: number;
  height: number;
  /** 채움 색 (라임). */
  color: string;
}) {
  const reduceMotion = useReducedMotion();
  const clipId = `pixel-mark-${useId().replace(/[^A-Za-z0-9_-]/g, '')}`;

  // 걸음 수만 센다. 단계가 바뀐 걸음과 그때의 빛 띠 위치는 렌더 중에 기록한다
  // (props 변화에 맞춘 상태 조정 — effect 에서 하면 한 프레임 늦게 그려진다).
  const [step, setStep] = useState(0);
  const [since, setSince] = useState({ stage, step: 0, band: 0 });
  if (since.stage !== stage) {
    const band =
      since.stage === 'connecting' ? (step - since.step) % PIXEL_MARK_BAND_FRAMES.length : 0;
    setSince({ stage, step, band });
  }
  const elapsed = step - since.step;

  const animating =
    !reduceMotion &&
    (stage === 'connecting' || (stage === 'verifying' && elapsed < FILL_START + FILL_STEPS));
  useEffect(() => {
    if (!animating) return;
    const id = setInterval(() => setStep((s) => s + 1), PIXEL_MARK_STEP_MS);
    return () => clearInterval(id);
  }, [animating]);

  let band: { d: string; opacity: number } | null = null;
  let fill: string | null = null;
  if (stage === 'connecting') {
    if (!reduceMotion) {
      band = { d: PIXEL_MARK_BAND_FRAMES[elapsed % PIXEL_MARK_BAND_FRAMES.length], opacity: 1 };
    }
  } else if (stage === 'verifying') {
    if (reduceMotion) {
      fill = PIXEL_MARK_FULL;
    } else {
      if (elapsed < BAND_FADE.length) {
        band = { d: PIXEL_MARK_BAND_FRAMES[since.band], opacity: BAND_FADE[elapsed] };
      }
      const k = elapsed - FILL_START;
      if (k >= 0) fill = PIXEL_MARK_FILL_FRAMES[Math.min(k, FILL_STEPS - 1)];
    }
  } else {
    fill = PIXEL_MARK_FULL;
  }
  // 다 찬 뒤에는 회색 바탕을 그리지 않는다 — 두 겹의 안티앨리어싱이 가장자리를 탁하게 만든다.
  const showBase = fill !== PIXEL_MARK_FULL;

  // 연결됨 — 한 번 튀어 오른다.
  const scale = useSharedValue(1);
  useEffect(() => {
    if (stage !== 'done' || reduceMotion) return;
    scale.set(
      withSequence(
        withTiming(1.08, { duration: 140, easing: Easing.out(Easing.cubic) }),
        withTiming(1, { duration: 240, easing: Easing.inOut(Easing.cubic) }),
      ),
    );
  }, [stage, reduceMotion, scale]);
  const popStyle = useAnimatedStyle(() => ({ transform: [{ scale: scale.get() }] }));

  return (
    <Animated.View style={popStyle}>
      <Svg width={width} height={height} viewBox={ONBOARDING_MARK_VIEW_BOX} fill="none">
        <Defs>
          <ClipPath id={clipId}>
            <Path d={ONBOARDING_MARK_PATH} />
          </ClipPath>
        </Defs>
        <G clipPath={`url(#${clipId})`}>
          {showBase ? <Path d={PIXEL_MARK_FULL} fill={BASE} /> : null}
          {band ? <Path d={band.d} fill={SHINE} opacity={band.opacity} /> : null}
          {fill ? <Path d={fill} fill={color} /> : null}
        </G>
      </Svg>
    </Animated.View>
  );
}
