/**
 * `useAddFriendTarget` 의 확인 창 본문 값(`preview.needsApproval`, 2026-10-29).
 *
 * 지키는 것: 조회 중(`'loading'`)과 조회가 끝났는데 모름(`null` — 옛 서버 · 404 · 오류)을 가른다.
 * 아이디 검색 결과에 입력한 사람이 있으면 조회를 기다리지 않고 그 줄의 `is_private` · 관계로 바로
 * 정한다. 조회 결과가 오면(새 서버) 그 값이 먼저다.
 *
 * ⚠️ 이 저장소의 RNTL 은 render/act 가 비동기다(await 필수).
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import React from 'react';

import { ApiRequestError, apiClient } from '@/api/client';
import type { FriendRelation } from '@/features/friends/friend-relation';
import {
  knownNeedsApproval,
  useAddFriendTarget,
  type AddFriendKnownPerson,
} from '@/features/friends/use-add-friend-target';

/** 서버 프로필 응답. `isPrivate` 가 undefined 면 옛 서버(칸 없음)다. */
function profile(isPrivate?: boolean, followsMe?: boolean) {
  return {
    user_id: 'u_kim',
    username: 'u_kim',
    handle: 'kim',
    nickname: '김비누',
    ...(isPrivate !== undefined && { is_private: isPrivate }),
    ...(followsMe !== undefined && { follows_me: followsMe }),
  };
}

/** 아이디 검색 결과 줄(`UserSearchRow`) 중 이 훅이 보는 칸. */
function person(over: Partial<AddFriendKnownPerson> = {}): AddFriendKnownPerson {
  return { username: 'u_kim', handle: 'kim', is_private: true, relation: 'none', ...over };
}

/** 끝나지 않는 조회 — "조회 중" 을 붙잡아 둔다. */
const NEVER = () => new Promise<unknown>(() => {});

let respond: () => Promise<unknown>;
let request: jest.SpyInstance;
let queryClient: QueryClient;
function wrapper({ children }: { children: React.ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  respond = () => Promise.resolve(profile(true, false));
  request = jest
    .spyOn(apiClient, 'request')
    .mockImplementation(((_path: string, options: { schema: { parse: (v: unknown) => unknown } }) =>
      respond().then((body) => options.schema.parse(body))) as never);
});

afterEach(() => {
  request.mockRestore();
  queryClient.clear();
});

interface Props {
  input: string;
  enabled: boolean;
  known?: readonly AddFriendKnownPerson[];
}

async function renderTarget(initialProps: Props) {
  return renderHook(
    ({ input, enabled, known }: Props) => useAddFriendTarget(input, enabled, known),
    {
      wrapper,
      initialProps,
    },
  );
}

/** 마지막 조회가 끝날 때까지 기다린다(성공이든 실패든). */
async function settled(key: string) {
  await waitFor(() => {
    const status = queryClient.getQueryState(['friends', 'profile', key])?.status;
    expect(status === 'success' || status === 'error').toBe(true);
  });
}

describe('useAddFriendTarget — 조회 중 · 모름 구분', () => {
  it('확인 창이 열리기 전(조회 꺼짐)에는 묻지 않고 null 이다', async () => {
    const { result } = await renderTarget({ input: 'kim', enabled: false });
    expect(result.current.preview.needsApproval).toBeNull();
    expect(request).not.toHaveBeenCalled();
  });

  it('조회 중에는 loading — 예전 문구(null)가 아니다', async () => {
    respond = NEVER;
    const { result } = await renderTarget({ input: 'kim', enabled: true });
    // 창이 열린 첫 렌더부터다 — 한 프레임이라도 예전 문구가 스치면 안 된다.
    expect(result.current.preview.needsApproval).toBe('loading');
    await waitFor(() => expect(request).toHaveBeenCalled());
    expect(result.current.preview.needsApproval).toBe('loading');
  });

  it('꺼져 있다가 창이 열린 바로 그 렌더부터 loading 이다', async () => {
    respond = NEVER;
    const view = await renderTarget({ input: 'kim', enabled: false });
    expect(view.result.current.preview.needsApproval).toBeNull();
    await view.rerender({ input: 'kim', enabled: true });
    expect(view.result.current.preview.needsApproval).toBe('loading');
  });

  it('조회 결과로 갈린다 — 비공개는 요청(true), 공개는 바로 추가(false), 나를 추가한 비공개도 바로 추가', async () => {
    const priv = await renderTarget({ input: '@kim', enabled: true });
    await waitFor(() => expect(priv.result.current.preview.needsApproval).toBe(true));
    await priv.unmount();

    queryClient.clear();
    respond = () => Promise.resolve(profile(false, false));
    const pub = await renderTarget({ input: 'kim', enabled: true });
    await waitFor(() => expect(pub.result.current.preview.needsApproval).toBe(false));
    await pub.unmount();

    queryClient.clear();
    respond = () => Promise.resolve(profile(true, true));
    const follower = await renderTarget({ input: 'kim', enabled: true });
    await waitFor(() => expect(follower.result.current.preview.needsApproval).toBe(false));
  });

  it('조회가 끝났는데 is_private 가 없으면(옛 서버) null — 예전 문구', async () => {
    respond = () => Promise.resolve(profile(undefined));
    const { result } = await renderTarget({ input: 'kim', enabled: true });
    await settled('kim');
    expect(result.current.preview.needsApproval).toBeNull();
    // 카드는 그대로 찬다.
    expect(result.current.preview.name).toBe('김비누');
  });

  it('조회 실패(404 · 오류)도 끝난 것이다 — null', async () => {
    respond = () => Promise.reject(new ApiRequestError(404, 'Friend not found'));
    const { result } = await renderTarget({ input: 'kim', enabled: true });
    await settled('kim');
    expect(result.current.preview.needsApproval).toBeNull();
  });

  it('지난번 실패한 조회를 창을 다시 열어 받는 동안에도 loading 이다', async () => {
    respond = () => Promise.reject(new Error('network'));
    const view = await renderTarget({ input: 'kim', enabled: true });
    await settled('kim');
    expect(view.result.current.preview.needsApproval).toBeNull();

    // 창을 닫았다가 다시 연다 — 이번 조회는 끝나지 않는다.
    await view.rerender({ input: 'kim', enabled: false });
    respond = NEVER;
    await view.rerender({ input: 'kim', enabled: true });
    expect(view.result.current.preview.needsApproval).toBe('loading');
  });
});

