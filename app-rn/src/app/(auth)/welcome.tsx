import { router } from 'expo-router';

import { WelcomeView } from '@/features/auth/components/welcome-view';

/**
 * 첫 진입 화면. 버튼은 하나다(2026-10-27) — 휴대폰 번호 인증 한 번으로 로그인과 가입이 갈리므로
 * '계정이 없으신가요? 가입하기' 줄은 없앴다. 가입 완료 · 비밀번호 변경 완료 변형도 그 흐름과
 * 함께 사라졌다(가입하면 바로 로그인되고, 비밀번호는 없다).
 */
export default function WelcomeRoute() {
  return <WelcomeView onLoginPress={() => router.push('/(auth)/login')} />;
}
