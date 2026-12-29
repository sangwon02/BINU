/**
 * `useUserSearch` — 친구 추가 화면의 아이디 검색 상태.
 *
 * 지키는 것: 입력이 멈춘 뒤 정규화한 검색어로 한 번 묻는다, 입력을 지우면 목록이 **바로**
 * 사라진다(직전 결과를 두는 설정이 옛 줄을 쥐고 있지 않게), 지운 뒤 다른 말을 치거나 입력을
 * 통째로 바꾸면 옛 줄이 새 결과처럼 보이지 않는다, 직전 결과가 0개면 묻는 동안 "결과 없음" 이
 * 아니라 로딩이다, 옛 서버(404)면 이 실행 동안 목록을 접고 더 묻지 않는다, 429 는 오류가 아니라
 * "잠시 막힘" 이고 창이 지나면 저절로 다시 묻는다, 관계는 이 기기의 친구 · 요청 목록이 먼저다.
 *
 * ⚠️ 이 저장소의 RNTL 은 render/act 가 비동기다(await 필수).
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import React from 'react';

import { ApiRequestError, apiClient } from '@/api/client';
import type { FriendRequest, FriendSummary } from '@/api/schemas/friends';
import {
  USER_SEARCH_RATE_LIMIT_RETRY_MS,
  useUserSearch,
  useUserSearchSupportStore,
} from '@/features/friends/use-user-search';

const mockLists: {
  friends: FriendSummary[] | undefined;
  received: FriendRequest[] | undefined;
  sent: FriendRequest[] | undefined;
} = { friends: [], received: [], sent: [] };

jest.mock('@/api/hooks/useFriends', () => ({
  useFriends: () => ({ data: mockLists.friends }),
  useFriendRequests: () => ({ data: mockLists.received }),
  useSentFriendRequests: () => ({ data: mockLists.sent }),
  // 차단 목록 — 옛 서버(아래 capability 거짓)라 묻지 않는다.
  useBlocks: () => ({ data: undefined, isError: false }),
}));
// 서버가 한쪽 추가 · 차단을 아는가 — `/me` 를 묻지 않게 고정한다(이 스위트는 apiClient 를 검색
// 응답으로만 흉내 낸다).
jest.mock('@/features/friends/use-social-capability', () => ({
  useSocialCapability: () => false,
}));

interface RawItem {
  user_id: string;
  username: string;
  handle: string | null;
  nickname: string;
  relation?: string;
  is_online?: boolean;
}

function raw(userId: string, over: Partial<RawItem> = {}): RawItem {
  return { user_id: userId, username: userId, handle: userId, nickname: userId, ...over };
}

type Responder = (q: string) => Promise<unknown>;
let respond: Responder;
let request: jest.SpyInstance;

let queryClient: QueryClient;
function wrapper({ children }: { children: React.ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  // gcTime 무한 — 테스트가 중간에 실패해도 캐시 정리 타이머가 프로세스를 붙잡지 않게.
  queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  useUserSearchSupportStore.setState({ unsupported: false });
  mockLists.friends = [];
  mockLists.received = [];
  mockLists.sent = [];
  respond = () => Promise.resolve({ items: [], truncated: false });
  request = jest
    .spyOn(apiClient, 'request')
    .mockImplementation(((
      _path: string,
      options: { query: { q: string }; schema: { parse: (v: unknown) => unknown } },
    ) => respond(options.query.q).then((body) => options.schema.parse(body))) as never);
});

afterEach(() => {
  request.mockRestore();
  queryClient.clear();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

async function mount(input = '') {
  return renderHook(({ text }: { text: string }) => useUserSearch(text), {
    wrapper,
    initialProps: { text: input },
  });
}

/** 디바운스(250ms)가 지나도록 기다린다. */
async function pastDebounce() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 320));
  });
}

describe('useUserSearch · 묻기', () => {
  it('입력이 멈추면 정규화한 검색어로 한 번 묻는다 (@ · 대소문자 없음)', async () => {
    respond = () => Promise.resolve({ items: [raw('kim')], truncated: true });
    const hook = await mount();
    expect(hook.result.current.query).toBe('');
    expect(hook.result.current.loading).toBe(false);

    await hook.rerender({ text: '  @Kim ' });
    // 디바운스 구간 — 아직 안 물었지만 사용자 눈에는 로딩이다.
    expect(hook.result.current.query).toBe('kim');
    expect(hook.result.current.loading).toBe(true);
    expect(request).not.toHaveBeenCalled();

    await waitFor(() => expect(hook.result.current.results).toHaveLength(1));
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][0]).toBe('/users/search');
    expect(request.mock.calls[0][1]).toMatchObject({ query: { q: 'kim', limit: 20 } });
    expect(hook.result.current.truncated).toBe(true);
    expect(hook.result.current.loading).toBe(false);
    await hook.unmount();
  });

  it('빈 입력 · @ 만으로는 묻지 않는다', async () => {
    const hook = await mount('@');
    await pastDebounce();
    expect(request).not.toHaveBeenCalled();
    expect(hook.result.current.query).toBe('');
    expect(hook.result.current.results).toEqual([]);
    await hook.unmount();
  });
});

