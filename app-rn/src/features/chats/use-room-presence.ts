import { useEffect } from 'react';
import { AppState } from 'react-native';

import { wsRoomActive, wsRoomInactive } from '@/api/ws/outbound';
import { chatSocket } from '@/api/ws/socket-client';

/**
 * 이 방에 "들어와 있다/나갔다"를 서버에 알린다 (v3 컨텍스트 게이트).
 *
 * 서버(`ws.py`)와 수신측(`peer-presence.ts`)은 처음부터 `room_active`/
 * `room_inactive` 를 처리하고 있었지만, **보내는 쪽이 배선돼 있지 않았다** —
 * `wsRoomActive`/`wsRoomInactive` 는 정의만 있고 호출부가 0곳이었다. 그래서
 * 상대 presence 가 영원히 ACTIVE_OTHER 로 남았고(실측 12/12), 헤더 점은 늘
 * 회색이었으며 동시접속 게이트는 읽을 신호 자체가 없었다.
 *
 * 전송 시점:
 *   - 방 진입 / 포그라운드 복귀 → room_active
 *   - 방 이탈(unmount) / 백그라운드 → room_inactive
 *   - **소켓이 다시 열릴 때 → room_active 재전송**
 *
 * 마지막 항목이 없으면 조용히 굳는다. 서버의 재실 기록은 메모리라 서버가
 * 재시작하거나 소켓이 한 번 끊기면 비는데, 방에 앉아 있는 사용자는 다시 알릴
 * 계기가 없다. 그러면 "내 메시지 잠금" 을 켠 방에서 상대가 K_author 를 요청할
 * 때마다 서버가 `author_not_present` 로 막고, 방을 나갔다 들어오기 전까지
 * 대화가 통째로 막힌다 (2026-08-07 실기기 · 로그에 그 거절이 계속 찍혔다).
 *
 * 백그라운드를 이탈로 치는 이유: 화면이 꺼졌거나 다른 앱을 보고 있으면 "이 방을
 * 보고 있다"고 할 수 없다. 동시접속 게이트가 이 신호로 상대 키를 잠그므로,
 * 여기서 관대하게 굴면 게이트 전체가 헐거워진다 (fail-closed).
 */
export function useRoomPresence(roomId: string): void {
  useEffect(() => {
    if (!roomId) return;

    const enter = () => {
      chatSocket.connect();
      chatSocket.send(wsRoomActive(roomId));
    };
    const leave = () => {
      chatSocket.send(wsRoomInactive(roomId));
    };

    enter();

    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') enter();
      else leave();
    });
    // 재연결 = 서버가 내 재실을 잊었을 수 있는 순간. 다시 알린다.
    const offOpen = chatSocket.onType('ws_open', enter);

    return () => {
      sub.remove();
      offOpen();
      leave();
    };
  }, [roomId]);
}
