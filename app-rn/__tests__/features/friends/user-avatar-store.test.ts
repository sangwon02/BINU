/**
 * 앱 공용 프로필 사진 저장소 — 친구가 아니어도 사진을 찾는다.
 */

import { AppState } from 'react-native';

const mockRequest = jest.fn();
jest.mock('@/api/client', () => ({
  apiClient: { request: (...args: unknown[]) => mockRequest(...args) },
}));

import {
  awaitNickname,
  knownHandle,
  knownNickname,
  useUserAvatarStore,
} from '@/features/friends/user-avatar-store';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  mockRequest.mockReset();
  useUserAvatarStore.setState({ known: {} });
});

it('모르는 사람은 서버에 한 번만 묻고, 받은 주소를 기억한다', async () => {
  mockRequest.mockResolvedValue({ username: 'stranger', profile_image_url: '/static/s.jpg' });
  const { request } = useUserAvatarStore.getState();
  request('stranger');
  request('stranger'); // 같은 사람 동시 요청은 하나로
  await flush();
  expect(mockRequest).toHaveBeenCalledTimes(1);
  expect(mockRequest.mock.calls[0]?.[0]).toBe('/friends/stranger');
  expect(useUserAvatarStore.getState().known.stranger?.url).toBe('/static/s.jpg');
  request('stranger'); // 받아 둔 동안은 다시 묻지 않는다
  await flush();
  expect(mockRequest).toHaveBeenCalledTimes(1);
});

it('실패하면 이니셜로 두고 곧바로 다시 묻지 않는다', async () => {
  mockRequest.mockRejectedValue(new Error('404'));
  const { request } = useUserAvatarStore.getState();
  request('ghost');
  await flush();
  expect(useUserAvatarStore.getState().known.ghost?.url).toBeNull();
  request('ghost');
  await flush();
  expect(mockRequest).toHaveBeenCalledTimes(1);
});

it('닉네임처럼 username 모양이 아니면 서버를 두드리지 않는다', () => {
  useUserAvatarStore.getState().request('홍 길동');
  expect(mockRequest).not.toHaveBeenCalled();
});

it('다른 응답이 실어 온 주소를 넣어 두면 묻지 않고 쓴다', async () => {
  useUserAvatarStore
    .getState()
    .remember([{ username: 'member', profile_image_url: '/static/m.jpg' }]);
  useUserAvatarStore.getState().request('member');
  await flush();
  expect(mockRequest).not.toHaveBeenCalled();
  expect(useUserAvatarStore.getState().known.member?.url).toBe('/static/m.jpg');
});

/**
 * 닉네임 · @고유번호도 남긴다 (2026-10-27) — 단톡방에서 친구가 아닌 멤버(특히 나간 사람)의
 * 옛 메시지가 내부 아이디로 보이던 것. `useRoomDisplayName` 의 마지막 폴백이 이 값이다.
 */
describe('닉네임 · 고유번호', () => {
  it('프로필 조회가 실어 온 닉네임 · 고유번호를 함께 남긴다', async () => {
    mockRequest.mockResolvedValue({
      user_id: 'uabcdefgh1234',
      username: 'uabcdefgh1234',
      handle: 'carol_01',
      nickname: '캐롤',
      profile_image_url: '/static/c.jpg',
    });
    useUserAvatarStore.getState().request('uabcdefgh1234');
    await flush();
    expect(knownNickname('uabcdefgh1234')).toBe('캐롤');
    expect(knownHandle('uabcdefgh1234')).toBe('carol_01');
    expect(useUserAvatarStore.getState().known.uabcdefgh1234?.url).toBe('/static/c.jpg');
  });

  it('다시 받다가 실패해도 이미 아는 닉네임은 남는다', async () => {
    useUserAvatarStore.setState({
      known: {
        uleft0000001a: { url: '/static/l.jpg', nickname: '떠난이', handle: 'left', expiresAt: 0 },
      },
    });
    mockRequest.mockRejectedValue(new Error('network'));
    useUserAvatarStore.getState().request('uleft0000001a');
    await flush();
    const entry = useUserAvatarStore.getState().known.uleft0000001a;
    expect(mockRequest).toHaveBeenCalledTimes(1);
    expect(entry?.nickname).toBe('떠난이');
    expect(entry?.handle).toBe('left');
    expect(entry?.url).toBe('/static/l.jpg');
    expect(knownNickname('uleft0000001a')).toBe('떠난이');
  });

  it('사진 주소만 실어 온 remember 는 닉네임을 지우지 않는다', () => {
    const { remember } = useUserAvatarStore.getState();
    remember([{ username: 'member', nickname: '멤버', handle: 'mem', profile_image_url: null }]);
    remember([{ username: 'member', profile_image_url: '/static/new.jpg' }]);
    const entry = useUserAvatarStore.getState().known.member;
    expect(entry?.url).toBe('/static/new.jpg');
    expect(entry?.nickname).toBe('멤버');
    expect(entry?.handle).toBe('mem');
  });

  it('사진이 같아도 닉네임이 바뀌면 반영한다', () => {
    const { remember } = useUserAvatarStore.getState();
    remember([{ username: 'member', nickname: '옛닉', profile_image_url: '/static/m.jpg' }]);
    const before = useUserAvatarStore.getState().known;
    remember([{ username: 'member', nickname: '새닉', profile_image_url: '/static/m.jpg' }]);
    expect(useUserAvatarStore.getState().known).not.toBe(before);
    expect(knownNickname('member')).toBe('새닉');
  });

  it('고유번호만 바뀌어도 반영하고, 아무것도 안 바뀌면 다시 그리지 않는다', () => {
    const { remember } = useUserAvatarStore.getState();
    remember([{ username: 'member', nickname: '멤버', handle: 'old', profile_image_url: null }]);
    remember([{ username: 'member', nickname: '멤버', handle: 'new', profile_image_url: null }]);
    expect(knownHandle('member')).toBe('new');
    const before = useUserAvatarStore.getState().known;
    remember([{ username: 'member', nickname: '멤버', handle: 'new', profile_image_url: null }]);
    expect(useUserAvatarStore.getState().known).toBe(before);
  });

  /**
   * 서버는 그 username 이 없으면 @고유번호로도 찾는다(`get_friend_profile`). 다른 사람이 걸린
   * 응답의 이름을 요청한 키에 넣으면 엉뚱한 이름이 붙는다 — 사진은 예전처럼 넣는다.
   */
  it('응답의 username 이 다르면 그 키의 닉네임으로 넣지 않는다', async () => {
    mockRequest.mockResolvedValue({
      user_id: 'uother0000001',
      username: 'uother0000001',
      handle: 'somehandle',
      nickname: '다른사람',
      profile_image_url: '/static/o.jpg',
    });
    useUserAvatarStore.getState().request('somehandle');
    await flush();
    expect(knownNickname('somehandle')).toBeNull();
    expect(knownHandle('somehandle')).toBeNull();
    expect(useUserAvatarStore.getState().known.somehandle?.url).toBe('/static/o.jpg');
  });

  it('모르는 사람은 null', () => {
    expect(knownNickname('nobody')).toBeNull();
    expect(knownHandle('nobody')).toBeNull();
  });
});

