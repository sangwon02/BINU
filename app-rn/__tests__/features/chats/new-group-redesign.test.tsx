/**
 * 단톡방 만들기(new-group) · 2026-08 리디자인 회귀 방어.
 *
 * 진입 직전 화면(채팅 목록)은 리디자인이 끝났는데 이 화면만 레거시 팔레트
 * (`palette.binuLime` #D6FE51)와 글리프(`‹` `✕` `✓` 🔒)를 쓰고 있어, '새 대화 →
 * 단톡방 만들기' 한 흐름 안에서 라임 두 종과 이모지/SVG 아이콘이 섞였다.
 * 여기서 지키는 것:
 *
 *  1. **글리프·이모지가 아니라 UiIcon** — chevronLeft·x·check·lock. 눈으로만
 *     보이는 회귀라 타입체크로는 못 잡는다.
 *  2. **레거시 라임(#D6FE51)이 트리 어디에도 없을 것** — 체크박스 채움이 다시
 *     `palette.binuLime` 으로 돌아가면 색 값 스캔에서 잡힌다.
 *  3. **기능 배선 유지** — 뒤로가기·친구 선택 토글·만들기 활성화 조건이 비주얼
 *     교체 과정에서 끊기지 않았을 것.
 *
 * ⚠️ 이 화면은 `useFriends`/`useCreateGroup`(TanStack Query)을 읽는다. 이 레포의
 * 테스트 스위트는 `QueryClientProvider` 를 일부러 안 씌우므로 mock 없이는 렌더에서
 * 죽는다. RNTL v14 의 `render`/`fireEvent` 는 async — `await` 필수.
 */

import { act, fireEvent, render } from '@testing-library/react-native';
import React from 'react';
import { Dimensions, Keyboard, Platform, StyleSheet } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';

import NewGroupRoute from '@/app/(app)/new-group';
import type { FriendSummary } from '@/api/schemas/friends';
import { useLanguageStore } from '@/features/i18n/language-store';
import { useAuthStore } from '@/store/auth-store';
import { useCryptoStore } from '@/store/crypto-store';
import { redesignColors } from '@/theme/redesign';

/** 레거시 팔레트 라임. 리디자인 화면 트리에 이 값이 다시 나타나면 회귀다. */
const LEGACY_LIME = '#D6FE51';

const mockParams: { current: { secret?: string; members?: string; title?: string } } = {
  current: {},
};
const mockRouter = {
  back: jest.fn(),
  replace: jest.fn(),
  push: jest.fn(),
  dismissAll: jest.fn(),
  canDismiss: jest.fn(() => true),
};
const mockMutate = jest.fn();

// factory 는 import 시점에 실행되므로 위 const 를 바로 참조하면 TDZ 에 걸린다 —
// 전부 호출 시점으로 미룬다.
jest.mock('expo-router', () => ({
  router: {
    back: (...a: unknown[]) => mockRouter.back(...a),
    replace: (...a: unknown[]) => mockRouter.replace(...a),
    push: (...a: unknown[]) => mockRouter.push(...a),
    dismissAll: (...a: unknown[]) => mockRouter.dismissAll(...a),
    canDismiss: () => mockRouter.canDismiss(),
  },
  useLocalSearchParams: () => mockParams.current,
}));

jest.mock('@/api/hooks/useFriends', () => ({
  useFriends: () => ({ data: mockFriendList }),
  useSentFriendRequests: () => ({ data: mockSent.current }),
}));
// 내가 보낸 줄 — `following` 이면 한쪽으로 추가한 사람이다.
const mockSent: { current: unknown[] | undefined } = { current: [] };
// 서버가 아는 기능(`GET /me` 의 `features`) — 칸이 없으면 옛 서버다.
const mockFeatures: { current: string[] | undefined } = { current: undefined };
const mockMeLoaded: { current: boolean } = { current: true };
jest.mock('@/api/hooks/useProfile', () => ({
  useMe: () => ({
    data: mockMeLoaded.current ? { features: mockFeatures.current } : undefined,
  }),
}));

jest.mock('@/api/hooks/useGroups', () => ({
  useCreateGroup: () => ({ mutate: mockMutate, isPending: false, isError: false }),
}));

