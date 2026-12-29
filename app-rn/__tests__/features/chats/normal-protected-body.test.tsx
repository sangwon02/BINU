/**
 * 일반 1:1 모듈 보호(2026-11-01 · UI 방식) — 보호 표시 봉투(싸기 · 풀기), 받는 쪽 표시(보낸 사람 모듈이 붙어 있을
 * 때만 보임), 보내는 쪽 규칙(방에 가리기를 켰으면 싼다 · 2026-11-03), 목록의 가려진 미리보기(이모지 대신 아이콘).
 */

const mockGatedRooms = new Set<string>();
// 방별 '모듈 없으면 가리기' 설정(2026-11-03) — 켠 방 id 집합.
jest.mock('@/features/chats/module-gate-room-store', () => ({
  isModuleGateRoom: async (id: string) => mockGatedRooms.has(id),
}));

import { render } from '@testing-library/react-native';

import { ChatListRow } from '@/features/chats/components/chat-list-row';
import type { ConversationSummary } from '@/api/schemas/conversations';
import { buildSecretShortcutCardBody } from '@/features/chats/chat-card';
import { chatRowKey, toConversationRow, type ChatRow } from '@/features/chats/chats-model';
import { decodeCommentBodyText, encodeCommentBodyText } from '@/features/chats/message-comment';
import { decodeEditBodyText, encodeEditBodyText } from '@/features/chats/message-edit';
import {
  protectOutgoingBody,
  protectOutgoingIfRoomGated,
} from '@/features/chats/normal-gate-outgoing';
import type { NormalMessage } from '@/features/chats/normal-message-db';
import { decodeReplyBodyText } from '@/features/chats/normal-reply-body-codec';
import {
  SEALED_PLACEHOLDER_TEXT,
  SEALED_SNIPPET,
  openNormalSealed,
  sealNormalBody,
} from '@/features/chats/normal-sealed-envelope';
import { presentNormalRow } from '@/features/chats/normal-sealed-present';
import { decodeTtlBodyText, encodeTtlBodyText } from '@/features/chats/normal-ttl-body-codec';

function row(bodyText: string | null, senderId = 'bob'): NormalMessage {
  return {
    messageId: 'm1',
    conversationId: 'bob',
    senderId,
    recipientId: 'alice',
    bodyText,
    timestamp: 1,
    status: 'delivered',
  };
}

describe('보호 표시 봉투', () => {
  it('옛 앱에는 안내 문구 답장으로 보이고, 새 앱은 원래 글로 푼다 — 이모지 없음', () => {
    const wire = sealNormalBody({
      authorId: 'bob',
      kind: 'msg',
      targetId: '',
      quoteSenderId: 'bob',
      inner: '안녕',
    });
    const asOldApp = decodeReplyBodyText(wire);
    expect(asOldApp?.text).toBe(SEALED_PLACEHOLDER_TEXT);
    expect(asOldApp?.quote.snippet).toBe(SEALED_SNIPPET);
    expect(wire).not.toContain('🔒');
    expect(openNormalSealed(wire, { senderId: 'bob' })).toMatchObject({
      kind: 'open',
      body: '안녕',
    });
    // 남의 보호 글을 옮겨 붙인 것은 깨진 것.
    expect(openNormalSealed(wire, { senderId: 'mallory' })).toEqual({ kind: 'broken' });
    expect(openNormalSealed('그냥 글', { senderId: 'bob' })).toEqual({ kind: 'plain' });
  });
});

