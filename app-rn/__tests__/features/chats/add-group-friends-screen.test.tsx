/**
 * 1:1 방에서 친구 더해 단체방 만들기 — 고르기 화면(`/add-group-friends`).
 *
 * 지키는 것:
 *  - 후보는 서로 추가한 친구 중 상대와 나를 뺀 사람뿐이다.
 *  - Continue 는 한 명 이상 골라야 켜지고, 상대 + 고른 사람을 username 으로, 이름을 채워 넘긴다.
 *  - 상대가 서로 추가한 친구가 아니면 아무도 못 고르고 이유가 보인다 — `new-group` 이 상대를 조용히
 *    빼거나 서버가 403 을 내는 길로 보내지 않는다.
 *  - 비밀 1:1 은 고르기 전에 안내가 뜨고 `secret=1` 로 넘어간다.
 *  - 일반 1:1 은 서버가 `group_invite_public` 을 알리면 내가 추가한 공개 계정도 상대 · 후보가 된다
 *    (2026-11-05). 모르는 서버 · 비밀 1:1 은 그대로 서로 추가한 친구만이다.
 *  - 넘긴 경로를 그대로 `new-group` 에 넣으면 상대가 빠지지 않고 전원 실린다.
 */
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import React from 'react';

import AddGroupFriendsRoute from '@/app/(app)/add-group-friends';
import NewGroupRoute from '@/app/(app)/new-group';
import type { FriendSummary } from '@/api/schemas/friends';
import { groupNameRoute } from '@/features/chats/creation-funnel';
import { useLanguageStore } from '@/features/i18n/language-store';
import { useAuthStore } from '@/store/auth-store';
import { useCryptoStore } from '@/store/crypto-store';

const mockPush = jest.fn();
const mockBack = jest.fn();
const mockParams: {
  current: { peer?: string; secret?: string; members?: string; title?: string };
} = { current: {} };

jest.mock('expo-router', () => ({
  router: {
    push: (...a: unknown[]) => mockPush(...a),
    back: () => mockBack(),
    dismissAll: jest.fn(),
    canDismiss: () => false,
  },
  useLocalSearchParams: () => mockParams.current,
}));

function friend(username: string, nickname: string): FriendSummary {
  return {
    user_id: `uid-${username}`,
    username,
    handle: `${username}_id`,
    nickname,
    profile_image_url: null,
    bio: null,
    is_favorite: false,
    is_online: false,
  };
}

interface MockAdded {
  people: FriendSummary[];
  mutualUsernames: ReadonlySet<string>;
  isLoading: boolean;
  isError: boolean;
  refetch: jest.Mock;
}

const mockRefetch = jest.fn(async () => undefined);
const mockAdded: { current: MockAdded } = {
  current: {
    people: [],
    mutualUsernames: new Set(),
    isLoading: false,
    isError: false,
    refetch: mockRefetch,
  },
};

jest.mock('@/features/friends/use-added-people', () => ({
  useAddedPeople: () => mockAdded.current,
}));

// 서버가 아는 기능(`GET /me` 의 `features`) — 칸이 없으면 옛 서버다.
const mockFeatures: { current: string[] | undefined } = { current: undefined };
jest.mock('@/api/hooks/useProfile', () => ({
  useMe: () => ({ data: { features: mockFeatures.current } }),
}));

const mockMutate = jest.fn();
// `new-group` 의 친구 목록 — 아래 스위트가 `added` 와 같은 줄을 넣는다(앱에서는 같은 쿼리다).
const mockFriendList: { current: FriendSummary[] } = { current: [] };
jest.mock('@/api/hooks/useFriends', () => ({
  useFriends: () => ({ data: mockFriendList.current }),
}));
jest.mock('@/api/hooks/useGroups', () => ({
  useCreateGroup: () => ({ mutate: mockMutate, isPending: false, isError: false }),
}));
jest.mock('@/features/chats/group-master-key-store', () => ({
  saveGroupMasterKey: jest.fn(async () => {}),
}));
jest.mock('@/features/chats/normal-group-lifecycle-client', () => ({
  createNormalGroup: jest.fn(async () => {}),
}));
jest.mock('@/crypto/group/group-identity', () => ({
  generateGroupIdentity: jest.fn((prefix: string) => ({
    groupId: `${prefix}_test`,
    masterKey: new Uint8Array(32),
  })),
}));
jest.mock('@/features/chats/normal-message-api', () => ({
  fetchIdentityPub: jest.fn(async () => new Uint8Array(32)),
}));

