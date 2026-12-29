import { useEffect } from 'react';
import { AppState, Platform } from 'react-native';

import { apiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { getOrCreateDeviceId } from '@/features/module/ble/module-binding';
import { AUTH_STATUS } from '@/store/auth';
import { useAuthStore } from '@/store/auth-store';

import { endLetterActivities, isHomeWidgetAvailable, onLiveActivityToken } from './home-widget';

/**
 * 아이폰 편지 Live Activity(다이내믹 아일랜드) **치우기** — 2026-11-09 사용자 결정으로 메시지 알림은 앱 안
 * 배너와 OS 알림 둘뿐이다. 예전(2026-10-23)엔 앱이 push-to-start 토큰을 서버에 올리고 서버가 편지를 띄웠다.
 *
 * 이제 토큰을 올리지 않는다. 서버도 메시지로 편지를 띄우지 않는다(`server/binu_server/services/push.py`).
 * 다만 서버를 배포하기 전이거나 예전에 떠 있던 편지가 남아 있을 수 있어, 앱이 앞에 올 때마다 편지를 내리고
 * 서버에 "떠 있는 것 없음" 을 알린다. 앱이 앞에 있는 동안 새로 뜬 편지도 바로 내린다.
 */
export function useClearLetterActivities(): void {
  const status = useAuthStore((state) => state.status);

  useEffect(() => {
    if (Platform.OS !== 'ios' || !isHomeWidgetAvailable()) return undefined;
    if (status !== AUTH_STATUS.authenticated) return undefined;
    let disposed = false;

    const dismissLetters = async () => {
      await endLetterActivities();
      try {
        const deviceId = await getOrCreateDeviceId();
        if (!deviceId || disposed) return;
        await apiClient.request(endpoints.pushLiveActivitySync, {
          method: 'POST',
          body: { device_id: deviceId, active_ids: [] },
        });
      } catch (err) {
        console.warn('[live-activity] sync failed', err);
      }
    };

    const off = onLiveActivityToken((token) => {
      if (token.activityId !== null && AppState.currentState === 'active') void dismissLetters();
    });
    if (AppState.currentState === 'active') void dismissLetters();
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') void dismissLetters();
    });
    return () => {
      disposed = true;
      off();
      sub.remove();
    };
  }, [status]);
}
