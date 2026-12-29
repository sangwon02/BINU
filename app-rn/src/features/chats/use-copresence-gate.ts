import { useEffect, useRef } from 'react';

import { getModuleSession } from '@/features/module/module-session-provider';

import { peerRequiresKey, shouldHoldSenderKey, useCopresenceStore } from './copresence-lock-store';
import type { PeerActivity } from './peer-presence';

/**
 * 동시 접속 게이트 (뷰어 측) — 상대가 이 설정을 켠 방에서, 상대가 방을 나가면 그
 * 상대의 K_S 를 내 메모리에서 폐기한다.
 *
 * 강제의 본체는 서버다 (내가 방에 없으면 상대에게 내 wrap 을 안 준다). 다만 서버
 * 게이트는 **새 조회만** 막는다 — 상대가 나가기 전에 이미 내려받아 메모리에 들어온
 * 키는 그대로 남아 과거 메시지가 계속 읽힌다. 그 구멍을 여기서 닫는다.
 *
 * 화면을 가리는 게 아니라 키를 지운다 — `module_off` 와 같은 경로(`lockSenderRoomKey`)라
 * 렌더 계층을 우회해도 평문이 나오지 않는다. 상대가 다시 들어오면 refill 로 서버
 * wrap 을 다시 받아 모듈에서 언랩하므로 영구 손실은 아니다(이때 서버 게이트가
 * 최종 판단을 한다 — 상대가 실제로 방에 있어야 200 이 온다).
 *
 * 전이가 일어난 순간에만 동작한다. 매 렌더마다 lock/refill 을 반복하면 ROOM_OPEN 이
 * 계속 재발행되어 게이트 무한 루프와 같은 증상이 된다.
 */
export function useCopresenceGate(params: {
  roomId: string;
  peer: string | null;
  currentUser: string;
  peerActivity: PeerActivity;
}): void {
  const { roomId, peer, currentUser, peerActivity } = params;
  const peerRequires = useCopresenceStore((s) =>
    peer ? s.peerRequires[peerRequiresKey(roomId, peer)] === true : false,
  );
  const heldRef = useRef<boolean | null>(null);

  useEffect(() => {
    if (!roomId || !peer || peer.length === 0) return;

    const hold = shouldHoldSenderKey({
      senderRequiresCopresence: peerRequires,
      senderActivity: peerActivity,
    });
    if (heldRef.current === hold) return;
    heldRef.current = hold;

    const session = getModuleSession(currentUser);
    if (hold) session.refillSenderRoomKey(roomId, peer);
    else session.lockSenderRoomKey(roomId, peer);
  }, [roomId, peer, currentUser, peerRequires, peerActivity]);

  useEffect(() => {
    return () => {
      heldRef.current = null;
    };
  }, [roomId]);
}
