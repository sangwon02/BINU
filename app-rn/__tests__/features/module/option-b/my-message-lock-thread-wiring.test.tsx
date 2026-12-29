/**
 * 내 메시지 잠금 · 비밀방 스레드 → 채팅 설정 시트 배선 (2026-11-05 상단바에서 옮겨 옴).
 *
 * 시트는 prop 을 받아 그리기만 하므로, 시트만 봐서는 스레드가 진짜 상태와 토글을 넘기는지
 * 알 수 없다. 여기서는 **실제 스레드 · 실제 시트 · 실제 `useCopresenceSetting`** 을 올리고
 * 네트워크 표면만 갈아끼운다. 이 기능에서 가장 나쁜 상태는 "켠 줄 알았는데 안 켜져 있는"
 * 것이다 — 상단바 상태줄과 시트 스위치가 같은 값을 말해야 하고, 서버가 거절하면 둘 다
 * 되돌아가야 한다.
 */

jest.mock('@/features/chats/use-room-policy', () => ({
  useRoomPolicy: () => ({
    disappearAfterSec: 0,
    readReceiptEnabled: true,
    tapToRevealEnabled: false,
    blockDownload: false,
    screenLockRequired: false,
  }),
}));
jest.mock('@/features/friends/use-avatar-resolver', () => ({
  useAvatarResolver: () => () => null,
}));
jest.mock('@/features/friends/use-display-name', () => ({
  useDisplayName: () => (username: string) => username,
  useRoomDisplayName: () => (username: string) => username,
}));
jest.mock('@/api/hooks/useFriends', () => ({
  useFriends: () => ({ data: [] }),
}));
jest.mock('@/features/chats/use-read-receipts', () => ({
  useReadReceipts: () => () => 0,
  latestTimestamp: () => 0,
  peerMessagesOf: () => [],
}));
jest.mock('@/api/hooks/useConversations', () => ({
  useConversationList: () => ({
    list: [
      {
        conversation_id: 'sg-a',
        type: 'group',
        title: '비밀팟',
        participant_user_ids: ['alice', 'bob'],
        unread_count: 0,
        notice: null,
        my_role: 'owner',
        owner_username: 'alice',
      },
    ],
  }),
  useConversations: () => ({ data: [] }),
}));
jest.mock('@/features/chats/disappearing-messages', () => ({
  useDisappearOnSend: () => () => undefined,
  deleteDisappearedMessage: jest.fn(),
  parseDisappearSeconds: () => 0,
  parseDisappearIsSecret: () => true,
  DISAPPEAR_SIGNAL: 'disappear',
}));
jest.mock('@/features/media/use-screen-capture-guard', () => ({
  useScreenCaptureGuard: () => undefined,
}));
jest.mock('@/api/hooks/useMessages', () => ({
  usePostSignal: () => ({ mutate: jest.fn() }),
}));
jest.mock('@/features/chats/use-message-reactions', () => ({
  useReactionsFor: () => ({}),
  useToggleReaction: () => jest.fn(),
  useReactionToggler: () => jest.fn(),
}));
jest.mock('@/api/ws/socket-client', () => ({
  chatSocket: {
    connect: jest.fn(),
    onType: jest.fn(() => () => {}),
    onEvent: jest.fn(() => () => {}),
    send: jest.fn(),
  },
}));
jest.mock('@/features/module/option-b/use-room-presence', () => ({
  useRoomKAuthorPresence: () => undefined,
}));
jest.mock('@/features/chats/use-room-presence', () => ({
  useRoomPresence: () => undefined,
}));
jest.mock('@/features/chats/use-secret-direct-presence', () => ({
  useSecretDirectPresence: () => undefined,
}));
jest.mock('@/features/chats/use-peer-presence', () => ({
  usePeerPresence: () => 'unknown',
}));
jest.mock('@/features/chats/use-exit-on-blast', () => ({
  useExitOnBlast: () => undefined,
}));
jest.mock('@/features/module/option-b/use-secret-group', () => ({
  useSecretGroup: () => ({
    messages: [],
    members: ['alice', 'bob'],
    sendMessage: jest.fn(async () => 'sent-id'),
    sendMediaMessage: jest.fn(async () => undefined),
    retryMessage: jest.fn(async () => undefined),
    markRead: jest.fn(() => undefined),
    inviteMember: jest.fn(async () => ({ delivered: [] })),
    leaveGroup: jest.fn(async () => undefined),
  }),
}));
jest.mock('@/features/module/option-b/use-secret-conversation', () => ({
  useSecretConversation: () => ({
    messages: [],
    sendMessage: jest.fn(async () => 'sent-id'),
    sendMediaMessage: jest.fn(async () => undefined),
    retryMessage: jest.fn(async () => undefined),
    markRead: jest.fn(() => undefined),
  }),
}));
jest.mock('@/features/chats/use-normal-large-video-send', () => ({
  useNormalLargeVideoSend: () => ({
    progress: null,
    progressKey: null,
    error: null,
    failureReason: null,
    readFailureReason: () => null,
    prepareLargeVideo: jest.fn(async () => null),
  }),
}));
jest.mock('@/features/chats/components/secret-pin-section', () => ({
  SecretPinSection: () => null,
}));
jest.mock('@/features/chats/secret-blast', () => ({
  canBlastConversation: async () => false,
  blastSecretConversation: jest.fn(),
}));

