/**
 * 채팅 설정 시트 — 1:1 방의 `친구 추가` 줄.
 *
 * 지키는 것:
 *  - 일반 1:1 · 비밀 1:1 에서 참여자 줄 바로 아래에 보이고, 그룹에서는 안 보인다.
 *  - 상대를 모르거나 나와의 방이면 안 보인다.
 *  - 상대가 서로 추가한 친구면 시트를 먼저 닫고 고르기 화면으로 간다.
 *  - 서로 추가한 친구가 아니면 줄은 그대로 두고 눌렀을 때 이유를 알린다 — 이동하지 않는다.
 *  - 연타해도 한 번만 간다.
 *  - 일반 1:1 은 서버가 `group_invite_public` 을 알리면 내가 추가한 공개 계정도 간다. 나를 추가하기만
 *    한 사람 · 비공개 계정은 그대로 막힌다. 비밀 1:1 은 서버가 알아도 서로 추가한 친구만이다.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import React, { createElement, type ReactNode } from 'react';
import { Alert } from 'react-native';

import { profileKeys } from '@/api/hooks/profile-keys';
import { friendsKeys } from '@/api/hooks/useFriends';
import type { FriendRequest, FriendSummary } from '@/api/schemas/friends';
import { ConversationSettingsSheet } from '@/features/chats/components/conversation-settings-sheet';
import { groupAddFriendsRoute } from '@/features/chats/creation-funnel';
import { useLanguageStore } from '@/features/i18n/language-store';
import { resetNavigateGuard } from '@/lib/navigate-once';
import { queryClient } from '@/lib/query-client';
import { useAuthStore } from '@/store/auth-store';

const mockPush = jest.fn();

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, back: jest.fn(), replace: jest.fn() }),
}));

jest.mock('@/features/chats/secret-pin-lock', () => ({
  hasPin: async () => false,
}));

jest.mock('@/api/hooks/useSecretRoom', () => ({
  useConversationPolicy: () => ({ data: null, dataUpdatedAt: 1 }),
  useUpdateConversationPolicy: () => ({ mutate: jest.fn(), isPending: false, isError: false }),
  useSecretKeyMeta: () => ({ data: null }),
  useBlastSecretRoom: () => ({ mutate: jest.fn(), isPending: false }),
  useSecretRoomOwner: () => ({ data: null }),
}));

jest.mock('@/features/chats/secret-blast', () => ({
  canBlastConversation: async () => false,
  blastSecretConversation: jest.fn(),
}));

const mockRequest = jest.fn(async (..._args: unknown[]): Promise<unknown> => []);
jest.mock('@/api/client', () => {
  const actual = jest.requireActual('@/api/client');
  return {
    ...actual,
    apiClient: { ...actual.apiClient, request: (...args: unknown[]) => mockRequest(...args) },
  };
});

function wrapper({ children }: { children: ReactNode }) {
  return createElement(QueryClientProvider, { client: new QueryClient() }, children);
}

const SG = `sg_${'a'.repeat(64)}`;
const G = `g_${'c'.repeat(64)}`;
const SD = `sd_${'b'.repeat(64)}`;

function friend(username: string, overrides: Partial<FriendSummary> = {}): FriendSummary {
  return {
    user_id: username,
    username,
    handle: null,
    nickname: username,
    profile_image_url: null,
    is_favorite: false,
    is_online: false,
    ...overrides,
  };
}

function seedFriends(list: FriendSummary[]) {
  queryClient.setQueryData(friendsKeys.list(), list);
}

/** 트리에 나온 순서대로 testID 를 모은다. 줄 안의 아이콘은 뺀다. */
function testIDsInOrder(node: unknown, out: string[] = []): string[] {
  if (Array.isArray(node)) {
    node.forEach((child) => testIDsInOrder(child, out));
    return out;
  }
  if (!node || typeof node !== 'object') return out;
  const typed = node as { props?: { testID?: unknown }; children?: unknown };
  const id = typed.props?.testID;
  if (typeof id === 'string' && !id.startsWith('ui-icon-')) out.push(id);
  testIDsInOrder(typed.children, out);
  return out;
}

let alertSpy: jest.SpyInstance;

beforeEach(() => {
  mockPush.mockClear();
  mockRequest.mockReset();
  mockRequest.mockResolvedValue([]);
  queryClient.clear();
  resetNavigateGuard();
  useAuthStore.setState({ username: 'me' });
  alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});

afterEach(() => {
  alertSpy.mockRestore();
  cleanup();
});

afterAll(() => queryClient.clear());

