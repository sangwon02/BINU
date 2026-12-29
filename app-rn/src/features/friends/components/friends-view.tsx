import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import type { FriendSummary } from '@/api/schemas/friends';
import { LucideIcon } from '@/components/icons/lucide-icon';
import { ListHero, HERO_MARK, HERO_TITLE } from '@/components/list-hero';
import { deriveListState, LIST_STATE } from '@/lib/list-state';
import { fontFamily } from '@/theme';
import { dsColor } from '@/theme/design-system';
import { redesignColors } from '@/theme/redesign';

import { useT } from '@/features/i18n/language-store';
import { OnboardingPixelMark } from '@/features/onboarding/components/onboarding-pixel-mark';

import type { FriendGroupSection } from '../friend-groups-model';
import { partitionFriends, type FriendSortMode } from '../friends-model';

import { FriendGroupsSection } from './friend-groups-section';
import { FriendRow, GUTTER, PersonRow } from './friend-row';

/**
 * FriendsScreen — 2026-08 리디자인 목업 + 친구 목록 스펙(Section A~E) 적용본.
 *
 * 목업 대비 의도적으로 다른 점 두 가지 —
 * 1. 헤더 워드마크는 `BINU` 를 Michroma(`fontFamily.display`)로 찍는다. 이 앱에
 *    BINU 레터링 자산(SVG/PNG/폰트)이 없어서 그린 게 아니라 **글자**다.
 * 2. 목업의 큰 픽셀 B 는 `OnboardingPixelMark` 를 재사용한다(= 온보딩·로그인과
 *    같은 경로 데이터). 색은 넘기지 않으면 `#232321` 이라 검정 위에서 안 보인다.
 *
 * ⚠️ 색은 전부 `redesignColors` 다. 예전 이 화면이 쓰던 `palette.binuLime`(#D6FE51)은
 * 리디자인 라임(#D8F859)과 **다른 색**이라 섞으면 헤더와 목록의 라임이 갈린다.
 *
 * ── 스펙이 이 화면에 요구하는 것 ─────────────────────────────────────────────
 * - Section A: 헤더 3버튼이 **전부 다른 화면으로 이동**한다. 돋보기도 예외가 아니라
 *   `/friend-search` 로 간다 — 예전처럼 목록 안에 입력칸을 펼치는 토글이 아니다.
 *   그래서 이 화면에는 검색 상태(`query`/`searching`)가 **아예 없다.**
 * - Section B: 내 카드는 친구 행과 **같은 컴포넌트**({@link PersonRow})다.
 * - Section C: 카운트는 `Contacts {count}`(목업 기준 — 프롭 주석 참고), 정렬은 A–Z · Recent.
 * - Section D: 목록 행의 표시 규칙은 {@link FriendRow} 가 들고 있다.
 *
 * ── 목록이 비었을 때의 세 얼굴 ─────────────────────────────────────────────
 * 로딩 / 에러 / 친구 0명은 **같은 히어로 틀**({@link ListHero})을 쓴다: 마크 →
 * 제목(Michroma) → 안내 한 줄 → (있으면) 라임 CTA. 재시도 버튼의 `list-retry` testID 는
 * 예전 공용 `ListStatus` 에서 그대로 물려받아서 기존 계약을 깨지 않는다.
 * (검색 무결과는 이제 이 화면이 아니라 `/friend-search` 가 그린다.)
 */