describe('reset (로그아웃 · 계정 전환)', () => {
  it('모아 둔 것을 비우고, 그 전에 보낸 요청의 답은 버린다', async () => {
    useUserAvatarStore
      .getState()
      .remember([{ username: 'member', nickname: '멤버', profile_image_url: '/static/m.jpg' }]);
    let resolveLate: (value: unknown) => void = () => undefined;
    mockRequest.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveLate = resolve;
      }),
    );
    useUserAvatarStore.getState().request('ulate00000001');

    useUserAvatarStore.getState().reset();
    expect(useUserAvatarStore.getState().known).toEqual({});

    resolveLate({ user_id: 'ulate00000001', username: 'ulate00000001', nickname: '늦은답' });
    await flush();
    expect(knownNickname('ulate00000001')).toBeNull();

    // 다음 세션은 같은 사람을 곧바로 다시 물을 수 있다(이전 요청의 inflight 가 남지 않는다).
    mockRequest.mockResolvedValue({
      user_id: 'ulate00000001',
      username: 'ulate00000001',
      nickname: '새세션',
    });
    useUserAvatarStore.getState().request('ulate00000001');
    await flush();
    expect(mockRequest).toHaveBeenCalledTimes(2);
    expect(knownNickname('ulate00000001')).toBe('새세션');
  });
});

describe('awaitNickname — 알림 줄이 이름을 잠깐 기다린다 (2026-10-27)', () => {
  it('이미 알면 바로 돌려주고 서버에 묻지 않는다', async () => {
    useUserAvatarStore.getState().remember([{ username: 'u111111111111', nickname: '유나' }]);
    await expect(awaitNickname('u111111111111', 1000)).resolves.toBe('유나');
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it('모르면 프로필을 묻고, 오는 대로 그 이름을 돌려준다', async () => {
    mockRequest.mockResolvedValue({
      username: 'u222222222222',
      nickname: '민지',
      handle: 'minji',
      profile_image_url: null,
    });
    await expect(awaitNickname('u222222222222', 1000)).resolves.toBe('민지');
    expect(mockRequest.mock.calls[0]?.[0]).toBe('/friends/u222222222222');
  });

  it('제때 못 받으면 null — 알림은 아이디로라도 바로 띄운다', async () => {
    mockRequest.mockReturnValue(new Promise(() => {}));
    await expect(awaitNickname('u333333333333', 20)).resolves.toBeNull();
  });

  it('기다리는 사이 앱이 뒤로 가면 그 자리에서 끝낸다 — 안드로이드는 뒤에서 타이머가 멈춘다', async () => {
    const listeners: ((next: string) => void)[] = [];
    const remove = jest.fn();
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
      listeners.push(listener as (next: string) => void);
      return { remove } as ReturnType<typeof AppState.addEventListener>;
    });
    const emit = (next: string) => listeners.forEach((l) => l(next));
    mockRequest.mockReturnValue(new Promise(() => {}));
    const waiting = awaitNickname('u999999999999', 60_000);
    emit('inactive'); // 아이폰 제어 센터 — 끊지 않는다.
    emit('background');
    await expect(waiting).resolves.toBeNull();
    expect(remove).toHaveBeenCalled();
  });
});
