import type { ReactElement } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AuthPrimaryButton } from '@/features/auth/components/auth-primary-button';
import { useT } from '@/features/i18n/language-store';
import { fontFamily } from '@/theme';
import { redesignType } from '@/theme/redesign';

import { FIND_COLORS, FIND_LAYOUT } from './find-theme';

export interface MyQrViewProps {
  /** 내 QR 카드(`MyQrCard`). 내 username 을 모르면 null 이고 공유도 막힌다. */
  card: ReactElement | null;
  onShare: () => void;
  onBack: () => void;
}

/**
 * 내 QR — 내 프로필에서 여는 화면의 골격: safe area + 스크롤되는 중앙 + 고정 하단 버튼.
 *
 * 모양은 같은 QR 흐름의 Find 를 따른다 — 왼쪽 위 라임 Michroma 제목, 라임 안내 한 줄, 가운데
 * 내 QR 카드, 아래 라임 CTA(공용 `AuthPrimaryButton`)와 그 밑 돌아가기 링크. 나가는 길이 그
 * 링크라 왼쪽 위 ‹ 는 두지 않는다. 카드가 계산하는 QR 크기(`QR_HORIZONTAL_INSET_PT`)가 화면
 * 여백 20 을 전제로 하므로 여백은 Find 와 같은 `FIND_LAYOUT.gutter` 다.
 *
 * 문구는 #167 언어 설정을 따른다(`useT`). 제목 `My QR` 은 Michroma 라 한글 글리프가 없어 언어와
 * 무관하게 영어다. 돌아가는 곳이 친구 목록이 아니라 내 프로필이라 링크는 `Back to Contacts` 가
 * 아니라 `Back` 이다 — develop(#169)도 내 프로필 · Add Contact 의 링크를 `Back` 으로 바꿨다.
 *
 * 순수 표시 컴포넌트다. 카드는 슬롯으로 받고, 공유와 이동은 라우트가 한다.
 */
export function MyQrView({ card, onShare, onBack }: MyQrViewProps) {
  const t = useT();
  return (
    <SafeAreaView testID="my-qr-screen" style={styles.root} edges={['top', 'bottom']}>
      <ScrollView contentContainerStyle={styles.body}>
        <Text style={styles.title} accessibilityRole="header">
          My QR
        </Text>
        <Text style={styles.subtitle}>
          {t('Show or share your QR code with friends.', '친구에게 내 QR을 보여주거나 공유하세요')}
        </Text>
        <View style={styles.center}>{card}</View>
      </ScrollView>

      <View style={styles.footer}>
        <AuthPrimaryButton
          testID="my-qr-share"
          text={t('Share QR Code', 'QR 공유')}
          enabled={card !== null}
          onPress={onShare}
        />
        <Pressable
          testID="my-qr-back"
          onPress={onBack}
          accessibilityRole="button"
          style={styles.link}
        >
          <Text style={styles.linkText}>{t('Back', '뒤로가기')}</Text>
        </Pressable>
      </View>
    </SafeAreaView>
  );
}

// 값은 Find(`find-view.tsx`)와 같다 — 같은 흐름의 두 화면이 오갈 때 제목 · 카드 · 버튼이
// 같은 자리에 선다.
const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: FIND_COLORS.background },
  body: { flexGrow: 1, paddingHorizontal: FIND_LAYOUT.gutter, paddingTop: 24, paddingBottom: 24 },
  title: { ...redesignType.displayHero, color: FIND_COLORS.lime },
  subtitle: {
    marginTop: 8,
    color: FIND_COLORS.lime,
    fontFamily: fontFamily.regular,
    fontSize: 15,
    lineHeight: 21,
  },
  center: { flex: 1, marginTop: 24, alignItems: 'center', justifyContent: 'center' },
  footer: { paddingHorizontal: FIND_LAYOUT.gutter, paddingTop: 8, paddingBottom: 16 },
  link: { marginTop: 22, height: 24, alignItems: 'center', justifyContent: 'center' },
  linkText: { color: FIND_COLORS.textSecondary, fontSize: 17, fontFamily: fontFamily.semibold },
});
