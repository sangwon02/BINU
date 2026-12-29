import { memo, useEffect, useMemo, useRef } from 'react';
import type { ReactNode } from 'react';
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { runOnJS } from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';

import { LucideIcon } from '@/components/icons/lucide-icon';
import { UiIcon } from '@/components/icons/ui-icons';
import { HERO_MARK, HERO_TITLE, ListHero } from '@/components/list-hero';
import {
  adjacentFilter,
  tabFlingDirection,
  type TabFlingDirection,
} from '@/features/chats/chat-list-swipe';
import type { ChatRow } from '@/features/chats/chats-model';
import {
  rowUnreadCount,
  type ChatsFilter,
  type ChatsFilterChip,
} from '@/features/chats/chats-selectors';
import { ChatListRow, GUTTER } from '@/features/chats/components/chat-list-row';
import { ChatsFilterTabs } from '@/features/chats/components/chats-filter-tabs';
import { TabSlideIn, useTabListSlide } from '@/features/chats/components/chats-tab-slide';
import {
  closeOpenSwipeRow,
  SwipeableChatRow,
} from '@/features/chats/components/swipeable-chat-row';
import { useT } from '@/features/i18n/language-store';
import { useUnreadStore } from '@/features/notifications/unread-store';
import { sameThreadRowProps } from '@/features/chats/thread-row-memo';
import { OnboardingPixelMark } from '@/features/onboarding/components/onboarding-pixel-mark';
import { deriveListState, LIST_STATE } from '@/lib/list-state';
import { fontFamily } from '@/theme';
import { redesignColors, redesignRadius } from '@/theme/redesign';

/** 목록 위 배너 — 저장된 목록을 보고 있다는 사실까지 함께 말한다. 그리는 자리에서 언어를 고른다. */
export const OFFLINE_BANNER_TEXT = {
  en: "You're offline · Showing your saved list",
  ko: '네트워크에 연결되어 있지 않아요 · 저장된 목록을 보여드려요',
} as const;
/** 저장된 목록조차 없을 때의 빈 화면 문구. */
export const OFFLINE_EMPTY_TEXT = {
  en: "You're not connected to the network.",
  ko: '네트워크에 연결되어 있지 않아요.',
} as const;

/**
 * 탭 넘기기 제스처가 잡히는 가로 이동 거리. 행 스와이프(12)보다 크게 둬서, 행 위에서는
 * 행 제스처가 먼저 잡히고 이쪽은 행이 없는 곳에서만 잡힌다.
 */
const TAB_SWIPE_ACTIVE_OFFSET_X = 20;

/**
 * 목록이 비었을 때의 히어로 카피 (2026-09-15 목업 갱신).
 *
 * ⚠️ 제목은 **ASCII 만** — Michroma 에 한글 글리프가 없다({@link ListHero} 주석).
 * CTA 가 "Add Contact"(친구 탭과 같은 문구) 에서 "Start Conversation" 으로
 * 바뀌면서 본문도 그 동작에 맞춰 "새 대화를 시작하라" 는 말로 바뀌었다 — 목적지는
 * 헤더의 말풍선+ 버튼(`onOpenMenu`)과 같다.
 */
export const CHATS_EMPTY_TITLE = 'No Chats Yet';
export const CHATS_EMPTY_BODY = 'Start a new chat\nto begin a secure conversation';
/** {@link CHATS_EMPTY_BODY} 의 한국어판 — 표시 언어가 한국어일 때. */
export const CHATS_EMPTY_BODY_KO = '새 채팅을 시작해\n안전한 대화를 나눠 보세요';

/**
 * 화면 좌우 여백. 헤더 워드마크·탭·행이 전부 이 한 축에 선다.
 *
 * 20 = 2026-08 목업 실측(766px 폭 캡처, 1pt = 1.367px): 아바타 왼쪽 변 29px =
 * 21.2pt, 워드마크 잉크 시작 31px 에서 Michroma 좌측 사이드베어링을 뺀 값이 같다.
 * 친구 탭의 `GUTTER`(16)와 **다른 값**이다 — 두 목업이 실제로 다르게 그려져 있어서,
 * 한쪽에 맞추면 다른 쪽이 목업과 어긋난다.
 */

