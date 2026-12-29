import { useState } from 'react';
import { useMyBubbleColors } from '@/features/chats/my-bubble-color';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { LucideIcon } from '@/components/icons/lucide-icon';
import { MASTICON_COLOR, type MasticonId } from '@/features/chats/veil-masticon';
import { translate } from '@/features/i18n/language-store';
import { figmaNeutral, redesignColors } from '@/theme/redesign';

import { STICKER_PACKS, type StickerDef, type StickerPack } from './sticker-catalog';
import { StickerThumb, StickerView } from './sticker-view';

/** 키보드 자리에 올라오는 이모티콘 판의 높이 — 보통 키보드 높이쯤. */
export const STICKER_PANEL_HEIGHT = 264;

/** 마지막으로 연 캐릭터 — 판을 다시 열면 거기서 시작한다(앱이 켜져 있는 동안). */
let lastPackId: string = STICKER_PACKS[0]?.id ?? 'masticon';

/**
 * 이모티콘 판 — 입력창의 😊 를 누르면 키보드 자리에 올라온다. 위 줄에서 **캐릭터**(라임 · 핑크 ·
 * 주황 · 문어)를 고르고, 아래에서 그 캐릭터의 **모션**을 고른다. 고르면 입력창 위에 크게 미리
 * 보여 주고(`StickerDraftBar`), 입력창 보내기로 보낸다 — 잘못 눌러 바로 가지 않게(카톡과 같다).
 */
export function StickerPanel({
  onPick,
  bottomInset = 0,
}: {
  onPick: (def: StickerDef, pack: string) => void;
  bottomInset?: number;
}) {
  const [packId, setPackId] = useState(lastPackId);
  const pack = STICKER_PACKS.find((p) => p.id === packId) ?? STICKER_PACKS[0];
  const choose = (id: string) => {
    lastPackId = id;
    setPackId(id);
  };
  return (
    <View
      style={[
        styles.panel,
        { height: STICKER_PANEL_HEIGHT + bottomInset, paddingBottom: bottomInset },
      ]}
      testID="sticker-panel"
    >
      {/* 탭이 화면 폭보다 많다(캐릭터 9 · 내 아바타 · 고양이) — 옆으로 밀어 본다. */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.tabsBar}
        contentContainerStyle={styles.tabs}
        accessibilityRole="tablist"
      >
        {STICKER_PACKS.map((p) => (
          <CharacterTab key={p.id} pack={p} selected={p.id === pack?.id} onPress={choose} />
        ))}
      </ScrollView>
      {pack ? (
        <ScrollView contentContainerStyle={styles.grid}>
          {pack.stickers.map((def) => (
            <Pressable
              key={def.id}
              onPress={() => onPick(def, pack.id)}
              accessibilityRole="button"
              accessibilityLabel={`${translate('Sticker', '이모티콘')} ${def.label}`}
              testID={`sticker-${pack.id}-${def.id}`}
              style={({ pressed }) => [styles.cell, pressed && styles.cellPressed]}
            >
              <StickerThumb def={def} color={MASTICON_COLOR[pack.tint]} size={44} />
            </Pressable>
          ))}
        </ScrollView>
      ) : null}
    </View>
  );
}

/** 캐릭터 고르기 — 그 캐릭터의 첫 모션을 작게. 고른 캐릭터는 아래에 밑줄. */
function CharacterTab({
  pack,
  selected,
  onPress,
}: {
  pack: StickerPack;
  selected: boolean;
  onPress: (id: string) => void;
}) {
  // 고른 마스티콘 색(2026-11-03) — 채팅방 안 강조색은 전부 이 색을 따른다.
  const mc = useMyBubbleColors();
  const first = pack.stickers[0];
  return (
    <Pressable
      onPress={() => onPress(pack.id)}
      accessibilityRole="tab"
      accessibilityLabel={pack.label}
      accessibilityState={{ selected }}
      testID={`sticker-tab-${pack.id}`}
      style={[styles.tab, selected && [styles.tabSelected, { borderBottomColor: mc.background }]]}
    >
      {first ? (
        <StickerThumb def={first} color={MASTICON_COLOR[pack.tint]} size={26} hideLabel />
      ) : null}
    </Pressable>
  );
}

/**
 * 고른 이모티콘 미리보기 — 입력창 바로 위. 보내기는 입력창의 전송 버튼으로 한다(글을 같이 썼으면
 * 이모티콘 → 글 순서로 둘 다 간다). ✕ 로 취소.
 */
export function StickerDraftBar({
  pack,
  def,
  tint,
  onCancel,
}: {
  pack: string;
  def: StickerDef;
  tint: MasticonId;
  onCancel: () => void;
}) {
  return (
    <View style={styles.draft} testID="sticker-draft">
      <Pressable
        onPress={onCancel}
        hitSlop={10}
        accessibilityRole="button"
        accessibilityLabel={translate('Cancel sticker', '이모티콘 취소')}
        testID="sticker-draft-cancel"
        style={styles.draftClose}
      >
        <LucideIcon name="closeX" size={18} color={figmaNeutral.n300} strokeWidth={2} />
      </Pressable>
      {/* 보내기는 입력창의 전송 버튼이 한다 — 미리보기 그림은 누르면 다시 움직이기만. */}
      {/* 키를 바꿔 고를 때마다 처음부터 다시 움직인다. */}
      <StickerView
        key={`${pack}/${def.id}`}
        sticker={{ pack, id: def.id, tint }}
        size={72}
        testID="sticker-draft-preview"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  panel: {
    backgroundColor: figmaNeutral.n700,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: figmaNeutral.n600,
  },
  tabsBar: {
    flexGrow: 0,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: figmaNeutral.n600,
  },
  tabs: {
    flexDirection: 'row',
    gap: 4,
    paddingHorizontal: 12,
    paddingTop: 8,
  },
  tab: {
    width: 52,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderBottomWidth: 2,
    borderBottomColor: 'transparent',
  },
  tabSelected: { borderBottomColor: redesignColors.lime },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    paddingHorizontal: 8,
    paddingTop: 6,
    paddingBottom: 12,
  },
  cell: {
    width: '25%',
    alignItems: 'center',
    paddingVertical: 10,
    borderRadius: 8,
  },
  cellPressed: { backgroundColor: figmaNeutral.n600 },
  draft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 8,
    backgroundColor: figmaNeutral.n700,
  },
  draftClose: { padding: 4 },
});
