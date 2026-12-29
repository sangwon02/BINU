/**
 * 채팅 목록 미리보기 · 모듈 보호 글 (2026-12-11) — 남의 글은 상대 모듈이 붙었다는 실시간 신호가 남아 있어도
 * 늘 '가려진 메시지'다. 예전에는 그 신호로 풀어 주고 다시 확인하지 않아, 확인이 끝난 뒤에도 글이 남았다.
 */
import { act, renderHook, waitFor } from '@testing-library/react-native';

import { useConversationList } from '@/api/hooks/useConversations';
import { hiddenMessageLabel, listPreviewText } from '@/features/chats/list-preview-text';
import { useNormalGroupStore } from '@/features/chats/normal-group-store-instance';
import { sealNormalBody } from '@/features/chats/normal-sealed-envelope';
import { useNormalSignalMessageStore } from '@/features/chats/normal-signal-message-store-instance';
import {
  PEER_MODULE_SCOPE,
  usePeerModulePresenceStore,
} from '@/features/module/option-b/peer-module-presence';
import { useAuthStore } from '@/store/auth-store';

import { createQueryWrapper } from './test-query-client';

const mockGroups = ['g_bob', 'g_me'].map((id) => ({
  conversation_id: id,
  type: 'group',
  participant_user_ids: ['alice', 'bob'],
  last_message_preview: null,
  last_message_at: null,
  unread_count: 0,
}));
jest.mock('@/api/client', () => ({
  apiClient: {
    request: jest.fn((path: string) =>
      path === '/conversations'
        ? Promise.resolve(mockGroups)
        : Promise.reject(new Error('offline')),
    ),
  },
}));

/** `author` 가 쓴 보호 글이 마지막인 방의 요약. */
function last(author: string) {
  const bodyText = sealNormalBody({
    authorId: author,
    kind: 'msg',
    targetId: '',
    quoteSenderId: author,
    inner: '비밀 이야기',
  });
  return {
    lastMessagePreview: bodyText,
    lastMessageAt: 1_000,
    unreadCount: 0,
    sealedPreview: {
      last: { messageId: 'm1', senderId: author, recipientId: '', bodyText },
      edit: null,
    },
  };
}

it('1:1 · 단톡 목록 — 남의 보호 글은 늘 가리고 내 글은 보인다', async () => {
  useAuthStore.setState({ username: 'alice' });
  usePeerModulePresenceStore
    .getState()
    .apply({ authorId: 'bob', peerIds: [], attached: true, scope: PEER_MODULE_SCOPE.device });
  useNormalSignalMessageStore.setState({
    conversationSummaries: [
      { conversationId: 'bob', peerUserId: 'bob', ...last('bob') },
      { conversationId: 'carol', peerUserId: 'carol', ...last('alice') },
    ],
  } as never);
  useNormalGroupStore.setState({
    groupSummaries: [
      { groupId: 'g_bob', ...last('bob') },
      { groupId: 'g_me', ...last('alice') },
    ],
  } as never);

  const { result } = await renderHook(() => useConversationList(), {
    wrapper: createQueryWrapper(),
  });
  await waitFor(() => expect(result.current.list).toHaveLength(4));
  await act(async () => undefined);

  const preview = (id: string) =>
    listPreviewText(
      result.current.list.find((c) => c.conversation_id === id)?.last_message_preview ?? null,
    );
  expect(preview('bob')).toBe(hiddenMessageLabel());
  expect(preview('g_bob')).toBe(hiddenMessageLabel());
  expect(preview('carol')).toBe('비밀 이야기');
  expect(preview('g_me')).toBe('비밀 이야기');
});
