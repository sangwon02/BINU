import { useEffect, useMemo, useState } from 'react';
import { AppState } from 'react-native';
import { z } from 'zod';

import { apiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { FRIEND_PROFILE_POLL_MS } from '@/api/hooks/useFriends';
import {
  PEER_MODULE_STATE,
  type PeerModulePresenceMap,
  readPeerModuleDeviceState,
  resolvePeerModuleDeviceState,
  usePeerModulePresenceStore,
} from '@/features/module/option-b/peer-module-presence';

const groupModuleStatesSchema = z.object({
  states: z.record(z.string(), z.string().nullable()),
});

const NO_AUTHORS: ReadonlySet<string> = new Set();
const NO_PRESENCE: PeerModulePresenceMap = {};
const NO_DEVICE_AT: Readonly<Record<string, number>> = {};

/** '붙어 있음' 을 믿는 시간 — 폴링 세 번 동안 새 응답이 없으면 버린다(모름 = 가림). */
const ATTACHED_TTL_MS = FRIEND_PROFILE_POLL_MS * 3;
/**
 * 한 번 조회에 기다리는 시간 — 망이 반쯤 끊겨 응답이 안 오면 끊는다(2026-11-03). 안 끊으면 5초마다 요청이
 * 쌓여 같은 서버로 가는 다른 요청까지 막을 수 있다(안드로이드는 호스트당 동시 5개).
 */
const REQUEST_TIMEOUT_MS = 10_000;

/**
 * 일반 단톡 모듈 보호(2026-11-02 · UI 방식) · 받는 쪽 — 이 방에서 보호 글을 쓴 작성자 중 지금 모듈이 붙어 있는
 * 사람(소문자 user id).
 *
 * 서버가 기억하는 값(`GET /conversations/{id}/module-states` · 같은 방 멤버만 · 방마다 5초에 한 번)과 실시간
 * 붙임/뗌 신호를 작성자마다 합친다(나중 것 우선 · `resolvePeerModuleDeviceState`). 친구 프로필과 달리 친구가
 * 아닌 멤버의 상태도 온다. 방을 나간 작성자도 받도록 화면의 보호 글 작성자를 `authors` 로 함께 넘긴다
 * (2026-11-03 · 서버는 나간 멤버를 기억하지 않는다 · 이 값을 모르는 옛 서버는 무시하고 멤버만 준다). 모르면(못 받음 · 오래됨 · 이 경로가 없는 옛 서버) 붙어 있지 않은 것으로 본다 — 가린다.
 * 한동안 새 응답이 없으면 앞의 '붙어 있음' 도 버린다. 조회 한 번 실패로는 버리지 않는다(2026-12-11).
 * `enabled` 가 false 면(이 방에 남의 보호 글이 없음 · 비밀 단톡) 받지 않는다.
 *
 * React Query 를 쓰지 않는다 — 단톡 훅(`useNormalGroupWithDeps`)은 쿼리 공급자 없이도 돈다.
 * `authorIds` 는 호출하는 쪽이 메모해서 넘긴다.
 */
export function useAuthorsModuleAttached(
  groupId: string,
  authorIds: readonly string[],
  enabled: boolean,
): ReadonlySet<string> {
  const [server, setServer] = useState<{
    groupId: string;
    states: Readonly<Record<string, string | null>>;
    at: number;
  } | null>(null);
  const [validSince, setValidSince] = useState(() => Date.now() - ATTACHED_TTL_MS);
  const authorsQuery = authorIds.join(',');
  useEffect(() => {
    if (!enabled || groupId === '') return undefined;
    let live = true;
    // 요청 순번 — 늦게 도착한 옛 응답이 더 새 응답(예: 뗌)을 덮지 않게 한다.
    let sent = 0;
    let applied = 0;
    // 앞 요청이 아직 안 끝났으면 새로 보내지 않는다 — 한 번에 하나만.
    let inFlight = false;
    let lastOk = 0;
    const load = (): void => {
      // 서버 값의 기준 시각은 요청을 **보낸** 때다 — 응답을 기다리는 사이 온 실시간 뗌 신호가 이긴다
      // (`resolvePeerModuleDeviceState` 는 더 나중 것을 쓴다).
      const startedAt = Date.now();
      // 한동안 새 응답이 없었으면(끊김 · 요청이 매달림) 그 전의 '붙어 있음' 을 버린다 — 모름 = 가림.
      if (startedAt - lastOk > ATTACHED_TTL_MS) setValidSince(startedAt - ATTACHED_TTL_MS);
      if (inFlight || AppState.currentState === 'background') return; // 뒤에서는 아무도 안 본다
      inFlight = true;
      const seq = ++sent;
      apiClient
        .request(endpoints.conversationModuleStates(groupId), {
          schema: groupModuleStatesSchema,
          query: { authors: authorsQuery },
          timeoutMs: REQUEST_TIMEOUT_MS,
        })
        .then(
          (res) => {
            inFlight = false;
            if (!live || seq < applied) return;
            applied = seq;
            lastOk = startedAt;
            setServer({ groupId, states: res.states, at: startedAt });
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
  }, [groupId, enabled, authorsQuery]);
  // 꺼져 있으면(비밀 단톡 · 남의 보호 글 없음) 실시간 신호마다 다시 그리지 않게 구독하지 않는다.
  const presence = usePeerModulePresenceStore((s) => (enabled ? s.presence : NO_PRESENCE));
  const deviceAt = usePeerModulePresenceStore((s) => (enabled ? s.deviceAt : NO_DEVICE_AT));
  const attachedKey = useMemo(() => {
    if (!enabled) return '';
    const fresh = server !== null && server.groupId === groupId ? server : null;
    const attached: string[] = [];
    for (const authorId of authorIds) {
      const state = resolvePeerModuleDeviceState({
        local: readPeerModuleDeviceState(presence, authorId),
        localAt: deviceAt[authorId],
        // 답에 없는 작성자는 서버가 모르는 사람이다 — 응답을 못 받은 것과 다르다.
        server: fresh === null ? undefined : (fresh.states[authorId] ?? null),
        serverAt: fresh?.at ?? 0,
        validSince,
      });
      if (state === PEER_MODULE_STATE.attached) attached.push(authorId.toLowerCase());
    }
    return attached.sort().join('\n');
  }, [enabled, server, groupId, authorIds, presence, deviceAt, validSince]);
  // 붙어 있는 작성자가 그대로면 같은 Set 을 돌려준다 — 5초 폴링 · 실시간 신호마다 단톡 줄 전체를 다시
  // 만들지 않게(2026-11-02 검토).
  return useMemo(
    () => (attachedKey === '' ? NO_AUTHORS : new Set(attachedKey.split('\n'))),
    [attachedKey],
  );
}
