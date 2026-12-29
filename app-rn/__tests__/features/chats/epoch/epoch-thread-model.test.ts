import {
  epochLatestReadTimestamp,
  epochThreadMessages,
} from '@/features/chats/epoch/epoch-thread-model';
import type { EpochUiMessage } from '@/features/chats/epoch/epoch-chat-runtime';

it('adapts messages to the old inverted UI without changing the crypto snapshot', () => {
  const messages: EpochUiMessage[] = [
    { id: 'old', authorId: 'bob', text: null, sentAtMs: 1 },
    { id: 'new', authorId: 'alice', text: 'hello', sentAtMs: 2, pending: true },
  ];
  expect(epochThreadMessages(messages)).toEqual([
    { messageId: 'new', senderId: 'alice', bodyText: 'hello', timestamp: 2, status: 'pending' },
    {
      messageId: 'old',
      senderId: 'bob',
      bodyText: '',
      timestamp: 1,
      status: 'sent',
      lockedByAuthorId: 'bob',
    },
  ]);
  expect(messages[0]?.id).toBe('old');
  expect(messages[0]?.text).toBeNull();
});

it('does not acknowledge locked incoming rows or skip them with newer visible/own messages', () => {
  const messages: EpochUiMessage[] = [
    { id: 'seen', authorId: 'bob', text: 'seen', sentAtMs: 100 },
    { id: 'locked', authorId: 'bob', text: null, sentAtMs: 200 },
    { id: 'later', authorId: 'bob', text: 'later', sentAtMs: 300 },
    { id: 'mine', authorId: 'alice', text: 'own', sentAtMs: 400 },
  ];
  expect(epochLatestReadTimestamp(messages, 'alice')).toBe(100);
  expect(
    epochLatestReadTimestamp(
      messages.map((m) => (m.id === 'locked' ? { ...m, text: 'revealed' } : m)),
      'alice',
    ),
  ).toBe(300);
});

it('does not use own outgoing or pending rows as evidence of reading', () => {
  expect(
    epochLatestReadTimestamp(
      [
        { id: 'mine', authorId: 'alice', text: 'own', sentAtMs: 100 },
        { id: 'pending', authorId: 'bob', text: 'pending', sentAtMs: 200, pending: true },
      ],
      'alice',
    ),
  ).toBe(0);
});
