import { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';

import type { ChatsFilter, ChatsFilterChip } from '@/features/chats/chats-selectors';
import { GUTTER, UnreadBadge } from '@/features/chats/components/chat-list-row';
import { useT } from '@/features/i18n/language-store';
import { fontFamily } from '@/theme';
import { redesignColors } from '@/theme/redesign';

/** 표시 언어가 한국어일 때의 탭 이름 — 영어 라벨은 `chats-selectors` 의 칩이 든다. */
const FILTER_LABEL_KO: Record<ChatsFilter, string> = {
  all: '전체',
  normal: '일반',
  secret: '비밀',
};

/** 밑줄이 다음 탭으로 미끄러지는 시간. 모듈 시트가 열리는 시간(260)과 같은 결. */
export const TAB_INDICATOR_SLIDE_MS = 260;

interface TabBox {
  x: number;
  width: number;
}

/**
 * 채팅 목록 상단 All · General · Secret 탭.
 *
 * 선택 표시(라임 밑줄)는 탭마다 따로 켜고 끄지 않고 **하나의 막대가 미끄러져 간다**
 * (2026-10-18 지시). 빠르게 쓸어 탭을 넘길 때 밑줄이 제자리에서 깜빡이기만 하면 어느
 * 쪽으로 넘어갔는지 안 보였다. 막대의 자리 · 폭은 각 탭이 그려진 뒤 잰 값이다 —
 * 라벨 + 배지 폭이라 탭마다 다르고, 배지 숫자가 바뀌면 다시 잰다.
 *
 * 탭마다 있는 투명 밑줄은 자리 지킴이다. 막대가 떠 있어도 탭 높이는 이 자리가 정한다.
 */
export function ChatsFilterTabs({
  chips,
  filter,
  unreadByFilter,
  onFilterChange,
}: {
  chips: readonly ChatsFilterChip[];
  filter: ChatsFilter;
  unreadByFilter?: Readonly<Record<ChatsFilter, number>>;
  onFilterChange: (filter: ChatsFilter) => void;
}) {
  const t = useT();
  const [boxes, setBoxes] = useState<Partial<Record<ChatsFilter, TabBox>>>({});
  const x = useSharedValue(0);
  const width = useSharedValue(0);
  // 처음 자리를 잡을 때는 미끄러지지 않는다 — 화면이 열리자마자 왼쪽에서 날아오면 어색하다.
  const placed = useRef(false);

  const target = boxes[filter];
  useEffect(() => {
    if (target === undefined) return;
    if (!placed.current) {
      placed.current = true;
      x.set(target.x);
      width.set(target.width);
      return;
    }
    const timing = { duration: TAB_INDICATOR_SLIDE_MS, easing: Easing.out(Easing.cubic) };
    x.set(withTiming(target.x, timing));
    width.set(withTiming(target.width, timing));
  }, [target, x, width]);

  const indicatorStyle = useAnimatedStyle(() => ({
    width: width.get(),
    transform: [{ translateX: x.get() }],
  }));

  const onTabLayout = (key: ChatsFilter) => (e: LayoutChangeEvent) => {
    const { x: tx, width: tw } = e.nativeEvent.layout;
    setBoxes((prev) => {
      const old = prev[key];
      if (old !== undefined && old.x === tx && old.width === tw) return prev;
      return { ...prev, [key]: { x: tx, width: tw } };
    });
  };

  return (
    <View style={styles.tabRow}>
      {chips.map((chip) => {
        const active = chip.filter === filter;
        const unread = unreadByFilter?.[chip.filter] ?? 0;
        return (
          <Pressable
            key={chip.filter}
            testID={`filter-${chip.filter}`}
            onPress={() => onFilterChange(chip.filter)}
            onLayout={onTabLayout(chip.filter)}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            style={styles.tab}
          >
            <View style={styles.tabHead}>
              <Text style={active ? styles.tabLabelActive : styles.tabLabel}>
                {t(chip.label, FILTER_LABEL_KO[chip.filter])}
              </Text>
              {/* 0 이면 배지 자체를 안 그린다 — 목업은 세 탭에 전부 숫자가
                  있지만 그건 플레이스홀더고, 실제로 `0` 알약이 세 개 떠 있으면
                  "지금 볼 것이 있다" 는 신호가 죽는다. All 탭에는 아예 없다(2026-11-06 지시). */}
              {unread > 0 && chip.filter !== 'all' ? (
                <UnreadBadge count={unread} testID={`filter-badge-${chip.filter}`} />
              ) : null}
            </View>
            <View testID={`filter-underline-${chip.filter}`} style={styles.tabUnderline} />
          </Pressable>
        );
      })}
      {/* 선택 표시는 밑줄이다(목업). 라벨+배지 폭만큼만 긋는다. 자리를 재기 전에는 숨긴다. */}
      <Animated.View
        testID="filter-indicator"
        pointerEvents="none"
        style={[
          styles.indicator,
          target === undefined ? styles.indicatorHidden : null,
          indicatorStyle,
        ]}
      />
    </View>
  );
}

/** 밑줄 높이 · 라벨과의 간격 · 줄 아래 여백. 자리 지킴이와 막대가 같은 값을 쓴다. */
const UNDERLINE_HEIGHT = 3;
const ROW_BOTTOM = 12;

const styles = StyleSheet.create({
  // 탭은 알약이 아니라 **밑줄**이다. 21 = 목업의 탭 사이 간격(배지 오른쪽 끝 →
  // 다음 라벨 시작).
  tabRow: {
    flexDirection: 'row',
    gap: 21,
    paddingHorizontal: GUTTER,
    paddingTop: 4,
    paddingBottom: ROW_BOTTOM,
  },
  tab: { alignItems: 'stretch' },
  // 8 = 라벨과 배지 사이(목업 실측 8.0pt).
  tabHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  tabLabel: { color: redesignColors.onDarkMuted, fontSize: 17, fontFamily: fontFamily.medium },
  tabLabelActive: {
    color: redesignColors.onDarkPrimary,
    fontSize: 17,
    fontFamily: fontFamily.bold,
  },
  // 자리 지킴이 — 늘 투명. 탭을 바꿔도 행 높이가 안 흔들린다.
  tabUnderline: {
    height: UNDERLINE_HEIGHT,
    marginTop: 8,
    borderRadius: 2,
    backgroundColor: 'transparent',
  },
  // translateX 는 줄의 왼쪽 끝(0)부터 잰 탭의 x 다 — 그래서 left 는 0 이다.
  indicator: {
    position: 'absolute',
    left: 0,
    bottom: ROW_BOTTOM,
    height: UNDERLINE_HEIGHT,
    borderRadius: 2,
    backgroundColor: redesignColors.lime,
  },
  indicatorHidden: { opacity: 0 },
});
