/**
 * 친구 프로필 — 대화는 친구일 때만 새로 시작하고, 친구가 아니면 그 자리에서 바로 친구 추가.
 *
 * 프로필은 친구 검색 · 채팅방 참여자 · 말풍선 아바타에서도 열린다. 예전엔 관계를 보지 않고
 * 늘 Start Conversation · Delete Contact 를 그려서, 친구가 아닌 사람과도 대화가 열렸다.
 *
 * 2026-10-27 한쪽 추가 · 비공개 · 차단: 관계마다 버튼이 다르다(친구 · 추가함 · 요청됨 · 나를
 * 추가함 · 받은 요청 · 없음 · 차단함). 옛 서버(`useSocialCapability` 거짓)면 예전 화면 그대로다 —
 * 차단 · 추가 취소 · 요청 취소 버튼이 없고, 친구 삭제는 양쪽 삭제(`DELETE /friends/{id}`)다.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render } from '@testing-library/react-native';
import React from 'react';

import FriendProfileRoute from '@/app/(app)/friend/[friendId]';
import { FriendProfileView } from '@/features/friends/components/friend-profile-view';
import { FRIEND_RELATION, type FriendRelation } from '@/features/friends/friend-relation';
import { useNewFollowerSeenStore } from '@/features/friends/new-follower-seen';
import { PEER_MODULE_STATE } from '@/features/module/option-b/peer-module-presence';
import { hasRowMark } from '@/features/friends/request-row-marks';
import { useLanguageStore } from '@/features/i18n/language-store';

const BOB = {
  user_id: 'id-bob',
  username: 'u0bob00000bob',
  handle: 'user_bob',
  nickname: '밥',
  is_online: false,
};

let mockParams: { friendId: string } = { friendId: BOB.user_id };
let mockProfile: Record<string, unknown> = { ...BOB };
let mockFriends: unknown[] | undefined = [];
let mockSent: unknown[] | undefined = [];
let mockReceived: unknown[] | undefined = [];
let mockBlocks: unknown[] | undefined = [];
let mockCapable = false;
let mockSecretPhase = 'idle';
const mockFollow = jest.fn();
const mockAccept = jest.fn();
const mockReject = jest.fn();
const mockRemove = jest.fn();
const mockUnfollow = jest.fn();
const mockBlock = jest.fn();
const mockUnblock = jest.fn();
const mockReport = jest.fn();

jest.mock('expo-router', () => ({
  router: { back: jest.fn(), push: jest.fn(), replace: jest.fn(), dismissTo: jest.fn() },
  useLocalSearchParams: () => mockParams,
}));
jest.mock('@/api/hooks/useFriends', () => {
  const mutation = (fn: jest.Mock) => ({ mutate: fn, isPending: false });
  return {
    useFriendProfile: () => ({ data: mockProfile, isLoading: false, isError: false }),
    useFriends: () => ({ data: mockFriends }),
    useSentFriendRequests: () => ({ data: mockSent }),
    useFriendRequests: () => ({ data: mockReceived }),
    useBlocks: () => ({ data: mockBlocks, isError: false }),
    useRemoveFriend: () => mutation(mockRemove),
    useFollow: () => mutation(mockFollow),
    useAcceptFriendRequest: () => mutation(mockAccept),
    useRejectFriendRequest: () => mutation(mockReject),
    useUnfollow: () => mutation(mockUnfollow),
    useBlockUser: () => mutation(mockBlock),
    useUnblockUser: () => mutation(mockUnblock),
    useReportUser: () => mutation(mockReport),
  };
});
jest.mock('@/api/hooks/useProfile', () => ({
  useMe: () => ({ data: mockCapable ? { features: ['user_report'] } : {} }),
}));
jest.mock('@/features/friends/use-social-capability', () => ({
  ...jest.requireActual('@/features/friends/use-social-capability'),
  useSocialCapability: () => mockCapable,
}));
jest.mock('@/features/chats/use-start-secret-conversation', () => ({
  useStartSecretConversation: () => ({ isPending: false, start: jest.fn() }),
}));
jest.mock('@/features/module/option-b/peer-module-presence', () => ({
  ...jest.requireActual('@/features/module/option-b/peer-module-presence'),
  usePeerModuleDeviceState: () => 'unknown',
}));
jest.mock('@/features/module/option-b/secret-module-store', () => ({
  useSecretModuleStore: (select: (state: { phase: string }) => unknown) =>
    select({ phase: mockSecretPhase }),
}));
jest.mock('@/store/auth-store', () => ({
  useAuthStore: (select: (state: { username: string }) => unknown) =>
    select({ username: 'u0me0000000me' }),
}));

function request(over: Record<string, unknown> = {}) {
  return {
    request_id: 'req-bob',
    from_user_id: BOB.username,
    username: BOB.username,
    handle: BOB.handle,
    nickname: BOB.nickname,
    status: 'pending',
    ...over,
  };
}

async function renderRoute() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <FriendProfileRoute />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mockParams = { friendId: BOB.user_id };
  mockProfile = { ...BOB };
  mockFriends = [];
  mockSent = [];
  mockReceived = [];
  mockBlocks = [];
  mockCapable = false;
  mockSecretPhase = 'idle';
  for (const fn of [
    mockFollow,
    mockAccept,
    mockReject,
    mockRemove,
    mockUnfollow,
    mockBlock,
    mockUnblock,
    mockReport,
  ]) {
    fn.mockClear();
  }
});

describe('친구 프로필 · 친구일 때만 대화 시작', () => {
  it('친구가 아니면 대화 시작 · 삭제 대신 친구 추가가 뜨고, 누르면 요청을 보낸다', async () => {
    const view = await renderRoute();

    expect(view.queryByTestId('start-conversation')).toBeNull();
    expect(view.queryByTestId('remove-friend')).toBeNull();
    expect(view.getByTestId('friend-only-chat-hint')).toBeTruthy();
    // 옛 서버 — 예전 문구 그대로.
    expect(view.getByTestId('add-friend')).toHaveTextContent('Add Friend');

    await fireEvent.press(view.getByTestId('add-friend'));

    expect(mockFollow).toHaveBeenCalledTimes(1);
    expect(mockFollow.mock.calls[0][0]).toBe(BOB.username);
  });

  it('상대가 먼저 보낸 요청이 있으면 수락 버튼 — 누르면 그 요청을 수락한다', async () => {
    mockReceived = [request()];
    const view = await renderRoute();

    expect(view.queryByTestId('add-friend')).toBeNull();
    expect(view.getByTestId('friend-only-chat-hint')).toHaveTextContent(
      'Accept their request to start a conversation.',
    );
    await fireEvent.press(view.getByTestId('accept-friend'));

    expect(mockAccept).toHaveBeenCalledTimes(1);
    expect(mockAccept.mock.calls[0][0]).toEqual({ requestId: 'req-bob' });
    expect(mockFollow).not.toHaveBeenCalled();
  });

  it('받은 요청은 거절도 된다 — 그 요청 id 로', async () => {
    mockReceived = [request()];
    const view = await renderRoute();

    await fireEvent.press(view.getByTestId('decline-friend'));

    expect(mockReject).toHaveBeenCalledTimes(1);
    expect(mockReject.mock.calls[0][0]).toEqual({ requestId: 'req-bob' });
  });

  it('이미 요청을 보냈으면 누를 수 없는 Request Sent', async () => {
    mockSent = [request()];
    const view = await renderRoute();

    expect(view.getByTestId('friend-request-sent')).toBeTruthy();
    // 옛 서버에는 요청 취소가 없다 — 누를 수 없다.
    expect(view.getByTestId('friend-request-sent').props.accessibilityState.disabled).toBe(true);
    expect(view.queryByTestId('add-friend')).toBeNull();
    expect(view.queryByTestId('start-conversation')).toBeNull();
  });

  it('친구면 지금처럼 대화 시작 · 친구 삭제 (username 으로 열어도 같다)', async () => {
    mockFriends = [{ ...BOB }];
    mockParams = { friendId: BOB.username };
    const view = await renderRoute();

    expect(view.getByTestId('start-conversation')).toBeTruthy();
    expect(view.getByTestId('remove-friend')).toBeTruthy();
    expect(view.queryByTestId('add-friend')).toBeNull();
  });

  it('친구 목록을 아직 못 받았으면 아무 버튼도 그리지 않는다', async () => {
    mockFriends = undefined;
    const view = await renderRoute();

    expect(view.queryByTestId('start-conversation')).toBeNull();
    expect(view.queryByTestId('add-friend')).toBeNull();
    expect(view.queryByTestId('remove-friend')).toBeNull();
    // 화면을 빠져나가는 길은 남아 있어야 한다.
    expect(view.getByTestId('profile-back')).toBeTruthy();
  });
});

describe('친구 프로필 · 옛 서버 (2026-10-27 이전 동작 그대로)', () => {
  it('친구 삭제는 양쪽 삭제(DELETE /friends) 이고 차단 버튼이 없다', async () => {
    mockFriends = [{ ...BOB }];
    const view = await renderRoute();

    expect(view.queryByTestId('block-user')).toBeNull();
    expect(view.queryByTestId('report-user')).toBeNull();
    await fireEvent.press(view.getByTestId('remove-friend'));
    await fireEvent.press(view.getByTestId('delete-contact-confirm'));

    expect(mockRemove).toHaveBeenCalledWith(BOB.user_id, expect.anything());
    expect(mockUnfollow).not.toHaveBeenCalled();
  });
});

describe('친구 프로필 · 관계별 버튼 (새 서버)', () => {
  beforeEach(() => {
    mockCapable = true;
  });

  it('친구 — 대화 시작(비밀 포함) · 친구 삭제 = 내 줄만 지우기 · 차단, 모듈 배지', async () => {
    mockFriends = [{ ...BOB }];
    mockSecretPhase = 'ready';
    const view = await renderRoute();

    expect(view.getByTestId('peer-module-badge')).toBeTruthy();
    expect(view.getByTestId('block-user')).toBeTruthy();
    await fireEvent.press(view.getByTestId('start-conversation'));
    expect(view.getByTestId('open-secret-chat')).toBeTruthy();

    await fireEvent.press(view.getByTestId('remove-friend'));
    await fireEvent.press(view.getByTestId('delete-contact-confirm'));
    expect(mockUnfollow).toHaveBeenCalledTimes(1);
    expect(mockUnfollow.mock.calls[0][0]).toBe(BOB.username);
    expect(mockRemove).not.toHaveBeenCalled();
  });

  it('친구 삭제가 성공하면 남은 상대 줄을 "이미 본 사람" 으로 적는다 — 방금 지운 사람을 새 요청으로 다시 알리지 않게', async () => {
    // 내 줄만 지우므로 상대의 줄(follow-{상대}-{나})이 받은 줄로 돌아온다. 비공개면 Contact Request
    // 모달, 공개면 친구 탭 배지가 그 사람을 새로 알리던 것을 막는다.
    useNewFollowerSeenStore.getState().reset();
    mockFriends = [{ ...BOB }];
    mockUnfollow.mockImplementation((_username: string, opts: { onSuccess: () => void }) =>
      opts.onSuccess(),
    );
    const view = await renderRoute();
    try {
      await fireEvent.press(view.getByTestId('remove-friend'));
      await fireEvent.press(view.getByTestId('delete-contact-confirm'));

      const state = useNewFollowerSeenStore.getState();
      expect(state.account).toBe('u0me0000000me');
      // 그 줄은 아직 받은 목록에 없다 — "지금 있는 그 줄" 로 미리 적는다. 상대가 나중에 추가를
      // 취소했다가 다시 보낸 요청(같은 id · 새 줄)은 가리키지 않는다.
      const requestId = `follow-${BOB.username}-u0me0000000me`;
      expect(
        hasRowMark(state.seen, { request_id: requestId, created_at: '2026-10-01T00:00:00Z' }),
      ).toBe(true);
      const later = new Date(Date.now() + 60 * 60 * 1000).toISOString();
      expect(hasRowMark(state.seen, { request_id: requestId, created_at: later })).toBe(false);
    } finally {
      await view.unmount();
      mockUnfollow.mockReset();
    }
  });

  it('친구 삭제가 실패하면 적지 않는다', async () => {
    useNewFollowerSeenStore.getState().reset();
    mockFriends = [{ ...BOB }];
    mockUnfollow.mockImplementation((_username: string, opts: { onError: () => void }) =>
      opts.onError(),
    );
    const view = await renderRoute();
    try {
      await fireEvent.press(view.getByTestId('remove-friend'));
      await fireEvent.press(view.getByTestId('delete-contact-confirm'));
      expect(useNewFollowerSeenStore.getState().seen.entries).toHaveLength(0);
    } finally {
      await view.unmount();
      mockUnfollow.mockReset();
    }
  });

  it('추가함 — 일반 대화만 · 서로 추가 안내 · 추가 취소 · 차단, 모듈 배지 없음', async () => {
    mockSent = [request({ request_id: 'follow-me-bob', follow_state: 'following' })];
    // 내 모듈이 준비돼 있어도 비밀 대화는 서로 추가한 친구에게만.
    mockSecretPhase = 'ready';
    const view = await renderRoute();

    expect(view.getByTestId('secret-mutual-hint')).toHaveTextContent(
      'Add each other to use secret chats.',
    );
    expect(view.queryByTestId('peer-module-badge')).toBeNull();
    expect(view.queryByTestId('remove-friend')).toBeNull();
    expect(view.queryByTestId('add-friend')).toBeNull();
    expect(view.getByTestId('block-user')).toBeTruthy();

    await fireEvent.press(view.getByTestId('start-conversation'));
    expect(view.getByTestId('open-normal-chat')).toBeTruthy();
    expect(view.queryByTestId('open-secret-chat')).toBeNull();
  });

  it('추가함 — 추가 취소는 확인 창을 거쳐 내 줄을 지운다', async () => {
    mockSent = [request({ request_id: 'follow-me-bob', follow_state: 'following' })];
    const view = await renderRoute();

    await fireEvent.press(view.getByTestId('unfollow-user'));
    expect(mockUnfollow).not.toHaveBeenCalled();
    await fireEvent.press(view.getByTestId('confirm-unfollow-confirm'));

    expect(mockUnfollow).toHaveBeenCalledTimes(1);
    expect(mockUnfollow.mock.calls[0][0]).toBe(BOB.username);
  });

  it('요청됨 — 누르면 확인 뒤 요청 취소', async () => {
    mockSent = [request({ request_id: 'follow-me-bob', follow_state: 'pending' })];
    const view = await renderRoute();

    const pill = view.getByTestId('friend-request-sent');
    expect(pill).toHaveTextContent('Requested');
    expect(pill.props.accessibilityState.disabled).toBe(false);
    expect(view.queryByTestId('start-conversation')).toBeNull();

    await fireEvent.press(pill);
    await fireEvent.press(view.getByTestId('confirm-cancel-request-confirm'));

    expect(mockUnfollow).toHaveBeenCalledTimes(1);
    expect(mockUnfollow.mock.calls[0][0]).toBe(BOB.username);
  });

  it('나를 추가함 — 나도 추가 + 메시지 · 차단, 대화 시작 시트는 없다', async () => {
    mockReceived = [request({ request_id: 'follow-bob-me', follow_state: 'following' })];
    const view = await renderRoute();

    expect(view.queryByTestId('start-conversation')).toBeNull();
    expect(view.queryByTestId('accept-friend')).toBeNull();
    expect(view.getByTestId('message-user')).toBeTruthy();
    expect(view.getByTestId('block-user')).toBeTruthy();
    expect(view.getByTestId('follow-back')).toHaveTextContent('Add Back');

    await fireEvent.press(view.getByTestId('follow-back'));
    expect(mockFollow).toHaveBeenCalledTimes(1);
    expect(mockFollow.mock.calls[0][0]).toBe(BOB.username);
  });

  it('나를 추가함 한국어 — 상대가 먼저 추가했으니 "나도 추가"', async () => {
    useLanguageStore.setState({ language: 'ko' });
    mockReceived = [request({ request_id: 'follow-bob-me', follow_state: 'following' })];
    const view = await renderRoute();
    try {
      expect(view.getByTestId('follow-back')).toHaveTextContent('나도 추가');
    } finally {
      // 언어를 되돌리기 전에 내린다 — 떠 있는 화면이 act 밖에서 다시 그려지지 않게.
      await view.unmount();
      useLanguageStore.setState({ language: 'en' });
    }
  });

  it('없음 — 공개 계정이면 "추가", 비공개 계정이면 "요청" + 비공개 표시', async () => {
    const view = await renderRoute();
    expect(view.getByTestId('add-friend')).toHaveTextContent('Add');
    expect(view.queryByTestId('private-account-badge')).toBeNull();
    // 친구가 아니면 모듈 배지가 없다.
    expect(view.queryByTestId('peer-module-badge')).toBeNull();
    await view.unmount();

    mockProfile = { ...BOB, is_private: true };
    const privateView = await renderRoute();
    expect(privateView.getByTestId('add-friend')).toHaveTextContent('Request');
    expect(privateView.getByTestId('private-account-badge')).toBeTruthy();
  });

  it('없음 한국어 — 추가 / 요청 · 비공개 계정', async () => {
    useLanguageStore.setState({ language: 'ko' });
    mockProfile = { ...BOB, is_private: true };
    const view = await renderRoute();
    try {
      expect(view.getByTestId('add-friend')).toHaveTextContent('요청');
      expect(view.getByTestId('private-account-badge')).toHaveTextContent('비공개 계정');
    } finally {
      // 언어를 되돌리기 전에 내린다 — 떠 있는 화면이 act 밖에서 다시 그려지지 않게.
      await view.unmount();
      useLanguageStore.setState({ language: 'en' });
    }
  });

  it('차단함 — 차단 해제만 남고, 확인 뒤 해제한다', async () => {
    mockBlocks = [{ user_id: BOB.username, username: BOB.username, handle: BOB.handle }];
    const view = await renderRoute();

    expect(view.queryByTestId('add-friend')).toBeNull();
    expect(view.queryByTestId('start-conversation')).toBeNull();
    expect(view.queryByTestId('block-user')).toBeNull();

    await fireEvent.press(view.getByTestId('unblock-user'));
    await fireEvent.press(view.getByTestId('confirm-unblock-confirm'));
    expect(mockUnblock).toHaveBeenCalledTimes(1);
    expect(mockUnblock.mock.calls[0][0]).toBe(BOB.username);
  });

  it('서버가 프로필에 "내가 차단했다" 를 실으면 차단 목록 없이도 차단 화면', async () => {
    mockBlocks = undefined;
    mockProfile = { ...BOB, blocked_by_me: true, follow_relation: 'blocked' };
    const view = await renderRoute();

    expect(view.getByTestId('unblock-user')).toBeTruthy();
    expect(view.queryByTestId('add-friend')).toBeNull();
  });

  it('차단 목록을 아직 못 받았으면 친구가 아닌 사람에게 아무 버튼도 그리지 않는다', async () => {
    mockBlocks = undefined;
    const view = await renderRoute();

    expect(view.queryByTestId('add-friend')).toBeNull();
    expect(view.queryByTestId('unblock-user')).toBeNull();
  });

  it('차단 — 확인 창을 거쳐 차단한다', async () => {
    mockFriends = [{ ...BOB }];
    const view = await renderRoute();

    await fireEvent.press(view.getByTestId('block-user'));
    expect(mockBlock).not.toHaveBeenCalled();
    await fireEvent.press(view.getByTestId('confirm-block-confirm'));

    expect(mockBlock).toHaveBeenCalledTimes(1);
    expect(mockBlock.mock.calls[0][0]).toBe(BOB.username);
  });
});

/**
 * 확인 창은 관계가 바뀌면 닫힌다 — 리뷰 지적(2026-10-29). 예전에는 요청 취소 창을 띄운 사이 상대가
 * 수락해 친구가 돼도 창이 그대로라, 확인하면 방금 생긴 친구 관계의 내 줄을 지웠다(친구 삭제 뒤의
 * "이미 본 사람" 기록도 건너뛰어 상대가 새 사람처럼 다시 떴다).
 */
