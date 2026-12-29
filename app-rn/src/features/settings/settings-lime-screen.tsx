import { LimeSettingsSection } from '@/features/assistant/settings/lime-settings-section';
import { useT } from '@/features/i18n/language-store';
import { SettingsSubpage } from '@/features/settings/components/settings-subpage';

/**
 * 설정 › 라임이 (AI) (2026-11-09 설정 묶기) — AI 를 켠 방 · 보이기 · 제안 · 약속 전 알림 · 모델.
 * 구역 라벨("라임이 (AI)")은 그대로 둔다 — 연달아 누르면 개발자 화면이 열리는 숨은 문이다.
 */
export function SettingsLimeScreen() {
  const t = useT();
  return (
    <SettingsSubpage title={t('Lime (AI)', '라임이 (AI)')} testID="settings-lime-screen">
      <LimeSettingsSection />
    </SettingsSubpage>
  );
}
