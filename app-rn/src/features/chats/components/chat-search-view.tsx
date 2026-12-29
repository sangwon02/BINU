import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { LucideIcon } from '@/components/icons/lucide-icon';
import { UiIcon } from '@/components/icons/ui-icons';
import { HERO_MARK, HERO_TITLE, ListHero } from '@/components/list-hero';
import { ChatListRow, GUTTER } from '@/features/chats/components/chat-list-row';
import type { ChatSearchRow } from '@/features/chats/use-chat-search';
import { FriendRow } from '@/features/friends/components/friend-row';
import type { FriendSummary } from '@/api/schemas/friends';
import { useT } from '@/features/i18n/language-store';
import { OnboardingPixelMark } from '@/features/onboarding/components/onboarding-pixel-mark';
import { fontFamily } from '@/theme';
import { redesignColors } from '@/theme/redesign';
import { dsColor } from '@/theme/design-system';

/**
 * 채팅 검색 화면 — 2026-08 목업 `채팅 검색 - 최근 검색 기록`.
 *
 * 스펙이 정한 것:
 *   - 채팅 목록 헤더의 text-search 아이콘 → 이 화면(라우팅은 목록 화면이 한다).
 *   - 진입하면 입력칸에 **자동 포커스**, 키보드도 같이 뜬다(`autoFocus`).
 *   - **검색어가 없는 동안** 최근 검색 기록을 그 자리에 보여준다.
 *   - 기록은 최근 순 · 최대 20개 · 중복 없음 · [Remove All] 로 전부 삭제.
 *     (이 네 줄은 저장 계층 `recent-chat-searches` 가 지킨다.)
 *
 * 기록 행은 채팅 목록과 **같은 컴포넌트**({@link ChatListRow})다 — 목업이 기록을
 * 목록 행 그대로(아바타 · 날짜 · 미리보기 · 안읽음 배지) 그려 놓았고, 같은 방이 두
 * 화면에서 다르게 보이면 안 된다. 친구 결과 행이 {@link FriendRow} 인 것도 같은 이유다.
 *
 * ⚠️ 친구 검색 화면과 달리 **뒤로가기 ‹ 가 있다.** 목업의 검색창이 왼쪽에 그만큼
 * 자리를 비워 놓았다(친구 검색은 좌우 꽉 찬 검색창이라 자리가 없어서 뺐다).
 *
 * ⚠️ 본문을 `KeyboardAvoidingView` 로 감싼다. 이 화면은 들어오자마자 키보드가 올라오는데
 * (스펙: 자동 포커스), 그 상태에서 히어로가 **화면 전체** 기준으로 가운데 서면 절반이
 * 키보드 뒤로 들어간다. 목업의 두 빈 화면은 키보드 위 영역의 가운데에 서 있다.
 */

export interface ChatSearchViewProps {
  query: string;
  friendResults: FriendSummary[];
  messageResults: ChatSearchRow[];
  /** 검색어가 없을 때 뜨는 최근 검색 기록. 0번이 가장 최근. */
  recent: ChatSearchRow[];
  loading?: boolean;
  isError?: boolean;
  onQueryChange: (query: string) => void;
  onBack: () => void;
  onOpenChat: (row: ChatSearchRow) => void;
  onOpenFriend: (friendId: string) => void;
  /** 스펙: "Remove All 선택 시 전체 검색 기록 삭제". 없으면 그 버튼을 안 그린다. */
  onClearRecent?: () => void;
  onRetry?: () => void;
}

