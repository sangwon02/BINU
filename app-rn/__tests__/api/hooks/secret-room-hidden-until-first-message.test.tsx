/**
 * 상대가 연 비밀 1:1 방은 **첫 메시지가 오기 전까지** 내 대화 목록에 안 뜬다 (2026-10-14).
 *
 * 예전에는 상대가 비밀채팅을 열기만 해도(시작 신호) 내 목록에 빈 방이 먼저 생겼다.
 * 목록 훅(`useConversationList`) 끝까지 이어서 본다 — 머지 함수만 보면, 이력이 생긴 방을
 * 기억하는 배선(`markRevealed`)이 빠져도 모른다.
 */

import { act, renderHook } from '@testing-library/react-native';

import { useConversationList } from '@/api/hooks/useConversations';
import { secretDirectRoomId } from '@/features/chats/secret-direct-room-id';
import {
  __resetSecretPeerConversationsStore,
  useSecretPeerConversationsStore,
} from '@/features/chats/secret-peer-conversations-store';
import { useSecretSignalMessageStore } from '@/features/chats/secret-signal-message-store-instance';
import { useAuthStore } from '@/store/auth-store';

import { createQueryWrapper } from './test-query-client';

/** 서버 목록은 오프라인(실패)로 고정 — 로컬 파생만 남겨 입력을 결정적으로 만든다. */
jest.mock('@/api/client', () => ({
  apiClient: { request: jest.fn(() => Promise.reject(new Error('offline'))) },
}));

const ME = 'alice';
const PEER = 'carol';
/** 상대가 방장인 방 · 내가 방장인 방. */
const PEER_ROOM = secretDirectRoomId(PEER, ME);
const MY_ROOM = secretDirectRoomId(ME, PEER);

function ids(list: { conversation_id: string }[]): string[] {
  return list.map((c) => c.conversation_id).sort();
}

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });
}

beforeEach(() => {
  __resetSecretPeerConversationsStore();
  useAuthStore.setState({ username: ME });
  useSecretSignalMessageStore.setState({ dao: null, conversationSummaries: [] });
});

it('상대가 열기만 한 방은 안 보이고, 내가 연 방은 보인다', async () => {
  useSecretPeerConversationsStore.setState({
    records: {
      [PEER_ROOM]: { createdBy: PEER, createdAt: 1_000, peer: PEER },
      [MY_ROOM]: { createdBy: ME, createdAt: 2_000, peer: PEER },
    },
    hydrated: true,
  });

  const { result } = await renderHook(() => useConversationList(), {
    wrapper: createQueryWrapper(),
  });
  await settle();

  expect(ids(result.current.list)).toEqual([MY_ROOM]);
});

it('첫 메시지가 오면 뜨고, 그 뒤 메시지가 다 사라져도 계속 뜬다', async () => {
  useSecretPeerConversationsStore.setState({
    records: { [PEER_ROOM]: { createdBy: PEER, createdAt: 1_000, peer: PEER } },
    hydrated: true,
  });
  const { result } = await renderHook(() => useConversationList(), {
    wrapper: createQueryWrapper(),
  });
  await settle();
  expect(ids(result.current.list)).toEqual([]);

  // 상대의 첫 메시지 도착.
  await act(async () => {
    useSecretSignalMessageStore.setState({
      conversationSummaries: [
        {
          conversationId: PEER_ROOM,
          peerUserId: PEER,
          peerDisplayName: null,
          lastMessagePreview: '안녕',
          lastMessageAt: 5_000,
          unreadCount: 1,
        },
      ],
    });
  });
  await settle();
  expect(ids(result.current.list)).toEqual([PEER_ROOM]);
  expect(useSecretPeerConversationsStore.getState().records[PEER_ROOM]?.revealedAt).toBeDefined();

  // 메시지가 자동 삭제로 다 사라진 뒤에도 이미 보이던 방은 남는다.
  await act(async () => {
    useSecretSignalMessageStore.setState({ conversationSummaries: [] });
  });
  await settle();
  expect(ids(result.current.list)).toEqual([PEER_ROOM]);
});

/**
 * 2026-10-20 — "지우더라도 상대방이 메세지를 보내면 거기서부터 새로 생기도록". 지운 내 방이
 * 손님의 소유권 재발신으로 👑 빈 행으로 돌아오던 결함을 목록 훅 끝까지 이어서 본다.
 */
it('지운 방은 재발신으로 안 돌아오고, 상대가 새 메시지를 보내면 그 메시지로만 다시 뜬다', async () => {
  useSecretPeerConversationsStore.setState({
    records: { [MY_ROOM]: { createdBy: ME, createdAt: 2_000, peer: PEER } },
    hydrated: true,
  });
  const { result } = await renderHook(() => useConversationList(), {
    wrapper: createQueryWrapper(),
  });
  await settle();
  expect(ids(result.current.list)).toEqual([MY_ROOM]);

  // 나가기/폭파 — purge 가 이력을 지우고 방 기록을 지운 방 표식으로 바꾼다.
  await act(async () => {
    useSecretPeerConversationsStore.getState().markDeleted(MY_ROOM);
  });
  await settle();
  expect(ids(result.current.list)).toEqual([]);

  // 나가기만 본 손님이 소켓을 열 때마다 보내는 소유권 재발신 — 행이 돌아오면 안 된다.
  await act(async () => {
    useSecretPeerConversationsStore
      .getState()
      .noteStarted({ roomId: MY_ROOM, peer: PEER, createdBy: ME });
  });
  await settle();
  expect(ids(result.current.list)).toEqual([]);

  // 상대가 지운 뒤에 새 메시지를 보냈다 — 저장(이력) + 수신 폴백의 되살리기.
  await act(async () => {
    useSecretSignalMessageStore.setState({
      conversationSummaries: [
        {
          conversationId: MY_ROOM,
          peerUserId: PEER,
          peerDisplayName: null,
          lastMessagePreview: '다시 안녕',
          lastMessageAt: Date.now(),
          unreadCount: 1,
        },
      ],
    });
    useSecretPeerConversationsStore
      .getState()
      .revive({ roomId: MY_ROOM, peer: PEER, createdBy: ME });
  });
  await settle();
  expect(ids(result.current.list)).toEqual([MY_ROOM]);
  expect(result.current.list.find((c) => c.conversation_id === MY_ROOM)?.last_message_preview).toBe(
    '다시 안녕',
  );
});
