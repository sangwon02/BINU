import type { QueryClient } from '@tanstack/react-query';
import { AppState } from 'react-native';

import { friendsKeys } from '@/api/hooks/useFriends';
import { isGroupConversationId } from '@/crypto/group/group-identity';
import { groupKeys } from '@/api/hooks/useGroups';
import { resolveProfileImageUri } from '@/features/profile/profile-utils';
import {
  awaitNickname,
  INTERNAL_USERNAME,
  knownNickname,
  useUserAvatarStore,
} from '@/features/friends/user-avatar-store';

/** 이름을 모르는 보낸 사람 — 알림을 띄우기 전에 프로필을 이만큼까지 기다린다. */
export const SENDER_NAME_WAIT_MS = 1500;

/**
 * 알림(인앱 배너 · OS 알림) 제목의 보낸 사람 이름 — username → 화면 이름(닉네임).
 *
 * 수신 프레임에는 **username**(서버가 만든 난수 계정 아이디, 예: `uxe99po2s1p6x`)만 실려서,
 * 그대로 찍으면 배너에 알 수 없는 코드가 떴다(2026-09-29 제보). 화면의 말풍선이 쓰는 것과
 * 같은 두 겹(`useRoomDisplayName`)을 **캐시에서 직접** 본다 — 알림 경로는 React 훅 밖이다:
 *
 *   1. 그 방의 멤버 명부(`GET /conversations/{id}/members`) — 친구가 아닌 단톡 멤버도 있다.
 *   2. 친구 목록(`GET /friends`).
 *   3. 앱 공용 저장소(`user-avatar-store`) — 한 번 본 사람의 이름. 나간 멤버 · 명부를 아직 못
 *      받은 방의 친구 아닌 멤버도 여기서 풀린다(2026-10-27).
 *   4. 다 없으면 username 그대로(아무것도 없는 것보다 낫다).
 *
 * 캐시만 읽고 네트워크를 타지 않는다. 모르는 사람을 잠깐 기다려서라도 이름으로 띄우려면
 * {@link resolveNotificationSenderName} 을 쓴다.
 */
export function notificationSenderName(
  queryClient: QueryClient,
  conversationId: string,
  username: string,
): string {
  if (!username) return username;

  const members = queryClient.getQueryData<{ username: string; nickname?: string | null }[]>(
    groupKeys.members(conversationId),
  );
  const fromRoster = members?.find((m) => m.username === username)?.nickname?.trim();
  if (fromRoster) return fromRoster;

  // 친구 목록은 검색어별로 키가 갈린다 — 검색어 없는 전체 목록을 먼저, 없으면 아무 목록이나.
  const lists = queryClient.getQueriesData<{ username: string; nickname?: string | null }[]>({
    queryKey: ['friends', 'list'],
  });
  const full = queryClient.getQueryData<{ username: string; nickname?: string | null }[]>(
    friendsKeys.list(),
  );
  for (const list of [full, ...lists.map(([, data]) => data)]) {
    const nick = list?.find((f) => f.username === username)?.nickname?.trim();
    if (nick) return nick;
  }
  return knownNickname(username) ?? username;
}

/**
 * {@link notificationSenderName} 에 더해, 캐시 어디에도 없는 내부 아이디면 프로필
 * (`GET /friends/{username}` — 친구가 아니어도 준다)을 최대 `timeoutMs` 기다린다 (2026-10-27).
 * 끝내 못 받으면 username 으로 띄운다.
 *
 * ⚠️ **앱이 앞에 있을 때만** 기다린다. 안드로이드는 앱이 뒤에 있는 동안 JS 타이머를 멈춰서, 조회가
 * 실패 · 지연되면 기다림이 앱을 다시 열 때까지 끝나지 않아 OS 알림 · 위젯 편지가 통째로 늦거나
 * 빠졌다. 뒤에 있으면 아는 이름(없으면 아이디)으로 바로 띄우고, 조회만 걸어 다음 알림부터 이름이
 * 나오게 한다 — 알림이 늦거나 빠지는 것보다 아이디가 한 번 보이는 게 낫다.
 */
export async function resolveNotificationSenderName(
  queryClient: QueryClient,
  conversationId: string,
  username: string,
  timeoutMs: number = SENDER_NAME_WAIT_MS,
): Promise<string> {
  const cached = notificationSenderName(queryClient, conversationId, username);
  if (cached !== username || !INTERNAL_USERNAME.test(username)) return cached;
  if (AppState.currentState !== 'active') {
    useUserAvatarStore.getState().request(username);
    return cached;
  }
  return (await awaitNickname(username, timeoutMs)) ?? username;
}

/** 단톡방 이름 — 채팅 목록 캐시에서 찾는다. 1:1 이거나 아직 모르는 방이면 null(그 줄을 그리지 않는다). */
export function notificationGroupName(
  queryClient: QueryClient,
  conversationId: string,
): string | null {
  if (!isGroupConversationId(conversationId)) return null;
  const lists = queryClient.getQueriesData<{ conversation_id: string; title?: string | null }[]>({
    queryKey: ['conversations'],
  });
  for (const [, list] of lists) {
    if (!Array.isArray(list)) continue;
    const title = list.find((room) => room.conversation_id === conversationId)?.title?.trim();
    if (title) return title;
  }
  return null;
}

interface WithProfileImage {
  username: string;
  profile_image_url?: string | null;
}

/**
 * 알림에 붙일 보낸 사람 프사(절대 주소) — 없으면 null 이고 앱 아이콘으로 뜬다.
 *
 * 방금 받은 공용 저장소 값이 가장 새롭다(사진을 바꾼 상대) · 그다음이 방 명부 · 친구 목록 · 오래된 저장소
 * 값이다. 모르거나 오래된 사람은 다시 물어 다음 알림부터 새 사진으로 뜬다. 캐시만 읽고 기다리지 않는다.
 */
export function notificationSenderAvatarUri(
  queryClient: QueryClient,
  conversationId: string,
  username: string,
): string | null {
  if (!username) return null;
  const store = useUserAvatarStore.getState();
  store.request(username);
  const entry = store.known[username];
  if (entry !== undefined && entry.expiresAt > Date.now()) {
    return resolveProfileImageUri(entry.url);
  }
  const lists = [
    queryClient.getQueryData<WithProfileImage[]>(groupKeys.members(conversationId)),
    queryClient.getQueryData<WithProfileImage[]>(friendsKeys.list()),
    ...queryClient
      .getQueriesData<WithProfileImage[]>({ queryKey: ['friends', 'list'] })
      .map(([, data]) => data),
  ];
  for (const list of lists) {
    const match = list?.find((person) => person.username === username);
    if (match !== undefined) return resolveProfileImageUri(match.profile_image_url);
  }
  return resolveProfileImageUri(entry?.url);
}
