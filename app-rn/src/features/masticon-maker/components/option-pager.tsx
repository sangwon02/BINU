import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ScrollView,
  StyleSheet,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';

import { redesignColors } from '@/theme/redesign';

import { makerGray } from '../maker-colors';

/**
 * 판 아래 고르기 줄 — 몇 개씩 한 쪽으로 묶어 옆으로 넘긴다. 아래 점이 지금 쪽(Figma 의 `• •`).
 * `selectedIndex` 가 다른 쪽으로 가면(판 옆 ‹ › 로 넘길 때) 그 쪽으로 따라 넘어간다.
 */
export function OptionPager<T>({
  items,
  perPage,
  selectedIndex,
  renderItem,
  keyOf,
  testID,
}: {
  items: readonly T[];
  perPage: number;
  selectedIndex: number;
  renderItem: (item: T, index: number) => ReactNode;
  keyOf: (item: T) => string;
  testID?: string;
}) {
  const [width, setWidth] = useState(0);
  const [page, setPage] = useState(0);
  const scrollRef = useRef<ScrollView>(null);
  const pages: T[][] = [];
  for (let i = 0; i < items.length; i += perPage) pages.push(items.slice(i, i + perPage));

  const targetPage = Math.floor(Math.max(0, selectedIndex) / perPage);
  useEffect(() => {
    if (width === 0) return;
    scrollRef.current?.scrollTo({ x: targetPage * width, animated: true });
  }, [targetPage, width]);

  const onLayout = (e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width);
  // 손으로 넘길 때도, 위에서 scrollTo 로 넘길 때도 점이 따라오게 스크롤 위치에서 쪽을 읽는다.
  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (width === 0) return;
    const next = Math.round(e.nativeEvent.contentOffset.x / width);
    if (next !== page) setPage(next);
  };

  return (
    <View testID={testID}>
      {/* 쪽 폭 = 줄 폭 — 재 보기 전(0)에는 그리지 않는다. */}
      <View onLayout={onLayout} testID={testID ? `${testID}-viewport` : undefined}>
        <ScrollView
          ref={scrollRef}
          horizontal
          pagingEnabled
          showsHorizontalScrollIndicator={false}
          onScroll={onScroll}
          scrollEventThrottle={32}
        >
          {width > 0
            ? pages.map((p, pi) => (
                <View key={pi} style={[styles.page, { width }]}>
                  {p.map((item, i) => (
                    <View key={keyOf(item)} style={styles.slot}>
                      {renderItem(item, pi * perPage + i)}
                    </View>
                  ))}
                  {/* 마지막 쪽이 덜 차도 칸 간격은 같게. */}
                  {Array.from({ length: perPage - p.length }, (_, i) => (
                    <View key={`pad-${i}`} style={styles.slot} />
                  ))}
                </View>
              ))
            : null}
        </ScrollView>
      </View>
      {pages.length > 1 ? (
        <View style={styles.dots}>
          {pages.map((_, i) => (
            <View
              key={i}
              style={[
                styles.dot,
                { backgroundColor: i === page ? redesignColors.onDarkPrimary : makerGray.n500 },
              ]}
            />
          ))}
        </View>
      ) : (
        <View style={styles.dotsSpacer} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flexDirection: 'row', alignItems: 'center' },
  slot: { flex: 1, alignItems: 'center', justifyContent: 'center', height: 72 },
  dots: { flexDirection: 'row', justifyContent: 'center', gap: 8, marginTop: 14 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  dotsSpacer: { height: 21 },
});
