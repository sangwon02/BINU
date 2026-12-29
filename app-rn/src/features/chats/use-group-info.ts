/**
 * useGroupInfo · 봉인 GroupState · fetch + 로컬 복호 · P2-B Step 2 · 2026-08-03.
 *
 * `GET /groups/{gid}/state` 를 · TanStack Query 로 · 캐시하고 · 로컬 · master
 * key 로 · 복호해 · GroupStatePayload 를 · UI 에 · 공급한다. master key 가 ·
 * 없거나 · 복호 실패 · null.
 *
 * 참고: 이 훅은 · 서버 · `/conversations` · 응답의 · title / participant_user_ids
 * · 를 · 완전히 · 대체할 · 예정이지만 · 이번 스텝은 · use-normal-group 의
 * · members 계산에만 · 우선 · 연결. 다른 · UI (chats-home · settings sheet 등)
 * · 는 · P2-F 에서 · 로컬 파생 훅 도입 시 · 함께 · 이관.
 */

import { useQuery } from '@tanstack/react-query';

import { getGroupState, type GroupStateFetched } from './group-api';
import { getGroupMasterKey } from './group-master-key-store';
import { unsealGroupState, type GroupStatePayload } from './group-state-crypto';

export const groupStateQueryKey = (gid: string) => ['group-state', gid] as const;
export const groupPayloadQueryKey = (gid: string) => ['group-state-decoded', gid] as const;

export interface UseGroupInfoResult {
  /** 봉인 · fetch · 원본 (base64 → bytes) · null · 그룹 미존재 · fetch 실패. */
  server: GroupStateFetched | null;
  /** 복호된 · payload · null · master key 없음 · 복호 실패. */
  payload: GroupStatePayload | null;
  loading: boolean;
  refetch: () => Promise<unknown>;
}

/**
 * 그룹 봉인 state 를 · 서버에서 · fetch (react-query 캐시) + 로컬 master key 로
 * · 복호. `payload.members` 로 · UI 가 · 멤버 목록을 · 보고 · `payload.name` ·
 * `payload.description` 등도 · 여기서만 · 나온다.
 *
 * 구현 · 노트: · 복호도 · react-query · 로 · 감싸 · setState-in-effect · 를 · 회피
 * · 하고 · 첫 · 렌더 · 자연 · async pipeline · 유지.
 */
export function useGroupInfo(groupId: string): UseGroupInfoResult {
  const server = useQuery<GroupStateFetched | null>({
    queryKey: groupStateQueryKey(groupId),
    queryFn: () => getGroupState(groupId),
    enabled: groupId.length > 0,
  });

  const payload = useQuery<GroupStatePayload | null>({
    /**
     * ⚠️ 회귀 (2026-08-19): 키가 `['group-state-decoded', gid]` 뿐이라 **봉인 blob 에
     * 의존하지 않았다.** `queryFn` 은 `server.data` 를 클로저로 읽는데, 서버가 새
     * blob 을 받아와도 이 쿼리는 키가 그대로라 다시 돌 이유가 없다 — 복호 캐시에
     * 옛 멤버 목록이 그대로 남는다.
     *
     * 실제로 방장이 나간 사람을 정본에서 지웠는데도(로그 확인: "방장이 정본에서
     * 제거 · 3명 → 2명") 헤더의 "N명" 이 안 줄었다. 나감 신호에서 두 쿼리를 모두
     * 무효화해도, 복호 쿼리가 서버 쿼리보다 먼저 돌면 **옛 blob 을 다시 복호해**
     * 같은 값을 캐시한다.
     *
     * `dataUpdatedAt` 을 키에 넣어 서버 fetch 가 성공할 때마다 반드시 다시 복호한다.
     * 같은 값이어도 다시 도는데, 작은 blob 하나 여는 비용이라 정확성이 훨씬 싸다.
     */
    queryKey: [...groupPayloadQueryKey(groupId), server.dataUpdatedAt],
    queryFn: async () => {
      const state = server.data ?? null;
      if (state === null) return null;
      const masterKey = await getGroupMasterKey(groupId);
      if (masterKey === null) return null;
      try {
        return unsealGroupState(state.encryptedStateBlob, masterKey, state.pinnedOwnerPubKey);
      } finally {
        masterKey.fill(0);
      }
    },
    enabled: groupId.length > 0 && server.data !== undefined,
  });

  return {
    server: server.data ?? null,
    payload: payload.data ?? null,
    loading: server.isLoading || payload.isLoading,
    refetch: () => server.refetch(),
  };
}
