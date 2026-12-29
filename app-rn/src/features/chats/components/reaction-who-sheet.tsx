import { Image } from 'expo-image';
import { useMyBubbleColors } from '@/features/chats/my-bubble-color';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';

import { OVERLAY_TITLE_SIZE } from '@/components/action-sheet';
import { BottomSheetModal } from '@/components/bottom-sheet-modal';
import { useAvatarResolver } from '@/features/friends/use-avatar-resolver';
import { useDisplayName } from '@/features/friends/use-display-name';
import { useT } from '@/features/i18n/language-store';
import { fontFamily } from '@/theme';
import { redesignColors, redesignSurfaces } from '@/theme/redesign';
import { useSafeInsets } from '@/theme/use-safe-insets';

import {
  REACTION_GLYPH,
  REACTION_ORDER,
  reactionLabel,
  type ReactionEmoji,
  type ReactionMap,
} from '../reactions';
import { dsSheet } from '@/theme/design-system';

/** 탭 — 전체 또는 공감 하나. */
type Tab = 'all' | ReactionEmoji;

export interface ReactionWho {
  userId: string;
  emoji: ReactionEmoji;
}

/**
 * 공감을 누른 사람 목록 — `{ 사람: 공감 }` 을 공감 순서(`REACTION_ORDER`) · 나 먼저로 늘어놓는다.
 * 모르는 공감 값은 버린다(새 앱이 보낸 것).
 */
export function reactionWhoList(reactions: ReactionMap, selfId: string): ReactionWho[] {
  const list: ReactionWho[] = [];
  for (const [userId, emoji] of Object.entries(reactions)) {
    if (REACTION_ORDER.includes(emoji as ReactionEmoji)) {
      list.push({ userId, emoji: emoji as ReactionEmoji });
    }
  }
  return list.sort((a, b) => {
    const byEmoji = REACTION_ORDER.indexOf(a.emoji) - REACTION_ORDER.indexOf(b.emoji);
    if (byEmoji !== 0) return byEmoji;
    if (a.userId === selfId) return -1;
    if (b.userId === selfId) return 1;
    return a.userId.localeCompare(b.userId);
  });
}

/**
 * "공감한 사람" 시트 — 말풍선 아래 공감 칩을 **길게 누르면** 뜬다(짧게 누르기는 지금처럼 내 공감
 * 켜기/끄기). 위 탭(전체 · 공감별 인원)과 아래 사람 목록(사진 · 이름 · 누른 공감).
 *
 * 공감은 이미 메시지마다 `{ 사람: 공감 }` 으로 폰에 있다(`reactions_json`) — 서버에 묻지 않는다.
 * 일반 · 비밀 대화 모두 같은 시트다. 이름은 스레드가 주는 `nameOf`(단톡 명부 포함)를 먼저 쓰고,
 * 없으면 친구 목록으로 찾는다.
 *
 * 열렸을 때만 마운트한다 — 이름 · 사진 훅이 React Query 를 타서, 닫혀 있는 동안까지 말풍선마다
 * 조회를 붙이지 않게.
 */
