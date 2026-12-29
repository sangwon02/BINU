import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';

import { BottomSheetModal } from '@/components/bottom-sheet-modal';
import { LucideIcon } from '@/components/icons/lucide-icon';
import { useKeyboardLift } from '@/features/chats/use-composer-bottom-inset';
import { useT } from '@/features/i18n/language-store';
import { fontFamily } from '@/theme';
import { dsColor } from '@/theme/design-system';
import { figmaNeutral, redesignColors } from '@/theme/redesign';
import { useSafeInsets } from '@/theme/use-safe-insets';

import { policySendCardCopy } from '../check/policy-copy';
import type { PolicyHit } from '../types';
import { POLICY_MODULE_STATE, type PolicyModuleState } from './policy-module-state';

/**
 * SEND 카드 — 보내기 전에 한 번 묻는다(설계서 v1.8 9절). 막지는 않는다: [그대로 보내기] 는 늘 있다.
 *
 * - [비밀방으로] 는 모듈이 연결돼 있고 이 상대와 비밀방을 열 수 있을 때만(서로 친구 · 차단 아님). 시트가 떠
 *   있는 동안 모듈을 붙이면 그 자리에서 나타난다.
 * - 비밀방을 열 수 없는 상대면 모듈을 말하지 않는다(미등록과 같은 문구).
 * - 바깥 · 뒤로 = 취소: 아무것도 보내지 않고 초안은 그대로다.
 * - SEND 는 자판이 떠 있는 채 눌린다 — 시트를 자판 위로 올린다(RN `Modal` 은 자판에 맞춰 줄지 않아
 *   iOS 에서 버튼이 자판 뒤에 깔린다. `MessageActionMenu` · `useKeyboardLift` 주석과 같은 사정).
 * - `checking`: SEND 때 AI 판정이 아직이면 잠깐(최대 1.5초) 이 모양으로 기다린다.
 */

export const POLICY_SEND_PHASE = { checking: 'checking', card: 'card' } as const;
export type PolicySendPhase = (typeof POLICY_SEND_PHASE)[keyof typeof POLICY_SEND_PHASE];

export interface PolicySendSheetProps {
  visible: boolean;
  phase: PolicySendPhase;
  hits: readonly PolicyHit[];
  moduleState: PolicyModuleState;
  secretAllowed: boolean;
  /** 비밀방을 여는 중 — 버튼을 잠그고 돌린다. */
  busy: boolean;
  onSecret: () => void;
  onSendAnyway: () => void;
  /** 바깥 · 뒤로 · 끌어 닫기를 시작한 순간 — 취소는 여기서 바로 건다(내려가는 동안 온 결과가 움직이지 않게). */
  onCloseStart: () => void;
  /** 바깥 · 뒤로 · 끌어 닫기(내려간 뒤). */
  onClose: () => void;
}

