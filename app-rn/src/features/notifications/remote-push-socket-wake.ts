import {
  getMessaging,
  onMessage,
  onNotificationOpenedApp,
  type RemoteMessage,
} from '@react-native-firebase/messaging';
import { useEffect } from 'react';

import { kauthorRelaySocket } from '@/api/ws/kauthor-relay-socket';
import { normalMessageSocket } from '@/api/ws/normal-message-socket';
import { chatSocket } from '@/api/ws/socket-client';
import { AUTH_STATUS } from '@/store/auth';
import { useAuthStore } from '@/store/auth-store';

/**
 * 원격 알림(FCM)이 오면 메시지 소켓을 바로 확인한다 (2026-11-26 · 안드로이드 수신 지연).
 *
 * ## 왜
 *
 * 서버는 수신자의 소켓으로 보낸 봉투에 5초 동안 ACK 가 없을 때만 원격 알림을 보낸다
 * (`messages.py::_push_fcm_best_effort`). 그러니 메시지 알림이 왔다는 것 자체가 "이 기기의
 * 메시지 소켓이 봉투를 못 받았다" 는 신호다.
 *
 *   - **앱이 앞에 있을 때 온 알림** — OS 는 배너를 띄우지 않고 앱에만 건넨다(`onMessage`).
 *     예전엔 아무도 듣지 않아서, 반쯤 끊긴 소켓을 하트비트가 알아챌 때까지(최대 35초)
 *     메시지가 안 보였다.
 *   - **알림을 눌러 백그라운드에서 돌아올 때** (`onNotificationOpenedApp`) — 안드로이드는
 *     백그라운드 동안 JS 타이머를 멈춰 하트비트가 돌지 않는다. 앞으로 나올 때의 확인(ping 후
 *     5초 대기)을 건너뛰고 바로 새로 붙어 큐를 받는다.
 *
 * 메시지 알림(`conversationId` 를 실은 것)일 때만 "죽은 것 같다" 로 본다 — 소켓이 최근에
 * 무엇이든 들었으면 그래도 ping 확인만 한다(`CheckAliveOptions.suspectDead`). 그 밖의 알림
 * (친구 요청 · 콕)은 평소처럼 확인만 한다.
 *
 * 화면 · 알림 표시는 건드리지 않는다 — 소켓만 깨운다.
 */
export function wakeSocketsForRemotePush(data: Record<string, unknown> | undefined): void {
  const isMessagePush = typeof data?.['conversationId'] === 'string';
  normalMessageSocket.checkAlive({ suspectDead: isMessagePush });
  // K_author 소켓은 평소에 조용한 게 정상이라 확인만 한다.
  kauthorRelaySocket.checkAlive();
  chatSocket.reconnectNow();
}

function onRemoteMessage(message: RemoteMessage): void {
  wakeSocketsForRemotePush(message.data);
}

/** 로그인한 셸에 한 번 마운트한다 (`(app)/_layout.tsx`). */
export function useRemotePushSocketWake(): void {
  const status = useAuthStore((state) => state.status);
  useEffect(() => {
    if (status !== AUTH_STATUS.authenticated) return undefined;
    const offs: (() => void)[] = [];
    try {
      const messaging = getMessaging();
      offs.push(onMessage(messaging, onRemoteMessage));
      offs.push(onNotificationOpenedApp(messaging, onRemoteMessage));
    } catch (error: unknown) {
      // Expo Go 등 FCM 네이티브 모듈이 없는 환경 — 하트비트 · 앞으로 나옴 확인은 그대로 돈다.
      console.warn('[push-wake] FCM listeners unavailable:', error);
    }
    return () => {
      for (const off of offs) off();
    };
  }, [status]);
}
