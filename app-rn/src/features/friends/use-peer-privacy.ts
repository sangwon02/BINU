import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';

import { apiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { friendsKeys } from '@/api/hooks/useFriends';
import { friendProfileSchema } from '@/api/schemas/friends';

/**
 * 비공개 계정인 상대를 잠가 둔 동안 공개 전환을 다시 확인하는 주기.
 *
 * 서버는 비공개 · 공개 전환을 WS 로 알리지 않는다(`change_privacy`). 그래서 잠긴 방이 열려 있는
 * 동안에만 이 주기로 다시 묻는다 — 상대가 공개로 바꾸면 이 안에 입력창이 풀린다. 잠기지 않은
 * 방(공개 계정 · 친구 · 모름)은 묻지 않는다.
 */
export const PEER_PRIVACY_POLL_MS = 10_000;

/**
 * 일반 1:1 방 상대가 비공개 계정인가 (2026-10-29) — 친구 아님(`none`)인 상대의 입력창을 미리 잠글지,
 * 승인 대기(`requested`)로 잠근 입력창을 상대가 공개로 바꿔 풀지 가른다(`peerChatGate` 의 `peerPrivate`).
 *
 * 관계(`usePeerRelation`)는 앱 전역 목록으로 계산하지만 상대의 공개 여부는 목록에 없어서 프로필
 * (`GET /friends/{id}` 의 `is_private`)을 한 번 묻는다. 프로필 화면의 `useFriendProfile` 과 같은
 * 키 · 같은 요청이라 캐시를 나눠 쓰고, 관계가 바뀌는 동작 · WS 이벤트가 프로필 캐시도 함께 무효화한다
 * (`invalidateRelationQueries` · `invalidateFriendQueries`).
 *
 * 다만 그 화면의 5초 폴링은 물려받지 않는다 — 방은 오래 열려 있다. 비공개로 잠근 동안에만
 * {@link PEER_PRIVACY_POLL_MS} 로 다시 묻는다.
 *
 * `enabled` 가 거짓이면 묻지 않고 `null` 이다. 첫 조회 중 · 첫 조회 실패 · `is_private` 를 안 싣는
 * 옛 서버도 `null`(모름)이다 — 모르면 잠그지 않는다(예전 그대로). 한 번 받은 뒤 다시 묻다 실패하면
 * 마지막으로 받은 값을 그대로 둔다(React Query 기본) — 순간 오류로 잠금이 풀렸다 잠겼다 하지 않게.
 */
export function usePeerPrivacy(
  username: string | null | undefined,
  enabled: boolean,
): boolean | null {
  const id = username ?? '';
  const active = enabled && id.length > 0;
  const query = useQuery({
    queryKey: friendsKeys.profile(id),
    queryFn: () => apiClient.request(endpoints.friendProfile(id), { schema: friendProfileSchema }),
    enabled: active,
    refetchInterval: (q) => (q.state.data?.is_private === true ? PEER_PRIVACY_POLL_MS : false),
  });
  const isPrivate = active ? (query.data?.is_private ?? null) : null;

  // 비공개 → 공개로 바뀐 걸 봤다 — 서버는 그 순간 대기 중인 요청을 모두 승인했다(WS 알림 없음).
  // 관계 목록(친구 · 두 요청)을 다시 받아 승인 대기를 추가함 · 친구로 맞춘다(2026-10-29).
  const queryClient = useQueryClient();
  const previous = useRef<{ id: string; isPrivate: boolean | null } | null>(null);
  useEffect(() => {
    const before = previous.current;
    previous.current = { id, isPrivate };
    if (before?.id !== id || before.isPrivate !== true || isPrivate !== false) return;
    void queryClient.invalidateQueries({ queryKey: ['friends', 'list'] });
    void queryClient.invalidateQueries({ queryKey: friendsKeys.requests() });
    void queryClient.invalidateQueries({ queryKey: friendsKeys.sentRequests() });
  }, [id, isPrivate, queryClient]);

  return isPrivate;
}