/**
 * 헤더 아이콘·비활성 탭 라벨의 회색. 목업 실측 #787878 로, 리디자인 토큰의
 * `onDarkSecondary`(#AAAAAA — 목록 본문 글자)보다 한 단계 어둡다. 목업이 "지금 읽을
 * 것"(흰색·라임)과 "필요할 때 찾는 것"(이 회색)을 그 차이로 갈라 놓았다.
 */
const MUTED = redesignColors.onDarkMuted;

/**
 * 헤더 방패(내 모듈)의 접근성 문구. 아이콘만으로는 스크린리더가 아무것도 못 읽는다.
 *
 * 상태가 하나뿐인 이유: 방패는 **연결됐을 때만** 그린다(아래 헤더 주석).
 */
const MODULE_HEADER_LABEL = { en: 'Module connected', ko: '모듈 연결됨' } as const;

export interface ChatsHomeViewProps {
  /** 선택적 목록 상단 콘텐츠. 이벤트가 꺼져 있으면 기존 목록과 동일하다. */
  listHeader?: ReactNode;
  moduleBonded: boolean;
  rows: ChatRow[];
  /** Query flags for the conversation list (loading / error / pull-to-refresh). */
  loading?: boolean;
  isError?: boolean;
  /**
   * 서버에 못 닿는 상태. 목록을 **감추지 않고** 저장된 목록을 그대로 보여 주면서
   * 위에 배너로만 알린다 — 연결이 끊겼다고 대화 목록까지 사라지면, 사용자는 무엇이
   * 남아 있는지조차 알 수 없다. 저장된 것도 없을 때만 빈 화면 문구가 오프라인 카피로
   * 바뀐다(비밀방은 무저장이라 오프라인 목록엔 일반 대화만 뜬다).
   */
  offline?: boolean;
  refreshing?: boolean;
  onRefresh?: () => void;
  onRetry?: () => void;
  filter: ChatsFilter;
  filterChips: ChatsFilterChip[];
  /**
   * 탭 라벨 옆 안읽음 배지 숫자 — 필터 **이전의** 전체 행에서 나온 값이라 화면 층이
   * 계산해 넘긴다(`unreadCountByFilter`). 이 뷰가 받는 `rows` 는 이미 활성 필터로
   * 걸러져 있어 다른 탭의 합을 낼 수 없다. 안 넘기면 배지가 아예 안 뜬다.
   */
  unreadByFilter?: Readonly<Record<ChatsFilter, number>>;
  /** Conversation ids whose peer is online (presence WS source — empty for now). */
  onlineConversationIds?: ReadonlySet<string>;
  onFilterChange: (filter: ChatsFilter) => void;
  /**
   * 행 탭 → 방 진입. 행 전체를 넘긴다 — 호출부는 라우팅에 `row.id`(bare
   * conversationId)를, 연속탭 가드에는 `row.rowKey` 를 써야 한다. id 만 넘기면
   * 같은 상대의 일반/비밀 1:1 이 id 를 공유해 가드가 두 방을 한 방으로 접는다.
   */
  onOpenConversation: (row: ChatRow) => void;
  onOpenSearch: () => void;
  onOpenMenu: () => void;
  onOpenSettings: () => void;
  /** username → 프로필 사진 URL (없으면 null → 기본 프로필 픽셀 마크). */
  resolveAvatarUri?: (username: string) => string | null;
  /**
   * 고정된 행 키(`ChatRow.rowKey`) → 고정 순서. 있으면 고정 표식 + 스와이프 버튼
   * 문구가 바뀐다. bare id 가 아니라 rowKey 인 이유: 같은 상대의 일반/비밀 1:1 이
   * id 를 공유해서, id 로 키우면 한쪽을 고정할 때 다른 쪽 행까지 고정으로 그려졌다.
   */
  pinnedIds?: Record<string, number>;
  /** 스와이프 [고정] — `ChatRow.rowKey` 를 넘긴다 (pinnedIds 와 같은 축). */
  onTogglePin?: (rowKey: string) => void;
  /** 스와이프 [나가기]. 확인창은 호출부가 띄운다(방 종류별 문구가 다르다). */
  onLeave?: (row: ChatRow) => void;
  /** 길게 누르면 미리보기. 읽음 처리는 하지 않는다. */
  onPreview?: (row: ChatRow) => void;
  /**
   * 비밀번호가 걸린 방 id — 목록에 잠금 표식을 표시한다.
   *
   * ⚠️ 이 키는 **bare conversationId 축**이다(rowKey 아님). PIN 은 방 화면 게이트
   * (`RoomPinGate`·`SecretModuleGate`)가 라우트의 conversationId 로 걸고 검사하는데,
   * 1:1 은 일반/비밀 모두 그 값이 상대 username 이라 잠금 자체가 상대 축으로 공유된다
   * (`chat/[conversationId].tsx` 의 "PIN 검사는 대화 축" 주석). 목록만 rowKey 로
   * 읽으면 잠긴 방의 표식이 사라져 표식과 실제 게이트가 어긋난다.
   */
  lockedIds?: Record<string, true>;
}

