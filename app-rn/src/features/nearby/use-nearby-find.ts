import { useQueries, useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';
import { Platform } from 'react-native';

import { ApiRequestError, apiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import {
  friendsKeys,
  useAcceptFriendRequest,
  useCreateFriendRequest,
} from '@/api/hooks/useFriends';
import { friendProfileSchema, type FriendProfile } from '@/api/schemas/friends';
import { TOAST_VARIANT, useToastStore } from '@/components/toast';
import { followNeedsApproval } from '@/features/friends/follow-model';
import { FRIEND_RELATION, resolveFriendRelation } from '@/features/friends/friend-relation';
import {
  addFriendErrorMessage,
  describeSentFriendRequest,
  displayName,
} from '@/features/friends/friends-model';
import type { FriendRelationLists } from '@/features/friends/use-friend-relation-lists';
import { translate } from '@/features/i18n/language-store';

import {
  assignSlots,
  masticonFor,
  NEARBY_PEER_STATE,
  NEARBY_SLOTS,
  nearbyDisplayState,
  nearbyStateAfterFollow,
  nearbyStateForRelation,
  type NearbyPeerState,
  type NearbyRadarPeer,
} from './nearby-model';
import { fakePeers, NEARBY_STATUS, useNearbyPeers } from './use-nearby-peers';

export interface NearbyFind {
  peers: NearbyRadarPeer[];
  /** 레이더 아래 안내 한 줄. */
  note: string | null;
  press: (username: string) => void;
}

/**
 * Find 화면의 주변 찾기 — 블루투스로 잡힌 사람을 프로필로 바꿔 레이더에 세우고, 누르면 추가한다.
 * 관계는 프로필 · QR 과 같은 목록 · 같은 규칙(`resolveFriendRelation`)으로 본다. 확인 창은 없다 —
 * 마주 보고 누르는 자리라 바로 보낸다.
 *
 * 2026-10-29 한쪽 추가 · 비공개 계정 · 차단 — 관계마다 모습과 누른 결과(`nearbyStateForRelation`):
 *   - 나 — 세우지 않는다.
 *   - 친구(서로 추가) — "친구" 로 서고, 누르면 그 사람 프로필로 간다(2026-10-30 · 예전에는 숨겨서
 *     친구끼리 열면 "찾고 있어요" 만 떠 고장처럼 보였다).
 *   - 받은 요청 — 누르면 수락(바로 친구).
 *   - 나를 추가함 — 누르면 맞추가(바로 친구).
 *   - 없음 — 누르면 추가. 공개 계정은 바로 "추가했어요", 비공개 계정은 "친구 요청을 보냈어요"
 *     (QR 의 보냄 창과 같은 말 · `describeSentFriendRequest`).
 *   - 보낸 요청 · 추가함 · 차단 — "요청됨" · "추가됨" · "차단됨" 으로 서 있고 눌러도 아무것도 안 한다.
 * 옛 서버(`follow_state` 없음)는 받은 줄은 요청, 보낸 줄은 요청됨이라 예전과 같다.
 *
 * 프로필을 못 받은 신호(없는 username · 나를 차단한 사람 — 서버가 404)는 세우지 않는다. 404 가 아닌
 * 실패(망이 약함)는 몇 번 더 묻고, 그래도 안 되면 잠시 뒤 다시 묻는다 — 예전에는 한 번 실패하면 그
 * 사람이 근처에 있는 내내 안 보였다.
 */
export function useNearbyFind({
  enabled,
  myUsername,
  relationLists,
}: {
  enabled: boolean;
  myUsername: string | null;
  /** 친구 · 두 요청 목록 · 차단 — `useFriendRelationLists` 를 그대로 넘긴다(프로필 · QR 과 같은 목록). */
  relationLists: Pick<
    FriendRelationLists,
    'friends' | 'sentRequests' | 'receivedRequests' | 'blocks' | 'capable'
  >;
}): NearbyFind {
  const nearby = useNearbyPeers(enabled, myUsername);
  const toast = useToastStore((s) => s.show);
  const queryClient = useQueryClient();
  const create = useCreateFriendRequest();
  const accept = useAcceptFriendRequest();
  // 이 화면에서 누른 사람 — 서버 목록이 따라오기 전까지 "보내는 중 · 요청됨 · 추가됨 · 친구" 를
  // 보여 주는 다리다. 목록이 따라오면 지운다(아래 `caughtUp`).
  const [pressed, setPressed] = useState<Record<string, NearbyPeerState>>({});

  const profiles = useQueries({
    queries: nearby.usernames.map((username) => ({
      queryKey: friendsKeys.profile(username),
      queryFn: () =>
        apiClient.request(endpoints.friendProfile(username), { schema: friendProfileSchema }),
      // 404(없는 사람 · 나를 차단함)는 끝이다. 그 밖의 실패만 두 번 더 묻는다.
      retry: (failures: number, error: unknown) => !isNotFound(error) && failures < 2,
      // 그래도 실패한 채면 5초마다 다시 묻는다(404 는 묻지 않는다).
      refetchInterval: (query: { state: { status: string; error: unknown } }) =>
        query.state.status === 'error' && !isNotFound(query.state.error) ? 5_000 : false,
      staleTime: 60_000,
    })),
  });

  const relationOf = (username: string, profile: FriendProfile | undefined) => {
    const resolved = resolveFriendRelation({
      targetIds: [username, profile?.username, profile?.user_id, profile?.handle],
      me: myUsername ?? '',
      friends: relationLists.friends,
      sentRequests: relationLists.sentRequests,
      receivedRequests: relationLists.receivedRequests,
      blocks: relationLists.blocks,
    });
    // 프로필이 "내가 차단했다" 를 실어 오면 목록보다 먼저 믿는다 — 프로필 화면과 같다. 차단 목록이
    // 아직 안 왔어도 차단한 사람이 누를 수 있는 모습으로 서지 않는다.
    return profile?.blocked_by_me === true && resolved.relation !== FRIEND_RELATION.self
      ? { relation: FRIEND_RELATION.blocked, incomingRequestId: null }
      : resolved;
  };

  // 개발용 가짜 이웃은 서버에 없는 아이디일 수 있다 — 프로필 없이 아이디를 이름으로 세운다.
  const fakes = fakePeers();
  const shown: { username: string; profile: FriendProfile; state: NearbyPeerState }[] = [];
  // 누른 기록이 있는데 목록이 이미 따라온 사람 — 목록이 "누를 수 있음" 이 아닌 말을 하거나(요청됨 ·
  // 추가됨 · 차단됨) 친구가 돼 레이더에서 내려갔다.
  const caughtUp: string[] = [];
  nearby.usernames.forEach((username, i) => {
    const profile =
      profiles[i]?.data ??
      (fakes.includes(username) && profiles[i]?.isError ? fakeProfile(username) : undefined);
    if (profile === undefined) return;
    const state = nearbyStateForRelation(relationOf(username, profile).relation);
    if (pressed[username] !== undefined && state !== NEARBY_PEER_STATE.idle) {
      caughtUp.push(username);
    }
    if (state === null) return;
    shown.push({ username, profile, state });
  });
  // 따라온 뒤에는 목록이 정본이라 누른 기록을 지운다. 그래야 나중에 목록이 다시 "누를 수 있음" 이
  // 되면(상대가 요청을 거절함 · 자기 "나를 추가한 사람" 에서 나를 뺌 · 친구 삭제) 그건 정말 풀린
  // 것이고, 그 사람을 다시 누를 수 있다. 예전에는 기록이 남아 Find 를 다시 열 때까지 "요청됨 ·
  // 추가됨 · 친구" 로 굳었다. 렌더 중에 바로 지운다(이전 렌더의 정보로 상태를 맞추는 React 의
  // 방식) — 조건이 있어 한 번뿐이다.
  if (caughtUp.length > 0) {
    setPressed((m) => {
      const next = { ...m };
      for (const username of caughtUp) delete next[username];
      return next;
    });
  }
  // 자리는 8개뿐이다 — 넘치면 추가할 수 있는 사람이 먼저 앉는다 (2026-10-31). 친구도 레이더에 서면서
  // (2026-10-30) 처음 들린 순서로만 앉혔더니, 친구가 8명 이상 먼저 들리면 새로 온 사람(추가하려는
  // 사람)은 자리가 없어 안 보였다. 친구 · 차단은 남는 자리에 앉는다. 같은 무리 안에서는 처음 들린
  // 순서 그대로(안정 정렬)다. 자리가 넉넉하면 나누지 않는다 — 나누면 맞추가 · 수락으로 친구가 된 사람이
  // 뒤로 밀리며 다른 사람과 자리를 바꿔, 보고 있던 점이 레이더에서 뛴다.
  const seated =
    shown.length > NEARBY_SLOTS
      ? [...shown.filter((p) => !isSettled(p.state)), ...shown.filter((p) => isSettled(p.state))]
      : shown;
  const slots = assignSlots(seated.map((p) => p.username));
  const peers: NearbyRadarPeer[] = [];
  seated.forEach((p, i) => {
    const slot = slots[i];
    if (slot === null || slot === undefined) return;
    peers.push({
      username: p.username,
      name: displayName(p.profile),
      masticon: masticonFor(p.username),
      slot,
      state: nearbyDisplayState(p.state, pressed[p.username]),
      needsApproval: followNeedsApproval(p.profile),
    });
  });

  const mark = (username: string, state: NearbyPeerState | null) =>
    setPressed((m) => {
      const next = { ...m };
      if (state === null) delete next[username];
      else next[username] = state;
      return next;
    });

  const failed = (username: string) => (error: unknown) => {
    mark(username, null);
    toast(addFriendErrorMessage(error instanceof Error ? error.message : ''), {
      variant: TOAST_VARIANT.error,
    });
  };

  const press = (username: string) => {
    const peer = peers.find((p) => p.username === username);
    // 친구는 요청할 게 없다 — 그 사람 프로필로 간다(채팅 · 프로필 보기).
    if (peer?.state === NEARBY_PEER_STATE.friend) {
      const profile = shown.find((p) => p.username === username)?.profile;
      router.push({
        pathname: '/friend/[friendId]',
        params: { friendId: profile?.username ?? username },
      });
      return;
    }
    // 누를 수 있는 사람만 — 요청됨 · 추가됨 · 차단됨 · 보내는 중이면 아무것도 안 한다
    // (`NearbyPeer` 도 막지만, 그 사이 목록이 바뀌었을 수 있어 여기서 다시 본다).
    if (peer?.state !== NEARBY_PEER_STATE.idle) return;
    const profile = shown.find((p) => p.username === username)?.profile;
    const { relation, incomingRequestId } = relationOf(username, profile);
    mark(username, NEARBY_PEER_STATE.sending);
    // ⚠️ `mutate(변수, { onSuccess, onError })` 가 아니라 `mutateAsync(...).then` 이다. 여러 사람을
    // 잇달아 누르면 한 관찰자(`useFollow` · `useAcceptFriendRequest`)를 같이 쓰는데, `mutate` 는 부를
    // 때마다 앞 호출의 콜백을 떼어 낸다 — A 의 답이 오기 전에 B 를 누르면 A 의 결과 · 실패가 버려져
    // A 가 "보내는 중…" 으로 굳고 실패 토스트도 없었다. 약속(promise)은 호출마다 따로 끝난다.
    //
    // 상대가 먼저 보낸 요청(새 서버: 비공개인 나에게 승인 대기)이 있으면 수락이 곧 친구 추가다.
    if (relation === FRIEND_RELATION.incoming && incomingRequestId !== null) {
      void accept.mutateAsync({ requestId: incomingRequestId }).then(() => {
        mark(username, NEARBY_PEER_STATE.friend);
        toast(translate("You're now friends.", '친구가 됐어요'), {
          variant: TOAST_VARIANT.success,
        });
      }, failed(username));
      return;
    }
    // 추가 · 요청 · 맞추가 — 결과(`follow_state`)에 맞는 모습 · 문구. 문구는 QR 의 보냄 창과 같다:
    // 추가했어요 · 친구 요청을 보냈어요 · 친구가 됐어요(옛 서버는 친구 요청을 보냈어요).
    void create.mutateAsync(username).then((request) => {
      mark(username, nearbyStateAfterFollow(request.follow_state));
      // 그 사이 상대도 보냈다면 바로 친구다 — 목록을 다시 받는다(QR 흐름과 같다).
      void queryClient.invalidateQueries({ queryKey: ['friends', 'list'] });
      toast(describeSentFriendRequest(request).title, { variant: TOAST_VARIANT.success });
    }, failed(username));
  };

  // 자리를 못 받은 사람까지 본다 — 자리가 친구로 다 차 있어도 그 밖에 추가할 사람이 있으면
  // "모두 이미 친구예요" 가 아니다.
  const onlyFriends =
    shown.length > 0 &&
    shown.every(
      (p) => nearbyDisplayState(p.state, pressed[p.username]) === NEARBY_PEER_STATE.friend,
    );
  return {
    peers,
    note: noteFor(nearby.status, peers.length, nearby.hidden, relationLists.capable, onlyFriends),
    press,
  };
}

/** 더 할 게 없는 사람 — 친구(누르면 프로필) · 차단. 레이더 자리를 뒤로 미룬다. */
function isSettled(state: NearbyPeerState): boolean {
  return state === NEARBY_PEER_STATE.friend || state === NEARBY_PEER_STATE.blocked;
}

function isNotFound(error: unknown): boolean {
  return error instanceof ApiRequestError && error.status === 404;
}

function fakeProfile(username: string): FriendProfile {
  return friendProfileSchema.parse({ user_id: username, username, nickname: username });
}

function noteFor(
  status: (typeof NEARBY_STATUS)[keyof typeof NEARBY_STATUS],
  count: number,
  hidden: boolean,
  capable: boolean,
  onlyFriends = false,
): string | null {
  const base = (() => {
    switch (status) {
      case NEARBY_STATUS.idle:
        return null;
      case NEARBY_STATUS.poweredOff:
        return translate(
          'Turn on Bluetooth to find BINU users nearby.',
          '블루투스를 켜면 주변 BINU 친구를 찾을 수 있어요',
        );
      case NEARBY_STATUS.denied:
        // 아이폰에는 "근처 기기" 권한이 없다 — 설정 > BINU 의 블루투스 스위치다 (2026-10-31).
        return Platform.OS === 'ios'
          ? translate(
              'Allow Bluetooth for BINU in Settings to find users nearby.',
              '주변 찾기에는 블루투스 권한이 필요해요 — 설정 > BINU 에서 블루투스를 켜 주세요',
            )
          : translate(
              'Allow Bluetooth (Nearby devices) for BINU in Settings to find users nearby.',
              '주변 찾기에는 블루투스 권한이 필요해요 — 설정에서 BINU 의 근처 기기 권한을 켜 주세요',
            );
      case NEARBY_STATUS.unsupported:
        return translate(
          "This device can't search nearby.",
          '이 기기에서는 주변 찾기를 쓸 수 없어요',
        );
      default:
        if (count === 0) {
          return translate(
            'Looking for nearby BINU users who also have this screen open…',
            '이 화면을 연 주변 BINU 친구를 찾고 있어요…',
          );
        }
        // 잡힌 사람이 다 친구면 추가할 사람이 없다 — 누르면 프로필로 간다.
        if (onlyFriends) {
          return translate(
            'Everyone nearby is already your friend. Tap to see their profile.',
            '주변 사람은 모두 이미 친구예요 — 누르면 프로필을 볼 수 있어요',
          );
        }
        // 한쪽 추가를 아는 서버면 공개 계정은 누르는 대로 추가된다 — "요청" 이라고 하면 틀린 말이다.
        // 옛 서버는 예전 문구 그대로.
        return capable
          ? translate('Tap a Masticon to add them.', '마스티콘을 누르면 추가해요')
          : translate(
              'Tap a Masticon to send a friend request.',
              '마스티콘을 누르면 친구 요청을 보내요',
            );
    }
  })();
  if (!hidden || base === null) return base;
  return `${base}\n${translate(
    "Others nearby can't see you (long ID or unsupported device).",
    '다른 사람에게는 내가 안 보여요(아이디가 길거나 기기가 지원하지 않아요)',
  )}`;
}
