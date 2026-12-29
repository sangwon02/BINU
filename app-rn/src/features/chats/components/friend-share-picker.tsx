import { useMemo, useState } from 'react';
import { FlatList, Modal, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { useFriends } from '@/api/hooks/useFriends';
import type { FriendSummary } from '@/api/schemas/friends';
import { LucideIcon } from '@/components/icons/lucide-icon';
import { UiIcon } from '@/components/icons/ui-icons';
import { AuthPrimaryButton } from '@/features/auth/components/auth-primary-button';
import { PersonRow } from '@/features/friends/components/friend-row';
import { displayName } from '@/features/friends/friends-model';
import { useT } from '@/features/i18n/language-store';
import { OnboardingPixelMark } from '@/features/onboarding/components/onboarding-pixel-mark';
import { resolveProfileImageUri } from '@/features/profile/profile-utils';
import { fontFamily } from '@/theme';
import { redesignColors } from '@/theme/redesign';
import { useSafeInsets } from '@/theme/use-safe-insets';
import { dsColor } from '@/theme/design-system';

/**
 * 채팅 안의 "Share Friend" — 2026-09-29 목업. 첨부 시트의 Share Friend 에서 열리는 **전체
 * 화면**: 뒤로 · 검색칸 → 체크박스 친구 목록(여러 명) → `Send {n} Contacts` / `Previous`.
 * 검색은 이름 · @handle · 상태 메시지로 하고, 걸린 글자는 라임(`PersonRow` 의 highlight).
 * 결과가 없으면 "No results".
 *
 * 예전엔 바닥 시트에서 **한 명**만 골랐다(`FriendCardModal` — 단톡방 멤버 초대에는 그대로
 * 남아 있다). 여러 명을 고르면 고른 순서대로 친구 카드를 한 장씩 보낸다(`onSend`).
 *
 * 열릴 때만 마운트한다 — 친구 목록 쿼리를 들고 있어서, 항상 렌더하면 방에 들어갈 때마다
 * 쓰지도 않을 조회가 돈다(호출부 주석과 같은 규율).
 */
export interface FriendSharePickerProps {
  onClose: () => void;
  /** 고른 친구들 — 목록 순서(화면에서 본 순서)대로. */
  onSend: (friends: FriendSummary[]) => void;
}

export function FriendSharePicker({ onClose, onSend }: FriendSharePickerProps) {
  const insets = useSafeInsets();
  const t = useT();
  const friends = useFriends();
  const [query, setQuery] = useState('');
  /** 고른 사람 — 키는 `user_id`. */
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());

  const all = useMemo(() => friends.data ?? [], [friends.data]);
  const q = query.trim().toLowerCase();
  const filtered = useMemo(() => {
    if (q === '') return all;
    return all.filter(
      (f) =>
        f.nickname.toLowerCase().includes(q) ||
        f.username.toLowerCase().includes(q) ||
        (f.handle ?? '').toLowerCase().includes(q) ||
        (f.bio ?? '').toLowerCase().includes(q),
    );
  }, [all, q]);
  const chosen = useMemo(() => all.filter((f) => selected.has(f.user_id)), [all, selected]);

  const toggle = (userId: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(userId)) next.delete(userId);
      else next.add(userId);
      return next;
    });

  const count = chosen.length;
  const sendLabel = t(
    `Send ${count} ${count === 1 ? 'Contact' : 'Contacts'}`,
    `연락처 ${count}개 보내기`,
  );

  return (
    <Modal visible animationType="slide" onRequestClose={onClose}>
      <View style={[styles.root, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
        <View style={styles.header}>
          <Pressable
            testID="share-friend-back"
            onPress={onClose}
            accessibilityRole="button"
            accessibilityLabel={t('Back', '뒤로')}
            hitSlop={10}
            style={styles.back}
          >
            <UiIcon name="chevronLeft" size={24} color={redesignColors.onDarkMuted} />
          </Pressable>
          <View style={styles.search}>
            <LucideIcon name="magnifier" size={18} color={redesignColors.onDarkMuted} />
            <TextInput
              testID="share-friend-search"
              style={styles.searchInput}
              value={query}
              onChangeText={setQuery}
              placeholder={t('Search contacts', '연락처 검색')}
              placeholderTextColor={redesignColors.onDarkMuted}
              autoCorrect={false}
              autoCapitalize="none"
            />
            {query.length > 0 ? (
              <Pressable
                testID="share-friend-clear"
                onPress={() => setQuery('')}
                accessibilityRole="button"
                accessibilityLabel={t('Clear search', '검색어 지우기')}
                hitSlop={8}
              >
                <UiIcon name="x" size={20} color={redesignColors.onDarkPrimary} />
              </Pressable>
            ) : null}
          </View>
        </View>

        <FlatList
          data={filtered}
          keyExtractor={(friend) => friend.user_id}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={filtered.length === 0 ? styles.emptyFill : undefined}
          ListEmptyComponent={
            <View style={styles.empty} testID="share-friend-empty">
              <OnboardingPixelMark size={96} color={EMPTY_MARK} />
              <Text style={styles.emptyTitle}>{q === '' ? 'No contacts yet' : 'No results'}</Text>
              <Text style={styles.emptyBody}>
                {q === ''
                  ? t(
                      'Add friends first to share them in chat.',
                      '채팅에서 공유하려면 먼저 친구를 추가하세요.',
                    )
                  : t(
                      'Try searching with\na different name or ID',
                      '다른 이름이나 아이디로\n검색해 보세요',
                    )}
              </Text>
            </View>
          }
          renderItem={({ item }) => (
            <PersonRow
              testID={`share-friend-${item.username}`}
              name={displayName(item)}
              handle={item.handle}
              status={item.bio}
              imageUri={resolveProfileImageUri(item.profile_image_url)}
              online={item.is_online}
              selected={selected.has(item.user_id)}
              onPress={() => toggle(item.user_id)}
              highlight={q === '' ? null : query.trim()}
            />
          )}
        />

        <View style={styles.footer}>
          <AuthPrimaryButton
            testID="share-friend-send"
            text={sendLabel}
            enabled={count > 0}
            onPress={() => onSend(chosen)}
          />
          <Pressable
            testID="share-friend-previous"
            onPress={onClose}
            accessibilityRole="button"
            style={styles.previous}
          >
            <Text style={styles.previousLabel}>{t('Previous', '이전')}</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

/** 빈 화면 마크 · 문구 회색 — 목업 실측(채팅 "Chat created" 빈 화면과 같은 톤). */
const EMPTY_MARK = dsColor.neutral.n600;
const EMPTY_TEXT = redesignColors.onDarkMuted;

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: redesignColors.background },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingLeft: 12,
    paddingRight: 20,
    paddingTop: 8,
    paddingBottom: 12,
  },
  back: { width: 32, height: 40, alignItems: 'center', justifyContent: 'center' },
  // 목업: 어두운 각진 검색칸 · 돋보기 · 입력 중이면 오른쪽 ×.
  search: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    height: 44,
    paddingHorizontal: 14,
    borderRadius: 4,
    backgroundColor: dsColor.neutral.n600, // 디자인 시스템 input/search_bar
  },
  searchInput: {
    flex: 1,
    color: redesignColors.onDarkPrimary,
    fontSize: 16,
    fontFamily: fontFamily.regular,
    // 안드로이드 TextInput 은 기본 세로 패딩이 있어 높이 안에서 글자가 내려앉는다.
    paddingVertical: 0,
  },
  emptyFill: { flexGrow: 1 },
  empty: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 14,
    paddingHorizontal: 24,
  },
  emptyTitle: {
    marginTop: 18,
    color: EMPTY_TEXT,
    fontSize: 24,
    fontFamily: fontFamily.display,
    textAlign: 'center',
  },
  emptyBody: {
    color: EMPTY_TEXT,
    fontSize: 15,
    lineHeight: 22,
    fontFamily: fontFamily.regular,
    textAlign: 'center',
  },
  // 목록은 이 푸터 **아래로** 흐른다(목업에서 마지막 줄이 버튼에 잘려 있다).
  footer: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 8 },
  previous: { alignItems: 'center', justifyContent: 'center', height: 48 },
  previousLabel: { color: dsColor.neutral.n300, fontSize: 16, fontFamily: fontFamily.medium },
});
