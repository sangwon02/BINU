import { useContext, useState } from 'react';
import { Keyboard, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaInsetsContext, SafeAreaView } from 'react-native-safe-area-context';

import { ListHero } from '@/components/list-hero';
import { deriveListState, LIST_STATE, type ListState } from '@/lib/list-state';
import { fontFamily } from '@/theme';
import { redesignColors, redesignLayout, redesignType } from '@/theme/redesign';

import { AuthPrimaryButton } from '@/features/auth/components/auth-primary-button';
import { useKeyboardLift } from '@/features/chats/use-composer-bottom-inset';
import { useT, type Translate } from '@/features/i18n/language-store';
import { resolveProfileImageUri } from '@/features/profile/profile-utils';

import { FRIEND_RELATION, type FriendRelation } from '../friend-relation';
import { displayName, type SentFriendRequestNotice } from '../friends-model';
import { type AddFriendTargetPreview } from '../use-add-friend-target';
import type { UserSearch } from '../use-user-search';

import { AddFriendConfirmModal, AddFriendSentModal } from './add-friend-modals';
import { GUTTER as ROW_GUTTER, PersonRow } from './friend-row';
import { dsColor } from '@/theme/design-system';

export interface AddFriendViewProps {
  username: string;
  errorMessage: string | null;
  isSubmitting: boolean;
  /**
   * 전송에 성공했을 때 서버가 알려준 **상대 계정** 안내. null 이면 입력 폼을 그린다.
   * 이게 없던 시절에는 성공하자마자 시트가 닫혀서 아무 흔적도 남지 않았다.
   */
  sentNotice: SentFriendRequestNotice | null;
  /**
   * 확인 모달이 떠 있는지. **라우트가 들고 있다** — 이 화면이 아니라 라우트가
   * 그 상태를 봐야 "모달이 열린 동안에만" 상대를 조회할 수 있기 때문이다.
   */
  confirming: boolean;
  /** 아래 CTA 를 눌렀다 — 아직 아무것도 보내지 않는다. */
  onRequestConfirm: () => void;
  onCancelConfirm: () => void;
  /** 확인 모달의 사람 카드에 그릴 값. `handle` 은 늘 있고 나머지는 조회 성공 시에만. */
  target: AddFriendTargetPreview;
  onUsernameChange: (value: string) => void;
  onSubmit: () => void;
  onDismiss: () => void;
  /**
   * 아이디 검색 — 치는 동안 입력칸 아래에 뜨는 사람 목록(2026-10-27). 없으면 그 구역을 그리지
   * 않고 화면은 이 기능 이전 그대로다. 옛 서버(`unsupported`)도 마찬가지 — 아래 CTA 와 확인
   * 모달은 어느 쪽이든 그대로 남는다.
   */
  userSearch?: UserSearch;
  /** 검색 결과 한 줄을 눌렀다 — 그 사람 프로필(친구 추가 · 수락 버튼이 있는 곳)로 간다. */
  onOpenUser?: (userId: string) => void;
}

