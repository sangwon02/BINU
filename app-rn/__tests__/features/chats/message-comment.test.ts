/**
 * 일반채팅 메시지 댓글 (2026-10-30) — `message-comment.ts`.
 *
 * 지키는 것: 댓글은 답장 봉투(+ `comment: true`)라 옛 디코더가 "원래 메시지 인용 + 댓글" 답장으로
 * 읽는다 · 이 앱은 댓글 줄을 대화 흐름에서 빼 원래 메시지별로 모은다(오래된순) · 원래 메시지가 목록에
 * 없어도 흐름에서는 뺀다 · 댓글이 없으면 같은 배열 · 목록 미리보기는 "댓글: …" · 댓글은 고칠 수 없다 ·
 * 수정본 · 보통 답장은 댓글이 아니다.
 */
import { listPreviewText } from '@/features/chats/list-preview-text';
import {
  canCommentOn,
  commentCountOf,
  commentsForIds,
  decodeCommentBodyText,
  encodeCommentBodyText,
  foldComments,
} from '@/features/chats/message-comment';
import { encodeTtlBodyText } from '@/features/chats/normal-ttl-body-codec';
import { encodeEditBodyText, isEditableBodyText } from '@/features/chats/message-edit';
import { decodeReplyBodyText, encodeReplyBodyText } from '@/features/chats/normal-reply-body-codec';
import { useLanguageStore } from '@/features/i18n/language-store';

const row = (messageId: string, bodyText: string | null) => ({ messageId, bodyText });

describe('댓글 와이어', () => {
  it('옛 앱은 원래 메시지를 인용한 답장으로 읽는다', () => {
    const wire = encodeCommentBodyText({ messageId: 'm1', senderId: 'bob' }, '내일 7시?', '좋아!');
    expect(decodeReplyBodyText(wire)).toEqual({
      quote: { messageId: 'm1', senderId: 'bob', snippet: '내일 7시?' },
      text: '좋아!',
    });
  });

  it('이 앱은 댓글로 읽는다 — 보통 답장 · 수정본은 댓글이 아니다', () => {
    const wire = encodeCommentBodyText({ messageId: 'm1', senderId: 'bob' }, 'x', '좋아');
    expect(decodeCommentBodyText(wire)).toEqual({ parentId: 'm1', text: '좋아' });
    const reply = encodeReplyBodyText({ messageId: 'm1', senderId: 'bob', snippet: 'x' }, '좋아');
    expect(decodeCommentBodyText(reply)).toBeNull();
    const edit = encodeEditBodyText({ messageId: 'm1', senderId: 'bob' }, 'x', 'y');
    expect(decodeCommentBodyText(edit)).toBeNull();
    expect(decodeCommentBodyText(null)).toBeNull();
  });
});

describe('foldComments', () => {
  it('댓글 줄을 흐름에서 빼 원래 메시지별로 모은다(오래된순)', () => {
    const c1 = row('c1', encodeCommentBodyText({ messageId: 'm1', senderId: 'a' }, 'p', '하나'));
    const c2 = row('c2', encodeCommentBodyText({ messageId: 'm1', senderId: 'a' }, 'p', '둘'));
    const c3 = row('c3', encodeCommentBodyText({ messageId: 'gone', senderId: 'a' }, 'p', '셋'));
    const folded = foldComments([row('m1', '원래'), c1, row('m2', '다음'), c2, c3]);
    expect(folded.rows.map((r) => r.messageId)).toEqual(['m1', 'm2']);
    expect(folded.commentsOf.get('m1')?.map((r) => r.messageId)).toEqual(['c1', 'c2']);
    // 원래 메시지가 목록에 없어도 흐름에서는 뺀다.
    expect(folded.commentsOf.get('gone')?.map((r) => r.messageId)).toEqual(['c3']);
  });

  it('댓글이 없으면 같은 배열(메모 유지)', () => {
    const rows = [row('m1', '안녕'), row('m2', null)];
    expect(foldComments(rows).rows).toBe(rows);
  });
});

describe('목록 미리보기 · 고치기', () => {
  it('목록 미리보기는 "댓글: …"', () => {
    useLanguageStore.setState({ language: 'ko' });
    const wire = encodeCommentBodyText({ messageId: 'm1', senderId: 'a' }, 'p', '좋아요');
    expect(listPreviewText(wire)).toBe('댓글: 좋아요');
  });

  it('댓글은 고칠 수 없다', () => {
    const wire = encodeCommentBodyText({ messageId: 'm1', senderId: 'a' }, 'p', '좋아요');
    expect(isEditableBodyText(wire)).toBe(false);
  });
});

