/**
 * 친구 삭제 — 프로필의 파괴적 동작.
 *
 * 서버는 **양방향** Follow 를 지운다. 한쪽만 지우면 삭제한 사람이 곧바로 "받은 요청"
 * 으로 되살아난다(나를 팔로우하는데 내가 되걸지 않은 상태 = 받은 요청의 정의) —
 * 사용자가 한 행동과 정반대다. 그래서 앱도 삭제 후 **받은/보낸 요청 캐시를 함께**
 * 무효화한다.
 *
 * ⚠️ RNTL v14 에서 `render` 는 async 다 — await 필수.
 *
 * 2026-08 목업 이후 대화 시작 버튼 둘은 바닥 시트(`ActionSheet`) 안으로 들어갔다.
 * 삭제 버튼은 화면에 그대로 남아 있고, 이 스위트가 지키는 것도 그 관계다.
 */

import { fireEvent, render } from '@testing-library/react-native';
import React from 'react';

import { endpoints, publicPaths } from '@/api/endpoints';
import { PEER_MODULE_STATE } from '@/features/module/option-b/peer-module-presence';
import { FriendProfileView } from '@/features/friends/components/friend-profile-view';
import { FRIEND_RELATION } from '@/features/friends/friend-relation';

const profile = {
  user_id: 'u1',
  username: 'uxe99po2s1p6x',
  handle: 'user_ab12cd',
  nickname: '테스트A',
  is_online: false,
};

function renderProfile(over: { onRemoveFriend?: () => void; removing?: boolean } = {}) {
  return render(
    <FriendProfileView
      profile={profile}
      isLoading={false}
      errorMessage={null}
      secretAvailable={false}
      peerModuleState={PEER_MODULE_STATE.unknown}
      relation={FRIEND_RELATION.friend}
      onBack={() => {}}
      onOpenNormalChat={() => {}}
      onOpenSecretChat={() => {}}
      {...over}
    />,
  );
}

describe('친구 삭제 · 계약', () => {
  it('삭제는 프로필 경로를 DELETE 로 친다', () => {
    // 조회와 같은 경로라 새 엔드포인트가 필요 없다 — 메서드로 갈린다.
    expect(endpoints.friendProfile('u1')).toBe('/friends/u1');
    expect(publicPaths).not.toContain(endpoints.friendProfile('u1'));
  });
});

describe('FriendProfileView · 친구 삭제 버튼', () => {
  it('콜백을 주면 버튼을 그린다', async () => {
    const view = await renderProfile({ onRemoveFriend: () => {} });

    expect(view.getByTestId('remove-friend')).toBeTruthy();
    expect(view.getByText('Delete Contact')).toBeTruthy();

    await view.unmount();
  });

  it('콜백이 없으면 아예 안 그린다 — 지울 관계가 없는 화면이 있다', async () => {
    // 이 화면은 친구가 아닌 사람의 프로필로도 열린다. 그때 버튼만 보여 주면
    // 눌러도 아무 일이 없거나 엉뚱한 실패가 난다.
    const view = await renderProfile();

    expect(view.queryByTestId('remove-friend')).toBeNull();

    await view.unmount();
  });

  it('진행 중에는 눌리지 않고 문구가 바뀐다', async () => {
    const view = await renderProfile({ onRemoveFriend: () => {}, removing: true });

    const button = view.getByTestId('remove-friend');
    expect(button.props.accessibilityState.disabled).toBe(true);
    expect(view.getByText('Removing…')).toBeTruthy();

    await view.unmount();
  });

  it('버튼만 눌러서는 지워지지 않는다 — 확인 창의 Delete 가 실행이다', async () => {
    // 2026-08 목업이 OS 기본 Alert 을 화면 톤의 확인 창으로 바꿨다. 되돌릴 수 없는
    // 동작이라 "한 번 더 묻는다" 는 규칙 자체는 그대로여야 한다.
    const onRemoveFriend = jest.fn();
    const view = await renderProfile({ onRemoveFriend });

    // ⚠️ `fireEvent` 는 반드시 await 한다 — 안 하면 act() 스코프가 열린 채로 남아
    // **다음 테스트의 render 가 빈 트리**를 준다(이 스택 공통 함정).
    await fireEvent.press(view.getByTestId('remove-friend'));
    expect(view.getByTestId('delete-contact-dialog')).toBeTruthy();
    expect(onRemoveFriend).not.toHaveBeenCalled();

    await fireEvent.press(view.getByTestId('delete-contact-confirm'));
    expect(onRemoveFriend).toHaveBeenCalledTimes(1);

    await view.unmount();
  });

  it('Cancel 은 닫기만 한다', async () => {
    const onRemoveFriend = jest.fn();
    const view = await renderProfile({ onRemoveFriend });

    await fireEvent.press(view.getByTestId('remove-friend'));
    await fireEvent.press(view.getByTestId('delete-contact-cancel'));

    expect(view.queryByTestId('delete-contact-dialog')).toBeNull();
    expect(onRemoveFriend).not.toHaveBeenCalled();

    await view.unmount();
  });

  it('대화 시작 버튼과 다른 testID 다 — 오조작 방지의 최소 조건', async () => {
    // 2026-08 목업 이후 대화 시작은 시트 안에 있다. 시트를 열어 두 버튼이 **다른**
    // testID 로 공존하는지 본다 — 삭제와 대화 시작이 같은 손짓으로 눌리면 안 된다.
    const view = await renderProfile({ onRemoveFriend: () => {} });

    await fireEvent.press(view.getByTestId('start-conversation'));

    expect(view.getByTestId('open-normal-chat')).toBeTruthy();
    expect(view.getByTestId('remove-friend')).toBeTruthy();

    await view.unmount();
  });
});