/**
 * 목록이 비었을 때 그 자리에 서는 히어로 — 로딩 / 오프라인 / 에러 / 대화 0개.
 *
 * 친구 탭과 **같은 틀**({@link ListHero})이다: 목업이 채팅 빈 화면을 친구 빈 화면과
 * 글자 하나 차이(제목만 `No Chats Yet`)로 그려 왔고, 두 탭을 오갈 때 마크가 튀지
 * 않으려면 한 컴포넌트여야 한다. 그래서 이 화면도 레거시 `ListStatus`(회색 스피너 +
 * 레거시 라임 #D6FE51 알약)를 더 이상 쓰지 않는다 — 리디자인 라임(#D8F859)과 섞이던
 * 마지막 자리였다.
 *
 * 네 갈래의 우선순위는 `deriveListState` 그대로다(데이터 > 로딩 > 에러 > 빈 화면).
 * 오프라인은 **에러 자리**에 세운다 — 빈 목록을 "대화가 없어요" 로 보여 주면 연결이
 * 없어서 못 불러온 것을 대화가 없는 것으로 오해한다. 그 안에서 다시 오프라인/서버
 * 오류로 갈라 카피만 바꾼다(둘 다 [Try Again] 은 그대로 — `list-retry` 는 예전
 * `ListStatus` 에서 물려받은 계약이라 이름을 바꾸면 안 된다).
 */
function ChatsListHero(props: {
  rows: ChatRow[];
  loading?: boolean;
  isError?: boolean;
  offline?: boolean;
  onRetry?: () => void;
  onStartConversation?: () => void;
}) {
  const t = useT();
  const state = deriveListState({
    isLoading: !!props.loading,
    isError: !!props.isError || !!props.offline,
    count: props.rows.length,
  });

  // FlatList 는 행이 있으면 이 컴포넌트를 아예 안 그리지만, 상태 계산을 여기 두는
  // 이상 ready 갈래도 명시해 둔다 — 행이 있는데 히어로가 겹치는 일은 없어야 한다.
  if (state === LIST_STATE.ready) return null;

  if (state === LIST_STATE.loading) {
    return (
      <ListHero
        testID="chats-loading-hero"
        mark={<OnboardingPixelMark width={76} height={80} color={HERO_MARK} />}
        title="Loading Chats..."
        body={t('Please wait while we get things ready', '준비하는 동안 잠시 기다려 주세요')}
      />
    );
  }

  if (state === LIST_STATE.error) {
    return props.offline ? (
      <ListHero
        testID="chats-offline-hero"
        mark={<LucideIcon name="alertTriangle" size={64} color={HERO_TITLE} strokeWidth={2} />}
        // 제목은 ASCII 여야 한다(Michroma). 상황 설명은 한국어 본문이 맡는다.
        title="No Connection"
        body={t(OFFLINE_EMPTY_TEXT.en, OFFLINE_EMPTY_TEXT.ko)}
        ctaLabel={t('Try Again', '다시 시도')}
        ctaTestID="list-retry"
        onCta={props.onRetry}
      />
    ) : (
      <ListHero
        testID="chats-error-hero"
        mark={<LucideIcon name="alertTriangle" size={64} color={HERO_TITLE} strokeWidth={2} />}
        title="Connection Error"
        body={t('Check your connection and try again', '연결 상태를 확인하고 다시 시도해 주세요')}
        ctaLabel={t('Try Again', '다시 시도')}
        ctaTestID="list-retry"
        onCta={props.onRetry}
      />
    );
  }

  return (
    <ListHero
      testID="chats-empty-hero"
      // 84×88 = 목업 실측(84.1 × 88.5pt). 친구 탭 빈 화면도 이 크기를 쓴다.
      mark={<OnboardingPixelMark width={84} height={88} color={HERO_MARK} />}
      title={CHATS_EMPTY_TITLE}
      body={t(CHATS_EMPTY_BODY, CHATS_EMPTY_BODY_KO)}
      // 헤더의 말풍선+(새 대화, `onOpenMenu`)와 **같은 곳**으로 간다(2026-09-15 목업).
      ctaLabel={t('Start Conversation', '대화 시작하기')}
      ctaTestID="chats-empty-start"
      onCta={props.onStartConversation}
    />
  );
}

