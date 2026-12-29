import { useMasticonColor } from '@/features/chats/my-bubble-color';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import {
  BUBBLE_AVATAR,
  BUBBLE_AVATAR_GAP,
  BUBBLE_GAP,
  THREAD_PAD_X,
} from '@/features/chats/bubble-metrics';
import { fontFamily } from '@/theme';
import { redesignColors } from '@/theme/redesign';

import {
  REACTION_GLYPH,
  REACTION_ORDER,
  reactionLabel,
  summarize,
  type ReactionEmoji,
  type ReactionMap,
} from '../reactions';

import { ReactionWhoSheet } from './reaction-who-sheet';

interface ReactionRowProps {
  /**
   * 말풍선이 '눌러서 보기' 로 가려져 있다 — 칩도 숨긴다(2026-11-06). 공감이 붙어 있으면 무슨 반응을
   * 받은 글인지 드러나고, 가린 말풍선 밑에 칩만 떠 있게 된다.
   */
  hidden?: boolean;
  reactions: ReactionMap;
  selfId: string;
  /** 내 말풍선이면 칩을 오른쪽에 붙인다(말풍선과 같은 쪽). */
  mine: boolean;
  /**
   * 칩을 누르면 그 이모지로 내 반응을 추가/해제한다(2026-09-29 목업 "Reaction Chip 선택 시
   * 해당 Emoji 의 반응 추가/해제"). 안 주면 칩은 눌리지 않는 표시만 한다.
   */
  onToggle?: (emoji: ReactionEmoji) => void;
  /**
   * 사람 이름 — 칩을 **길게 누르면** 뜨는 "공감한 사람" 시트가 쓴다. 단톡은 방 명부를 포함한 이름
   * 찾기를 넘긴다(친구가 아닌 멤버도 이름이 나오게). 안 주면 친구 목록으로 찾는다.
   */
  nameOf?: (userId: string) => string;
}

/**
 * 말풍선 아래 반응 요약 — 2026-09-29 목업: 같은 이모지는 칩 하나로 모아 "이모지 + 인원 수".
 * 아무도 안 눌렀으면 아무것도 그리지 않는다. 순서는 시트와 같은 `REACTION_ORDER`.
 *
 * 2026-10-15 목업: 칩은 말풍선 **바깥 아래**, 말풍선 행과 형제인 별도 줄이다. 말풍선 안에
 * 두면 칩 줄이 말풍선을 키우고, 행 안(말풍선 열)에 두면 옆의 시각이 말풍선 바닥이 아니라
 * 칩 바닥에 붙는다. 그래서 스레드가 말풍선 행 **다음**에 이 줄을 놓고, 가로 위치는 여기서
 * 말풍선 가장자리에 맞춘다 — 상대 쪽은 아바타 칸만큼 들여 쓴다.
 */
export function ReactionRow({
  reactions,
  selfId,
  mine,
  onToggle,
  nameOf,
  hidden = false,
}: ReactionRowProps) {
  // 길게 누른 칩 — 값이 있으면 "공감한 사람" 시트가 그 공감 탭으로 열려 있다.
  const [who, setWho] = useState<ReactionEmoji | null>(null);
  const accent = useMasticonColor();
  const summary = summarize(reactions, selfId);
  const present = REACTION_ORDER.filter((emoji) => summary.counts[emoji] > 0);
  if (hidden || present.length === 0) return null;

  return (
    <View style={[styles.row, mine ? styles.rowMine : styles.rowTheirs]}>
      {present.map((emoji) => {
        const count = summary.counts[emoji];
        const isMine = summary.mine === emoji;
        return (
          <Pressable
            key={emoji}
            testID={`reaction-chip-${emoji}`}
            onPress={() => onToggle?.(emoji)}
            // 누가 눌렀는지 — 일반 · 비밀 대화 모두(2026-10-28).
            onLongPress={() => setWho(emoji)}
            delayLongPress={300}
            accessibilityRole={onToggle ? 'button' : 'text'}
            accessibilityLabel={`${reactionLabel(emoji)} ${count}`}
            accessibilityState={{ selected: isMine }}
            hitSlop={4}
            style={styles.chip}
          >
            <Text style={styles.glyph}>{REACTION_GLYPH[emoji]}</Text>
            <Text style={[styles.count, { color: accent }]}>{count}</Text>
          </Pressable>
        );
      })}
      {who !== null ? (
        <ReactionWhoSheet
          reactions={reactions}
          selfId={selfId}
          initial={who}
          {...(nameOf && { nameOf })}
          onClose={() => setWho(null)}
        />
      ) : null}
    </View>
  );
}

/** 목업 실측(375pt 프레임): 칩 높이 18 · 바탕 #232321 · 라임 숫자 · 칩 사이 6. */
const styles = StyleSheet.create({
  // 말풍선 행이 위아래로 BUBBLE_GAP/2 씩 갖는다(margin 은 안 겹친다) — 위는 1 을 더해 말풍선과
  // 6 띄우고, 아래로 같은 BUBBLE_GAP/2 를 둬서 다음 행과의 간격이 칩이 없을 때와 같게 한다.
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 1,
    marginBottom: BUBBLE_GAP / 2,
  },
  rowMine: { justifyContent: 'flex-end', paddingHorizontal: THREAD_PAD_X },
  rowTheirs: {
    justifyContent: 'flex-start',
    paddingLeft: THREAD_PAD_X + BUBBLE_AVATAR + BUBBLE_AVATAR_GAP,
    paddingRight: THREAD_PAD_X,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    height: 18,
    paddingHorizontal: 5,
    borderRadius: 3,
    backgroundColor: redesignColors.surface,
  },
  glyph: { fontSize: 10 },
  count: { fontSize: 10, fontFamily: fontFamily.medium, color: redesignColors.lime },
});
