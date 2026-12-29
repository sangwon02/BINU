import { StyleSheet, Text, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { fontFamily } from '@/theme';
import { redesignColors } from '@/theme/redesign';

/**
 * 머리 위 “!” — 픽셀 말풍선(라임 바탕 · 검정 “!”). 접힌 작은 것은 개수를 옆에 붙인다. 햅틱 · 소리 없음.
 * 픽셀 칸(2dp)에 맞춘 경로라 마스티콘 그림과 같은 결로 보인다.
 */

export const BANG_SIZE = { width: 18, height: 22 } as const;
export const MINI_BANG_SIZE = { width: 12, height: 15 } as const;

/** 모서리를 한 칸씩 깎은 네모 + 아래 계단 꼬리. */
const BUBBLE = 'M2,0H16V2H18V16H16V18H10V20H8V22H6V18H2V16H0V2H2Z';
const MARK = 'M8,3h2v8h-2zM8,13h2v2h-2z';

export function BangMark({ mini = false, count = 0 }: { mini?: boolean; count?: number }) {
  const size = mini ? MINI_BANG_SIZE : BANG_SIZE;
  return (
    <View style={styles.row} pointerEvents="none">
      <Svg width={size.width} height={size.height} viewBox="0 0 18 22">
        <Path d={BUBBLE} fill={redesignColors.lime} />
        <Path d={MARK} fill={redesignColors.onLimeHeadline} />
      </Svg>
      {mini && count > 1 ? <Text style={styles.count}>{count}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: 2 },
  count: {
    color: redesignColors.lime,
    fontSize: 10,
    lineHeight: 12,
    fontFamily: fontFamily.bold,
  },
});