describe('useAddFriendTarget — 검색 결과로 바로 정하기', () => {
  it('입력한 사람이 검색 결과에 있으면 조회를 기다리지 않는다', async () => {
    respond = NEVER;
    const priv = await renderTarget({ input: 'kim', enabled: true, known: [person()] });
    expect(priv.result.current.preview.needsApproval).toBe(true);
    await priv.unmount();

    const pub = await renderTarget({
      input: 'kim',
      enabled: true,
      known: [person({ is_private: false })],
    });
    expect(pub.result.current.preview.needsApproval).toBe(false);
  });

  it('조회 결과가 오면 그 값이 먼저다(창이 열린 순간의 값이라 더 새것)', async () => {
    // 응답을 손으로 풀어 "조회 전 — 검색 결과 값" 과 "조회 후 — 조회 값" 을 차례로 본다.
    let release: (body: unknown) => void = () => {};
    respond = () =>
      new Promise((resolve) => {
        release = resolve;
      });
    const { result } = await renderTarget({ input: 'kim', enabled: true, known: [person()] });
    expect(result.current.preview.needsApproval).toBe(true);
    await waitFor(() => expect(request).toHaveBeenCalled());
    await act(async () => {
      release(profile(false, false));
    });
    await waitFor(() => expect(result.current.preview.needsApproval).toBe(false));
  });

  it('조회가 끝났는데 모르면(실패) 검색 결과 값을 그대로 쓴다', async () => {
    respond = () => Promise.reject(new ApiRequestError(404, 'Friend not found'));
    const { result } = await renderTarget({ input: 'kim', enabled: true, known: [person()] });
    await settled('kim');
    expect(result.current.preview.needsApproval).toBe(true);
  });

  it('검색 결과로 못 정하면(없음 · 옛 서버 줄) 조회를 기다린다 — loading', async () => {
    respond = NEVER;
    const other = await renderTarget({
      input: 'kim',
      enabled: true,
      known: [person({ username: 'u_lee', handle: 'lee' })],
    });
    expect(other.result.current.preview.needsApproval).toBe('loading');
    await other.unmount();

    const legacy = await renderTarget({
      input: 'kim',
      enabled: true,
      known: [person({ is_private: undefined })],
    });
    expect(legacy.result.current.preview.needsApproval).toBe('loading');
  });
});

describe('knownNeedsApproval — 검색 결과 줄의 규칙', () => {
  it('handle · username 어느 쪽이든 대소문자 없이 맞춘다(서버 create_friend_request 와 같다)', () => {
    expect(knownNeedsApproval('KIM', [person()])).toBe(true);
    expect(knownNeedsApproval('U_Kim', [person()])).toBe(true);
    expect(knownNeedsApproval('ki', [person()])).toBeNull();
    expect(knownNeedsApproval('', [person()])).toBeNull();
    expect(knownNeedsApproval('kim', undefined)).toBeNull();
  });

  it('나를 이미 추가한 관계(친구 · 받은 요청 · 나를 추가함)면 비공개여도 바로 친구 — false', () => {
    const followsMe: FriendRelation[] = ['friend', 'incoming', 'follower'];
    for (const relation of followsMe) {
      expect(knownNeedsApproval('kim', [person({ relation })])).toBe(false);
    }
    const notYet: FriendRelation[] = ['none', 'requested', 'following'];
    for (const relation of notYet) {
      expect(knownNeedsApproval('kim', [person({ relation })])).toBe(true);
      expect(knownNeedsApproval('kim', [person({ relation, is_private: false })])).toBe(false);
    }
  });

  it('관계를 모르면(목록 전 · 나 · 차단) 정하지 않는다', () => {
    const undecided: FriendRelation[] = ['unknown', 'self', 'blocked'];
    for (const relation of undecided) {
      expect(knownNeedsApproval('kim', [person({ relation })])).toBeNull();
    }
  });

  it('두 사람에 맞으면(한 사람의 username 이 다른 사람의 handle) 정하지 않는다', () => {
    const known = [
      person({ username: 'kim', handle: 'kim_real', is_private: false }),
      person({ username: 'u_other', handle: 'kim', is_private: true }),
    ];
    expect(knownNeedsApproval('kim', known)).toBeNull();
  });
});
