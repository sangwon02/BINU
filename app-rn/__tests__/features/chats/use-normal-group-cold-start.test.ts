/**
 * 위젯 · 딥링크 콜드 스타트 (2026-10-27) — 단톡 방이 저장소보다 먼저 떠도 저장소가 열리면 읽는다.
 * 1:1 은 `use-normal-conversation-cold-start.test.ts`.
 */

import { act, renderHook, waitFor } from '@testing-library/react-native';

jest.mock('@/api/client', () => ({
  apiClient: { request: jest.fn() },
  ApiRequestError: class ApiRequestError extends Error {},
}));

jest.mock('@/api/ws/socket-client', () => ({
  chatSocket: {
    connect: jest.fn(),
    disconnect: jest.fn(),
    send: jest.fn(),
    onType: jest.fn(() => () => {}),
    onEvent: jest.fn(() => () => {}),
  },
}));

// eslint-disable-next-line import/first
import { InMemorySessionStore } from '@/crypto/normal/session-store';
// eslint-disable-next-line import/first
import {
  InMemoryNormalGroupMessageDao,
  type NormalGroupMessage,
} from '@/features/chats/normal-group-message-db';
// eslint-disable-next-line import/first
import { useNormalGroupStore } from '@/features/chats/normal-group-store-instance';
// eslint-disable-next-line import/first
import { useNormalGroupWithDeps, type NormalGroupDeps } from '@/features/chats/use-normal-group';

function makeDeps(): NormalGroupDeps {
  return {
    currentUserId: 'alice',
    identityProvider: {
      identityPub: async () => new Uint8Array(32).fill(0x11),
      sign: async () => new Uint8Array(64),
      dh: async () => new Uint8Array(32),
    } as any,
    identityPub: new Uint8Array(32).fill(0x11),
    sessionStore: new InMemorySessionStore(),
    prekeyStore: {} as any,
    now: () => 1_700_000_000_000,
  };
}

function fromBob(messageId: string, timestamp: number): NormalGroupMessage {
  return {
    messageId,
    groupId: 'grp-a',
    senderId: 'bob',
    bodyText: `hi ${messageId}`,
    timestamp,
    status: 'delivered',
  };
}

it('단톡 방이 저장소보다 먼저 떠도, 저장소가 열리면 내용을 읽고 새 메시지도 붙인다', async () => {
  useNormalGroupStore.setState({ dao: null, messagesByGroup: new Map(), groupSummaries: [] });
  const dao = new InMemoryNormalGroupMessageDao();
  await dao.open();
  await dao.insertMessage(fromBob('g1', 1_700_000_000_000));

  const deps = makeDeps();
  const { result } = await renderHook(() => useNormalGroupWithDeps('grp-a', deps));
  expect(result.current.messages).toEqual([]);

  await act(async () => {
    useNormalGroupStore.getState().bind(dao);
  });
  await waitFor(() => {
    expect(result.current.messages.map((m) => m.messageId)).toEqual(['g1']);
  });

  await act(async () => {
    await useNormalGroupStore.getState().appendMessage(fromBob('g2', 1_700_000_001_000));
  });
  expect(result.current.messages.map((m) => m.messageId)).toEqual(['g1', 'g2']);
});