// 서버만 갈아끼운다 — 조회값과 토글 실패를 테스트마다 정한다.
const mockServer: { required: boolean; failPut: boolean } = { required: false, failPut: false };
const mockRequest = jest.fn(async (_path: string, options?: { method?: string }) => {
  if (options?.method === 'PUT') {
    if (mockServer.failPut) throw new Error('offline');
    return {};
  }
  return { copresence_required: mockServer.required };
});
jest.mock('@/api/client', () => ({
  ...jest.requireActual('@/api/client'),
  // 팩토리가 위 상수보다 먼저 돈다 — 호출 시점에 읽는다.
  apiClient: {
    request: (path: string, options?: { method?: string }) => mockRequest(path, options),
  },
}));

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import React, { createElement, type ReactElement, type ReactNode } from 'react';
import { Alert } from 'react-native';

import { useCopresenceStore } from '@/features/chats/copresence-lock-store';
import { SecretE2eeChatThread } from '@/features/module/option-b/components/secret-chat-thread-e2ee';
import { SecretE2eeGroupThread } from '@/features/module/option-b/components/secret-group-thread-e2ee';
import { useAuthStore } from '@/store/auth-store';

const GROUP_ROOM = 'sg-a';
const DIRECT_ROOM = `sd_${'a'.repeat(64)}`;
const PEER = 'bob';

function wrapper({ children }: { children: ReactNode }) {
  return createElement(QueryClientProvider, { client: new QueryClient() }, children);
}

function renderThread(thread: ReactElement) {
  return render(thread, { wrapper });
}

const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);

// 스레드 + 시트의 모듈 그래프를 처음 적재하는 비용이 크다.
jest.setTimeout(60_000);

beforeEach(() => {
  mockServer.required = false;
  mockServer.failPut = false;
  mockRequest.mockClear();
  alertSpy.mockClear();
  useCopresenceStore.setState({ mine: {}, peerRequires: {} });
  useAuthStore.setState({ username: 'alice', nickname: 'Alice' });
});
afterEach(() => cleanup());

