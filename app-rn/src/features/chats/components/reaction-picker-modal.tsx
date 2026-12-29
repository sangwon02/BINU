import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeInsets } from '@/theme/use-safe-insets';

import { REACTION_EMOJI, REACTION_GLYPH, reactionLabel, type ReactionEmoji } from '../reactions';
import { dsColor, dsSheet } from '@/theme/design-system';

interface ReactionPickerModalProps {
  visible: boolean;
  /** 지금 내가 이미 누른 이모지 (하이라이트용). */
  mine: ReactionEmoji | null;
  onPick: (emoji: ReactionEmoji) => void;
  onClose: () => void;
}

/**
 * 롱프레스 · 리액션 (하트/체크) 선택 Modal. 두 이모지 · 취소.
 * 같은 이모지 두 번 · 취소는 부모 (nextReaction) 가 판단.
 */
export function ReactionPickerModal({ visible, mine, onPick, onClose }: ReactionPickerModalProps) {
  // Modal 은 화면 트리 밖이라 안전영역이 안 닿는다 — 하단 패딩에 더해 쓴다.
  const insets = useSafeInsets();
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable
        style={styles.backdrop}
        onPress={onClose}
        accessibilityRole="button"
        testID="reaction-picker-backdrop"
      >
        <Pressable style={[styles.card, { paddingBottom: 32 + insets.bottom }]} onPress={() => {}}>
          <Text style={styles.title}>공감</Text>
          <View style={styles.row}>
            <ReactionButton
              emoji={REACTION_EMOJI.heart}
              active={mine === REACTION_EMOJI.heart}
              onPress={() => onPick(REACTION_EMOJI.heart)}
            />
            <ReactionButton
              emoji={REACTION_EMOJI.check}
              active={mine === REACTION_EMOJI.check}
              onPress={() => onPick(REACTION_EMOJI.check)}
            />
          </View>
          <Pressable
            onPress={onClose}
            accessibilityRole="button"
            accessibilityLabel="닫기"
            testID="reaction-picker-cancel"
            style={styles.cancel}
          >
            <Text style={styles.cancelLabel}>취소</Text>
          </Pressable>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

function ReactionButton({
  emoji,
  active,
  onPress,
}: {
  emoji: ReactionEmoji;
  active: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={reactionLabel(emoji)}
      testID={`reaction-picker-${emoji}`}
      style={[styles.emojiButton, active && styles.emojiButtonActive]}
    >
      <Text style={styles.emoji}>{REACTION_GLYPH[emoji]}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'flex-end',
  },
  card: {
    backgroundColor: dsSheet.background,
    borderTopLeftRadius: dsSheet.topRadius,
    borderTopRightRadius: dsSheet.topRadius,
    paddingHorizontal: 16,
    paddingVertical: 20,
    paddingBottom: 32,
  },
  title: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '600',
    textAlign: 'center',
    marginBottom: 14,
  },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    marginBottom: 12,
  },
  emojiButton: {
    width: 72,
    height: 72,
    borderRadius: 36,
    backgroundColor: dsColor.neutral.n600,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emojiButtonActive: {
    backgroundColor: '#3A2E15',
    borderWidth: 2,
    borderColor: '#C6E96B',
  },
  emoji: { fontSize: 34 },
  cancel: {
    paddingVertical: 12,
    alignItems: 'center',
  },
  cancelLabel: { color: dsColor.neutral.n400, fontSize: 15, fontWeight: '600' },
});
