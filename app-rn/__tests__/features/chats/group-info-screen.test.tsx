/**
 * 단톡방 정보 화면 (`/group/[conversationId]`) — 렌더 · 권한 분기 · 진입 링크.
 *
 * ⚠️ 이 화면은 2026-08-09 에 **복원**된 것이다. 감사 커밋 4997446 이 "레거시 고아
 * 라우트" 로 지웠는데, 서버 라우터(`group_conversations.py`)와 앱 훅
 * (`useGroups.ts` 11개)은 그대로 살아 있었다 — 사라진 건 화면과 진입점뿐이었다.
 * 그래서 이 스위트가 지키는 것은 "그려진다" 가 아니라 **누가 무엇을 볼 수 있는가**
 * 다: 권한 분기가 조용히 무너지면 일반 멤버에게 강퇴·방장 위임이 열린다.
 */

const mockPush = jest.fn();
const mockBack = jest.fn();
let mockParams: { conversationId: string } = { conversationId: 'g_room' };

jest.mock('expo-router', () => ({
  router: {
    push: (...a: unknown[]) => mockPush(...a),
    back: () => mockBack(),
    dismissTo: jest.fn(),
  },
  // 맨 위 화면을 모르는 상태 — `openChatRoom` 은 목록까지 걷어낸 뒤 연다.
  useNavigationContainerRef: () => ({ isReady: () => false, getCurrentRoute: () => undefined }),
  useLocalSearchParams: () => mockParams,
}));

const mockSummary: {
  row: Record<string, unknown> | null;
} = { row: null };

jest.mock('@/api/hooks/useConversations', () => ({
  useConversationList: () => ({ list: mockSummary.row === null ? [] : [mockSummary.row] }),
}));

const mockMembers = {
  data: [] as {
    username: string;
    nickname: string;
    role: string;
    handle?: string | null;
    profile_image_url?: string | null;
  }[],
  isError: false,
};
const mockGrantAdmins = jest.fn();
const mockRevokeAdmin = jest.fn();
const mockTransferOwner = jest.fn();
const mockRemoveMember = jest.fn();
const mockRemoveMemberAsync = jest.fn((..._a: unknown[]) => Promise.resolve({}));
const mockUpdateInfo = jest.fn();
const mockUpdateNotice = jest.fn();
const mockUpdateSettings = jest.fn();
const mockUseGroupMembersArgs: string[] = [];

// ⚠️ 이 스위트는 `QueryClientProvider` 를 일부러 안 씌운다. 화면이 `useRoomHandle`
// (→ `useFriends`)을 타기 시작했으므로 여기서 막아야 렌더가 안 죽는다
// (`use-display-name.ts` 주석의 규율 — 두 export 를 **모두** 넣지 않으면
// `useRoomDisplayName is not a function` 으로 죽는다).
//
// mock 은 **실물과 같은 규칙**을 재현한다: 멤버 명부의 handle 먼저, 없으면 username.
// 그래야 아래 `@고유번호` 회귀 테스트가 화면의 자리·폴백을 실제로 검증한다.
// 리졸버 내부(친구 캐시 폴백)는 `use-room-handle.test.ts` 가 따로 덮는다.
jest.mock('@/features/friends/use-display-name', () => ({
  useDisplayName: () => (username: string) => username,
  useRoomDisplayName: () => (username: string) => username,
  useRoomHandle: () => (username: string) =>
    // eslint-disable-next-line @typescript-eslint/no-use-before-define
    (mockMembers.data.find((m) => m.username === username)?.handle ?? '').trim() || username,
}));

const mockSendLeaveNotice = jest.fn();
const mockSendKickBlast = jest.fn();
jest.mock('@/features/chats/leave-notice-signal', () => ({
  sendLeaveNotice: (...a: unknown[]) => mockSendLeaveNotice(...a),
}));
// 참여자 줄의 친구 추가 버튼은 관계 목록(React Query)을 탄다 — 이 화면 테스트의 관심사가 아니라 비운다.
jest.mock('@/features/chats/components/member-add-friend-button', () => ({
  MemberAddFriendButton: () => null,
}));
jest.mock('@/features/chats/kick-member', () => ({
  sendKickBlast: (...a: unknown[]) => mockSendKickBlast(...a),
}));
const mockSendGroupStateChanged = jest.fn();
jest.mock('@/features/chats/group-state-changed-signal', () => ({
  sendGroupStateChanged: (...a: unknown[]) => mockSendGroupStateChanged(...a),
}));

