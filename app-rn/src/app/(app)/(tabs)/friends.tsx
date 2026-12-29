import { router, type Href } from 'expo-router';
import { useMemo, useState } from 'react';

import { useFriendRequests } from '@/api/hooks/useFriends';
import { useMe } from '@/api/hooks/useProfile';
import { AddFriendMenu } from '@/features/friends/components/add-friend-menu';
import { FriendsView } from '@/features/friends/components/friends-view';
import { friendGroupSections } from '@/features/friends/friend-groups-model';
import { useFriendGroupsStore } from '@/features/friends/friend-groups-store';
import { useFriendsBadgeCount } from '@/features/friends/new-follower-seen';
import { useAddedPeople } from '@/features/friends/use-added-people';
import { useSortedFriends } from '@/features/friends/use-sorted-friends';
import { resolveProfileImageUri } from '@/features/profile/profile-utils';
import { pushOnce } from '@/lib/navigate-once';
import { useAuthStore } from '@/store/auth-store';

/**
 * 당겨서 새로고침 스피너의 최대 표시 시간. API 클라이언트는 기본 타임아웃이 없어서
 * 망이 바뀌는 순간(5G↔Wi-Fi) 요청 하나가 응답 없이 매달리면 스피너도 영영 돈다.
 * 요청은 뒤에서 계속 끝나게 두고, 스피너만 이 시간 뒤에 거둔다.
 */
const REFRESH_SPINNER_MAX_MS = 10_000;

export default function FriendsTab() {
  // 친구 추가 방법 시트(Handle · QR). iOS · Android 둘 다.
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  // 스피너는 **사용자가 당겼을 때만** 돈다(chats 탭과 같음). 예전엔 쿼리들의
  // isRefetching 을 그대로 물려서, 실시간 동기화·포그라운드 복귀로 생기는 백그라운드
  // 갱신에도 스피너가 떴고 — iOS 는 당기지 않은 상태에서 켜진 스피너를 끄지 못하고
  // 프로필 위에 멈춘 채 남겼다.
  const [manualRefreshing, setManualRefreshing] = useState(false);

  const nickname = useAuthStore((state) => state.nickname);
  // 핸들은 스토어에도 있고 /me 에도 있다. /me 가 최신이지만 콜드 스타트에서는
  // 아직 비어 있어서, my-profile-screen 과 같은 순서로 폴백한다.
  const authHandle = useAuthStore((state) => state.handle);
  const me = useMe();
  // 검색어를 안 넘긴다 — 스펙 §A 이후 검색은 `/friend-search` 화면이 따로 하고,
  // 이 탭은 **전체 목록만** 그린다. 그래서 쿼리 키가 `['friends','list',null]` 로
  // 고정되고, 검색 화면이 빈 검색어로 열릴 때 같은 캐시를 그대로 물려받는다.
  //
  // 목록은 내가 추가한 사람 전부다(2026-10-27) — 서로 추가한 친구 + 공개 계정을 한쪽으로 추가한
  // 사람. 승인 대기 요청은 빠진다(요청 화면에 있다). 옛 서버면 친구 목록 그대로다.
  const added = useAddedPeople();
  const requests = useFriendRequests();
  // 받은 요청 + 아직 안 본 나를 추가한 사람 — 하단 탭 배지와 같은 훅이다.
  const badgeCount = useFriendsBadgeCount();
  const { sortMode, setSortMode, sorted } = useSortedFriends(added.people);
  const groups = useFriendGroupsStore((state) => state.groups);
  const groupSections = useMemo(() => friendGroupSections(groups, sorted), [groups, sorted]);

  const onManualRefresh = async () => {
    setManualRefreshing(true);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.all([added.refetch(), requests.refetch()]),
        new Promise((resolve) => {
          timer = setTimeout(resolve, REFRESH_SPINNER_MAX_MS);
        }),
      ]);
    } finally {
      clearTimeout(timer);
      setManualRefreshing(false);
    }
  };

  return (
    <>
      <FriendsView
        nickname={nickname}
        myImageUri={resolveProfileImageUri(me.data?.profile_image_url ?? null)}
        handle={me.data?.handle || authHandle || null}
        // bio 는 스토어에 없다(세션에 저장하지 않는 필드다) — /me 가 오기 전에는
        // 그 줄이 잠깐 안 그려진다. 빈 문자열도 "없음"으로 친다.
        bio={me.data?.bio || null}
        friends={sorted}
        groupSections={groupSections}
        onManageGroups={() => router.push('/friend-groups' as Href)}
        onEditGroup={(id) => router.push(`/friend-group-members?id=${id}` as Href)}
        // 접속 배지는 서로 추가한 친구만 — 한쪽으로 추가한 사람의 접속 상태는 서버가 안 알려 준다.
        mutualUsernames={added.mutualUsernames}
        requestCount={badgeCount}
        loading={added.isLoading}
        isError={added.isError}
        refreshing={manualRefreshing}
        onRefresh={() => void onManualRefresh()}
        onRetry={() => {
          void added.refetch();
          void requests.refetch();
        }}
        sortMode={sortMode}
        onSortModeChange={setSortMode}
        onOpenFriend={(id) => router.push(`/friend/${id}`)}
        // 스펙 §A — 돋보기 세 형제(검색·친구추가·설정)는 화면 이동이다. 친구추가만 방법
        // (Handle · QR)을 먼저 고른다 — iOS · Android 둘 다.
        onOpenSearch={() => router.push('/friend-search')}
        onOpenAddFriend={() => setAddMenuOpen(true)}
        onOpenSettings={() => pushOnce('/settings')}
        onOpenRequests={() => pushOnce('/friend-requests')}
        onOpenMyProfile={() => router.push('/profile')}
      />
      <AddFriendMenu
        visible={addMenuOpen}
        onAddByHandle={() => router.push('/add-friend')}
        onAddByQr={() => router.push('/find')}
        onClose={() => setAddMenuOpen(false)}
      />
    </>
  );
}
