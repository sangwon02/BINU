import { router, useLocalSearchParams } from 'expo-router';
import { useMemo, useState } from 'react';
import { FlatList, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import type { FriendSummary } from '@/api/schemas/friends';
import { UiIcon } from '@/components/icons/ui-icons';
import { NoticeDialog } from '@/components/notice-dialog';
import {
  enterCreatedConversation,
  groupNameRoute,
  isSecretMode,
  secretNoticeItems,
} from '@/features/chats/creation-funnel';
import { conversationRoute, parseMode } from '@/features/chats/new-conversation';
import { useStartSecretConversation } from '@/features/chats/use-start-secret-conversation';
import { PersonRow } from '@/features/friends/components/friend-row';
import { displayName } from '@/features/friends/friends-model';
import { useAddedPeople } from '@/features/friends/use-added-people';
import { useGroupInvitePublicCapability } from '@/features/friends/use-social-capability';
import { useT } from '@/features/i18n/language-store';
import { resolveProfileImageUri } from '@/features/profile/profile-utils';
import { fontFamily } from '@/theme';
import { redesignColors } from '@/theme/redesign';
import { dsColor } from '@/theme/design-system';

/**
 * Select Contacts — 2026-08 목업(`채팅 생성`)의 둘째 걸음.
 *
 * ## 다중 선택이 된 이유
 *
 * 예전에는 친구를 **한 명 누르면 바로** 방으로 들어갔다. 목업은 체크박스 목록 +
 * `Continue` 다. 시트가 종류(General/Secret)만 묻고 1:1 이냐 단톡이냐는 여기서
 * 정해지기 때문이다 —
 *
 *   1명   → 1:1 (일반은 곧바로 입장, 비밀은 K_author 민팅 후 입장)
 *   2명+  → 단톡방. 서버 계약상 title 이 필수라 이름 걸음(`new-group`)으로 넘긴다.
 *
 * 그래서 예전 4개 진입점(일반/단톡/비밀/비밀단톡)이 전부 이 한 화면을 지난다.
 *
 * ## 누가 목록에 뜨나 (2026-10-27)
 *
 * 일반 대화는 친구 탭과 같은 "내가 추가한 사람 전부"(서로 추가 + 공개 계정 한쪽 추가)다 — 한쪽으로
 * 추가한 사람에게도 일반 1:1 은 보낼 수 있다. 일반 단톡(2명 이상)도 서버가 `group_invite_public` 을
 * 알리면 그 사람들을 그대로 초대할 수 있다(2026-11-05). 모르는 서버면 **서로 추가한 친구만** 초대할 수
 * 있어서(서버도 막는다), 고른 사람 중 하나라도 서로 추가가 아니면 Continue 를 잠그고 이유를 알린다.
 * 비밀 대화는 처음부터 서로 추가한 친구만 뜬다. 옛 서버면 두 목록이 같다(예전 그대로).
 *
 * ## Previous
 *
 * `back` 이다 — 시트로 한 걸음만 되돌아간다. 목업의 화살표가 시트 ↔ 이 화면을 잇는다.
 * 반대로 방을 **만든 뒤**에는 퍼널을 통째로 닫는다({@link enterCreatedConversation}).
 */
export default function FriendPickerRoute() {
  const t = useT();
  const { mode: rawMode } = useLocalSearchParams<{ mode: string }>();
  const mode = parseMode(rawMode);
  const secret = isSecretMode(mode);

  const added = useAddedPeople();
  const groupInvitePublic = useGroupInvitePublicCapability();
  const startSecret = useStartSecretConversation();
  const [secretError, setSecretError] = useState<string | null>(null);
  // 비밀 대화로 들어오면 **고르기 전에** 안내부터 띄운다(2026-09-25 목업). 비밀방은 서버에
  // 남는 게 없어 기기를 바꾸면 대화가 사라진다 — 방을 만든 뒤에 알면 늦다. 시트에서
  // Secret 을 누를 때마다 이 화면이 새로 마운트되므로 매번 한 번씩 뜬다.
  const [noticeOpen, setNoticeOpen] = useState(secret);
  const [query, setQuery] = useState('');
  /** 고른 사람. 키는 `user_id` 다 — 1:1 라우팅이 쓰는 값이라 여기가 정본이다. */
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());

  const addedPeople = added.people;
  const mutualUsernames = added.mutualUsernames;
  const all = useMemo(
    () =>
      secret
        ? addedPeople.filter((f) => mutualUsernames.has(f.username.toLowerCase()))
        : addedPeople,
    [secret, addedPeople, mutualUsernames],
  );
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q === '') return all;
    return all.filter(
      (f) =>
        f.nickname.toLowerCase().includes(q) ||
        f.username.toLowerCase().includes(q) ||
        (f.handle ?? '').toLowerCase().includes(q),
    );
  }, [all, query]);

  const chosen = useMemo(() => all.filter((f) => selected.has(f.user_id)), [all, selected]);

  const toggle = (userId: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(userId)) next.delete(userId);
      else next.add(userId);
      return next;
    });

  const isMutual = (friend: FriendSummary) => mutualUsernames.has(friend.username.toLowerCase());
  // 서버가 공개 계정 초대를 모르면 단톡은 서로 추가한 친구만 — 고른 사람 중 하나라도 한쪽 추가면
  // 막는다(서버도 403 이다). 알면 일반 단톡에는 목록의 사람을 그대로 부를 수 있다.
  const oneWayGroupAllowed = !secret && groupInvitePublic;
  const groupNeedsMutual =
    !oneWayGroupAllowed && chosen.length > 1 && chosen.some((f) => !isMutual(f));
  const canContinue = chosen.length > 0 && !groupNeedsMutual && !startSecret.isPending;

  const onContinue = () => {
    if (!canContinue) return;

    // 2명 이상 = 단톡방. 서버는 멤버를 **username** 으로 받는다(user_id 가 아니다).
    if (chosen.length > 1) {
      router.push(
        groupNameRoute(
          chosen.map((f) => f.username),
          secret,
        ),
      );
      return;
    }

    const peer = chosen[0] as FriendSummary;
    if (secret) {
      // 비밀 1:1 은 방을 **만든 뒤** 그 conversation_id 로 들어간다. 모듈이 준비되지
      // 않았거나 서버가 거절하면 실제 이유를 화면에 남긴다 — 예전에 여기서 조용히
      // 삼켜 "눌러도 아무 일이 없다" 가 됐다.
      setSecretError(null);
      void startSecret
        .start(peer.user_id)
        .then((conversationId) => {
          if (conversationId) {
            enterCreatedConversation(conversationRoute('secret', conversationId, peer.user_id));
          }
        })
        .catch((error: unknown) => {
          if (!(error instanceof Error)) {
            setSecretError(t('Unknown error', '알 수 없는 오류'));
            return;
          }
          // 모듈 계층 오류는 한국어 원문이 많다 — 영어 화면에는 일반 안내, 한국어 화면에는 원문.
          setSecretError(
            /[ㄱ-ㆎ가-힣]/.test(error.message)
              ? t('Check your module connection and try again.', error.message)
              : error.message,
          );
        });
      return;
    }

    // 일반 1:1 · P2-CD Step 4 · 서버 방 개설 없이 peerUserId 로 바로 진입.
    enterCreatedConversation(conversationRoute('normal', peer.user_id));
  };

  return (
    <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
      <NoticeDialog
        visible={noticeOpen}
        title="Notice"
        items={secretNoticeItems()}
        testIDPrefix="secret-notice"
        closeLabel={t('Close notice', '안내 닫기')}
        onDismiss={() => setNoticeOpen(false)}
      />
      {/* 목업에는 뒤로가기 버튼이 없다 — 되돌아가는 길은 아래 'Previous' 하나다. */}
      <Text style={styles.title}>Select Contacts</Text>

      <View style={styles.search}>
        <UiIcon name="search" size={18} color={redesignColors.onDarkSecondary} />
        <TextInput
          testID="select-contacts-search"
          style={styles.searchInput}
          value={query}
          onChangeText={setQuery}
          placeholder={t('Search contacts', '연락처 검색')}
          placeholderTextColor={redesignColors.onDarkPlaceholder}
          autoCorrect={false}
          autoCapitalize="none"
        />
      </View>

      {secretError !== null ? (
        <Text style={styles.error}>
          {t("Can't start a secret chat: ", '비밀 채팅을 시작할 수 없습니다: ')}
          {secretError}
        </Text>
      ) : null}

      <FlatList
        data={filtered}
        keyExtractor={(friend) => friend.user_id}
        ListEmptyComponent={
          <Text style={styles.empty}>
            {t('No friends yet. Add a friend first.', '친구가 없어요. 먼저 친구를 추가해 주세요.')}
          </Text>
        }
        renderItem={({ item }) => (
          <PersonRow
            testID={`pick-${item.user_id}`}
            name={displayName(item)}
            handle={item.handle}
            status={item.bio}
            imageUri={resolveProfileImageUri(item.profile_image_url)}
            online={item.is_online}
            // 한쪽으로 추가한 사람의 접속 상태는 모른다 — 회색 배지를 그리면 "오프라인" 으로 읽힌다.
            showPresence={isMutual(item)}
            selected={selected.has(item.user_id)}
            // 체크박스까지 있어 줄이 좁다 — 긴 이름이 잘리기 전에 핸들이 먼저 준다.
            nameFirst
            onPress={() => toggle(item.user_id)}
            highlight={query.trim() === '' ? null : query.trim()}
          />
        )}
      />

      <View style={styles.footer}>
        {groupNeedsMutual ? (
          <Text testID="select-contacts-mutual-hint" style={styles.hint}>
            {t(
              'Group chats are only for people who added each other.',
              '단톡은 서로 추가한 친구만 초대할 수 있어요',
            )}
          </Text>
        ) : null}
        <Pressable
          testID="select-contacts-continue"
          onPress={onContinue}
          disabled={!canContinue}
          accessibilityRole="button"
          accessibilityState={{ disabled: !canContinue }}
          style={[styles.continue, !canContinue && styles.continueDisabled]}
        >
          <Text style={styles.continueLabel}>{t('Continue', '계속')}</Text>
        </Pressable>
        <Pressable
          testID="select-contacts-previous"
          onPress={() => router.back()}
          accessibilityRole="button"
          style={styles.previous}
        >
          <Text style={styles.previousLabel}>{t('Previous', '이전')}</Text>
        </Pressable>
      </View>
    </SafeAreaView>
  );
}

