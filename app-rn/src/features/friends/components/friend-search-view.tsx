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

import type { FriendSummary } from '@/api/schemas/friends';
import { LucideIcon } from '@/components/icons/lucide-icon';
import { ListHero, HERO_MARK, HERO_TITLE } from '@/components/list-hero';
import { UiIcon } from '@/components/icons/ui-icons';
import { deriveListState, LIST_STATE } from '@/lib/list-state';
import { fontFamily } from '@/theme';
import { redesignColors } from '@/theme/redesign';

import { useT } from '@/features/i18n/language-store';
import { OnboardingPixelMark } from '@/features/onboarding/components/onboarding-pixel-mark';

import { FriendRow, GUTTER } from './friend-row';
import { dsColor } from '@/theme/design-system';

/**
 * 친구 검색 화면 — 스펙 Section A "search Icon 선택 시 **친구 검색 화면으로 이동**"
 * + 스펙 `친구 검색 - 최근 검색 기록`.
 *
 * 예전에는 친구 탭 헤더의 돋보기가 목록 안에 입력칸을 펼치는 **토글**이었다. 그래서
 * 검색이 켜지면 같은 화면 안에서 즐겨찾기 묶음·요청 묶음이 사라지고 목록이 결과로
 * 바뀌는, 한 화면이 두 모드를 겸하는 구조였다. 스펙이 이걸 별도 화면으로 떼어내라고
 * 해서 그 모드 분기를 통째로 여기로 옮겼다 — 친구 탭에는 이제 검색 상태가 없다.
 *
 * 헤더 왼쪽의 ‹ 는 채팅 검색(chat-search-view)과 **같은 모양·크기·자리**다. 목업의
 * 검색창은 좌우 여백까지 꽉 차 있어 처음엔 버튼을 두지 않았는데(2026-08-20), 제스처만
 * 으로는 나가는 길이 안 보인다는 요청으로 두 검색 화면을 맞췄다(2026-09-25).
 *
 * 검색 자체는 **서버가 한다**(`GET /friends?query=`). 서버 매처는 username·nickname·
 * handle 을 대소문자 무시 부분일치로 훑는다. 클라이언트에서 한 번 더 거르지 않는
 * 이유: 서버가 handle 까지 보는데 클라이언트 필터는 그걸 모르면 서버가 찾아 준 사람을
 * 화면이 도로 지운다.
 *
 * 결과 행·기록 행은 친구 목록과 **같은 컴포넌트**({@link FriendRow})다 — 같은 사람이
 * 세 화면에서 다르게 보이지 않는다.
 */

export interface FriendSearchViewProps {
  query: string;
  results: FriendSummary[];
  /**
   * 최근 검색 기록. 검색어가 **없을 때** 그 자리에 뜬다(스펙: "검색어가 없는 상태에서
   * 최근 검색 기록 표시"). 0번이 가장 최근이고, 개수 상한(20)은 훅이 이미 지켜서 넘긴다.
   */
  recent?: FriendSummary[];
  /** 검색어를 고친 직후, 아직 그 검색어로 서버에 물어보기 전이면 true. */
  loading?: boolean;
  /**
   * 서로 추가한 친구의 username(소문자) — 이 사람들만 접속 배지를 그린다(2026-10-27, 친구 탭과
   * 같은 규칙). 안 넘기면 예전처럼 모든 줄에 그린다.
   */
  mutualUsernames?: ReadonlySet<string>;
  isError?: boolean;
  onQueryChange: (query: string) => void;
  onBack: () => void;
  onOpenFriend: (friendId: string) => void;
  /** 스펙: "Remove All 선택 시 전체 검색 기록 삭제". 없으면 그 버튼을 안 그린다. */
  onClearRecent?: () => void;
  onRetry?: () => void;
}