/**
 * Add Contact — 고유번호(@핸들)로 친구 요청. 2026-08 목업 적용본.
 *
 * ── 목업이 바꾼 것 ─────────────────────────────────────────────────────────
 * 예전에는 `✕ + 친구 추가` 헤더에 흰색 입력칸 하나였다(레거시 안드로이드 시트를
 * 1:1 이식한 모양). 목업은 그걸 **검정 + 라임 + 큰 타이포**의 리디자인 언어로
 * 뒤집었다: 화면 위 라임 Michroma 제목 두 줄 → 라임 안내 두 줄 → `Contact *`
 * 라벨 + 어두운 입력칸, 그리고 화면 **아래**에 주 CTA + `Back` 링크.
 * ✕ 버튼은 사라졌다 — 나가는 길이 아래 링크 하나로 합쳐졌다.
 *
 * ⚠️ `add-friend-close` testID 는 그 링크가 물려받았다. `.maestro/add-friend.yaml`
 * 이 그 id 로 화면을 빠져나가는 경로를 적어 두고 있어서, 이름을 바꾸면 e2e 가 끊긴다.
 *
 * ── 목업에 없어서 직접 정한 것 ────────────────────────────────────────────
 * 1. **보낸 뒤 화면**(`sentNotice`). 목업은 입력 상태 둘(빈 칸 / 채운 칸)만 그린다.
 *    이 상태는 지우면 안 되는 기능이라(아래 참고) 같은 어휘로 다시 칠했다 —
 *    제목·안내는 그대로 두고, 카드와 버튼만 리디자인 토큰으로 옮겼다.
 * 2. **내 고유번호 안내 한 줄.** 목업에는 없지만, 이게 없으면 "핸들을 어디서
 *    보나" 라는 물음에 화면이 답하지 않는다. 목업이 비워 둔 입력칸 아래에 흐리게
 *    깔아서 구도를 건드리지 않는다.
 *
 * ── 그대로 둔 것 ───────────────────────────────────────────────────────────
 * 서버는 username PK 와 handle 을 **둘 다** 대소문자 무시로 매칭한다
 * (`services/friends.py` 의 `create_friend_request`). 그래서 화면은 사용자에게
 * 보이는 축인 @핸들만 안내하고, 아이디로 넣어도 계속 동작한다.
 *
 * `@` 는 **앱에서 벗긴다.** 서버 매칭은 문자열 동등 비교라 `@` 가 붙으면 못 찾는데,
 * 사람은 프로필에 `@user_ab12cd` 로 적힌 걸 그대로 복사해 온다. 서버 규칙을 건드리는
 * 것보다 입력을 정규화하는 쪽이 회귀면이 좁다.
 *
 * 보낸 뒤에는 **닫지 않고** 매칭된 상대를 보여준다 — 입력 축(@핸들/아이디)과 표시
 * 축(닉네임)이 다르므로, 내가 의도한 사람에게 갔는지는 응답으로만 확인된다.
 *
 * ── 아이디 검색 (2026-10-27) ──────────────────────────────────────────────
 * 치는 동안 입력칸 아래에 맞는 사람(@핸들 · 닉네임)이 뜨고, 한 줄을 누르면 그 사람 프로필로
 * 간다 — 친구 추가 · 수락은 프로필 화면의 버튼이 한다. 글자가 들어가면 큰 제목 두 줄과 안내를
 * 한 줄 제목으로 접는다: 키보드가 올라온 상태에서 결과가 입력칸 바로 아래에 보여야 해서다.
 * 정확한 아이디를 아는 사람을 위한 아래 CTA → 확인 모달 경로는 그대로다.
 */
