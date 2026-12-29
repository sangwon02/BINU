/**
 * 일반 채팅 모듈 보호(2026-11-01) · 검색 — 보호된 작성자의 글은 대화 검색 · 방 안 검색에 걸리지 않는다.
 */

import type { ConversationSummary } from '@/api/schemas/conversations';
import { searchableText } from '@/features/chats/chat-room-search-model';
import { matchConversations } from '@/features/chats/chat-search-model';
import { mergeFriendsAndSummaries } from '@/features/chats/use-local-normal-conversations';

function summary(over: Partial<ConversationSummary>): ConversationSummary {
  return {
    conversation_id: 'bob',
    type: 'normal',
    title: '밥',
    participant_user_ids: ['alice', 'bob'],
    last_message_preview: null,
    last_message_at: null,
    unread_count: 0,
    ...over,
  } as ConversationSummary;
}

it('보호된 미리보기(열린 글이어도)로는 대화를 찾지 않는다', () => {
  const rows = [
    summary({
      conversation_id: 'bob',
      last_message_preview: '내일 3시 강남역',
      protected_preview: true,
    }),
    summary({ conversation_id: 'carol', title: '캐롤', last_message_preview: '내일 3시 회의' }),
  ];
  const hits = matchConversations(rows, '내일 3시', { includeSecret: false });
  expect(hits.map((h) => h.conversationId)).toEqual(['carol']);
});

it('방 안 검색은 보호된 작성자의 글을 찾지 않는다 (잠긴 글도)', () => {
  expect(searchableText({ messageId: 'm1', bodyText: '열린 보호 글', protectedAuthor: true })).toBe(
    '',
  );
  expect(searchableText({ messageId: 'm2', bodyText: '', lockedByAuthorId: 'bob' })).toBe('');
  expect(searchableText({ messageId: 'm3', bodyText: '보통 글' })).toBe('보통 글');
});

it('목록 요약에 봉인 미리보기가 있으면 대화 검색용 요약에 보호 표시를 단다', () => {
  const merged = mergeFriendsAndSummaries(
    [],
    [
      {
        conversationId: 'bob',
        peerUserId: 'bob',
        peerDisplayName: null,
        lastMessagePreview: '열린 보호 글',
        lastMessageAt: 1,
        unreadCount: 0,
        sealedPreview: {
          last: { messageId: 'm', senderId: 'bob', recipientId: 'alice', bodyText: 'x' },
          edit: null,
        },
      },
      {
        conversationId: 'carol',
        peerUserId: 'carol',
        peerDisplayName: null,
        lastMessagePreview: '보통',
        lastMessageAt: 2,
        unreadCount: 0,
      },
    ],
    'alice',
    false,
  );
  const byId = new Map(merged.asConversationSummaries.map((s) => [s.conversation_id, s]));
  expect(byId.get('bob')?.protected_preview).toBe(true);
  expect(byId.get('carol')?.protected_preview).toBeUndefined();
});
