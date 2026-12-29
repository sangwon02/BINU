/**
 * 친구 프로필의 **대화 시작 시트** — 2026-08 목업 적용본.
 *
 * 목업이 [일반 대화] / [비밀 대화] 두 버튼을 라임 버튼 하나(`Start Conversation`) +
 * 바닥 시트로 바꿨다. 화면에서 버튼이 사라진 만큼, 여기서 지키는 것은 **입구가
 * 그대로 남아 있는가**다:
 *  1. 비밀 대화 행은 `secretAvailable` 일 때만 나온다 — 모듈 없이 누르면 fail-closed
 *     로 실패하는 길이라, 예전 화면도 버튼 자체를 안 그렸다.
 *  2. 행을 누르면 예전 버튼과 **같은 콜백**이 불린다.
 *
 * ⚠️ `fireEvent` 는 반드시 await 한다. 안 하면 `Modal` 이 자식을 아직 안 그려서 시트
 * 안이 비어 있고, 열린 act() 스코프가 **다음 테스트의 render 까지 빈 트리**로 만든다
 * (이 스택 공통 함정 — `sign-out-dialog.test.tsx` 주석과 같은 이야기).
 */

import { act, fireEvent, render } from '@testing-library/react-native';
import React from 'react';

import { FriendProfileView } from '@/features/friends/components/friend-profile-view';
import { FRIEND_RELATION } from '@/features/friends/friend-relation';
import { PEER_MODULE_STATE } from '@/features/module/option-b/peer-module-presence';

const profile = {
  user_id: 'u1',
  username: 'uxe99po2s1p6x',
  handle: 'user_ab12cd',
  nickname: '테스트A',
  is_online: true,
};

async function openSheet(over: {
  secretAvailable?: boolean;
  onOpenNormalChat?: () => void;
  onOpenSecretChat?: () => void;
}) {
  const view = await render(
    <FriendProfileView
      profile={profile}
      isLoading={false}
      errorMessage={null}
      secretAvailable={over.secretAvailable ?? false}
      peerModuleState={PEER_MODULE_STATE.unknown}
      relation={FRIEND_RELATION.friend}
      onBack={() => {}}
      onOpenNormalChat={over.onOpenNormalChat ?? (() => {})}
      onOpenSecretChat={over.onOpenSecretChat ?? (() => {})}
    />,
  );
  await fireEvent.press(view.getByTestId('start-conversation'));
  return view;
}

describe('FriendProfileView · Start Conversation 시트', () => {
  it('시트를 열기 전에는 대화 종류 행이 화면에 없다', async () => {
    const view = await render(
      <FriendProfileView
        profile={profile}
        isLoading={false}
        errorMessage={null}
        secretAvailable
        peerModuleState={PEER_MODULE_STATE.attached}
        relation={FRIEND_RELATION.friend}
        onBack={() => {}}
        onOpenNormalChat={() => {}}
        onOpenSecretChat={() => {}}
      />,
    );

    expect(view.queryByTestId('open-normal-chat')).toBeNull();
    expect(view.queryByTestId('open-secret-chat')).toBeNull();
    expect(view.getByTestId('start-conversation')).toBeTruthy();

    await view.unmount();
  });

  it('모듈이 준비되면 두 행이 다 나온다', async () => {
    const view = await openSheet({ secretAvailable: true });

    expect(view.getByTestId('open-normal-chat')).toBeTruthy();
    expect(view.getByTestId('open-secret-chat')).toBeTruthy();

    await view.unmount();
  });

  it('모듈이 없으면 비밀 대화 행을 아예 안 그린다', async () => {
    const view = await openSheet({ secretAvailable: false });

    expect(view.getByTestId('open-normal-chat')).toBeTruthy();
    expect(view.queryByTestId('open-secret-chat')).toBeNull();

    await view.unmount();
  });

  it('행을 누르면 예전 버튼과 같은 콜백이 불린다', async () => {
    const onOpenNormalChat = jest.fn();
    const onOpenSecretChat = jest.fn();
    const view = await openSheet({ secretAvailable: true, onOpenNormalChat, onOpenSecretChat });

    // ⚠️ `onDismiss` 는 시트가 **열려 있는 동안** 집어 둔다. 닫히면 `Modal` 이
    // 자식을 안 그려서 테스트 트리에서 사라진다(콜백 자체는 안정적이라 그대로 쓴다).
    const dismissSheet = view.getByTestId('open-sheet-modal').props.onDismiss as () => void;

    await fireEvent.press(view.getByTestId('open-secret-chat'));

    // 행을 누르면 시트가 **먼저** 닫힌다. 콜백은 그다음인데, iOS 에서는 해제가
    // 끝난 뒤다(`useSheetActionLaunch`) — 닫는 즉시 다음 화면/피커를 띄우면
    // iOS 가 그 present 요청을 조용히 버리기 때문이다. 테스트에는 네이티브 해제가
    // 없으니 `Modal` 의 onDismiss 를 직접 불러 그 시점을 만든다.
    expect(view.queryByTestId('open-secret-chat')).toBeNull();
    expect(onOpenSecretChat).not.toHaveBeenCalled();

    await act(async () => {
      dismissSheet();
    });

    expect(onOpenSecretChat).toHaveBeenCalledTimes(1);
    expect(onOpenNormalChat).not.toHaveBeenCalled();

    await view.unmount();
  });
});