export function ChatSearchView(props: ChatSearchViewProps) {
  const t = useT();
  const searching = props.query.trim().length > 0;
  const showRecent = !searching && props.recent.length > 0;
  const hasResults = props.friendResults.length > 0 || props.messageResults.length > 0;
  // 검색어를 안 넣었으면 "결과가 0" 이 아니라 **아직 안 물어본 것**이다. 그 둘을 같은
  // 화면으로 그리면 화면을 열자마자 "찾는 게 없다"고 말하게 된다.
  const showHero = !showRecent && (!searching || !hasResults);

  return (
    <SafeAreaView style={styles.root} edges={['top']}>
      <View style={styles.header}>
        <Pressable
          testID="chat-search-back"
          onPress={props.onBack}
          accessibilityRole="button"
          accessibilityLabel={t('Back', '뒤로')}
          hitSlop={8}
          style={styles.back}
        >
          <UiIcon name="chevronLeft" size={24} color={redesignColors.onDarkPrimary} />
        </Pressable>
        <View style={styles.field}>
          <UiIcon name="search" size={20} color={redesignColors.onDarkPlaceholder} />
          <TextInput
            testID="chat-search-input"
            value={props.query}
            onChangeText={props.onQueryChange}
            // 목업 문구 그대로. 이 화면의 다른 영어 카피(Recent Searches / Remove All)와
            // 같은 축이다.
            placeholder={t('Search Chats', '채팅 검색')}
            placeholderTextColor={redesignColors.onDarkPlaceholder}
            autoCapitalize="none"
            autoCorrect={false}
            // 스펙: "검색 화면 진입 시 Search Input 자동 포커스, Keyboard 자동 노출".
            autoFocus
            returnKeyType="search"
            style={styles.input}
          />
          {searching ? (
            <Pressable
              testID="chat-search-clear"
              onPress={() => props.onQueryChange('')}
              accessibilityRole="button"
              accessibilityLabel={t('Clear search', '검색어 지우기')}
              hitSlop={8}
            >
              <UiIcon name="x" size={18} color={redesignColors.onDarkSecondary} />
            </Pressable>
          ) : null}
        </View>
      </View>

      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={styles.fill}
      >
        <ScrollView
          contentContainerStyle={[styles.body, showHero ? styles.bodyFill : null]}
          keyboardShouldPersistTaps="handled"
        >
          {showRecent ? (
            <>
              <View testID="recent-searches" style={styles.sectionRow}>
                <Text style={styles.sectionTitle}>{t('Recent Searches', '최근 검색')}</Text>
                {props.onClearRecent ? (
                  <Pressable
                    testID="recent-searches-clear"
                    onPress={props.onClearRecent}
                    accessibilityRole="button"
                    hitSlop={8}
                  >
                    <Text style={styles.sectionAction}>{t('Remove All', '모두 지우기')}</Text>
                  </Pressable>
                ) : null}
              </View>
              {props.recent.map((entry) => (
                <ChatListRow
                  key={entry.row.rowKey}
                  row={entry.row}
                  unread={entry.unread}
                  online={entry.online}
                  avatarUri={entry.avatarUri}
                  onPress={() => props.onOpenChat(entry)}
                />
              ))}
            </>
          ) : !searching ? (
            <ListHero
              testID="chat-search-idle"
              mark={<OnboardingPixelMark width={76} height={80} color={HERO_MARK} />}
              title="No Recent Searches"
              body={t('Your recent searches will appear here', '최근 검색어가 여기에 표시돼요')}
            />
          ) : props.loading && !hasResults ? (
            <ListHero
              testID="chat-search-loading"
              mark={<OnboardingPixelMark width={76} height={80} color={HERO_MARK} />}
              title="Searching..."
              body={t('Please wait a moment', '잠시만 기다려 주세요')}
            />
          ) : props.isError && !hasResults ? (
            <ListHero
              testID="chat-search-error"
              mark={
                <LucideIcon name="alertTriangle" size={64} color={HERO_TITLE} strokeWidth={2} />
              }
              title="Connection Error"
              body={t(
                'Check your connection and try again',
                '연결 상태를 확인하고 다시 시도해 주세요',
              )}
              ctaLabel={t('Try Again', '다시 시도')}
              ctaTestID="list-retry"
              onCta={props.onRetry}
            />
          ) : !hasResults ? (
            <ListHero
              testID="chat-search-empty"
              // 목업은 무결과에도 마크를 그린다 — 친구 검색(마크 없음)과 다른 점이다.
              mark={<OnboardingPixelMark width={76} height={80} color={HERO_MARK} />}
              title="No results"
              body={t('Try a different search term', '다른 검색어로 찾아보세요')}
            />
          ) : (
            <>
              {props.friendResults.length > 0 ? (
                <>
                  <Text style={styles.sectionLabel}>
                    {t('Contacts', '연락처')} {props.friendResults.length}
                  </Text>
                  {props.friendResults.map((friend) => (
                    <FriendRow
                      key={friend.user_id}
                      friend={friend}
                      onPress={() => props.onOpenFriend(friend.user_id)}
                      // 친구 검색 화면과 같은 규칙 — 일치 조각만 라임으로 칠한다.
                      highlight={props.query}
                    />
                  ))}
                </>
              ) : null}
              {props.messageResults.length > 0 ? (
                <>
                  <Text style={styles.sectionLabel}>
                    {t('Chats', '채팅')} {props.messageResults.length}
                  </Text>
                  {props.messageResults.map((entry) => (
                    <ChatListRow
                      key={entry.row.rowKey}
                      row={entry.row}
                      unread={entry.unread}
                      online={entry.online}
                      avatarUri={entry.avatarUri}
                      // 마지막 메시지 대신 **찾은 대목**을 보여주고, 그 안에서 일치
                      // 조각을 라임으로 칠한다(스펙: 일치 텍스트 Highlight).
                      preview={entry.preview}
                      highlight={props.query}
                      onPress={() => props.onOpenChat(entry)}
                    />
                  ))}
                </>
              ) : null}
            </>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: redesignColors.background },
  fill: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingLeft: 8,
    paddingRight: GUTTER,
    paddingBottom: 10,
  },
  back: { width: 36, height: 44, alignItems: 'center', justifyContent: 'center' },
  field: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: dsColor.neutral.n600, // 디자인 시스템 input/search_bar
    borderRadius: 8,
    paddingHorizontal: 12,
    // 44 = 친구 검색 화면과 같은 값. 안드로이드 TextInput 은 자체 패딩이 있어 상자가
    // 커지므로 높이를 고정해 두 플랫폼·두 검색 화면의 검색줄을 같은 크기로 맞춘다.
    height: 44,
  },
  input: {
    flex: 1,
    color: redesignColors.onDarkPrimary,
    fontFamily: fontFamily.regular,
    fontSize: 17,
    // 세로 가운데 정렬을 안드로이드에서도 맞춘다(기본 패딩 제거).
    paddingVertical: 0,
  },
  // paddingBottom 은 떠 있는 탭바가 아니라 키보드를 피하는 값이다 — 이 화면은
  // 탭 밖의 스택이라 탭바가 없다.
  body: { paddingBottom: 24 },
  bodyFill: { flexGrow: 1 },

  // 친구 검색 화면의 `Recent Searches · Remove All` 줄과 **같은 틀**이다.
  sectionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: GUTTER,
    paddingTop: 6,
    paddingBottom: 12,
  },
  sectionTitle: {
    color: redesignColors.onDarkPrimary,
    fontSize: 19,
    fontFamily: fontFamily.bold,
  },
  sectionAction: {
    color: redesignColors.onDarkSecondary,
    fontSize: 16,
    fontFamily: fontFamily.semibold,
  },
  sectionLabel: {
    color: redesignColors.onDarkSecondary,
    fontSize: 12,
    fontFamily: fontFamily.semibold,
    paddingHorizontal: GUTTER,
    paddingTop: 10,
    paddingBottom: 4,
  },
});