export function ReactionWhoSheet({
  reactions,
  selfId,
  initial,
  nameOf,
  onClose,
}: {
  reactions: ReactionMap;
  selfId: string;
  /** 길게 누른 칩의 공감 — 그 탭으로 연다. */
  initial: ReactionEmoji;
  nameOf?: (userId: string) => string;
  onClose: () => void;
}) {
  const t = useT();
  const insets = useSafeInsets();
  const friendName = useDisplayName();
  const avatarOf = useAvatarResolver();
  const [tab, setTab] = useState<Tab>(initial);

  const all = reactionWhoList(reactions, selfId);
  const present = REACTION_ORDER.filter((e) => all.some((w) => w.emoji === e));
  const shown = tab === 'all' ? all : all.filter((w) => w.emoji === tab);
  const labelOf = (userId: string) =>
    userId === selfId ? t('Me', '나') : (nameOf ?? friendName)(userId);

  return (
    <BottomSheetModal
      onClose={onClose}
      testID="reaction-who-modal"
      closeLabel={t('Close reactions', '공감 목록 닫기')}
      sheetWrapStyle={styles.wrap}
    >
      {({ pan }) => (
        <View
          testID="reaction-who-sheet"
          style={[styles.sheet, { paddingBottom: insets.bottom + 16 }]}
        >
          <GestureDetector gesture={pan}>
            <View style={styles.handleArea} collapsable={false}>
              <View style={styles.handle} />
            </View>
          </GestureDetector>
          <Text style={styles.title}>{t('Reactions', '공감')}</Text>

          <View style={styles.tabs} accessibilityRole="tablist">
            <TabButton
              label={`${t('All', '전체')} ${all.length}`}
              selected={tab === 'all'}
              onPress={() => setTab('all')}
              testID="reaction-who-tab-all"
            />
            {present.map((emoji) => (
              <TabButton
                key={emoji}
                label={`${REACTION_GLYPH[emoji]} ${all.filter((w) => w.emoji === emoji).length}`}
                accessibilityLabel={reactionLabel(emoji)}
                selected={tab === emoji}
                onPress={() => setTab(emoji)}
                testID={`reaction-who-tab-${emoji}`}
              />
            ))}
          </View>

          <ScrollView style={styles.list} contentContainerStyle={styles.listBody}>
            {shown.map((w) => {
              const name = labelOf(w.userId);
              const avatar = avatarOf(w.userId);
              return (
                <View
                  key={w.userId}
                  style={styles.row}
                  testID={`reaction-who-row-${w.userId}`}
                  accessibilityLabel={`${name} ${reactionLabel(w.emoji)}`}
                >
                  <View style={styles.avatar}>
                    {avatar ? (
                      <Image
                        source={{ uri: avatar }}
                        style={styles.avatarImage}
                        contentFit="cover"
                      />
                    ) : (
                      <Text style={styles.initial}>{Array.from(name)[0] ?? '?'}</Text>
                    )}
                  </View>
                  <Text style={styles.name} numberOfLines={1}>
                    {name}
                  </Text>
                  <Text style={styles.glyph}>{REACTION_GLYPH[w.emoji]}</Text>
                </View>
              );
            })}
          </ScrollView>
        </View>
      )}
    </BottomSheetModal>
  );
}

function TabButton({
  label,
  selected,
  onPress,
  testID,
  accessibilityLabel,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
  testID: string;
  accessibilityLabel?: string;
}) {
  // 고른 마스티콘 색(2026-11-03) — 채팅방 안 강조색은 전부 이 색을 따른다.
  const mc = useMyBubbleColors();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="tab"
      accessibilityState={{ selected }}
      {...(accessibilityLabel !== undefined && { accessibilityLabel })}
      testID={testID}
      style={[styles.tab, selected && [styles.tabSelected, { backgroundColor: mc.background }]]}
    >
      <Text
        style={[styles.tabLabel, selected && [styles.tabLabelSelected, { color: mc.headline }]]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

const AVATAR = 36;

const styles = StyleSheet.create({
  wrap: { maxHeight: '70%' },
  // 다른 시트(첨부 · 미리보기)와 같은 서피스 · 모서리 · 그랩바.
  sheet: {
    backgroundColor: dsSheet.background,
    borderTopLeftRadius: dsSheet.topRadius,
    borderTopRightRadius: dsSheet.topRadius,
    paddingHorizontal: 20,
    paddingTop: 4,
    flexShrink: 1,
  },
  handleArea: { alignSelf: 'stretch', alignItems: 'center', paddingVertical: 8 },
  handle: {
    ...dsSheet.handle,
  },
  title: {
    marginTop: 16,
    color: redesignColors.onDarkPrimary,
    fontSize: OVERLAY_TITLE_SIZE,
    fontFamily: fontFamily.display,
  },
  tabs: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 16 },
  tab: {
    paddingHorizontal: 12,
    height: 32,
    borderRadius: 16,
    justifyContent: 'center',
    backgroundColor: redesignSurfaces.raised,
  },
  tabSelected: { backgroundColor: redesignColors.lime },
  tabLabel: { color: redesignColors.onDarkPrimary, fontSize: 14, fontFamily: fontFamily.medium },
  tabLabelSelected: { color: redesignColors.ctaText },
  list: { marginTop: 12, flexShrink: 1 },
  listBody: { paddingBottom: 4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, height: 52 },
  avatar: {
    width: AVATAR,
    height: AVATAR,
    borderRadius: AVATAR / 2,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: redesignSurfaces.field,
  },
  avatarImage: { width: AVATAR, height: AVATAR },
  initial: { color: redesignColors.onDarkPrimary, fontSize: 15, fontFamily: fontFamily.semibold },
  name: {
    flex: 1,
    color: redesignColors.onDarkPrimary,
    fontSize: 15,
    fontFamily: fontFamily.medium,
  },
  glyph: { fontSize: 20 },
});
