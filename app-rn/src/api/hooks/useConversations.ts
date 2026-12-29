import { useQuery } from '@tanstack/react-query';
import { useCallback, useMemo } from 'react';

import { apiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { parseConversationList } from '@/features/chats/chats-model';
import {
  conversationsCacheStore,
  persistConversationsSnapshot,
} from '@/features/chats/conversations-cache-store';
import { useNormalGroupStore } from '@/features/chats/normal-group-store-instance';
import { useSecretGroupMessageStore } from '@/features/chats/secret-group-message-store-instance';
import { useLocalNormalConversations } from '@/features/chats/use-local-normal-conversations';
import { useLocalSecretConversations } from '@/features/chats/use-local-secret-conversations';
import type { SealedPreviewRow } from '@/features/chats/normal-message-db';
import {
  presentSummaryPreview,
  type NormalUnlockLookup,
} from '@/features/chats/normal-sealed-present';
import { useAuthStore } from '@/store/auth-store';
import type { ConversationSummary } from '@/api/schemas/conversations';

/**
 * 목록 쿼리 키. 훅 밖에서 직접 refetch/읽기를 하는 곳(예: 비밀채팅 바로가기 탭)이
 * 키를 손으로 적다가 어긋나지 않도록 한 곳에 둔다.
 *
 * ⚠️ 이 키로 무효화/refetch 할 때는 `exact: true` 를 붙인다. `['conversations', …]`
 * 접두사에는 방 정책·비밀키 메타 쿼리도 매달려 있어(useSecretRoom.ts), 접두사로
 * 건드리면 관계없는 조회까지 같이 날아간다.
 */
export const conversationsQueryKey = (type?: string) => ['conversations', type ?? 'all'] as const;

/**
 * `GET /conversations?type=` list. The raw array is validated PER ITEM
 * (parseConversationList) rather than with a top-level array schema, so a single
 * malformed row can't blank the entire list (Reviewer-1 guidance).
 *
 * ## 오프라인 캐시 write-through
 *
 * 성공한 응답은 곧바로 로컬 캐시에 넣는다 — 네트워크가 끊겼을 때 목록을 여기서
 * 되살린다. 예전에는 채팅 탭 화면에서만 캐시를 채웠는데, 그 화면이 데이터를 받은 적이
 * 없으면 **캐시가 빈 채로 남아** 오프라인에서 목록이 통째로 사라졌다(2026-07-28 재현).
 * 목록을 읽는 곳이면 어디서든 캐시가 따라 차도록 여기서 한다.
 *
 * ⚠️ `type` 필터가 걸린 응답은 **부분 목록**이라 저장하지 않는다. 캐시는 스냅샷 통째
 * 교체라, 부분 목록을 넣으면 나머지 방이 캐시에서 사라진다.
 *
 * ⚠️ P2-CD Step 4 · 정상 1:1 방 폐기 이후 · 서버는 그룹 (정상/비밀) 과 비밀 1:1
 * 만 반환한다. 정상 1:1 은 이 응답에 나타나지 않는다 (서버 방 개념 없음). 정상
 * 1:1 목록은 P2-F 에서 로컬 파생 훅으로 별도 도입 예정 · 이번 스텝까지는 정상
 * 1:1 은 친구 프로필/피커에서만 진입 가능한 중간 상태다.
 */
export function useConversations(type?: string) {
  return useQuery<ConversationSummary[]>({
    queryKey: conversationsQueryKey(type),
    queryFn: async () => {
      const raw = await apiClient.request(endpoints.conversations, {
        query: type ? { type } : undefined,
      });
      const list = parseConversationList(raw);
      if (type === undefined) persistConversationsSnapshot(list);
      return list;
    },
  });
}

/**
 * 로컬(SQLCipher) 캐시에 저장된 채팅 목록. 네트워크와 무관하므로
 * `networkMode: 'always'` — 기본값이면 오프라인에서 'paused' 로 멈춰 캐시조차 못 읽는다.
 */
export function useCachedConversations() {
  return useQuery<ConversationSummary[]>({
    queryKey: ['conversations', 'persisted'],
    queryFn: async () => {
      try {
        return await conversationsCacheStore.loadAll();
      } catch (err) {
        // ⚠️ release 에서도 남긴다 — 이게 실패하면 오프라인에서 목록이 통째로 비는데
        // 화면만 봐서는 캐시가 없는 건지 읽기가 깨진 건지 구분할 수 없다.
        // eslint-disable-next-line no-console
        console.warn('[conversations-cache] 로드 실패:', (err as Error)?.message ?? err);
        return [];
      }
    },
    networkMode: 'always',
    staleTime: 0,
  });
}

/**
 * **채팅 목록을 쓰는 곳은 전부 이걸 쓴다** — 서버(SoT) 우선, 없으면 로컬 캐시.
 *
 * 목록 화면만 캐시 폴백을 갖고 있으면, 방 화면처럼 목록에서 정보를 꺼내 쓰는 곳이
 * 오프라인에서 조용히 망가진다. 실제로 그랬다: 일반 1:1 방은 **상대 username 을 이
 * 목록에서 찾는데**, 오프라인이면 서버 목록이 없어 상대가 빈 문자열이 되고, 그러면
 * 파이프라인이 통째로 noop 이 되어 **로컬에 저장된 대화까지 하나도 안 보였다**
 * (2026-07-28 에뮬 로그: `hook noop · peerUserId: ''`).
 *
 * ## P2-F · 로컬 파생 · 정상 1:1 병합 (2026-08-03)
 *
 * P2-CD Step 1 · 이후 · 서버 · `/conversations` · 는 · 그룹 (정상+비밀) · 과 ·
 * 비밀 1:1 · 만 · 반환한다 (정상 1:1 은 · 서버 방 개념이 · 없어 · 응답에 · 없음).
 * 정상 1:1 을 · 홈 목록에 · 다시 · 표시하려면 · 로컬 파생을 · 서버 응답에 · 병합
 * 해야 한다 · (`useLocalNormalConversations` · 훅).
 *
 * 병합 규율:
 *   - 서버 응답 (그룹 · 비밀 1:1) · + · 로컬 파생 (정상 1:1) · concat.
 *   - 정렬 · lastMessageAt · DESC · UI (`sortChatRowsWithPins`) 가 · 다시 · pin
 *     우선 · 재정렬 하지만 · 병합 시점에서도 · 결정적 · 순서를 · 만들어 놓아 ·
 *     scrollTop · 흔들림을 · 줄인다.
 *   - 동일 conversation_id · dedup · 서버 응답이 · 항상 · 이긴다 (그룹 축이 ·
 *     정상 1:1 축과 · 겹칠 일은 · 없지만 · 방어).
 */
export function useConversationList(): {
  list: ConversationSummary[];
  /** 서버에 못 닿는 상태(요청 실패 또는 오프라인으로 멈춤). */
  offline: boolean;
  loading: boolean;
  isError: boolean;
  refetch: () => Promise<unknown>;
} {
  const server = useConversations();
  const cached = useCachedConversations();
  const local = useLocalNormalConversations();
  const localSecret = useLocalSecretConversations();

  // 서버 응답 · 없으면 · 캐시로 · fallback (오프라인 규율 유지).
  const serverList: ConversationSummary[] | undefined = server.data ?? cached.data;
  const localSummaries = local.asConversationSummaries;
  const localSecretSummaries = localSecret.asConversationSummaries;
  // 단톡 최근 메시지(미리보기 · 시각)는 이 기기에만 있다 — 아래 `overlayLocalGroupActivity`.
  const groupSummaries = useNormalGroupStore((s) => s.groupSummaries);
  const secretGroupSummaries = useSecretGroupMessageStore((s) => s.groupSummaries);
  // 일반 단톡 모듈 보호 — 보호된 마지막 글은 내 글만 미리보기에 보여 준다. 1:1 목록
  // (`useLocalNormalConversations`)과 같은 규칙.
  const currentUserId = useAuthStore((s) => s.username);
  const unlocked = useCallback<NormalUnlockLookup>(
    (authorId) => authorId.toLowerCase() === currentUserId.toLowerCase(),
    [currentUserId],
  );

  // ⚠️ **반드시 메모한다.** 이 훅은 채팅 홈뿐 아니라 비밀 1:1 스레드
  // (`secret-chat-thread-e2ee`) 도 부르는데, 스레드는 타이핑·수신·1초 타이머마다
  // 리렌더된다. 메모가 없으면 그때마다 전체 목록을 dedup + 정렬(O(n log n))하고
  // **새 배열**을 돌려주므로, 그 배열을 소비하는 쪽(`toConversationRow` 매핑 ·
  // FlatList data)도 전부 다시 계산된다. 세 소스는 모두 안정 참조다 — React Query
  // 의 `data` 와 두 로컬 훅의 `useMemo` 결과 — 그래서 값이 실제로 바뀔 때만 돈다.
  const list = useMemo(
    () =>
      mergeServerAndLocalConversations(
        overlayLocalGroupActivity(serverList ?? [], groupSummaries, secretGroupSummaries, unlocked),
        [...localSummaries, ...localSecretSummaries],
      ),
    [
      serverList,
      localSummaries,
      localSecretSummaries,
      groupSummaries,
      secretGroupSummaries,
      unlocked,
    ],
  );

  // React Query 의 `refetch` 는 안정 참조다 — 그대로 감싸야 반환 객체도 안정해진다
  // (`server` 객체 자체는 렌더마다 새 객체라 deps 에 넣으면 안 된다).
  const serverRefetch = server.refetch;
  const refetch = useCallback(() => serverRefetch(), [serverRefetch]);

  return useMemo(
    () => ({
      list,
      offline: server.isError || server.fetchStatus === 'paused',
      loading: server.isLoading,
      isError: server.isError,
      refetch,
    }),
    [list, server.isError, server.fetchStatus, server.isLoading, refetch],
  );
}

/** 단톡 하나의 로컬 최근 활동 — `NormalGroupSummary` 에서 쓰는 칸만. */
export interface LocalGroupActivity {
  groupId: string;
  lastMessagePreview: string | null;
  lastMessageAt: number | null;
  /** 일반 단톡 모듈 보호 — 마지막 글 · 그 수정본이 보호 글이면 원문(`NormalGroupSummary.sealedPreview`). */
  sealedPreview?: { last: SealedPreviewRow; edit: SealedPreviewRow | null };
}

/**
 * 단톡 행의 미리보기 · 시각을 이 기기의 최근 메시지로 맞춘다 (2026-10-21).
 *
 * ## 왜
 *
 * 단톡 행은 서버 목록에서 오는데, 서버는 E2EE 단톡 메시지를 볼 수 없다. 그래서 서버의
 * `last_message_preview` · `last_message_at` 은 서버가 아는 마지막 사건(예: "OOO님이
 * 나갔습니다" · 19:30)에 멈춰 있었고, 새 메시지가 와도 목록 미리보기 · 시간이 그대로였다
 * — "채팅 목록에서 최근 대화 업데이트 안 됨" 제보(에뮬 실측). 순서만 로컬 시각으로 움직였다.
 *
 * 로컬 요약(`groupSummaries`)이 서버 값보다 **나중일 때만** 덮는다 — 서버 쪽 나감 알림이
 * 더 최근이면 그대로 둔다. 비밀 단톡은 미리보기를 고정 문구로 가리므로 시각만 맞춘다.
 *
 * 일반 단톡의 보호 글(2026-11-02)은 `unlocked` 로 지금 열지 정한다 — 못 열면 원문이 그대로 가서 목록이
 * '가려진 메시지'로 그린다. 대화 검색이 이 미리보기로 찾지 않게 `protected_preview` 를 단다.
 */
export function overlayLocalGroupActivity(
  server: ConversationSummary[],
  groups: readonly LocalGroupActivity[],
  secretGroups: readonly LocalGroupActivity[],
  unlocked: NormalUnlockLookup = () => false,
): ConversationSummary[] {
  if (groups.length === 0 && secretGroups.length === 0) return server;
  const local = new Map<
    string,
    { at: number; preview: string | null; secret: boolean; protectedPreview: boolean }
  >();
  const put = (g: LocalGroupActivity, secret: boolean) => {
    if (g.lastMessageAt === null || !Number.isFinite(g.lastMessageAt)) return;
    const sealed = !secret && g.sealedPreview !== undefined;
    local.set(g.groupId, {
      at: g.lastMessageAt,
      preview: sealed ? presentSummaryPreview(g, unlocked) : g.lastMessagePreview,
      secret,
      protectedPreview: sealed,
    });
  };
  for (const g of groups) put(g, false);
  for (const g of secretGroups) put(g, true);
  let changed = false;
  const out = server.map((item) => {
    const mine = local.get(item.conversation_id);
    if (mine === undefined) return item;
    const serverAt = item.last_message_at ? Date.parse(item.last_message_at) : Number.NaN;
    if (Number.isFinite(serverAt) && serverAt >= mine.at) return item;
    changed = true;
    return {
      ...item,
      last_message_at: new Date(mine.at).toISOString(),
      ...(!mine.secret && mine.preview !== null && { last_message_preview: mine.preview }),
      ...(mine.protectedPreview && { protected_preview: true }),
    };
  });
  return changed ? out : server;
}

/**
 * 서버 응답 + 로컬 파생 정상 1:1 · 병합. dedup by conversation_id · 서버 우선.
 * 정렬 · lastMessageAt DESC · null 은 · 뒤로.
 *
 * ⚠️ pure · export · 유닛 테스트 · React 없이 · 검증.
 */
export function mergeServerAndLocalConversations(
  server: ConversationSummary[],
  local: ConversationSummary[],
): ConversationSummary[] {
  // dedup 키 · (type, conversation_id) · 정상 1:1 · 비밀 1:1 · 는 · 같은 peer 이름
  // 을 · conversation_id 로 쓰므로 · type 을 · 함께 · 키에 · 넣지 않으면 · 두 방이
  // · 서로 · 덮어쓴다.
  const byId = new Map<string, ConversationSummary>();
  const keyOf = (item: ConversationSummary): string => `${item.type}:${item.conversation_id}`;
  for (const item of server) byId.set(keyOf(item), item);
  for (const item of local) {
    // 서버가 · 이미 · 같은 (type,id) 를 · 실었다면 · 서버가 · 이긴다.
    if (!byId.has(keyOf(item))) byId.set(keyOf(item), item);
  }
  const merged = [...byId.values()];
  merged.sort((a, b) => {
    const at = a.last_message_at ? Date.parse(a.last_message_at) : 0;
    const bt = b.last_message_at ? Date.parse(b.last_message_at) : 0;
    if (at !== bt) return bt - at;
    // 안정적 · tie-break · id · ASC.
    return a.conversation_id < b.conversation_id
      ? -1
      : a.conversation_id > b.conversation_id
        ? 1
        : 0;
  });
  return merged;
}