describe('친구 프로필 · 신고 (2026-12-10)', () => {
  beforeEach(() => {
    mockCapable = true;
  });

  async function reportWithBlock() {
    const view = await renderRoute();
    await fireEvent.press(view.getByTestId('report-user'));
    await fireEvent.press(view.getByTestId('report-reason-spam'));
    await fireEvent.press(view.getByTestId('report-block'));
    await fireEvent.press(view.getByTestId('report-submit'));
    expect(mockReport.mock.calls[0][0]).toEqual({
      username: BOB.username,
      reason: 'spam',
      detail: '',
    });
    return view;
  }

  it('신고가 들어간 뒤에 시트를 닫고 차단한다', async () => {
    mockReport.mockImplementationOnce((_input: unknown, opts: { onSuccess: () => void }) => {
      expect(mockBlock).not.toHaveBeenCalled();
      opts.onSuccess();
    });
    const view = await reportWithBlock();

    expect(mockBlock.mock.calls[0][0]).toBe(BOB.username);
    expect(view.queryByTestId('report-user-sheet')).toBeNull();
  });

  it('신고가 실패하면 차단하지 않고 시트를 열어 둔다', async () => {
    mockReport.mockImplementationOnce((_input: unknown, opts: { onError: (e: Error) => void }) =>
      opts.onError(new Error('network')),
    );
    const view = await reportWithBlock();

    expect(mockBlock).not.toHaveBeenCalled();
    expect(view.getByTestId('report-user-sheet')).toBeTruthy();
  });
});

