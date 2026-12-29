import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useT } from '@/features/i18n/language-store';
import { fontFamily } from '@/theme';

import { authTokens } from '../auth-tokens';
import { AuthPrimaryButton } from './auth-primary-button';
import { dsColor } from '@/theme/design-system';

export interface TermsPrivacyViewProps {
  onContinue: () => void;
  /** 번호 인증 화면으로 돌아간다(2026-10-27 · 약관은 처음 보는 번호의 인증 뒤에 온다). */
  onPrevious: () => void;
}

const LIME = '#D8F859';

/**
 * Signup consent screen: age/ToS/Privacy required, marketing optional. 2026-10-27 부터
 * 처음 보는 번호가 인증을 마친 뒤에 온다(번호 인증 → 약관 → 이름).
 */
export function TermsPrivacyView({ onContinue, onPrevious }: TermsPrivacyViewProps) {
  const t = useT();
  const [age14, setAge14] = useState(false);
  const [tos, setTos] = useState(false);
  const [privacy, setPrivacy] = useState(false);
  const [marketing, setMarketing] = useState(false);

  const allChecked = age14 && tos && privacy && marketing;
  const canContinue = age14 && tos && privacy;

  const toggleAll = () => {
    const next = !allChecked;
    setAge14(next);
    setTos(next);
    setPrivacy(next);
    setMarketing(next);
  };

  return (
    <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
      <Text style={styles.title}>{'Terms &\nPrivacy'}</Text>
      <Text style={styles.subtitle}>
        {t(
          "Please review and agree to BINU's\nTerms of Service and Privacy Policy.",
          'BINU 서비스 이용약관과\n개인정보 처리방침을 확인하고 동의해 주세요.',
        )}
      </Text>

      <View style={styles.topSpacer} />

      <View style={styles.card}>
        <Pressable
          testID="terms-agree-all"
          onPress={toggleAll}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: allChecked }}
          style={styles.agreeAllRow}
        >
          <TermsCheckbox checked={allChecked} />
          <View style={styles.agreeAllText}>
            <Text style={styles.agreeAllLabel}>{t('Agree to All', '전체 동의')}</Text>
            <Text style={styles.agreeAllHint}>
              {t(
                'Includes all required and optional agreements.',
                '필수 · 선택 항목에 모두 동의합니다.',
              )}
            </Text>
          </View>
        </Pressable>

        <View style={styles.divider} />

        <TermsCheckboxRow
          testID="terms-age14"
          checked={age14}
          label={t('I am at least 14 years old.', '만 14세 이상입니다.')}
          onToggle={() => setAge14((v) => !v)}
        />
        <TermsCheckboxRow
          testID="terms-tos"
          checked={tos}
          label={t('(Required) Terms of Service', '(필수) 서비스 이용약관')}
          onToggle={() => setTos((v) => !v)}
        />
        <TermsCheckboxRow
          testID="terms-privacy"
          checked={privacy}
          label={t('(Required) Privacy Policy', '(필수) 개인정보 처리방침')}
          onToggle={() => setPrivacy((v) => !v)}
        />
        <TermsCheckboxRow
          testID="terms-marketing"
          checked={marketing}
          label={t('(Optional) Receive Product Updates', '(선택) 소식 · 업데이트 알림 받기')}
          onToggle={() => setMarketing((v) => !v)}
        />
      </View>

      <View style={styles.spacer} />

      <AuthPrimaryButton
        testID="terms-continue"
        text={t('Continue', '계속')}
        enabled={canContinue}
        onPress={onContinue}
      />
      <Pressable
        testID="terms-previous"
        onPress={onPrevious}
        accessibilityRole="button"
        style={styles.backRow}
      >
        <Text style={styles.backText}>{t('Previous', '이전')}</Text>
      </Pressable>
    </SafeAreaView>
  );
}

interface TermsCheckboxRowProps {
  checked: boolean;
  label: string;
  onToggle: () => void;
  testID?: string;
}

function TermsCheckboxRow({ checked, label, onToggle, testID }: TermsCheckboxRowProps) {
  return (
    <Pressable
      testID={testID}
      onPress={onToggle}
      accessibilityRole="checkbox"
      accessibilityState={{ checked }}
      style={styles.itemRow}
    >
      <TermsCheckbox checked={checked} />
      <Text style={styles.itemLabel}>{label}</Text>
    </Pressable>
  );
}

function TermsCheckbox({ checked }: { checked: boolean }) {
  return (
    <View style={[styles.box, checked ? styles.boxChecked : styles.boxUnchecked]}>
      <Text style={[styles.boxCheck, checked ? styles.boxCheckOn : styles.boxCheckOff]}>✓</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: authTokens.background, paddingHorizontal: 24 },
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
  topSpacer: { flex: 1, minHeight: 16 },
  card: {
    backgroundColor: dsColor.neutral.n700,
    borderRadius: 4,
    paddingHorizontal: 20,
    paddingVertical: 22,
    marginTop: -10,
  },
  agreeAllRow: { flexDirection: 'row', alignItems: 'center' },
  agreeAllText: { marginLeft: 12, flex: 1 },
  agreeAllLabel: { color: '#FFFFFF', fontSize: 17, fontFamily: fontFamily.semibold },
  agreeAllHint: {
    color: authTokens.subtleGray,
    fontSize: 13,
    fontFamily: fontFamily.medium,
    marginTop: 4,
  },
  divider: { height: 1, backgroundColor: dsColor.neutral.n600, marginVertical: 16 },
  itemRow: { flexDirection: 'row', alignItems: 'center', marginTop: 16 },
  itemLabel: {
    marginLeft: 12,
    color: dsColor.neutral.n100,
    fontSize: 15,
    fontFamily: fontFamily.medium,
  },
  box: {
    width: 24,
    height: 24,
    borderRadius: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  boxChecked: { backgroundColor: authTokens.lime },
  boxUnchecked: { backgroundColor: '#2B2B2B' },
  boxCheck: { fontSize: 14, fontFamily: fontFamily.bold },
  boxCheckOn: { color: '#000000' },
  boxCheckOff: { color: '#6E6E6E' },
  spacer: { flex: 1, minHeight: 24 },
  backRow: { alignItems: 'center', height: 48, justifyContent: 'center' },
  backText: { color: authTokens.subtleGray, fontSize: 16, fontFamily: fontFamily.medium },
});
