import { PrivacyPolicyScreen } from '@/features/settings/privacy-policy-screen';

/**
 * Route: /privacy-policy — 개인정보 처리방침 (2026-11-09). 설정 › 개인정보에서 연다. (app) 밖 최상위라
 * 로그인하지 않아도 열린다 — 처리방침은 가입 전에도 볼 수 있어야 한다.
 */
export default function PrivacyPolicyRoute() {
  return <PrivacyPolicyScreen />;
}
