/**
 * Invite Members 화면 — Figma 3593:40379 (2026-11-03).
 *
 * 지키는 것: 초대할 수 있는 사람 중 **방에 없는 사람만** 뜬다 · 아무도 안 고르면 Continue 가 꺼진다 ·
 * Continue 는 고른 사람(username)을 `invite-request-store` 에 남기고 방으로 돌아간다(초대는 방이 한다).
 * 일반 단톡은 서버가 `group_invite_public` 을 알리면 내가 추가한 공개 계정까지, 모르는 서버 · 비밀
 * 단톡은 서로 추가한 친구만이다(2026-11-05).
 */
import { fireEvent, render } from '@testing-library/react-native';
import React from 'react';

import InviteMembersRoute from '@/app/(app)/group/[conversationId]/invite-members';
import { conversationOpenRoute } from '@/features/chats/entry-routes';
import { useInviteRequestStore } from '@/features/chats/invite-request-store';
import { useLanguageStore } from '@/features/i18n/language-store';

const mockDismissTo = jest.fn();
const mockBack = jest.fn();
jest.mock('expo-router', () => ({
  router: {
    dismissTo: (...a: unknown[]) => mockDismissTo(...a),
    back: () => mockBack(),
  },
  useLocalSearchParams: () => ({ conversationId: mockRoomId.current }),
}));
const mockRoomId: { current: string } = { current: 'g_room' };
// 서버가 아는 기능(`GET /me` 의 `features`) — 칸이 없으면 옛 서버다.
const mockFeatures: { current: string[] | undefined } = { current: undefined };
jest.mock('@/api/hooks/useProfile', () => ({
  useMe: () => ({ data: { features: mockFeatures.current } }),
}));

// 접속 배지를 그릴지는 줄의 prop 으로 본다 — 배지 자체에는 testID 가 없다.
const mockRowProps: { testID?: string; showPresence?: boolean }[] = [];
jest.mock('@/features/friends/components/friend-row', () => {
  const actual = jest.requireActual('@/features/friends/components/friend-row');
  const { createElement } = jest.requireActual('react');
  return {
    ...actual,
    PersonRow: (props: { testID?: string; showPresence?: boolean }) => {
      mockRowProps.push(props);
      return createElement(actual.PersonRow, props);
    },
  };
});

function mockFriend(username: string, nickname: string) {
  return {
    user_id: `uid-${username}`,
    username,
    nickname,
    handle: `${username}_id`,
    bio: null,
    profile_image_url: null,
    is_online: false,
  };
}

// ⚠️ 이 스위트는 `QueryClientProvider` 를 안 씌운다 — 친구 · 멤버 훅을 직접 대신한다.
jest.mock('@/features/friends/use-added-people', () => ({
  useAddedPeople: () => ({
    people: mockPeople.current,
    // erin 은 한쪽으로만 추가 — 서버가 공개 계정 초대를 알 때만 일반 단톡에 부를 수 있다.
    mutualUsernames: new Set(['carol', 'dave']),
    isLoading: false,
  }),
}));
const mockPeople: { current: ReturnType<typeof mockFriend>[] } = { current: [] };
const mockMembers: { current: { username: string; nickname: string; role: string }[] } = {
  current: [],
};
jest.mock('@/api/hooks/useGroups', () => ({
  useGroupMembers: () => ({ data: mockMembers.current }),
}));

beforeEach(() => {
  mockRoomId.current = 'g_room';
  mockFeatures.current = undefined;
  mockRowProps.length = 0;
  mockPeople.current = [
    mockFriend('carol', 'Carol'),
    mockFriend('dave', 'Dave'),
    mockFriend('erin', 'Erin'),
  ];
  mockMembers.current = [{ username: 'dave', nickname: 'Dave', role: 'member' }];
});

afterEach(() => {
  useInviteRequestStore.setState({ roomId: null, people: [] });
  mockDismissTo.mockClear();
  useLanguageStore.setState({ language: 'en' });
});