describe('친구 프로필 · 관계가 바뀌면 확인 창을 닫는다', () => {
  beforeEach(() => {
    mockCapable = true;
  });

  it('요청 취소 창을 띄운 사이 상대가 수락해 친구가 되면 창이 닫히고 아무것도 지우지 않는다', async () => {
    const client = new QueryClient();
    const tree = () => (
      <QueryClientProvider client={client}>
        <FriendProfileRoute />
      </QueryClientProvider>
    );
    mockSent = [request({ request_id: 'follow-me-bob', follow_state: 'pending' })];
    const view = await render(tree());
    await fireEvent.press(view.getByTestId('friend-request-sent'));
    expect(view.getByTestId('confirm-cancel-request-dialog')).toBeTruthy();

    // 상대가 수락 — 실시간 동기화로 목록이 바뀐다.
    mockSent = [];
    mockFriends = [{ ...BOB }];
    await view.rerender(tree());

    expect(view.queryByTestId('confirm-cancel-request-dialog')).toBeNull();
    expect(view.getByTestId('remove-friend')).toBeTruthy();
    expect(mockUnfollow).not.toHaveBeenCalled();
    await view.unmount();
  });

  it('추가 취소 창을 띄운 사이 상대가 비공개로 바꿔 요청됨이 되면 창이 닫힌다', async () => {
    const client = new QueryClient();
    const tree = () => (
      <QueryClientProvider client={client}>
        <FriendProfileRoute />
      </QueryClientProvider>
    );
    mockSent = [request({ request_id: 'follow-me-bob', follow_state: 'following' })];
    const view = await render(tree());
    await fireEvent.press(view.getByTestId('unfollow-user'));
    expect(view.getByTestId('confirm-unfollow-dialog')).toBeTruthy();

    mockSent = [request({ request_id: 'follow-me-bob', follow_state: 'pending' })];
    await view.rerender(tree());

    expect(view.queryByTestId('confirm-unfollow-dialog')).toBeNull();
    expect(mockUnfollow).not.toHaveBeenCalled();
    await view.unmount();
  });
});