jest.mock('@/api/hooks/useGroups', () => ({
  useGroupMembers: (roomId: string) => {
    mockUseGroupMembersArgs.push(roomId);
    return mockMembers;
  },
  useGrantAdmins: () => ({ mutate: mockGrantAdmins }),
  useRevokeAdmin: () => ({ mutate: mockRevokeAdmin }),
  useTransferOwner: () => ({ mutate: mockTransferOwner }),
  useRemoveMember: () => ({
    mutate: mockRemoveMember,
    mutateAsync: (...a: unknown[]) => mockRemoveMemberAsync(...a),
  }),
  useUpdateGroupInfo: () => ({ mutate: mockUpdateInfo }),
  useUpdateNotice: () => ({ mutate: mockUpdateNotice }),
  useUpdateGroupSettings: () => ({ mutate: mockUpdateSettings }),
}));

import { act, cleanup, fireEvent, render } from '@testing-library/react-native';
import React, { type ReactElement } from 'react';
import { Alert, Dimensions, Keyboard, StyleSheet, type AlertButton } from 'react-native';

import { inviteMembersRoute, inviteShareRoute } from '@/features/chats/group-routes';
import { useUserAvatarStore } from '@/features/friends/user-avatar-store';
import { useAuthStore } from '@/store/auth-store';

const GroupInfoRoute =
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  (require('@/app/(app)/group/[conversationId]/index') as { default: () => ReactElement }).default;

const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);

function summary(over: Record<string, unknown> = {}) {
  return {
    conversation_id: 'g_room',
    type: 'group',
    title: '점심팟',
    participant_user_ids: ['alice', 'bob'],
    unread_count: 0,
    my_role: 'member',
    member_count: 3,
    ...over,
  };
}

const MEMBERS = [
  // ⚠️ username 은 서버가 발급한 난수고(`uxe99po2s1p6x` 꼴), handle 이 사용자가
  // 보는 `@고유번호` 다. 둘이 **달라야** 아래 회귀 테스트가 뜻을 가진다.
  { username: 'alice', nickname: '앨리스', role: 'owner', handle: 'alice_id' },
  { username: 'bob', nickname: '밥', role: 'admin', handle: 'bob_id' },
  // handle 이 없는 레거시 행 — username 으로 폴백한다.
  { username: 'carol', nickname: '캐롤', role: 'member', handle: null },
];

beforeEach(() => {
  mockParams = { conversationId: 'g_room' };
  mockSummary.row = summary();
  mockMembers.data = MEMBERS;
  mockMembers.isError = false;
  mockUseGroupMembersArgs.length = 0;
  [
    mockPush,
    mockBack,
    mockGrantAdmins,
    mockRevokeAdmin,
    mockTransferOwner,
    mockRemoveMember,
    mockUpdateInfo,
    mockUpdateNotice,
    mockUpdateSettings,
  ].forEach((m) => m.mockClear());
  alertSpy.mockClear();
  useAuthStore.setState({ username: 'carol', nickname: '캐롤' });
});

afterEach(() => cleanup());

