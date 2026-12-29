import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';

import { OVERLAY_TITLE_SIZE } from '@/components/action-sheet';
import { UiIcon } from '@/components/icons/ui-icons';
import { useT } from '@/features/i18n/language-store';
import { fontFamily } from '@/theme';
import { redesignColors, redesignSurfaces } from '@/theme/redesign';
import { dsColor, dsType } from '@/theme/design-system';

/**
 * 2026-08 목업의 **되돌릴 수 없는 동작 확인 창** 공통 몸통 — 제목(Michroma) +
 * 오른쪽 `×`, 안내 문단, 그리고 등폭 두 버튼(어두운 Cancel · 빨간 확인).
 *
 * 원래 이 모양은 로그아웃 확인(`SignOutDialog`) 안에만 있었는데, 친구 삭제 확인
 * (`Delete Contact`)이 목업에서 **글자만 다른 같은 카드**라 두 번째 사본이 생길
 * 참이었다. 창을 복사하면 카드 반경·버튼 높이·빨강 값이 화면마다 조용히 갈린다
 * (`components/action-sheet.tsx` 를 뽑은 것과 같은 이유). 그래서 껍데기를 여기로
 * 올리고, `SignOutDialog` 는 이 컴포넌트를 감싸는 얇은 껍질로 남겼다.
 *
 * ⚠️ 확인 버튼이 라임이 아니라 **빨강**인 것은 목업의 규칙이다. 라임은 이 앱에서
 * "이걸 누르세요" 색이라 지우는 동작에 쓰면 안 된다.
 */

export interface ConfirmDialogProps {
  visible: boolean;
  title: string;
  /** 안내 문단. 목업대로 줄을 끊고 싶으면 문자열 안에 `\n` 을 명시해라(JSX 개행은 접힌다). */
  body: string;
  /** 확인 버튼 글자 — 목업은 동작 이름을 그대로 쓴다("Delete", "Sign Out"). */
  confirmLabel: string;
  /** 진행 중일 때의 확인 버튼 글자("Deleting…"). 없으면 `confirmLabel` 그대로. */
  pendingLabel?: string;
  cancelLabel?: string;
  /** 진행 중 — 두 버튼과 `×`, 안드로이드 뒤로가기까지 모두 잠근다(중복 선택 방지). */
  isPending?: boolean;
  /** testID 앞머리 — 카드는 `${prefix}-dialog`, 버튼은 `-close`/`-cancel`/`-confirm`. */
  testIDPrefix: string;
  /** `×` 의 스크린리더 라벨. 기본값은 "Close" · "닫기"(표시 언어에 따라). */
  closeLabel?: string;
  onConfirm: () => void;
  onDismiss: () => void;
}

