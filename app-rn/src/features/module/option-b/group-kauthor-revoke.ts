/**
 * 비밀 그룹 · 내 K_author 회수 지시 — **한 군데에 모은 것**.
 *
 * ## 왜 모아야 했나 (2026-08-06 실기기)
 *
 * 자석을 떼면 이 fan-out 이 돌아서 남은 멤버 화면의 내 메시지가 즉시 잠긴다.
 * 그런데 **방 나가기와 폭파에는 이 단계가 없었다.** 그 두 경로는 1:1 과 같은
 * `sendAuthorOffline(self)` 만 보냈는데, 서버는 그 신호의 수신자를 `RoomMember`
 * 로 찾는다 — 그리고 P2-E 비밀 그룹은 서버에 참여자 명부가 없다. 결과적으로
 * **아무에게도 회수 지시가 가지 않았다.**
 *
 * 그래서 "비밀 그룹을 나갔는데 상대가 여전히 내 메시지를 본다" 가 됐다. 내 모듈
 * 안의 K_author 는 지워졌지만, 상대 앱 RAM 에 있던 사본은 그대로 살아 있었다
 * (백그라운드 30초 flush 나 앱 종료 전까지).
 *
 * 세 경로(자석 뗌 · 나가기 · 폭파)가 같은 일을 해야 하므로 여기 하나로 둔다.
 * 복붙해 두면 그중 하나에서 조용히 빠지는 게 오늘 실제로 일어난 일이다.
 *
 * ## 무엇을 보장하나
 *
 * 이건 **정직한 클라이언트에 대한 즉시성**이다. 더 강한 보장은 내 모듈 NVS 의
 * K_author 파기 쪽에 있다 — 그게 지워지면 새 세션에서 아무도 내 옛 메시지를
 * 다시 받을 수 없다. 이 신호는 "이미 RAM 에 들고 있는 사본" 을 지금 당장 버리게
 * 하는 층이다.
 */

import { isKAuthorGroupId } from '@/crypto/group/group-identity';
import { revokeGroupAuthorKey } from '@/api/schemas/group-author-key';
import { conversationsQueryKey } from '@/api/hooks/useConversations';
import type { ConversationSummary } from '@/api/schemas/conversations';
import { queryClient } from '@/lib/query-client';

import { useGroupKAuthorWrapCacheStore } from './group-kauthor-wrap-cache';
import type { GroupId } from './group-kauthor-session-store';
import { useSelfSecretGroupsStore } from './self-secret-groups-store';

/**
 * 그 그룹의 남은 멤버들에게 "내 K_author 를 버려라" 를 보낸다.
 *
 * 서버는 저장물이 없어 순수 relay 다 (`group_kauthor_revoked` WSS broadcast).
 * 로컬 wrap 캐시도 함께 지운다 — 남겨 두면 다음 hydration 이 옛 wrap 을 재활용해
 * 방금 회수한 키를 도로 배급한다.
 *
 * fire-and-forget 이 아니라 await 를 노출한다. 호출부(나가기·폭파)는 화면을 닫기
 * 전에 이걸 기다려야 신호가 실제로 나간다.
 */
export async function revokeMyGroupKAuthor(groupId: GroupId, selfUsername: string): Promise<void> {
  // 로컬 wrap 캐시는 수신자가 0명이어도 지운다 — 내 쪽 정리는 상대 사정과 무관하다.
  useGroupKAuthorWrapCacheStore.getState().clearGroup(groupId);

  const recipients = resolveGroupRecipients(groupId, selfUsername);
  if (recipients.length === 0) {
    // 0명에게 relay 하면 서버는 200 을 준다. 성공처럼 보이지만 아무 일도 안 일어난다.
    console.warn(
      `[P2-E] K_author 회수 · 수신자 0명 · gid=${groupId} · 멤버 목록이 비었다 · 상대 화면의 내 메시지가 안 잠긴다`,
    );
    return;
  }

  await revokeGroupAuthorKey(groupId, { recipient_ids: recipients });
}

/**
 * 회수 대상 계산 — RAM 목록이 비면 **대화 목록 쿼리 캐시**에서 채운다.
 *
 * RAM 목록(`self-secret-groups-store`)은 방 화면이 채운다. 그런데 그 화면이 뜨기
 * 전이거나 모듈이 붙기 전이면 멤버가 안 풀린 채로 등록된다 (봉인 GroupState 복호는
 * 모듈 상태에 의존한다). 그러면 자석 뗌·나가기·폭파의 회수가 아무에게도 안 가고,
 * 상대 화면에서 내 메시지가 그대로 읽힌다 — 2026-08-07 실기기 로그에 세 그룹이
 * 연달아 "수신자 0명" 으로 찍혔다.
 *
 * ## 왜 디스크 캐시가 아니라 쿼리 캐시인가
 *
 * `conversationsCacheStore` 는 **비밀방을 일부러 뺀다** (`persistableConversations` ·
 * 무저장 원칙). 거기서 찾으면 sg_ 그룹은 영영 안 나온다. 반면 `GET /conversations`
 * 응답은 앱이 떠 있는 동안 react-query 캐시에 RAM 으로 들고 있고, 자석 뗌은
 * 앱이 살아 있을 때만 일어나는 사건이라 시점이 정확히 맞는다. 디스크에 새로
 * 남기는 것이 없다.
 *
 * 참여자 명단은 서버가 이미 아는 값이라 여기서 읽어도 새로 새는 정보가 없다.
 * 이 값은 "누구에게 회수 지시를 보낼까" 에만 쓰고 키에는 손대지 않는다.
 */
export function resolveGroupRecipients(groupId: GroupId, selfUsername: string): string[] {
  const entry = useSelfSecretGroupsStore
    .getState()
    .snapshot()
    .find(([gid]) => gid === groupId);
  const fromRam = (entry?.[1] ?? []).filter((m) => m !== selfUsername && m !== '');
  if (fromRam.length > 0) return fromRam;

  const cached = queryClient.getQueryData<ConversationSummary[]>(conversationsQueryKey());
  const row = cached?.find((c) => c.conversation_id === groupId);
  return (row?.participant_user_ids ?? []).filter((m) => m !== selfUsername && m !== '');
}

/**
 * 회수를 보내야 할 비밀 그룹 전체 — **화면을 한 번도 안 연 방까지 포함한다.**
 *
 * 자석 뗌 fan-out 은 `self-secret-groups-store` 만 돌았다. 그 목록은 sg_ 화면이
 * 마운트될 때 채워지므로, 앱을 켠 뒤 그 방을 한 번도 열지 않았으면 **목록에
 * 아예 없어서** 회수가 나가지 않는다. 상대 화면에서 내 지난 메시지가 그대로
 * 읽힌다 — 방을 열었는지 여부가 잠금을 좌우하면 안 된다.
 *
 * 서버 대화 목록(RAM 쿼리 캐시)의 sg_ 방을 합집합으로 더한다. 참여 중인 방은
 * 거기 다 있고, 디스크에 새로 남기는 것이 없다.
 */
export function listMySecretGroups(): GroupId[] {
  const ids = new Set<string>();
  for (const [gid] of useSelfSecretGroupsStore.getState().snapshot()) ids.add(gid);

  const cached = queryClient.getQueryData<ConversationSummary[]>(conversationsQueryKey());
  for (const c of cached ?? []) {
    // 비밀 그룹 판정은 id 접두가 정본이다 — 서버 type 은 'group' 이라 못 믿는다.
    if (isKAuthorGroupId(c.conversation_id)) ids.add(c.conversation_id);
  }
  return [...ids] as GroupId[];
}