describe('어디에 보이나', () => {
  it('일반 1:1 — 참여자 줄 바로 아래에 보인다', async () => {
    const view = await render(
      <ConversationSettingsSheet roomId="bob" isSecretRoom={false} onClose={() => {}} />,
      { wrapper },
    );

    await waitFor(() => expect(view.queryByTestId('settings-add-friend')).not.toBeNull());
    const ids = testIDsInOrder(view.toJSON());
    expect(ids[ids.indexOf('settings-people-profile') + 1]).toBe('settings-add-friend');
  });

  it('비밀 1:1 에서도 보인다', async () => {
    const view = await render(
      <ConversationSettingsSheet roomId={SD} isSecretRoom peerUserId="alice" onClose={() => {}} />,
      { wrapper },
    );

    await waitFor(() => expect(view.queryByTestId('settings-add-friend')).not.toBeNull());
  });

  it('문구는 한국어다', async () => {
    useLanguageStore.setState({ language: 'ko' });
    try {
      const view = await render(
        <ConversationSettingsSheet roomId="bob" isSecretRoom={false} onClose={() => {}} />,
        { wrapper },
      );

      await waitFor(() => expect(view.getByText('친구 추가')).toBeTruthy());
      expect(view.getByText('친구를 더해 단체방을 만들어요')).toBeTruthy();
    } finally {
      useLanguageStore.setState({ language: 'en' });
    }
  });

  it.each([
    ['일반 그룹', G, false],
    ['비밀 그룹', SG, true],
  ])('%s 에서는 안 보인다', async (_label, roomId, isSecretRoom) => {
    const view = await render(
      <ConversationSettingsSheet roomId={roomId} isSecretRoom={isSecretRoom} onClose={() => {}} />,
      { wrapper },
    );

    await waitFor(() => expect(view.queryByTestId('settings-group-info')).not.toBeNull());
    expect(view.queryByTestId('settings-add-friend')).toBeNull();
  });

  it('비밀 1:1 인데 상대를 모르면 안 보인다', async () => {
    const view = await render(
      <ConversationSettingsSheet roomId={SD} isSecretRoom onClose={() => {}} />,
      { wrapper },
    );

    await waitFor(() => expect(view.queryByTestId('pin-row')).not.toBeNull());
    expect(view.queryByTestId('settings-add-friend')).toBeNull();
  });

  it('나와의 방이면 안 보인다', async () => {
    const view = await render(
      <ConversationSettingsSheet roomId="ME" isSecretRoom={false} onClose={() => {}} />,
      { wrapper },
    );

    await waitFor(() => expect(view.queryByTestId('settings-people-profile')).not.toBeNull());
    expect(view.queryByTestId('settings-add-friend')).toBeNull();
  });
});