describe('단톡방 정보 · 렌더', () => {
  it('방 이름 · 인원 · 멤버 배지를 그린다', async () => {
    const view = await render(<GroupInfoRoute />);
    expect(view.queryByTestId('group-info-root')).not.toBeNull();
    expect(view.getByText('점심팟')).toBeTruthy();
    // 서버 요약의 member_count(3) 가 아니라 실제 멤버 목록 길이가 정본이다.
    // Figma 3630:25817: "{n} members" 줄(숫자만 굵게).
    expect(view.getByTestId('group-member-count')).toHaveTextContent('3 members', {
      exact: false,
    });
    // 방장은 글자 대신 라임 왕관 — 스크린리더에는 'Owner' 로 읽힌다.
    expect(view.getByTestId('member-badge-alice').props.accessibilityLabel).toBe('Owner');
    expect(view.getByTestId('member-badge-bob').props.children).toBe('Admin');
    // 일반 멤버에게는 배지가 없다.
    expect(view.queryByTestId('member-badge-carol')).toBeNull();
  });

  it('그룹이 아닌 방 id 로는 멤버 조회를 하지 않는다', async () => {
    mockParams = { conversationId: 'peer-bob' };
    mockSummary.row = null;
    const view = await render(<GroupInfoRoute />);
    expect(view.queryByTestId('group-info-not-group')).not.toBeNull();
    expect(view.queryByTestId('group-info-root')).toBeNull();
    expect(mockUseGroupMembersArgs.every((id) => id === '')).toBe(true);
  });

  // 비밀 그룹도 서버에 방·멤버·공지가 있다. 그 경계를 화면이 말하지 않으면 사용자는
  // "비밀" 이라는 이름만 보고 방 이름·공지까지 서버가 모른다고 믿는다.
  it('비밀 그룹(sg_)에서는 서버가 보는 범위를 알린다', async () => {
    mockParams = { conversationId: 'sg_room' };
    mockSummary.row = summary({ conversation_id: 'sg_room', my_role: 'owner' });
    const view = await render(<GroupInfoRoute />);
    const note = view.getByTestId('group-info-secret-note');
    expect(String(note.props.children)).toContain('member list');
    expect(String(note.props.children)).toContain('server');
  });

  it('일반 그룹에는 비밀 그룹 안내가 없다', async () => {
    const view = await render(<GroupInfoRoute />);
    expect(view.queryByTestId('group-info-secret-note')).toBeNull();
  });
});

describe('단톡방 정보 · 권한 분기', () => {
  it('일반 멤버는 수정 · 초대 · 방장 설정을 볼 수 없다', async () => {
    mockSummary.row = summary({ my_role: 'member' });
    const view = await render(<GroupInfoRoute />);
    expect(view.queryByTestId('group-edit-info')).toBeNull();
    expect(view.queryByTestId('group-edit-notice')).toBeNull();
    expect(view.queryByTestId('group-invite')).toBeNull();
    expect(view.queryByTestId('group-owner-only')).toBeNull();
  });

  it('부방장은 정보 수정 · 초대를 쓸 수 있다', async () => {
    useAuthStore.setState({ username: 'bob' });
    mockSummary.row = summary({ my_role: 'admin' });
    const view = await render(<GroupInfoRoute />);
    expect(view.queryByTestId('group-edit-info')).not.toBeNull();
    expect(view.queryByTestId('group-invite')).not.toBeNull();
  });

  // 공지와 방장 전용 메시지 모드는 2026-09-27 에 앱에서 내렸다. 방장이어도 그 UI 는
  // 더 이상 없다 (서버 자원은 그대로 남아 있다).
  it('방장에게도 공지 · 방장 전용 모드 UI 가 없다', async () => {
    useAuthStore.setState({ username: 'alice' });
    mockSummary.row = summary({ my_role: 'owner' });
    const view = await render(<GroupInfoRoute />);
    expect(view.queryByTestId('group-edit-notice')).toBeNull();
    expect(view.queryByTestId('group-owner-only')).toBeNull();
  });

  // 요약을 못 찾으면(오프라인 로컬 행 등) my_role 이 없다 — fail-closed 로 관리 UI 가
  // 통째로 사라져야 한다. 여기서 열려 버리면 서버가 403 을 주는 버튼만 남는다.
  it('역할을 모르면 관리 UI 를 열지 않는다 (fail-closed)', async () => {
    mockSummary.row = summary({ my_role: null });
    const view = await render(<GroupInfoRoute />);
    expect(view.queryByTestId('group-edit-info')).toBeNull();
    expect(view.queryByTestId('group-invite')).toBeNull();
  });
});

// 2026-11-03 사용자 지시: 방장만 `+ Invite Members` → Invite Members 화면(Figma 3593:40379).
describe('단톡방 정보 · 멤버 초대', () => {
  it('방장은 Invite Members 를 보고, 누르면 Invite Members 화면으로 간다', async () => {
    useAuthStore.setState({ username: 'alice' });
    mockSummary.row = summary({ my_role: 'owner' });
    const view = await render(<GroupInfoRoute />);
    await fireEvent.press(view.getByTestId('group-invite-members'));
    expect(mockPush).toHaveBeenCalledWith(inviteMembersRoute('g_room'));
  });

  it('부방장 · 일반 멤버에게는 없다', async () => {
    useAuthStore.setState({ username: 'bob' });
    mockSummary.row = summary({ my_role: 'admin' });
    const admin = await render(<GroupInfoRoute />);
    expect(admin.queryByTestId('group-invite-members')).toBeNull();
    await admin.unmount();

    mockSummary.row = summary({ my_role: 'member' });
    const member = await render(<GroupInfoRoute />);
    expect(member.queryByTestId('group-invite-members')).toBeNull();
  });

  it('위에 뒤로가기 버튼이 없다', async () => {
    const view = await render(<GroupInfoRoute />);
    expect(view.queryByTestId('group-info-back')).toBeNull();
  });
});

