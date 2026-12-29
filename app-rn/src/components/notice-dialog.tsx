import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';

import { OVERLAY_TITLE_SIZE } from '@/components/action-sheet';
import { UiIcon } from '@/components/icons/ui-icons';
import { useT } from '@/features/i18n/language-store';
import { fontFamily } from '@/theme';
import { redesignColors } from '@/theme/redesign';
import { dsColor, dsType } from '@/theme/design-system';

/**
 * 2026-09-25 목업의 **안내 창** — 제목(Michroma) + 오른쪽 `×`, 글머리표 목록 상자,
 * 라임 확인 버튼 하나.
 *
 * 카드 껍데기(반경 · 여백 · 제목 크기 · `×`)는 {@link ConfirmDialog} 와 같은 값이다 —
 * 두 창이 연달아 뜨는 흐름에서 카드 크기가 갈리면 안 된다. 다만 이 창은 **묻지 않고
 * 알리기만** 해서 버튼이 하나고, 그래서 색도 빨강이 아니라 "이걸 누르세요" 라임이다.
 *
 * 닫는 길(`×` · 버튼 · 바깥 · 안드로이드 백)은 전부 같은 `onDismiss` 다 — 알림을
 * 읽었는지는 묻지 않는다.
 */

export interface NoticeDialogProps {
  visible: boolean;
  title: string;
  /** 글머리표 한 줄씩. `•` 는 이 컴포넌트가 붙인다. */
  items: readonly string[];
  confirmLabel?: string;
  /** testID 앞머리 — 카드는 `${prefix}-dialog`, 버튼은 `-close`/`-confirm`. */
  testIDPrefix: string;
  closeLabel?: string;
  onDismiss: () => void;
  /** 확인 버튼만 따로 — 없으면 `onDismiss`(예전 그대로). */
  onConfirm?: () => void;
  /** false 면 닫을 수 없다: `×` 를 숨기고 바깥 · 안드로이드 백을 막는다(필수 업데이트). 기본 true. */
  dismissible?: boolean;
}

export function NoticeDialog({
  visible,
  title,
  items,
  confirmLabel,
  testIDPrefix,
  closeLabel: closeLabelProp,
  onDismiss,
  onConfirm,
  dismissible = true,
}: NoticeDialogProps) {
  const t = useT();
  const closeLabel = closeLabelProp ?? t('Close', '닫기');
  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={dismissible ? onDismiss : () => {}}
    >
      <Pressable
        testID={`${testIDPrefix}-backdrop`}
        style={styles.backdrop}
        accessibilityRole="button"
        accessibilityLabel={closeLabel}
        disabled={!dismissible}
        onPress={onDismiss}
      >
        {/* 카드를 누른 것이 백드롭까지 올라가면 읽다가 창이 닫힌다. */}
        <Pressable testID={`${testIDPrefix}-dialog`} style={styles.card} onPress={() => {}}>
          <View style={styles.header}>
            <Text style={styles.title}>{title}</Text>
            {dismissible && (
              <Pressable
                testID={`${testIDPrefix}-close`}
                accessibilityRole="button"
                accessibilityLabel={closeLabel}
                hitSlop={10}
                onPress={onDismiss}
              >
                <UiIcon name="x" size={22} color={redesignColors.onDarkPrimary} />
              </Pressable>
            )}
          </View>

          <View style={styles.box}>
            {items.map((item) => (
              <View key={item} style={styles.item}>
                <Text style={styles.itemText}>•</Text>
                <Text style={[styles.itemText, styles.itemBody]}>{item}</Text>
              </View>
            ))}
          </View>

          <Pressable
            testID={`${testIDPrefix}-confirm`}
            accessibilityRole="button"
            onPress={onConfirm ?? onDismiss}
            style={styles.button}
          >
            <Text style={styles.buttonText}>{confirmLabel ?? t('Got it', '확인')}</Text>
          </Pressable>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

/** 목록 상자 — 목업 스포이드 #2D302F. 카드(surface)보다 한 단계 밝다. */
const BOX_BG = dsColor.neutral.n600;
/**
 * 목록 글자. 목업에서 가장 밝은 픽셀이 #BFC1C2 인데 안티에일리어싱으로 깎인 값이라
 * 실제 글자색은 그보다 약간 밝다 — `onDarkSecondary`(#AAAAAA)면 목업보다 흐리다.
 */
const ITEM_TEXT = dsColor.neutral.n200;

const styles = StyleSheet.create({
  // 여백 · 카드 값은 ConfirmDialog 와 같다(목업 실측도 카드 좌우 ≈18pt 로 같다).
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.6)',
    justifyContent: 'center',
    padding: 20,
  },
  card: {
    backgroundColor: redesignColors.surface,
    // 2026-11-02 디자인 시스템 contents_modal: 카드 · 안쪽 상자 · 버튼 모두 둥글기 8.
    borderRadius: 8,
    padding: 20,
    // 목업 실측: 제목줄 → 상자 ≈ 상자 → 버튼 ≈ 22pt.
    gap: 22,
  },
  header: { flexDirection: 'row', alignItems: 'center' },
  title: {
    flex: 1,
    color: redesignColors.onDarkPrimary,
    fontSize: OVERLAY_TITLE_SIZE,
    fontFamily: fontFamily.display,
  },
  box: {
    backgroundColor: BOX_BG,
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 16,
    gap: 10,
  },
  item: { flexDirection: 'row', gap: 6 },
  itemText: {
    color: ITEM_TEXT,
    fontSize: 14,
    lineHeight: 20,
    fontFamily: fontFamily.regular,
  },
  // flex: 1 이라 긴 줄이 `•` 아래로 파고들지 않고 글자 칸 안에서 접힌다.
  itemBody: { flex: 1 },
  button: {
    height: 44,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: redesignColors.ctaBackground,
  },
  buttonText: { ...dsType.ko.bodyMedium14, color: redesignColors.ctaText },
});