describe('보내는 쪽', () => {
  it('수정 · 댓글은 원래 봉투로 다시 풀리고, 사라지는 메시지 표식은 바깥에 둔다', () => {
    const edit = encodeEditBodyText({ messageId: 'o1', senderId: 'alice' }, '전', '후');
    const opened = openNormalSealed(protectOutgoingBody(edit, 'alice'), { senderId: 'alice' });
    expect(opened.kind === 'open' && decodeEditBodyText(opened.body)).toMatchObject({
      targetId: 'o1',
      text: '후',
    });
    const comment = encodeCommentBodyText({ messageId: 'p1', senderId: 'bob' }, '원글', '좋아');
    const openedComment = openNormalSealed(protectOutgoingBody(comment, 'alice'), {
      senderId: 'alice',
    });
    expect(
      openedComment.kind === 'open' && decodeCommentBodyText(openedComment.body),
    ).toMatchObject({ parentId: 'p1', text: '좋아' });
    const ttl = protectOutgoingBody(encodeTtlBodyText(3, '펑'), 'alice');
    expect(decodeTtlBodyText(ttl)?.sec).toBe(3);
  });

  it('가리기를 켠 방에서만 싼다 — 기본(꺼짐)은 예전처럼 그대로 보낸다 (2026-11-03)', async () => {
    expect(await protectOutgoingIfRoomGated('안녕', 'alice', 'bob')).toBe('안녕');
    mockGatedRooms.add('bob');
    try {
      const wire = await protectOutgoingIfRoomGated('안녕', 'alice', 'bob');
      expect(openNormalSealed(wire, { senderId: 'alice' })).toMatchObject({ body: '안녕' });
      // 다른 방은 그대로.
      expect(await protectOutgoingIfRoomGated('안녕', 'alice', 'carol')).toBe('안녕');
    } finally {
      mockGatedRooms.clear();
    }
  });
});

describe('받는 쪽 표시', () => {
  const wire = sealNormalBody({
    authorId: 'bob',
    kind: 'msg',
    targetId: '',
    quoteSenderId: 'bob',
    inner: '비밀',
  });

  it('보낸 사람 모듈이 붙어 있으면 보이고, 아니면 가린다', () => {
    const shown = presentNormalRow(row(wire), () => true);
    expect(shown.row.bodyText).toBe('비밀');
    expect(shown.meta).toMatchObject({ protectedAuthor: true, sealedKind: 'msg' });
    const hidden = presentNormalRow(row(wire), () => false);
    expect(hidden.row.bodyText).toBeNull();
    expect(hidden.row.lockedByAuthorId).toBe('bob');
  });

  it('보통 글은 그대로 · 깨진 봉투는 깨짐 표시', () => {
    expect(presentNormalRow(row('그냥'), () => false)).toEqual({ row: row('그냥'), meta: null });
    expect(presentNormalRow(row(wire, 'mallory'), () => true).meta?.sealedBroken).toBe(true);
  });
});

describe('채팅 목록 — 가려진 미리보기', () => {
  it('이모지 대신 자물쇠 아이콘 + 안내 한 줄', async () => {
    const chat: ChatRow = {
      id: 'bob',
      rowKey: chatRowKey({ id: 'bob', isSecret: false, isSecretGroup: false, isGroup: false }),
      title: 'Bob',
      preview: '가려진 메시지',
      previewHidden: true,
      timeLabel: '',
      unreadCount: 0,
      isSecret: false,
      isSecretGroup: false,
      isGroup: false,
      memberCount: null,
      lastMessageAt: null,
      peerUsername: 'bob',
      ownerUsername: null,
    } as ChatRow;
    const view = await render(
      <ChatListRow row={chat} unread={0} online={false} onPress={jest.fn()} />,
    );
    expect(view.getByTestId('row-preview-hidden-bob')).toBeTruthy();
    expect(view.queryByText(/🔒/)).toBeNull();
  });

  it('비밀채팅 바로가기 카드도 🔒 이모지 대신 자물쇠 아이콘 + 문구', async () => {
    const summary = {
      conversation_id: 'bob',
      type: 'direct',
      title: 'Bob',
      participant_user_ids: ['me', 'bob'],
      last_message_preview: buildSecretShortcutCardBody(),
      last_message_at: null,
      unread_count: 0,
    } as unknown as ConversationSummary;
    const chat = toConversationRow(summary, 'me');
    expect(chat.preview).toBe('비밀채팅으로 이동');
    expect(chat.previewLock).toBe(true);
    const view = await render(
      <ChatListRow row={chat} unread={0} online={false} onPress={jest.fn()} />,
    );
    expect(view.getByTestId('row-preview-lock-bob')).toBeTruthy();
    expect(view.queryByText(/🔒/)).toBeNull();
    // 보통 글은 그대로 — 아이콘 줄이 아니다
    const plain = toConversationRow({ ...summary, last_message_preview: '안녕' }, 'me');
    expect(plain.previewLock).toBeUndefined();
  });
});
