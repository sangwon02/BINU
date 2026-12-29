/**
 * 채팅 생성 퍼널 · 2026-08 목업(`채팅 생성`) 회귀 방어.
 *
 * 퍼널은 세 걸음이다 — 목록 → **Start Conversation** 시트 → **Select Contacts** →
 * (2명 이상이면) 이름. 목업이 바꾼 것은 **모양만이 아니다**:
 *
 *  1. 시트가 4줄에서 2줄이 됐다. 1:1 이냐 단톡이냐는 이제 **고른 사람 수**가 정한다.
 *     그래서 "옵션 4개의 라우팅" 대신 "Continue 의 분기"가 지켜야 할 배선이다.
 *  2. 상대 고르기가 단일 → **다중 선택**이 됐다. 예전엔 한 명 누르면 곧바로 방으로
 *     들어갔는데, 지금 누르는 것은 체크일 뿐이라 **아직 아무 데도 안 간다**.
 *  3. Secret 은 여전히 보안 모듈에 걸려 있다 — 목업에 비활성 그림이 없다고 게이트를
 *     빼면 눌린 다음에야 실패한다.
 *
 * 색은 예전 파일에서 이어받는다: 레거시 팔레트 라임(#D6FE51)이 트리에 다시 나타나면
 * 회귀다(홈은 리디자인 라임 #D8F859 이라 퍼널에서 두 라임이 연달아 보이게 된다).
 *
 * ⚠️ friend-picker 는 `useFriends`(TanStack Query)를 읽는다. 이 레포의 테스트
 * 스위트는 `QueryClientProvider` 를 일부러 안 씌우므로 mock 없이는 렌더에서 죽는다.
 * RNTL v14 의 `render`/`fireEvent` 는 async — `await` 필수.
 */

import { fireEvent, render } from '@testing-library/react-native';
import React from 'react';
import { StyleSheet } from 'react-native';

import FriendPickerRoute from '@/app/(app)/friend-picker/[mode]';
import NewConversationRoute from '@/app/(app)/new-conversation';
import type { FriendSummary } from '@/api/schemas/friends';
import { redesignColors } from '@/theme/redesign';

/** 레거시 팔레트 라임(binuLime = binuChatStatusOnline). 트리에 다시 나타나면 회귀다. */
const LEGACY_LIME = '#D6FE51';

const mockParams: { current: { mode?: string } } = { current: {} };
const mockRouter = {
  back: jest.fn(),
  replace: jest.fn(),
  push: jest.fn(),
  dismissAll: jest.fn(),
  canDismiss: jest.fn(() => true),
};
const mockModuleStatus: { current: string } = { current: 'ready' };
const mockStartSecret = jest.fn(async () => 'c_secret_1');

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
  // 시트 등장 훅(useSheetEntrance)이 안드로이드 백을 포커스 동안만 가로챈다. 여기선
  // 포커스 개념이 없으니 등록 자체를 생략한다.
  useFocusEffect: () => {},
}));

// zustand 모듈 스토어 — BLE 의존을 끊고 status 만 selector 로 공급한다.
jest.mock('@/store/module-store', () => ({
  useModuleStore: (selector: (state: { status: string }) => unknown) =>
    selector({ status: mockModuleStatus.current }),
}));

jest.mock('@/api/hooks/useFriends', () => ({
  useFriends: () => ({ data: mockFriendList }),
  // 내가 보낸 줄 — `following` 이면 한쪽으로 추가한 사람(2026-10-27). 일반 고르기에만 뜬다.
  useSentFriendRequests: () => ({ data: mockSent.current }),
}));
const mockSent: { current: unknown[] } = { current: [] };
// 서버가 아는 기능(`GET /me` 의 `features`) — 칸이 없으면 옛 서버다.
const mockFeatures: { current: string[] | undefined } = { current: undefined };
jest.mock('@/api/hooks/useProfile', () => ({
  useMe: () => ({ data: { features: mockFeatures.current } }),
}));

jest.mock('@/features/chats/use-start-secret-conversation', () => ({
  useStartSecretConversation: () => ({
    start: mockStartSecret,
    isPending: false,
    isError: false,
  }),
}));

const mockFriendList: FriendSummary[] = [
  {
    user_id: 'u_bob',
    username: 'bob',
    handle: 'bobby',
    nickname: '밥',
    profile_image_url: null,
    is_favorite: false,
    is_online: true,
  },
  {
    user_id: 'u_carol',
    username: 'carol',
    handle: 'caz',
    nickname: '캐롤',
    profile_image_url: null,
    is_favorite: false,
    is_online: false,
  },
];

