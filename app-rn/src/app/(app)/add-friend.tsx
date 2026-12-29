import { router } from 'expo-router';
import { useState } from 'react';

import { useCreateFriendRequest } from '@/api/hooks/useFriends';
import { AddFriendView } from '@/features/friends/components/add-friend-view';
import { useAddFriendTarget } from '@/features/friends/use-add-friend-target';
import { useUserSearch } from '@/features/friends/use-user-search';
import {
  addFriendErrorMessage,
  describeSentFriendRequest,
  normalizeFriendHandleInput,
  type SentFriendRequestNotice,
} from '@/features/friends/friends-model';

export default function AddFriendRoute() {
  const [username, setUsername] = useState('');
  /**
   * 보낸 결과. 예전엔 성공하자마자 `router.back()` 이라 화면에 아무 흔적도 남지
   * 않았다 — 보냈는지도, 누구에게 갔는지도 알 수 없었다. 서버 응답에 매칭된 상대
   * 계정이 들어 있으므로 그것을 붙잡아 두고 보여준다.
   */
  const [sentNotice, setSentNotice] = useState<SentFriendRequestNotice | null>(null);
  /**
   * 확인 모달이 떠 있는가. 화면이 아니라 **여기**가 들고 있다 — 그래야 "모달이
   * 열린 동안에만" 상대를 조회할 수 있다(타이핑 중에 미리 두드리면 글자마다
   * 404 가 쌓인다). 화면은 데이터를 안 물어오는 순수 컴포넌트로 남는다.
   */
  const [confirming, setConfirming] = useState(false);
  const create = useCreateFriendRequest();
  // 치는 동안 뜨는 사람 목록(아이디 검색). 옛 서버면 스스로 접힌다 — 아래 CTA 경로는 그대로.
  const userSearch = useUserSearch(username);
  // 검색 결과에 입력한 사람이 있으면 확인 창 본문(요청 · 바로 추가)을 조회를 기다리지 않고 바로 정한다.
  const target = useAddFriendTarget(
    username,
    confirming && sentNotice === null,
    userSearch.results,
  );

  const errorMessage = create.isError
    ? addFriendErrorMessage(create.error instanceof Error ? create.error.message : '')
    : null;

  return (
    <AddFriendView
      username={username}
      errorMessage={errorMessage}
      isSubmitting={create.isPending}
      sentNotice={sentNotice}
      confirming={confirming}
      onRequestConfirm={() => setConfirming(true)}
      onCancelConfirm={() => setConfirming(false)}
      target={target.preview}
      onUsernameChange={(value) => {
        setUsername(value);
        // 지난 전송의 실패 문구는 새 입력과 무관하다.
        if (create.isError) create.reset();
      }}
      // 프로필에 `@user_ab12cd` 로 적힌 걸 그대로 복사해 오는 사람이 많다 —
      // 서버 매칭은 문자열 동등이라 `@` 가 붙으면 못 찾는다.
      onSubmit={() =>
        create.mutate(normalizeFriendHandleInput(username), {
          onSuccess: (request) => setSentNotice(describeSentFriendRequest(request)),
          // 실패하면 확인 창을 닫는다. 오류 문구는 입력칸 아래에 그려지는데, 창이 떠 있으면
          // 어두운 배경(스크림)에 가려져 눌러도 아무 일도 없는 것처럼 보였다.
          onError: () => setConfirming(false),
        })
      }
      onDismiss={() => router.back()}
      userSearch={userSearch}
      // 친구 아닌 사람도 친구 탭 · 검색과 **같은 프로필 화면**으로 간다 — 그 화면이 관계를 보고
      // 친구 추가 · 요청 수락 버튼을 그린다. 키보드는 화면이 눌린 줄에서 먼저 내린다.
      onOpenUser={(userId) => router.push(`/friend/${userId}`)}
    />
  );
}
