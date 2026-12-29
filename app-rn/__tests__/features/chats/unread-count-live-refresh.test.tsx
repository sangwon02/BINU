/**
 * 안읽음 숫자 · **화면이 실제로 갱신되는지** — 커서가 도착한 그 순간 마지막 버블의
 * 숫자가 사라져야 한다.
 *
 * ⚠️ 회귀 방어: 커서 계산(read-receipts.test.ts)과 서버 프레임 계약
 * (read-receipts-wire.test.ts)이 둘 다 초록이어도, 스레드의 `renderItem` 이
 * `unreadReadersFor` 를 의존성에서 빠뜨리면 화면에서는 **아무 일도 일어나지 않는다**.
 * FlatList · VirtualizedList · CellRenderer 가 전부 PureComponent 라 renderItem 의
 * identity 가 그대로면 셀을 다시 그리지 않기 때문이다.
 *
 * 증상은 "마지막에 보낸 메시지만 읽음 표시가 안 된다" 로 나타난다 — 그 다음 메시지를
 * 보내는 순간 `displayData` 가 바뀌어 renderItem 이 새로 만들어지고, 그제서야 이전
 * 버블들의 숫자가 한꺼번에 사라진다.
 *
 * 그래서 이 스위트는 `use-read-receipts` 를 mock 하지 않는다(다른 스레드 스위트와
 * 다른 점). 시그널 전송과 소켓만 막고, 커서 → 스토어 → 렌더까지 실제로 흘린다.
 */

import { act, cleanup, render } from '@testing-library/react-native';
import React, { type ReactElement } from 'react';

import { chatSocket } from '@/api/ws/socket-client';
import { useReadReceiptStore } from '@/features/chats/read-receipt-store';
import { READ_CURSOR_SIGNAL } from '@/features/chats/use-read-receipts';
import type { NormalMessage } from '@/features/chats/normal-chat-model';
import type { UseNormalConversationResult } from '@/features/chats/use-normal-conversation';
import { useAuthStore } from '@/store/auth-store';

const ROOM = 'r_normal_e2ee';
const ME = 'alice';
const PEER = 'bob';
const T1 = Date.UTC(2026, 6, 28, 10, 0);
const T2 = Date.UTC(2026, 6, 28, 10, 1);

const mockMessages: { current: NormalMessage[] } = { current: [] };

// ⚠️ 이 스위트의 mock 들은 **identity 가 안정적**이어야 한다. 실물 훅은 전부
// `useCallback` 으로 같은 함수를 돌려주는데(useNormalConversation · useAvatarResolver),
// mock 이 매 렌더 새 함수를 만들면 renderItem 이 그 때문에 새로 만들어져 stale 여부를
// 검사할 수 없다 — 버그가 있어도 초록으로 통과한다.
const mockRetryMessage = jest.fn(async () => undefined);
const mockSendMessage = jest.fn(async () => 'm-sent');
const mockSendMediaMessage = jest.fn(async () => undefined);
const mockMarkRead = jest.fn(() => undefined);
const mockResolveAvatar = () => null;
const mockSendMedia = jest.fn(async () => null);

jest.mock('@/api/hooks/useGroups', () => ({ useGroupMembers: () => ({ data: undefined }) }));
jest.mock('@/api/hooks/useMessages', () => ({
  usePostSignal: () => ({ mutate: jest.fn(), mutateAsync: jest.fn(() => new Promise(() => {})) }),
}));

jest.mock('@/features/friends/use-avatar-resolver', () => ({
  useAvatarResolver: () => mockResolveAvatar,
}));

// 접속 배지 리졸버도 같은 친구 목록 쿼리를 탄다 — 안 막으면 QueryClient 없이 돈다.
jest.mock('@/features/friends/use-online-resolver', () => ({
  useOnlineResolver: () => () => false,
}));

// 표시명 리졸버 — 위와 같은 이유(1:1 스레드가 헤더 폴백으로 쓴다).
jest.mock('@/features/friends/use-display-name', () => ({
  useDisplayName: () => (username: string) => username,
  useRoomDisplayName: () => (username: string) => username,
  useUserDisplayName: () => (username: string) => username,
}));

// 상대와의 관계(배너 · 입력창 잠금 · 2026-10-27)도 친구 · 요청 · 차단 목록 쿼리를 탄다 — 같은
// 규율로 막는다. "아직 모름" 이면 배너도 잠금도 없어 이 스위트가 보는 화면은 예전과 같다.
jest.mock('@/features/friends/use-peer-relation', () => ({
  usePeerRelation: () => ({ relation: 'unknown', incomingRequestId: null, capable: false }),
}));
// 상대 공개 여부(2026-10-29) — 프로필 쿼리다. 관계를 모르면 묻지 않으니 늘 null(모름).
jest.mock('@/features/friends/use-peer-privacy', () => ({
  usePeerPrivacy: () => null,
}));

jest.mock('@/features/chats/use-room-policy', () => ({
  useRoomPolicy: () => ({
    disappearAfterSec: 0,
    readReceiptEnabled: true,
    tapToRevealEnabled: false,
    blockDownload: false,
    screenLockRequired: false,
  }),
}));

