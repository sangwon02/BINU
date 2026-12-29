/**
 * QR 친구 추가 흐름 — 친구 탭 진입점 · 스캔 → Add Contact 확인 모달 → 친구 요청 → 보냄 모달.
 *
 * 지키는 것: 두 플랫폼 모두 방법 시트를 띄운다, 스캔하면 Add Contact 와 같은 확인 모달이
 * 상대 카드와 함께 뜬다, 확인을 눌러야 요청이 나간다(자동 추가 없음), 내 QR 은 막는다,
 * 이미 친구면 알리기만 하고 상대가 먼저 보낸 요청은 수락한다, 보내는 중에는 닫히지 않는다,
 * 딥링크 `binu://find?u=` 도 같은 확인을 거치고 처리한 값은 지운다, 돌아갈 화면이 없으면
 * 친구 탭으로 간다, 실패하면 모달을 닫고 이유를 알린다. 메뉴는 ID · QR 두 줄이다.
 * 레이더의 마스티콘은 화면이 앞에 있을 때만 걷는다(다른 화면이 위에 있거나 앱이 뒤면 멈춘다).
 * 주변 찾기 레이더(#195)는 한쪽 추가 모델을 따른다(2026-10-29): 친구 · 나는 안 세우고, 요청됨 ·
 * 추가됨 · 차단됨은 눌러도 안 보내고, 나를 추가함은 맞추가 · 받은 요청은 수락, 누른 뒤 문구는 결과
 * (`follow_state`)를 따른다. 상대가 되돌리면(요청 거절 · 추가 취소) 다시 누를 수 있다. 옛 서버
 * (`follow_state` 없음)는 예전 그대로다.
 *
 * 문구는 #167 언어 설정을 따른다. 테스트 기본 언어는 영어이고, 한국어 문구는 맨 아래에서
 * 언어를 바꿔 본다.
 *
 * ⚠️ 이 저장소의 RNTL 설정은 render/act 가 비동기다(await 필수).
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { router } from 'expo-router';
import React from 'react';
import { AppState, Platform } from 'react-native';
import * as Reanimated from 'react-native-reanimated';

import FindRoute from '@/app/(app)/find';
import FriendsTab from '@/app/(app)/(tabs)/friends';
import { useToastStore } from '@/components/toast';
import { RADAR_WANDER } from '@/features/friend-qr/components/radar-wander';
import { useLanguageStore } from '@/features/i18n/language-store';
import { useAuthStore } from '@/store/auth-store';
import { __resetTabsShownForTest, markTabsShown } from '@/lib/tabs-shown';

const mockParams: { u?: string } = {};
// Find 가 보이는가 — 다른 화면이 위에 올라온 경우를 바꿔 본다.
const mockFocused = { value: true };
// (app) 스택 상태 — 콜드 스타트 QR 링크면 바로 아래가 탭이다(`backToFriends`).
const mockStack: { value: { index: number; routes: { name: string }[] } | undefined } = {
  value: undefined,
};
jest.mock('expo-router', () => ({
  router: {
    replace: jest.fn(),
    back: jest.fn(),
    push: jest.fn(),
    dismissTo: jest.fn(),
    canGoBack: jest.fn(() => true),
    setParams: jest.fn(),
  },
  useLocalSearchParams: () => mockParams,
  useIsFocused: () => mockFocused.value,
  useNavigation: () => ({ getState: () => mockStack.value }),
}));

// `is_private` 가 실려 오면 새 서버(한쪽 추가 · 차단을 안다) — `useSocialCapability` 가 이걸 본다.
const mockMe: { socialServer: boolean } = { socialServer: false };
jest.mock('@/api/hooks/useProfile', () => ({
  useMe: () => ({
    isPending: false,
    data: { handle: 'jun', ...(mockMe.socialServer ? { is_private: false } : {}) },
  }),
}));

const mockCreate = jest.fn();
const mockAccept = jest.fn();
const mockPending = { create: false, accept: false };
const mockLists: { friends: unknown[]; received: unknown[]; sent: unknown[]; blocks: unknown[] } = {
  friends: [],
  received: [],
  sent: [],
  blocks: [],
};
jest.mock('@/api/hooks/useFriends', () => {
  const list = (key: 'friends' | 'received' | 'sent' | 'blocks') => () => ({
    data: mockLists[key],
    isLoading: false,
    isError: false,
    isRefetching: false,
    refetch: jest.fn(),
  });
  // 주변 찾기는 `mutateAsync` 를 쓴다 — 같은 가짜(mockCreate · mockAccept)의 콜백을 약속으로 잇는다.
  const asAsync = (fn: jest.Mock) => (variables: unknown) =>
    new Promise((resolve, reject) => fn(variables, { onSuccess: resolve, onError: reject }));
  return {
    // 주변 찾기가 사람마다 프로필을 이 키로 읽는다 — 테스트는 캐시에 미리 넣어 둔다.
    friendsKeys: { profile: (id: string) => ['friends', 'profile', id] },
    useFriends: list('friends'),
    useFriendRequests: list('received'),
    useSentFriendRequests: list('sent'),
    useBlocks: list('blocks'),
    useAcceptFriendRequest: () => ({
      mutate: mockAccept,
      mutateAsync: asAsync(mockAccept),
      reset: jest.fn(),
      isPending: mockPending.accept,
    }),
    useRejectFriendRequest: () => ({ mutate: jest.fn() }),
    useCreateFriendRequest: () => ({
      mutate: mockCreate,
      mutateAsync: asAsync(mockCreate),
      reset: jest.fn(),
      isPending: mockPending.create,
    }),
  };
});

// 조회한 상대가 승인이 필요한 계정인가(2026-10-29) — 확인 창 본문이 갈린다. 기본은 모름(예전 문구).
const mockTarget: { needsApproval: boolean | null } = { needsApproval: null };
jest.mock('@/features/friends/use-add-friend-target', () => ({
  useAddFriendTarget: (input: string) => ({
    profile: null,
    isLoading: false,
    preview: {
      name: input === 'u_hana' ? 'Hana' : null,
      handle: input === 'u_hana' ? 'hana' : input,
      statusMessage: null,
      imageUri: null,
      needsApproval: mockTarget.needsApproval,
    },
  }),
}));

// 블루투스는 jest 에 없다 — 주변에서 잡힌 username 만 흉내 낸다(레이더가 보일 때만).
const mockNearby: { usernames: string[] } = { usernames: [] };
jest.mock('@/features/nearby/use-nearby-peers', () => {
  const actual = jest.requireActual<typeof import('@/features/nearby/use-nearby-peers')>(
    '@/features/nearby/use-nearby-peers',
  );
  return {
    ...actual,
    fakePeers: () => [],
    useNearbyPeers: (enabled: boolean) => ({
      status: enabled ? actual.NEARBY_STATUS.searching : actual.NEARBY_STATUS.idle,
      hidden: false,
      usernames: enabled ? mockNearby.usernames : [],
    }),
  };
});

// 카메라는 jest 에 없다 — 스캔은 부모에게 넘기는 콜백만 흉내 낸다.
jest.mock('@/features/friend-qr/components/qr-scanner', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactMod = require('react');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const RN = require('react-native');
  return {
    QrScanner: (props: { onScan: (username: string) => void }) =>
      ReactMod.createElement(
        RN.View,
        { testID: 'mock-scanner' },
        ReactMod.createElement(RN.Pressable, {
          testID: 'mock-scan-hana',
          onPress: () => props.onScan('u_hana'),
        }),
        ReactMod.createElement(RN.Pressable, {
          testID: 'mock-scan-self',
          onPress: () => props.onScan('u_jun'),
        }),
      ),
  };
});

jest.mock('react-native-qrcode-svg', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactMod = require('react');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const RN = require('react-native');
  return function MockQR(props: { value: string }) {
    return ReactMod.createElement(RN.Text, { testID: 'mock-qr' }, props.value);
  };
});

// 정렬은 대화 목록 쿼리를 읽는다 — 이 테스트는 버튼 동작만 보므로 정렬 없이 그대로 넘긴다.
jest.mock('@/features/friends/use-sorted-friends', () => ({
  useSortedFriends: (friends: unknown[]) => ({
    sortMode: 'name',
    setSortMode: jest.fn(),
    sorted: friends,
  }),
}));

function withPlatform(os: 'ios' | 'android') {
  const original = Platform.OS;
  beforeAll(() => {
    Object.defineProperty(Platform, 'OS', { configurable: true, get: () => os });
  });
  afterAll(() => {
    Object.defineProperty(Platform, 'OS', { configurable: true, get: () => original });
  });
}

let queryClient: QueryClient;
function Wrapper({ children }: { children: React.ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}
const renderFind = () => render(<FindRoute />, { wrapper: Wrapper });

const hanaRequest = {
  request_id: 'r-hana',
  username: 'u_hana',
  nickname: 'Hana',
  status: 'pending',
};

beforeEach(() => {
  // gcTime 무한 — 주변 찾기가 캐시에 넣은 프로필의 정리 타이머(기본 5분)가 jest 프로세스를 붙잡지 않게.
  queryClient = new QueryClient({
    defaultOptions: { queries: { gcTime: Infinity, retry: false } },
  });
  jest.mocked(router.push).mockClear();
  jest.mocked(router.back).mockClear();
  jest.mocked(router.replace).mockClear();
  jest.mocked(router.dismissTo).mockClear();
  jest.mocked(router.setParams).mockClear();
  jest.mocked(router.canGoBack).mockReturnValue(true);
  mockCreate.mockReset();
  mockAccept.mockReset();
  mockPending.create = false;
  mockPending.accept = false;
  mockLists.friends = [];
  mockLists.received = [];
  mockLists.sent = [];
  mockLists.blocks = [];
  mockMe.socialServer = false;
  mockTarget.needsApproval = null;
  mockNearby.usernames = [];
  delete mockParams.u;
  mockFocused.value = true;
  useAuthStore.setState({ username: 'u_jun', handle: 'jun' });
  useToastStore.setState({ current: null });
});

describe.each(['ios', 'android'] as const)('friends tab add button on %s', (os) => {
  withPlatform(os);

  it('offers three ways — ID, nearby and QR', async () => {
    const view = await render(<FriendsTab />, { wrapper: Wrapper });
    await fireEvent.press(screen.getByTestId('friends-add'));
    const rows = screen.getAllByTestId(/^add-friend-menu-[a-z]+$/).map((row) => row.props.testID);
    expect(rows).toEqual([
      'add-friend-menu-handle',
      'add-friend-menu-nearby',
      'add-friend-menu-qr',
    ]);
    expect(screen.getByText('Add by ID')).toBeTruthy();
    expect(screen.getByText('Find BINU Users Nearby')).toBeTruthy();
    expect(screen.getByText('Add by QR Code')).toBeTruthy();
    expect(screen.getByLabelText('Close add contact menu')).toBeTruthy();
    await view.unmount();
  });

  it('opens the method sheet and routes QR to Find, Handle to Add Contact', async () => {
    const view = await render(<FriendsTab />, { wrapper: Wrapper });
    await fireEvent.press(screen.getByTestId('friends-add'));
    expect(router.push).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId('add-friend-menu-qr'));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/find'));

    // 주변 찾기도 같은 Find 화면(레이더가 주변을 찾는다).
    (router.push as jest.Mock).mockClear();
    await fireEvent.press(screen.getByTestId('friends-add'));
    await fireEvent.press(screen.getByTestId('add-friend-menu-nearby'));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/find'));

    await fireEvent.press(screen.getByTestId('friends-add'));
    await fireEvent.press(screen.getByTestId('add-friend-menu-handle'));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/add-friend'));
    await view.unmount();
  });
});

describe('Find — scan to add a friend', () => {
  it('shows my QR with my username link', async () => {
    const view = await renderFind();
    await fireEvent.press(screen.getByTestId('find-show-qr'));
    expect(screen.getByTestId('mock-qr').props.children).toBe('binu://find?u=u_jun');
    expect(screen.getByText('@jun')).toBeTruthy();
    await view.unmount();
  });

  it('confirms the scanned person with the Add Contact modal, then sends the request', async () => {
    mockCreate.mockImplementation(
      (_target: string, options: { onSuccess: (request: unknown) => void }) =>
        options.onSuccess({
          username: 'u_hana',
          handle: 'hana',
          nickname: 'Hana',
          status: 'pending',
        }),
    );
    const view = await renderFind();
    await fireEvent.press(screen.getByTestId('find-scan'));
    await fireEvent.press(screen.getByTestId('mock-scan-hana'));

    // 스캔만으로는 아무것도 보내지 않는다 — 확인 모달에 상대 카드가 뜬다.
    expect(screen.getByTestId('add-friend-confirm-name').props.children).toBe('Hana');
    expect(mockCreate).not.toHaveBeenCalled();
    expect(screen.queryByTestId('mock-scanner')).toBeNull();

    await fireEvent.press(screen.getByTestId('add-friend-confirm-submit'));
    expect(mockCreate).toHaveBeenCalledWith('u_hana', expect.any(Object));
    expect(screen.getByText('Contact Request Sent')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('add-friend-done'));
    expect(screen.queryByText('Contact Request Sent')).toBeNull();
    await view.unmount();
  });

  it('refuses my own QR without opening the modal', async () => {
    const view = await renderFind();
    await fireEvent.press(screen.getByTestId('find-scan'));
    await fireEvent.press(screen.getByTestId('mock-scan-self'));
    expect(useToastStore.getState().current).toBe(
      "That's your own QR code. Scan a friend's instead.",
    );
    expect(screen.queryByTestId('add-friend-confirm-submit')).toBeNull();
    await view.unmount();
  });

  it('closes the modal and explains when the request fails', async () => {
    mockCreate.mockImplementation((_t: string, options: { onError: (e: unknown) => void }) =>
      options.onError(new Error('already friends')),
    );
    const view = await renderFind();
    await fireEvent.press(screen.getByTestId('find-scan'));
    await fireEvent.press(screen.getByTestId('mock-scan-hana'));
    await fireEvent.press(screen.getByTestId('add-friend-confirm-submit'));
    expect(useToastStore.getState().current).toBe(
      "You're already friends or have already sent a request.",
    );
    expect(screen.queryByTestId('add-friend-confirm-submit')).toBeNull();
    await view.unmount();
  });

  it('opens the same confirmation from a binu://find?u= link, never adding automatically', async () => {
    mockParams.u = 'u_hana';
    const view = await renderFind();
    expect(screen.getByTestId('add-friend-confirm-name').props.children).toBe('Hana');
    expect(mockCreate).not.toHaveBeenCalled();
    await view.unmount();
  });

  it('rejects a malformed link', async () => {
    mockParams.u = 'not a username';
    const view = await renderFind();
    expect(useToastStore.getState().current).toBe("This isn't a BINU friend QR code.");
    expect(screen.queryByTestId('add-friend-confirm-submit')).toBeNull();
    await view.unmount();
  });

  it('clears a handled link so the same QR opened again from the camera works', async () => {
    mockParams.u = 'u_hana';
    const view = await renderFind();
    expect(router.setParams).toHaveBeenCalledWith({ u: undefined });
    await view.unmount();
  });

  it('refreshes the friend list after sending — a crossed request may already make us friends', async () => {
    const invalidate = jest.spyOn(queryClient, 'invalidateQueries');
    mockCreate.mockImplementation(
      (_target: string, options: { onSuccess: (request: unknown) => void }) =>
        options.onSuccess({ username: 'u_hana', nickname: 'Hana', status: 'pending' }),
    );
    const view = await renderFind();
    await fireEvent.press(screen.getByTestId('find-scan'));
    await fireEvent.press(screen.getByTestId('mock-scan-hana'));
    await fireEvent.press(screen.getByTestId('add-friend-confirm-submit'));
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['friends', 'list'] });
    await view.unmount();
  });
});

describe('Find — relation with the scanned person', () => {
  it('only tells an existing friend apart, without a modal or a request', async () => {
    mockLists.friends = [
      { user_id: 'u_hana', username: 'u_hana', handle: 'hana', nickname: 'Hana' },
    ];
    const view = await renderFind();
    await fireEvent.press(screen.getByTestId('find-scan'));
    await fireEvent.press(screen.getByTestId('mock-scan-hana'));
    expect(useToastStore.getState().current).toBe("You're already friends.");
    expect(screen.queryByTestId('add-friend-confirm-submit')).toBeNull();
    expect(mockCreate).not.toHaveBeenCalled();
    await view.unmount();
  });

  it('accepts the request the scanned person already sent me instead of sending a new one', async () => {
    mockLists.received = [hanaRequest];
    mockAccept.mockImplementation(
      (_input: { requestId: string }, options: { onSuccess: () => void }) => options.onSuccess(),
    );
    const view = await renderFind();
    await fireEvent.press(screen.getByTestId('find-scan'));
    await fireEvent.press(screen.getByTestId('mock-scan-hana'));
    await fireEvent.press(screen.getByTestId('add-friend-confirm-submit'));
    expect(mockAccept).toHaveBeenCalledWith({ requestId: 'r-hana' }, expect.any(Object));
    expect(mockCreate).not.toHaveBeenCalled();
    expect(useToastStore.getState().current).toBe("You're now friends.");
    expect(screen.queryByTestId('add-friend-confirm-submit')).toBeNull();
    await view.unmount();
  });

  // 한쪽 추가 · 차단 (2026-10-27).
  it('already-added (one-way) person gets a toast, no modal or request', async () => {
    mockMe.socialServer = true;
    mockLists.sent = [{ ...hanaRequest, request_id: 'follow-jun-hana', follow_state: 'following' }];
    const view = await renderFind();
    await fireEvent.press(screen.getByTestId('find-scan'));
    await fireEvent.press(screen.getByTestId('mock-scan-hana'));
    expect(useToastStore.getState().current).toBe('Already added.');
    expect(screen.queryByTestId('add-friend-confirm-submit')).toBeNull();
    expect(mockCreate).not.toHaveBeenCalled();
    await view.unmount();
  });

  it('a person I blocked gets a toast, no modal or request', async () => {
    mockMe.socialServer = true;
    mockLists.blocks = [
      { user_id: 'u_hana', username: 'u_hana', handle: 'hana', nickname: 'Hana' },
    ];
    const view = await renderFind();
    await fireEvent.press(screen.getByTestId('find-scan'));
    await fireEvent.press(screen.getByTestId('mock-scan-hana'));
    expect(useToastStore.getState().current).toBe(
      "You've blocked this person. Unblock them in Settings first.",
    );
    expect(screen.queryByTestId('add-friend-confirm-submit')).toBeNull();
    await view.unmount();
  });

  it('a public account is added right away — the done modal says Added, not Request Sent', async () => {
    mockMe.socialServer = true;
    mockCreate.mockImplementation(
      (_target: string, options: { onSuccess: (request: unknown) => void }) =>
        options.onSuccess({
          username: 'u_hana',
          nickname: 'Hana',
          status: 'pending',
          follow_state: 'following',
        }),
    );
    const view = await renderFind();
    await fireEvent.press(screen.getByTestId('find-scan'));
    await fireEvent.press(screen.getByTestId('mock-scan-hana'));
    await fireEvent.press(screen.getByTestId('add-friend-confirm-submit'));
    expect(screen.getByText('Contact Added')).toBeTruthy();
    expect(screen.queryByText('Contact Request Sent')).toBeNull();
    await view.unmount();
  });

  it('the confirm body matches the scanned person — public adds, private requests, unknown keeps the old copy', async () => {
    const bodyFor = async (needsApproval: boolean | null) => {
      mockTarget.needsApproval = needsApproval;
      const view = await renderFind();
      await fireEvent.press(screen.getByTestId('find-scan'));
      await fireEvent.press(screen.getByTestId('mock-scan-hana'));
      const body = screen.getByTestId('add-friend-confirm-body').props.children as string;
      await view.unmount();
      return body;
    };
    expect(await bodyFor(false)).toBe('Add this person to your contacts.');
    expect(await bodyFor(true)).toBe('Send a request.\nYou become friends once they accept.');
    expect(await bodyFor(null)).toBe(
      'Send a contact request to add\nthis person to your contact list.',
    );
  });

  it('keeps the modal while the request is in flight so its result is not lost', async () => {
    mockPending.create = true;
    const view = await renderFind();
    await fireEvent.press(screen.getByTestId('find-scan'));
    await fireEvent.press(screen.getByTestId('mock-scan-hana'));
    await fireEvent.press(screen.getByTestId('add-friend-confirm-cancel'));
    expect(screen.getByTestId('add-friend-confirm-submit')).toBeTruthy();
    await view.unmount();
  });
});

/** 주변에서 잡힌 사람 — 프로필은 캐시에 넣어 둔다(조회 없이 레이더에 선다). */
function nearbyPeople(people: Record<string, Record<string, unknown>>) {
  mockNearby.usernames = Object.keys(people);
  for (const [username, extra] of Object.entries(people)) {
    queryClient.setQueryData(['friends', 'profile', username], {
      user_id: username,
      username,
      handle: username.replace(/^u_/, ''),
      nickname: username.replace(/^u_/, '').replace(/^./, (c) => c.toUpperCase()),
      is_online: false,
      ...extra,
    });
  }
}