describe('비밀 그룹 · 내 메시지 잠금', () => {
  it('상단바에는 버튼이 없고, 시트에서 켜면 상단바 문구도 함께 바뀐다', async () => {
    const view = await renderThread(<SecretE2eeGroupThread conversationId={GROUP_ROOM} />);

    expect(view.queryByTestId('copresence-toggle')).toBeNull();
    expect(view.getByText(/Members can read anytime/)).toBeTruthy();

    fireEvent.press(view.getByTestId('chat-header-settings'));
    const toggle = await waitFor(() => view.getByTestId('copresence-toggle'));
    expect(toggle.props.accessibilityState).toEqual({ checked: false });

    await act(async () => {
      fireEvent.press(toggle);
    });

    expect(useCopresenceStore.getState().mine[GROUP_ROOM]).toBe(true);
    expect(view.getByTestId('copresence-toggle').props.accessibilityState).toEqual({
      checked: true,
    });
    expect(view.getByText(/Members can read only while I'm in this chat/)).toBeTruthy();
    expect(view.queryByText(/Members can read anytime/)).toBeNull();
  });

  it('이미 켜 둔 방이면 시트 없이도 상단바가 켜짐을 말한다', async () => {
    useCopresenceStore.setState({ mine: { [GROUP_ROOM]: true } });
    const view = await renderThread(<SecretE2eeGroupThread conversationId={GROUP_ROOM} />);

    expect(view.getByText(/Members can read only while I'm in this chat/)).toBeTruthy();
  });
});

describe('비밀 1:1 · 내 메시지 잠금', () => {
  it('상단바에는 버튼이 없고 상태줄은 남는다 — 서버가 켠 값이면 켜짐으로 보인다', async () => {
    mockServer.required = true;
    const view = await renderThread(
      <SecretE2eeChatThread roomId={DIRECT_ROOM} peerUserId={PEER} />,
    );

    expect(view.queryByTestId('copresence-toggle')).toBeNull();
    await waitFor(() => expect(useCopresenceStore.getState().mine[DIRECT_ROOM]).toBe(true));
    expect(view.getByTestId('copresence-state').props.children).toBe(
      'Readable only while I’m here',
    );
    // 서버 축은 방 id 가 아니라 peer 다 — 뒤바뀌면 잠금이 조용히 무력화된다.
    expect(mockRequest).toHaveBeenCalledWith('/peers/bob/copresence', undefined);
  });

  it('시트에서 켜면 peer 축으로 서버에 저장되고 상태줄이 바뀐다', async () => {
    const view = await renderThread(
      <SecretE2eeChatThread roomId={DIRECT_ROOM} peerUserId={PEER} />,
    );
    await waitFor(() => expect(mockRequest).toHaveBeenCalled());

    fireEvent.press(view.getByTestId('secret-e2ee-open-settings'));
    const toggle = await waitFor(() => view.getByTestId('copresence-toggle'));
    await act(async () => {
      fireEvent.press(toggle);
    });

    expect(mockRequest).toHaveBeenCalledWith('/peers/bob/copresence', {
      method: 'PUT',
      body: { required: true },
    });
    expect(useCopresenceStore.getState().mine[DIRECT_ROOM]).toBe(true);
    expect(view.getByTestId('copresence-toggle').props.accessibilityState).toEqual({
      checked: true,
    });
    expect(view.getByTestId('copresence-state').props.children).toBe(
      'Readable only while I’m here',
    );
  });

  it('서버가 거절하면 스위치와 상태줄이 함께 꺼짐으로 돌아간다', async () => {
    mockServer.failPut = true;
    const view = await renderThread(
      <SecretE2eeChatThread roomId={DIRECT_ROOM} peerUserId={PEER} />,
    );
    await waitFor(() => expect(mockRequest).toHaveBeenCalled());

    fireEvent.press(view.getByTestId('secret-e2ee-open-settings'));
    const toggle = await waitFor(() => view.getByTestId('copresence-toggle'));
    await act(async () => {
      fireEvent.press(toggle);
    });

    await waitFor(() => expect(alertSpy).toHaveBeenCalledTimes(1));
    expect(useCopresenceStore.getState().mine[DIRECT_ROOM]).toBe(false);
    expect(view.getByTestId('copresence-toggle').props.accessibilityState).toEqual({
      checked: false,
    });
    expect(view.getByTestId('copresence-state').props.children).toBe('Readable anytime');
  });
});

describe('비밀방은 캐릭터 모션에서 제외', () => {
  it.each(['direct', 'group'])('%s에는 무대와 자리 확보를 마운트하지 않는다', async (kind) => {
    const view = await renderThread(
      kind === 'direct' ? (
        <SecretE2eeChatThread roomId={DIRECT_ROOM} peerUserId={PEER} />
      ) : (
        <SecretE2eeGroupThread conversationId={GROUP_ROOM} />
      ),
    );
    expect(view.queryByTestId('pixel-motion-spacer')).toBeNull();
    expect(view.queryByTestId('pixel-motion-stage', { includeHiddenElements: true })).toBeNull();
    expect(view.queryByTestId('bubble-motion-word')).toBeNull();
  });
});