/** ChatsHomeScreen (2026-08 리디자인 dark): Chat 워드마크 + 아이콘 헤더, 밑줄 탭,
 *  요청/배너/비밀 진입 카드, 대화 목록. */
export function ChatsHomeView(props: ChatsHomeViewProps) {
  const t = useT();
  const online = props.onlineConversationIds;
  // 카톡식 안읽음 배지 — 서버 unread_count(영수증 기반, 재시작/오프라인 커버)와
  // 세션 로컬 추적분(unread-store — refetch 전 라이브 갭 + 서버 무저장이라 항상
  // 0 인 비밀방 커버)의 max. 합산 규칙은 `rowUnreadCount` 한 곳에만 있다.
  const localUnread = useUnreadStore((s) => s.counts);

  // 목록을 빠르게 좌우로 쓸면 옆 탭으로 (2026-10-17 · `chat-list-swipe`). 행 위에서 쓸면
  // 행 제스처가(`onFling`), 행이 없는 곳(탭 줄 · 아래 빈 칸 · 빈 목록)은 아래 제스처가 판정한다.
  // 행 제스처가 먼저 잡히면 이쪽은 취소되므로 한 번 쓸어 두 칸 넘어가지 않는다.
  const switchFilter = (direction: TabFlingDirection) => {
    const order = props.filterChips.map((chip) => chip.filter);
    const next = adjacentFilter(order, props.filter, direction);
    if (next === null) return;
    closeOpenSwipeRow();
    props.onFilterChange(next);
  };
  // 탭이 바뀌면 행이 넘긴 방향에서 미끄러져 들어온다(`chats-tab-slide`).
  const listSlide = useTabListSlide(
    props.filterChips.map((chip) => chip.filter),
    props.filter,
  );
  // 행에 넘기는 동작 — 행마다 새 콜백을 만들면 `memo` 가 늘 깨진다. 한 벌만 넘기고 누르는 순간
  // 최신 것을 부른다(채팅방 말풍선 줄과 같은 방식 · `thread-row-memo`).
  const rowActionsRef = useRef<ChatListRowActions | null>(null);
  useEffect(() => {
    rowActionsRef.current = {
      open: (row) => props.onOpenConversation(row),
      preview: (row) => props.onPreview?.(row),
      togglePin: (rowKey) => props.onTogglePin?.(rowKey),
      leave: (row) => props.onLeave?.(row),
      fling: switchFilter,
    };
  });
  const rowActions = useMemo<ChatListRowActions>(
    () => ({
      open: (row) => rowActionsRef.current?.open(row),
      preview: (row) => rowActionsRef.current?.preview(row),
      togglePin: (rowKey) => rowActionsRef.current?.togglePin(rowKey),
      leave: (row) => rowActionsRef.current?.leave(row),
      fling: (direction) => rowActionsRef.current?.fling(direction),
    }),
    [],
  );

  const tabSwipe = Gesture.Pan()
    .activeOffsetX([-TAB_SWIPE_ACTIVE_OFFSET_X, TAB_SWIPE_ACTIVE_OFFSET_X])
    .failOffsetY([-12, 12])
    .onEnd((event) => {
      const direction = tabFlingDirection(event.translationX, event.velocityX, event.velocityY);
      if (direction !== null) runOnJS(switchFilter)(direction);
    })
    .withTestId('chat-list-tab-swipe');

  return (
    <SafeAreaView style={styles.root} edges={['top']}>
      <View style={styles.header}>
        {/* Michroma 는 한글 글리프가 없다 — 이 문자열이 ASCII('Chat')라서 쓸 수 있다.
            친구 탭의 'BINU' 워드마크와 같은 페이스·같은 크기(30)로 맞춰 두 탭이 같은
            디자인으로 읽히게 한다. */}
        <Text style={styles.wordmark}>Chat</Text>
        <View style={styles.actions}>
          {/* 내 모듈 상태 표시(누르는 버튼이 아니다).
              연결됐을 때만 라임 방패가 뜨고, 안 붙어 있으면 **자리째 사라진다**
              (2026-08-23 사용자 지시). 회색 방패로 자리를 지켜 두면 "모듈이 있다"
              로 잘못 읽히고, 이 방패가 곧 예전의 라임 [비밀채팅] 카드를 대신하는
              표식이라 꺼져 있을 때는 아무것도 말하지 않는 편이 맞다. */}
          {props.moduleBonded ? (
            <View
              accessible
              accessibilityRole="image"
              accessibilityLabel={t(MODULE_HEADER_LABEL.en, MODULE_HEADER_LABEL.ko)}
              testID="chats-module-shield"
              style={styles.action}
            >
              <UiIcon name="shield" size={24} color={redesignColors.lime} />
            </View>
          ) : null}
          <Pressable
            testID="chats-search"
            onPress={props.onOpenSearch}
            accessibilityRole="button"
            accessibilityLabel={t('Search', '검색')}
            style={styles.action}
          >
            <LucideIcon name="textSearch" size={24} color={MUTED} />
          </Pressable>
          <Pressable
            testID="chats-menu"
            onPress={props.onOpenMenu}
            accessibilityRole="button"
            accessibilityLabel={t('New chat', '새 대화')}
            style={styles.action}
          >
            {/* '새 대화' 는 말풍선+ 다(목업). 예전엔 연필(edit)이었는데, 목업이
                네 아이콘을 전부 다른 계열로 그려 놓아 그대로 따랐다. */}
            <LucideIcon name="messageCirclePlus" size={24} color={MUTED} />
          </Pressable>
          <Pressable
            testID="chats-settings"
            onPress={props.onOpenSettings}
            accessibilityRole="button"
            accessibilityLabel={t('Settings', '설정')}
            style={styles.action}
          >
            {/* 톱니 — 친구 탭 헤더의 설정과 같은 글리프다. 예전엔 더보기(⋯)라 두 탭의
                같은 동작이 서로 다른 모양이었다. */}
            <LucideIcon name="settings" size={24} color={MUTED} />
          </Pressable>
        </View>
      </View>

      <GestureDetector gesture={tabSwipe}>
        <View style={styles.listArea}>
          <FlatList
            data={props.rows}
            // ⚠️ `row.id` 는 행마다 유일하지 않다 — 일반 1:1 과 비밀 1:1 은 둘 다 상대
            // username 을 id 로 쓴다. bare id 를 키로 쓰면 같은 상대와 두 방이 있을 때
            // React 중복 키 경고(`.$bobb` — 로드맵 2026-08-07 §4 실측)가 나고 행 재사용이
            // 꼬인다. 행 키는 `종류:id` 복합키(rowKey)다.
            keyExtractor={(row) => row.rowKey}
            // 스와이프로 열어 둔 행은 스크롤을 시작하면 닫는다.
            onScrollBeginDrag={closeOpenSwipeRow}
            // 행 아래 빈 영역 — 탭하면 열린 액션 버튼을 닫는다(목업). 행이 화면보다 적을 때
            // 남는 자리를 채우도록 contentContainer 를 늘리고 이 칸이 나머지를 먹는다.
            ListFooterComponent={
              props.rows.length > 0 ? (
                <Pressable
                  testID="chats-list-blank"
                  onPress={closeOpenSwipeRow}
                  accessible={false}
                  style={styles.listBlank}
                />
              ) : null
            }
            ListFooterComponentStyle={props.rows.length > 0 ? styles.listBlank : undefined}
            // 히어로는 남은 높이를 다 먹고 그 안에서 가운데 선다 — 그러려면 스크롤
            // 컨테이너까지 늘어나야 해서 `flexGrow` 를 **행이 없을 때만** 켠다(목록이
            // 차 있으면 넘쳐서 의미가 없다). paddingBottom 96 은 켜진 채로 둔다: 떠 있는
            // 탭바를 뺀 영역 기준으로 가운데가 잡혀야 목업과 같은 자리에 선다.
            contentContainerStyle={[
              styles.listContent,
              // 빈 목록은 히어로가, 행이 있을 땐 아래 빈 칸(ListFooterComponent)이 남은
              // 높이를 먹어야 해서 둘 다 늘린다.
              styles.listContentFill,
            ]}
            refreshControl={
              props.onRefresh ? (
                <RefreshControl
                  refreshing={!!props.refreshing}
                  onRefresh={props.onRefresh}
                  tintColor={redesignColors.onDarkSecondary}
                />
              ) : undefined
            }
            ListEmptyComponent={
              <TabSlideIn offset={listSlide} style={styles.slideFill}>
                <ChatsListHero
                  rows={props.rows}
                  loading={props.loading}
                  isError={props.isError}
                  offline={props.offline}
                  onRetry={props.onRetry}
                  onStartConversation={props.onOpenMenu}
                />
              </TabSlideIn>
            }
            ListHeaderComponent={
              <View>
                {props.listHeader}
                <ChatsFilterTabs
                  chips={props.filterChips}
                  filter={props.filter}
                  {...(props.unreadByFilter ? { unreadByFilter: props.unreadByFilter } : {})}
                  onFilterChange={props.onFilterChange}
                />

                {/* 받은 친구 요청은 예전엔 여기 "메시지 요청 N건" 카드였다 — 2026-10-22 부터
                    탭 셸의 Contact Request 모달(`ContactRequestPrompt`)이 맡는다. */}
                {props.offline ? (
                  <View testID="offline-banner" style={styles.offlineBanner}>
                    <Text style={styles.offlineBannerText}>
                      {t(OFFLINE_BANNER_TEXT.en, OFFLINE_BANNER_TEXT.ko)}
                    </Text>
                  </View>
                ) : null}
              </View>
            }
            renderItem={({ item }) => (
              // 메시지가 올 때마다 목록이 새로 계산돼도, 보이는 값이 같은 행은 다시 그리지 않는다
              // (2026-10-22 · 안드로이드 체감 속도 — 행마다 스와이프 제스처가 붙어 있어 무겁다).
              <ChatListItem
                item={item}
                unread={rowUnreadCount(item, localUnread)}
                online={online?.has(item.id) ?? false}
                // peerUsername 우선, 없으면 표시 제목(1:1 은 상대 닉네임)으로 폴백.
                avatarUri={
                  !item.isGroup && !item.isSecretGroup
                    ? (props.resolveAvatarUri?.(item.peerUsername ?? item.title) ?? null)
                    : null
                }
                pinned={props.pinnedIds?.[item.rowKey] !== undefined}
                locked={props.lockedIds?.[item.id] === true}
                listSlide={listSlide}
                actions={rowActions}
              />
            )}
          />
        </View>
      </GestureDetector>
    </SafeAreaView>
  );
}