const BOB = friend('bob', 'Bob');
const CAROL = friend('carol', 'Carol');
const DAVE = friend('dave', 'Dave');
const ERIN = friend('erin', 'Erin');

function setPeople(mutual: FriendSummary[], oneWay: FriendSummary[] = []) {
  mockAdded.current = {
    ...mockAdded.current,
    people: [...mutual, ...oneWay],
    mutualUsernames: new Set(mutual.map((f) => f.username)),
  };
  mockFriendList.current = mutual;
}

beforeEach(() => {
  mockPush.mockClear();
  mockBack.mockClear();
  mockMutate.mockClear();
  mockRefetch.mockClear();
  mockParams.current = { peer: 'bob' };
  mockFeatures.current = undefined;
  mockAdded.current = { ...mockAdded.current, isLoading: false, isError: false };
  setPeople([BOB, CAROL, DAVE], [ERIN]);
  useAuthStore.setState({ username: 'me' });
});

describe('누가 목록에 뜨나', () => {
  it('서로 추가한 친구 중 상대와 나를 뺀 사람만 보인다', async () => {
    setPeople([BOB, CAROL, DAVE, friend('me', 'Me')], [ERIN]);
    const view = await render(<AddGroupFriendsRoute />);

    expect(view.getByTestId('add-group-pick-carol')).toBeTruthy();
    expect(view.getByTestId('add-group-pick-dave')).toBeTruthy();
    expect(view.queryByTestId('add-group-pick-bob')).toBeNull(); // 1:1 상대
    expect(view.queryByTestId('add-group-pick-me')).toBeNull(); // 나
    expect(view.queryByTestId('add-group-pick-erin')).toBeNull(); // 한쪽 추가
  });

  it('고를 친구가 없으면 빈 안내가 보이고 Previous 로 돌아갈 수 있다', async () => {
    setPeople([BOB], [ERIN]);
    const view = await render(<AddGroupFriendsRoute />);

    expect(view.getByTestId('add-group-friends-empty')).toBeTruthy();
    expect(view.getByTestId('add-group-friends-continue').props.accessibilityState).toMatchObject({
      disabled: true,
    });
    await fireEvent.press(view.getByTestId('add-group-friends-previous'));
    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  it('친구 목록을 받는 중에는 빈 안내를 그리지 않는다', async () => {
    setPeople([]);
    mockAdded.current = { ...mockAdded.current, isLoading: true };
    const view = await render(<AddGroupFriendsRoute />);

    expect(view.queryByTestId('add-group-friends-empty')).toBeNull();
  });

  it('들어올 때 친구 목록을 한 번 다시 받는다 — 시트의 판정은 캐시다', async () => {
    await render(<AddGroupFriendsRoute />);
    expect(mockRefetch).toHaveBeenCalledTimes(1);
  });

  it('제목 · 안내 문구는 한국어로 나온다', async () => {
    useLanguageStore.setState({ language: 'ko' });
    setPeople([BOB]);
    try {
      const view = await render(<AddGroupFriendsRoute />);
      expect(view.getByText('친구 추가')).toBeTruthy();
      expect(
        view.getByText('더할 수 있는 친구가 없어요. 서로 추가한 친구만 단체방에 들어올 수 있어요.'),
      ).toBeTruthy();
    } finally {
      useLanguageStore.setState({ language: 'en' });
    }
  });
});

describe('Continue', () => {
  it('아무도 안 고르면 꺼져 있고 눌러도 아무 일이 없다', async () => {
    const view = await render(<AddGroupFriendsRoute />);

    expect(view.getByTestId('add-group-friends-continue').props.accessibilityState).toMatchObject({
      disabled: true,
    });
    await fireEvent.press(view.getByTestId('add-group-friends-continue'));
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('상대 + 고른 사람을 username 으로, 표시 이름을 채워 이름 걸음으로 넘긴다', async () => {
    const view = await render(<AddGroupFriendsRoute />);

    await fireEvent.press(view.getByTestId('add-group-pick-dave'));
    await fireEvent.press(view.getByTestId('add-group-pick-carol'));
    await fireEvent.press(view.getByTestId('add-group-friends-continue'));

    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith(
      groupNameRoute(['bob', 'carol', 'dave'], false, 'Bob, Carol, Dave'),
    );
  });

  it('상대를 user_id · 대소문자가 다른 값으로 받아도 username 으로 넘긴다', async () => {
    for (const peer of ['uid-bob', 'BOB', 'bob_id']) {
      mockPush.mockClear();
      mockParams.current = { peer };
      const view = await render(<AddGroupFriendsRoute />);

      await fireEvent.press(view.getByTestId('add-group-pick-carol'));
      await fireEvent.press(view.getByTestId('add-group-friends-continue'));

      expect(mockPush).toHaveBeenCalledWith(groupNameRoute(['bob', 'carol'], false, 'Bob, Carol'));
      await view.unmount();
    }
  });

  it('검색 모드에서 고른 사람도 그대로 남는다', async () => {
    const view = await render(<AddGroupFriendsRoute />);

    await fireEvent(view.getByTestId('add-group-friends-search'), 'focus');
    await fireEvent.changeText(view.getByTestId('add-group-friends-search'), 'dav');
    expect(view.queryByTestId('add-group-pick-carol')).toBeNull();
    await fireEvent.press(view.getByTestId('add-group-pick-dave'));
    await fireEvent.press(view.getByTestId('add-group-friends-search-back'));

    await fireEvent.press(view.getByTestId('add-group-friends-continue'));
    expect(mockPush).toHaveBeenCalledWith(groupNameRoute(['bob', 'dave'], false, 'Bob, Dave'));
  });
});

describe('상대가 서로 추가한 친구가 아닐 때', () => {
  it('한쪽 추가 상대면 아무도 못 고르고 이유가 보인다', async () => {
    mockParams.current = { peer: 'erin' };
    const view = await render(<AddGroupFriendsRoute />);

    expect(view.queryByTestId('add-group-pick-carol')).toBeNull();
    expect(
      view.getByText('Only friends who added each other can be in a group chat.'),
    ).toBeTruthy();
    expect(view.getByTestId('add-group-friends-continue').props.accessibilityState).toMatchObject({
      disabled: true,
    });
  });

  it('고르는 사이 친구가 끊기면 고른 것이 풀리고 넘어갈 수 없다', async () => {
    const view = await render(<AddGroupFriendsRoute />);
    await fireEvent.press(view.getByTestId('add-group-pick-carol'));

    setPeople([CAROL, DAVE]);
    await view.rerender(<AddGroupFriendsRoute />);

    await fireEvent.press(view.getByTestId('add-group-friends-continue'));
    expect(mockPush).not.toHaveBeenCalled();
    expect(view.getByTestId('add-group-friends-empty')).toBeTruthy();
  });

  it('친구 목록을 못 받았으면 못 받았다고 말한다', async () => {
    setPeople([]);
    mockAdded.current = { ...mockAdded.current, isError: true };
    const view = await render(<AddGroupFriendsRoute />);

    expect(
      view.getByText("Couldn't load your friends. Please try again in a moment."),
    ).toBeTruthy();
  });
});

describe('비밀 1:1', () => {
  it('일반 1:1 은 안내가 안 뜬다', async () => {
    const view = await render(<AddGroupFriendsRoute />);
    expect(view.queryByTestId('secret-notice-dialog')).toBeNull();
  });

  it('고르기 전에 안내가 뜨고, 닫으면 고를 수 있고, secret=1 로 넘어간다', async () => {
    mockParams.current = { peer: 'bob', secret: '1' };
    const view = await render(<AddGroupFriendsRoute />);

    expect(view.getByTestId('secret-notice-dialog')).toBeTruthy();
    await fireEvent.press(view.getByTestId('secret-notice-close'));
    await waitFor(() => expect(view.queryByTestId('secret-notice-dialog')).toBeNull());

    await fireEvent.press(view.getByTestId('add-group-pick-carol'));
    await fireEvent.press(view.getByTestId('add-group-friends-continue'));

    expect(mockPush).toHaveBeenCalledWith(groupNameRoute(['bob', 'carol'], true, 'Bob, Carol'));
  });
});

describe('`new-group` 까지 이어서', () => {
  /** 고르기 화면이 넘긴 경로를 expo-router 처럼 풀어 `new-group` 파라미터로 넣는다. */
  function paramsOf(href: unknown): typeof mockParams.current {
    const query = new URLSearchParams(String(href).split('?')[1]);
    return Object.fromEntries(query.entries());
  }

  async function pickAndContinue() {
    const picker = await render(<AddGroupFriendsRoute />);
    await fireEvent.press(picker.getByTestId('add-group-pick-carol'));
    await fireEvent.press(picker.getByTestId('add-group-pick-dave'));
    await fireEvent.press(picker.getByTestId('add-group-friends-continue'));
    await picker.unmount();
    mockParams.current = paramsOf(mockPush.mock.calls[0]?.[0]);
  }

  beforeEach(() => {
    useCryptoStore.setState({
      ready: true,
      identityRegistered: true,
      identityProvider: {} as never,
      sessionStore: { loadSenderChain: async () => null } as never,
      prekeyStore: {} as never,
      identityPub: new Uint8Array(32),
    });
  });

  afterEach(() => {
    useCryptoStore.setState({
      ready: false,
      identityRegistered: false,
      identityProvider: null,
      sessionStore: null,
      prekeyStore: null,
      identityPub: null,
    });
  });

  it('상대가 빠지지 않고 전원 실리며 이름이 채워져 있다', async () => {
    await pickAndContinue();
    const view = await render(<NewGroupRoute />);

    expect(view.getByTestId('new-group-title').props.value).toBe('Bob, Carol, Dave');
    expect(view.getByTestId('chip-bob')).toBeTruthy();
    expect(view.getByTestId('chip-carol')).toBeTruthy();
    expect(view.getByTestId('chip-dave')).toBeTruthy();

    await fireEvent.press(view.getByTestId('new-group-create'));
    expect(mockMutate).toHaveBeenCalledTimes(1);
    expect(mockMutate.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        id: 'g_test',
        title: 'Bob, Carol, Dave',
        memberUsernames: ['bob', 'carol', 'dave'],
      }),
    );
  });

  it('비밀 1:1 에서 오면 비밀 단체방(sg_e_)이 된다', async () => {
    mockParams.current = { peer: 'bob', secret: '1' };
    await pickAndContinue();
    const view = await render(<NewGroupRoute />);

    await fireEvent.press(view.getByTestId('new-group-create'));
    expect(mockMutate.mock.calls[0][0]).toEqual(
      expect.objectContaining({ id: 'sg_e_test', memberUsernames: ['bob', 'carol', 'dave'] }),
    );
  });
});

describe('공개 계정 한쪽 추가 (group_invite_public)', () => {
  beforeEach(() => {
    mockFeatures.current = ['group_invite_public'];
  });

  it('후보가 넓어진다 — 친구 상대라도 한쪽 추가한 공개 계정을 고를 수 있다', async () => {
    const view = await render(<AddGroupFriendsRoute />);

    expect(view.getByTestId('add-group-pick-carol')).toBeTruthy();
    expect(view.getByTestId('add-group-pick-erin')).toBeTruthy();
    expect(view.queryByTestId('add-group-pick-bob')).toBeNull(); // 1:1 상대
  });

  it('한쪽 추가한 공개 계정이 1:1 상대여도 고르고 넘어갈 수 있다', async () => {
    mockParams.current = { peer: 'erin' };
    const view = await render(<AddGroupFriendsRoute />);

    await fireEvent.press(view.getByTestId('add-group-pick-carol'));
    await fireEvent.press(view.getByTestId('add-group-friends-continue'));

    expect(mockPush).toHaveBeenCalledWith(groupNameRoute(['erin', 'carol'], false, 'Erin, Carol'));
  });

  it('`added` 에 없는 상대(나를 추가하기만 함 · 비공개)는 아무도 못 고르고 이유가 보인다', async () => {
    useLanguageStore.setState({ language: 'ko' });
    mockParams.current = { peer: 'follower' };
    try {
      const view = await render(<AddGroupFriendsRoute />);

      expect(view.queryByTestId('add-group-pick-carol')).toBeNull();
      expect(
        view.getByText('단체방에는 서로 추가한 친구나 내가 추가한 공개 계정만 함께할 수 있어요.'),
      ).toBeTruthy();
    } finally {
      useLanguageStore.setState({ language: 'en' });
    }
  });

  it('더할 사람이 없으면 공개 계정까지 말한다', async () => {
    useLanguageStore.setState({ language: 'ko' });
    setPeople([BOB]);
    try {
      const view = await render(<AddGroupFriendsRoute />);

      expect(
        view.getByText(
          '더할 수 있는 사람이 없어요. 서로 추가한 친구나 내가 추가한 공개 계정만 단체방에 들어올 수 있어요.',
        ),
      ).toBeTruthy();
    } finally {
      useLanguageStore.setState({ language: 'en' });
    }
  });

  it('비밀 1:1 은 서버가 알아도 서로 추가한 친구만이고, 한쪽 추가 상대는 막힌다', async () => {
    mockParams.current = { peer: 'bob', secret: '1' };
    const mutualPeer = await render(<AddGroupFriendsRoute />);
    expect(mutualPeer.queryByTestId('add-group-pick-erin')).toBeNull();
    await mutualPeer.unmount();

    mockParams.current = { peer: 'erin', secret: '1' };
    const oneWayPeer = await render(<AddGroupFriendsRoute />);
    expect(oneWayPeer.queryByTestId('add-group-pick-carol')).toBeNull();
    expect(
      oneWayPeer.getByText('Only friends who added each other can be in a group chat.'),
    ).toBeTruthy();
  });

  it('`new-group` 까지 이어도 한쪽 추가 상대가 빠지지 않고 전원 실린다', async () => {
    useCryptoStore.setState({
      ready: true,
      identityRegistered: true,
      identityProvider: {} as never,
      sessionStore: { loadSenderChain: async () => null } as never,
      prekeyStore: {} as never,
      identityPub: new Uint8Array(32),
    });
    try {
      mockParams.current = { peer: 'erin' };
      const picker = await render(<AddGroupFriendsRoute />);
      await fireEvent.press(picker.getByTestId('add-group-pick-carol'));
      await fireEvent.press(picker.getByTestId('add-group-friends-continue'));
      await picker.unmount();

      const query = new URLSearchParams(String(mockPush.mock.calls[0]?.[0]).split('?')[1]);
      mockParams.current = Object.fromEntries(query.entries());
      const view = await render(<NewGroupRoute />);
      await fireEvent.press(view.getByTestId('new-group-create'));

      expect(mockMutate.mock.calls[0][0]).toEqual(
        expect.objectContaining({ id: 'g_test', memberUsernames: ['carol', 'erin'] }),
      );
    } finally {
      useCryptoStore.setState({
        ready: false,
        identityRegistered: false,
        identityProvider: null,
        sessionStore: null,
        prekeyStore: null,
        identityPub: null,
      });
    }
  });
});
