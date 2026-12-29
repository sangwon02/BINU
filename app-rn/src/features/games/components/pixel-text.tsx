import { useMemo } from 'react';
import Svg, { Path } from 'react-native-svg';

/**
 * 게임 화면의 픽셀 글자 — 점수 숫자 · "TAP TO PLAY" · "GAME OVER". 디자인(Bug · Ship · Run GIF)의
 * 3×5 칸 블록 글꼴을 그대로 그린다. 앱에 픽셀 폰트가 없어서(위젯은 비트맵으로 그린다) SVG 로 칸을 찍는다.
 */
const GLYPHS: Record<string, readonly string[]> = {
  '0': ['###', '#.#', '#.#', '#.#', '###'],
  '1': ['.#.', '##.', '.#.', '.#.', '###'],
  '2': ['###', '..#', '###', '#..', '###'],
  '3': ['###', '..#', '###', '..#', '###'],
  '4': ['#.#', '#.#', '###', '..#', '..#'],
  '5': ['###', '#..', '###', '..#', '###'],
  '6': ['###', '#..', '###', '#.#', '###'],
  '7': ['###', '..#', '..#', '.#.', '.#.'],
  '8': ['###', '#.#', '###', '#.#', '###'],
  '9': ['###', '#.#', '###', '..#', '###'],
  A: ['###', '#.#', '###', '#.#', '#.#'],
  C: ['###', '#..', '#..', '#..', '###'],
  E: ['###', '#..', '###', '#..', '###'],
  G: ['###', '#..', '#.#', '#.#', '###'],
  H: ['#.#', '#.#', '###', '#.#', '#.#'],
  I: ['###', '.#.', '.#.', '.#.', '###'],
  L: ['#..', '#..', '#..', '#..', '###'],
  M: ['#.#', '###', '###', '#.#', '#.#'],
  O: ['###', '#.#', '#.#', '#.#', '###'],
  P: ['###', '#.#', '###', '#..', '#..'],
  R: ['###', '#.#', '##.', '#.#', '#.#'],
  S: ['###', '#..', '###', '..#', '###'],
  T: ['###', '.#.', '.#.', '.#.', '.#.'],
  V: ['#.#', '#.#', '#.#', '#.#', '.#.'],
  Y: ['#.#', '#.#', '###', '.#.', '.#.'],
  '-': ['...', '...', '###', '...', '...'],
  ' ': ['...', '...', '...', '...', '...'],
};

/** 글자 하나 폭(칸) + 글자 사이 한 칸. */
const ADVANCE = 4;

export function pixelTextWidth(text: string, cell: number): number {
  return Math.max(0, text.length * ADVANCE - 1) * cell;
}

/** 글자열 → 칸 경로. 점수는 UI 스레드에서 바로 만든다(`arcade-scene` 의 `ScoreDigits`). */
export function pixelTextPath(text: string): string {
  'worklet';
  let out = '';
  const upper = text.toUpperCase();
  for (let i = 0; i < upper.length; i += 1) {
    const glyph = GLYPHS[upper[i]!] ?? GLYPHS[' ']!;
    for (let y = 0; y < glyph.length; y += 1) {
      const row = glyph[y]!;
      for (let x = 0; x < row.length; x += 1) {
        if (row[x] === '#') out += `M${i * ADVANCE + x},${y}h1v1h-1z`;
      }
    }
  }
  return out;
}

export function PixelText({
  text,
  cell,
  color,
}: {
  text: string;
  /** 칸 하나의 크기(pt). */
  cell: number;
  color: string;
}) {
  const d = useMemo(() => pixelTextPath(text), [text]);
  const cols = Math.max(1, text.length * ADVANCE - 1);
  return (
    <Svg width={cols * cell} height={5 * cell} viewBox={`0 0 ${cols} 5`}>
      <Path d={d} fill={color} />
    </Svg>
  );
}