/** 행의 동작 한 벌 — 화면이 한 번 만들어 모든 행에 같은 것을 넘긴다. */
interface ChatListRowActions {
  open: (row: ChatRow) => void;
  preview: (row: ChatRow) => void;
  togglePin: (rowKey: string) => void;
  leave: (row: ChatRow) => void;
  fling: (direction: TabFlingDirection) => void;
}

interface ChatListItemProps {
  item: ChatRow;
  unread: number;
  online: boolean;
  avatarUri: string | null;
  pinned: boolean;
  locked: boolean;
  listSlide: ReturnType<typeof useTabListSlide>;
  actions: ChatListRowActions;
}

/** 목록 한 행. 보이는 값이 같으면 다시 그리지 않는다(`sameThreadRowProps` · `item` 은 내용으로). */
const ChatListItem = memo(function ChatListItem({
  item,
  unread,
  online,
  avatarUri,
  pinned,
  locked,
  listSlide,
  actions,
}: ChatListItemProps) {
  return (
    <TabSlideIn offset={listSlide}>
      <SwipeableChatRow
        pinned={pinned}
        onTogglePin={() => actions.togglePin(item.rowKey)}
        onLeave={() => actions.leave(item)}
        onFling={actions.fling}
        gestureTestId={`chat-row-swipe-${item.rowKey}`}
      >
        <ChatListRow
          row={item}
          unread={unread}
          online={online}
          avatarUri={avatarUri}
          pinned={pinned}
          locked={locked}
          onPress={() => actions.open(item)}
          onLongPress={() => actions.preview(item)}
        />
      </SwipeableChatRow>
    </TabSlideIn>
  );
}, sameThreadRowProps);

