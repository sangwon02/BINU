/**
 * 메시지 복사할 글 (2026-11-09) — `copyableTextOf`. 말풍선에 보이는 글만, 글이 아닌 본문은 null.
 */
import { encodeCommentBodyText } from '@/features/chats/message-comment';
import { copyableTextOf } from '@/features/chats/message-edit';
import { encodeReplyBodyText } from '@/features/chats/normal-reply-body-codec';
import { encodeTtlBodyText } from '@/features/chats/normal-ttl-body-codec';
import { buildStickerBody } from '@/features/stickers/sticker-body';

describe('copyableTextOf', () => {
  it('평범한 글은 그대로', () => {
    expect(copyableTextOf('안녕 😀')).toBe('안녕 😀');
  });

  it('답장 · 사라지는 메시지 · 댓글은 봉투를 벗긴 글', () => {
    expect(
      copyableTextOf(
        encodeReplyBodyText({ messageId: 'm', senderId: 'a', snippet: 's' }, '답장 글'),
      ),
    ).toBe('답장 글');
    expect(copyableTextOf(encodeTtlBodyText(10, '곧 사라질 글'))).toBe('곧 사라질 글');
    expect(
      copyableTextOf(encodeCommentBodyText({ messageId: 'm', senderId: 'a' }, '원글', '댓글 글')),
    ).toBe('댓글 글');
  });

  it('글이 아닌 본문 · 빈 본문은 null', () => {
    expect(copyableTextOf(null)).toBeNull();
    expect(copyableTextOf('   ')).toBeNull();
    expect(copyableTextOf('\x1EMEDIA\x1E{}')).toBeNull();
    expect(
      copyableTextOf(buildStickerBody({ pack: 'masticon', id: 'lime-1', tint: 'lime' }, '라임')),
    ).toBeNull();
  });
});
