import { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useT } from '@/features/i18n/language-store';
import { fontFamily } from '@/theme';

import { authTokens } from '../auth-tokens';
import { isValidPhoneNumber, PHONE_COUNTRY, type PhoneCountry } from '../validation';
import { AuthPillToggle } from './auth-pill-toggle';
import { AuthPrimaryButton } from './auth-primary-button';
import { useKeyboardFieldScroll } from './use-keyboard-field-scroll';
import { dsColor } from '@/theme/design-system';

export interface VerifyPhoneViewProps {
  phone: string;
  country: PhoneCountry;
  code: string;
  codeRequested: boolean;
  phoneVerified: boolean;
  isRequestingCode: boolean;
  isVerifyingCode: boolean;
  /** Server-side phone error (e.g. rejected by the SMS provider). Required/format errors are client-side. */
  phoneErrorMessage: string | null;
  /** Server-side code error (mismatch/expired/too many attempts). Required error is client-side. */
  codeErrorMessage: string | null;
  onPhoneChange: (value: string) => void;
  onCountryChange: (country: PhoneCountry) => void;
  onCodeChange: (value: string) => void;
  onSendCode: () => void;
  onResendCode: () => void;
  /**
   * 인증번호 칸 아래 '확인' 버튼. 확인은 이 버튼으로만 한다 — 6자리가 차거나 dev_code 로 채워져도
   * 저절로 확인하지 않는다(2026-10-30). 버튼은 인증번호를 받았고 숫자 6자리가 찼을 때만 켜진다.
   */
  onVerifyCode: () => void;
  /**
   * 인증 뒤 다음 단계로 가는 버튼. 주지 않으면 버튼을 그리지 않는다 — 휴대폰 로그인은 '확인' 으로
   * 인증이 끝나는 순간 알아서 넘어가서(세션 → 채팅 목록 · 새 번호 → 약관) 누를 일이 없다.
   */
  onContinue?: () => void;
  onPrevious: () => void;
  /** Defaults to the phone sign-in/sign-up copy. */
  subtitle?: string;
  previousLabel?: string;
  /** 인증번호와 무관한 안내(강제 로그아웃 사유 · 계정 전환 취소 등). 로그인 화면이 store.error 로 채운다. */
  noticeMessage?: string | null;
}

const LIME = '#D8F859';
/** 인증번호 자리수 — `usePhoneAuth` 의 CODE_LENGTH 와 같다(숫자로 이 길이가 차야 '확인' 이 켜진다). */
const CODE_LENGTH = 6;
/** '확인' 을 켤 인증번호 — 숫자로만 6자리(`usePhoneAuth` 의 COMPLETE_CODE 와 같다 · 2026-10-31). */
const COMPLETE_CODE = new RegExp(`^\\d{${CODE_LENGTH}}$`);
/**
 * 인증번호 칸의 입력 길이 상한 (2026-10-31). 6 으로 두면 문자 본문을 붙여 넣을 때 칸이 먼저
 * '[BINU]' 로 잘라 버려 숫자를 찾을 수 없다. 본문('[Web발신]' 머리 포함)이 통째로 들어오게
 * 넉넉히 두고, 숫자 6자리만 남기는 건 `usePhoneAuth` 의 onCodeChange 가 한다 — 칸에는 늘
 * 6자리까지만 보인다.
 */
const CODE_INPUT_MAX_LENGTH = 64;

/**
 * Phone verification step: SMS code request → '확인' 버튼으로 확인. 2026-10-27 부터 휴대폰
 * 로그인/가입의 첫 화면이다(`(auth)/login.tsx`). 예전엔 회원가입 · 비밀번호 재설정이 함께 썼다.
 */
