/**
 * `useConversationList` · **참조 안정성 회귀 가드**.
 *
 * 이 훅은 채팅 홈뿐 아니라 비밀 1:1 스레드(`secret-chat-thread-e2ee`)도 부른다.
 * 스레드는 타이핑 · 수신 · 1초 타이머마다 리렌더되는데, 예전에는 이 훅이 렌더마다
 * 전체 목록을 dedup + 정렬해 **새 배열**을 돌려줬다. 그러면 소비하는 쪽
 * (`toConversationRow` 매핑 · FlatList `data`)이 전부 다시 계산되고, 목록 파생이
 * 방장 도출(SHA-256)까지 매번 다시 돌았다.
 *
 * 여기서 고정하는 계약: **입력이 안 바뀌면 `list` 는 같은 배열 참조다.**
 */

import { act, renderHook } from '@testing-library/react-native';

import { useConversationList } from '@/api/hooks/useConversations';
import { secretDirectRoomId } from '@/features/chats/secret-direct-room-id';
import {
  __resetSecretPeerConversationsStore,
  useSecretPeerConversationsStore,
  type SecretPeerConversationRecord,
} from '@/features/chats/secret-peer-conversations-store';
import { useAuthStore } from '@/store/auth-store';

import { createQueryWrapper } from './test-query-client';

/** 서버 목록은 오프라인(실패)로 고정 — 로컬 파생만 남겨 입력을 결정적으로 만든다. */
jest.mock('@/api/client', () => ({
  apiClient: { request: jest.fn(() => Promise.reject(new Error('offline'))) },
}));

function seedRooms(count: number): void {
  const records: Record<string, SecretPeerConversationRecord> = {};
  for (let i = 0; i < count; i += 1) {
    const peer = `bob${i}`;
    // 같은 상대에 방이 둘 — 내가 방장인 방과 상대가 방장인 방.
    records[secretDirectRoomId('alice', peer)] = {
      createdBy: 'alice',
      createdAt: 1_000 + i,
      peer,
    };
    // 상대 방은 한 번 드러났던 방으로 둔다 — 첫 메시지 전의 상대 방은 목록에 안 뜬다
    // (2026-10-14). 여기서 보려는 것은 행 수가 아니라 참조 안정성이다.
    records[secretDirectRoomId(peer, 'alice')] = {
      createdBy: peer,
      createdAt: 2_000 + i,
      peer,
      revealedAt: 3_000 + i,
    };
  }
  useSecretPeerConversationsStore.setState({ records, hydrated: true });
}

describe('useConversationList · 참조 안정성', () => {
  beforeEach(() => {
    __resetSecretPeerConversationsStore();
    useAuthStore.setState({ username: 'alice' });
    seedRooms(10);
  });

  it('입력이 그대로면 같은 참조 · 행이 늘면 새 참조', async () => {
    const { result, rerender } = await renderHook(() => useConversationList(), {
      wrapper: createQueryWrapper(),
    });
    // 오프라인 쿼리 실패가 정착할 때까지 흘려보낸다 — 그 뒤로는 입력이 고정이다.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });

    // 1) 입력 무변화 → 같은 배열 참조. (메모가 빠지면 렌더마다 새 배열이 나온다.)
    const first = result.current.list;
    expect(first).toHaveLength(20);
    rerender(undefined);
    rerender(undefined);
    rerender(undefined);
    expect(result.current.list).toBe(first);

    // 2) 방이 하나 늘면 새 참조 — 메모가 갱신을 막아서는 안 된다.
    await act(async () => {
      useSecretPeerConversationsStore.setState({
        records: {
          ...useSecretPeerConversationsStore.getState().records,
          [secretDirectRoomId('alice', 'carol')]: {
            createdBy: 'alice',
            createdAt: 9_000,
            peer: 'carol',
          },
        },
      });
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(result.current.list).not.toBe(first);
    expect(result.current.list).toHaveLength(first.length + 1);
  });
});