const createReturns = (result: Record<string, unknown>) =>
  mockCreate.mockImplementation(
    (target: string, options: { onSuccess: (request: unknown) => void }) =>
      options.onSuccess({ username: target, nickname: 'Someone', status: 'pending', ...result }),
  );

const statusOf = (username: string) =>
  screen.queryByTestId(`nearby-peer-status-${username}`)?.props.children as string | undefined;

describe('Find — nearby radar with one-way follow (2026-10-29)', () => {
  it('wires the radar to the app-wide relation lists — I am not shown, a friend shows as "Friend" and opens the profile (2026-10-30)', async () => {
    mockLists.friends = [
      { user_id: 'u_mina', username: 'u_mina', handle: 'mina', nickname: 'Mina' },
    ];
    nearbyPeople({ u_mina: {}, u_jun: {}, u_hana: {} });
    const view = await renderFind();
    expect(statusOf('u_mina')).toBe('Friend');
    expect(screen.queryByTestId('nearby-peer-u_jun')).toBeNull();
    expect(screen.getByTestId('nearby-peer-u_hana')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('nearby-peer-u_mina'));
    expect(mockCreate).not.toHaveBeenCalled();
    expect(router.push).toHaveBeenCalledWith({
      pathname: '/friend/[friendId]',
      params: { friendId: 'u_mina' },
    });
    await view.unmount();
  });

  it('a public person is added on tap — "Added" toast and label, like the QR done modal', async () => {
    mockMe.socialServer = true;
    nearbyPeople({ u_hana: { is_private: false, follows_me: false } });
    createReturns({ follow_state: 'following' });
    const view = await renderFind();
    expect(screen.getByLabelText('Add Hana')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('nearby-peer-u_hana'));
    expect(mockCreate).toHaveBeenCalledWith('u_hana', expect.any(Object));
    expect(useToastStore.getState().current).toBe('Added');
    expect(statusOf('u_hana')).toBe('Added');
    await view.unmount();
  });

  it('a private person gets a request — "Friend request sent" and "Requested"', async () => {
    mockMe.socialServer = true;
    nearbyPeople({ u_hana: { is_private: true, follows_me: false } });
    createReturns({ follow_state: 'pending' });
    const view = await renderFind();
    expect(screen.getByLabelText('Send a friend request to Hana')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('nearby-peer-u_hana'));
    expect(useToastStore.getState().current).toBe('Friend request sent');
    expect(statusOf('u_hana')).toBe('Requested');
    await view.unmount();
  });

  it('someone who added me is added back on tap — we become friends', async () => {
    mockMe.socialServer = true;
    mockLists.received = [
      { ...hanaRequest, request_id: 'follow-hana-jun', follow_state: 'following' },
    ];
    nearbyPeople({ u_hana: { is_private: false, follows_me: true } });
    createReturns({ follow_state: 'friend' });
    const view = await renderFind();
    expect(statusOf('u_hana')).toBeUndefined();
    await fireEvent.press(screen.getByTestId('nearby-peer-u_hana'));
    // 받은 줄을 수락하지 않는다 — 맞추가는 내 추가(POST)다.
    expect(mockAccept).not.toHaveBeenCalled();
    expect(mockCreate).toHaveBeenCalledWith('u_hana', expect.any(Object));
    expect(useToastStore.getState().current).toBe("You're now friends");
    expect(statusOf('u_hana')).toBe('Friend');
    await view.unmount();
  });

  it('a pending request to me is accepted on tap', async () => {
    mockLists.received = [hanaRequest];
    mockAccept.mockImplementation(
      (_input: { requestId: string }, options: { onSuccess: () => void }) => options.onSuccess(),
    );
    nearbyPeople({ u_hana: {} });
    const view = await renderFind();
    await fireEvent.press(screen.getByTestId('nearby-peer-u_hana'));
    expect(mockAccept).toHaveBeenCalledWith({ requestId: 'r-hana' }, expect.any(Object));
    expect(mockCreate).not.toHaveBeenCalled();
    expect(useToastStore.getState().current).toBe("You're now friends.");
    expect(statusOf('u_hana')).toBe('Friend');
    await view.unmount();
  });

  it('already added · already requested · blocked people stand labeled and tapping sends nothing', async () => {
    mockMe.socialServer = true;
    mockLists.sent = [
      { ...hanaRequest, request_id: 'follow-jun-hana', follow_state: 'following' },
      {
        request_id: 'follow-jun-mina',
        username: 'u_mina',
        nickname: 'Mina',
        status: 'pending',
        follow_state: 'pending',
      },
    ];
    mockLists.blocks = [{ user_id: 'u_bora', username: 'u_bora', nickname: 'Bora' }];
    // 차단 목록에 없어도 프로필이 "내가 차단했다" 를 실어 오면 차단이다(프로필 화면과 같다).
    nearbyPeople({ u_hana: {}, u_mina: {}, u_bora: {}, u_dami: { blocked_by_me: true } });
    const view = await renderFind();
    expect(statusOf('u_hana')).toBe('Added');
    expect(statusOf('u_mina')).toBe('Requested');
    expect(statusOf('u_bora')).toBe('Blocked');
    expect(statusOf('u_dami')).toBe('Blocked');
    for (const id of ['u_hana', 'u_mina', 'u_bora', 'u_dami']) {
      await fireEvent.press(screen.getByTestId(`nearby-peer-${id}`));
    }
    expect(mockCreate).not.toHaveBeenCalled();
    expect(mockAccept).not.toHaveBeenCalled();
    await view.unmount();
  });

  it('old server — rows without follow_state are requests, and a tap keeps the old copy', async () => {
    // 옛 서버: 보낸 줄 · 받은 줄 모두 follow_state 가 없다 → 요청으로 읽는다.
    mockLists.sent = [
      { request_id: 'r-mina', username: 'u_mina', nickname: 'Mina', status: 'pending' },
    ];
    nearbyPeople({ u_mina: {}, u_hana: {} });
    createReturns({});
    const view = await renderFind();
    expect(screen.getByTestId('find-nearby-note').props.children).toBe(
      'Tap a Masticon to send a friend request.',
    );
    expect(statusOf('u_mina')).toBe('Requested');
    expect(screen.getByLabelText('Send a friend request to Hana')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('nearby-peer-u_hana'));
    expect(useToastStore.getState().current).toBe('Friend request sent');
    expect(statusOf('u_hana')).toBe('Requested');
    await view.unmount();
  });

  it('a new server says "add" in the radar note', async () => {
    mockMe.socialServer = true;
    nearbyPeople({ u_hana: { is_private: false } });
    const view = await renderFind();
    expect(screen.getByTestId('find-nearby-note').props.children).toBe(
      'Tap a Masticon to add them.',
    );
    await view.unmount();
  });

  it('once the lists catch up, an undo on the other side makes the person tappable again', async () => {
    // 리뷰 지적(2026-10-29): 누른 결과(추가됨)가 목록이 따라온 뒤에도 남아, 상대가 되돌려 목록이 다시
    // "없음" 이 돼도 Find 를 다시 열 때까지 "추가됨" 으로 굳어 눌리지 않았다.
    mockMe.socialServer = true;
    nearbyPeople({ u_hana: { is_private: false, follows_me: false } });
    createReturns({ follow_state: 'following' });
    const view = await renderFind();
    await fireEvent.press(screen.getByTestId('nearby-peer-u_hana'));
    expect(statusOf('u_hana')).toBe('Added');

    // 목록이 따라온다 — 보낸 목록에 한쪽 추가 줄이 생겼다.
    mockLists.sent = [{ ...hanaRequest, request_id: 'follow-jun-hana', follow_state: 'following' }];
    await view.rerender(<FindRoute />);
    expect(statusOf('u_hana')).toBe('Added');

    // 상대가 자기를 추가한 사람 목록에서 나를 뺐다 — 줄이 사라졌다. 다시 누를 수 있어야 한다.
    mockLists.sent = [];
    await view.rerender(<FindRoute />);
    expect(statusOf('u_hana')).toBeUndefined();
    expect(screen.getByLabelText('Add Hana')).toBeTruthy();
    mockCreate.mockClear();
    await fireEvent.press(screen.getByTestId('nearby-peer-u_hana'));
    expect(mockCreate).toHaveBeenCalledWith('u_hana', expect.any(Object));
    await view.unmount();
  });

  it('a failed add puts the person back and explains why', async () => {
    mockMe.socialServer = true;
    nearbyPeople({ u_hana: { is_private: false } });
    mockCreate.mockImplementation((_t: string, options: { onError: (e: unknown) => void }) =>
      options.onError(new Error('already friends')),
    );
    const view = await renderFind();
    await fireEvent.press(screen.getByTestId('nearby-peer-u_hana'));
    expect(useToastStore.getState().current).toBe(
      "You're already friends or have already sent a request.",
    );
    expect(statusOf('u_hana')).toBeUndefined();
    await view.unmount();
  });
});