export interface FriendsViewProps {
  nickname: string;
  /** 내 프로필 사진 URL (GET /me) — 내 카드 아바타. **이미 절대 URL 로 푼 값**이다. */
  myImageUri?: string | null;
  /** 내 @핸들. `@` 없이 넘긴다 — 붙이는 건 행 컴포넌트 몫이다. */
  handle?: string | null;
  /** 내 상태메시지(GET /me 의 bio). 없으면 그 줄을 아예 안 그린다. */
  bio?: string | null;
  friends: FriendSummary[];
  /** 내가 만든 친구 그룹 — 만든 순서가 아니라 내가 정한 순서다. 없으면 만들기 줄만 그린다. */
  groupSections?: readonly FriendGroupSection[];
  /** 그룹 관리 화면. 주지 않으면 그룹 묶음을 그리지 않는다. */
  onManageGroups?: () => void;
  /** 그룹 줄의 연필 — 그 그룹의 멤버 편집 화면을 연다. */
  onEditGroup?: (groupId: string) => void;
  /**
   * 서로 추가한 친구의 username(소문자, 2026-10-27). 넘기면 여기 없는 줄(한쪽으로 추가한 사람)은
   * 접속 배지를 안 그린다 — 그 사람의 접속 상태는 모르는데 회색 배지는 "오프라인" 으로 읽힌다.
   * 안 넘기면 예전처럼 모든 줄에 배지를 그린다.
   */
  mutualUsernames?: ReadonlySet<string>;
  /**
   * 친구 탭 배지 수 — 헤더 요청 아이콘의 라임 배지(2026-10-22). 0 이면 배지가 없다.
   * 받은 요청 + 아직 안 본 나를 추가한 사람(2026-10-27). 요청 목록 자체는 `/friend-requests` 가 그린다.
   */
  requestCount: number;
  /** 목록 정렬 축 — 목업의 `A–Z · Recent`. */
  sortMode: FriendSortMode;
  onSortModeChange: (mode: FriendSortMode) => void;
  onOpenFriend: (friendId: string) => void;
  /** 스펙 §A — 돋보기는 친구 검색 **화면**으로 간다. */
  onOpenSearch: () => void;
  onOpenAddFriend: () => void;
  onOpenSettings: () => void;
  /** 헤더 요청 아이콘 — 친구 요청 모아보기 화면. */
  onOpenRequests: () => void;
  /** 본인 카드 탭 — 스펙 §4.3 "본인 아바타가 보이는 모든 곳" 원칙. */
  onOpenMyProfile: () => void;
  /** Friends-query flags (loading / error / pull-to-refresh). */
  loading?: boolean;
  isError?: boolean;
  refreshing?: boolean;
  onRefresh?: () => void;
  onRetry?: () => void;
}