describe('useUserSearch · 옛 줄이 남지 않는다', () => {
  it('입력을 지우면 디바운스를 기다리지 않고 바로 목록이 사라진다', async () => {
    respond = () => Promise.resolve({ items: [raw('kim')] });
    const hook = await mount('kim');
    await waitFor(() => expect(hook.result.current.results).toHaveLength(1));

    await hook.rerender({ text: '' });
    expect(hook.result.current.results).toEqual([]);
    expect(hook.result.current.loading).toBe(false);
    expect(hook.result.current.truncated).toBe(false);
    await hook.unmount();
  });

  it('지운 뒤 전혀 다른 말을 치면 지우기 전 줄을 새 결과처럼 보여주지 않는다', async () => {
    const xResponse = deferred<unknown>();
    respond = (q) => (q === 'kim' ? Promise.resolve({ items: [raw('kim')] }) : xResponse.promise);
    const hook = await mount('kim');
    await waitFor(() => expect(hook.result.current.results).toHaveLength(1));

    await hook.rerender({ text: '' });
    await pastDebounce();
    await hook.rerender({ text: 'lee' });
    await pastDebounce();
    expect(request).toHaveBeenCalledTimes(2);
    expect(hook.result.current.results).toEqual([]);
    expect(hook.result.current.loading).toBe(true);

    await act(async () => {
      xResponse.resolve({ items: [raw('lee')] });
    });
    await waitFor(() => expect(hook.result.current.results.map((r) => r.user_id)).toEqual(['lee']));
    await hook.unmount();
  });

  it('입력을 통째로 바꾸면(kim → lee) 디바운스 동안에도 kim 의 줄을 보여주지 않는다', async () => {
    const leeResponse = deferred<unknown>();
    respond = (q) => (q === 'kim' ? Promise.resolve({ items: [raw('kim')] }) : leeResponse.promise);
    const hook = await mount('kim');
    await waitFor(() => expect(hook.result.current.results).toHaveLength(1));

    // 전체 선택 후 붙여넣기 — 지우는 단계 없이 바로 바뀐다. 아직 디바운스 구간이다.
    await hook.rerender({ text: 'lee' });
    expect(request).toHaveBeenCalledTimes(1);
    expect(hook.result.current.query).toBe('lee');
    expect(hook.result.current.results).toEqual([]);
    expect(hook.result.current.loading).toBe(true);
    expect(hook.result.current.truncated).toBe(false);

    // 묻는 동안에도 마찬가지다.
    await pastDebounce();
    expect(request).toHaveBeenCalledTimes(2);
    expect(hook.result.current.results).toEqual([]);
    expect(hook.result.current.loading).toBe(true);

    await act(async () => {
      leeResponse.resolve({ items: [raw('lee')] });
    });
    await waitFor(() => expect(hook.result.current.results.map((r) => r.user_id)).toEqual(['lee']));
    await hook.unmount();
  });

  it('직전 결과가 0개면(k) 다음 검색어(ki)를 묻는 동안 "결과 없음" 이 아니라 로딩이다', async () => {
    const kiResponse = deferred<unknown>();
    respond = (q) => (q === 'k' ? Promise.resolve({ items: [] }) : kiResponse.promise);
    const hook = await mount('k');
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(hook.result.current.loading).toBe(false));
    expect(hook.result.current.results).toEqual([]);

    await hook.rerender({ text: 'ki' });
    expect(hook.result.current.loading).toBe(true);
    await pastDebounce();
    expect(request).toHaveBeenCalledTimes(2);
    // 응답 전 — 빈 직전 결과를 두면 여기서 loading=false · 0개("결과 없음")였다.
    expect(hook.result.current.loading).toBe(true);
    expect(hook.result.current.isError).toBe(false);
    expect(hook.result.current.results).toEqual([]);

    await act(async () => {
      kiResponse.resolve({ items: [raw('kim')] });
    });
    await waitFor(() => expect(hook.result.current.results).toHaveLength(1));
    expect(hook.result.current.loading).toBe(false);
    await hook.unmount();
  });

  it('한 글자 더 칠 때는 새 결과가 올 때까지 직전 줄을 둔다 (글자마다 깜빡이지 않게)', async () => {
    const next = deferred<unknown>();
    respond = (q) => (q === 'kim' ? Promise.resolve({ items: [raw('kim')] }) : next.promise);
    const hook = await mount('kim');
    await waitFor(() => expect(hook.result.current.results).toHaveLength(1));

    await hook.rerender({ text: 'kimc' });
    await pastDebounce();
    expect(request).toHaveBeenCalledTimes(2);
    expect(hook.result.current.results.map((r) => r.user_id)).toEqual(['kim']);

    await act(async () => {
      next.resolve({ items: [] });
    });
    await waitFor(() => expect(hook.result.current.results).toEqual([]));
    await hook.unmount();
  });
});

