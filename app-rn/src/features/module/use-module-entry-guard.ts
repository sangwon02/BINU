import { useRouter } from 'expo-router';
import { useEffect } from 'react';

import { useModuleStore } from '@/store/module-store';

import { MODULE_STATUS } from './types';

/**
 * 비밀방 진입 차단 가드 — 모듈이 연결돼 있지 않으면(off/error) 방/게이트 화면에
 * 머물 수 없다. 목록에서는 이미 비밀방이 숨겨지지만, 알림 탭·딥링크 등 우회
 * 경로로 들어온 경우 여기서 되돌려보낸다.
 *
 * 600ms 유예: 게이트 진입이 곧바로 connect() 를 걸어 off→discovering 으로
 * 전이하는 정상 흐름(mock/software 즉시 READY 포함)을 오탐으로 쫓아내지 않기
 * 위해, off/error 가 유예 후에도 유지될 때만 내보낸다.
 */
export function useModuleEntryGuard(): void {
  const router = useRouter();
  const status = useModuleStore((s) => s.status);

  useEffect(() => {
    if (status !== MODULE_STATUS.off && status !== MODULE_STATUS.error) return;
    const timer = setTimeout(() => {
      const now = useModuleStore.getState().status;
      if (now !== MODULE_STATUS.off && now !== MODULE_STATUS.error) return;
      if (router.canGoBack()) router.back();
      else router.replace('/');
    }, 600);
    return () => clearTimeout(timer);
  }, [status, router]);
}
