import { router } from 'expo-router';
import { useMemo, useRef, useState } from 'react';
import { FlatList, Keyboard, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import type { FriendSummary } from '@/api/schemas/friends';
import { SearchBackIcon, SearchClearIcon, SearchIcon } from '@/components/icons/search-icon';
import { PersonRow } from '@/features/friends/components/friend-row';
import { memberKey } from '@/features/friends/friend-groups-model';
import { displayName } from '@/features/friends/friends-model';
import { useT } from '@/features/i18n/language-store';
import { resolveProfileImageUri } from '@/features/profile/profile-utils';
import { fontFamily } from '@/theme';
import { dsColor, dsType } from '@/theme/design-system';

export interface PeoplePickerScreenProps {
  /** Michroma 제목. `\n` 이 그대로 줄바꿈이다. */
  title: string;
  /** 제목 아래 한 줄 — 무엇을 고르는 화면인지 제목만으로 모를 때. */
  subtitle?: string;
  /** 화면 testID 앞머리 — `-root` · `-search` · `-empty` · `-continue` · `-previous` 가 붙는다. */
  testIDPrefix: string;
  /** 목록 한 줄의 testID 앞머리 — 뒤에 `-<username>` 이 붙는다. */
  rowTestIDPrefix: string;
  /** 고를 수 있는 사람. 누구를 띄울지는 화면마다 달라서 부르는 쪽이 정한다. */
  candidates: readonly FriendSummary[];
  /**
   * 서로 추가한 친구의 username(소문자) — 이 사람들만 접속 배지를 그린다. 한쪽으로 추가한 사람의 접속
   * 상태는 서버가 안 알려 줘서, 회색 배지를 그리면 "오프라인" 으로 읽힌다(`PersonRow.showPresence`).
   */
  mutualUsernames: ReadonlySet<string>;
  /** 목록을 받는 중이면 빈 안내를 그리지 않는다. */
  isLoading: boolean;
  /** 고를 사람이 없을 때의 안내. */
  emptyMessage: string;
  /** 아래 버튼 글자. 없으면 `계속`. */
  continueLabel?: string;
  /**
   * 처음부터 체크해 둘 사람(`memberKey`). `candidates` 가 나중에 늘어도 체크가 따라간다 — 한쪽으로 추가한
   * 사람은 친구 목록보다 늦게 오는데, 그 사이 체크가 비면 편집 화면에서 빠진 사람으로 저장된다.
   */
  initialSelected?: Iterable<string>;
  /** 아무도 안 골라도 버튼을 누를 수 있다 — 멤버 편집처럼 전부 빼는 것도 답인 화면. */
  allowEmpty?: boolean;
  /** 고른 사람을 넘긴다. `allowEmpty` 가 아니면 아무도 안 골랐을 때 불리지 않는다. */
  onContinue: (chosen: FriendSummary[]) => void;
}

/**
 * 사람 고르기 화면 — Figma 3593:40379 (2026-11-03). Invite Members · 1:1 방의 `친구 추가` · 친구 그룹 멤버 편집이
 * 쓴다.
 *
 * 채팅 만들기의 Select Contacts(`friend-picker/[mode]`)와 같은 모양이다: Michroma 제목 · 검색 ·
 * 체크박스 목록 · Continue / Previous. 뒤로가기 버튼은 없다 — 되돌아가는 길은 Previous 다.
 *
 * ## 검색 모드 (Figma 3593:40429)
 *
 * 검색칸을 누르면 제목과 Continue / Previous 가 빠지고, 맨 위가 [뒤로 ‹] + 검색칸(오른쪽 X) 한 줄이
 * 된다 — 키보드 위에 목록이 더 많이 보이게. 고른 체크는 그대로 남는다. ‹ 는 검색을 끝내고(검색어
 * 비움) 원래 화면으로, X 는 검색어만 지운다.
 */
export function PeoplePickerScreen({
  title,
  subtitle,
  testIDPrefix,
  rowTestIDPrefix,
  candidates,
  mutualUsernames,
  isLoading,
  emptyMessage,
  continueLabel,
  initialSelected,
  allowEmpty = false,
  onContinue,
}: PeoplePickerScreenProps) {
  const t = useT();
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const inputRef = useRef<TextInput>(null);
  const endSearch = () => {
    setQuery('');
    setSearching(false);
    inputRef.current?.blur();
    Keyboard.dismiss();
  };
  /** 고른 사람의 `memberKey` — 넘기는 건 `chosen` 이라 대소문자가 달라도 원래 username 이 나간다. */
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set(initialSelected));

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q === '') return candidates;
    return candidates.filter(
      (f) =>
        f.nickname.toLowerCase().includes(q) ||
        f.username.toLowerCase().includes(q) ||
        (f.handle ?? '').toLowerCase().includes(q),
    );
  }, [candidates, query]);

  const chosen = useMemo(
    () => candidates.filter((f) => selected.has(memberKey(f.username))),
    [candidates, selected],
  );
  const canContinue = allowEmpty || chosen.length > 0;

  const toggle = (username: string) =>
    setSelected((prev) => {
      const key = memberKey(username);
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  return (
    <SafeAreaView style={styles.root} edges={['top', 'bottom']} testID={`${testIDPrefix}-root`}>
      {searching ? null : <Text style={styles.title}>{title}</Text>}
      {searching || subtitle === undefined ? null : (
        <Text style={styles.subtitle} numberOfLines={1}>
          {subtitle}
        </Text>
      )}

      <View style={[styles.searchRow, searching && styles.searchRowActive]}>
        {searching ? (
          <Pressable
            testID={`${testIDPrefix}-search-back`}
            onPress={endSearch}
            accessibilityRole="button"
            accessibilityLabel={t('Back', '뒤로')}
            style={styles.searchBack}
          >
            <SearchBackIcon color={dsColor.neutral.n300} />
          </Pressable>
        ) : null}
        <View style={styles.search}>
          <SearchIcon color={dsColor.neutral.n500} />
          <TextInput
            ref={inputRef}
            testID={`${testIDPrefix}-search`}
            onFocus={() => setSearching(true)}
            style={styles.searchInput}
            value={query}
            onChangeText={setQuery}
            placeholder={t('Search contacts', '연락처 검색')}
            placeholderTextColor={dsColor.neutral.n400}
            autoCorrect={false}
            autoCapitalize="none"
            // Figma 3593:40429 의 커서 — Accent Blue 500.
            cursorColor={dsColor.accent.blue.a500}
            selectionColor={dsColor.accent.blue.a500}
          />
          {searching ? (
            <Pressable
              testID={`${testIDPrefix}-search-clear`}
              onPress={() => setQuery('')}
              accessibilityRole="button"
              accessibilityLabel={t('Clear search', '검색어 지우기')}
              hitSlop={10}
            >
              <SearchClearIcon color={dsColor.neutral.n300} />
            </Pressable>
          ) : null}
        </View>
      </View>

      <FlatList
        data={filtered}
        keyExtractor={(friend) => friend.username}
        keyboardShouldPersistTaps="handled"
        ListEmptyComponent={
          isLoading ? null : (
            <Text style={styles.empty} testID={`${testIDPrefix}-empty`}>
              {emptyMessage}
            </Text>
          )
        }
        renderItem={({ item }) => (
          <PersonRow
            testID={`${rowTestIDPrefix}-${item.username}`}
            name={displayName(item)}
            handle={item.handle}
            status={item.bio}
            imageUri={resolveProfileImageUri(item.profile_image_url)}
            online={item.is_online}
            showPresence={mutualUsernames.has(item.username.toLowerCase())}
            selected={selected.has(memberKey(item.username))}
            nameFirst
            onPress={() => toggle(item.username)}
            highlight={query.trim() === '' ? null : query.trim()}
          />
        )}
      />

      {/* 목록은 이 푸터 **아래로** 흐른다(Figma 에서 마지막 줄이 버튼에 잘려 있다).
          검색 모드에서는 빠진다 — 키보드 위를 목록에 내준다. */}
      {searching ? null : (
        <View style={styles.footer}>
          <Pressable
            testID={`${testIDPrefix}-continue`}
            onPress={() => {
              if (canContinue) onContinue(chosen);
            }}
            disabled={!canContinue}
            accessibilityRole="button"
            accessibilityState={{ disabled: !canContinue }}
            style={[styles.continue, !canContinue && styles.continueDisabled]}
          >
            <Text style={styles.continueLabel} numberOfLines={1}>
              {continueLabel ?? t('Continue', '계속')}
            </Text>
          </Pressable>
          <Pressable
            testID={`${testIDPrefix}-previous`}
            onPress={() => router.back()}
            accessibilityRole="button"
            hitSlop={8}
          >
            <Text style={styles.previousLabel}>{t('Previous', '이전')}</Text>
          </Pressable>
        </View>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: dsColor.neutral.n800 },
  // Michroma 44 라임 · 안쪽 20 · 두 줄("Invite / Members").
  title: {
    padding: 20,
    color: dsColor.primary.p300,
    fontSize: 44,
    lineHeight: 44 * 1.4,
    fontFamily: fontFamily.display,
  },
  // 제목의 아래 안쪽 20 을 조금 끌어올려 제목에 붙인다.
  subtitle: {
    ...dsType.ko.bodyRegular16,
    color: dsColor.neutral.n300,
    paddingHorizontal: 20,
    marginTop: -12,
    paddingBottom: 12,
  },
  // 검색: 바깥 20 × 8 · 칸 Neutral 700 · 모서리 8 · 안쪽 12 × 10 · 사이 8 · R 18.
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 20,
    paddingVertical: 8,
  },
  // 검색 모드 줄: 왼쪽 12(뒤로 버튼이 6 을 더 가진다) · 오른쪽 20 · 사이 8.
  searchRowActive: { paddingLeft: 12 },
  searchBack: { padding: 6 },
  search: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 8,
    backgroundColor: dsColor.neutral.n700,
  },
  searchInput: {
    flex: 1,
    ...dsType.ko.titleMedium18,
    color: dsColor.neutral.n100,
    // 안드로이드 TextInput 의 기본 세로 패딩을 지운다 — 칸 높이가 Figma 보다 커진다.
    paddingVertical: 0,
  },
  empty: {
    ...dsType.ko.bodyRegular16,
    color: dsColor.neutral.n400,
    textAlign: 'center',
    paddingVertical: 40,
    paddingHorizontal: 20,
  },
  // 버튼 묶음: 좌우 20 · 사이 20 · 아래 40(그 아래 홈 바는 safe-area).
  footer: {
    paddingHorizontal: 20,
    paddingTop: 8,
    paddingBottom: 40,
    gap: 20,
    alignItems: 'center',
  },
  continue: {
    alignSelf: 'stretch',
    paddingHorizontal: 8,
    paddingVertical: 14,
    borderRadius: 4,
    alignItems: 'center',
    backgroundColor: dsColor.primary.p300,
  },
  // Figma 의 회색 Continue = 아직 아무도 안 고른 상태. 고르면 라임으로 켜진다.
  continueDisabled: { backgroundColor: dsColor.neutral.n400 },
  continueLabel: { ...dsType.ko.titleStrong18, color: dsColor.neutral.n800 },
  previousLabel: { ...dsType.ko.titleMedium18, color: dsColor.neutral.n300 },
});