export function AddFriendView(props: AddFriendViewProps) {
  const t = useT();
  const canSubmit = props.username.trim().length > 0 && !props.isSubmitting;
  const notice = props.sentNotice;
  // 보낸 결과가 도착하면 확인 모달은 제 몫을 다했다 — 두 모달이 겹쳐 뜨지 않게
  // 성공 모달이 뜨는 동안은 확인 모달을 접는다.
  const confirmVisible = props.confirming && !notice;
  const search =
    props.userSearch !== undefined && !props.userSearch.unsupported ? props.userSearch : null;
  // 검색 목록이 있을 때만 접는다 — 옛 서버에서는 접어 봐야 그 자리에 보여 줄 것이 없다.
  const compact = search !== null && props.username.trim().length > 0;

  // 이 앱은 자판이 올라와도 창이 줄지 않는다(`useKeyboardLift` 주석). 스크롤 영역 아래쪽이 자판
  // 밑에 깔려 결과 마지막 몇 줄 · "일부만 보여요" 안내가 끝까지 올려도 안 보였다. 자판이 아래
  // CTA 를 넘어 스크롤 영역을 가린 만큼 본문 끝에 빈칸을 더해, 마지막 줄까지 자판 위로 올라오게 한다.
  const { keyboardLift } = useKeyboardLift();
  const insets = useContext(SafeAreaInsetsContext);
  const [footerHeight, setFooterHeight] = useState(0);
  const keyboardOverlap =
    search !== null ? Math.max(0, keyboardLift - (insets?.bottom ?? 0) - footerHeight) : 0;

  return (
    <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
      <ScrollView
        testID="add-friend-scroll"
        contentContainerStyle={styles.body}
        keyboardShouldPersistTaps="handled"
        // 결과를 끌어 올리면 자판이 내려간다(인스타 검색과 같다). 검색 목록이 없는 옛 화면은 그대로.
        keyboardDismissMode={search !== null ? 'on-drag' : undefined}
      >
        {compact ? (
          <Text testID="add-friend-title-compact" style={styles.titleCompact} numberOfLines={1}>
            Add Contact
          </Text>
        ) : (
          <>
            {/* 줄바꿈을 **글자로 박는다.** 40pt Michroma 로 "Add Contact" 는 353pt 라
                6.1인치 화면의 본문 폭과 거의 같아서, 자동 줄바꿈에 맡기면 기기에 따라
                한 줄이 됐다 두 줄이 됐다 한다. 목업은 항상 두 줄이다. */}
            <Text style={styles.title}>{'Add\nContact'}</Text>
            <Text style={styles.subtitle}>
              {t(
                'Find people you trust\nand start secure conversations.',
                '믿을 수 있는 사람을 찾아\n안전한 대화를 시작하세요.',
              )}
            </Text>
          </>
        )}

        <View style={[styles.section, compact && styles.sectionCompact]}>
          <Text style={styles.label}>
            {t('Contact', '연락처')} <Text style={styles.required}>*</Text>
          </Text>
          <TextInput
            testID="add-friend-username"
            value={props.username}
            onChangeText={props.onUsernameChange}
            placeholder={t('Search by ID', '아이디로 검색')}
            placeholderTextColor={FIELD_PLACEHOLDER}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="done"
            onSubmitEditing={canSubmit ? props.onRequestConfirm : undefined}
            style={styles.input}
          />
          {props.errorMessage ? <Text style={styles.error}>{props.errorMessage}</Text> : null}
        </View>

        {search !== null ? (
          <UserSearchResults search={search} onOpenUser={props.onOpenUser} />
        ) : null}
        {keyboardOverlap > 0 ? (
          <View testID="add-friend-keyboard-spacer" style={{ height: keyboardOverlap }} />
        ) : null}
      </ScrollView>

      <View
        testID="add-friend-footer"
        style={styles.footer}
        onLayout={(event) => setFooterHeight(event.nativeEvent.layout.height)}
      >
        {/* 이 버튼은 이제 **보내지 않는다.** 확인 모달을 열 뿐이다 — 실제 요청은
            모달 안의 `Add Contact` 가 보낸다. */}
        <AuthPrimaryButton
          testID="add-friend-submit"
          text={t('Add Contact', '연락처 추가')}
          enabled={canSubmit}
          onPress={props.onRequestConfirm}
        />
        <Pressable
          testID="add-friend-close"
          onPress={props.onDismiss}
          accessibilityRole="button"
          style={styles.link}
        >
          <Text style={styles.linkText}>{t('Back', '뒤로가기')}</Text>
        </Pressable>
      </View>

      <AddFriendConfirmModal
        visible={confirmVisible}
        handle={props.target.handle}
        name={props.target.name}
        statusMessage={props.target.statusMessage}
        imageUri={props.target.imageUri}
        needsApproval={props.target.needsApproval}
        isSubmitting={props.isSubmitting}
        onConfirm={props.onSubmit}
        onCancel={props.onCancelConfirm}
      />
      <AddFriendSentModal
        visible={notice !== null}
        alreadySent={notice?.alreadySent ?? false}
        followState={notice?.followState}
        // 목업의 유일한 동작. 모달을 닫으면서 화면도 정리한다 — 라우트가 notice 를
        // 비워 주지 않으면 성공 모달이 계속 떠 있는다.
        onDone={props.onDismiss}
      />
    </SafeAreaView>
  );
}

/**
 * 아이디 검색 결과 구역 — 입력칸 아래. 상태 히어로(로딩 · 빈 결과 · 오류)는 친구 검색과 같은
 * {@link ListHero} 를 쓰되, 키보드 위 좁은 자리라 마크(그림)는 뺀다.
 */