describe('Find — leaving', () => {
  it('goes back when there is a screen to go back to', async () => {
    const view = await renderFind();
    await fireEvent.press(screen.getByTestId('find-back'));
    expect(router.back).toHaveBeenCalledTimes(1);
    expect(router.replace).not.toHaveBeenCalled();
    await view.unmount();
  });

  it('falls back to the friends tab when opened straight from a QR link', async () => {
    jest.mocked(router.canGoBack).mockReturnValue(false);
    const view = await renderFind();
    await fireEvent.press(screen.getByTestId('find-back'));
    expect(router.back).not.toHaveBeenCalled();
    expect(router.replace).toHaveBeenCalledWith('/(app)/(tabs)/friends');
    await view.unmount();
  });

  it('앱이 꺼진 상태에서 QR 링크로 열려 아래에 탭만 있으면 친구 탭으로 간다 (2026-10-27)', async () => {
    mockStack.value = { index: 1, routes: [{ name: '(tabs)' }, { name: 'find' }] };
    try {
      const view = await renderFind();
      await fireEvent.press(screen.getByTestId('find-back'));
      expect(router.dismissTo).toHaveBeenCalledWith('/(app)/(tabs)/friends');
      expect(router.back).not.toHaveBeenCalled();
      await view.unmount();
    } finally {
      mockStack.value = undefined;
    }
  });

  it('앱을 쓰다가 채팅 탭 위로 QR 링크가 열렸으면 원래대로 채팅 탭으로 돌아간다', async () => {
    mockStack.value = { index: 1, routes: [{ name: '(tabs)' }, { name: 'find' }] };
    markTabsShown();
    try {
      const view = await renderFind();
      await fireEvent.press(screen.getByTestId('find-back'));
      expect(router.back).toHaveBeenCalledTimes(1);
      expect(router.dismissTo).not.toHaveBeenCalled();
      await view.unmount();
    } finally {
      mockStack.value = undefined;
      __resetTabsShownForTest();
    }
  });
});