describe('FriendProfileView · 확인 창과 관계', () => {
  const tree = (relation: FriendRelation, busy: boolean, onUnfollow: jest.Mock) => (
    <FriendProfileView
      profile={{ ...BOB, is_private: true }}
      isLoading={false}
      errorMessage={null}
      secretAvailable={false}
      peerModuleState={PEER_MODULE_STATE.unknown}
      relation={relation}
      socialCapable
      onBack={() => {}}
      onOpenNormalChat={() => {}}
      onOpenSecretChat={() => {}}
      onUnfollow={onUnfollow}
      relationBusy={busy}
    />
  );

  it('진행 중에는 관계가 바뀌어도 창을 닫지 않는다 — 끝난 뒤에 맞지 않으면 닫는다', async () => {
    const onUnfollow = jest.fn();
    const view = await render(tree(FRIEND_RELATION.requested, false, onUnfollow));
    await fireEvent.press(view.getByTestId('friend-request-sent'));
    await fireEvent.press(view.getByTestId('confirm-cancel-request-confirm'));
    expect(onUnfollow).toHaveBeenCalledTimes(1);

    // 요청 취소가 나가는 중에 목록이 먼저 바뀌었다 — 실패하면 창이 열려 있어야 하므로 아직 둔다.
    await view.rerender(tree(FRIEND_RELATION.none, true, onUnfollow));
    expect(view.getByTestId('confirm-cancel-request-dialog')).toBeTruthy();

    // 끝났는데 관계가 맞지 않는다 — 닫는다.
    await view.rerender(tree(FRIEND_RELATION.none, false, onUnfollow));
    expect(view.queryByTestId('confirm-cancel-request-dialog')).toBeNull();
    await view.unmount();
  });

  it('관계가 그대로면 창은 열린 채다', async () => {
    const onUnfollow = jest.fn();
    const view = await render(tree(FRIEND_RELATION.requested, false, onUnfollow));
    await fireEvent.press(view.getByTestId('friend-request-sent'));
    await view.rerender(tree(FRIEND_RELATION.requested, false, onUnfollow));
    expect(view.getByTestId('confirm-cancel-request-dialog')).toBeTruthy();
    await view.unmount();
  });
});
