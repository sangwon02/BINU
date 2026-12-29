import { useEffect, useState } from 'react';
import { Animated, StyleSheet, View } from 'react-native';

import {
  BUBBLE_AVATAR,
  BUBBLE_AVATAR_GAP,
  BUBBLE_GAP,
  BUBBLE_RADIUS,
  THREAD_PAD_X,
} from '@/features/chats/bubble-metrics';
import { useT } from '@/features/i18n/language-store';
import { redesignColors } from '@/theme/redesign';

/**
 * 위로 올릴 때 아직 안 푼 옛 메시지 자리 — 말풍선 모양의 회색 틀 (2026-10-22).
 *
 * 비밀방은 화면에 필요한 쪽만 풀어 둔다(`message-page`). 맨 위에 닿기 전에 다음 쪽을 미리
 * 읽지만, 빠르게 올리면 잠깐 빈다 — 그 자리를 이 틀이 메워 목록이 뚝 끊겨 보이지 않게 한다.
 * 상대 · 나 말풍선이 번갈아 오는 모양으로, 천천히 밝아졌다 어두워진다.
 */
const SHAPES: readonly { mine: boolean; width: number; lines: number }[] = [
  { mine: false, width: 0.52, lines: 2 },
  { mine: true, width: 0.38, lines: 1 },
  { mine: false, width: 0.3, lines: 1 },
  { mine: true, width: 0.56, lines: 2 },
];

const LINE_HEIGHT = 20;
const PULSE_MS = 700;

export function ThreadOlderSkeleton({ testID }: { testID?: string }) {
  const t = useT();
  const [pulse] = useState(() => new Animated.Value(0.35));
  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 0.7, duration: PULSE_MS, useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 0.35, duration: PULSE_MS, useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [pulse]);

  return (
    <Animated.View
      style={[styles.container, { opacity: pulse }]}
      testID={testID ?? 'thread-older-skeleton'}
      accessibilityLabel={t('Loading earlier messages', '이전 메시지를 불러오는 중')}
    >
      {SHAPES.map((shape, i) => (
        <View key={i} style={[styles.row, shape.mine ? styles.rowMine : styles.rowTheirs]}>
          {shape.mine ? null : <View style={styles.avatar} />}
          <View
            style={[
              styles.bubble,
              {
                width: `${Math.round(shape.width * 100)}%`,
                height: LINE_HEIGHT * shape.lines + 18,
              },
            ]}
          />
        </View>
      ))}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  container: { paddingHorizontal: THREAD_PAD_X, paddingVertical: BUBBLE_GAP },
  row: { flexDirection: 'row', alignItems: 'flex-start', marginBottom: BUBBLE_GAP },
  rowMine: { justifyContent: 'flex-end' },
  rowTheirs: { justifyContent: 'flex-start' },
  avatar: {
    width: BUBBLE_AVATAR,
    height: BUBBLE_AVATAR,
    borderRadius: BUBBLE_AVATAR / 2,
    marginRight: BUBBLE_AVATAR_GAP,
    backgroundColor: redesignColors.surface,
  },
  bubble: { borderRadius: BUBBLE_RADIUS, backgroundColor: redesignColors.surface },
});
