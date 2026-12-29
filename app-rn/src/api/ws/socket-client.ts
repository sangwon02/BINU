import Constants from 'expo-constants';

import { useAuthStore } from '@/store/auth-store';

import { ChatSocket } from './socket';
import { HEARTBEAT_INTERVAL_MS } from './socket-heartbeat';

/** `/ws` 에 붙는 쿼리 — server `READ_CURSOR_REPLAY_QUERY` 와 같은 이름. */
const READ_CURSOR_REPLAY_QUERY = 'read_cursor_replay=1';

/**
 * App-wide realtime `/ws` socket singleton, authed from the auth store (same
 * token source the REST client uses). Screens call `chatSocket.connect()` and
 * subscribe via `onType`/`onEvent`; the socket itself handles reconnect/backoff
 * and the pending-send queue.
 */
function resolveWsUrl(): string {
  const base =
    (process.env.EXPO_PUBLIC_SERVER_WS_URL as string | undefined) ??
    (Constants.expoConfig?.extra?.serverWsUrl as string | undefined) ??
    'ws://localhost:5000';
  // 서버가 기억해 둔 1:1 읽음 커서를 접속 때 다시 받겠다는 표시 (2026-10-27 · server
  // `wants_peer_read_cursor_replay`). 이 빌드는 방 밖 커서를 앱 전역 처리가 받고, 방 화면이 다른 방
  // 커서를 거른다 — 그게 없는 옛 앱에는 서버가 다시 주지 않는다. 옛 서버는 이 쿼리를 무시한다.
  // 다시 준 프레임은 재생 표시(`cursorReplayed`)가 달려 오고, 방 화면 대신 앱 전역 처리가 기록한다.
  return `${base.replace(/\/$/, '')}/ws?${READ_CURSOR_REPLAY_QUERY}`;
}

export const chatSocket = new ChatSocket({
  url: resolveWsUrl(),
  getToken: () => useAuthStore.getState().token,
  // 서버의 앱 종료 / 백그라운드 판정 창(15초)보다 충분히 짧게 (`ChatSocketOptions.heartbeatMs`).
  heartbeatMs: 5_000,
  // 반쯤 끊긴 소켓 감지 — 메시지 · K_author 소켓과 같은 간격 (`ChatSocketOptions.pingIntervalMs`).
  pingIntervalMs: HEARTBEAT_INTERVAL_MS,
});