describe('단톡방 정보 · 멤버 액션', () => {
  /** Alert 에 실린 버튼 라벨(Cancel 제외). */
  function alertLabels(): string[] {
    const buttons = (alertSpy.mock.calls[0]?.[2] ?? []) as AlertButton[];
    // "View Profile" 은 방장 메뉴마다 맨 위에 붙는다 — 관리 동작만 비교한다.
    return buttons.map((b) => b.text ?? '').filter((t) => t !== 'Cancel' && t !== 'View Profile');
  }

  const profileRoute = (username: string) => ({
    pathname: '/friend/[friendId]',
    params: { friendId: username },
  });

  it('일반 멤버가 남의 줄을 누르면 메뉴 없이 바로 그 사람 프로필', async () => {
    mockSummary.row = summary({ my_role: 'member' });
    mockPush.mockClear();
    const view = await render(<GroupInfoRoute />);
    const row = view.getByTestId('member-alice');
    expect(row.props.accessibilityState?.disabled).toBe(false);
    await act(async () => {
      fireEvent.press(row);
    });
    expect(alertSpy).not.toHaveBeenCalled();
    expect(mockPush).toHaveBeenCalledWith(profileRoute('alice'));
  });

  it('방장 메뉴 맨 위는 "View Profile" — 누르면 그 사람 프로필', async () => {
    useAuthStore.setState({ username: 'alice' });
    mockSummary.row = summary({ my_role: 'owner' });
    mockPush.mockClear();
    const view = await render(<GroupInfoRoute />);
    await act(async () => {
      fireEvent.press(view.getByTestId('member-carol'));
    });
    const buttons = (alertSpy.mock.calls[0]?.[2] ?? []) as AlertButton[];
    expect(buttons[0]?.text).toBe('View Profile');
    buttons[0]?.onPress?.();
    expect(mockPush).toHaveBeenCalledWith(profileRoute('carol'));
  });

  it('방장은 일반 멤버에게 강퇴 · 부방장 임명 · 방장 위임을 볼 수 있다', async () => {
    useAuthStore.setState({ username: 'alice' });
    mockSummary.row = summary({ my_role: 'owner' });
    const view = await render(<GroupInfoRoute />);
    await act(async () => {
      fireEvent.press(view.getByTestId('member-carol'));
    });
    expect(alertLabels()).toEqual(['Remove', 'Make Admin', 'Transfer Ownership']);
  });

  // 강퇴는 **방장만** 한다(서버도 같은 규칙). 강퇴가 상대 기기의 방을 지우는 동작이 된
  // 뒤로 그만한 권한을 방장 외에 주지 않는다 — 예전에는 부방장도 자기보다 아래를
  // 내보낼 수 있었고, 이 테스트가 그 동작을 지키고 있었다.
  it('부방장에게는 강퇴 메뉴가 아예 없다', async () => {
    useAuthStore.setState({ username: 'bob' });
    mockSummary.row = summary({ my_role: 'admin' });
    mockMembers.data = [...MEMBERS, { username: 'dave', nickname: '데이브', role: 'admin' }];
    const view = await render(<GroupInfoRoute />);
    // 일반 멤버(carol)에게도 관리 메뉴가 없다 — 임명·위임은 원래 방장 전용이었다. 누르면 프로필뿐.
    mockPush.mockClear();
    await act(async () => {
      fireEvent.press(view.getByTestId('member-carol'));
    });
    expect(alertSpy).not.toHaveBeenCalled();
    expect(mockPush).toHaveBeenCalledWith(profileRoute('carol'));
  });

  it('내 행은 누를 수 없다 (나가기는 설정 시트의 단일 seam)', async () => {
    useAuthStore.setState({ username: 'alice' });
    mockSummary.row = summary({ my_role: 'owner' });
    const view = await render(<GroupInfoRoute />);
    expect(view.getByTestId('member-alice').props.accessibilityState?.disabled).toBe(true);
  });

  it('부방장 해제는 방장에게만, 부방장 대상에만 뜬다', async () => {
    useAuthStore.setState({ username: 'alice' });
    mockSummary.row = summary({ my_role: 'owner' });
    const view = await render(<GroupInfoRoute />);
    await act(async () => {
      fireEvent.press(view.getByTestId('member-bob'));
    });
    expect(alertLabels()).toContain('Remove Admin');
    expect(alertLabels()).not.toContain('Make Admin');
  });

  // 역할(`my_role`)은 각자 `GET /conversations` 로 받는다. 임명 · 해제 뒤 알리지 않으면
  // 부방장이 된 사람에게 초대 버튼이 앱을 다시 켤 때까지 안 생긴다 (2026-10-21 실기기).
  it.each([
    ['carol', 'Make Admin', () => mockGrantAdmins],
    ['bob', 'Remove Admin', () => mockRevokeAdmin],
  ] as const)('%s → %s 성공하면 방 사람들에게 정보가 바뀌었다고 알린다', async (who, label, m) => {
    useAuthStore.setState({ username: 'alice' });
    mockSummary.row = summary({ my_role: 'owner' });
    mockSendGroupStateChanged.mockClear();
    const view = await render(<GroupInfoRoute />);
    await act(async () => {
      fireEvent.press(view.getByTestId(`member-${who}`));
    });
    const buttons = (alertSpy.mock.calls[0]?.[2] ?? []) as AlertButton[];
    buttons.find((x) => x.text === label)?.onPress?.();
    const mutate = m();
    expect(mutate).toHaveBeenCalledTimes(1);
    expect(mockSendGroupStateChanged).not.toHaveBeenCalled();
    (mutate.mock.calls[0]![1] as { onSuccess: () => void }).onSuccess();
    expect(mockSendGroupStateChanged).toHaveBeenCalledWith('g_room');
  });
});