describe('Find — the radar masticon walks only while the screen is in front', () => {
  // 첫 걸음까지 기다리고도 가장 긴 걸음을 세 번 넘게 걸을 시간.
  const LONG_MS =
    RADAR_WANDER.firstPauseMs + (RADAR_WANDER.maxMoveMs + RADAR_WANDER.maxPauseMs) * 3;
  const wait = (ms: number) =>
    act(async () => {
      jest.advanceTimersByTime(ms);
    });
  let timing: jest.SpyInstance;

  beforeEach(() => {
    jest.useFakeTimers();
    // 걸음마다 x · y 두 번 부른다(radar-wander.test).
    timing = jest.spyOn(Reanimated, 'withTiming');
  });
  afterEach(() => {
    timing.mockRestore();
    jest.useRealTimers();
  });

  it('stays put while another screen covers Find, and starts walking once it is back', async () => {
    mockFocused.value = false;
    const view = await renderFind();
    await wait(LONG_MS);
    expect(timing).not.toHaveBeenCalled();

    mockFocused.value = true;
    await view.rerender(<FindRoute />);
    await wait(RADAR_WANDER.firstPauseMs);
    expect(timing).toHaveBeenCalledTimes(2);
    await view.unmount();
  });

  it('stops walking when the app goes to the background', async () => {
    const registered = jest.mocked(AppState.addEventListener).mock.calls.length;
    const view = await renderFind();
    await wait(RADAR_WANDER.firstPauseMs);
    expect(timing).toHaveBeenCalledTimes(2);

    // 이 화면이 건 앱 상태 알림만 부른다(마스티콘 시계가 모듈을 불러올 때 건 것은 두고).
    const changes = jest
      .mocked(AppState.addEventListener)
      .mock.calls.slice(registered)
      .filter(([type]) => type === 'change');
    expect(changes.length).toBeGreaterThan(0);
    await act(async () => {
      changes.forEach(([, listener]) => listener('background'));
    });
    timing.mockClear();
    await wait(LONG_MS);
    expect(timing).not.toHaveBeenCalled();
    await view.unmount();
  });
});