/**
 * 2026-08 리디자인 목업(채팅 목록) 적용. 색·글꼴은 `@/theme/redesign` 토큰에서 오고,
 * 기하는 목업 PNG 실측이다 — 캡처 폭 546px 기준 1pt = 1.367px 로 환산했다.
 *
 * 목업과 **일부러 다르게** 둔 것:
 *   - 헤더 방패는 모듈이 붙었을 때만 라임이다(목업은 항상 라임 — 위 주석 참조).
 *   - 탭 배지·안읽음 배지는 0 이면 안 그린다(목업의 `99+` 는 플레이스홀더).
 *   - 요청 카드·오프라인/모듈-오프 배너·비밀채팅 진입은 목업에 없다. 조건부로만 뜨는
 *     기능이고 플레이스홀더 목업에는 나올 자리가 없었다 — 지우면 기능이 사라진다.
 */
const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: redesignColors.background },
  // 탭 넘기기 제스처가 붙는 자리 — 헤더 아래 목록 영역을 그대로 채운다.
  listArea: { flex: 1 },
  // 빈 화면 히어로는 남은 높이를 다 먹고 가운데 선다 — 감싼 쪽도 늘어나야 한다.
  slideFill: { flexGrow: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingLeft: GUTTER,
    // ⚠️ 오른쪽만 16 이다. 아이콘 상자가 44(iOS 최소 터치 타깃)라 글리프는 상자 안에서
    // 10pt 안쪽에 서는데, 여기에 GUTTER(20)까지 주면 톱니가 목업(오른쪽에서 25.6pt)보다
    // 4pt 더 안으로 들어온다. 상자를 줄이는 대신 여백에서 그만큼 돌려준다.
    paddingRight: 16,
    paddingTop: 2,
    paddingBottom: 14,
  },
  // Michroma. 30 = 친구 탭 워드마크와 같은 값이자 목업 실측("Chat" 잉크 높이 23.4pt).
  wordmark: {
    color: redesignColors.lime,
    fontSize: 30,
    fontFamily: fontFamily.display,
    letterSpacing: 1,
  },
  actions: { flexDirection: 'row', alignItems: 'center', gap: 0 },
  // 44 = iOS 최소 터치 타깃. 목업의 글리프 중심 간격은 40 이라 4pt 넓지만, 상자를
  // 40 으로 줄이면 네 개 다 터치 타깃 미달이 된다.
  action: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  listContent: { paddingBottom: 96 },
  listContentFill: { flexGrow: 1 },
  // 행 아래 남는 자리 전체 — 탭하면 열린 스와이프 행이 닫힌다.
  listBlank: { flexGrow: 1, minHeight: 80 },
  // 오프라인 배너는 모듈-오프(빨강)와 색을 달리한다 — 경고가 아니라 상태 안내라,
  // 같은 빨강으로 겹쳐 두면 무엇이 문제인지 구분이 안 된다.
  offlineBanner: {
    marginHorizontal: GUTTER,
    marginBottom: 8,
    borderRadius: redesignRadius.sm,
    backgroundColor: redesignColors.surface,
    paddingVertical: 12,
    paddingHorizontal: 16,
  },
  offlineBannerText: {
    color: redesignColors.onDarkSecondary,
    fontSize: 13,
    fontFamily: fontFamily.medium,
  },
});
