/**
 * 사용자 신고 (2026-12-10) — 프로필의 "신고" 버튼과 시트.
 */
import { fireEvent, render } from '@testing-library/react-native';
import React from 'react';

import {
  FriendProfileView,
  type FriendProfileViewProps,
} from '@/features/friends/components/friend-profile-view';
import { FRIEND_RELATION } from '@/features/friends/friend-relation';
import { PEER_MODULE_STATE } from '@/features/module/option-b/peer-module-presence';

function renderProfile(over: Partial<FriendProfileViewProps>) {
  return render(
    <FriendProfileView
      profile={{ user_id: 'u1', username: 'u1', handle: 'kim', nickname: '김', is_online: false }}
      isLoading={false}
      errorMessage={null}
      secretAvailable={false}
      peerModuleState={PEER_MODULE_STATE.unknown}
      relation={FRIEND_RELATION.none}
      onBack={() => {}}
      onOpenNormalChat={() => {}}
      onOpenSecretChat={() => {}}
      {...over}
    />,
  );
}

describe('사용자 신고', () => {
  it.each([
    [FRIEND_RELATION.friend, true],
    [FRIEND_RELATION.none, true],
    [FRIEND_RELATION.blocked, true],
    [FRIEND_RELATION.self, false],
    [FRIEND_RELATION.unknown, false],
  ])('관계 %s — 버튼 %s', async (relation, shown) => {
    const view = await renderProfile({ relation, onReport: jest.fn() });
    expect(view.queryByTestId('report-user') !== null).toBe(shown);
    await view.unmount();
  });

  it('옛 서버(콜백 없음)면 버튼이 없다', async () => {
    const view = await renderProfile({});
    expect(view.queryByTestId('report-user')).toBeNull();
    await view.unmount();
  });

  it('이유를 골라야 보낼 수 있고, 설명 · 차단 선택이 함께 간다', async () => {
    const onReport = jest.fn();
    const view = await renderProfile({ onReport, onBlock: jest.fn() });
    await fireEvent.press(view.getByTestId('report-user'));

    await fireEvent.press(view.getByTestId('report-submit'));
    expect(onReport).not.toHaveBeenCalled();

    await fireEvent.press(view.getByTestId('report-reason-abuse'));
    await fireEvent.changeText(view.getByTestId('report-detail'), '계속 욕을 해요');
    await fireEvent.press(view.getByTestId('report-block'));
    await fireEvent.press(view.getByTestId('report-submit'));
    expect(onReport.mock.calls[0]?.[0]).toEqual({
      reason: 'abuse',
      detail: '계속 욕을 해요',
      block: true,
    });
    await view.unmount();
  });

  it('이미 차단한 사람이면 "차단도 하기" 가 없다', async () => {
    const view = await renderProfile({
      relation: FRIEND_RELATION.blocked,
      onReport: jest.fn(),
      onBlock: jest.fn(),
    });
    await fireEvent.press(view.getByTestId('report-user'));
    expect(view.getByTestId('report-user-sheet')).toBeTruthy();
    expect(view.queryByTestId('report-block')).toBeNull();
    await view.unmount();
  });
});
