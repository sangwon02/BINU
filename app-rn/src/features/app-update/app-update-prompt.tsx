import Constants from 'expo-constants';
import { useEffect, useState } from 'react';
import { AppState, Linking, Platform } from 'react-native';

import { apiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { appVersionResponseSchema, type PlatformVersion } from '@/api/schemas/app-version';
import { NoticeDialog } from '@/components/notice-dialog';
import { useT } from '@/features/i18n/language-store';

import { updateNeed } from './app-update-model';

async function fetchPlatformVersion(): Promise<PlatformVersion | null> {
  try {
    const res = await apiClient.request(endpoints.appVersion, {
      auth: false,
      schema: appVersionResponseSchema,
      timeoutMs: 5_000,
    });
    return Platform.OS === 'ios' ? res.ios : res.android;
  } catch {
    // 옛 서버(404) · 통신 실패면 아무것도 띄우지 않는다.
    return null;
  }
}

/**
 * 새 버전 안내 (2026-12-01) — 루트 레이아웃에 한 번. 켤 때와 앱으로 돌아올 때 서버 숫자를 본다.
 * "나중에" 는 이번 실행 동안만 — 앱을 다시 켜면 또 묻는다. 필수 업데이트는 닫을 수 없다.
 */
export function AppUpdatePrompt() {
  const t = useT();
  const [info, setInfo] = useState<PlatformVersion | null>(null);
  const [later, setLater] = useState(false);

  useEffect(() => {
    const check = () => void fetchPlatformVersion().then(setInfo);
    check();
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') check();
    });
    return () => sub.remove();
  }, []);

  const need = updateNeed(Constants.expoConfig?.version ?? null, info);
  if (info === null || need === 'none' || (need === 'optional' && later)) return null;
  const required = need === 'required';
  return (
    <NoticeDialog
      visible
      testIDPrefix="app-update"
      title={
        required
          ? t('Update required', '업데이트가 필요해요')
          : t('New version', '새 버전이 나왔어요')
      }
      items={[
        required
          ? t(
              'This version is no longer supported. Please update to keep using BINU.',
              '이 버전은 더 이상 쓸 수 없어요. 새 버전으로 업데이트해 주세요.',
            )
          : t(
              'A new version with new features and fixes is available.',
              '새 기능과 고친 점이 들어 있어요. 업데이트해 주세요.',
            ),
      ]}
      confirmLabel={t('Update', '업데이트')}
      closeLabel={t('Later', '나중에')}
      dismissible={!required}
      onConfirm={() => void Linking.openURL(info.url).catch(() => undefined)}
      onDismiss={() => setLater(true)}
    />
  );
}
