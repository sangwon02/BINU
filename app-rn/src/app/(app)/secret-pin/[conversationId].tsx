import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { FormField, FormLabel } from '@/components/form-field';
import { AuthPrimaryButton } from '@/features/auth/components/auth-primary-button';
import { useKeyboardFieldScroll } from '@/features/auth/components/use-keyboard-field-scroll';
import {
  BackLink,
  MaskToggle,
  PASSWORD_DANGER,
  PASSWORD_ERROR,
  PasswordKeypadForm,
  passwordScreenStyles,
} from '@/features/chats/components/password-keypad-form';
import { hasPin, verifyPin } from '@/features/chats/secret-pin-lock';
// 해시 저장과 "잠긴 방 목록" 인덱스를 함께 갱신한다 — 하나만 하면 목록·미리보기가
// 실제 잠금 상태와 어긋난다(자물쇠는 없는데 들어가면 물어보는 식).
import { lockRoom, unlockRoom } from '@/features/chats/room-lock-store';
import { useT, type Translate } from '@/features/i18n/language-store';
import { fontFamily } from '@/theme';
import { redesignColors } from '@/theme/redesign';

/** 새 비밀번호 규칙(2026-09-28 목업): 숫자 정확히 4자리. */
const NEW_PIN_PATTERN = /^\d{4}$/;
const NEW_PIN_LENGTH = 4;

/** 목업 실측 — 입력칸 placeholder · 눈 아이콘 회색. */
const MUTED = redesignColors.onDarkMuted;

/**
 * 채팅방 비밀번호 화면 (2026-09-28 목업 "Set Chat Password"). 채팅 설정 시트의
 * Chat Password 줄에서 들어온다. 이 기기에만 저장된다(해시만).
 *
 * - **걸려 있지 않으면** "Set Chat Password": Password + Confirm Password(숫자 4자리 ·
 *   같아야 함) → Set Password.
 * - **걸려 있으면** "Remove Password": 앱 자체 키패드로 지금 비밀번호를 넣으면 풀린다.
 *   바꾸려면 풀고 다시 건다(목업에 바꾸기가 없다).
 */
export default function SecretPinScreen() {
  const router = useRouter();
  const { conversationId } = useLocalSearchParams<{ conversationId: string }>();
  const roomId = conversationId ?? '';

  const [hasSet, setHasSet] = useState<boolean | null>(null);

  useEffect(() => {
    let active = true;
    void hasPin(roomId).then((v) => {
      if (active) setHasSet(v);
    });
    return () => {
      active = false;
    };
  }, [roomId]);

  const goBack = () => router.back();
  const t = useT();

  return (
    <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
      {hasSet === null ? null : hasSet ? (
        // 목업 "Remove Password" — 지금 비밀번호가 맞아야만 푼다. 확인 없이 풀리면 잠긴
        // 방을 잠깐 빌린 사람이 잠금을 없앨 수 있다.
        <PasswordKeypadForm
          title={'Remove\nPassword'}
          hint={t(
            'If you forget your password, delete and reinstall the app to try again.',
            '비밀번호를 잊었다면 앱을 지우고 다시 설치한 뒤 시도해 주세요.',
          )}
          onSubmit={async (pin) => {
            if (!(await verifyPin(roomId, pin))) return false;
            await unlockRoom(roomId);
            goBack();
            return true;
          }}
          backLabel={t('Back', '뒤로')}
          onBack={goBack}
        />
      ) : (
        <SetPasswordForm roomId={roomId} onDone={goBack} onBack={goBack} />
      )}
    </SafeAreaView>
  );
}

