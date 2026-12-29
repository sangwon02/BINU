/**
 * `useSetPrivacy` — 비공개 계정 스위치 (2026-10-27).
 *
 * 스위치가 손가락을 바로 따라가도록 `/me` 캐시를 먼저 바꾸고(낙관적), 실패하면 되돌린다. 끝나면
 * `/me` 와 받은 요청 목록을 다시 받는다(공개 ↔ 비공개가 받은 줄의 승인 대기 여부를 바꾼다).
 */
import { act, renderHook, waitFor } from '@testing-library/react-native';

import { profileKeys } from '@/api/hooks/profile-keys';
import { useSetPrivacy } from '@/api/hooks/useProfile';
import type { FriendRequest } from '@/api/schemas/friends';
import type { MeResponse } from '@/api/schemas/profile';
import { useNewFollowerSeenStore } from '@/features/friends/new-follower-seen';
import { hasRowMark } from '@/features/friends/request-row-marks';
import { useAuthStore } from '@/store/auth-store';

import { createQueryWrapper, createTestQueryClient, errJson, okJson } from './test-query-client';

const ME: MeResponse = { username: 'u_me', nickname: 'Me', bio: '', is_private: false };

describe('useSetPrivacy', () => {
  it('PATCH /me/privacy {is_private} — /me 캐시를 먼저 바꾸고, 끝나면 /me · 받은 요청을 다시 받는다', async () => {
    const fetchMock = jest.fn().mockResolvedValue(okJson({ is_private: true }));
    global.fetch = fetchMock as unknown as typeof fetch;
    const client = createTestQueryClient();
    client.setQueryData(profileKeys.me(), ME);
    const invalidate = jest.spyOn(client, 'invalidateQueries');

    const { result } = await renderHook(() => useSetPrivacy(), {
      wrapper: createQueryWrapper(client),
    });
    await act(async () => {
      await result.current.mutateAsync(true);
    });

    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain('/me/privacy');
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(init.body)).toEqual({ is_private: true });
    expect(client.getQueryData<MeResponse>(profileKeys.me())?.is_private).toBe(true);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: profileKeys.me() });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['friends', 'requests'] });
  });

  it('실패하면 /me 캐시를 원래 값으로 되돌린다', async () => {
    global.fetch = jest.fn().mockResolvedValue(errJson(500, 'boom')) as unknown as typeof fetch;
    const client = createTestQueryClient();
    client.setQueryData(profileKeys.me(), ME);
    // 실패 뒤 다시 받기(invalidate)가 캐시를 바꾸지 않게 막아 둔다 — 되돌림만 본다.
    jest.spyOn(client, 'invalidateQueries').mockResolvedValue(undefined);

    const { result } = await renderHook(() => useSetPrivacy(), {
      wrapper: createQueryWrapper(client),
    });
    await act(async () => {
      await result.current.mutateAsync(true).catch(() => undefined);
    });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(client.getQueryData<MeResponse>(profileKeys.me())?.is_private).toBe(false);
  });
});

/**
 * 비공개로 켜면 그때 있던 "나를 추가한 사람" 이 전부 승인 대기로 다시 온다 — 새 요청이 아니다.
 * 켜기 **직전** 받은 목록에서 그 사람들을 "이미 본 사람" 으로 적어, Contact Request 모달이 한 사람씩
 * 줄줄이 뜨거나 친구 탭 배지가 그 수만큼 튀지 않게 한다. 받은 요청 화면에는 그대로 남는다.
 */
describe('useSetPrivacy · 비공개로 켤 때 있던 나를 추가한 사람', () => {
  function received(
    username: string,
    state: 'pending' | 'following',
    createdAt = '2026-10-01T00:00:00.000000+00:00',
  ): FriendRequest {
    return {
      request_id: `follow-${username}-me`,
      username,
      nickname: username,
      status: 'pending',
      created_at: createdAt,
      follow_state: state,
    };
  }

  let account = 0;
  let me = '';
  beforeEach(() => {
    account += 1;
    me = `u_priv_${account}`;
    useAuthStore.setState({ username: me });
    useNewFollowerSeenStore.getState().reset();
  });

  async function toggle(isPrivate: boolean, response: unknown) {
    global.fetch = jest.fn().mockResolvedValue(response) as unknown as typeof fetch;
    const client = createTestQueryClient();
    client.setQueryData(profileKeys.me(), ME);
    client.setQueryData<FriendRequest[]>(
      ['friends', 'requests'],
      [received('b', 'following'), received('c', 'following'), received('a', 'pending')],
    );
    // 끝난 뒤 다시 받기가 캐시를 바꾸지 않게 막아 둔다 — 켜기 직전 목록만 본다.
    jest.spyOn(client, 'invalidateQueries').mockResolvedValue(undefined);
    const { result } = await renderHook(() => useSetPrivacy(), {
      wrapper: createQueryWrapper(client),
    });
    await act(async () => {
      await result.current.mutateAsync(isPrivate).catch(() => undefined);
    });
  }

  it('켜면 그때의 나를 추가한 사람만 본 사람으로 적는다 — 이미 승인 대기였던 요청은 아니다', async () => {
    await toggle(true, okJson({ is_private: true }));
    const seen = useNewFollowerSeenStore.getState().seen;
    expect(useNewFollowerSeenStore.getState().account).toBe(me);
    // 서버가 바꾼 뒤 다시 받은 목록에는 같은 줄이 승인 대기로 온다 — 그 줄은 이미 본 사람이다.
    expect(hasRowMark(seen, received('b', 'pending'))).toBe(true);
    expect(hasRowMark(seen, received('c', 'pending'))).toBe(true);
    expect(hasRowMark(seen, received('a', 'pending'))).toBe(false);
  });

  it('적는 것은 그 줄이다 — 그 사람이 나중에 다시 보낸 요청(같은 id · 새 줄)은 아니다', async () => {
    await toggle(true, okJson({ is_private: true }));
    const seen = useNewFollowerSeenStore.getState().seen;
    expect(hasRowMark(seen, received('b', 'pending', '2026-10-27T12:00:00.000000+00:00'))).toBe(
      false,
    );
  });

  it('끄면 적지 않는다', async () => {
    await toggle(false, okJson({ is_private: false }));
    expect(useNewFollowerSeenStore.getState().seen.entries).toHaveLength(0);
  });

  it('실패하면 적지 않는다 — 여전히 공개라 그 사람들은 나를 추가한 사람 그대로다', async () => {
    await toggle(true, errJson(500, 'boom'));
    expect(useNewFollowerSeenStore.getState().seen.entries).toHaveLength(0);
  });
});
