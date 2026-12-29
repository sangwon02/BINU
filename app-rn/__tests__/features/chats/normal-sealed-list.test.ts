/**
 * 일반 채팅 모듈 보호 · 채팅 목록 · 미리보기 시트 — 가려진 보호 글은 '가려진 메시지' (이모지 · 안내 문구 · JSON 노출 없음).
 */

import { encodeEditBodyText } from '@/features/chats/message-edit';
import { hiddenMessageLabel, listPreviewText } from '@/features/chats/list-preview-text';
import { InMemoryNormalMessageDao } from '@/features/chats/normal-message-db';
import { sealNormalBody } from '@/features/chats/normal-sealed-envelope';
import { toPreviewMessages } from '@/features/chats/use-chat-preview';

const sealed = (_messageId: string, kind: 'msg' | 'edit' = 'msg', target = '') =>
  sealNormalBody({ authorId: 'bob', kind, targetId: target, quoteSenderId: 'bob', inner: '비밀' });

it('목록 미리보기: 가려진 보호 글은 "가려진 메시지" 만 — 이모지 · 안내 문구 · 내용 없음', () => {
  const text = listPreviewText(sealed('m1'));
  expect(text).toBe(hiddenMessageLabel());
  expect(text).not.toContain('🔒');
  expect(text).not.toContain('최신 앱에서');
  expect(text).not.toContain('비밀');
});

it('미리보기 시트: 보호 글은 보이지 않고 "가려진 메시지"', () => {
  const [row] = toPreviewMessages(
    [{ messageId: 'm1', senderId: 'bob', bodyText: sealed('m1'), timestamp: 1 }],
    'alice',
  );
  expect(row?.bodyText).toBe(hiddenMessageLabel());
  expect(row?.bodyText).not.toContain('🔒');
  expect(row?.bodyText).not.toContain('"pg"');
});

it('메모리 저장소 요약도 봉인이면 원문 + 여는 데 필요한 id 를 넘긴다', async () => {
  const dao = new InMemoryNormalMessageDao();
  await dao.open();
  await dao.insertMessage({
    messageId: 'p1',
    conversationId: 'bob',
    senderId: 'bob',
    recipientId: 'alice',
    bodyText: '평문',
    timestamp: 1,
    status: 'delivered',
  });
  await dao.insertMessage({
    messageId: 'e1',
    conversationId: 'bob',
    senderId: 'bob',
    recipientId: 'alice',
    bodyText: sealed('e1', 'edit', 'p1'),
    timestamp: 2,
    status: 'delivered',
  });
  const [summary] = await dao.loadAllConversationSummaries();
  expect(summary?.lastMessagePreview).toBe('평문');
  expect(summary?.sealedPreview?.edit?.messageId).toBe('e1');
  // 봉인되지 않은 수정본은 예전처럼 고친 글로.
  await dao.insertMessage({
    messageId: 'e2',
    conversationId: 'carol',
    senderId: 'carol',
    recipientId: 'alice',
    bodyText: encodeEditBodyText({ messageId: 'c1', senderId: 'carol' }, '전', '후'),
    timestamp: 3,
    status: 'delivered',
  });
  await dao.insertMessage({
    messageId: 'c1',
    conversationId: 'carol',
    senderId: 'carol',
    recipientId: 'alice',
    bodyText: '전',
    timestamp: 2,
    status: 'delivered',
  });
  const carol = (await dao.loadAllConversationSummaries()).find(
    (s) => s.conversationId === 'carol',
  );
  expect(carol?.sealedPreview).toBeUndefined();
  expect(carol?.lastMessagePreview).toBe('후');
});