describe('단톡방 정보 · 공지 · 초대 진입', () => {
  it('빈 방 이름은 저장하지 않는다 — Edit 버튼이 꺼진다', async () => {
    useAuthStore.setState({ username: 'alice' });
    mockSummary.row = summary({ my_role: 'owner' });
    const view = await render(<GroupInfoRoute />);
    await act(async () => {
      fireEvent.press(view.getByTestId('group-edit-info'));
    });
    await act(async () => {
      fireEvent.changeText(view.getByTestId('edit-title'), '   ');
    });
    expect(view.getByTestId('edit-info-save').props.accessibilityState).toMatchObject({
      disabled: true,
    });
    await act(async () => {
      fireEvent.press(view.getByTestId('edit-info-save'));
    });
    expect(mockUpdateInfo).not.toHaveBeenCalled();
  });

  // 2026-11-03 Figma 3630:25460: 제목 Edit Info + X 로 닫힌다 · 설명은 200자까지.
  it('X 로 닫히고, 설명 칸은 200자에서 멈춘다', async () => {
    useAuthStore.setState({ username: 'alice' });
    mockSummary.row = summary({ my_role: 'owner' });
    const view = await render(<GroupInfoRoute />);
    await act(async () => {
      fireEvent.press(view.getByTestId('group-edit-info'));
    });
    expect(view.getAllByText('Edit Info')).toHaveLength(2); // 화면의 링크 + 창 제목
    expect(view.getByTestId('edit-desc').props.maxLength).toBe(200);
    expect(view.getByText('Up to 200 characters')).toBeTruthy();
    await act(async () => {
      fireEvent.press(view.getByTestId('edit-info-close'));
    });
    expect(view.queryByTestId('edit-desc')).toBeNull();
  });

  // 2026-10-29: 정보 수정 창이 화면 가운데 떠 있는데 자판이 올라와도 창이 줄지 않아, 설명 칸
  // 아래쪽과 취소 · 저장이 자판 뒤로 숨었다. 자판 높이만큼 바닥 여백을 줘 창을 자판 위로 올린다.
  it('자판이 올라오면 정보 수정 창이 자판 위로 올라오고, 내려가면 제자리로 돌아온다', async () => {
    // 등록된 키보드 리스너를 잡아 두고 직접 발화시킨다(use-composer-bottom-inset 테스트와 같은 방식).
    const handlers: Record<string, (event: unknown) => void> = {};
    const spy = jest.spyOn(Keyboard, 'addListener').mockImplementation(((
      event: string,
      cb: (event: unknown) => void,
    ) => {
      handlers[event] = cb;
      return { remove: jest.fn() };
    }) as unknown as typeof Keyboard.addListener);
    try {
      useAuthStore.setState({ username: 'alice' });
      mockSummary.row = summary({ my_role: 'owner' });
      const view = await render(<GroupInfoRoute />);
      await act(async () => {
        fireEvent.press(view.getByTestId('group-edit-info'));
      });
      const padding = () =>
        StyleSheet.flatten(view.getByTestId('edit-info-backdrop').props.style).paddingBottom;
      // 자판이 닫혀 있으면 예전 그대로 — 가운데 정렬에 바닥 여백이 없다.
      expect(padding()).toBe(0);

      const keyboardHeight = 336;
      await act(async () =>
        (handlers.keyboardWillShow ?? handlers.keyboardDidShow)?.({
          endCoordinates: {
            screenY: Dimensions.get('screen').height - keyboardHeight,
            height: keyboardHeight,
          },
        }),
      );
      expect(padding()).toBe(keyboardHeight);
      // 입력칸 · 저장 버튼은 그대로 창 안에 있다.
      expect(view.getByTestId('edit-desc')).toBeTruthy();
      expect(view.getByTestId('edit-info-save')).toBeTruthy();

      await act(async () => (handlers.keyboardWillHide ?? handlers.keyboardDidHide)?.(undefined));
      expect(padding()).toBe(0);
    } finally {
      spy.mockRestore();
    }
  });

  // 2026-10-29 리뷰 S6-1: 창이 자판 위 영역(작은 화면 ≈ 400pt)보다 커지면 가운데 정렬 탓에
  // 위아래로 함께 넘쳐, 포커스된 제목 칸은 화면 위로, 취소 · 저장은 자판 뒤로 숨었다.
  // 2026-11-03 Figma: 설명 칸은 평소 146, 자판이 올라와 있는 동안만 3줄(103)로 줄인다.
  it('자판이 올라와 있는 동안만 설명 칸을 3줄 높이로 줄이고, 내려가면 Figma 높이로 돌아온다', async () => {
    const handlers: Record<string, (event: unknown) => void> = {};
    const spy = jest.spyOn(Keyboard, 'addListener').mockImplementation(((
      event: string,
      cb: (event: unknown) => void,
    ) => {
      handlers[event] = cb;
      return { remove: jest.fn() };
    }) as unknown as typeof Keyboard.addListener);
    try {
      useAuthStore.setState({ username: 'alice' });
      mockSummary.row = summary({ my_role: 'owner', description: '긴 설명\n'.repeat(40) });
      const view = await render(<GroupInfoRoute />);
      await act(async () => {
        fireEvent.press(view.getByTestId('group-edit-info'));
      });
      const desc = () => StyleSheet.flatten(view.getByTestId('edit-desc').props.style);
      // 자판이 닫혀 있으면 Figma 높이 146.
      expect(desc().minHeight).toBe(146);
      expect(desc().maxHeight).toBe(146);

      await act(async () =>
        (handlers.keyboardWillShow ?? handlers.keyboardDidShow)?.({
          endCoordinates: { screenY: Dimensions.get('screen').height - 336, height: 336 },
        }),
      );
      // 3줄(한 줄 25) + 위아래 안쪽 여백(14 × 2).
      expect(desc().maxHeight).toBe(25 * 3 + 14 * 2);
      expect(desc().minHeight).toBe(25 * 3 + 14 * 2);
      // 넘친 설명은 칸 안에서 스크롤된다 — 내용은 그대로다.
      expect(view.getByTestId('edit-desc').props.value).toBe('긴 설명\n'.repeat(40));

      await act(async () => (handlers.keyboardWillHide ?? handlers.keyboardDidHide)?.(undefined));
      expect(desc().maxHeight).toBe(146);
    } finally {
      spy.mockRestore();
    }
  });

  it('초대 링크 행이 초대 화면으로 간다', async () => {
    useAuthStore.setState({ username: 'alice' });
    mockSummary.row = summary({ my_role: 'owner' });
    const view = await render(<GroupInfoRoute />);
    await act(async () => {
      fireEvent.press(view.getByTestId('group-invite'));
    });
    expect(mockPush).toHaveBeenCalledWith(inviteShareRoute('g_room'));
  });
});