describe('서로 추가한 친구일 때', () => {
  it('시트를 먼저 닫고 고르기 화면으로 간다', async () => {
    seedFriends([friend('bob')]);
    const order: string[] = [];
    const onClose = jest.fn(() => order.push('close'));
    mockPush.mockImplementation(() => order.push('push'));
    const view = await render(
      <ConversationSettingsSheet roomId="bob" isSecretRoom={false} onClose={onClose} />,
      { wrapper },
    );

    await fireEvent.press(await waitFor(() => view.getByTestId('settings-add-friend')));

    expect(order).toEqual(['close', 'push']);
    expect(mockPush).toHaveBeenCalledWith(groupAddFriendsRoute('bob', false));
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('비밀 1:1 은 넘겨받은 상대로, secret=1 을 달고 간다', async () => {
    seedFriends([friend('alice')]);
    const view = await render(
      <ConversationSettingsSheet roomId={SD} isSecretRoom peerUserId="alice" onClose={() => {}} />,
      { wrapper },
    );

    await fireEvent.press(await waitFor(() => view.getByTestId('settings-add-friend')));

    expect(mockPush).toHaveBeenCalledWith(groupAddFriendsRoute('alice', true));
  });

  it('peerUserId 없는 일반 1:1 은 방 id 가 상대다 — user_id · 대소문자가 달라도 찾는다', async () => {
    seedFriends([friend('bob', { user_id: 'uid-bob' })]);
    const view = await render(
      <ConversationSettingsSheet roomId="UID-BOB" isSecretRoom={false} onClose={() => {}} />,
      { wrapper },
    );

    await fireEvent.press(await waitFor(() => view.getByTestId('settings-add-friend')));

    expect(mockPush).toHaveBeenCalledWith(groupAddFriendsRoute('UID-BOB', false));
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('연타해도 한 번만 간다', async () => {
    seedFriends([friend('bob')]);
    const onClose = jest.fn();
    const view = await render(
      <ConversationSettingsSheet roomId="bob" isSecretRoom={false} onClose={onClose} />,
      { wrapper },
    );

    const row = await waitFor(() => view.getByTestId('settings-add-friend'));
    await fireEvent.press(row);
    await fireEvent.press(row);

    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('서로 추가한 친구가 아닐 때', () => {
  it('이유를 알리고, 시트도 닫지 않고, 이동하지 않는다 — 줄은 그대로 보인다', async () => {
    useLanguageStore.setState({ language: 'ko' });
    // 한쪽 추가 · 끊긴 친구 · 차단은 모두 친구 목록에 없다.
    seedFriends([friend('carol')]);
    const onClose = jest.fn();
    try {
      const view = await render(
        <ConversationSettingsSheet roomId="bob" isSecretRoom={false} onClose={onClose} />,
        { wrapper },
      );

      await fireEvent.press(await waitFor(() => view.getByTestId('settings-add-friend')));

      expect(alertSpy).toHaveBeenCalledTimes(1);
      expect(alertSpy).toHaveBeenCalledWith(
        '단체방을 만들 수 없어요',
        '단체방에는 서로 추가한 친구만 함께할 수 있어요. 서로 친구가 된 뒤에 다시 시도해 주세요.',
      );
      expect(mockPush).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
      expect(view.getByTestId('settings-add-friend')).toBeTruthy();
    } finally {
      useLanguageStore.setState({ language: 'en' });
    }
  });

  it('연타해도 알림은 하나다', async () => {
    seedFriends([friend('carol')]);
    const view = await render(
      <ConversationSettingsSheet roomId="bob" isSecretRoom={false} onClose={() => {}} />,
      { wrapper },
    );

    const row = await waitFor(() => view.getByTestId('settings-add-friend'));
    await fireEvent.press(row);
    await fireEvent.press(row);

    expect(alertSpy).toHaveBeenCalledTimes(1);
  });
});

describe('캐시에 친구 목록이 없을 때', () => {
  it('받아서 친구면 간다', async () => {
    mockRequest.mockResolvedValue([friend('bob')]);
    const onClose = jest.fn();
    const view = await render(
      <ConversationSettingsSheet roomId="bob" isSecretRoom={false} onClose={onClose} />,
      { wrapper },
    );

    await fireEvent.press(await waitFor(() => view.getByTestId('settings-add-friend')));

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith(groupAddFriendsRoute('bob', false)));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('받아서 친구가 아니면 이유를 알린다', async () => {
    mockRequest.mockResolvedValue([friend('carol')]);
    const view = await render(
      <ConversationSettingsSheet roomId="bob" isSecretRoom={false} onClose={() => {}} />,
      { wrapper },
    );

    await fireEvent.press(await waitFor(() => view.getByTestId('settings-add-friend')));

    await waitFor(() => expect(alertSpy).toHaveBeenCalledTimes(1));
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('못 받으면 다시 시도하라고 하고 이동하지 않는다', async () => {
    mockRequest.mockRejectedValue(new Error('offline'));
    const onClose = jest.fn();
    const view = await render(
      <ConversationSettingsSheet roomId="bob" isSecretRoom={false} onClose={onClose} />,
      { wrapper },
    );

    await fireEvent.press(await waitFor(() => view.getByTestId('settings-add-friend')));

    await waitFor(() =>
      expect(alertSpy).toHaveBeenCalledWith(
        "Can't check your friends",
        'Please try again in a moment.',
      ),
    );
    expect(mockPush).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('받는 동안 다시 눌러도 이동은 한 번이다', async () => {
    let resolveList: (list: FriendSummary[]) => void = () => {};
    mockRequest.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveList = resolve;
        }),
    );
    const view = await render(
      <ConversationSettingsSheet roomId="bob" isSecretRoom={false} onClose={() => {}} />,
      { wrapper },
    );

    const row = await waitFor(() => view.getByTestId('settings-add-friend'));
    await fireEvent.press(row);
    // 연타 가드 창이 지난 뒤의 재입력도 받는 중이면 무시한다.
    resetNavigateGuard();
    await fireEvent.press(row);

    await act(async () => resolveList([friend('bob')]));
    await waitFor(() => expect(mockPush).toHaveBeenCalledTimes(1));
  });

  it('받는 사이 시트를 닫았으면 뒤늦게 이동하지 않는다', async () => {
    let resolveList: (list: FriendSummary[]) => void = () => {};
    mockRequest.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveList = resolve;
        }),
    );
    const view = await render(
      <ConversationSettingsSheet roomId="bob" isSecretRoom={false} onClose={() => {}} />,
      { wrapper },
    );

    await fireEvent.press(await waitFor(() => view.getByTestId('settings-add-friend')));
    await view.unmount();

    await act(async () => resolveList([friend('bob')]));
    await act(async () => {
      await Promise.resolve();
    });
    expect(mockPush).not.toHaveBeenCalled();
    expect(alertSpy).not.toHaveBeenCalled();
  });
});

describe('공개 계정 한쪽 추가 (group_invite_public · 2026-11-05)', () => {
  const NEW_COPY = '서로 추가한 친구나 공개 계정만 단체방에 함께할 수 있어요.';
  const OLD_COPY =
    '단체방에는 서로 추가한 친구만 함께할 수 있어요. 서로 친구가 된 뒤에 다시 시도해 주세요.';

  function sentRow(username: string, followState: 'following' | 'pending'): FriendRequest {
    return {
      request_id: `follow-me-${username}`,
      username,
      nickname: username,
      status: 'pending',
      follow_state: followState,
    } as FriendRequest;
  }

  function seedServer(features: string[] | undefined) {
    queryClient.setQueryData(profileKeys.me(), { username: 'me', features });
  }

  function seedSent(rows: FriendRequest[]) {
    queryClient.setQueryData(friendsKeys.sentRequests(), rows);
  }

  async function pressRow(roomId: string, props: { isSecretRoom?: boolean; peer?: string } = {}) {
    const view = await render(
      <ConversationSettingsSheet
        roomId={roomId}
        isSecretRoom={props.isSecretRoom ?? false}
        peerUserId={props.peer}
        onClose={() => {}}
      />,
      { wrapper },
    );
    await fireEvent.press(await waitFor(() => view.getByTestId('settings-add-friend')));
    return view;
  }

  beforeEach(() => {
    useLanguageStore.setState({ language: 'ko' });
  });

  afterEach(() => {
    useLanguageStore.setState({ language: 'en' });
  });

  it('서버가 알면 내가 추가한 공개 계정은 고르기 화면으로 간다', async () => {
    seedServer(['group_invite_public']);
    seedFriends([friend('carol')]);
    seedSent([sentRow('bob', 'following')]);

    await pressRow('bob');

    expect(mockPush).toHaveBeenCalledWith(groupAddFriendsRoute('bob', false));
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('서버가 알아도 나를 추가하기만 한 사람은 막고 새 문구로 알린다', async () => {
    seedServer(['group_invite_public']);
    seedFriends([friend('carol')]);
    // 나를 추가한 사람은 받은 줄에만 있다 — 보낸 줄 · 친구 목록에 없다.
    seedSent([]);
    queryClient.setQueryData(friendsKeys.requests(), [sentRow('bob', 'following')]);

    await pressRow('bob');

    expect(alertSpy).toHaveBeenCalledWith('단체방을 만들 수 없어요', NEW_COPY);
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('서버가 알아도 비공개 계정에 보낸 요청은 막는다 — 공개일 때 추가했다가 비공개로 바뀐 사람도 같다', async () => {
    seedServer(['group_invite_public']);
    seedFriends([friend('carol')]);
    seedSent([sentRow('bob', 'pending')]);

    await pressRow('bob');

    expect(alertSpy).toHaveBeenCalledWith('단체방을 만들 수 없어요', NEW_COPY);
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('모르는 서버면 한쪽 추가도 막고 예전 문구를 쓴다', async () => {
    seedServer(undefined);
    seedFriends([friend('carol')]);
    seedSent([sentRow('bob', 'following')]);

    await pressRow('bob');

    expect(alertSpy).toHaveBeenCalledWith('단체방을 만들 수 없어요', OLD_COPY);
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('비밀 1:1 은 서버가 알아도 한쪽 추가를 막고 예전 문구를 쓴다', async () => {
    seedServer(['group_invite_public']);
    seedFriends([friend('carol')]);
    seedSent([sentRow('alice', 'following')]);

    await pressRow(SD, { isSecretRoom: true, peer: 'alice' });

    expect(alertSpy).toHaveBeenCalledWith('단체방을 만들 수 없어요', OLD_COPY);
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('보낸 줄이 캐시에 없으면 받아서 정한다', async () => {
    seedServer(['group_invite_public']);
    seedFriends([friend('carol')]);
    mockRequest.mockResolvedValue([sentRow('bob', 'following')]);

    await pressRow('bob');

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith(groupAddFriendsRoute('bob', false)));
  });

  it('`/me` 가 캐시에 없으면 받아서 정한다 — 문구도 받은 값을 따른다', async () => {
    seedFriends([friend('carol')]);
    seedSent([]);
    mockRequest.mockResolvedValue({ username: 'me', features: ['group_invite_public'] });

    await pressRow('bob');

    await waitFor(() => expect(alertSpy).toHaveBeenCalledWith('단체방을 만들 수 없어요', NEW_COPY));
  });

  it('한쪽 추가 판정에 필요한 것을 못 받으면 다시 시도하라고 한다', async () => {
    seedServer(['group_invite_public']);
    seedFriends([friend('carol')]);
    mockRequest.mockRejectedValue(new Error('offline'));

    await pressRow('bob');

    await waitFor(() =>
      expect(alertSpy).toHaveBeenCalledWith(
        '친구 목록을 확인하지 못했어요',
        '잠시 후 다시 시도해 주세요.',
      ),
    );
    expect(mockPush).not.toHaveBeenCalled();
  });
});
