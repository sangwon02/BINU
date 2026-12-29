import { useModuleStore } from '@/store/module-store';

import { MODULE_STATUS } from './types';

/**
 * 모듈 세션이 READY 가 될 때까지 대기 (timeout 시 false).
 *
 * BLE `connect()` 는 이미 연결 파이프라인이 돌고 있으면(connectInFlight /
 * discovering~authenticating) 재스캔이 라이브 세션을 죽이는 걸 막으려고 그냥
 * 리턴한다 — 그 직후 `unlockConversation` 을 부르면 세션 암호채널이 아직 없어
 * ROOM_OPEN 이 fail-closed 로 막히고 "내 방 키 언랩에 실패했습니다" 가 떴다
 * (게이트 진입이 자동 재연결과 경합할 때, 예: 밀린 채팅 확인하러 재진입).
 * 게이트는 connect() 후 이걸로 READY 를 기다렸다가 언랩한다.
 *
 * mock/software 세션은 connect() 안에서 동기적으로 READY 가 되므로 즉시 통과.
 */
export function waitForModuleReady(timeoutMs = 12000): Promise<boolean> {
  if (useModuleStore.getState().status === MODULE_STATUS.ready) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      unsubscribe();
      resolve(false);
    }, timeoutMs);
    const unsubscribe = useModuleStore.subscribe((s) => {
      if (s.status === MODULE_STATUS.ready) {
        clearTimeout(timer);
        unsubscribe();
        resolve(true);
      }
    });
  });
}
