import { useEffect, useState } from 'react';
import { AppState } from 'react-native';

import { apiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { FRIEND_PROFILE_POLL_MS } from '@/api/hooks/useFriends';
import { friendProfileSchema } from '@/api/schemas/friends';
import {
  PEER_MODULE_STATE,
  usePeerModuleDeviceState,
} from '@/features/module/option-b/peer-module-presence';

/** '붙어 있음' 을 믿는 시간 — 폴링 세 번 동안 새 응답이 없으면 버린다(모름 = 가림). */
const ATTACHED_TTL_MS = FRIEND_PROFILE_POLL_MS * 3;
/**
 * 한 번 조회에 기다리는 시간 — 망이 반쯤 끊겨 응답이 안 오면 끊는다(2026-11-03). 안 끊으면 5초마다 요청이
 * 쌓여 같은 서버로 가는 다른 요청까지 막을 수 있다(안드로이드는 호스트당 동시 5개).
 */
const REQUEST_TIMEOUT_MS = 10_000;

/**
 * 일반 1:1 모듈 보호(2026-11-01 · UI 방식) · 받는 쪽 — 상대 모듈이 지금 붙어 있나.
 *
 * 서버가 기억하는 값(친구 프로필의 `module_state` · 5초마다 다시 받음)과 실시간 붙임/뗌 신호를 합친다
 * (`usePeerModuleDeviceState`). 모르면(친구가 아님 · 아직 못 받음) 붙어 있지 않은 것으로 본다 — 가린다
 * (사용자 결정). 한동안 새 응답이 없으면 앞의 '붙어 있음' 도 버린다(그 사이 뗐을 수 있다 · 단톡 훅과 같다 ·
 * 2026-11-03). 조회 한 번 실패로는 버리지 않는다 — 망이 잠깐 흔들릴 때마다 글이 깜빡인다(2026-12-11).
 * `enabled` 가 false 면(이 방에 상대의 보호 글이 없음) 받지 않는다.
 *
 * React Query 를 쓰지 않는다 — 대화 훅(`useNormalConversation`)은 쿼리 공급자 없이도 돈다.
 */
export function usePeerModuleAttached(peerUserId: string, enabled: boolean): boolean {
  const [server, setServer] = useState<{ peer: string; state: string | null; at: number } | null>(
    null,
  );
  const [validSince, setValidSince] = useState(() => Date.now() - ATTACHED_TTL_MS);
  useEffect(() => {
    if (!enabled || peerUserId === '') return undefined;
    let live = true;
    // 요청 순번 — 늦게 도착한 옛 응답이 더 새 응답(예: 뗌)을 덮지 않게 한다.
    let sent = 0;
    let applied = 0;
    // 앞 요청이 아직 안 끝났으면 새로 보내지 않는다 — 한 번에 하나만.
    let inFlight = false;
    let lastOk = 0;
    const load = (): void => {
      // 서버 값의 기준 시각은 요청을 **보낸** 때다 — 응답을 기다리는 사이 온 실시간 뗌 신호가 이긴다.
      const startedAt = Date.now();
      // 한동안 새 응답이 없었으면(끊김 · 요청이 매달림) 그 전의 '붙어 있음' 을 버린다 — 모름 = 가림.
      if (startedAt - lastOk > ATTACHED_TTL_MS) setValidSince(startedAt - ATTACHED_TTL_MS);
      if (inFlight || AppState.currentState === 'background') return; // 뒤에서는 아무도 안 본다
      inFlight = true;
      const seq = ++sent;
      apiClient
        .request(endpoints.friendProfile(peerUserId), {
          schema: friendProfileSchema,
          timeoutMs: REQUEST_TIMEOUT_MS,
        })
        .then(
          (profile) => {
            inFlight = false;
            if (!live || seq < applied) return;
            applied = seq;
            lastOk = startedAt;
            setServer({ peer: peerUserId, state: profile.module_state ?? null, at: startedAt });
          },
          () => {
            inFlight = false;
          },
        );
    };
    load();
    const timer = setInterval(load, FRIEND_PROFILE_POLL_MS);
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') load();
    });
    return () => {
      live = false;
      clearInterval(timer);
      sub.remove();
    };
  }, [peerUserId, enabled]);
  const state = usePeerModuleDeviceState(
    peerUserId,
    server !== null && server.peer === peerUserId
      ? { state: server.state, at: server.at }
      : undefined,
    validSince,
  );
  return state === PEER_MODULE_STATE.attached;
}
