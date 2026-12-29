/**
 * `useNearbyFind` — 레이더에서 누른 결과의 다리(`pressed`)와 호출마다 따로 끝나는 추가 (2026-10-29 리뷰).
 *
 * 지키는 것:
 *   - 여러 사람을 잇달아 눌러도 사람마다 결과 · 실패가 따로 온다. 추가 · 수락은 한 관찰자를 같이
 *     쓰는데, 예전 `mutate(변수, { onSuccess, onError })` 는 부를 때마다 앞 호출의 콜백을 떼어 내서
 *     A 의 답이 오기 전에 B 를 누르면 A 가 "보내는 중…" 으로 굳고 실패 토스트도 없었다. 그래서 여기는
 *     가짜 `mutate` 가 아니라 **진짜 TanStack 뮤테이션**(서버 답만 손으로 끝낸다)으로 돌린다.
 *   - 목록이 한 번 따라오면 누른 결과를 지운다 — 그 뒤 상대가 되돌리면(친구 삭제 등) 다시 누를 수 있다.
 *   - 레이더 자리(8)는 추가할 수 있는 사람이 먼저 앉는다 — 친구가 먼저 8명 들려도 새로 온 사람이
 *     보이고, "모두 이미 친구예요" 는 자리를 못 받은 사람까지 보고 판단한다 (2026-10-31).
 *   - 권한 거부 안내는 플랫폼에 맞는 말이다 — 아이폰은 "설정 > BINU 블루투스" (2026-10-31).
 *
 * ⚠️ 이 저장소의 RNTL 설정은 render/act 가 비동기다(await 필수).
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react-native';
import React from 'react';
import { Platform } from 'react-native';

import type { FriendRequest } from '@/api/schemas/friends';
import { useToastStore } from '@/components/toast';
import { useLanguageStore } from '@/features/i18n/language-store';
import { NEARBY_PEER_STATE, NEARBY_SLOTS } from '@/features/nearby/nearby-model';
import { useNearbyFind } from '@/features/nearby/use-nearby-find';

/** 손으로 끝내는 서버 답 — 누른 순서대로 쌓인다. */
interface PendingCall {
  variables: unknown;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
}
const mockCalls: { create: PendingCall[]; accept: PendingCall[] } = { create: [], accept: [] };

jest.mock('@/api/hooks/useFriends', () => {
  const { useMutation } =
    jest.requireActual<typeof import('@tanstack/react-query')>('@tanstack/react-query');
  const held = (bucket: 'create' | 'accept') => (variables: unknown) =>
    new Promise((resolve, reject) => {
      mockCalls[bucket].push({ variables, resolve, reject });
    });
  return {
    friendsKeys: { profile: (id: string) => ['friends', 'profile', id] },
    useCreateFriendRequest: () => useMutation({ mutationFn: held('create') }),
    useAcceptFriendRequest: () => useMutation({ mutationFn: held('accept') }),
  };
});

// 블루투스는 jest 에 없다 — 잡힌 username · 상태만 흉내 낸다.
const mockNearby: { usernames: string[]; status: string } = { usernames: [], status: 'searching' };
jest.mock('@/features/nearby/use-nearby-peers', () => {
  const actual = jest.requireActual<typeof import('@/features/nearby/use-nearby-peers')>(
    '@/features/nearby/use-nearby-peers',
  );
  return {
    ...actual,
    fakePeers: () => [],
    useNearbyPeers: () => ({
      status: mockNearby.status,
      hidden: false,
      usernames: mockNearby.usernames,
    }),
  };
});

/** `useFriendRelationLists` 가 주는 그대로 — 테스트는 다시 렌더할 때마다 바꿔 넘긴다. */
type Lists = Parameters<typeof useNearbyFind>[0]['relationLists'];
const EMPTY: Lists = {
  friends: [],
  sentRequests: [],
  receivedRequests: [],
  blocks: [],
  capable: true,
};

let queryClient: QueryClient;

/** 주변에서 잡힌 사람 — 프로필은 캐시에 넣어 둔다(조회 없이 레이더에 선다). */
function nearbyPeople(usernames: string[]) {
  mockNearby.usernames = usernames;
  for (const username of usernames) {
    queryClient.setQueryData(['friends', 'profile', username], {
      user_id: username,
      username,
      handle: username.replace(/^u_/, ''),
      nickname: username.replace(/^u_/, ''),
      is_online: false,
      is_private: false,
      follows_me: false,
    });
  }
}

async function renderFind(initial: Lists = EMPTY) {
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return renderHook(
    ({ lists }: { lists: Lists }) =>
      useNearbyFind({ enabled: true, myUsername: 'u_jun', relationLists: lists }),
    { wrapper, initialProps: { lists: initial } },
  );
}

