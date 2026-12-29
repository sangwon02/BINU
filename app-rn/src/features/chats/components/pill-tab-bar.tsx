import { Fragment } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { LucideIcon } from '@/components/icons/lucide-icon';
import { NAV_TAB_ICON_SIZE, NavChatIcon, NavContactIcon } from '@/components/icons/nav-tab-icons';
import { useT } from '@/features/i18n/language-store';
import { useFriendsBadgeCount } from '@/features/friends/new-follower-seen';
import { totalUnread, useUnreadStore } from '@/features/notifications/unread-store';
import { dsColor, dsType } from '@/theme/design-system';

/**
 * Minimal structural subset of react-navigation's `BottomTabBarProps` — only the
 * fields this bar uses. expo-router's real props are assignable to it, so we
 * avoid a fragile deep import of the bundled bottom-tabs types.
 */
interface PillTabBarProps {
  state: { index: number; routes: { key: string; name: string }[] };
  navigation: {
    emit(event: { type: 'tabPress'; target: string; canPreventDefault: true }): {
      defaultPrevented: boolean;
    };
    navigate(name: string): void;
  };
}

/**
 * 하단 네비게이션 바 — Figma `Navigation Bar`(3630:27086, 2026-11-03 사용자 지정).
 * 탭 순서는 Contact(왼쪽) → Chat → Calendar(오른쪽), 사이에 세로 구분선.
 *
 * - 바: Neutral 700 · 모서리 6. 폭은 내용대로(배지가 붙으면 늘어난다) — 단 화면 좌우 16 안까지만.
 * - 탭: 좌우 24 · 위아래 12 · 아이콘 18 + 간격 8 + 라벨 Title M 18. 활성 = 라임, 아니면
 *   Neutral 300. 바탕색으로는 구분하지 않는다(Figma 그대로).
 * - 탭 셋(캘린더 추가): Figma 는 둘 기준이라 좌우 24 그대로면 영어 · 배지 · 큰 글씨에서 바가 화면
 *   밖으로 나갔다(390pt 아이폰 영어만으로도 ~402). 좌우를 14 로 줄이고, 그래도 넘치면 라벨이 줄어
 *   말줄임된다(아이콘 · 배지는 그대로). 글씨 키우기는 1.3배까지만 따른다.
 * - 배지: 라벨 오른쪽 10 · 라임 바탕 · 모서리 1 · 좌우 6 · Body M 14 Neutral 800.
 * - 구분선: 높이 24 · 0.5 · Neutral 400.
 *
 * 예전(2026-08)엔 Figma 1127:2902 의 아이콘만 있는 122×43 알약이었다.
 */
/** 99 를 넘으면 숫자 대신 99+ — Figma 배지의 가장 긴 글자다. */
function badgeText(count: number): string {
  return count > 99 ? '99+' : String(count);
}

export function PillTabBar({ state, navigation }: PillTabBarProps) {
  // 탭 배지 — 채팅은 안읽음 합계(방별 카운트의 합), 친구는 대기 중인 요청 수.
  // 둘 다 이미 실시간으로 갱신되는 소스다: unread store 는 `chat-notifications` 가
  // 메시지마다 올리고, 요청 목록은 `friend-realtime-sync` 가 friend.request.* 에
  // invalidate 한다. 여기서는 읽어서 점만 찍는다 — 새 구독을 만들지 않는다.
  const unread = useUnreadStore(totalUnread);
  const t = useT();
  // 친구 탭 헤더의 요청 아이콘 배지와 **같은 훅**이다 — 받은 요청 + 아직 안 본 나를 추가한
  // 사람(2026-10-27). 두 배지가 다른 수를 말하면 안 된다.
  const requestCount = useFriendsBadgeCount();
  const compact = state.routes.length > 2;

  return (
    <SafeAreaView edges={['bottom']} style={styles.safe} pointerEvents="box-none">
      <View style={styles.bar} testID="tab-bar">
        {state.routes.map((route, index) => {
          const focused = state.index === index;
          const isChats = route.name === 'chats';
          const isCalendar = route.name === 'calendar';
          const label = isChats
            ? t('Chat', '채팅')
            : isCalendar
              ? t('Calendar', '캘린더')
              : t('Contact', '친구');
          const count = isChats ? unread : isCalendar ? 0 : requestCount;
          const color = focused ? ACTIVE : INACTIVE;
          return (
            <Fragment key={route.key}>
              {index > 0 ? <View style={styles.divider} /> : null}
              <Pressable
                testID={`tab-${route.name}`}
                accessibilityRole="button"
                accessibilityLabel={
                  count > 0 ? `${label}, ${t('unread', '안읽음')} ${count}` : label
                }
                accessibilityState={{ selected: focused }}
                onPress={() => {
                  const event = navigation.emit({
                    type: 'tabPress',
                    target: route.key,
                    canPreventDefault: true,
                  });
                  if (!focused && !event.defaultPrevented) {
                    navigation.navigate(route.name);
                  }
                }}
                style={[styles.tab, compact && styles.tabCompact]}
              >
                <View style={styles.content}>
                  {isChats ? (
                    <NavChatIcon color={color} />
                  ) : isCalendar ? (
                    <LucideIcon name="calendarEvent" size={NAV_TAB_ICON_SIZE} color={color} />
                  ) : (
                    <NavContactIcon color={color} />
                  )}
                  <Text
                    style={[styles.label, { color }]}
                    numberOfLines={1}
                    maxFontSizeMultiplier={MAX_FONT_SCALE}
                  >
                    {label}
                  </Text>
                </View>
                {count > 0 ? (
                  <View testID={`tab-badge-${route.name}`} style={styles.badge}>
                    <Text
                      style={styles.badgeText}
                      numberOfLines={1}
                      maxFontSizeMultiplier={MAX_FONT_SCALE}
                    >
                      {badgeText(count)}
                    </Text>
                  </View>
                ) : null}
              </Pressable>
            </Fragment>
          );
        })}
      </View>
    </SafeAreaView>
  );
}

const ACTIVE = dsColor.primary.p300;
const INACTIVE = dsColor.neutral.n300;
/** 시스템 글씨 키우기를 이만큼까지만 따른다 — 바가 화면 밖으로 밀리지 않게. */
const MAX_FONT_SCALE = 1.3;

const styles = StyleSheet.create({
  safe: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    paddingHorizontal: 16,
  },
  // 폭은 내용대로, 넘치면 화면(좌우 16 안) 폭에서 멈추고 탭이 줄어든다.
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    maxWidth: '100%',
    borderRadius: 6,
    backgroundColor: dsColor.neutral.n700,
    marginBottom: 10,
  },
  tab: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 1,
    minWidth: 0,
    gap: 10,
    paddingHorizontal: 24,
    paddingVertical: 12,
    borderRadius: 6,
  },
  tabCompact: { paddingHorizontal: 14 },
  content: { flexDirection: 'row', alignItems: 'center', flexShrink: 1, minWidth: 0, gap: 8 },
  label: { ...dsType.ko.titleMedium18, flexShrink: 1 },
  divider: { width: 0.5, height: 24, backgroundColor: dsColor.neutral.n400 },
  badge: {
    paddingHorizontal: 6,
    borderRadius: 1,
    backgroundColor: dsColor.primary.p300,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: { ...dsType.ko.bodyMedium14, color: dsColor.neutral.n800, textAlign: 'center' },
});