export function VerifyPhoneView({
  phone,
  country,
  code,
  codeRequested,
  phoneVerified,
  isRequestingCode,
  isVerifyingCode,
  phoneErrorMessage,
  codeErrorMessage,
  onPhoneChange,
  onCountryChange,
  onCodeChange,
  onSendCode,
  onResendCode,
  onVerifyCode,
  onContinue,
  onPrevious,
  subtitle,
  previousLabel,
  noticeMessage,
}: VerifyPhoneViewProps) {
  const t = useT();
  const [phoneTouched, setPhoneTouched] = useState(false);
  const [codeTouched, setCodeTouched] = useState(false);
  const scrollRef = useRef<ScrollView>(null);
  const codeInputRef = useRef<TextInput>(null);
  // 화면 단위 안내(강제 로그아웃 사유 등)는 번호 칸을 쓸 때도 함께 보이게 끌어올린다 — 그 안내가
  // 보이는 건 번호를 넣기 전뿐이다(발송하면 내린다).
  const keyboard = useKeyboardFieldScroll<'phone' | 'code' | 'notice'>(scrollRef, {
    alsoReveal: 'notice',
  });

  const phoneValid = isValidPhoneNumber(phone, country);
  const canSendCode = phoneValid && !codeRequested && !isRequestingCode;

  const phoneClientError = !phoneTouched
    ? null
    : phone.trim().length === 0
      ? t('Phone number is required.', '휴대폰 번호를 입력해 주세요.')
      : !phoneValid
        ? t('Enter a valid phone number.', '올바른 휴대폰 번호를 입력해 주세요.')
        : null;
  const phoneError = phoneClientError ?? phoneErrorMessage;

  const codeClientError =
    codeTouched && codeRequested && code.trim().length === 0
      ? t('Verification code is required.', '인증번호를 입력해 주세요.')
      : null;
  const codeError = codeClientError ?? codeErrorMessage;

  // 인증번호를 보내면 인증번호 칸으로 포커스를 옮긴다. 안드로이드는 '인증번호 받기' 를 눌러도
  // 번호 칸 자판이 내려가지 않을 수 있다(번호 칸이 잠기기만 하고 RN 은 자판을 따로 내리지 않는다)
  // — 그대로 두면 작은 폰에서 인증번호 칸이 자판 밑에 깔린 채 남는다. 포커스가 옮겨 가야 위의
  // 스크롤이 그 칸을 끌어올린다. iOS 는 잠긴 번호 칸이 자판을 내리므로, 여기서 인증번호 자판
  // (문자 인증번호 제안)이 다시 뜬다. dev_code 로 이미 채워졌으면 옮기지 않는다 — 발송 때 자판을
  // 내렸고(usePhoneAuth) 채워진 번호를 보고 '확인' 만 누르면 된다.
  //
  // ⚠️ 한 프레임 미룬다 — 인증번호 칸은 방금 이 렌더에서 잠금이 풀렸다(editable). 안드로이드
  // Fabric 은 같은 프레임에 쌓인 뷰 명령(focus)을 속성 반영보다 먼저 실행해서, 바로 부르면 아직
  // 잠긴 칸에 포커스를 넣으려다 조용히 실패할 수 있다.
  const awaitingCode = codeRequested && code.length === 0;
  useEffect(() => {
    if (!awaitingCode) return;
    const frame = requestAnimationFrame(() => codeInputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [awaitingCode]);

  // 확인 중에는 인증번호 칸을 잠근다 — 서버가 이미 받은 코드로 결과(세션 · 가입 티켓)가 오는 중이다.
  const codeEditable = codeRequested && !phoneVerified && !isVerifyingCode;
  // '확인' 은 칸이 열려 있고(받았고 · 인증 전 · 확인 중 아님) 숫자 6자리가 찼을 때만 켠다. 틀렸다는
  // 오류가 떠 있으면(고치면 지워진다) · 다시 받는 중이면 끈다 — 같은 코드를 또 보내 잠금만 앞당기거나,
  // 곧 바뀔 코드로 확인하지 않게. 숫자가 아닌 6글자('[BINU]' 등)로는 켜지 않는다(2026-10-31).
  const canVerifyCode =
    codeEditable && !isRequestingCode && codeErrorMessage === null && COMPLETE_CODE.test(code);
  // '다시 받기' 는 확인 중 · 인증 뒤에는 끈다(2026-10-31) — 서버가 이미 받은 코드로 결과가 오는
  // 중이라 새 코드는 문자와 발송 한도만 쓴다(usePhoneAuth 도 막는다).
  const canResendCode = !isRequestingCode && !isVerifyingCode && !phoneVerified;

  // 확인이 틀려(인증번호 칸 오류) 칸이 다시 열리면 포커스를 돌려준다 — 확인 전에 자판을 내리고
  // (usePhoneAuth) 칸이 잠겨서 포커스가 빠져 있다. 그대로 두면 칸을 다시 눌러야 고칠 수 있다.
  // 포커스가 돌아오면 자판도 다시 뜨고 위의 스크롤이 오류 · '다시 받기' 까지 끌어올린다. 오류는
  // 잠금이 풀리기 전 렌더에 먼저 올 수 있어 둘 다 참이 될 때 한 번 준다. 토스트로 가는 오류(연결
  // 실패 등)는 칸 오류가 아니라 건드리지 않는다. 한 프레임 미루는 이유는 위와 같다(방금 풀린 칸).
  const refocusAfterCodeError = codeErrorMessage !== null && codeEditable;
  useEffect(() => {
    if (!refocusAfterCodeError) return;
    const frame = requestAnimationFrame(() => codeInputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [refocusAfterCodeError]);

  return (
    <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
      {/* 자판이 올라오면 그 높이만큼 스크롤 영역을 줄이고 포커스된 칸을 끌어올린다 —
          창이 줄어들지 않아 그냥 두면 작은 폰에서 인증번호 칸과 그 아래 안내가 자판 밑에
          깔린다(예전 로그인 화면 login-view 와 같은 처리). */}
      <ScrollView
        testID="verify-phone-scroll"
        ref={scrollRef}
        style={[styles.body, { marginBottom: keyboard.bottomPadding }]}
        contentContainerStyle={styles.bodyContent}
        keyboardShouldPersistTaps="handled"
        onLayout={keyboard.onViewportLayout}
        onScrollBeginDrag={keyboard.onScrollBeginDrag}
        onScrollEndDrag={keyboard.onScrollEndDrag}
        onMomentumScrollEnd={keyboard.onMomentumScrollEnd}
        onContentSizeChange={keyboard.onContentSizeChange}
      >
        <Text style={styles.title}>{'Verify\nYour Phone'}</Text>
        <Text style={styles.subtitle}>
          {subtitle ??
            t(
              'Sign in or sign up\nwith your phone number.',
              '휴대폰 번호로 로그인하거나\n가입할 수 있어요.',
            )}
        </Text>

        <View style={styles.gap32} />

        {/* 번호를 넣고 바로 누를 '인증번호 받기' 까지 한 덩어리로 잰다 — 자판이 떠 있어도 버튼이
            그 위에 보이게 끌어올린다. */}
        <View testID="verify-phone-phone-block" onLayout={keyboard.fieldLayout('phone')}>
          <View style={styles.labelRow}>
            <Text style={styles.label}>{t('Phone Number', '휴대폰 번호')}</Text>
            <Text style={styles.required}> *</Text>
            <View style={styles.spacerRow} />
            {/* 나라 — 번호 칸과 같이 인증번호를 받은 뒤에는 잠근다. */}
            <AuthPillToggle
              testIDPrefix="verify-phone-country"
              options={[
                { id: PHONE_COUNTRY.kr, label: t('Korea +82', '한국 +82') },
                { id: PHONE_COUNTRY.us, label: t('US +1', '미국 +1') },
              ]}
              value={country}
              onChange={onCountryChange}
              disabled={codeRequested}
            />
          </View>
          <View style={styles.gap10} />
          <View style={styles.field}>
            <TextInput
              testID="verify-phone-phone"
              value={phone}
              onChangeText={onPhoneChange}
              onFocus={keyboard.fieldFocus('phone')}
              onBlur={() => {
                keyboard.fieldBlur();
                setPhoneTouched(true);
              }}
              editable={!codeRequested}
              placeholder={t('Phone number (no hyphens)', '휴대폰 번호 (- 없이)')}
              placeholderTextColor={authTokens.subtleGray}
              keyboardType="number-pad"
              // 미국 번호는 '+1 (415) 555-0123' 꼴로 붙여 넣어도 잘리지 않게 넉넉히 둔다.
              maxLength={country === PHONE_COUNTRY.us ? 17 : 13}
              style={styles.fieldInput}
            />
          </View>
          {phoneError ? (
            <Text testID="verify-phone-phone-error" style={styles.error}>
              {phoneError}
            </Text>
          ) : null}
          <View style={styles.gap12} />
          <AuthPrimaryButton
            testID="verify-phone-send-code"
            text={t('Send Code', '인증번호 받기')}
            enabled={canSendCode}
            onPress={onSendCode}
          />
        </View>

        <View style={styles.gap24} />

        {/* 인증번호 칸 아래의 '다시 받기' · 확인 중 · 오류까지 한 덩어리로 잰다 — 자판이 떠 있어도
            틀렸다는 안내와 다시 받기 링크가 보이게 끌어올린다. */}
        <View testID="verify-phone-code-block" onLayout={keyboard.fieldLayout('code')}>
          <View style={styles.labelRow}>
            <Text style={styles.label}>{t('Verification Code', '인증번호')}</Text>
            <Text style={styles.required}> *</Text>
          </View>
          <View style={styles.gap10} />
          <View style={styles.field}>
            <TextInput
              ref={codeInputRef}
              testID="verify-phone-code"
              value={code}
              onChangeText={onCodeChange}
              onFocus={keyboard.fieldFocus('code')}
              onBlur={() => {
                // 확인 중에 잠겨서 생긴 blur 는 포커스를 놓지 않은 것으로 친다 — 안드로이드는 포커스된
                // 칸이 잠기면 포커스만 빼고 자판은 남긴다. 놓아 버리면 그 아래 오류 · '확인' 버튼이
                // 묶음을 키워도 끌어올리지 않아 자판에 가린다. 자판이 내려가면 훅이 알아서 멈춘다.
                // usePhoneAuth 가 확인 전에('확인' 을 누르면) 자판을 내린다 — 그 blur 가 잠근 뒤에 와서
                // 포커스를 붙들어도 자판이 내려가니 훅이 멈춘다.
                if (!isVerifyingCode) keyboard.fieldBlur();
                setCodeTouched(true);
              }}
              editable={codeEditable}
              placeholder={t('Enter verification code', '인증번호를 입력하세요')}
              placeholderTextColor={authTokens.subtleGray}
              keyboardType="number-pad"
              // 문자로 온 인증번호를 키보드 위에 제안한다(iOS 'oneTimeCode' · Android 'sms-otp').
              textContentType="oneTimeCode"
              autoComplete="sms-otp"
              maxLength={CODE_INPUT_MAX_LENGTH}
              style={styles.fieldInput}
            />
          </View>

          {codeRequested ? (
            <>
              <View style={styles.gap12} />
              <View style={styles.resendRow}>
                <Text style={styles.resendHint}>
                  {t("Didn't receive it? ", '인증번호가 안 왔나요? ')}
                </Text>
                <Pressable
                  testID="verify-phone-resend-code"
                  onPress={onResendCode}
                  disabled={!canResendCode}
                  accessibilityRole="button"
                >
                  <Text style={styles.resendLink}>{t('Resend Code', '다시 받기')}</Text>
                </Pressable>
              </View>
            </>
          ) : null}

          {/* '확인 중…' 은 아래 '확인' 버튼 글자로 보인다. */}
          {phoneVerified ? (
            <Text testID="verify-phone-verified" style={styles.verified}>
              {t('✓ Phone number verified', '✓ 휴대폰 번호 인증 완료')}
            </Text>
          ) : !isVerifyingCode && codeError ? (
            <Text testID="verify-phone-code-error" style={styles.error}>
              {codeError}
            </Text>
          ) : null}
        </View>

        <View style={styles.gap16} />

        {/* 인증번호를 넣고 바로 누를 버튼 — 인증번호 칸에 포커스가 가면 자판 위로 함께 끌어올린다
            (칸 윗변은 넘기지 않는다). 확인 중에는 꺼진 채 '확인 중…' 을 보인다. */}
        <View testID="verify-phone-verify-block" onLayout={keyboard.actionLayout('code')}>
          <AuthPrimaryButton
            testID="verify-phone-verify"
            text={isVerifyingCode ? t('Verifying…', '확인 중…') : t('Confirm', '확인')}
            enabled={canVerifyCode}
            onPress={onVerifyCode}
          />
        </View>

        {/* 안내는 따로 잰다(어느 칸을 쓰든 함께 끌어올린다). 안내가 없어도 View 는 남겨 둔다 —
            높이 0 으로 다시 재야 지난 안내 자리까지 스크롤하지 않는다. */}
        <View testID="verify-phone-notice-block" onLayout={keyboard.fieldLayout('notice')}>
          {noticeMessage ? (
            <Text testID="verify-phone-notice" style={styles.notice}>
              {noticeMessage}
            </Text>
          ) : null}
        </View>

        <View style={styles.spacer} />

        {onContinue ? (
          <AuthPrimaryButton
            testID="verify-phone-continue"
            text={t('Continue', '계속')}
            enabled={phoneVerified}
            onPress={onContinue}
          />
        ) : null}
        <Pressable
          testID="verify-phone-previous"
          onPress={onPrevious}
          accessibilityRole="button"
          style={styles.previousRow}
        >
          <Text style={styles.previousText}>{previousLabel ?? t('Previous', '이전')}</Text>
        </Pressable>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: authTokens.background },
  body: { flex: 1 },
  // flexGrow 라 자판이 닫혀 있으면 아래 flex 스페이서가 화면을 채워 '이전' 을 바닥에 붙이고,
  // 자판이 올라와 영역이 줄면 그대로 스크롤이 된다.
  bodyContent: { flexGrow: 1, paddingHorizontal: 24 },
  title: {
    fontFamily: fontFamily.display,
    fontSize: 44,
    lineHeight: 52,
    color: LIME,
    marginTop: 26,
  },
  subtitle: {
    fontFamily: fontFamily.medium,
    fontSize: 16,
    lineHeight: 24,
    color: LIME,
    marginTop: 12,
  },
  gap10: { height: 10 },
  gap12: { height: 12 },
  gap16: { height: 16 },
  gap24: { height: 24 },
  gap32: { height: 32 },
  labelRow: { flexDirection: 'row', alignItems: 'center' },
  spacerRow: { flex: 1 },
  label: { color: '#FFFFFF', fontSize: 16, fontFamily: fontFamily.semibold },
  required: { color: LIME, fontSize: 16, fontFamily: fontFamily.semibold },
  field: {
    height: 52,
    borderRadius: 4,
    backgroundColor: dsColor.neutral.n600, // 디자인 시스템 input/search_bar
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  fieldInput: { fontFamily: fontFamily.medium, fontSize: 16, color: '#FFFFFF', padding: 0 },
  resendRow: { flexDirection: 'row', alignItems: 'center' },
  resendHint: { color: authTokens.subtleGray, fontSize: 14, fontFamily: fontFamily.medium },
  resendLink: { color: LIME, fontSize: 14, fontFamily: fontFamily.semibold },
  verified: {
    marginTop: 16,
    color: authTokens.lime,
    fontSize: 13,
    fontFamily: fontFamily.semibold,
  },
  error: { marginTop: 8, color: authTokens.errorRed, fontSize: 12, fontFamily: fontFamily.medium },
  // 예전 로그인 화면(login-view)의 화면 단위 오류 문구와 같은 치수.
  notice: {
    marginTop: 16,
    color: authTokens.errorRed,
    fontSize: 13,
    fontFamily: fontFamily.medium,
  },
  spacer: { flex: 1, minHeight: 24 },
  previousRow: { alignItems: 'center', height: 48, justifyContent: 'center' },
  previousText: { color: authTokens.subtleGray, fontSize: 16, fontFamily: fontFamily.medium },
});