export function FriendSearchView(props: FriendSearchViewProps) {
  const t = useT();
  const searching = props.query.trim().length > 0;
  const recent = props.recent ?? [];
  const listState = deriveListState({
    isLoading: !!props.loading,
    isError: !!props.isError,
    count: props.results.length,
  });
  // 스펙: "검색어가 없는 상태에서 최근 검색 기록 표시". 기록이 비어 있으면 그 자리는
  // 안내 히어로가 대신 받는다(목업에 그 경우가 없어서 예전 idle 화면을 유지한다).
  const showRecent = !searching && recent.length > 0;
  // 검색어를 안 넣었으면 "결과가 0" 이 아니라 **아직 안 물어본 것**이다. 그 둘을 같은
  // 화면으로 그리면 화면을 열자마자 "찾는 사람이 없다"고 말하게 된다.
  // 히어로는 남은 높이를 다 먹고 가운데 서지만, 기록 목록은 위에서부터 쌓인다.
  const showHero = !showRecent && (!searching || listState !== LIST_STATE.ready);
  // 한쪽으로 추가한 사람은 접속 상태를 몰라 배지 자리를 비운다 — 친구 탭(`friends-view`)과 같다.
  const showPresence = (friend: FriendSummary) =>
    props.mutualUsernames === undefined || props.mutualUsernames.has(friend.username.toLowerCase());

  return (
    <SafeAreaView style={styles.root} edges={['top']}>
      <View style={styles.header}>
        <Pressable
          testID="friend-search-back"
          onPress={props.onBack}
          accessibilityRole="button"
          accessibilityLabel={t('Back', '뒤로')}
          hitSlop={8}
          style={styles.back}
        >
          <UiIcon name="chevronLeft" size={24} color={redesignColors.onDarkPrimary} />
        </Pressable>
        <View style={styles.field}>
          <UiIcon name="search" size={20} color={dsColor.neutral.n400} />
          <TextInput
            testID="friend-search-input"
            value={props.query}
            onChangeText={props.onQueryChange}
            // 목업 문구 그대로. 이 화면의 다른 영어 카피(Recent Searches / Remove All)와
            // 같은 축이다.
            placeholder={t('Search contacts', '연락처 검색')}
            placeholderTextColor={dsColor.neutral.n400}
            autoCapitalize="none"
            autoCorrect={false}
            // 스펙: "검색 화면 진입 시 Search Input 자동 포커스, Keyboard 자동 노출".
            autoFocus
            returnKeyType="search"
            style={styles.input}
          />
          {searching ? (
            <Pressable
              testID="friend-search-clear"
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

      {/* 들어오자마자 키보드가 올라오므로(자동 포커스) 본문을 키보드 위 영역으로 줄인다 —
          안 그러면 빈 화면 히어로가 화면 전체 기준 가운데에 서서 절반이 키보드 뒤로 숨는다.
          Figma(2191:7674)도 키보드 위 영역의 가운데에 그려 놓았다. 채팅 검색과 같은 처리다. */}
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
              {recent.map((friend) => (
                <FriendRow
                  key={friend.user_id}
                  friend={friend}
                  onPress={() => props.onOpenFriend(friend.user_id)}
                  showPresence={showPresence(friend)}
                />
              ))}
            </>
          ) : !searching ? (
            <ListHero
              testID="friend-search-idle"
              // 2026-11-02 Figma 빈 화면(2191:7674): 최근 검색이 없을 때의 문구 · 마크 82.5×86.9.
              mark={<OnboardingPixelMark width={83} height={87} color={HERO_MARK} />}
              title="No Recent Searches"
              body={t(
                'Your recent searches will appear here',
                '최근 검색한 연락처가 여기에 표시돼요',
              )}
            />
          ) : listState === LIST_STATE.loading ? (
            <ListHero
              testID="friend-search-loading"
              mark={<OnboardingPixelMark width={83} height={87} color={HERO_MARK} />}
              title="Searching..."
              body={t('Please wait a moment', '잠시만 기다려 주세요')}
            />
          ) : listState === LIST_STATE.error ? (
            <ListHero
              testID="friend-search-error"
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
          ) : listState === LIST_STATE.empty ? (
            <ListHero
              testID="friend-search-empty"
              title="No Contacts Found"
              body={t('No contact matches your search.', '검색과 일치하는 연락처가 없어요.')}
            />
          ) : (
            <>
              <Text style={styles.sectionLabel}>Results {props.results.length}</Text>
              {props.results.map((friend) => (
                <FriendRow
                  key={friend.user_id}
                  friend={friend}
                  onPress={() => props.onOpenFriend(friend.user_id)}
                  showPresence={showPresence(friend)}
                  // 스펙: "검색어와 일치하는 텍스트 Highlight 처리". 결과 행에만 넘긴다 —
                  // 최근 검색 기록은 검색어가 없는 상태에서 뜨므로 칠할 것이 없다.
                  highlight={props.query}
                />
              ))}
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
  // 2026-11-02 Figma 친구 검색(2191:5184): 왼쪽 12 · 오른쪽 20(GUTTER) · 위아래 8 · 간격 8.
  // ‹ 상자 36. 검색창 오른쪽 끝이 아래 친구 행과 맞는다.
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingLeft: 12,
    paddingRight: GUTTER,
    paddingVertical: 8,
  },
  back: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  field: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    // Figma: 이 화면 검색창은 Neutral 700(디자인 시스템 search_bar 의 600 이 아니다).
    backgroundColor: dsColor.neutral.n700,
    borderRadius: 8,
    paddingHorizontal: 12,
    // 45 = Figma(위아래 10 + 18pt 줄높이 25). 안드로이드 TextInput 은 자체 패딩이
    // 있어 상자가 커지므로 높이를 고정해서 두 플랫폼의 검색줄을 같은 크기로 맞춘다.
    height: 45,
  },
  input: {
    flex: 1,
    color: redesignColors.onDarkPrimary,
    fontFamily: fontFamily.regular,
    fontSize: 18, // Figma Title R 18
    // 세로 가운데 정렬을 안드로이드에서도 맞춘다(기본 패딩 제거).
    paddingVertical: 0,
  },
  // paddingBottom 은 떠 있는 탭바가 아니라 키보드를 피하는 값이다 — 이 화면은
  // 탭 밖의 스택이라 탭바가 없다.
  body: { paddingBottom: 24 },
  bodyFill: { flexGrow: 1 },

  // 친구 탭의 `Contacts N · A–Z` 행과 같은 틀이다 — 목업에서 두 줄의 자리·크기·
  // 색 대비가 같다(왼쪽 흰 굵은 제목, 오른쪽 회색 보조 동작).
  sectionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: GUTTER,
    // Figma: 높이 54 줄, 바로 아래 첫 친구 행(78).
    height: 54,
  },
  // Figma: `Recent Searches` Medium 18 흰색 · `Remove All` Regular 16 Neutral 400.
  sectionTitle: {
    color: redesignColors.onDarkPrimary,
    fontSize: 18,
    fontFamily: fontFamily.medium,
  },
  sectionAction: {
    color: dsColor.neutral.n400,
    fontSize: 16,
    fontFamily: fontFamily.regular,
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
