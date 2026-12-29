import {
  useBlocks,
  useFriendRequests,
  useFriends,
  useSentFriendRequests,
} from '@/api/hooks/useFriends';
import type { BlockedUser, FriendRequest, FriendSummary } from '@/api/schemas/friends';

import { useSocialCapability } from './use-social-capability';

/**
 * 관계 판정(`resolveFriendRelation`)에 넣을 앱 전역 목록 넷 — 친구 · 보낸 줄 · 받은 줄 · 차단
 * (2026-10-27). 프로필 · QR · 아이디 검색 · 대화방 배너가 같은 목록을 같은 규칙으로 넘겨야 한
 * 사람이 화면마다 다른 관계로 보이지 않는다.
 *
 * 차단 목록은 서버가 차단을 알 때만 묻는다(`useSocialCapability`). 옛 서버면 `undefined` —
 * 판정에서 빠진다. 새 서버인데 아직 못 받았으면 `null`(판정이 `unknown` 으로 기다린다), 받다가
 * 실패했으면 빈 목록으로 친다 — 차단 목록 하나 때문에 버튼이 영영 안 뜨면 안 된다.
 */
export interface FriendRelationLists {
  friends: FriendSummary[] | undefined;
  sentRequests: FriendRequest[] | undefined;
  receivedRequests: FriendRequest[] | undefined;
  blocks: BlockedUser[] | null | undefined;
  /** 서버가 한쪽 추가 · 차단을 아는가 — 화면이 새 버튼을 그릴지 가른다. */
  capable: boolean;
  /**
   * 넷 중 하나라도 지금 다시 받는 중인가 (2026-10-29). 관계가 바뀌면(수락 · 추가 · WS 이벤트) 넷을
   * 한꺼번에 다시 받는데 도착 순서가 제각각이라, 그 사이 목록끼리 어긋나 잠깐 `none` 으로 보일 수
   * 있다 — 오래 열려 있는 화면(`usePeerRelation`)이 그 순간을 가려 낼 때 본다.
   */
  fetching: boolean;
}

const NO_BLOCKS: BlockedUser[] = [];

export function useFriendRelationLists(): FriendRelationLists {
  const capable = useSocialCapability();
  const friends = useFriends();
  const sentRequests = useSentFriendRequests();
  const receivedRequests = useFriendRequests();
  const blocks = useBlocks({ enabled: capable });
  return {
    friends: friends.data,
    sentRequests: sentRequests.data,
    receivedRequests: receivedRequests.data,
    blocks: !capable ? undefined : (blocks.data ?? (blocks.isError ? NO_BLOCKS : null)),
    capable,
    fetching:
      friends.isFetching ||
      sentRequests.isFetching ||
      receivedRequests.isFetching ||
      (capable && blocks.isFetching),
  };
}