export function PolicySendSheet({
  visible,
  phase,
  hits,
  moduleState,
  secretAllowed,
  busy,
  onSecret,
  onSendAnyway,
  onCloseStart,
  onClose,
}: PolicySendSheetProps) {
  const t = useT();
  // 모달 안이라 컨텍스트 값을 직접 얹는다(`useSafeInsets` 주석).
  const insets = useSafeInsets();
  // 자판이 올라와 있으면 하단 안전영역은 자판 뒤라 자판 높이로 바꿔 얹는다(마운트 때 이미 떠 있어도 읽는다).
  const { keyboardLift } = useKeyboardLift();
  // 비밀방을 열 수 없는 상대에게는 모듈 이야기를 하지 않는다 — 버튼도, 문구도.
  const shownState = secretAllowed ? moduleState : POLICY_MODULE_STATE.none;
  const copy = policySendCardCopy(hits, shownState, t);
  const checking = phase === POLICY_SEND_PHASE.checking;
  const showSecret = !checking && shownState === POLICY_MODULE_STATE.connected;

  return (
    <BottomSheetModal
      visible={visible}
      onClose={onClose}
      onCloseStart={onCloseStart}
      testID="policy-send-sheet-modal"
      backdropTestID="policy-send-backdrop"
      closeLabel={t('Cancel', '취소')}
    >
      {({ pan }) => (
        <View
          style={[
            styles.card,
            { paddingBottom: 12 + (keyboardLift > 0 ? keyboardLift : insets.bottom) },
          ]}
          testID="policy-send-sheet"
        >
          <GestureDetector gesture={pan}>
            <View style={styles.handleArea} collapsable={false}>
              <View style={styles.handle} />
            </View>
          </GestureDetector>
          <View style={styles.head}>
            <LucideIcon name="shieldAlert" size={20} color={WARN} />
            <Text style={styles.title}>{copy.title}</Text>
          </View>
          {checking ? (
            <View style={styles.checkingRow} testID="policy-send-checking">
              <ActivityIndicator size="small" color={figmaNeutral.n200} />
              <Text style={styles.body}>{copy.checking}</Text>
            </View>
          ) : (
            <Text style={styles.body} lineBreakStrategyIOS="hangul-word" testID="policy-send-body">
              {copy.body}
            </Text>
          )}
          <View style={styles.buttons}>
            <Pressable
              onPress={onSendAnyway}
              disabled={busy}
              accessibilityRole="button"
              accessibilityLabel={copy.anywayLabel}
              accessibilityState={{ disabled: busy }}
              style={[styles.button, styles.anyway, busy && styles.dim]}
              testID="policy-send-anyway"
            >
              <Text style={styles.anywayText}>{copy.anywayLabel}</Text>
            </Pressable>
            {showSecret ? (
              <Pressable
                onPress={onSecret}
                disabled={busy}
                accessibilityRole="button"
                // 여는 동안은 돌림표만 그려진다 — 이름은 늘 말해 준다.
                accessibilityLabel={copy.secretLabel}
                accessibilityState={{ disabled: busy, busy }}
                style={[styles.button, styles.secret]}
                testID="policy-send-secret"
              >
                {busy ? (
                  <ActivityIndicator size="small" color={redesignColors.onLimeHeadline} />
                ) : (
                  <Text style={styles.secretText}>{copy.secretLabel}</Text>
                )}
              </Pressable>
            ) : null}
          </View>
        </View>
      )}
    </BottomSheetModal>
  );
}

/** 경고 주황 — 입력 중 한 줄과 같은 색(`policy-hint-line`). */
const WARN = dsColor.accent.orange.a500;

/** 시트 모양은 라임이 안내 시트(`lime-intro-sheet`)와 같다 — 채팅방에서 뜨는 시트끼리 갈리지 않게. */
const styles = StyleSheet.create({
  card: {
    backgroundColor: '#151515',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingHorizontal: 20,
    gap: 14,
  },
  handleArea: { alignItems: 'center', paddingVertical: 10 },
  handle: { width: 40, height: 4, borderRadius: 2, backgroundColor: '#3A3A3A' },
  head: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  title: { color: redesignColors.onDarkPrimary, fontSize: 19, fontFamily: fontFamily.bold },
  body: {
    flexShrink: 1,
    color: figmaNeutral.n200,
    fontSize: 15,
    lineHeight: 15 * 1.5,
    fontFamily: fontFamily.regular,
  },
  checkingRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  buttons: { flexDirection: 'row', gap: 8, marginTop: 4 },
  button: { flex: 1, height: 48, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  dim: { opacity: 0.5 },
  anyway: { backgroundColor: '#262625' },
  anywayText: { color: figmaNeutral.n200, fontSize: 15, fontFamily: fontFamily.semibold },
  secret: { backgroundColor: redesignColors.lime },
  secretText: {
    color: redesignColors.onLimeHeadline,
    fontSize: 15,
    fontFamily: fontFamily.bold,
  },
});