beforeEach(() => {
  mockParams.current = { mode: 'normal' };
  mockSent.current = [];
  mockFeatures.current = undefined;
  mockModuleStatus.current = 'ready';
  mockRouter.back.mockClear();
  mockRouter.replace.mockClear();
  mockRouter.push.mockClear();
  mockRouter.dismissAll.mockClear();
  mockRouter.canDismiss.mockClear();
  mockStartSecret.mockClear();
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

describe('Start Conversation 시트', () => {
  it('목업 문구 두 줄만 묻는다 — 단톡 항목은 사람 수가 대신한다', async () => {
    const view = await render(<NewConversationRoute />);

    expect(view.getByText('Start Conversation')).toBeTruthy();
    expect(view.getByText('Choose a conversation type')).toBeTruthy();
    expect(view.getByText('General Conversation')).toBeTruthy();
    expect(view.getByText('Secret Conversation')).toBeTruthy();
    // 예전 4줄이 남아 있으면 목업과 줄 수가 다르다.
    expect(view.queryByTestId('start-group')).toBeNull();
    expect(view.queryByTestId('start-secret-group')).toBeNull();

    await view.unmount();
  });

  it('두 줄이 각각 Select Contacts 로 간다 (replace 가 아니라 push — 시트가 남아야 Previous 가 산다)', async () => {
    const view = await render(<NewConversationRoute />);

    await fireEvent.press(view.getByTestId('start-normal'));
    expect(mockRouter.push).toHaveBeenLastCalledWith('/friend-picker/normal');

    await fireEvent.press(view.getByTestId('start-secret'));
    expect(mockRouter.push).toHaveBeenLastCalledWith('/friend-picker/secret');

    expect(mockRouter.replace).not.toHaveBeenCalled();

    await view.unmount();
  });

  it('시트 밖(스크림)을 누르면 닫힌다', async () => {
    const view = await render(<NewConversationRoute />);

    await fireEvent.press(view.getByTestId('new-conversation-scrim'));
    expect(mockRouter.back).toHaveBeenCalledTimes(1);

    await view.unmount();
  });

  it('모듈이 안 붙어 있으면 Secret 은 비활성이고 이유를 말한다 (게이트 유지)', async () => {
    mockModuleStatus.current = 'off';
    const view = await render(<NewConversationRoute />);

    expect(view.getByTestId('start-secret').props.accessibilityState?.disabled).toBe(true);
    await fireEvent.press(view.getByTestId('start-secret'));
    expect(mockRouter.push).not.toHaveBeenCalled();
    expect(
      view.getByText('Connect the security module to start a secret conversation.'),
    ).toBeTruthy();

    await view.unmount();
  });

  it('레거시 라임은 트리에 없다', async () => {
    const view = await render(<NewConversationRoute />);

    const colors = collectStyleColors(view.toJSON());
    expect(colors).not.toContain(LEGACY_LIME);
    expect(colors).toContain(redesignColors.lime);

    await view.unmount();
  });
});

describe('Select Contacts', () => {
  it('누르는 것은 체크일 뿐 — 아직 아무 데도 안 간다', async () => {
    const view = await render(<FriendPickerRoute />);

    expect(view.getByText('Select Contacts')).toBeTruthy();
    // 아무도 안 골랐으면 Continue 는 꺼져 있다.
    expect(view.getByTestId('select-contacts-continue').props.accessibilityState?.disabled).toBe(
      true,
    );

    await fireEvent.press(view.getByTestId('pick-u_bob'));
    // 예전 화면은 여기서 곧바로 방으로 들어갔다. 지금은 체크만 켜진다.
    expect(mockRouter.push).not.toHaveBeenCalled();
    expect(view.getByTestId('pick-u_bob').props.accessibilityState?.checked).toBe(true);
    expect(view.getByTestId('select-contacts-continue').props.accessibilityState?.disabled).toBe(
      false,
    );

    await view.unmount();
  });

  it('한 명 + Continue = 일반 1:1 진입, 퍼널은 통째로 닫힌다', async () => {
    const view = await render(<FriendPickerRoute />);

    await fireEvent.press(view.getByTestId('pick-u_bob'));
    await fireEvent.press(view.getByTestId('select-contacts-continue'));

    // 방에서 뒤로 갔을 때 시트가 되살아나면 안 된다 — 그래서 replace 가 아니다.
    expect(mockRouter.dismissAll).toHaveBeenCalledTimes(1);
    // P2-CD Step 4: 일반 1:1 은 서버 방 없이 peerUserId 로 바로 진입한다.
    expect(mockRouter.push).toHaveBeenLastCalledWith({
      pathname: '/chat/[conversationId]',
      params: { conversationId: 'u_bob' },
    });

    await view.unmount();
  });

  it('두 명 이상 + Continue = 이름 걸음으로 넘어간다 (멤버는 username)', async () => {
    const view = await render(<FriendPickerRoute />);

    await fireEvent.press(view.getByTestId('pick-u_bob'));
    await fireEvent.press(view.getByTestId('pick-u_carol'));
    await fireEvent.press(view.getByTestId('select-contacts-continue'));

    // 서버 `POST /conversations/group` 은 user_id 가 아니라 username 을 받는다.
    expect(mockRouter.push).toHaveBeenLastCalledWith('/new-group?members=bob%2Ccarol');
    expect(mockRouter.dismissAll).not.toHaveBeenCalled();

    await view.unmount();
  });

  it('비밀 모드에서 두 명 이상이면 비밀 단톡방(secret=1)으로 넘어간다', async () => {
    mockParams.current = { mode: 'secret' };
    const view = await render(<FriendPickerRoute />);

    await fireEvent.press(view.getByTestId('pick-u_bob'));
    await fireEvent.press(view.getByTestId('pick-u_carol'));
    await fireEvent.press(view.getByTestId('select-contacts-continue'));

    expect(mockRouter.push).toHaveBeenLastCalledWith('/new-group?members=bob%2Ccarol&secret=1');

    await view.unmount();
  });

  it('비밀 모드 한 명은 방을 만든 뒤 그 conversation_id 로 들어간다', async () => {
    mockParams.current = { mode: 'secret' };
    const view = await render(<FriendPickerRoute />);

    await fireEvent.press(view.getByTestId('pick-u_bob'));
    await fireEvent.press(view.getByTestId('select-contacts-continue'));

    expect(mockStartSecret).toHaveBeenCalledWith('u_bob');
    expect(mockRouter.push).toHaveBeenLastCalledWith({
      pathname: '/chat/[conversationId]',
      params: { conversationId: 'c_secret_1', secret: '1', peer: 'u_bob' },
    });

    await view.unmount();
  });

  // 2026-09-25 목업: Secret 을 고르면 상대를 고르기 **전에** 안내가 먼저 뜬다.
  it('비밀 모드로 들어오면 Notice 가 먼저 뜨고, Got it 을 누르면 닫힌다', async () => {
    mockParams.current = { mode: 'secret' };
    const view = await render(<FriendPickerRoute />);

    expect(view.getByTestId('secret-notice-dialog')).toBeTruthy();
    expect(view.getByText('Notice')).toBeTruthy();
    expect(view.getByText('Messages are not stored on our servers.')).toBeTruthy();

    await fireEvent.press(view.getByTestId('secret-notice-confirm'));
    expect(view.queryByTestId('secret-notice-dialog')).toBeNull();

    await view.unmount();
  });

  it('× 로도 닫힌다', async () => {
    mockParams.current = { mode: 'secret' };
    const view = await render(<FriendPickerRoute />);

    await fireEvent.press(view.getByTestId('secret-notice-close'));
    expect(view.queryByTestId('secret-notice-dialog')).toBeNull();

    await view.unmount();
  });

  it('일반 모드에는 Notice 가 없다', async () => {
    mockParams.current = { mode: 'normal' };
    const view = await render(<FriendPickerRoute />);

    expect(view.queryByTestId('secret-notice-dialog')).toBeNull();

    await view.unmount();
  });

  // 한쪽 추가 (2026-10-27) — 일반 1:1 은 한쪽으로 추가한 사람에게도 열리지만, 단톡은 서로
  // 추가한 친구만이다(서버도 403). 비밀 대화는 처음부터 서로 추가한 친구만 뜬다.
  const daveFollowing = {
    request_id: 'follow-me-dave',
    username: 'dave',
    handle: 'davy',
    nickname: '데이브',
    status: 'pending',
    follow_state: 'following',
  };
  const erinPending = {
    request_id: 'follow-me-erin',
    username: 'erin',
    handle: 'erin',
    nickname: '에린',
    status: 'pending',
    follow_state: 'pending',
  };

  it('일반 모드는 한쪽으로 추가한 사람도 뜨고(승인 대기는 아니다), 한 명이면 1:1 로 들어간다', async () => {
    mockSent.current = [daveFollowing, erinPending];
    const view = await render(<FriendPickerRoute />);

    expect(view.getByTestId('pick-dave')).toBeTruthy();
    expect(view.queryByTestId('pick-erin')).toBeNull();

    await fireEvent.press(view.getByTestId('pick-dave'));
    await fireEvent.press(view.getByTestId('select-contacts-continue'));
    expect(mockRouter.push).toHaveBeenLastCalledWith({
      pathname: '/chat/[conversationId]',
      params: { conversationId: 'dave' },
    });

    await view.unmount();
  });

  it('두 명 이상인데 서로 추가가 아닌 사람이 끼면 Continue 를 잠그고 이유를 말한다', async () => {
    mockSent.current = [daveFollowing];
    const view = await render(<FriendPickerRoute />);

    await fireEvent.press(view.getByTestId('pick-u_bob'));
    expect(view.queryByTestId('select-contacts-mutual-hint')).toBeNull();
    await fireEvent.press(view.getByTestId('pick-dave'));

    expect(view.getByTestId('select-contacts-mutual-hint')).toHaveTextContent(
      'Group chats are only for people who added each other.',
    );
    expect(view.getByTestId('select-contacts-continue').props.accessibilityState?.disabled).toBe(
      true,
    );
    await fireEvent.press(view.getByTestId('select-contacts-continue'));
    expect(mockRouter.push).not.toHaveBeenCalled();

    // 그 사람을 빼면 다시 된다.
    await fireEvent.press(view.getByTestId('pick-dave'));
    await fireEvent.press(view.getByTestId('pick-u_carol'));
    expect(view.queryByTestId('select-contacts-mutual-hint')).toBeNull();
    await fireEvent.press(view.getByTestId('select-contacts-continue'));
    expect(mockRouter.push).toHaveBeenLastCalledWith('/new-group?members=bob%2Ccarol');

    await view.unmount();
  });

  // 2026-11-05 — 서버가 `group_invite_public` 을 알리면 일반 단톡에 공개 계정도 부를 수 있다.
  it('서버가 알면 한쪽 추가가 끼어도 Continue 가 열리고 안내가 없다 — 그 사람도 이름 걸음으로 간다', async () => {
    mockFeatures.current = ['group_invite_public'];
    mockSent.current = [daveFollowing];
    const view = await render(<FriendPickerRoute />);

    await fireEvent.press(view.getByTestId('pick-u_bob'));
    await fireEvent.press(view.getByTestId('pick-dave'));

    expect(view.queryByTestId('select-contacts-mutual-hint')).toBeNull();
    expect(view.getByTestId('select-contacts-continue').props.accessibilityState?.disabled).toBe(
      false,
    );
    await fireEvent.press(view.getByTestId('select-contacts-continue'));
    expect(mockRouter.push).toHaveBeenLastCalledWith('/new-group?members=bob%2Cdave');

    await view.unmount();
  });

  it('서버가 알아도 승인 대기(비공개 계정 요청)는 고르는 목록에 없다', async () => {
    mockFeatures.current = ['group_invite_public'];
    mockSent.current = [erinPending];
    const view = await render(<FriendPickerRoute />);

    expect(view.queryByTestId('pick-erin')).toBeNull();

    await view.unmount();
  });

  it('다른 기능만 아는 서버면 예전처럼 잠근다', async () => {
    mockFeatures.current = ['contacts_sync'];
    mockSent.current = [daveFollowing];
    const view = await render(<FriendPickerRoute />);

    await fireEvent.press(view.getByTestId('pick-u_bob'));
    await fireEvent.press(view.getByTestId('pick-dave'));

    expect(view.getByTestId('select-contacts-mutual-hint')).toBeTruthy();

    await view.unmount();
  });

  it('서버가 알아도 비밀 모드에는 한쪽으로 추가한 사람이 안 뜬다', async () => {
    mockFeatures.current = ['group_invite_public'];
    mockParams.current = { mode: 'secret' };
    mockSent.current = [daveFollowing];
    const view = await render(<FriendPickerRoute />);

    expect(view.queryByTestId('pick-dave')).toBeNull();

    await view.unmount();
  });

  it('비밀 모드에는 한쪽으로 추가한 사람이 안 뜬다', async () => {
    mockParams.current = { mode: 'secret' };
    mockSent.current = [daveFollowing];
    const view = await render(<FriendPickerRoute />);

    expect(view.getByTestId('pick-u_bob')).toBeTruthy();
    expect(view.queryByTestId('pick-dave')).toBeNull();

    await view.unmount();
  });

  it('검색은 목록을 좁힌다', async () => {
    const view = await render(<FriendPickerRoute />);

    await fireEvent.changeText(view.getByTestId('select-contacts-search'), 'caz');

    expect(view.queryByTestId('pick-u_bob')).toBeNull();
    expect(view.getByTestId('pick-u_carol')).toBeTruthy();

    await view.unmount();
  });

  it('Previous 는 한 걸음만 되돌린다 (시트로)', async () => {
    const view = await render(<FriendPickerRoute />);

    await fireEvent.press(view.getByTestId('select-contacts-previous'));
    expect(mockRouter.back).toHaveBeenCalledTimes(1);

    await view.unmount();
  });

  it('레거시 라임은 트리에 없다', async () => {
    const view = await render(<FriendPickerRoute />);

    const colors = collectStyleColors(view.toJSON());
    expect(colors).not.toContain(LEGACY_LIME);
    expect(colors).toContain(redesignColors.lime);

    await view.unmount();
  });
});