function UserSearchResults({
  search,
  onOpenUser,
}: {
  search: UserSearch;
  onOpenUser: ((userId: string) => void) | undefined;
}) {
  const t = useT();
  if (search.query === '') {
    return (
      <Text testID="user-search-idle" style={styles.searchHint}>
        {t(
          'Type an @ID or name to see matching people.',
          '@아이디나 이름을 입력하면 맞는 사람이 바로 보여요.',
        )}
      </Text>
    );
  }
  const listState = deriveListState({
    isLoading: search.loading,
    isError: search.isError || search.rateLimited,
    count: search.results.length,
  });
  if (listState !== LIST_STATE.ready) {
    // ⚠️ 히어로를 상자로 감싼다. 히어로는 남은 높이를 다 먹고 가운데 서는데(flexGrow), 이
    // 화면의 스크롤 본문도 flexGrow 라 그대로 두면 입력칸과 CTA 사이 한가운데로 내려가
    // 키보드에 가린다. 상자 안에서는 입력칸 바로 아래에 선다.
    return <View style={styles.results}>{renderSearchState(listState, search, t)}</View>;
  }
  return (
    <View testID="user-search-results" style={styles.results}>
      <Text style={styles.resultsLabel}>
        {t('Results', '검색 결과')} {search.results.length}
      </Text>
      <View style={styles.rows}>
        {search.results.map((user) => (
          <PersonRow
            key={user.user_id}
            testID={`user-search-${user.user_id}`}
            name={displayName(user)}
            handle={user.handle}
            imageUri={resolveProfileImageUri(user.profile_image_url)}
            online={user.is_online}
            // 접속 상태는 친구만 안다 — 서버도 친구 아닌 사람은 늘 false 로 보낸다.
            showPresence={user.relation === FRIEND_RELATION.friend}
            // 사람이 친 `@kim` 이 아니라 정규화한 `kim` 으로 칠한다(`@` 는 아무 데도 안 맞는다).
            highlight={search.query}
            trailing={<RelationChip userId={user.user_id} relation={user.relation} />}
            onPress={() => {
              // 키보드를 먼저 내린다 — 프로필로 넘어간 뒤에도 키보드가 남아 버튼을 가린다.
              Keyboard.dismiss();
              onOpenUser?.(user.user_id);
            }}
          />
        ))}
      </View>
      {search.truncated ? (
        <Text testID="user-search-truncated" style={styles.searchHint}>
          {t(
            'Showing top matches only. Type more to narrow it down.',
            '맞는 사람이 많아 일부만 보여요. 더 입력해 좁혀 보세요.',
          )}
        </Text>
      ) : null}
    </View>
  );
}

/** 결과가 없는 동안의 히어로 — 로딩 · 오류(속도 제한은 따로) · 빈 결과. */
function renderSearchState(listState: ListState, search: UserSearch, t: Translate) {
  if (listState === LIST_STATE.loading) {
    return (
      <ListHero
        testID="user-search-loading"
        title="Searching..."
        body={t('Please wait a moment', '잠시만 기다려 주세요')}
      />
    );
  }
  if (listState === LIST_STATE.error) {
    // 속도 제한에는 "다시 시도" 를 두지 않는다 — 창(10초) 안에서 누르면 또 막혀 아무 일도 안 하는
    // 버튼이 된다. 창이 지나면 훅이 저절로 다시 묻는다(`USER_SEARCH_RATE_LIMIT_RETRY_MS`).
    return search.rateLimited ? (
      <ListHero
        testID="user-search-rate-limited"
        title="Too Many Searches"
        body={t(
          "You searched too quickly.\nWe'll search again in a moment.",
          '검색을 너무 빠르게 했어요.\n잠시 후 다시 찾아 볼게요.',
        )}
      />
    ) : (
      <ListHero
        testID="user-search-error"
        title="Connection Error"
        body={t('Check your connection and try again', '연결 상태를 확인하고 다시 시도해 주세요')}
        ctaLabel={t('Try Again', '다시 시도')}
        ctaTestID="user-search-retry"
        onCta={search.retry}
      />
    );
  }
  return (
    <ListHero
      testID="user-search-empty"
      title="No Users Found"
      body={t('No one matches that ID or name.', '그 아이디나 이름과 맞는 사람이 없어요.')}
    />
  );
}