jest.mock('@/features/chats/disappearing-messages', () => ({
  useDisappearOnSend: () => () => undefined,
  deleteDisappearedMessage: jest.fn(),
  parseDisappearSeconds: () => 0,
  parseDisappearIsSecret: () => true,
  DISAPPEAR_SIGNAL: 'disappear',
}));

jest.mock('@/features/chats/use-normal-conversation', () => ({
  useNormalConversation: (): UseNormalConversationResult => ({
    messages: mockMessages.current,
    sendMessage: mockSendMessage,
    sendMediaMessage: mockSendMediaMessage,
    retryMessage: mockRetryMessage,
    markRead: mockMarkRead,
  }),
}));

jest.mock('@/features/chats/use-normal-media-send', () => ({
  useNormalMediaSend: () => ({ uploading: false, error: null, sendMedia: mockSendMedia }),
}));

const MOCK_ROOMS = [
  {
    conversation_id: 'r_normal_e2ee',
    type: 'normal',
    participant_user_ids: ['alice', 'bob'],
    unread_count: 0,
  },
];

// 스레드는 상대(peer)를 이 목록에서 찾는다. 캐시 폴백이 포함된 `useConversationList`
// 를 쓰므로(오프라인에서도 상대를 찾아야 한다) 그쪽을 mock 한다.
jest.mock('@/api/hooks/useConversations', () => ({
  useConversations: () => ({ data: MOCK_ROOMS }),
  useCachedConversations: () => ({ data: MOCK_ROOMS }),
  useConversationList: () => ({
    list: MOCK_ROOMS,
    offline: false,
    loading: false,
    isError: false,
    refetch: async () => {},
  }),
}));

// 비밀채팅 바로가기 훅 — 방을 확보하느라 서버 mutation(useQueryClient)을 쓴다. 위
// 데이터 훅들과 같은 규율로 mock 해서 QueryClientProvider 를 끌고 오지 않는다.
jest.mock('@/features/chats/use-secret-shortcut', () => ({
  useSecretShortcut: () => ({
    open: jest.fn(),
    buildCardBody: async () => null,
    pending: false,
  }),
}));

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { NormalE2eeChatThread } = require('@/features/chats/components/normal-chat-thread-e2ee') as {
  NormalE2eeChatThread: (props: { conversationId: string }) => ReactElement;
};

function mine(over: Partial<NormalMessage>): NormalMessage {
  return {
    messageId: 'm-1',
    senderId: ME,
    senderLabel: 'Alice',
    bodyText: 'hi',
    timestamp: T1,
    status: 'sent',
    ...over,
  };
}

/** 서버 `_evt('signal', ...)` 프레임 — payload 는 top-level 로 splat 된다. */
function serverReadCursorFrame(upToTs: number) {
  return {
    type: 'signal',
    ts: new Date(upToTs).toISOString(),
    signal_type: READ_CURSOR_SIGNAL,
    local_message_id: ROOM,
    room_id: ROOM,
    conversation_id: ROOM,
    sender: PEER,
    up_to_ts: upToTs,
  };
}

/** 스레드가 붙인 signal 핸들러들 — 커서를 이 통로로 밀어 넣는다. */
let signalHandlers: ((e: unknown) => void)[] = [];

beforeEach(() => {
  signalHandlers = [];
  mockMessages.current = [];
  useReadReceiptStore.setState({ cursors: {} });
  useAuthStore.setState({ username: ME, nickname: 'Alice' });
  jest.spyOn(chatSocket, 'connect').mockReturnValue(true as never);
  jest.spyOn(chatSocket, 'onType').mockImplementation(((type: string, cb: (e: unknown) => void) => {
    if (type === 'signal') signalHandlers.push(cb);
    return () => {};
  }) as never);
});

afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
});

async function deliverCursor(upToTs: number) {
  await act(async () => {
    for (const h of signalHandlers) h(serverReadCursorFrame(upToTs));
  });
}

describe('일반 채팅 · 안읽음 숫자 실시간 갱신', () => {
  it('마지막으로 보낸 메시지도 커서가 오는 즉시 읽음으로 바뀐다', async () => {
    mockMessages.current = [mine({ messageId: 'm-1', bodyText: '마지막 메시지', timestamp: T1 })];
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);

    // 아직 안 읽음 — 1:1 이라 남은 인원 1.
    expect(view.queryByTestId('unread-count-1')).not.toBeNull();

    await deliverCursor(T1);

    // ⚠️ 여기서 실패하면 renderItem 이 stale — 커서는 들어왔는데 셀이 안 그려진 것.
    expect(view.queryByTestId('unread-count-1')).toBeNull();
  });

  it('상대가 앞부분만 읽었으면 그 뒤 메시지의 숫자는 남는다', async () => {
    mockMessages.current = [
      mine({ messageId: 'm-1', bodyText: '먼저', timestamp: T1 }),
      mine({ messageId: 'm-2', bodyText: '나중', timestamp: T2 }),
    ];
    const view = await render(<NormalE2eeChatThread conversationId={ROOM} />);
    expect(view.queryAllByTestId('unread-count-1')).toHaveLength(2);

    await deliverCursor(T1);

    // 앞 메시지만 읽힘 — 뒤 메시지는 그대로 1.
    expect(view.queryAllByTestId('unread-count-1')).toHaveLength(1);
  });
});