/**
 * ⚠️ 회귀 (2026-08-31 제보: "그룹채팅에 핸들러가 사용자가 설정한 게 아니라 다른 게 뜬다").
 *
 * 멤버 행의 `@` 줄이 `member.username` — 서버가 발급한 난수(`uxe99po2s1p6x` 꼴) — 를
 * 그대로 찍고 있었다. 사용자가 설정(또는 가입 시 자동 발급)한 것은 **handle** 이고,
 * 친구 목록·친구 프로필은 처음부터 그걸 그린다. 그래서 같은 사람이 친구 탭과 단톡
 * 화면에서 서로 다른 `@값` 으로 보였다.
 *
 * 원인은 두 층이었다: 서버 `list_group_members` 가 handle 을 안 실었고(그래서 앱이
 * 보여 줄 것이 없었다), 앱도 `friendHandle()` 폴백 대신 username 을 직접 찍었다.
 */
describe('GroupInfoScreen · 멤버 @고유번호', () => {
  it('사용자가 설정한 handle 을 그린다 — username 이 아니다', async () => {
    useAuthStore.setState({ username: 'carol', nickname: '캐롤' });
    const view = await render(<GroupInfoRoute />);

    expect(view.getByText('@alice_id')).toBeTruthy();
    expect(view.getByText('@bob_id')).toBeTruthy();
    // 난수 username 이 화면에 남으면 안 된다.
    expect(view.queryByText('@alice')).toBeNull();
    expect(view.queryByText('@bob')).toBeNull();

    await view.unmount();
  });

  it('handle 이 없는 레거시 행만 username 으로 폴백한다', async () => {
    useAuthStore.setState({ username: 'alice', nickname: '앨리스' });
    const view = await render(<GroupInfoRoute />);

    // carol 은 handle 이 null 이라 username 이 그대로 쓰인다(친구 목록과 같은 규칙).
    expect(view.getByText('@carol')).toBeTruthy();

    await view.unmount();
  });
});