/**
 * 결과 줄 오른쪽의 관계 칩. 문구는 프로필 화면 버튼과 같은 말을 쓴다("요청 보냄" 등).
 * 관계가 없으면 칩도 없다 — 친구 추가는 줄을 눌러 들어간 프로필에서 한다.
 */
/**
 * 결과 줄 오른쪽 끝의 관계 칩. 2026-10-27: 한쪽 추가 · 차단까지 가른다 — 친구 · 추가됨 · 요청됨 ·
 * 나를 추가함 · 요청 받음 · 차단됨. 관계 없음 · 나 자신 · 모름은 칩이 없다.
 */
const RELATION_CHIP: Partial<Record<FriendRelation, { en: string; ko: string }>> = {
  [FRIEND_RELATION.friend]: { en: 'Friend', ko: '친구' },
  [FRIEND_RELATION.following]: { en: 'Added', ko: '추가됨' },
  [FRIEND_RELATION.requested]: { en: 'Requested', ko: '요청됨' },
  [FRIEND_RELATION.follower]: { en: 'Added You', ko: '나를 추가함' },
  [FRIEND_RELATION.incoming]: { en: 'Request Received', ko: '요청 받음' },
  [FRIEND_RELATION.blocked]: { en: 'Blocked', ko: '차단됨' },
};

function RelationChip({ userId, relation }: { userId: string; relation: FriendRelation }) {
  const t = useT();
  const copy = RELATION_CHIP[relation];
  if (copy === undefined) return null;
  // 라임은 내가 할 일이 남은 줄 — 받은 요청(수락) · 나를 추가함(맞추가).
  const actionable = relation === FRIEND_RELATION.incoming || relation === FRIEND_RELATION.follower;
  return (
    <View testID={`user-search-relation-${userId}`} style={styles.chip}>
      <Text style={[styles.chipText, actionable && styles.chipAction]}>{t(copy.en, copy.ko)}</Text>
    </View>
  );
}

/**
 * 화면 좌우 여백. 목업 실측 — 제목·안내·라벨·입력칸·CTA 의 왼쪽 변이 전부 19~20px
 * (기기 폭 388px ≈ 393pt) 이고 오른쪽 여백도 같다.
 *
 * ⚠️ 친구 목록의 `GUTTER`(16) 와 **다른 값**이다. 목록은 아바타가 왼쪽 끝에 서는
 * 화면이고 이쪽은 폼이라, 목업이 축을 다르게 잡았다. 하나로 합치지 마라.
 */
const GUTTER = 20;

/**
 * 입력칸 플레이스홀더. 목업 실측 `#787878` 로, 공용 `onDarkPlaceholder`(#A8A8A8)
 * 보다 한 단계 어둡다. 비활성 CTA 배경과 같은 회색이라 "아직 안 채운 것" 두 개가
 * 같은 톤으로 읽힌다.
 */
