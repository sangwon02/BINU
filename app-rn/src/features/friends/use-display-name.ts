import { useCallback, useEffect, useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';

import { useFriends } from '@/api/hooks/useFriends';
import { useGroupMembers } from '@/api/hooks/useGroups';
import { useAuthStore } from '@/store/auth-store';

import { displayName, friendHandle } from './friends-model';
import { INTERNAL_USERNAME, useUserAvatarStore } from './user-avatar-store';

/**
 * username → 화면에 보여 줄 이름(닉네임) 리졸버. 친구가 아니면 username 그대로.
 *
 * ## 왜 필요한가
 *
 * 라이브 스레드는 발신자 이름을 전부 **raw username** 으로 찍고 있었다. 파이프라인의
 * 뷰 계약(`rowToView`)이 `senderLabel` 을 한 번도 채우지 않아서
 * `message.senderLabel ?? message.senderId` 가 항상 senderId 로 떨어지고, 그룹 말풍선은
 * 아예 `message.senderId` 를 직접 찍는다. 그래서 화면에도, 화면 캡처에도 실제 계정
 * 아이디가 그대로 드러난다.
 *
 * 1:1 은 서버가 방 제목을 상대 닉네임으로 채워 주므로 대화 요약만으로 해결되지만,
 * 그룹은 **멤버별** 이름이 필요해 친구 목록 캐시가 있어야 한다.
 *
 * ## ⚠️ 이 훅은 React Query 를 탄다
 *
 * `useFriends()` 는 `useQuery` 다. 이 훅을 쓰는 컴포넌트를 렌더하는 테스트 스위트는
 * `QueryClientProvider` 를 **일부러 안 씌우는** 규율이라, mock 없이 넣으면
 * `No QueryClient set` 으로 렌더 단계에서 통째로 죽는다(실제로 그렇게 13개가 깨진 적이
 * 있다). 새 소비처를 만들 때는 그 스위트에 `jest.mock('@/features/friends/use-display-name')`
 * 을 함께 넣어라. `useAvatarResolver` 와 같은 규율·같은 캐시를 쓴다.
 *
 * ⚠️ 아바타 조회에는 이 결과를 넘기지 마라 — `useAvatarResolver` 는 username 으로 찾는다.
 * 이름은 표시용, 조회 키는 계속 senderId 다.
 */
export function useDisplayName(): (username: string) => string {
  const friends = useFriends();
  const list = friends.data;
  return useCallback(
    (username: string) => {
      if (!username) return username;
      if (!list) return username;
      const friend = list.find((f) => f.username === username);
      return friend ? displayName(friend) : username;
    },
    [list],
  );
}

/**
 * 방 단위 이름 리졸버 — **방 멤버 명부를 친구 목록 위에 얹는다.**
 *
 * `useDisplayName` 은 친구 목록만 본다. 단톡 멤버는 대부분 내 친구가 아니라서 그것만으로는
 * 거의 전원이 raw username 으로 떨어진다. 반면 `GET /conversations/{id}/members` 는
 * 친구 여부와 무관하게 **전원의 nickname** 을 내려준다(server `_serialize_member` →
 * `nickname or username`). 그 명부를 먼저 보고, 없으면 친구 캐시로 폴백한다.
 *
 * ⚠️ 반환값은 **표시 전용**이다. 아바타 조회 키는 계속 username(senderId) 이다 —
 * `useAvatarResolver` 가 username 으로 찾기 때문에 여기 결과를 넘기면 안 된다.
 *
 * ⚠️ `useDisplayName` 과 같은 React Query 규율을 탄다. 이 훅을 쓰는 컴포넌트를 렌더하는
 * 테스트 스위트는 `jest.mock('@/features/friends/use-display-name')` 팩토리에 **두 export
 * 를 모두** 넣어야 한다. 하나만 넣으면 `useRoomDisplayName is not a function` 으로 죽는다.
 *
 * 멤버 조회가 실패하거나 아직 안 왔으면 친구 캐시 → 앱 공용 저장소 닉네임 순으로 내려간다
 * (safe fail — 아래 "앱 공용 저장소" 절 참조).
 *
 * ## ⚠️ 나 자신은 별도 층이다 — 친구 캐시로는 나를 못 찾는다
 *
 * 폴백이 걸리는 창은 좁지 않다. `useGroupMembers` 는 방별 `useQuery` 이고 이 앱에는
 * 그 쿼리를 디스크에 남기는 퍼시스터가 없어서, **세션에서 그 단톡방을 처음 열 때마다
 * 명부가 비어 있다.** 반대로 `useFriends()` 는 채팅 탭에서 이미 워밍업된 채로 들어온다.
 * 그래서 입장 직후 프레임에서 친구인 멤버는 닉네임이 나오고 **나만 raw username** 으로
 * 떨어졌다 — `useRoomHandle` 이 고친 것과 정확히 같은 비대칭이다(`GET /friends` 는 내
 * 친구들이지 나를 포함하지 않는다).
 *
 * 그래서 내 것을 **가장 먼저** 본다. 명부보다 앞세우는 이유도 같다: 닉네임을 방금
 * 바꿨을 때 명부 쿼리는 아직 옛 값을 들고 있을 수 있다.
 *
 * ## ⚠️ 명부는 "지금 남은 멤버" 뿐이다 — 앱 공용 저장소가 마지막 층이다 (2026-10-27)
 *
 * 제보: "단톡방에서 친구 아닌 멤버 이름이 코드로 보인다." 명부(`RoomMember`)에는 지금 방에
 * 있는 사람만 있다. 그래서 친구가 아닌 사람 중 **나간 · 내보내진 사람의 옛 메시지**, 방을
 * 연 사이에 들어온 사람, 명부 조회가 실패한 방(다시 들어올 때까지)은 전부 내부 아이디로
 * 떨어졌다.
 *
 * 그래서 명부 · 친구 캐시 다음에 `useUserAvatarStore` 의 닉네임을 본다. 명부가 올 때마다
 * 멤버 이름을 거기 남겨 두므로(아래 effect) 나간 사람도 마지막으로 본 이름이 남는다. 거기도
 * 없고 내부 아이디 모양이면 프로필(`GET /friends/{username}`)을 한 번 묻는다 — 스레드에서는
 * 아바타 리졸버가 같은 사람을 이미 묻고 있어서 요청은 하나로 합쳐진다(`request` 의 inflight).
 *
 * ⚠️ 저장소는 **닉네임만** 구독한다. 사진 주소가 올 때마다 이 리졸버가 다시 만들어지면 그것을
 * 받는 메모 행이 전부 다시 그려진다(비밀방 성능 작업이 이 리졸버의 안정성에 기대고 있다).
 * 명부 · 친구 캐시로 이미 풀리는 사람은 저장소 값을 안 쓰므로 구독에서도 뺀다.
 */
export function useRoomDisplayName(roomId: string): (username: string) => string {
  const myUsername = useAuthStore((state) => state.username);
  const myNickname = useAuthStore((state) => state.nickname);
  const friends = useFriends();
  const friendList = friends.data;
  const fromFriends = useDisplayName();
  const members = useGroupMembers(roomId);
  const list = members.data;
  const byUsername = useMemo(
    () => new Map((list ?? []).map((m) => [m.username, m.nickname.trim()])),
    [list],
  );
  const friendUsernames = useMemo(
    () => new Set((friendList ?? []).map((f) => f.username)),
    [friendList],
  );
  // 명부가 실어 온 이름 · 고유번호 · 사진을 앱 공용 저장소에 남긴다 — 이 사람이 나중에 방을
  // 나가 명부에서 빠져도 옛 메시지의 이름이 아이디로 돌아가지 않는다.
  useEffect(() => {
    if (list !== undefined) useUserAvatarStore.getState().remember(list);
  }, [list]);
  const stored = useUserAvatarStore(
    useShallow((state) => {
      const out = new Map<string, string>();
      for (const [username, entry] of Object.entries(state.known)) {
        if (entry.nickname === undefined) continue;
        if (username === myUsername || byUsername.get(username) || friendUsernames.has(username))
          continue;
        out.set(username, entry.nickname);
      }
      return out;
    }),
  );
  const request = useUserAvatarStore((state) => state.request);
  return useCallback(
    (username: string) => {
      // 1) 나 자신 — 친구 캐시로는 절대 못 찾는다. 위 ⚠️ 참조.
      if (username && username === myUsername) return myNickname.trim() || username;
      // 2) 방 멤버 명부 → 3) 친구 캐시.
      const fromRoster = byUsername.get(username);
      if (fromRoster) return fromRoster;
      const fromFriendList = fromFriends(username);
      if (fromFriendList !== username) return fromFriendList;
      // 4) 앱 공용 저장소(나간 사람 · 명부가 아직 모르는 사람) → 5) username.
      const fromStore = stored.get(username);
      if (fromStore !== undefined) return fromStore;
      // 친구 목록이 아직 안 왔으면 묻지 않는다 — 대부분은 곧 친구 목록에서 찾힌다
      // (`useAvatarResolver` 와 같은 조건).
      if (friendList !== undefined && INTERNAL_USERNAME.test(username)) request(username);
      return username;
    },
    [byUsername, fromFriends, friendList, myUsername, myNickname, request, stored],
  );
}

/**
 * 방에 묶이지 않은 화면의 username → 닉네임 (2026-10-27) — 채팅 목록 · 검색 결과의 방장 표시,
 * 1:1 방 미리보기.
 *
 * 친구 캐시만 보던 곳들이라 친구가 아닌 단톡 방장이 내부 아이디("u" + 12자)로 보였다. 방 화면의
 * {@link useRoomDisplayName} 에서 명부만 뺀 순서다: 나 → 친구 캐시 → 앱 공용 저장소 → (내부 아이디
 * 모양이면 프로필을 한 번 묻는다) → username. 저장소는 같은 이유로 **닉네임만** 구독한다.
 *
 * ⚠️ `useDisplayName` 과 같은 React Query 규율 — 이 훅을 쓰는 화면을 렌더하는 테스트가
 * `use-display-name` 을 mock 하면 팩토리에 이 export 도 넣어야 한다.
 */
export function useUserDisplayName(): (username: string) => string {
  const myUsername = useAuthStore((state) => state.username);
  const myNickname = useAuthStore((state) => state.nickname);
  const friends = useFriends();
  const friendList = friends.data;
  const fromFriends = useDisplayName();
  const friendUsernames = useMemo(
    () => new Set((friendList ?? []).map((f) => f.username)),
    [friendList],
  );
  const stored = useUserAvatarStore(
    useShallow((state) => {
      const out = new Map<string, string>();
      for (const [username, entry] of Object.entries(state.known)) {
        if (entry.nickname === undefined) continue;
        if (username === myUsername || friendUsernames.has(username)) continue;
        out.set(username, entry.nickname);
      }
      return out;
    }),
  );
  const request = useUserAvatarStore((state) => state.request);
  return useCallback(
    (username: string) => {
      if (username && username === myUsername) return myNickname.trim() || username;
      const fromFriendList = fromFriends(username);
      if (fromFriendList !== username) return fromFriendList;
      const fromStore = stored.get(username);
      if (fromStore !== undefined) return fromStore;
      // 친구 목록이 아직 안 왔으면 묻지 않는다 — `useRoomDisplayName` 과 같은 조건.
      if (friendList !== undefined && INTERNAL_USERNAME.test(username)) request(username);
      return username;
    },
    [fromFriends, friendList, myUsername, myNickname, request, stored],
  );
}

/**
 * 방 단위 `@고유번호` 리졸버 — {@link useRoomDisplayName} 의 handle 판이다.
 *
 * **두 겹**을 본다: 방 멤버 명부(`GET /conversations/{id}/members`) 먼저,
 * 없으면 친구 캐시, 그래도 없으면 username. 이름 리졸버에 있는 앱 공용 저장소
 * (`useUserAvatarStore`) 폴백은 여기엔 없다.
 *
 * ## 왜 친구 캐시 폴백까지 두는가
 *
 * 멤버 명부에 `handle` 이 실리기 시작한 것은 2026-08-31 이다(그 전에는 칸 자체가
 * 없었다 — 그래서 단톡 화면들이 서버 발급 난수 username 을 `@` 뒤에 그렸다).
 * 서버가 배포되기 전이거나 구버전 서버를 보는 기기에서는 그 칸이 계속 비어 있는데,
 * **내 친구인 멤버의 handle 은 이미 친구 목록 캐시에 있다.** 한 겹 더 보는 것만으로
 * 배포를 기다리지 않고 대부분의 멤버가 제대로 보인다.
 *
 * 친구가 아니고 서버도 아직 안 주면 username 으로 떨어진다 — 예전과 같은 상태이고,
 * 폴백 규칙 자체는 `friendHandle` 한 곳에만 있다.
 *
 * ## ⚠️ 나는 내 친구 목록에 없다 — 자기 자신은 별도 층이다
 *
 * 제보: "상대방 것은 해결됐는데 **사용자 본인**은 아직 안 됐다." 친구 캐시 폴백은
 * 남에게만 걸린다 — `GET /friends` 는 **내 친구들**이지 나를 포함하지 않기 때문에,
 * 내 행은 그 층을 그냥 지나쳐 username 으로 떨어졌다. 남들은 고쳐졌는데 내 것만
 * 난수로 남는 이 비대칭이 이 계열 버그의 특징이다.
 *
 * 그래서 **내 것을 가장 먼저** 본다(`useAuthStore` 의 세션 값). 명부보다 앞세우는
 * 이유는 내가 방금 handle 을 바꿨을 때 멤버 명부 쿼리는 아직 옛 값을 들고 있을 수
 * 있어서다 — 내 화면에서 내 고유번호가 옛 값으로 보이면 바꾼 게 안 된 것처럼 읽힌다.
 * (`GET /me` 를 또 걸지 않는 이유: 세션 스토어가 이미 handle 을 들고 있고
 * 오프라인에서도 산다. `my-profile-screen.tsx` 도 같은 값을 폴백으로 쓴다.)
 *
 * ⚠️ 이 값은 **표시 전용**이다. 조회 키(아바타 · 멤버 API · 강퇴 대상)는 계속
 * username 이다 — 여기 결과를 넘기면 아무도 못 찾는다.
 */
export function useRoomHandle(roomId: string): (username: string) => string {
  const myUsername = useAuthStore((state) => state.username);
  const myHandle = useAuthStore((state) => state.handle);
  const friends = useFriends();
  const friendList = friends.data;
  const members = useGroupMembers(roomId);
  const list = members.data;
  const byUsername = useMemo(
    () => new Map((list ?? []).map((m) => [m.username, (m.handle ?? '').trim()])),
    [list],
  );
  return useCallback(
    (username: string) => {
      // 1) 나 자신 — 친구 캐시로는 절대 못 찾는다. 위 ⚠️ 참조.
      if (username && username === myUsername) return myHandle.trim() || username;
      // 2) 방 멤버 명부.
      const fromRoster = byUsername.get(username);
      if (fromRoster) return fromRoster;
      // 3) 친구 캐시 → 4) username.
      const friend = friendList?.find((f) => f.username === username);
      return friend ? friendHandle(friend) : username;
    },
    [byUsername, friendList, myUsername, myHandle],
  );
}
