import { StyleSheet, View } from 'react-native';

import {
  APP_LANGUAGES,
  APP_LANGUAGE_LABEL,
  useLanguageStore,
} from '@/features/i18n/language-store';
import { useSafeInsets } from '@/theme/use-safe-insets';

import { AuthPillToggle } from './auth-pill-toggle';

/**
 * 로그인 전 화면(온보딩 · 환영 · 번호 인증 · 약관 · 가입) 오른쪽 위의 언어 전환 (2026-12-05).
 *
 * 언어 설정 행은 설정 탭에만 있어 로그인한 뒤에야 닿는다. 그래서 처음 설치한 사람은 기본값인
 * 한국어로만 가입할 수밖에 없었다. (auth) 레이아웃이 화면들 위에 하나만 띄우므로, 화면을
 * 넘겨도 같은 자리에 그대로 있다. 고른 값은 설정에서 고른 것과 같은 스토어에 저장되고, 가입한
 * 뒤 설정에서 다시 바꿀 수 있다.
 *
 * 각 언어 이름을 그 언어로 적는다(English · 한국어). 지금 언어의 문구를 못 읽는 사람도 자기
 * 언어 이름은 알아본다.
 */
export function AuthLanguageToggle() {
  const insets = useSafeInsets();
  const language = useLanguageStore((s) => s.language);
  const setLanguage = useLanguageStore((s) => s.setLanguage);

  return (
    <View
      pointerEvents="box-none"
      style={[styles.anchor, { top: insets.top + 6, right: insets.right + 16 }]}
    >
      <AuthPillToggle
        testIDPrefix="auth-language"
        options={APP_LANGUAGES.map((id) => ({ id, label: APP_LANGUAGE_LABEL[id] }))}
        value={language}
        onChange={setLanguage}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  anchor: { position: 'absolute', zIndex: 10 },
});
