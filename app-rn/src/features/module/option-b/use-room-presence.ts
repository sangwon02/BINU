/**
 * 방 재실 게이트 · 화면 배선 훅 (K_author 축).
 *
 * 이름이 비슷한 `chats/use-room-presence` 와는 다른 일을 한다. 그쪽은 헤더의
 * 상대 접속 점을 위해 `room_active`/`room_inactive` 를 보내고 (서버가 잠금 판정의
 * 근거로 쓴다), 여기는 **이미 상대 RAM 에 들어간 K_author 사본을 회수**한다.
 * 서버 게이트만으로는 새 요청밖에 못 막는다.
 *
 * 방 화면이 떠 있는 동안만 "들어와 있다" 로 친다. 화면을 닫거나 앱이 백그라운드로
 * 가면 나간 것으로 본다 — 앱을 내려 둔 채로 상대가 계속 읽을 수 있으면 "그 방에
 * 들어가 있어야 한다" 가 말뿐인 규칙이 된다.
 *
 * 규칙 자체와 신호는 `room-presence-gate.ts` 에 있다. 여기는 언제 부를지만 안다.
 */

import { useEffect, useRef } from 'react';
import { AppState, type AppStateStatus } from 'react-native';

import { enterRoomPresence, leaveRoomPresence } from './room-presence-gate';

export interface UseRoomKAuthorPresenceParams {
  roomId: string;
  selfId: string;
  /** 그 방의 상대들. 1:1 이면 [상대], 그룹이면 멤버 전원 (자기 포함이어도 된다). */
  peers: readonly string[];
  /** 비밀방에서만 켠다. 일반방은 K_author 층이 없어 알릴 것이 없다. */
  enabled: boolean;
}

export function useRoomKAuthorPresence(params: UseRoomKAuthorPresenceParams): void {
  const { roomId, selfId, peers, enabled } = params;
  const peerKey = peers.slice().sort().join(',');

  // 언마운트 정리에서 최신 값을 읽어야 한다. 멤버가 늘어난 뒤 나가면 새로 들어온
  // 사람에게 회수 지시가 안 가는 일이 생긴다. 렌더 중 대입은 금지라 effect 에서 쓴다.
  const latest = useRef({ roomId, selfId, peers });
  useEffect(() => {
    latest.current = { roomId, selfId, peers };
  }, [roomId, selfId, peers]);

  useEffect(() => {
    if (!enabled || roomId === '' || selfId === '') return;
    void enterRoomPresence(roomId, selfId, peers);
    return () => {
      const cur = latest.current;
      void leaveRoomPresence(cur.roomId, cur.selfId, cur.peers);
    };
    // peerKey 로 배열 실제 변화만 감지.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, roomId, selfId, peerKey]);

  useEffect(() => {
    if (!enabled || roomId === '' || selfId === '') return;
    const onChange = (state: AppStateStatus): void => {
      const cur = latest.current;
      if (state === 'active') {
        // 포그라운드 복귀는 리마운트가 아니다 — 그룹 마운트 hydration 이 다시
        // 돌지 않으므로, 백그라운드 진입 때 나간 그룹 회수를 게이트가 wrap
        // 재-relay 로 직접 되돌리게 표시한다 (1:1 은 원래 경로 그대로다).
        void enterRoomPresence(cur.roomId, cur.selfId, cur.peers, { restoreGroupWrap: true });
        return;
      }
      // 'background' 와 'inactive' 둘 다 잠그는 쪽으로 본다. iOS 의 'inactive' 는
      // 알림 센터를 내린 짧은 순간에도 뜨지만, 잠갔다 푸는 비용은 신호 두 개고
      // 반대로 열어 두는 쪽은 규칙을 깨는 비용이다.
      void leaveRoomPresence(cur.roomId, cur.selfId, cur.peers);
    };
    const sub = AppState.addEventListener('change', onChange);
    return () => sub.remove();
  }, [enabled, roomId, selfId]);
}