// 만들기 경로의 크립토/스토리지 부속 — import 시점 네이티브 의존을 끊는다.
jest.mock('@/features/chats/group-master-key-store', () => ({
  saveGroupMasterKey: jest.fn(async () => {}),
}));
jest.mock('@/features/chats/normal-group-lifecycle-client', () => ({
  createNormalGroup: jest.fn(async () => {}),
}));
jest.mock('@/crypto/group/group-identity', () => ({
  generateGroupIdentity: jest.fn(() => ({
    groupId: 'g_test',
    masterKey: new Uint8Array(32),
  })),
}));
jest.mock('@/features/chats/normal-message-api', () => ({
  fetchIdentityPub: jest.fn(async () => new Uint8Array(32)),
}));

const mockFriendList: FriendSummary[] = [
  {
    user_id: 'u_bob',
    username: 'bob',
    handle: null,
    nickname: '밥',
    profile_image_url: null,
    is_favorite: false,
    is_online: false,
  },
];

beforeEach(() => {
  mockParams.current = {};
  mockSent.current = [];
  mockFeatures.current = undefined;
  mockRouter.back.mockClear();
  mockRouter.replace.mockClear();
  mockRouter.push.mockClear();
  mockRouter.dismissAll.mockClear();
  mockMutate.mockClear();
});

/** JSON 트리 전체에서 style 색 값을 모은다 — 레거시 라임 잔존 스캔용. */
function collectStyleColors(node: unknown, out: unknown[] = []): unknown[] {
  if (Array.isArray(node)) {
    node.forEach((child) => collectStyleColors(child, out));
    return out;
  }
  if (!node || typeof node !== 'object') return out;
  const typed = node as { props?: { style?: unknown }; children?: unknown };
  if (typed.props?.style !== undefined) {
    const flat = StyleSheet.flatten(typed.props.style as never) as Record<string, unknown> | null;
    if (flat) {
      for (const key of ['color', 'backgroundColor', 'borderColor'] as const) {
        if (flat[key] !== undefined) out.push(flat[key]);
      }
    }
  }
  collectStyleColors(typed.children, out);
  return out;
}

describe('단톡방 만들기 · 리디자인', () => {
  it('연락처 고르기처럼 아래 이전 버튼으로 돌아간다', async () => {
    const view = await render(<NewGroupRoute />);

    expect(view.queryByText('‹')).toBeNull();
    expect(view.getByText('Previous')).toBeTruthy();

    await fireEvent.press(view.getByTestId('new-group-back'));
    expect(mockRouter.back).toHaveBeenCalledTimes(1);

    await view.unmount();
  });

  it('비밀 그룹 모드: 🔒 이모지 대신 lock 아이콘 + 제목 텍스트', async () => {
    mockParams.current = { secret: '1' };
    const view = await render(<NewGroupRoute />);

    expect(view.queryByText('🔒 Create Secret Group Chat')).toBeNull();
    expect(view.getByText('Create Secret Group Chat')).toBeTruthy();
    expect(view.queryByTestId('ui-icon-lock')).not.toBeNull();

    await view.unmount();
  });

  it('한국어 모드: 제목 문구는 예전 그대로', async () => {
    useLanguageStore.setState({ language: 'ko' });
    mockParams.current = { secret: '1' };
    try {
      const view = await render(<NewGroupRoute />);
      expect(view.getByText('비밀 단체채팅 만들기')).toBeTruthy();
      expect(view.getByText('만들기')).toBeTruthy();
      await view.unmount();
    } finally {
      useLanguageStore.setState({ language: 'en' });
    }
  });

  it('친구 선택: ✓/✕ 글리프 대신 check/x 아이콘, 레거시 라임은 트리에 없다', async () => {
    const view = await render(<NewGroupRoute />);

    await fireEvent.press(view.getByTestId('pick-bob'));

    expect(view.queryByText('✓')).toBeNull();
    expect(view.queryByTestId('ui-icon-check')).not.toBeNull();
    // 선택 칩의 제거 표식도 ✕ 텍스트가 아니라 아이콘이다.
    expect(view.getByTestId('chip-bob')).toBeTruthy();
    expect(view.queryByText('✕')).toBeNull();
    expect(view.queryByTestId('ui-icon-x')).not.toBeNull();

    // 체크박스 채움이 legacy `palette.binuLime` 으로 돌아가면 여기서 잡힌다.
    const colors = collectStyleColors(view.toJSON());
    expect(colors).not.toContain(LEGACY_LIME);
    expect(colors).toContain(redesignColors.lime);

    await view.unmount();
  });

  it('만들기 활성화 조건(제목 + 멤버 1명 이상)이 비주얼 교체 후에도 유지된다', async () => {
    const view = await render(<NewGroupRoute />);

    const create = view.getByTestId('new-group-create');
    expect(create.props.accessibilityState?.disabled).toBe(true);

    await fireEvent.changeText(view.getByTestId('new-group-title'), '점심팟');
    await fireEvent.press(view.getByTestId('pick-bob'));

    expect(view.getByTestId('new-group-create').props.accessibilityState?.disabled).toBe(false);

    await view.unmount();
  });
});

