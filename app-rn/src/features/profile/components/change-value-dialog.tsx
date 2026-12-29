import { useState } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { UiIcon } from '@/components/icons/ui-icons';
import { useKeyboardLift } from '@/features/chats/use-composer-bottom-inset';
import { useT } from '@/features/i18n/language-store';
import { fontFamily } from '@/theme';
import { redesignColors, redesignSurfaces, redesignType } from '@/theme/redesign';

import { OVERLAY_TITLE_SIZE } from '@/components/action-sheet';
import { dsColor } from '@/theme/design-system';

/**
 * 프로필 항목(닉네임/handle/bio) 변경용 재사용 다이얼로그. Kotlin 의
 * `MyProfileScreen.Change*Dialog` 3개를 한 컴포넌트로 통합 — 라벨/헬퍼/최대길이만
 * 다르고 구조는 같다.
 *
 * ── 2026-08 리디자인 목업 적용 ──────────────────────────────────────────────
 * 목업이 정한 모양 — 제목 + 오른쪽 `×` 닫기 → `필드명 *`(별표는 라임) → 채워진
 * 입력칸 → **같은 폭의 Cancel / Edit 두 버튼**. 예전의 라운드 20 알약 버튼이 오른쪽
 * 끝에 붙어 있던 배치와 다르다.
 *
 * ⚠️ 확인 버튼은 목업의 두 상태를 그대로 그린다: 값이 비면 회색(#787878, 비활성),
 * 차면 라임. 그래서 `canConfirm` 이 색까지 정한다 — 색과 눌림 여부가 갈리면
 * "눌리는데 아무 일도 안 나는 라임 버튼"이 생긴다.
 *
 * ⚠️ 색은 전부 리디자인 토큰이다. 이 다이얼로그는 검정 화면 위에만 뜨므로
 * `useTheme()`(라이트/다크 자동 전환)을 더 이상 쓰지 않는다 — 쓰면 라이트 모드에서
 * 흰 카드가 검정 화면 위에 뜬다.
 *
 * ⚠️ 문구가 영어인 것은 목업이 그렇게 찍혀 있어서다. 다만 `errorMessage` 로
 * 들어오는 검증/서버 문구는 아직 한국어다(`profile/validation.ts`) — 그쪽까지
 * 옮기는 것은 이번 범위 밖이다.
 */

export interface ChangeValueDialogProps {
  visible: boolean;
  title: string;
  /** 입력칸 위 필드명(목업의 `Username *`). 안 주면 그 줄을 안 그린다. */
  fieldLabel?: string;
  initialValue: string;
  helperText?: string;
  placeholder?: string;
  /** 확인 버튼이 눌린 값을 부모로 넘긴다 — 검증/제출은 부모 담당. */
  onConfirm: (value: string) => void;
  onDismiss: () => void;
  /** 부모가 서버 검증/네트워크로 표시할 에러 문구. null 이면 helperText 유지. */
  errorMessage?: string | null;
  /**
   * 입력이 바뀔 때마다 부모에게 알린다 — 사전 중복확인처럼 **부모가 조회를 소유**해야
   * 하는 경우에 쓴다. 조회 훅을 이 다이얼로그 안에 넣으면 이 컴포넌트를 렌더하는
   * 다른 화면까지 QueryClientProvider 를 요구하게 된다.
   */
  onValueChange?: (next: string) => void;
  /** 에러는 아니지만 입력 옆에 띄울 상태 문구(예: "사용할 수 있어요"). */
  statusText?: string | null;
  isSaving?: boolean;
  maxLength?: number;
  /** true → multiline TextInput (bio). */
  multiline?: boolean;
  /** 인풋 자동 소문자화(handle 은 X — 대문자 오류를 사용자에게 보여 준다). */
  autoCapitalize?: 'none' | 'sentences';
  /** 확인 버튼 라벨(기본: Edit). */
  confirmLabel?: string;
  testID?: string;
}

export function ChangeValueDialog(props: ChangeValueDialogProps) {
  // 다이얼로그가 새로 열릴 때마다 초기값을 리셋한다(닫혔다 다시 열면 이전 편집 내역이
  // 남아 있으면 혼란). visible+initialValue 를 key 로 넣어 open 될 때마다 내부
  // 상태를 소유한 자식을 재-mount 시키는 방식 — useEffect 로 setState 를 하지 않아도 된다.
  if (!props.visible) return null;
  return <ChangeValueDialogBody key={`${props.title}-${props.initialValue}`} {...props} />;
}

