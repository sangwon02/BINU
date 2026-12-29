import { useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { FormField as Field, FormLabel } from '@/components/form-field';
import { LucideIcon } from '@/components/icons/lucide-icon';
import { useT, type Translate } from '@/features/i18n/language-store';
import { fontFamily } from '@/theme';
import { NICKNAME_MAX_LEN, validateHandle } from '@/features/profile/validation';

import { authTokens } from '../auth-tokens';
import { AuthPrimaryButton } from './auth-primary-button';
import { useKeyboardFieldScroll } from './use-keyboard-field-scroll';

export interface SignUpViewProps {
  /** 표시 이름(필수). 이름은 예전 아이디 칸 자리라 prop 이름이 username 으로 남아 있다. */
  username: string;
  handle: string;
  isSubmitting: boolean;
  isSuggestingHandle: boolean;
  /** server-side name error (blank / too long). */
  usernameErrorMessage: string | null;
  /** server-side handle error (taken / invalid). */
  handleErrorMessage: string | null;
  onUsernameChange: (value: string) => void;
  onHandleChange: (value: string) => void;
  onSuggestHandle: () => void;
  onSubmit: () => void;
  onPrevious: () => void;
}

const LIME = '#D8F859';

function handleHint(t: Translate): string {
  return t(
    '1-30 characters: lowercase letters, numbers, ., _.',
    '1~30자: 영문 소문자, 숫자, ., _ 만 쓸 수 있어요.',
  );
}

/** Handle 은 선택 입력 — 비어 있으면 에러 없음. 두 번째 규칙(마침표 위치)만 별도 문구로 구분. */
function handleFormatMessage(raw: string, t: Translate): string | null {
  if (raw.trim().length === 0) return null;
  const result = validateHandle(raw);
  if (result.ok) return null;
  // 사유는 문구가 아니라 code 로 본다 — 문구는 언어에 따라 바뀐다.
  if (result.code === 'period-edge' || result.code === 'period-repeat') {
    return t(
      "Periods can't appear at the beginning, end, or consecutively.",
      '마침표(.)는 처음 · 끝에 오거나 연달아 쓸 수 없어요.',
    );
  }
  return handleHint(t);
}

/**
 * 계정 생성 — 이름과 선택 @아이디만 다룬다. 비밀번호는 없다(2026-10-27 · 휴대폰 번호 +
 * 인증번호 로그인). 휴대폰은 이전 단계에서 이미 인증을 마쳤고, 그 결과인 가입 티켓은
 * 화면(signup.tsx)이 params 로 이어받아 제출에 싣는다.
 * 이름은 비어 있는지만 보고, 고유번호는 기존 validateHandle 을 그대로 쓴다.
 */
export function SignUpView({
  username,
  handle,
  isSubmitting,
  isSuggestingHandle,
  usernameErrorMessage,
  handleErrorMessage,
  onUsernameChange,
  onHandleChange,
  onSuggestHandle,
  onSubmit,
  onPrevious,
}: SignUpViewProps) {
  const t = useT();
  const [usernameTouched, setUsernameTouched] = useState(false);
  const scrollRef = useRef<ScrollView>(null);
  const keyboard = useKeyboardFieldScroll<'name' | 'handle'>(scrollRef);

  // 첫 칸은 이제 **표시 이름**이다 — 아이디 규칙(소문자/길이/문자집합)을 적용하지
  // 않는다. 한글 이름이 반려되던 자리다. 비어 있는지만 본다.
  const usernameClientError = !usernameTouched
    ? null
    : username.trim().length === 0
      ? t('Name is required.', '이름을 입력해 주세요.')
      : null;
  const usernameError = usernameErrorMessage ?? usernameClientError;

  const handleFormatValid = useMemo(
    () => handle.trim().length === 0 || validateHandle(handle).ok,
    [handle],
  );
  const handleClientError = useMemo(() => handleFormatMessage(handle, t), [handle, t]);
  const handleError = handleErrorMessage ?? handleClientError;

  const canSubmit = username.trim().length > 0 && handleFormatValid && !isSubmitting;

  return (
    <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
      <Text style={styles.title}>Sign up</Text>

      {/* 자판이 올라오면 아래 '가입하기' 줄이 자판 바로 위로 올라오고(그만큼 이 영역이 준다)
          포커스된 칸을 그 위로 끌어올린다 — 창이 줄어들지 않아 그냥 두면 버튼이 자판 밑에 깔리고,
          작은 폰에서는 @아이디 칸과 그 안내도 깔린다(로그인 화면 verify-phone-view 와 같은 훅). */}
      <ScrollView
        testID="signup-scroll"
        ref={scrollRef}
        style={styles.body}
        contentContainerStyle={styles.bodyContent}
        keyboardShouldPersistTaps="handled"
        onLayout={keyboard.onViewportLayout}
        onScrollBeginDrag={keyboard.onScrollBeginDrag}
        onScrollEndDrag={keyboard.onScrollEndDrag}
        onMomentumScrollEnd={keyboard.onMomentumScrollEnd}
        onContentSizeChange={keyboard.onContentSizeChange}
      >
        {/* 칸과 그 아래 오류 · 안내를 한 덩어리로 잰다. FormField 는 onFocus 를 받지 않아서
            입력칸에서 버블링돼 올라오는 focus · blur 를 감싼 View 에서 받는다. */}
        <View
          testID="signup-name-block"
          onLayout={keyboard.fieldLayout('name')}
          onFocus={keyboard.fieldFocus('name')}
          onBlur={keyboard.fieldBlur}
        >
          <FormLabel text={t('Name', '이름')} required />
          <View style={styles.gap10} />
          <Field
            testID="signup-username"
            value={username}
            onChangeText={onUsernameChange}
            onBlur={() => setUsernameTouched(true)}
            placeholder={t('Enter your name', '이름을 입력하세요')}
            // 서버가 가입 때 이름 길이를 검사한다(최대 30자) — 넘겨서 거절당하기 전에 막는다.
            maxLength={NICKNAME_MAX_LEN}
          />
          {usernameError ? (
            <Text testID="signup-username-error" style={styles.error}>
              {usernameError}
            </Text>
          ) : null}
        </View>

        <View style={styles.gap24} />

        <View
          testID="signup-handle-block"
          onLayout={keyboard.fieldLayout('handle')}
          onFocus={keyboard.fieldFocus('handle')}
          onBlur={keyboard.fieldBlur}
        >
          <FormLabel text={t('@ID (Optional)', '@아이디 (선택)')} />
          <View style={styles.gap10} />
          <Field
            testID="signup-handle"
            value={handle}
            onChangeText={onHandleChange}
            placeholder={t('Leave blank to auto-generate', '비워 두면 자동으로 만들어요')}
            maxLength={30}
            rightSlot={
              <Pressable
                testID="signup-suggest-handle"
                onPress={onSuggestHandle}
                disabled={isSuggestingHandle || isSubmitting}
                accessibilityRole="button"
                hitSlop={8}
              >
                <LucideIcon name="dices" size={20} color="#8C8C8C" strokeWidth={1.8} />
              </Pressable>
            }
          />
          <Text style={[styles.hint, handleError ? styles.error : null]}>
            {handleError ?? handleHint(t)}
          </Text>
        </View>
      </ScrollView>

      {/* 자판이 닫혀 있으면 여백 0 — 원래대로 화면 바닥에 붙는다. */}
      <View
        testID="signup-actions"
        style={[styles.actions, { marginBottom: keyboard.bottomPadding }]}
      >
        <AuthPrimaryButton
          testID="signup-submit"
          text={t('Sign up', '가입하기')}
          enabled={canSubmit}
          onPress={onSubmit}
        />
        <Pressable
          testID="signup-previous"
          onPress={onPrevious}
          accessibilityRole="button"
          style={styles.previousRow}
        >
          <Text style={styles.previousText}>{t('Previous', '이전')}</Text>
        </Pressable>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: authTokens.background, paddingHorizontal: 24 },
  title: {
    fontFamily: fontFamily.display,
    fontSize: 44,
    color: LIME,
    marginTop: 26,
  },
  body: { flex: 1 },
  // 아래 여백은 자판 위로 끌어올릴 때 칸 아래 남기는 여백(24)과 맞춘다 — 모자라면 iOS 가
  // 내용 끝을 넘겨 스크롤한 채 멈춘다(use-keyboard-field-scroll 주석).
  bodyContent: { paddingTop: 32, paddingBottom: 24 },
  gap10: { height: 10 },
  gap24: { height: 24 },
  hint: { marginTop: 8, color: authTokens.subtleGray, fontSize: 12, fontFamily: fontFamily.medium },
  error: { marginTop: 8, color: authTokens.errorRed, fontSize: 12, fontFamily: fontFamily.medium },
  actions: { paddingTop: 8, paddingBottom: 8 },
  previousRow: { alignItems: 'center', height: 48, justifyContent: 'center' },
  previousText: { color: authTokens.subtleGray, fontSize: 16, fontFamily: fontFamily.medium },
});