describe('단톡방 정보 · 강퇴 중복 방지', () => {
  it('강퇴가 끝나기 전에 다시 눌러도 강퇴 흐름은 한 번만 돈다', async () => {
    useAuthStore.setState({ username: 'alice', nickname: '앨리스' });
    mockSummary.row = summary({ my_role: 'owner', owner_username: 'alice' });
    mockSendLeaveNotice.mockClear();
    mockSendKickBlast.mockReset();
    // 폐기 지시가 아직 안 끝났다 — 행이 사라지기 전 상태.
    mockSendKickBlast.mockReturnValue(new Promise(() => {}));
    const view = await render(<GroupInfoRoute />);

    await act(async () => fireEvent.press(view.getByTestId('kick-carol')));
    const confirm = (alertSpy.mock.calls[0][2] as AlertButton[]).find((b) => b.text === 'Confirm');
    await act(async () => confirm?.onPress?.());
    // 다시 누르면 확인 창이 또 뜨지 않고, 앞서 뜬 확인 창을 한 번 더 눌러도 무시된다.
    await act(async () => fireEvent.press(view.getByTestId('kick-carol')));
    await act(async () => confirm?.onPress?.());

    expect(alertSpy).toHaveBeenCalledTimes(1);
    expect(mockSendLeaveNotice).toHaveBeenCalledTimes(1);
    expect(mockSendKickBlast).toHaveBeenCalledTimes(1);
  });

  it('연달아 두 명을 강퇴하다 앞사람 삭제만 실패하면, 그 사람만 다시 강퇴할 수 있다', async () => {
    useAuthStore.setState({ username: 'alice', nickname: '앨리스' });
    mockSummary.row = summary({ my_role: 'owner', owner_username: 'alice' });
    mockSendKickBlast.mockReset();
    mockSendKickBlast.mockResolvedValue({ delivered: true });
    mockRemoveMemberAsync.mockReset();
    mockRemoveMemberAsync.mockImplementation((...a: unknown[]) =>
      (a[0] as { username: string }).username === 'carol'
        ? Promise.reject(new Error('delete failed'))
        : Promise.resolve({}),
    );
    const view = await render(<GroupInfoRoute />);
    const confirmLast = async () => {
      const buttons = alertSpy.mock.calls[alertSpy.mock.calls.length - 1][2] as AlertButton[];
      await act(async () => buttons.find((b) => b.text === 'Confirm')?.onPress?.());
    };

    await act(async () => fireEvent.press(view.getByTestId('kick-carol')));
    await confirmLast();
    await act(async () => fireEvent.press(view.getByTestId('kick-bob')));
    await confirmLast();
    // 두 요청이 끝날 때까지 기다린다.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(mockRemoveMemberAsync).toHaveBeenCalledTimes(2);
    alertSpy.mockClear();

    // 실패한 carol 은 잠금이 풀려 확인 창이 다시 뜬다(예전엔 마지막 호출의 콜백만 남아 영영 잠겼다).
    await act(async () => fireEvent.press(view.getByTestId('kick-carol')));
    expect(alertSpy).toHaveBeenCalledTimes(1);
    // 성공한 bob 은 목록에서 빠질 때까지 잠긴 채로 둔다.
    await act(async () => fireEvent.press(view.getByTestId('kick-bob')));
    expect(alertSpy).toHaveBeenCalledTimes(1);
  });
});