describe('Korean copy (#167 language setting)', () => {
  beforeEach(() => {
    useLanguageStore.setState({ language: 'ko' });
  });
  afterEach(() => {
    useLanguageStore.setState({ language: 'en' });
  });

  it('shows the add-friend menu in Korean', async () => {
    const view = await render(<FriendsTab />, { wrapper: Wrapper });
    await fireEvent.press(screen.getByTestId('friends-add'));
    expect(screen.getByText('ID로 추가')).toBeTruthy();
    expect(screen.getByText('QR로 추가')).toBeTruthy();
    expect(screen.getByText('연락처를 추가할 방법을 고르세요.')).toBeTruthy();
    expect(screen.getByLabelText('친구 추가 메뉴 닫기')).toBeTruthy();
    await view.unmount();
  });

  it('refuses my own QR in Korean', async () => {
    const view = await renderFind();
    await fireEvent.press(screen.getByTestId('find-scan'));
    await fireEvent.press(screen.getByTestId('mock-scan-self'));
    expect(useToastStore.getState().current).toBe('내 QR이에요. 친구의 QR을 스캔해 주세요');
    await view.unmount();
  });

  it('rejects a malformed link in Korean', async () => {
    mockParams.u = 'not a username';
    const view = await renderFind();
    expect(useToastStore.getState().current).toBe('BINU 친구 QR이 아니에요');
    await view.unmount();
  });

  it('tells an already-added person apart in Korean', async () => {
    mockMe.socialServer = true;
    mockLists.sent = [{ ...hanaRequest, request_id: 'follow-jun-hana', follow_state: 'following' }];
    const view = await renderFind();
    await fireEvent.press(screen.getByTestId('find-scan'));
    await fireEvent.press(screen.getByTestId('mock-scan-hana'));
    expect(useToastStore.getState().current).toBe('이미 추가했어요');
    await view.unmount();
  });

  it('tells an existing friend apart in Korean', async () => {
    mockLists.friends = [
      { user_id: 'u_hana', username: 'u_hana', handle: 'hana', nickname: 'Hana' },
    ];
    const view = await renderFind();
    await fireEvent.press(screen.getByTestId('find-scan'));
    await fireEvent.press(screen.getByTestId('mock-scan-hana'));
    expect(useToastStore.getState().current).toBe('이미 친구예요');
    await view.unmount();
  });

  it('confirms an accepted request in Korean', async () => {
    mockLists.received = [hanaRequest];
    mockAccept.mockImplementation(
      (_input: { requestId: string }, options: { onSuccess: () => void }) => options.onSuccess(),
    );
    const view = await renderFind();
    await fireEvent.press(screen.getByTestId('find-scan'));
    await fireEvent.press(screen.getByTestId('mock-scan-hana'));
    await fireEvent.press(screen.getByTestId('add-friend-confirm-submit'));
    expect(useToastStore.getState().current).toBe('친구가 됐어요');
    await view.unmount();
  });

  it('shows the confirm body for a public · private account in Korean', async () => {
    mockTarget.needsApproval = false;
    const pub = await renderFind();
    await fireEvent.press(screen.getByTestId('find-scan'));
    await fireEvent.press(screen.getByTestId('mock-scan-hana'));
    expect(screen.getByTestId('add-friend-confirm-body').props.children).toBe(
      '이 사람을 연락처에 추가해요.',
    );
    await pub.unmount();

    mockTarget.needsApproval = true;
    const priv = await renderFind();
    await fireEvent.press(screen.getByTestId('find-scan'));
    await fireEvent.press(screen.getByTestId('mock-scan-hana'));
    expect(screen.getByTestId('add-friend-confirm-body').props.children).toBe(
      '요청을 보내요.\n상대가 수락하면 친구가 돼요.',
    );
    await priv.unmount();
  });

  it('tells the nearby add result in Korean — 추가했어요 · 친구 요청을 보냈어요', async () => {
    mockMe.socialServer = true;
    nearbyPeople({ u_hana: { is_private: false }, u_mina: { is_private: true } });
    const view = await renderFind();
    expect(screen.getByTestId('find-nearby-note').props.children).toBe(
      '마스티콘을 누르면 추가해요',
    );
    expect(screen.getByLabelText('Hana 추가하기')).toBeTruthy();

    createReturns({ follow_state: 'following' });
    await fireEvent.press(screen.getByTestId('nearby-peer-u_hana'));
    expect(useToastStore.getState().current).toBe('추가했어요');
    expect(statusOf('u_hana')).toBe('추가됨');

    createReturns({ follow_state: 'pending' });
    await fireEvent.press(screen.getByTestId('nearby-peer-u_mina'));
    expect(useToastStore.getState().current).toBe('친구 요청을 보냈어요');
    expect(statusOf('u_mina')).toBe('요청됨');
    await view.unmount();
  });

  it('explains a failed request with the Add Contact Korean copy', async () => {
    mockCreate.mockImplementation((_t: string, options: { onError: (e: unknown) => void }) =>
      options.onError(new Error('already friends')),
    );
    const view = await renderFind();
    await fireEvent.press(screen.getByTestId('find-scan'));
    await fireEvent.press(screen.getByTestId('mock-scan-hana'));
    await fireEvent.press(screen.getByTestId('add-friend-confirm-submit'));
    expect(useToastStore.getState().current).toBe('이미 친구이거나 요청을 보낸 사용자입니다.');
    await view.unmount();
  });
});