export function ConfirmDialog({
  visible,
  title,
  body,
  confirmLabel,
  pendingLabel,
  cancelLabel,
  isPending,
  testIDPrefix,
  closeLabel: closeLabelProp,
  onConfirm,
  onDismiss,
}: ConfirmDialogProps) {
  const t = useT();
  const closeLabel = closeLabelProp ?? t('Close', '닫기');
  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      // ⚠️ 안드로이드 뒤로가기도 진행 중에는 막는다. 여기서 닫혀 버리면 화면은
      // 돌아왔는데 동작은 그대로 진행되는, 사용자가 이해할 수 없는 상태가 된다.
      onRequestClose={isPending ? () => {} : onDismiss}
    >
      {/* 바깥을 누르면 **취소**로 친다 — `×` · Cancel 과 같은 방향이라,
          미끈하게 새어나간 탭이 지우는 쪽으로 가는 일은 없다.
          단 진행 중(`isPending`)에는 이 길도 잠긴다 — 화면만 돌아오고 동작은
          그대로 진행되는 상태를 막는 `onRequestClose` 와 같은 이유다. */}
      <Pressable
        testID={`${testIDPrefix}-backdrop`}
        style={styles.backdrop}
        accessibilityRole="button"
        accessibilityLabel={closeLabel}
        disabled={isPending}
        onPress={onDismiss}
      >
        {/* 카드를 누른 것이 백드롭까지 올라가면 문구를 읽다가 창이 닫힌다. */}
        <Pressable testID={`${testIDPrefix}-dialog`} style={styles.card} onPress={() => {}}>
          <View style={styles.header}>
            <Text style={styles.title}>{title}</Text>
            <Pressable
              testID={`${testIDPrefix}-close`}
              accessibilityRole="button"
              accessibilityLabel={closeLabel}
              hitSlop={10}
              disabled={isPending}
              onPress={onDismiss}
            >
              <UiIcon name="x" size={22} color={redesignColors.onDarkPrimary} />
            </Pressable>
          </View>

          <Text style={styles.body}>{body}</Text>

          <View style={styles.actions}>
            <Pressable
              testID={`${testIDPrefix}-cancel`}
              accessibilityRole="button"
              accessibilityState={{ disabled: !!isPending }}
              disabled={isPending}
              onPress={onDismiss}
              style={[styles.button, styles.buttonCancel, isPending ? styles.buttonMuted : null]}
            >
              <Text style={styles.buttonCancelText}>{cancelLabel ?? t('Cancel', '취소')}</Text>
            </Pressable>
            <Pressable
              testID={`${testIDPrefix}-confirm`}
              accessibilityRole="button"
              accessibilityState={{ disabled: !!isPending }}
              disabled={isPending}
              onPress={onConfirm}
              style={[styles.button, styles.buttonDanger, isPending ? styles.buttonMuted : null]}
            >
              <Text style={styles.buttonDangerText}>
                {isPending ? (pendingLabel ?? confirmLabel) : confirmLabel}
              </Text>
            </Pressable>
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

/**
 * 파괴적 CTA 채움색. 경고 **문구**에 쓰는 #FE5151 보다 한 단계 부드럽다 — 버튼만큼
 * 넓은 면을 #FE5151 로 칠하면 검정 화면에서 그것만 튀어나와, 취소보다 확인 쪽으로
 * 손이 먼저 간다. 지우는 버튼이 가져야 할 무게가 아니다.
 */
const DANGER_CTA = dsColor.accent.red.a500;

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.6)',
    justifyContent: 'center',
    padding: 20,
  },
  // 2026-11-02 디자인 시스템 modal(Figma 2087:3401): 카드 Neutral 700 · 둥글기 8, 버튼은
  // medium(높이 44 · 둥글기 8 · Medium 14). 옛 값은 카드·버튼 모두 4 · 버튼 52.
  card: {
    backgroundColor: redesignColors.surface,
    borderRadius: 8,
    padding: 20,
    gap: 12,
  },
  header: { flexDirection: 'row', alignItems: 'center' },
  // 편집 시트 · 변경 창과 **같은** Michroma 20. 목업 실측과도 맞는다 — "Sign Out"
  // 8글자가 118pt 이고 8 × 0.74em = 5.92em 이므로 em = 20 이다.
  title: {
    flex: 1,
    color: redesignColors.onDarkPrimary,
    fontSize: OVERLAY_TITLE_SIZE,
    fontFamily: fontFamily.display,
  },
  body: {
    color: redesignColors.onDarkSecondary,
    fontSize: 15,
    lineHeight: 23,
    fontFamily: fontFamily.regular,
  },
  actions: { flexDirection: 'row', gap: 12, marginTop: 8 },
  button: {
    flex: 1,
    height: 44,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonMuted: { opacity: 0.6 },
  buttonCancel: { backgroundColor: redesignSurfaces.raised },
  buttonCancelText: { ...dsType.ko.bodyMedium14, color: redesignColors.onDarkPrimary },
  buttonDanger: { backgroundColor: DANGER_CTA },
  // 빨강 위 흰 글자. 라임 CTA 는 검정 글자지만(#EB6970 은 그만큼 밝지 않다) 여기서
  // 검정을 쓰면 대비가 모자란다.
  buttonDangerText: { ...dsType.ko.bodyMedium14, color: '#FFFFFF' },
});