describe('Invite Members', () => {
  it('서로 추가했고 아직 방에 없는 친구만 보인다', async () => {
    const view = await render(<InviteMembersRoute />);
    expect(view.getByTestId('invite-pick-carol')).toBeTruthy();
    expect(view.queryByTestId('invite-pick-dave')).toBeNull(); // 이미 멤버
    expect(view.queryByTestId('invite-pick-erin')).toBeNull(); // 서로 추가 아님
  });

  it('아무도 안 고르면 Continue 가 꺼지고, 고르면 요청을 남기고 방으로 돌아간다', async () => {
    const view = await render(<InviteMembersRoute />);
    expect(view.getByTestId('invite-members-continue').props.accessibilityState).toMatchObject({
      disabled: true,
    });

    await fireEvent.press(view.getByTestId('invite-pick-carol'));
    await fireEvent.press(view.getByTestId('invite-members-continue'));

    expect(useInviteRequestStore.getState()).toMatchObject({
      roomId: 'g_room',
      people: [{ username: 'carol', nickname: 'Carol' }],
    });
    expect(mockDismissTo).toHaveBeenCalledWith(conversationOpenRoute('g_room', false));
  });

  it('Previous 는 한 걸음 뒤로', async () => {
    const view = await render(<InviteMembersRoute />);
    await fireEvent.press(view.getByTestId('invite-members-previous'));
    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  // Figma 3593:40429: 검색칸을 누르면 제목 · 버튼이 빠지고 [‹] + 검색칸(X) 한 줄이 된다.
  it('검색 모드 — 제목 · 버튼이 빠지고, 고른 체크는 남고, ‹ 로 돌아온다', async () => {
    const view = await render(<InviteMembersRoute />);
    await fireEvent.press(view.getByTestId('invite-pick-carol'));

    await fireEvent(view.getByTestId('invite-members-search'), 'focus');
    expect(view.queryByText('Invite\nMembers')).toBeNull();
    expect(view.queryByTestId('invite-members-continue')).toBeNull();
    expect(view.getByTestId('invite-members-search-clear')).toBeTruthy();

    await fireEvent.changeText(view.getByTestId('invite-members-search'), 'car');
    await fireEvent.press(view.getByTestId('invite-members-search-clear'));
    expect(view.getByTestId('invite-members-search').props.value).toBe('');

    await fireEvent.press(view.getByTestId('invite-members-search-back'));
    expect(view.getByText('Invite\nMembers')).toBeTruthy();
    expect(view.getByTestId('invite-members-continue').props.accessibilityState).toMatchObject({
      disabled: false,
    });
  });

  describe('공개 계정 한쪽 추가 (group_invite_public)', () => {
    const SG_ROOM = `sg_${'a'.repeat(64)}`;

    it('일반 단톡 + 서버가 앎 — 한쪽 추가도 뜨고, 이미 멤버인 사람은 안 뜬다', async () => {
      mockFeatures.current = ['group_invite_public'];
      const view = await render(<InviteMembersRoute />);

      expect(view.getByTestId('invite-pick-carol')).toBeTruthy();
      expect(view.getByTestId('invite-pick-erin')).toBeTruthy();
      expect(view.queryByTestId('invite-pick-dave')).toBeNull();
    });

    it('한쪽 추가한 사람에게는 접속 배지를 그리지 않는다 — 오프라인으로 읽힌다', async () => {
      mockFeatures.current = ['group_invite_public'];
      await render(<InviteMembersRoute />);

      const presenceOf = (id: string) => mockRowProps.find((p) => p.testID === id)?.showPresence;
      expect(presenceOf('invite-pick-carol')).toBe(true);
      expect(presenceOf('invite-pick-erin')).toBe(false);
    });

    it('`added` 에 없는 사람(나를 추가하기만 함 · 승인 대기)은 서버가 알아도 안 뜬다', async () => {
      mockFeatures.current = ['group_invite_public'];
      mockPeople.current = [mockFriend('carol', 'Carol')];
      const view = await render(<InviteMembersRoute />);

      expect(view.queryByTestId('invite-pick-erin')).toBeNull();
    });

    it('비밀 단톡은 서버가 알아도 서로 추가한 친구만이다', async () => {
      mockFeatures.current = ['group_invite_public'];
      mockRoomId.current = SG_ROOM;
      const view = await render(<InviteMembersRoute />);

      expect(view.getByTestId('invite-pick-carol')).toBeTruthy();
      expect(view.queryByTestId('invite-pick-erin')).toBeNull();
    });

    it('빈 안내 — 일반 단톡 + 서버가 앎은 공개 계정까지 말한다', async () => {
      useLanguageStore.setState({ language: 'ko' });
      mockFeatures.current = ['group_invite_public'];
      mockPeople.current = [];
      const view = await render(<InviteMembersRoute />);

      expect(view.getByTestId('invite-members-empty')).toHaveTextContent(
        '초대할 수 있는 사람이 없어요. 서로 추가한 친구나 내가 추가한 공개 계정만 들어올 수 있어요.',
      );
    });

    it('빈 안내 — 모르는 서버는 예전 그대로다', async () => {
      useLanguageStore.setState({ language: 'ko' });
      mockPeople.current = [];
      const view = await render(<InviteMembersRoute />);

      expect(view.getByTestId('invite-members-empty')).toHaveTextContent(
        '초대할 수 있는 친구가 없어요. 서로 추가한 친구만 들어올 수 있어요.',
      );
    });

    it('빈 안내 — 비밀 단톡은 서버가 알아도 예전 그대로다', async () => {
      useLanguageStore.setState({ language: 'ko' });
      mockFeatures.current = ['group_invite_public'];
      mockRoomId.current = SG_ROOM;
      mockPeople.current = [];
      const view = await render(<InviteMembersRoute />);

      expect(view.getByTestId('invite-members-empty')).toHaveTextContent(
        '초대할 수 있는 친구가 없어요. 서로 추가한 친구만 들어올 수 있어요.',
      );
    });
  });
});