/** 목업 화면 — 새 비밀번호 + 확인. */
function SetPasswordForm({
  roomId,
  onDone,
  onBack,
}: {
  roomId: string;
  onDone: () => void;
  onBack: () => void;
}) {
  const t = useT();
  const [pin, setPin] = useState('');
  const [confirm, setConfirm] = useState('');
  const [pinVisible, setPinVisible] = useState(false);
  const [confirmVisible, setConfirmVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  // 칸을 한 번 떠나기 전에는 "비어 있다" · "4자리가 아니다" 를 지적하지 않는다(입력 중
  // 빨간 문구 방지 — 회원가입과 같은 규칙).
  const [pinTouched, setPinTouched] = useState(false);
  const [confirmTouched, setConfirmTouched] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  // 이 앱은 자판이 올라와도 창이 줄지 않는다(`useKeyboardLift` 주석). 작은 화면에서는 확인 칸과
  // 그 아래 "일치하지 않아요" 가 자판 밑에 깔렸고, 본문이 화면에 다 들어가 스크롤도 안 돼 꺼낼 수
  // 없었다. 자판이 버튼 묶음을 넘어 가린 만큼 스크롤 영역을 줄이고 포커스된 칸을 끌어올린다.
  // 버튼 묶음은 그대로 자판 뒤에 둔다 — 자판을 닫으면 보이던 화면 그대로다.
  const scrollRef = useRef<ScrollView>(null);
  const keyboard = useKeyboardFieldScroll<'pin' | 'confirm'>(scrollRef);
  const [actionsHeight, setActionsHeight] = useState(0);
  const keyboardOverlap = Math.max(0, keyboard.bottomPadding - actionsHeight);

  const pinError = setPasswordFieldError(t, pin, pinTouched);
  const confirmError =
    setPasswordFieldError(t, confirm, confirmTouched, { checkFormat: false }) ??
    // 불일치는 확인 칸을 다 채웠거나 떠난 뒤에만 말한다.
    ((confirmTouched || confirm.length === NEW_PIN_LENGTH) && confirm !== pin
      ? t('Passwords do not match.', '비밀번호가 일치하지 않아요.')
      : null);
  const canSubmit = NEW_PIN_PATTERN.test(pin) && confirm === pin && !busy;

  const submit = async () => {
    if (!canSubmit) return;
    setBusy(true);
    setSubmitError(null);
    try {
      await lockRoom(roomId, pin);
      onDone();
    } catch {
      // 기기 안 저장소(SecureStore) 실패 — 네트워크를 타지 않으므로 목업의 서버 오류 문구를 쓴다.
      setSubmitError(t(SET_PIN_ERROR.unknown, '문제가 생겼어요. 잠시 후 다시 시도해 주세요.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <ScrollView
        ref={scrollRef}
        testID="pin-scroll"
        style={[styles.body, { marginBottom: keyboardOverlap }]}
        contentContainerStyle={styles.bodyContent}
        keyboardShouldPersistTaps="handled"
        onLayout={keyboard.onViewportLayout}
        onScrollBeginDrag={keyboard.onScrollBeginDrag}
        onScrollEndDrag={keyboard.onScrollEndDrag}
        onMomentumScrollEnd={keyboard.onMomentumScrollEnd}
        onContentSizeChange={keyboard.onContentSizeChange}
      >
        <Text style={styles.title}>{'Set Chat\nPassword'}</Text>
        <Text style={styles.subtitle}>
          {t(
            'Keep this chat private and secure.\nCreate a password to protect your chat.',
            '이 채팅을 안전하게 지키세요.\n비밀번호를 만들어 채팅을 잠글 수 있어요.',
          )}
        </Text>

        <View testID="pin-new-group" onLayout={keyboard.fieldLayout('pin')}>
          <View style={styles.firstLabel}>
            <FormLabel text={t('Password', '비밀번호')} required />
          </View>
          <View style={styles.labelGap} />
          <FormField
            testID="pin-new-input"
            value={pin}
            onChangeText={(v) => setPin(digitsOnly(v))}
            onFocus={keyboard.fieldFocus('pin')}
            onBlur={() => {
              keyboard.fieldBlur();
              setPinTouched(true);
            }}
            placeholder={t('Enter a 4-digit password', '숫자 4자리를 입력하세요')}
            placeholderTextColor={MUTED}
            keyboardType="number-pad"
            maxLength={NEW_PIN_LENGTH}
            // 회원가입과 같은 이유 — iOS 가 두 칸을 '새 암호 + 확인' 짝으로 추측하면 자동완성이
            // 끼어들고 확인 칸 글자가 그대로 보였다.
            textContentType="oneTimeCode"
            secureTextEntry={!pinVisible}
            rightSlot={
              <MaskToggle
                testID="pin-new-toggle"
                visible={pinVisible}
                onPress={() => setPinVisible((v) => !v)}
              />
            }
          />
          {pinError ? (
            <Text testID="pin-new-error" style={styles.error}>
              {pinError}
            </Text>
          ) : null}
        </View>

        <View style={styles.fieldGap} />
        {/* 오류 문구까지 한 묶음으로 잰다 — "일치하지 않아요" 가 떠도 자판 위로 함께 올라온다. */}
        <View testID="pin-confirm-group" onLayout={keyboard.fieldLayout('confirm')}>
          <FormLabel text={t('Confirm Password', '비밀번호 확인')} required />
          <View style={styles.labelGap} />
          <FormField
            testID="pin-confirm-input"
            value={confirm}
            onChangeText={(v) => setConfirm(digitsOnly(v))}
            onFocus={keyboard.fieldFocus('confirm')}
            onBlur={() => {
              keyboard.fieldBlur();
              setConfirmTouched(true);
            }}
            placeholder={t('Re-enter password', '비밀번호를 한 번 더 입력하세요')}
            placeholderTextColor={MUTED}
            keyboardType="number-pad"
            maxLength={NEW_PIN_LENGTH}
            textContentType="oneTimeCode"
            secureTextEntry={!confirmVisible}
            rightSlot={
              <MaskToggle
                testID="pin-confirm-toggle"
                visible={confirmVisible}
                onPress={() => setConfirmVisible((v) => !v)}
              />
            }
          />
          {confirmError ? (
            <Text testID="pin-confirm-error" style={styles.error}>
              {confirmError}
            </Text>
          ) : null}
          {submitError ? (
            <Text testID="pin-submit-error" style={styles.error}>
              {submitError}
            </Text>
          ) : null}
        </View>
      </ScrollView>

      <View
        testID="pin-actions"
        style={styles.actions}
        onLayout={(e) => setActionsHeight(e.nativeEvent.layout.height)}
      >
        <AuthPrimaryButton
          testID="pin-set"
          text={t('Set Password', '비밀번호 설정')}
          enabled={canSubmit}
          onPress={() => void submit()}
        />
        <BackLink label={t('Back to Chat Settings', '채팅 설정으로 돌아가기')} onPress={onBack} />
      </View>
    </>
  );
}

/**
 * 목업 "Error Case" 문구(2026-09-29). 목업의 나머지 둘은 이 화면에 해당하지 않는다:
 * "기존 비밀번호와 동일" 은 바꾸기 흐름에만 있는데 이 화면은 풀고 다시 거는 방식이라
 * 지금 걸린 비밀번호가 없고, "네트워크 오류" 는 비밀번호가 기기에만 저장돼 네트워크를
 * 타지 않는다.
 */
const SET_PIN_ERROR = {
  unknown: PASSWORD_ERROR.unknown,
} as const;

/** 칸 하나의 오류 — 떠나기 전(touched=false)에는 아무것도 말하지 않는다. */
function setPasswordFieldError(
  t: Translate,
  value: string,
  touched: boolean,
  { checkFormat = true }: { checkFormat?: boolean } = {},
): string | null {
  if (!touched) return null;
  if (value.length === 0) return t('Password is required.', '비밀번호를 입력해 주세요.');
  if (checkFormat && !NEW_PIN_PATTERN.test(value)) {
    return t('Password must be 4 digits.', '비밀번호는 숫자 4자리예요.');
  }
  return null;
}

/** 숫자 키패드라도 붙여넣기로 다른 글자가 들어올 수 있다. */
function digitsOnly(value: string): string {
  return value.replace(/\D/g, '');
}

/** 목업 실측(375pt 프레임): 제목 Michroma 40/60 · 부제 16/24 라임 · 좌우 20. */
const styles = StyleSheet.create({
  root: passwordScreenStyles.root,
  body: { flex: 1 },
  bodyContent: { paddingTop: 20, paddingBottom: 16 },
  title: passwordScreenStyles.title,
  subtitle: {
    marginTop: 4,
    fontFamily: fontFamily.regular,
    fontSize: 16,
    lineHeight: 24,
    color: redesignColors.lime,
  },
  firstLabel: { marginTop: 44 },
  labelGap: { height: 10 },
  fieldGap: { height: 26 },
  error: { marginTop: 8, color: PASSWORD_DANGER, fontSize: 12, fontFamily: fontFamily.medium },
  actions: { paddingTop: 8, paddingBottom: 8 },
});
