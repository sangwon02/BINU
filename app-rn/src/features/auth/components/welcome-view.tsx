import { Pressable, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useT } from '@/features/i18n/language-store';

import { useWelcomeLayout } from './use-welcome-layout';
import { WelcomeMarkField } from './welcome-mark-field';

export interface WelcomeViewProps {
  onLoginPress: () => void;
  /** Defaults to the standard entry copy. */
  title?: string;
  subtitle?: string;
  /** 56 by default. */
  titleFontSize?: number;
}

/**
 * 2026-08 redesign — first entry after onboarding (Start → here). Black bg,
 * rotated brand-mark cluster behind the headline, lime CTA into login.
 * `#D8F859` is the redesign lime, kept local here rather than folded into
 * `authTokens.lime` (legacy-ported, #D6FE51) — see onboarding-tokens.ts.
 *
 * 2026-10-27: CTA 하나뿐이다 — 휴대폰 번호 인증이 로그인과 가입을 함께 받는다.
 */
export function WelcomeView({
  onLoginPress,
  title = 'Let’s get\nStarted',
  subtitle: subtitleProp,
  titleFontSize = 56,
}: WelcomeViewProps) {
  const t = useT();
  // 제목은 Michroma(한글 글리프 없음)라 영어 그대로, 부제는 Pretendard 라 표시 언어를 따른다.
  const subtitle =
    subtitleProp ?? t('Be Invisible,\nNever Unprotected', '보이지 않게,\n언제나 안전하게');
  const { styles, markWidth, markHeight } = useWelcomeLayout(title, titleFontSize);
  return (
    <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
      <WelcomeMarkField width={markWidth} height={markHeight} />

      {/* 줄 수는 문구의 \n 개수로 못박는다 — 폭이 모자라면 줄을 더 바꾸는 대신
          글자를 살짝 줄여 목업과 같은 줄바꿈을 지킨다. 제목 크기는 레이아웃 훅이
          글자 폭을 재서 미리 정한다(iOS 여러 줄 자동 축소는 단어를 끊는다). */}
      <View style={styles.textBlock}>
        <Text style={styles.title} numberOfLines={lineCount(title)}>
          {title}
        </Text>
        <Text
          style={styles.subtitle}
          numberOfLines={lineCount(subtitle)}
          adjustsFontSizeToFit
          minimumFontScale={0.8}
        >
          {subtitle}
        </Text>
      </View>

      <View style={styles.spacer} />

      <Pressable
        testID="welcome-login"
        onPress={onLoginPress}
        accessibilityRole="button"
        style={styles.ctaButton}
      >
        <Text style={styles.ctaText}>{t('Get Started with BINU', 'BINU 시작하기')}</Text>
      </Pressable>

      <View style={styles.bottomSpacer} />
    </SafeAreaView>
  );
}

function lineCount(text: string): number {
  return text.split('\n').length;
}
