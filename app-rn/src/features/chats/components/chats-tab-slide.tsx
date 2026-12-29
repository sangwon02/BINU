import { useEffect, useRef, type ReactNode } from 'react';
import type { StyleProp, ViewStyle } from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';

import { TAB_INDICATOR_SLIDE_MS } from '@/features/chats/components/chats-filter-tabs';

/** 새 탭의 행이 들어올 때 출발하는 거리(pt). 화면 폭을 다 쓰면 정신없고, 너무 짧으면 안 보인다. */
export const TAB_LIST_SLIDE_DISTANCE = 72;

/**
 * 탭이 바뀌면 목록 행이 넘긴 방향에서 미끄러져 들어온다 (2026-10-18 지시).
 *
 * 앞 탭(All → General)으로 가면 오른쪽에서, 뒤로 가면 왼쪽에서 — 손으로 쓴 방향과 같다.
 * 밑줄 막대(`ChatsFilterTabs`)와 같은 시간이라 둘이 한 몸처럼 움직인다.
 *
 * 탭 줄은 목록의 머리(ListHeaderComponent)라 목록을 통째로 밀면 탭까지 밀린다. 그래서
 * 행마다 {@link TabSlideIn} 으로 감싸고, 진행값(shared value) 하나를 모든 행이 같이 읽는다.
 * 이전 탭의 행은 따로 들고 있지 않는다 — 걸러진 행이 바로 바뀌므로 들어오는 쪽만 움직인다.
 *
 * 시스템의 '동작 줄이기' 가 켜져 있으면 움직이지 않는다 — withTiming 의 기본값
 * (`ReduceMotion.System`)이 곧장 끝값으로 건너뛴다.
 */
export function useTabListSlide<T>(order: readonly T[], current: T): SharedValue<number> {
  const offset = useSharedValue(0);
  const previous = useRef(current);

  useEffect(() => {
    const from = order.indexOf(previous.current);
    const to = order.indexOf(current);
    previous.current = current;
    if (from < 0 || to < 0 || from === to) return;
    offset.set((to > from ? 1 : -1) * TAB_LIST_SLIDE_DISTANCE);
    offset.set(
      withTiming(0, { duration: TAB_INDICATOR_SLIDE_MS, easing: Easing.out(Easing.cubic) }),
    );
  }, [current, order, offset]);

  return offset;
}

/** 한 행을 진행값만큼 옆으로 밀고, 멀수록 흐리게. */
export function TabSlideIn({
  offset,
  style,
  children,
}: {
  offset: SharedValue<number>;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  const slide = useAnimatedStyle(() => ({
    opacity: 1 - Math.min(1, Math.abs(offset.get()) / TAB_LIST_SLIDE_DISTANCE),
    transform: [{ translateX: offset.get() }],
  }));
  return <Animated.View style={[style, slide]}>{children}</Animated.View>;
}
