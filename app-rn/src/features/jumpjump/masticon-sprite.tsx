import { useEffect, useState } from 'react';
import { AccessibilityInfo, PixelRatio } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { SPRITE } from './jumpjump-model';
import { MASTICON_FRAMES, MASTICON_VIEWPORT, type MasticonFrame } from './masticon-frames';

/**
 * 채팅방 안 마스티콘 한 마리 그림 — 점프점프와 메시지 끌어오기가 같이 쓴다.
 *
 * 또렷하게: 몸 한 칸(그림 8 단위)을 기기 픽셀 **짝수 개**로 그린다 — 칸 경계가 픽셀 경계에
 * 떨어져야 번지지 않는다(반 칸 = 4 단위도 정수 픽셀). 24dp 로 고정하면 Pixel 6(2.625배)에서 한
 * 칸이 7.4px 가 되어 모든 경계가 번졌다. 크기는 24dp 근처에서 기기마다 조금씩 다르다(Pixel 6 ≈
 * 26dp). 움직이는 쪽은 자리를 `DENSITY` 로 반올림해서 반 픽셀에 걸치지 않게 한다.
 */

export const DENSITY = PixelRatio.get();
/** 테두리 두께(그림 단위 — 3 단위 ≈ 1dp). 그만큼 그림 상자를 넓힌다. */
const OUTLINE_UNITS = 3;

export interface SpriteBox {
  /** 그림 상자(테두리 포함, dp). */
  width: number;
  height: number;
  /** 몸 둘레 테두리 여백(dp) — 발바닥은 상자 바닥에서 이만큼 위다. */
  pad: number;
}

/**
 * 몸 폭이 `widthDp` 근처이면서 한 칸이 짝수 픽셀이 되는 상자 — 채팅방 마스티콘(24dp) · 이모티콘
 * (100dp 안팎)이 같이 쓴다.
 */
export function crispBox(widthDp: number): SpriteBox {
  const cellPx = Math.max(2, 2 * Math.round((widthDp * DENSITY) / 17));
  const unit = cellPx / 8 / DENSITY;
  return {
    width: (MASTICON_VIEWPORT.width + OUTLINE_UNITS * 2) * unit,
    height: (MASTICON_VIEWPORT.height + OUTLINE_UNITS * 2) * unit,
    pad: OUTLINE_UNITS * unit,
  };
}

/** 채팅방 마스티콘(점프점프 · 끌어오기)의 그림 상자. */
export const SPRITE_BOX = crispBox(SPRITE.width);

const VIEWBOX = `${-OUTLINE_UNITS} ${-OUTLINE_UNITS} ${MASTICON_VIEWPORT.width + OUTLINE_UNITS * 2} ${MASTICON_VIEWPORT.height + OUTLINE_UNITS * 2}`;

/** 몸 색을 45% 어둡게 — 라임이면 올리브. 같은 계열이라 그림이 뭉개지지 않는다. */
export function outlineOf(hex: string): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return '#4A5A12';
  const n = parseInt(m[1], 16);
  const dark = (v: number) =>
    Math.round(v * 0.55)
      .toString(16)
      .padStart(2, '0');
  return `#${dark(n >> 16)}${dark((n >> 8) & 255)}${dark(n & 255)}`;
}

/**
 * 프레임 하나를 `SPRITE_BOX` 크기로. 빈 프레임(다 숨은 장면)이면 아무것도 안 그린다.
 * `outline` 은 같은 색 말풍선 위에서 사라지지 않게 두르는 것 — 회색(상대 것)은 어느 말풍선과도
 * 색이 달라 필요 없다. 끄더라도 상자 크기는 같다(자리가 흔들리지 않게).
 */
export function MasticonSprite({
  frame,
  color,
  outline = true,
  box = SPRITE_BOX,
}: {
  frame: MasticonFrame;
  color: string;
  outline?: boolean;
  /** 그리는 크기 — 기본은 채팅방 마스티콘. 이모티콘은 `crispBox(100)` 처럼 크게. */
  box?: SpriteBox;
}) {
  const d = MASTICON_FRAMES[frame];
  if (!d) return null;
  return (
    <Svg width={box.width} height={box.height} viewBox={VIEWBOX}>
      {/* 같은 계열의 어두운 테두리 — 내 말풍선이 마스티콘과 같은 색이라 테두리 없이는 그
          위에서 사라진다. 검정 둘레는 그림을 뭉개 보여서, 몸 색을 어둡게 한 색을 쓴다
          (픽셀 그림의 흔한 외곽선). */}
      {outline ? (
        <Path
          d={d}
          fill={outlineOf(color)}
          stroke={outlineOf(color)}
          strokeWidth={OUTLINE_UNITS * 2}
          strokeLinejoin="miter"
        />
      ) : null}
      <Path d={d} fill={color} />
    </Svg>
  );
}

/** 접근성 — "동작 줄이기" 나 스크린리더를 쓰면 나오지 않는다(움직이는 장식은 방해일 뿐이다). */
export function useMotionAllowed(): boolean {
  const [reduceMotion, setReduceMotion] = useState(false);
  const [screenReader, setScreenReader] = useState(false);
  useEffect(() => {
    void AccessibilityInfo.isReduceMotionEnabled()
      .then(setReduceMotion)
      .catch(() => undefined);
    void AccessibilityInfo.isScreenReaderEnabled()
      .then(setScreenReader)
      .catch(() => undefined);
    const a = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduceMotion);
    const b = AccessibilityInfo.addEventListener('screenReaderChanged', setScreenReader);
    return () => {
      a.remove();
      b.remove();
    };
  }, []);
  return !reduceMotion && !screenReader;
}
