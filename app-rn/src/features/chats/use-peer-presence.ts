import { useEffect, useState } from 'react';

import type { WsSignalEvent } from '@/api/ws/events';
import { chatSocket } from '@/api/ws/socket-client';

import { PEER_ACTIVITY, peerActivityUpdate, type PeerActivity } from './peer-presence';

/**
 * 이 방에서 상대가 지금 어디 있는지 (헤더 점).
 *
 * 레거시 비밀 스레드는 자체 WS 구독의 `onPresence` 콜백에서 이 상태를 만들었는데,
 * Option B 스레드는 그 구독을 쓰지 않아 헤더에 점이 아예 없었다. presence 판정 자체는
 * `peerActivityUpdate` (room-scoping · 자기 신호 필터 포함) 가 이미 들고 있으므로
 * 여기서는 구독만 붙인다.
 *
 * 동시 접속 요구를 켠 상대의 메시지가 왜 잠겼는지 사용자가 알 수 있는 유일한 단서라
 * 부가 정보가 아니다 — 점이 회색이면 "저쪽이 방에 없어서" 다.
 */
export function usePeerPresence(roomId: string, currentUser: string): PeerActivity {
  // 판정을 방 id 와 **함께** 들고 있는다. 방이 바뀔 때 effect 안에서 초기화(setState)
  // 하면 렌더 → effect → 렌더가 한 번 더 돌고(cascading render), 그 사이 한 프레임 동안
  // 이전 방의 점이 새 방에 그대로 보인다. 값에 방 id 를 묶어 두면 읽는 쪽에서
  // "이 방 것이 아니면 unknown" 으로 바로 걸러진다 — 추가 렌더가 없다.
  const [seen, setSeen] = useState<{ roomId: string; activity: PeerActivity }>({
    roomId,
    activity: PEER_ACTIVITY.unknown,
  });

  useEffect(() => {
    if (!roomId || !currentUser) return;

    const off = chatSocket.onType('signal', (event) => {
      const next = peerActivityUpdate(event as WsSignalEvent, roomId, currentUser);
      if (next !== null) setSeen({ roomId, activity: next });
    });
    return off;
  }, [roomId, currentUser]);

  // 다른 방에서 켜져 있던 점이 새 방에서 그대로 보이면 "상대가 여기 있다" 는 거짓
  // 신호가 된다. 방이 다르면 아직 아무것도 못 본 것으로 취급한다.
  return seen.roomId === roomId ? seen.activity : PEER_ACTIVITY.unknown;
}