/**
 * 2026-08 목업 퍼널의 마지막 걸음. `Select Contacts` 에서 2명 이상을 고르면 그 멤버를
 * 달고 여기로 오는데, 그때 이 화면은 **이름만** 물어야 한다 — 방금 고른 목록을 한 번
 * 더 보여 주면 같은 일을 두 번 시키는 것이다.
 */
describe('단톡방 이름 걸음 (members 파라미터)', () => {
  it('멤버를 달고 오면 목록·검색을 감추고 칩만 남긴다', async () => {
    mockParams.current = { members: 'bob' };
    const view = await render(<NewGroupRoute />);

    expect(view.queryByTestId('new-group-search')).toBeNull();
    expect(view.queryByTestId('pick-bob')).toBeNull();
    // 뺄 수는 있어야 하므로 칩은 남는다.
    expect(view.getByTestId('chip-bob')).toBeTruthy();

    await view.unmount();
  });

  it('달려 온 멤버는 이미 골라진 상태라 제목만 채우면 만들 수 있다', async () => {
    mockParams.current = { members: 'bob' };
    const view = await render(<NewGroupRoute />);

    await fireEvent.changeText(view.getByTestId('new-group-title'), '점심팟');
    expect(view.getByTestId('new-group-create').props.accessibilityState?.disabled).toBe(false);

    await view.unmount();
  });

  // 2026-10-27 — 단톡 직접 초대는 서로 추가한 친구만(서버도 403). 넘어온 이름 중 친구 목록에
  // 없는 사람(한쪽 추가 · 끊긴 친구)은 칩에도 없고 요청에도 실리지 않는다.
  it('친구 목록에 없는 이름만 달려 오면 만들 수 없다 — 칩에 보이는 사람이 곧 보내는 사람', async () => {
    mockParams.current = { members: 'dave' };
    const view = await render(<NewGroupRoute />);

    await fireEvent.changeText(view.getByTestId('new-group-title'), '점심팟');
    expect(view.queryByTestId('chip-dave')).toBeNull();
    expect(view.getByTestId('new-group-create').props.accessibilityState?.disabled).toBe(true);

    await view.unmount();
  });

  it('만들기는 서로 추가한 친구만 보낸다', async () => {
    mockParams.current = { members: 'bob,dave' };
    useAuthStore.setState({ username: 'u_me' });
    useCryptoStore.setState({
      ready: true,
      identityRegistered: true,
      identityProvider: {} as never,
      sessionStore: { loadSenderChain: async () => null } as never,
      prekeyStore: {} as never,
      identityPub: new Uint8Array(32),
    });
    const view = await render(<NewGroupRoute />);
    try {
      await fireEvent.changeText(view.getByTestId('new-group-title'), '점심팟');
      await fireEvent.press(view.getByTestId('new-group-create'));

      expect(mockMutate).toHaveBeenCalledTimes(1);
      expect(mockMutate.mock.calls[0][0]).toEqual(
        expect.objectContaining({ memberUsernames: ['bob'] }),
      );
    } finally {
      await view.unmount();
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

  it('members 없이 들어오면 예전처럼 이 화면에서 고른다 (딥링크 보존)', async () => {
    const view = await render(<NewGroupRoute />);

    expect(view.getByTestId('new-group-search')).toBeTruthy();
    expect(view.getByTestId('pick-bob')).toBeTruthy();

    await view.unmount();
  });
});

/**
 * 1:1 방의 `친구 추가` 가 멤버 이름으로 방 이름을 채워 보낸다. `title` 없이 오면 예전과 같다.
 */
describe('단톡방 이름 걸음 (title 파라미터)', () => {
  it('title 을 달고 오면 이름 칸이 채워져 있고 바로 만들 수 있다', async () => {
    mockParams.current = { members: 'bob', title: '밥, 캐롤' };
    const view = await render(<NewGroupRoute />);

    expect(view.getByTestId('new-group-title').props.value).toBe('밥, 캐롤');
    expect(view.getByTestId('new-group-create').props.accessibilityState?.disabled).toBe(false);

    await view.unmount();
  });

  it('채워진 이름은 고쳐 쓸 수 있다', async () => {
    mockParams.current = { members: 'bob', title: '밥, 캐롤' };
    const view = await render(<NewGroupRoute />);

    await fireEvent.changeText(view.getByTestId('new-group-title'), '점심팟');
    expect(view.getByTestId('new-group-title').props.value).toBe('점심팟');

    await fireEvent.changeText(view.getByTestId('new-group-title'), '');
    expect(view.getByTestId('new-group-create').props.accessibilityState?.disabled).toBe(true);

    await view.unmount();
  });

  it('title 없이 오면 예전처럼 빈칸이다', async () => {
    mockParams.current = { members: 'bob' };
    const view = await render(<NewGroupRoute />);

    expect(view.getByTestId('new-group-title').props.value).toBe('');
    expect(view.getByTestId('new-group-create').props.accessibilityState?.disabled).toBe(true);

    await view.unmount();
  });

  it('길이 제한을 넘는 값은 칸에 들어오기 전에 줄인다 — 제출이 막힌 채로 열리면 안 된다', async () => {
    mockParams.current = { members: 'bob', title: '가'.repeat(40) };
    const view = await render(<NewGroupRoute />);

    expect(view.getByTestId('new-group-title').props.value).toBe('가'.repeat(30));
    expect(view.getByTestId('new-group-create').props.accessibilityState?.disabled).toBe(false);

    await view.unmount();
  });
});

describe('공개 계정 한쪽 추가 (group_invite_public · 2026-11-05)', () => {
  const dave = {
    request_id: 'follow-me-dave',
    username: 'dave',
    nickname: '데이브',
    status: 'pending',
    follow_state: 'following',
  };
  const erin = { ...dave, username: 'erin', nickname: '에린', follow_state: 'pending' };

  beforeEach(() => {
    mockSent.current = [dave, erin];
    useAuthStore.setState({ username: 'u_me' });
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

  async function submit(): Promise<string[] | null> {
    const view = await render(<NewGroupRoute />);
    await fireEvent.changeText(view.getByTestId('new-group-title'), '점심팟');
    await fireEvent.press(view.getByTestId('new-group-create'));
    const call = mockMutate.mock.calls[0]?.[0] as { memberUsernames: string[] } | undefined;
    await view.unmount();
    return call?.memberUsernames ?? null;
  }

  it('일반 단톡 + 서버가 앎 — 한쪽 추가한 공개 계정이 빠지지 않고 칩 · 요청에 실린다', async () => {
    mockFeatures.current = ['group_invite_public'];
    mockParams.current = { members: 'bob,dave' };

    const view = await render(<NewGroupRoute />);
    expect(view.getByTestId('chip-dave')).toBeTruthy();
    await view.unmount();

    expect(await submit()).toEqual(['bob', 'dave']);
  });

  it('/me 를 받기 전에는 만들 수 없다 — 받고 나면 들어올 사람이 조용히 빠지면 안 된다', async () => {
    mockFeatures.current = ['group_invite_public'];
    mockParams.current = { members: 'bob,dave' };
    mockMeLoaded.current = false;
    try {
      const view = await render(<NewGroupRoute />);
      await fireEvent.changeText(view.getByTestId('new-group-title'), '점심팟');
      await fireEvent.press(view.getByTestId('new-group-create'));
      expect(mockMutate).not.toHaveBeenCalled();
      await view.unmount();
    } finally {
      mockMeLoaded.current = true;
    }
  });

  it('보낸 줄을 받기 전에는 만들 수 없다', async () => {
    mockFeatures.current = ['group_invite_public'];
    mockParams.current = { members: 'bob,dave' };
    const sent = mockSent.current;
    mockSent.current = undefined;
    try {
      const view = await render(<NewGroupRoute />);
      await fireEvent.changeText(view.getByTestId('new-group-title'), '점심팟');
      await fireEvent.press(view.getByTestId('new-group-create'));
      expect(mockMutate).not.toHaveBeenCalled();
      await view.unmount();
    } finally {
      mockSent.current = sent;
    }
  });

  it('고른 사람이 전부 확인됐으면 보낸 줄을 기다리지 않는다', async () => {
    mockFeatures.current = ['group_invite_public'];
    mockParams.current = { members: 'bob' };
    const sent = mockSent.current;
    mockSent.current = undefined;
    try {
      expect(await submit()).toEqual(['bob']);
    } finally {
      mockSent.current = sent;
    }
  });

  it('일반 단톡 + 서버가 앎 — 승인 대기는 달려 와도 빠진다', async () => {
    mockFeatures.current = ['group_invite_public'];
    mockParams.current = { members: 'bob,erin' };

    expect(await submit()).toEqual(['bob']);
  });

  it('일반 단톡 + 서버가 앎 — 이 화면에서 직접 고를 때도 한쪽 추가가 뜨고 승인 대기는 안 뜬다', async () => {
    mockFeatures.current = ['group_invite_public'];
    const view = await render(<NewGroupRoute />);

    expect(view.getByTestId('pick-dave')).toBeTruthy();
    expect(view.queryByTestId('pick-erin')).toBeNull();
    await view.unmount();
  });

  it('모르는 서버 — 한쪽 추가는 예전처럼 빠진다(새 앱이 옛 서버에서 403 을 맞지 않는다)', async () => {
    mockParams.current = { members: 'bob,dave' };

    expect(await submit()).toEqual(['bob']);
  });

  it('비밀 단톡은 서버가 알아도 서로 추가한 친구만이다', async () => {
    mockFeatures.current = ['group_invite_public'];
    mockParams.current = { members: 'bob,dave', secret: '1' };

    expect(await submit()).toEqual(['bob']);
  });
});

describe('단톡방 만들기 · 안드로이드 자판', () => {
  const original = Platform.OS;
  beforeAll(() => {
    Object.defineProperty(Platform, 'OS', { configurable: true, get: () => 'android' });
  });
  afterAll(() => {
    Object.defineProperty(Platform, 'OS', { configurable: true, get: () => original });
  });

  it('만들기 버튼이 자판에 덮이지 않게 올리고, 내려가면 걷는다', async () => {
    const handlers: Record<string, ((event?: unknown) => void)[]> = {};
    const spy = jest.spyOn(Keyboard, 'addListener').mockImplementation(((
      event: string,
      cb: (event?: unknown) => void,
    ) => {
      (handlers[event] ??= []).push(cb);
      return { remove: jest.fn() };
    }) as unknown as typeof Keyboard.addListener);
    const emit = (event: string, payload?: unknown) =>
      act(async () => handlers[event]?.forEach((cb) => cb(payload)));
    const view = await render(
      <SafeAreaInsetsContext.Provider value={{ top: 24, right: 0, bottom: 48, left: 0 }}>
        <NewGroupRoute />
      </SafeAreaInsetsContext.Provider>,
    );
    const body = () => StyleSheet.flatten(view.getByTestId('new-group-body').props.style);
    expect(body().paddingBottom ?? 0).toBe(0);

    const height = Dimensions.get('screen').height;
    await emit('keyboardDidShow', { endCoordinates: { screenY: height - 336, height: 336 } });
    expect(body().paddingBottom).toBe(336 - 48);

    await emit('keyboardDidHide');
    expect(body().paddingBottom ?? 0).toBe(0);
    spy.mockRestore();
    await view.unmount();
  });
});
