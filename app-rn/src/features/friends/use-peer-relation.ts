import { useState } from 'react';

import { useAuthStore } from '@/store/auth-store';

import {
  FRIEND_RELATION,
  resolveFriendRelation,
  type FriendRelation,
  type FriendRelationResult,
} from './friend-relation';
import { useFriendRelationLists } from './use-friend-relation-lists';

/**
 * 한 사람과 나의 관계 — 앱 전역 목록(친구 · 두 요청 목록 · 차단)으로만 계산한다 (2026-10-27).
 *
 * 대화방(일반 1:1 배너 · 입력창 잠금 · 비밀 대화 입구)처럼 오래 열려 있는 화면이 쓴다. 프로필
 * 쿼리(`useFriendProfile`)는 5초마다 다시 묻는 폴링이라 쓰지 않는다 — 목록들은 관계가 바뀌는
 * 동작과 서버 WS 이벤트(`friend-realtime-sync`)마다 다시 받아서 따로 묻지 않아도 맞는다.
 *
 * 목록을 아직 못 받았으면 `unknown` 이다 — 배너 · 버튼을 그리지 말고 기다린다.
 *
 * **다시 받는 사이의 `none` 은 가린다** (2026-10-29). 친구가 되는 순간(상대가 수락 · 내가 맞추가)
 * 목록 넷을 한꺼번에 다시 받는데, 보낸 줄 · 받은 줄이 친구 목록보다 먼저 오면 그 사이 어느 목록에도
 * 상대가 없어 `none` 이 된다 — 방에 "친구가 아닌 사용자예요" 배너나 비공개 잠금이 번쩍였다. 그래서
 * 목록을 받는 중에 새 값이 `none` 이고 마지막으로 다 받은 뒤의 관계가 친구가 되는 길목(승인 대기 ·
 * 나를 추가함 · 받은 요청 · 추가함)이었으면 그 관계를 그대로 둔다. 다 받고 나서도 `none` 이면 그때
 * `none` 이 된다.
 */
export interface PeerRelation extends FriendRelationResult {
  /** 서버가 한쪽 추가 · 차단을 아는가(`useSocialCapability`). 거짓이면 새 UI 를 그리지 않는다. */
  capable: boolean;
}

/** 다시 받는 사이 `none` 으로 내려가 보이면 가릴 관계 — 친구가 되는 길목이다. */
const HELD_THROUGH_REFETCH: ReadonlySet<FriendRelation> = new Set([
  FRIEND_RELATION.requested,
  FRIEND_RELATION.follower,
  FRIEND_RELATION.incoming,
  FRIEND_RELATION.following,
]);

/** 목록을 다 받은 상태에서 마지막으로 계산한 관계 — 누구 것인지 같이 든다. */
interface SettledRelation {
  username: string;
  result: FriendRelationResult;
}

const UNKNOWN: FriendRelationResult = {
  relation: FRIEND_RELATION.unknown,
  incomingRequestId: null,
};

export function usePeerRelation(username: string | null | undefined): PeerRelation {
  const me = useAuthStore((state) => state.username);
  const { capable, fetching, ...lists } = useFriendRelationLists();
  const next = username ? resolveFriendRelation({ targetIds: [username], me, ...lists }) : UNKNOWN;

  // 다 받은 상태의 관계를 기억한다 — 렌더 중에 바로 고친다(이전 렌더의 값을 들고 있는 React 의
  // 권장 방식 · 바뀔 때만 다시 그린다).
  const [settled, setSettled] = useState<SettledRelation | null>(null);
  if (
    !fetching &&
    username &&
    (settled?.username !== username ||
      settled.result.relation !== next.relation ||
      settled.result.incomingRequestId !== next.incomingRequestId)
  ) {
    setSettled({ username, result: next });
  }

  if (
    fetching &&
    next.relation === FRIEND_RELATION.none &&
    settled !== null &&
    settled.username === username &&
    HELD_THROUGH_REFETCH.has(settled.result.relation)
  ) {
    return { ...settled.result, capable };
  }
  return { ...next, capable };
}