describe('원래 메시지가 없는 댓글 (2026-10-31)', () => {
  const orphan = row(
    'c9',
    encodeCommentBodyText({ messageId: 'gone', senderId: 'a' }, 'p', '고아'),
  );

  it('방을 다 읽었으면(keepOrphans) 흐름에 남는다 — 안읽음 · 알림만 남고 아무 데도 안 보이던 것', () => {
    const c1 = row('c1', encodeCommentBodyText({ messageId: 'm1', senderId: 'a' }, 'p', '하나'));
    const folded = foldComments([row('m1', '원래'), c1, orphan], { keepOrphans: true });
    expect(folded.rows.map((r) => r.messageId)).toEqual(['m1', 'c9']);
    expect(folded.commentsOf.get('m1')?.map((r) => r.messageId)).toEqual(['c1']);
    expect(folded.commentsOf.has('gone')).toBe(false);
    // 흐름에 남긴 줄은 따로 알려 준다 — 화면이 인용 글(지운 원래 메시지의 사본)을 가린다.
    expect([...folded.orphanIds]).toEqual(['c9']);
  });

  it('더 오래된 쪽이 남았으면(keepOrphans 없음) 예전처럼 흐름에서 뺀다', () => {
    const folded = foldComments([row('m1', '원래'), orphan]);
    expect(folded.rows.map((r) => r.messageId)).toEqual(['m1']);
    expect(folded.orphanIds.size).toBe(0);
  });

  it('고아 댓글만 있으면 같은 배열(메모 유지) — 남긴 줄은 그래도 알려 준다', () => {
    const rows = [row('m1', '원래'), orphan];
    const folded = foldComments(rows, { keepOrphans: true });
    expect(folded.rows).toBe(rows);
    expect(folded.orphanIds.has('c9')).toBe(true);
  });

  it('원래 메시지가 있는 댓글 · 보통 메시지는 남긴 줄이 아니다', () => {
    const c1 = row('c1', encodeCommentBodyText({ messageId: 'm1', senderId: 'a' }, 'p', '하나'));
    const folded = foldComments([row('m1', '원래'), c1, row('m2', '다음')], { keepOrphans: true });
    expect(folded.orphanIds.size).toBe(0);
  });
});

describe("'댓글' 을 달 수 있는 메시지 · 숫자 (2026-10-31)", () => {
  it('보내는 중 · 실패 · 3초 뒤 사라지는 메시지에는 못 단다', () => {
    expect(canCommentOn({ bodyText: '안녕', status: 'sent' })).toBe(true);
    expect(canCommentOn({ bodyText: '안녕', status: 'delivered' })).toBe(true);
    expect(canCommentOn({ bodyText: null, status: 'delivered' })).toBe(true);
    expect(canCommentOn({ bodyText: '안녕', status: 'pending' })).toBe(false);
    expect(canCommentOn({ bodyText: '안녕', status: 'sending' })).toBe(false);
    expect(canCommentOn({ bodyText: '안녕', status: 'failed' })).toBe(false);
    expect(canCommentOn({ bodyText: encodeTtlBodyText(3, '펑'), status: 'sent' })).toBe(false);
    // 흐름에 남은 댓글(원래 메시지가 사라진 것)에는 댓글을 못 단다.
    const orphan = encodeCommentBodyText({ messageId: 'gone', senderId: 'a' }, 'p', '고아');
    expect(canCommentOn({ bodyText: orphan, status: 'delivered' })).toBe(false);
  });

  it('받은 3초펑은 본문에 껍질이 없다 — 부르는 쪽이 알려 주면(ttl) 못 단다', () => {
    // 받는 쪽은 껍질을 벗겨 저장하므로 본문만으로는 보통 메시지와 같다.
    expect(canCommentOn({ bodyText: '펑', status: 'delivered' })).toBe(true);
    expect(canCommentOn({ bodyText: '펑', status: 'delivered' }, { ttl: true })).toBe(false);
    expect(canCommentOn({ bodyText: null, status: 'delivered' }, { ttl: true })).toBe(false);
    expect(canCommentOn({ bodyText: '보통', status: 'delivered' }, { ttl: false })).toBe(true);
  });

  it('사진 묶음의 여러 장에 달린 댓글을 모아 시각순으로 — 각자의 원래 메시지 id 는 그대로', () => {
    const c = (id: string, parent: string, ts: number) => ({
      messageId: id,
      parent,
      timestamp: ts,
    });
    const commentsOf = new Map([
      ['p1', [c('c-old', 'p1', 30)]],
      ['p3', [c('c-new', 'p3', 10), c('c-mid', 'p3', 20)]],
    ]);
    expect(commentsForIds(commentsOf, ['p3', 'p1', 'p2']).map((x) => x.messageId)).toEqual([
      'c-new',
      'c-mid',
      'c-old',
    ]);
    expect(commentsForIds(commentsOf, ['p1']).map((x) => x.parent)).toEqual(['p1']);
    expect(commentsForIds(commentsOf, ['nope'])).toEqual([]);
  });

  it('못 보낸 댓글은 세지 않고 실패로만 알린다', () => {
    expect(
      commentCountOf([{ status: 'sent' }, { status: 'failed' }, { status: 'delivered' }]),
    ).toEqual({ count: 2, failed: true });
    expect(commentCountOf([{ status: 'sent' }])).toEqual({ count: 1, failed: false });
  });
});