function ChangeValueDialogBody(props: ChangeValueDialogProps) {
  const t = useT();
  const [value, setValue] = useState(props.initialValue);
  const testID = props.testID ?? 'change-value';

  const trimmedNonEmpty = value.trim().length > 0;
  const canConfirm = !props.isSaving && (props.multiline ? true : trimmedNonEmpty);

  // 안드로이드는 자판이 올라와도 이 모달 창이 줄지 않는다(edge-to-edge 라 `adjustResize` 가
  // 먹지 않는다 — `useKeyboardLift` 주석). 그대로 두면 카드가 화면 가운데에 남아 아래 버튼 줄이,
  // 작은 기기 · 상태 메시지(여러 줄)에서는 입력칸까지 자판 뒤로 들어간다. KAV 는 iOS 에서만 켜고,
  // 안드로이드는 자판 높이를 바닥 패딩으로 직접 얹어 카드를 자판 위 남은 영역의 가운데로 올린다 —
  // iOS KAV(padding) 가 만드는 자리와 같다. 자판이 닫혀 있으면 덮어쓰지 않아 원래 여백(20) 그대로다.
  const { keyboardLift } = useKeyboardLift();
  const androidLift =
    Platform.OS === 'android' && keyboardLift > 0 ? { paddingBottom: keyboardLift } : null;

  return (
    <Modal
      visible={props.visible}
      transparent
      animationType="fade"
      onRequestClose={props.onDismiss}
    >
      <KeyboardAvoidingView
        testID={`${testID}-backdrop`}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={[styles.backdrop, androidLift]}
      >
        <View testID={props.testID} style={styles.card}>
          <View style={styles.header}>
            <Text style={styles.title}>{props.title}</Text>
            {/* 목업이 취소를 두 번 준다(오른쪽 위 `×` 와 아래 Cancel). 둘 다 그대로
                둔다 — 위쪽은 키보드가 올라와 버튼 줄을 가렸을 때의 탈출구다. */}
            <Pressable
              testID={`${testID}-close`}
              accessibilityRole="button"
              accessibilityLabel={t('Close', '닫기')}
              hitSlop={10}
              disabled={props.isSaving}
              onPress={props.onDismiss}
            >
              <UiIcon name="x" size={22} color={redesignColors.onDarkPrimary} />
            </Pressable>
          </View>

          {props.fieldLabel ? (
            <Text style={styles.fieldLabel}>
              {props.fieldLabel} <Text style={styles.required}>*</Text>
            </Text>
          ) : null}

          <TextInput
            testID={`${testID}-input`}
            style={[
              styles.input,
              props.multiline ? styles.inputMultiline : null,
              // 에러일 때만 테두리가 생긴다. 평소에는 목업대로 테두리 없는 면이다.
              props.errorMessage ? styles.inputError : null,
            ]}
            value={value}
            onChangeText={(next) => {
              setValue(next);
              props.onValueChange?.(next);
            }}
            placeholder={props.placeholder}
            placeholderTextColor={redesignColors.onDarkPlaceholder}
            editable={!props.isSaving}
            maxLength={props.maxLength}
            autoCapitalize={props.autoCapitalize ?? 'sentences'}
            autoCorrect={false}
            multiline={props.multiline}
            numberOfLines={props.multiline ? 3 : 1}
          />

          {props.multiline && props.maxLength ? (
            <Text style={styles.counter}>
              {value.length} / {props.maxLength}
            </Text>
          ) : null}

          {props.errorMessage ? (
            <Text testID={`${testID}-error`} style={styles.error}>
              {props.errorMessage}
            </Text>
          ) : props.statusText ? (
            <Text style={styles.helper}>{props.statusText}</Text>
          ) : props.helperText ? (
            <Text style={styles.helper}>{props.helperText}</Text>
          ) : null}

          {/* 두 버튼이 `flex: 1` 로 화면을 반씩 나눈다 — 목업의 등폭 배치다. 라벨
              길이에 맞춰 폭이 달라지면 Cancel 이 Edit 보다 넓어 보인다. */}
          <View style={styles.actions}>
            <Pressable
              testID={`${testID}-cancel`}
              accessibilityRole="button"
              disabled={props.isSaving}
              onPress={props.onDismiss}
              style={[styles.button, styles.buttonCancel]}
            >
              <Text style={styles.buttonCancelText}>{t('Cancel', '취소')}</Text>
            </Pressable>
            <Pressable
              testID={`${testID}-confirm`}
              accessibilityRole="button"
              accessibilityState={{ disabled: !canConfirm }}
              disabled={!canConfirm}
              onPress={() => props.onConfirm(value)}
              style={[styles.button, canConfirm ? styles.buttonConfirm : styles.buttonDisabled]}
            >
              <Text style={styles.buttonConfirmText}>
                {props.isSaving
                  ? t('Saving…', '저장하는 중…')
                  : (props.confirmLabel ?? t('Edit', '수정'))}
              </Text>
            </Pressable>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

/** 에러 빨강 — 내 프로필 화면의 Sign Out / 편집 시트의 파괴적 문구와 같은 값. */
const DANGER = dsColor.accent.red.a500;
/** 비활성 확인 버튼 회색 — 정본 CTA(`auth-primary-button.tsx`)의 비활성 색과 같다. */
const DISABLED = dsColor.neutral.n400;

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.6)',
    justifyContent: 'center',
    padding: 20,
  },
  card: {
    backgroundColor: redesignColors.surface,
    borderRadius: 8,
    padding: 20,
    gap: 12,
  },
  header: { flexDirection: 'row', alignItems: 'center' },
  // 편집 시트 · 로그아웃 확인 창과 **같은** Michroma 20. 크기를 하나로 묶은 이유는
  // `components/action-sheet.tsx` 의 `OVERLAY_TITLE_SIZE` 주석에 있다. 세 제목 중 가장 긴
  // "Edit Status Message" 를 재는 그릇이 바로 이 칸이다.
  title: {
    flex: 1,
    color: redesignColors.onDarkPrimary,
    fontSize: OVERLAY_TITLE_SIZE,
    fontFamily: fontFamily.display,
  },
  fieldLabel: {
    marginTop: 6,
    color: redesignColors.onDarkPrimary,
    fontSize: 15,
    fontFamily: fontFamily.semibold,
  },
  /** 필수 표시. 목업이 빨강이 아니라 **라임**으로 찍었다 — 경고가 아니라 강조다. */
  required: { color: redesignColors.onDarkAccent },
  input: {
    height: 52,
    borderRadius: 8,
    paddingHorizontal: 16,
    backgroundColor: redesignSurfaces.field,
    color: redesignColors.onDarkPrimary,
    fontSize: 16,
    fontFamily: fontFamily.regular,
  },
  // multiline 은 height 를 비우고 minHeight 로 간다 — 고정 높이를 주면 iOS 에서
  // 두 번째 줄부터 글자가 칸 밖으로 밀린다.
  inputMultiline: {
    height: undefined,
    minHeight: 104,
    paddingVertical: 14,
    textAlignVertical: 'top',
  },
  inputError: { borderWidth: 1, borderColor: DANGER },
  counter: { color: redesignColors.onDarkSecondary, fontSize: 12, alignSelf: 'flex-end' },
  helper: { color: redesignColors.onDarkSecondary, fontSize: 13, fontFamily: fontFamily.regular },
  error: { color: DANGER, fontSize: 13, fontFamily: fontFamily.medium },
  actions: { flexDirection: 'row', gap: 12, marginTop: 4 },
  button: {
    flex: 1,
    height: 52,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonCancel: { backgroundColor: redesignSurfaces.raised },
  buttonCancelText: { ...redesignType.label, color: redesignColors.onDarkPrimary },
  buttonConfirm: { backgroundColor: redesignColors.ctaBackground },
  buttonDisabled: { backgroundColor: DISABLED },
  // 활성(라임)이든 비활성(회색)이든 글자는 검정이다 — 두 배경 모두 밝아서 흰 글자를
  // 올리면 회색 상태에서 대비가 무너진다. 정본 CTA 도 같은 규칙이다.
  buttonConfirmText: { ...redesignType.label, color: redesignColors.ctaText },
});