describe('useUserSearch · 옛 서버(404) · 속도 제한(429)', () => {
  it('404 면 목록을 접고, 이 실행 동안은 다시 묻지 않는다', async () => {
    respond = () => Promise.reject(new ApiRequestError(404, 'Not Found'));
    const hook = await mount('kim');
    await waitFor(() => expect(hook.result.current.unsupported).toBe(true));
    expect(hook.result.current.isError).toBe(false);
    expect(hook.result.current.results).toEqual([]);
    expect(useUserSearchSupportStore.getState().unsupported).toBe(true);

    await hook.rerender({ text: 'other' });
    await pastDebounce();
    expect(request).toHaveBeenCalledTimes(1);
    await hook.unmount();

    // 화면을 다시 열어도 묻지 않는다.
    const again = await mount('lee');
    await pastDebounce();
    expect(again.result.current.unsupported).toBe(true);
    expect(request).toHaveBeenCalledTimes(1);
    await again.unmount();
  });

  it('429 는 오류가 아니라 rateLimited 이고, 다시 시도하면 다시 묻는다', async () => {
    respond = () => Promise.reject(new ApiRequestError(429, 'too many searches'));
    const hook = await mount('kim');
    await waitFor(() => expect(hook.result.current.rateLimited).toBe(true));
    expect(hook.result.current.isError).toBe(false);
    expect(hook.result.current.unsupported).toBe(false);

    respond = () => Promise.resolve({ items: [raw('kim')] });
    await act(async () => {
      hook.result.current.retry();
    });
    await waitFor(() => expect(hook.result.current.results).toHaveLength(1));
    expect(hook.result.current.rateLimited).toBe(false);
    expect(request).toHaveBeenCalledTimes(2);
    await hook.unmount();
  });

  it('429 뒤 창(10초)이 지나면 누르지 않아도 한 번 저절로 다시 묻는다', async () => {
    jest.useFakeTimers();
    try {
      respond = () => Promise.reject(new ApiRequestError(429, 'too many searches'));
      const hook = await mount('kim');
      await act(async () => {
        jest.advanceTimersByTime(300);
      });
      await waitFor(() => expect(hook.result.current.rateLimited).toBe(true));
      expect(request).toHaveBeenCalledTimes(1);

      // 창 안에서는 다시 묻지 않는다 — 물어봐야 또 429 다.
      await act(async () => {
        jest.advanceTimersByTime(USER_SEARCH_RATE_LIMIT_RETRY_MS - 1000);
      });
      expect(request).toHaveBeenCalledTimes(1);

      respond = () => Promise.resolve({ items: [raw('kim')] });
      await act(async () => {
        jest.advanceTimersByTime(1000);
      });
      await waitFor(() => expect(hook.result.current.results).toHaveLength(1));
      expect(request).toHaveBeenCalledTimes(2);
      expect(hook.result.current.rateLimited).toBe(false);
      await hook.unmount();
    } finally {
      jest.useRealTimers();
    }
  });

  it('그 밖의 실패는 isError 다', async () => {
    respond = () => Promise.reject(new ApiRequestError(500, 'boom'));
    const hook = await mount('kim');
    await waitFor(() => expect(hook.result.current.isError).toBe(true));
    expect(hook.result.current.rateLimited).toBe(false);
    expect(hook.result.current.unsupported).toBe(false);
    await hook.unmount();
  });
});

describe('useUserSearch · 관계', () => {
  it('이 기기의 목록이 먼저고, 목록이 모르는 사람은 서버 값을 쓴다', async () => {
    mockLists.friends = [
      {
        user_id: 'pal',
        username: 'pal',
        handle: 'pal',
        nickname: 'Pal',
        profile_image_url: null,
        is_favorite: false,
        is_online: true,
      },
    ];
    respond = () =>
      Promise.resolve({
        items: [
          // 서버는 none 이라고 했지만(검색 뒤 수락됨) 이 기기의 친구 목록에 있다.
          raw('pal', { relation: 'none' }),
          raw('stranger', { relation: 'none' }),
        ],
      });
    const hook = await mount('pa');
    await waitFor(() => expect(hook.result.current.results).toHaveLength(2));
    expect(hook.result.current.results.map((r) => [r.user_id, r.relation])).toEqual([
      ['pal', 'friend'],
      ['stranger', 'none'],
    ]);
    await hook.unmount();
  });

  it('요청 목록을 아직 못 받았으면 서버 관계를 그대로 쓴다', async () => {
    mockLists.friends = [];
    mockLists.sent = undefined;
    mockLists.received = undefined;
    respond = () => Promise.resolve({ items: [raw('req', { relation: 'requested' })] });
    const hook = await mount('req');
    await waitFor(() => expect(hook.result.current.results).toHaveLength(1));
    expect(hook.result.current.results[0]?.relation).toBe('requested');
    await hook.unmount();
  });
});
