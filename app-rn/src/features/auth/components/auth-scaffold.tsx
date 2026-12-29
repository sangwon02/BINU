import type { ReactNode, RefObject } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useT } from '@/features/i18n/language-store';
import { fontFamily } from '@/theme';

import { authTokens } from '../auth-tokens';
import type { KeyboardFieldScroll } from './use-keyboard-field-scroll';

export interface AuthScaffoldProps {
  title?: string;
  onBack: () => void;
  bottomBar?: ReactNode;
  children: ReactNode;
  /** `useKeyboardFieldScroll` 에 넘긴 ref — 본문 스크롤에 물린다. */
  scrollRef?: RefObject<ScrollView | null>;
  /**
   * 넘기면 자판이 올라올 때 아래 버튼 묶음(없으면 본문)을 자판 위로 올리고 본문 높이를
   * 훅에 알려 준다. 안 넘기면 예전 그대로.
   */
  keyboard?: Pick<
    KeyboardFieldScroll<string>,
    'bottomPadding' | 'onViewportLayout' | 'onScrollBeginDrag'
  >;
}

/** Legacy AuthScaffold: black bg, back + centered title, scroll body, bottom CTA. */
export function AuthScaffold({
  title,
  onBack,
  bottomBar,
  children,
  scrollRef,
  keyboard,
}: AuthScaffoldProps) {
  const t = useT();
  // 창이 줄어들지 않아(`useKeyboardFieldScroll` 주석) 자판 높이만큼 직접 올린다. 닫히면 0.
  const lift = keyboard ? { marginBottom: keyboard.bottomPadding } : null;
  return (
    <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
      <View style={styles.topBar}>
        <Pressable
          onPress={onBack}
          accessibilityRole="button"
          accessibilityLabel={t('Back', '뒤로')}
          style={styles.back}
        >
          <Text style={styles.backIcon}>‹</Text>
        </Pressable>
        <Text style={styles.title}>{title ?? t('binu Sign in', 'binu 로그인')}</Text>
      </View>
      <ScrollView
        testID="auth-scaffold-scroll"
        ref={scrollRef}
        style={[styles.body, bottomBar ? null : lift]}
        contentContainerStyle={styles.bodyContent}
        keyboardShouldPersistTaps="handled"
        onLayout={keyboard?.onViewportLayout}
        onScrollBeginDrag={keyboard?.onScrollBeginDrag}
      >
        {children}
      </ScrollView>
      {bottomBar ? (
        <View testID="auth-scaffold-bottom" style={[styles.bottom, lift]}>
          {bottomBar}
        </View>
      ) : null}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: authTokens.background },
  topBar: { height: 52, justifyContent: 'center' },
  back: {
    position: 'absolute',
    left: 8,
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  backIcon: { color: '#FFFFFF', fontSize: 30, lineHeight: 32 },
  title: { textAlign: 'center', color: '#FFFFFF', fontSize: 18, fontFamily: fontFamily.semibold },
  body: { flex: 1 },
  bodyContent: { paddingHorizontal: 24 },
  bottom: { paddingHorizontal: 24, paddingTop: 8, paddingBottom: 28 },
});