const FIELD_PLACEHOLDER = dsColor.neutral.n400;

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: redesignColors.background },
  body: {
    flexGrow: 1,
    paddingHorizontal: GUTTER,
    // 24 = 목업 실측(제목 글상자 위 ≈85px − Dynamic Island 안전영역 62pt).
    paddingTop: 24,
    paddingBottom: 24,
  },

  // 목업 실측: 캡 34px, 줄 간격 60px. 줄 간격이 `displayHero`(40/60)와 정확히 같아서
  // 온보딩 히어로와 **같은 토큰**을 쓴다 — 화면끼리 디스플레이 페이스가 갈리지 않는다.
  title: { ...redesignType.displayHero, color: redesignColors.onDarkAccent },
  // 글자를 친 뒤의 한 줄 제목. 22 = 목록 히어로 제목(ListHero)과 같은 Michroma 크기 —
  // 화면 이름은 남기되 키보드 위 자리를 결과에 내준다.
  titleCompact: {
    color: redesignColors.onDarkAccent,
    fontSize: 22,
    fontFamily: fontFamily.display,
  },
  subtitle: {
    // 17/24 = 목업 실측(두 줄의 ink 폭 163px·244px 을 SF 자폭으로 나눠 나온 값이
    // 둘 다 17.5pt 였다). 안내도 제목과 같은 라임이다.
    marginTop: 20,
    color: redesignColors.onDarkAccent,
    fontSize: 17,
    lineHeight: 24,
    fontFamily: fontFamily.regular,
  },

  // 44 = 목업 실측(안내 글상자 아래 ≈273px → 라벨 글상자 위 ≈318px).
  section: { marginTop: 44, gap: 10 },
  sectionCompact: { marginTop: 16 },
  label: { color: redesignColors.onDarkPrimary, fontSize: 18, fontFamily: fontFamily.bold },
  /** 필수 표시. 목업에서 이 별표만 라임이고 라벨 글자는 흰색이다. */
  required: { color: redesignColors.onDarkAccent },
  input: {
    // 입력칸과 CTA 가 목업에서 같은 높이다(51px vs 52px) — 토큰 하나로 묶어 둔다.
    height: redesignLayout.ctaHeight,
    // 4 = 목업 실측(모서리가 2~3px 만에 곧게 선다). 이 앱의 정본 CTA 반경과 같다.
    borderRadius: 4,
    backgroundColor: dsColor.neutral.n600, // 디자인 시스템 input/search_bar
    paddingHorizontal: 16,
    color: redesignColors.onDarkPrimary,
    fontFamily: fontFamily.regular,
    fontSize: 17,
    // ⚠️ 공용 `AuthTextField` 를 쓰지 않는다. 그쪽은 라운드 12 + 흰 테두리인데
    // 목업의 이 칸은 라운드 4 + **테두리 없음**이라(검정에서 #232321 로 바로 넘어간다)
    // 셋이 다 다르다. 로그인·회원가입 네 화면이 쓰는 공용 칸을 이 한 화면 때문에
    // 바꾸는 것보다, 여기서 목업대로 그리는 편이 회귀면이 좁다.
  },
  error: { color: dsColor.accent.red.a500, fontSize: 13, fontFamily: fontFamily.medium },

  // ── 아이디 검색 결과 ──
  results: { marginTop: 16 },
  // 친구 검색의 `Results N` 과 같은 틀.
  resultsLabel: {
    color: redesignColors.onDarkSecondary,
    fontSize: 12,
    fontFamily: fontFamily.semibold,
    paddingBottom: 4,
  },
  // 사람 줄은 제 안에 친구 목록 여백(16)을 갖고 있다. 그만큼 바깥으로 빼서 아바타 왼쪽 변이
  // 이 화면의 입력칸 왼쪽 변(GUTTER 20)과 맞게 한다.
  rows: { marginHorizontal: -ROW_GUTTER },
  searchHint: {
    marginTop: 12,
    color: redesignColors.onDarkSecondary,
    fontSize: 14,
    lineHeight: 20,
    fontFamily: fontFamily.regular,
  },
  // 4 = 이 화면 입력칸 · CTA 와 같은 반경. 서피스 위 회색 글자는 "요청 보냄"(프로필) 톤이다.
  chip: {
    flexShrink: 0,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 4,
    backgroundColor: redesignColors.surface,
  },
  chipText: {
    color: redesignColors.onDarkSecondary,
    fontSize: 13,
    fontFamily: fontFamily.semibold,
  },
  chipAction: { color: redesignColors.onDarkAccent },

  footer: {
    paddingHorizontal: GUTTER,
    // 40 = 목업 실측(링크 글상자 아래 ≈775px, 안전영역 아래끝 814px). SafeAreaView 가
    // 안전영역(34)을 따로 확보하므로 합이 목업의 73px 과 맞는다.
    paddingBottom: 40,
  },
  // 22 = 목업 실측(CTA 아래 733px → 링크 글상자 위 ≈755px).
  link: { marginTop: 22, height: 24, alignItems: 'center', justifyContent: 'center' },
  linkText: {
    color: redesignColors.onDarkSecondary,
    fontSize: 17,
    fontFamily: fontFamily.semibold,
  },
});