beforeEach(() => {
  // gcTime 무한 — 캐시 정리 타이머(기본 5분)가 jest 프로세스를 붙잡지 않게(뮤테이션도 진짜다).
  queryClient = new QueryClient({
    defaultOptions: {
      queries: { gcTime: Infinity, retry: false },
      mutations: { gcTime: Infinity, retry: false },
    },
  });
  mockCalls.create = [];
  mockCalls.accept = [];
  mockNearby.usernames = [];
  mockNearby.status = 'searching';
  useToastStore.setState({ current: null });
});

afterEach(() => {
  jest.restoreAllMocks();
  useLanguageStore.setState({ language: 'en' });
});

describe('useNearbyFind · 잇달아 누르기', () => {
  it('A 의 답이 오기 전에 B 를 눌러도 A 의 실패가 A 에게 온다 — 다시 누를 수 있고 이유를 알린다', async () => {
    nearbyPeople(['u_hana', 'u_mina']);
    const { result } = await renderFind();
    const stateOf = (username: string) =>
      result.current.peers.find((p) => p.username === username)?.state;

    await act(async () => result.current.press('u_hana'));
    await act(async () => result.current.press('u_mina'));
    expect(stateOf('u_hana')).toBe(NEARBY_PEER_STATE.sending);
    expect(stateOf('u_mina')).toBe(NEARBY_PEER_STATE.sending);
    expect(mockCalls.create.map((c) => c.variables)).toEqual(['u_hana', 'u_mina']);

    await act(async () => mockCalls.create[0]?.reject(new Error('already friends')));
    expect(stateOf('u_hana')).toBe(NEARBY_PEER_STATE.idle);
    expect(useToastStore.getState().current).toBe(
      "You're already friends or have already sent a request.",
    );
    expect(stateOf('u_mina')).toBe(NEARBY_PEER_STATE.sending);

    await act(async () =>
      mockCalls.create[1]?.resolve({
        request_id: 'follow-jun-mina',
        username: 'u_mina',
        nickname: 'mina',
        status: 'pending',
        follow_state: 'following',
      }),
    );
    expect(stateOf('u_mina')).toBe(NEARBY_PEER_STATE.added);
    expect(useToastStore.getState().current).toBe('Added');
  });

  it('A 의 성공도 B 를 누른 뒤에 와서 A 에게 붙는다', async () => {
    nearbyPeople(['u_hana', 'u_mina']);
    const { result } = await renderFind();
    const stateOf = (username: string) =>
      result.current.peers.find((p) => p.username === username)?.state;

    await act(async () => result.current.press('u_hana'));
    await act(async () => result.current.press('u_mina'));
    await act(async () =>
      mockCalls.create[0]?.resolve({
        request_id: 'follow-jun-hana',
        username: 'u_hana',
        nickname: 'hana',
        status: 'pending',
        follow_state: 'pending',
      }),
    );
    expect(stateOf('u_hana')).toBe(NEARBY_PEER_STATE.sent);
    await act(async () => mockCalls.create[1]?.reject(new Error('network')));
    expect(stateOf('u_mina')).toBe(NEARBY_PEER_STATE.idle);
    expect(stateOf('u_hana')).toBe(NEARBY_PEER_STATE.sent);
  });
});

describe('useNearbyFind · 목록이 따라온 뒤의 되돌림', () => {
  const hanaRequest: FriendRequest = {
    request_id: 'follow-hana-jun',
    username: 'u_hana',
    nickname: 'hana',
    status: 'pending',
    follow_state: 'pending',
  };

  it('받은 요청을 수락해 친구가 된 뒤("친구" 로 선다) 상대가 친구를 끊으면 다시 누를 수 있다', async () => {
    nearbyPeople(['u_hana']);
    const lists: Lists = { ...EMPTY, receivedRequests: [hanaRequest] };
    const view = await renderFind(lists);
    const stateOf = () => view.result.current.peers.find((p) => p.username === 'u_hana')?.state;

    await act(async () => view.result.current.press('u_hana'));
    expect(mockCalls.accept[0]?.variables).toEqual({ requestId: 'follow-hana-jun' });
    await act(async () => mockCalls.accept[0]?.resolve({ ...hanaRequest, status: 'accepted' }));
    // 받은 목록은 벌써 비었는데 친구 목록은 아직이다 — 그 사이 "친구" 로 보인다(다리).
    await view.rerender({ lists: EMPTY });
    expect(stateOf()).toBe(NEARBY_PEER_STATE.friend);

    // 친구 목록이 따라왔다 — 친구는 "친구" 로 그대로 선다(2026-10-30 · 예전에는 내려갔다).
    await view.rerender({
      lists: {
        ...EMPTY,
        friends: [
          {
            user_id: 'u_hana',
            username: 'u_hana',
            nickname: 'hana',
            is_favorite: false,
            is_online: false,
          },
        ],
      },
    });
    expect(stateOf()).toBe(NEARBY_PEER_STATE.friend);

    // 상대가 친구를 끊고 나를 추가한 줄도 지웠다 — 다시 "없음". 예전에는 "친구" 로 굳었다.
    await view.rerender({ lists: EMPTY });
    expect(stateOf()).toBe(NEARBY_PEER_STATE.idle);
  });

  it('목록이 따라오기 전에는 누른 결과를 그대로 보여 준다', async () => {
    nearbyPeople(['u_hana']);
    const view = await renderFind();
    const stateOf = () => view.result.current.peers.find((p) => p.username === 'u_hana')?.state;

    await act(async () => view.result.current.press('u_hana'));
    await act(async () =>
      mockCalls.create[0]?.resolve({
        request_id: 'follow-jun-hana',
        username: 'u_hana',
        nickname: 'hana',
        status: 'pending',
        follow_state: 'pending',
      }),
    );
    await view.rerender({ lists: EMPTY });
    expect(stateOf()).toBe(NEARBY_PEER_STATE.sent);
  });
});