export function FriendsView(props: FriendsViewProps) {
  const t = useT();
  const { favorites, others } = partitionFriends(props.friends);
  const showPresence = (friend: FriendSummary) =>
    props.mutualUsernames === undefined || props.mutualUsernames.has(friend.username.toLowerCase());
  // ⚠️ 판정 기준은 `others.length` 가 아니라 **전체 친구 수**다. 즐겨찾기는 위쪽
  // 묶음으로 따로 빠지기 때문에, `others` 로 세면 친구가 전부 즐겨찾기일 때
  // 그 사람들을 멀쩡히 그려 놓고 바로 아래에 "No Contacts Yet" 을 같이 띄운다.
  const listState = deriveListState({
    isLoading: !!props.loading,
    isError: !!props.isError,
    count: props.friends.length,
  });
  // 히어로는 화면에 남은 높이를 다 먹고 그 안에서 가운데 선다 — 목업의 로딩·에러
  // 시트가 마크를 화면 중앙에 놓았다. 그러려면 ScrollView 의 contentContainer 까지
  // 늘어나야 해서 flexGrow 를 이때만 켠다(목록이 차 있으면 넘쳐서 의미가 없다).
  const showHero = listState !== LIST_STATE.ready;

  return (
    <SafeAreaView style={styles.root} edges={['top']}>
      <View style={styles.header}>
        <Text style={styles.wordmark}>BINU</Text>
        <View style={styles.actions}>
          {/* 친구 요청 모아보기(2026-10-22). 받은 요청이 있으면 라임 숫자 배지 — 하단 탭
              바의 친구 탭 배지와 같은 수 · 같은 모양이다. */}
          <Pressable
            testID="friends-requests"
            onPress={props.onOpenRequests}
            accessibilityRole="button"
            accessibilityLabel={
              props.requestCount > 0
                ? t(`Friend requests: ${props.requestCount}`, `친구 요청 ${props.requestCount}건`)
                : t('Friend requests', '친구 요청')
            }
            style={styles.action}
            hitSlop={{ left: 4, right: 4 }}
          >
            <LucideIcon
              name="inbox"
              size={24}
              color={redesignColors.onDarkMuted}
              strokeWidth={HEADER_ICON_STROKE}
            />
            {props.requestCount > 0 ? (
              <View testID="friends-requests-badge" style={styles.badge}>
                <Text style={styles.badgeText} numberOfLines={1}>
                  {props.requestCount > 99 ? '99+' : props.requestCount}
                </Text>
              </View>
            ) : null}
          </Pressable>
          <Pressable
            testID="friends-search"
            onPress={props.onOpenSearch}
            accessibilityRole="button"
            accessibilityLabel={t('Search', '검색')}
            style={styles.action}
            hitSlop={{ left: 4, right: 4 }}
          >
            {/* 그냥 돋보기(lucide search · 2026-09-29 지시). 예전엔 채팅 탭과 같은 글줄+돋보기
                (`textSearch`)였다. 집 세트 `search` 는 박스를 덜 채워 옆 아이콘보다 작게 그려진다. */}
            <LucideIcon
              name="magnifier"
              size={24}
              color={redesignColors.onDarkMuted}
              strokeWidth={HEADER_ICON_STROKE}
            />
          </Pressable>
          <Pressable
            testID="friends-add"
            onPress={props.onOpenAddFriend}
            accessibilityRole="button"
            accessibilityLabel={t('Add Friend', '친구 추가')}
            style={styles.action}
            hitSlop={{ left: 4, right: 4 }}
          >
            <LucideIcon
              name="userRoundPlus"
              size={24}
              color={redesignColors.onDarkMuted}
              strokeWidth={HEADER_ICON_STROKE}
            />
          </Pressable>
          <Pressable
            testID="friends-settings"
            onPress={props.onOpenSettings}
            accessibilityRole="button"
            accessibilityLabel={t('Settings', '설정')}
            style={styles.action}
            hitSlop={{ left: 4, right: 4 }}
          >
            <LucideIcon
              name="settings"
              size={24}
              color={redesignColors.onDarkMuted}
              strokeWidth={HEADER_ICON_STROKE}
            />
          </Pressable>
        </View>
      </View>

      <ScrollView
        contentContainerStyle={[styles.body, showHero ? styles.bodyFill : null]}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          props.onRefresh ? (
            <RefreshControl
              refreshing={!!props.refreshing}
              onRefresh={props.onRefresh}
              tintColor={redesignColors.onDarkSecondary}
            />
          ) : undefined
        }
      >
        {/* 스펙 §B — 친구 행과 같은 틀. 이름 폴백만 내 것이다(닉네임이 비어 있는
            계정은 아직 프로필을 안 채운 것이라 난수 아이디를 노출하지 않는다). */}
        <PersonRow
          testID="friends-my-card"
          accessibilityLabel={t('My profile', '내 프로필')}
          name={props.nickname || t('Me', '나')}
          handle={props.handle}
          status={props.bio}
          imageUri={props.myImageUri}
          // 이 화면을 보고 있는 사람이 곧 나다 — 내 배지는 항상 Active 다.
          online
          onPress={props.onOpenMyProfile}
        />

        <View style={styles.divider} />

        <View style={styles.sortRow}>
          {/* `Contacts {count}` — 목업 그림 문구다. 스펙 §C 원문("Friends {count}")으로
              잠시 되돌렸다가 2026-09-25 요청으로 다시 Contacts 로 맞췄다. 빈 화면 문구
              (No Contacts Yet / Add Contact)와도 같은 단어다. */}
          <Text style={styles.sortCount}>
            {t('Contacts', '연락처')}{' '}
            <Text style={styles.sortCountValue}>{props.friends.length}</Text>
          </Text>
          <View style={styles.sortToggle}>
            <SortTab
              label={t('A–Z', '이름순')}
              mode="name"
              active={props.sortMode === 'name'}
              onPress={props.onSortModeChange}
            />
            <View style={styles.sortDot} />
            <SortTab
              label={t('Recent', '최근순')}
              mode="recent"
              active={props.sortMode === 'recent'}
              onPress={props.onSortModeChange}
            />
          </View>
        </View>

        {favorites.length > 0 ? (
          <View>
            <Text style={styles.sectionLabel}>
              {t('Favorites', '즐겨찾기')} {favorites.length}
            </Text>
            {favorites.map((friend) => (
              <FriendRow
                key={friend.user_id}
                friend={friend}
                showPresence={showPresence(friend)}
                pokeable={showPresence(friend)}
                onPress={() => props.onOpenFriend(friend.user_id)}
              />
            ))}
          </View>
        ) : null}

        {props.onManageGroups !== undefined && listState === LIST_STATE.ready ? (
          <FriendGroupsSection
            sections={props.groupSections ?? []}
            showPresence={showPresence}
            onOpenFriend={props.onOpenFriend}
            onManage={props.onManageGroups}
            onEditGroup={props.onEditGroup}
            allCount={others.length}
          />
        ) : null}

        {/* 세 갈래의 순서는 `deriveListState` 의 우선순위(데이터 > 로딩 > 에러 > 빈
            화면)를 그대로 따른다. */}
        {listState === LIST_STATE.loading ? (
          <ListHero
            testID="friends-loading-hero"
            mark={<OnboardingPixelMark width={76} height={80} color={HERO_MARK} />}
            title="Loading Contacts..."
            body={t(
              'Please wait while we get things ready',
              '준비하는 중이에요. 잠시만 기다려 주세요',
            )}
          />
        ) : listState === LIST_STATE.error ? (
          <ListHero
            testID="friends-error-hero"
            mark={<LucideIcon name="alertTriangle" size={64} color={HERO_TITLE} strokeWidth={2} />}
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
            testID="friends-empty-hero"
            // 84×88 = 채팅 탭 빈 화면과 같은 크기. 목업은 104×110 으로 한 단계 컸는데,
            // 두 탭을 오가면 같은 로고가 커졌다 작아졌다 해서 채팅 쪽에 맞췄다.
            mark={<OnboardingPixelMark width={84} height={88} color={HERO_MARK} />}
            title="No Contacts Yet"
            body={t(
              'Add trusted contacts\nto start secure conversations',
              '믿을 수 있는 연락처를 추가하고\n안전한 대화를 시작하세요',
            )}
            /* 헤더의 사람+ 버튼과 **같은 곳**으로 간다 — 목업이 같은 동작을 두 자리에
               놓은 것이라 콜백을 새로 만들지 않는다. */
            ctaLabel={t('Add Contact', '연락처 추가')}
            ctaTestID="friends-empty-add"
            onCta={props.onOpenAddFriend}
          />
        ) : (
          others.map((friend) => (
            <FriendRow
              key={friend.user_id}
              friend={friend}
              showPresence={showPresence(friend)}
              pokeable={showPresence(friend)}
              onPress={() => props.onOpenFriend(friend.user_id)}
            />
          ))
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

/** 정렬 토글 한 칸. 활성은 흰색, 비활성은 회색 — 목업의 `A–Z · Recent`. */
function SortTab({
  label,
  mode,
  active,
  onPress,
}: {
  label: string;
  mode: FriendSortMode;
  active: boolean;
  onPress: (mode: FriendSortMode) => void;
}) {
  return (
    <Pressable
      testID={`friends-sort-${mode}`}
      onPress={() => onPress(mode)}
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      hitSlop={8}
    >
      <Text style={[styles.sortTab, active ? styles.sortTabActive : null]}>{label}</Text>
    </Pressable>
  );
}

/**
 * 헤더 아이콘(검색 · 친구 추가 · 설정) 선 굵기 — 2026-09-29 사용자 지정 아이콘 이미지는 lucide
 * 기본 굵기(2)다. 다른 화면은 집 세트에 맞춘 1.75 를 쓴다.
 */
const HEADER_ICON_STROKE = 2;

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: redesignColors.background },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    // ⚠️ 왼쪽 20 은 친구 목록의 GUTTER(16)가 아니라 **채팅 탭 헤더와 같은 값**이다
    // (chats-home-view `paddingLeft: GUTTER` = 20). 탭을 오갈 때 BINU/Chat 워드마크가
    // 같은 자리에 서도록 맞췄다 — 대신 워드마크가 아래 내 카드 아바타보다 4pt 안쪽이다.
    // 오른쪽 16 도 채팅 탭과 같아서 아이콘 줄도 같은 자리에 선다.
    paddingHorizontal: GUTTER,
    // ⚠️ 목업 값이 아니라 **채팅 탭 헤더(chats-home-view)와 같은 값**이다. 탭을 오갈 때
    // 워드마크·아이콘 줄이 위아래로 흔들리지 않게 두 탭이 같은 높이에서 시작한다.
    // 목업은 노치 기기(안전영역 47pt)로 그려졌는데 Dynamic Island 기기는 62pt 라,
    // 이 값을 크게 두면 헤더가 목업보다 아래에서 시작한다 — 안전영역 자체는
    // SafeAreaView(edges=['top'])가 이미 확보하므로 워드마크가 섬에 가리지 않는다.
    paddingTop: 2,
    // 2026-11-02 Figma 친구 탭: 헤더 줄(44) 아래 6 뒤에 내 카드. 위 paddingTop 2 를 빼서
    // 헤더 시작 → 내 카드 = 2 + 44 + 4 = 50 으로 Figma(44 + 6)와 같게 둔다.
    paddingBottom: 4,
  },
  // Michroma 는 한글 글리프가 없다 — 여기 문자열이 ASCII('BINU')라서 쓸 수 있다.
  // 한글이 들어올 자리에는 절대 쓰지 마라(find-id-view 가 같은 이유로 포기했다).
  wordmark: {
    color: redesignColors.lime,
    // 30 = 목업 실측(캡높이 23.0pt · 네 글자 폭 102pt). 26 으로 두면 로고만 작아서
    // 헤더가 휑해 보인다.
    fontSize: 30,
    fontFamily: fontFamily.display,
    letterSpacing: 1,
  },
  // 2026-11-02 Figma 헤더 right_section: icon_button 36 상자 · 간격 6. 높이는 44 로 둬서
  // 헤더 줄 높이(44)와 세로 터치 영역을 지키고, 가로는 hitSlop 으로 넓힌다.
  actions: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  // 44 = 목업 실측을 만족하면서 iOS 최소 터치 타깃(44)도 맞추는 유일한 값이다.
  // 목업에서 톱니 글리프 오른쪽 끝은 화면 오른쪽에서 53px(28.2pt) 인데, GUTTER(16)에
  // 상자를 붙이면 글리프는 16 + (44-24)/2 = 26pt 지점에 선다. 32 짜리 상자면 21pt 라
  // 아이콘 셋이 목업보다 눈에 띄게 모서리 쪽으로 밀린다. 상자끼리는 붙이고(gap 0)
  // 글리프 간격 20pt 로 목업(22pt)과 맞춘다 — gap 을 주면 셋 묶음이 목업보다 넓어진다.
  action: { width: 36, height: 44, alignItems: 'center', justifyContent: 'center' },
  // paddingBottom 96 은 떠 있는 탭바를 피하는 값이다. 히어로가 뜰 때도 그대로 둬야
  // 가운데 정렬이 탭바를 뺀 영역 기준으로 잡힌다.
  body: { paddingBottom: 96 },
  bodyFill: { flexGrow: 1 },

  // 리디자인 토큰의 divider 는 50% 흰색이라 검정 위에서 선이 아니라 밝은 띠로 보인다.
  // 목업의 구분선은 거의 안 보일 만큼 어두워서, 이 화면이 원래 쓰던 값을 유지한다.
  // 2026-11-02 Figma 친구 탭 Filter: 내 카드(78) 아래 14 → 0.5 선(Neutral 500, 좌우 16) → 8 →
  // 정렬 줄(54). 아래 옛 실측 기록은 참고용이다.
  divider: {
    height: 0.5,
    backgroundColor: dsColor.neutral.n500,
    marginHorizontal: 16,
    // 목업 값 13/19 (예전엔 6/10 으로 좁혀 뒀다). 내 카드의 bio 는 `GET /me` 로 실제로
    // 내려오므로 이 위쪽은 목업처럼 두 줄이고, 좁힐 이유가 없다.
    // 실측: 내 카드 행 아래끝 367.5px → 구분선 390px = 11.9pt(≈13),
    // 아래쪽은 2026-09-25 요청으로 좁혔다: 구분선 → `Friends {count}` 텍스트 상자 위
    // = **14.5pt** = 8.5 + sortRow paddingTop 6. (예전 목업 값은 19 + 6 = 25.)
    // 요청 묶음이 있으면 그 토글이 이 여백 바로 아래에 온다.
    // 위쪽도 같은 날 14.5pt 로 맞췄다: 내 카드 **내용** 아래끝 → 구분선 = 14.5 =
    // PersonRow paddingVertical 16 + 여기 -1.5. 카드 패딩은 친구 행과 공유라 못 줄여서
    // 음수 여백으로 끌어올린다. (예전 목업 값은 16 + 13 = 29.)
    marginTop: 14,
    marginBottom: 8,
  },

  // 헤더 요청 아이콘 배지 — 하단 탭 바 배지(`pill-tab-bar`)와 같은 알약.
  badge: {
    // 44 상자 안 24 아이콘의 오른쪽 위 모서리(10~34)에 걸친다.
    position: 'absolute',
    top: 4,
    right: 2,
    minWidth: 16,
    height: 16,
    paddingHorizontal: 4,
    borderRadius: 8,
    backgroundColor: redesignColors.lime,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: {
    color: redesignColors.onLimeHeadline,
    fontSize: 10,
    fontFamily: fontFamily.bold,
  },

  sortRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: GUTTER,
    // 2026-11-02 Figma: 높이 54 줄 가운데에 글자, 바로 아래 첫 친구 행(행 사이 간격 0).
    // (예전: 위 6 · 아래 14, 2026-09-29 지시 "Contacts → 첫 카드 30".)
    height: 54,
  },
  // Figma: `Contacts` Medium 18 흰색 + 숫자 SemiBold 18 라임.
  sortCount: {
    color: redesignColors.onDarkPrimary,
    fontSize: 18,
    fontFamily: fontFamily.medium,
  },
  // 목업은 숫자만 라임이다 — 같은 <Text> 안의 중첩 span 이라 baseline 이 안 흔들린다.
  sortCountValue: { color: redesignColors.lime, fontFamily: fontFamily.semibold },
  // 10 = 목업 실측(`Z` 끝 581px → `·` 시작 603px = 22px, 가운뎃점 사이드베어링 제외).
  sortToggle: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  // 16 = 목업 실측("Recent" ink 폭 93px = 49.5pt / SF Semibold 3.18em → 15.6).
  // 14 였을 때는 같은 글자가 83px 밖에 안 돼서 Contacts 옆이 헐거웠다.
  // Figma: 고른 쪽 Medium 16 흰색 · 안 고른 쪽 Regular 16 Neutral 400 · 사이 4pt 점 Neutral 400.
  sortTab: {
    color: dsColor.neutral.n400,
    fontSize: 16,
    fontFamily: fontFamily.regular,
  },
  sortTabActive: { color: redesignColors.onDarkPrimary, fontFamily: fontFamily.medium },
  sortDot: { width: 4, height: 4, borderRadius: 2, backgroundColor: dsColor.neutral.n400 },

  sectionLabel: {
    color: redesignColors.onDarkSecondary,
    fontSize: 12,
    fontFamily: fontFamily.semibold,
    paddingHorizontal: GUTTER,
    paddingTop: 10,
    paddingBottom: 4,
  },
});
