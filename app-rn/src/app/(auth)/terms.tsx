import { router, useLocalSearchParams } from 'expo-router';

import { TermsPrivacyView } from '@/features/auth/components/terms-privacy-view';

/**
 * 약관 동의 (2026-10-27 · 처음 보는 번호가 인증을 마친 뒤). 가입 티켓과 추천 @아이디는
 * 번호 인증 화면이 params 로 넘겨 주고, 여기서는 가입 화면으로 그대로 잇는다. 필수 항목에
 * 모두 동의해야 '계속' 이 켜지므로 `agreed` 는 그 사실을 서버(`terms_agreed`)까지 전한다.
 *
 * '이전' 은 번호 인증 화면으로 돌아간다 — 그 화면은 번호 입력 단계로 되돌아가 있어 다시
 * 인증해야 한다(티켓은 이 화면들의 params 에만 산다).
 */
export default function TermsRoute() {
  const { ticket, suggested } = useLocalSearchParams<{ ticket?: string; suggested?: string }>();
  return (
    <TermsPrivacyView
      onContinue={() =>
        router.push({
          pathname: '/(auth)/signup',
          params: { ticket: ticket ?? '', suggested: suggested ?? '', agreed: '1' },
        })
      }
      onPrevious={() => router.back()}
    />
  );
}