describe('useNearbyFind · 레이더 자리 (2026-10-31)', () => {
  /** 친구 목록 줄 — `useFriendRelationLists` 의 친구 모양. */
  const friendRow = (username: string) => ({
    user_id: username,
    username,
    nickname: username.replace(/^u_/, ''),
    is_favorite: false,
    is_online: false,
  });

  it('친구가 먼저 8명 들려도 새로 온 사람이 자리를 받는다 · "모두 이미 친구예요" 가 아니다', async () => {
    const friends = Array.from({ length: NEARBY_SLOTS }, (_, i) => `u_friend${i}`);
    nearbyPeople([...friends, 'u_stranger']);
    const { result } = await renderFind({ ...EMPTY, friends: friends.map(friendRow) });

    const stranger = result.current.peers.find((p) => p.username === 'u_stranger');
    expect(stranger?.state).toBe(NEARBY_PEER_STATE.idle);
    expect(stranger?.slot).toEqual(expect.any(Number));
    expect(result.current.peers).toHaveLength(NEARBY_SLOTS);
    expect(new Set(result.current.peers.map((p) => p.slot)).size).toBe(NEARBY_SLOTS);
    expect(result.current.note).toBe('Tap a Masticon to add them.');
  });

  it('자리가 넉넉하면(8명 이하) 친구가 돼도 아무도 자리를 옮기지 않는다', async () => {
    // u_mina · u_sora 는 고르는 자리가 같다(6) — 먼저 들린 u_mina 가 6, u_sora 가 7.
    const people = ['u_mina', 'u_sora', 'u_hana', 'u_yuri'];
    nearbyPeople(people);
    const view = await renderFind();
    const before = new Map(view.result.current.peers.map((p) => [p.username, p.slot]));
    expect(before.size).toBe(people.length);

    // 맞추가 · 수락으로 u_mina 가 친구가 됐다(목록이 따라왔다). 뒤로 밀면 u_sora 와 자리를 바꾼다.
    await view.rerender({ lists: { ...EMPTY, friends: [friendRow('u_mina')] } });

    const after = new Map(view.result.current.peers.map((p) => [p.username, p.slot]));
    expect(view.result.current.peers.find((p) => p.username === 'u_mina')?.state).toBe(
      NEARBY_PEER_STATE.friend,
    );
    expect(after).toEqual(before);
  });

  it('잡힌 사람이 모두 친구면 "모두 이미 친구예요"', async () => {
    nearbyPeople(['u_hana', 'u_mina']);
    const { result } = await renderFind({
      ...EMPTY,
      friends: [friendRow('u_hana'), friendRow('u_mina')],
    });
    expect(result.current.note).toBe(
      'Everyone nearby is already your friend. Tap to see their profile.',
    );
  });
});

describe('useNearbyFind · 권한 거부 안내 (2026-10-31)', () => {
  it('아이폰은 "설정 > BINU 에서 블루투스" — 안드로이드의 근처 기기 권한 말을 쓰지 않는다', async () => {
    jest.replaceProperty(Platform, 'OS', 'ios');
    mockNearby.status = 'denied';
    useLanguageStore.setState({ language: 'ko' });
    const { result } = await renderFind();
    expect(result.current.note).toBe(
      '주변 찾기에는 블루투스 권한이 필요해요 — 설정 > BINU 에서 블루투스를 켜 주세요',
    );
    expect(result.current.note).not.toContain('근처 기기');
  });

  it('안드로이드는 예전처럼 근처 기기 권한을 말한다', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    mockNearby.status = 'denied';
    useLanguageStore.setState({ language: 'ko' });
    const { result } = await renderFind();
    expect(result.current.note).toBe(
      '주변 찾기에는 블루투스 권한이 필요해요 — 설정에서 BINU 의 근처 기기 권한을 켜 주세요',
    );
  });
});