describe('단톡방 정보 · 강퇴한 방장 화면의 안내 줄 (2026-10-21)', () => {
  // 강퇴 알림은 남은 멤버에게 신호로 가지만 내가 보낸 신호는 내 화면에 그려지지 않는다 —
  // 방장만 "OOO님이 내보내졌습니다" 를 못 봤다(실기기). 성공했을 때만 직접 남긴다.
  it('강퇴가 성공하면 내 화면에도 줄을 남기고, 실패하면 남기지 않는다', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { useSystemNoticeStore } = require('@/features/chats/system-notice-store');
    useSystemNoticeStore.setState({ byRoom: {} });
    useAuthStore.setState({ username: 'alice', nickname: '앨리스' });
    mockSummary.row = summary({ my_role: 'owner', owner_username: 'alice' });
    mockSendKickBlast.mockReset();
    mockSendKickBlast.mockResolvedValue({ delivered: true });
    mockRemoveMemberAsync.mockReset();
    mockRemoveMemberAsync.mockImplementation((...a: unknown[]) =>
      (a[0] as { username: string }).username === 'carol'
        ? Promise.resolve({})
        : Promise.reject(new Error('delete failed')),
    );
    const view = await render(<GroupInfoRoute />);
    const confirmLast = async () => {
      const buttons = alertSpy.mock.calls[alertSpy.mock.calls.length - 1][2] as AlertButton[];
      await act(async () => buttons.find((b) => b.text === 'Confirm')?.onPress?.());
    };

    await act(async () => fireEvent.press(view.getByTestId('kick-carol')));
    await confirmLast();
    await act(async () => fireEvent.press(view.getByTestId('kick-bob')));
    await confirmLast();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const texts = (useSystemNoticeStore.getState().byRoom['g_room'] ?? []).map(
      (n: { text: string }) => n.text,
    );
    expect(texts).toEqual([expect.stringContaining('내보내졌습니다')]);
    expect(texts[0]).not.toContain('bob');
  });
});

describe('참가자 프로필 사진', () => {
  it('사진이 있는 멤버는 사진, 없는 멤버는 이니셜 — 친구 여부와 상관없다', async () => {
    mockMembers.data = [
      { ...MEMBERS[0]!, profile_image_url: '/static/profiles/alice.jpg?v=1' },
      MEMBERS[1]!,
    ];
    const view = await render(<GroupInfoRoute />);
    const image = view.getByTestId('member-avatar-image-alice');
    const [source] = [image.props.source as unknown].flat() as { uri: string }[];
    expect(source?.uri).toMatch(/\/static\/profiles\/alice\.jpg\?v=1$/);
    expect(view.queryByTestId('member-avatar-image-bob')).toBeNull();
  });

  it('명부의 사진 주소를 앱 공용 사진 저장소에 넣는다(채팅방 아바타가 바로 쓴다)', async () => {
    mockMembers.data = [{ ...MEMBERS[2]!, profile_image_url: '/static/profiles/carol.jpg' }];
    await render(<GroupInfoRoute />);
    expect(useUserAvatarStore.getState().known.carol?.url).toBe('/static/profiles/carol.jpg');
  });
});