/**
 * 못 누르는 Continue 의 회색 — 목업 실측값이다.
 *
 * ⚠️ 목업은 이 회색 버튼 **하나만** 그린다(체크가 다 켜져 있는데도). 그대로 따르면
 * 누를 수 있는지 없는지를 색으로 구분할 수 없어서, 켜진 상태는 앱의 CTA 언어대로
 * 라임으로 둔다. 목업의 회색은 **꺼진 상태**로 해석했다.
 */
const CONTINUE_DISABLED = dsColor.neutral.n400;

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: redesignColors.background },

  // 48/60 = 목업 실측. 두 줄로 접히는 것이 목업의 모양이라 폭을 줄이지 않는다.
  title: {
    marginTop: 24,
    marginHorizontal: 20,
    color: redesignColors.onDarkAccent,
    fontSize: 48,
    lineHeight: 60,
    fontFamily: fontFamily.display,
  },

  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 24,
    marginHorizontal: 20,
    height: 40,
    paddingHorizontal: 14,
    borderRadius: 8,
    backgroundColor: dsColor.neutral.n600, // 디자인 시스템 input/search_bar
  },
  searchInput: {
    flex: 1,
    color: redesignColors.onDarkPrimary,
    fontSize: 15,
    fontFamily: fontFamily.regular,
    // 안드로이드 TextInput 은 기본 세로 패딩이 있어 40 높이 안에서 글자가 내려앉는다.
    paddingVertical: 0,
  },

  error: {
    color: dsColor.accent.red.a500,
    fontSize: 13,
    fontFamily: fontFamily.medium,
    paddingHorizontal: 20,
    paddingTop: 8,
  },
  empty: {
    color: redesignColors.onDarkSecondary,
    fontSize: 14,
    textAlign: 'center',
    paddingVertical: 40,
  },

  // 목록은 이 푸터 **아래로** 흐른다(목업에서 마지막 줄이 버튼에 잘려 있다) — 푸터가
  // 목록의 형제라서 저절로 그렇게 된다. 절대 위치로 띄우면 마지막 줄이 영영 가린다.
  footer: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 8 },
  // Continue 바로 위 — 왜 못 누르는지를 버튼 옆에서 말한다.
  hint: {
    color: redesignColors.onDarkSecondary,
    fontSize: 13,
    fontFamily: fontFamily.regular,
    textAlign: 'center',
    paddingBottom: 10,
  },
  continue: {
    height: 52,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: redesignColors.ctaBackground,
  },
  continueDisabled: { backgroundColor: CONTINUE_DISABLED },
  continueLabel: {
    color: redesignColors.ctaText,
    fontSize: 16,
    fontFamily: fontFamily.semibold,
  },
  previous: { alignItems: 'center', paddingVertical: 14 },
  previousLabel: {
    color: redesignColors.onDarkPrimary,
    fontSize: 16,
    fontFamily: fontFamily.regular,
  },
});
