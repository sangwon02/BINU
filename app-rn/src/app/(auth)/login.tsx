import { router } from 'expo-router';

import { VerifyPhoneView } from '@/features/auth/components/verify-phone-view';
import { usePhoneAuth } from '@/features/auth/use-phone-auth';
import { loginNoticeMessage } from '@/features/auth/validation';
import { useT } from '@/features/i18n/language-store';
import { useAuthStore } from '@/store/auth-store';

/**
 * 휴대폰 번호 + 인증번호로 로그인하거나 가입한다 (2026-10-27 · 텔레그램식).
 *
 * 비밀번호 · '로그인 상태 유지' · 비밀번호 재설정 링크는 없앴다. 번호를 인증하면 가입된 번호는
 * 바로 들어가고((auth) 레이아웃이 채팅 목록으로 보낸다) 처음 보는 번호는 약관 → 가입으로 간다
 * (`usePhoneAuth`). 경로는 그대로 `/login` 이라 환영 화면의 버튼과 testID 가 그대로 산다.
 *
 * store.error 를 그리는 화면은 여전히 여기 하나다 — 강제 로그아웃 사유와 계정 전환 취소가
 * 이 화면으로 온다.
 */
export default function LoginRoute() {
  const t = useT();
  const error = useAuthStore((state) => state.error);
  const verification = usePhoneAuth();

  return (
    <VerifyPhoneView
      {...verification}
      subtitle={t(
        'Sign in or sign up\nwith your phone number.',
        '휴대폰 번호로 로그인하거나\n가입할 수 있어요.',
      )}
      noticeMessage={error ? loginNoticeMessage(error, t) : null}
      onPrevious={() => router.back()}
    />
  );
}
