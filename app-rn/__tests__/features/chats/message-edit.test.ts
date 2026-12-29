/**
 * 일반채팅 메시지 수정 (2026-10-30) — `message-edit.ts`.
 *
 * 지키는 것: 수정본은 답장 봉투(+ `edit: true`)라 옛 디코더가 "원본 인용 + 새 글" 답장으로
 * 읽는다 · 이 앱은 수정본 줄을 숨기고 원본 글을 바꾼다(답장이던 원본은 인용을 둔다) · 여러 번
 * 고치면 가장 늦은 수정본이 이긴다 · 남의 메시지를 고치는 줄은 숨기기만 한다 · 고칠 수 있는
 * 것은 내 글(보낸 뒤)뿐이다 — 미디어 · 스티커 · 카드 · 사라지는 메시지 · 보내는 중 · 실패는 아니다.
 */
import { decodeReplyBodyText, encodeReplyBodyText } from '@/features/chats/normal-reply-body-codec';
import { encodeTtlBodyText } from '@/features/chats/normal-ttl-body-codec';
import { resolveReplyBody } from '@/features/chats/reply-view-model';
import {
  canEditMessage,
  decodeEditBodyText,
  editableTextOf,
  editedPreviewBody,
  editTargetNeedle,
  encodeEditBodyText,
  foldMessageEdits,
  isEditableBodyText,
  isOwnEditOf,
} from '@/features/chats/message-edit';
import { STICKER_TAG } from '@/features/stickers/sticker-body';
import { FRIEND_CARD_TAG } from '@/features/chats/chat-card';

interface Row {
  messageId: string;
  senderId: string;
  bodyText: string | null;
  timestamp: number;
  status: string;
}

const row = (messageId: string, senderId: string, bodyText: string, timestamp: number): Row => ({
  messageId,
  senderId,
  bodyText,
  timestamp,
  status: 'delivered',
});

describe('수정본 와이어', () => {
  it('옛 앱은 원본을 인용한 답장으로 읽는다', () => {
    const wire = encodeEditBodyText({ messageId: 'm1', senderId: 'alice' }, '내일 7시', '내일 8시');
    expect(decodeReplyBodyText(wire)).toEqual({
      quote: { messageId: 'm1', senderId: 'alice', snippet: '내일 7시' },
      text: '내일 8시',
    });
    expect(resolveReplyBody(wire).text).toBe('내일 8시');
  });

  it('이 앱은 수정본으로 읽는다 — 보통 답장은 수정본이 아니다', () => {
    const wire = encodeEditBodyText({ messageId: 'm1', senderId: 'alice' }, '전', '후');
    expect(decodeEditBodyText(wire)).toEqual({ targetId: 'm1', authorId: 'alice', text: '후' });
    const reply = encodeReplyBodyText({ messageId: 'm1', senderId: 'alice', snippet: '전' }, '후');
    expect(decodeEditBodyText(reply)).toBeNull();
    expect(decodeEditBodyText('그냥 글')).toBeNull();
    expect(decodeEditBodyText(null)).toBeNull();
  });

  it('따옴표 · 줄바꿈 · 이모지가 들어간 글도 그대로 오간다', () => {
    const text = '"따옴표"\n두 줄 😀 \\ 끝}';
    const wire = encodeEditBodyText({ messageId: 'm1', senderId: 'a' }, 'x', text);
    expect(decodeEditBodyText(wire)?.text).toBe(text);
  });
});

describe('foldMessageEdits', () => {
  it('수정본 줄을 숨기고 원본 글을 바꾼다', () => {
    const rows = [
      row('m1', 'alice', '내일 7시', 1),
      row('m2', 'bob', '좋아', 2),
      row(
        'e1',
        'alice',
        encodeEditBodyText({ messageId: 'm1', senderId: 'alice' }, '내일 7시', '내일 8시'),
        3,
      ),
    ];
    const folded = foldMessageEdits(rows);
    expect(folded.rows.map((r) => [r.messageId, r.bodyText])).toEqual([
      ['m1', '내일 8시'],
      ['m2', '좋아'],
    ]);
    expect([...folded.editedIds]).toEqual(['m1']);
    // 라임이가 고친 글을 다시 볼 시각 — 수정본의 timestamp.
    expect([...folded.editedAt]).toEqual([['m1', 3]]);
  });

  it('답장이던 원본은 인용을 두고 글만 바꾼다', () => {
    const quote = { messageId: 'm0', senderId: 'bob', snippet: '몇 시?' };
    const rows = [
      row('m1', 'alice', encodeReplyBodyText(quote, '7시'), 1),
      row(
        'e1',
        'alice',
        encodeEditBodyText({ messageId: 'm1', senderId: 'alice' }, '7시', '8시'),
        2,
      ),
    ];
    const [m1] = foldMessageEdits(rows).rows;
    expect(decodeReplyBodyText(m1?.bodyText ?? '')).toEqual({ quote, text: '8시' });
  });

  it('여러 번 고치면 가장 늦은 수정본이 이긴다 — 목록 순서와 상관없이', () => {
    const target = { messageId: 'm1', senderId: 'alice' };
    const rows = [
      row('e2', 'alice', encodeEditBodyText(target, '둘', '셋'), 30),
      row('m1', 'alice', '하나', 10),
      row('e1', 'alice', encodeEditBodyText(target, '하나', '둘'), 20),
    ];
    const folded = foldMessageEdits(rows);
    expect(folded.rows.map((r) => r.bodyText)).toEqual(['셋']);
    expect(folded.editedAt.get('m1')).toBe(30);
  });

  it('남의 메시지를 고치는 줄은 숨기기만 한다', () => {
    const rows = [
      row('m1', 'alice', '원본', 1),
      // 작성자를 alice 라고 적었지만 보낸 사람은 mallory.
      row(
        'e1',
        'mallory',
        encodeEditBodyText({ messageId: 'm1', senderId: 'alice' }, '원본', '조작'),
        2,
      ),
      // 작성자를 자기라고 적었지만 원본 작성자는 alice.
      row(
        'e2',
        'mallory',
        encodeEditBodyText({ messageId: 'm1', senderId: 'mallory' }, '원본', '조작'),
        3,
      ),
    ];
    const folded = foldMessageEdits(rows);
    expect(folded.rows.map((r) => [r.messageId, r.bodyText])).toEqual([['m1', '원본']]);
    expect(folded.editedIds.size).toBe(0);
    expect(folded.editedAt.size).toBe(0);
  });

  it('원본이 목록에 없으면 수정본만 숨긴다', () => {
    const rows = [
      row('e1', 'alice', encodeEditBodyText({ messageId: 'gone', senderId: 'alice' }, 'a', 'b'), 1),
    ];
    expect(foldMessageEdits(rows).rows).toEqual([]);
  });

  it('수정본이 없으면 같은 배열을 돌려준다(메모 유지)', () => {
    const rows = [row('m1', 'alice', '안녕', 1)];
    const folded = foldMessageEdits(rows);
    expect(folded.rows).toBe(rows);
    expect(folded.editedAt.size).toBe(0);
    // 렌더마다 같은 빈 값 — 라임이 쪽 메모가 깨지지 않게.
    expect(foldMessageEdits([...rows]).editedAt).toBe(folded.editedAt);
  });

  it('가장 늦은 수정본이 잠겼으면(일반 보호) 원본을 가린다 — 수정 시각도 같이 남긴다', () => {
    const rows = [
      row('m1', 'alice', '내일 7시', 1),
      {
        ...row('e1', 'alice', '', 5),
        lockedByAuthorId: 'alice',
        protectedAuthor: true as const,
        sealedKind: 'edit' as const,
        sealedTargetId: 'm1',
      },
    ];
    const folded = foldMessageEdits(rows);
    expect(folded.rows).toEqual([
      expect.objectContaining({
        messageId: 'm1',
        bodyText: '',
        lockedByAuthorId: 'alice',
        protectedAuthor: true,
      }),
    ]);
    expect([...folded.editedIds]).toEqual(['m1']);
    expect(folded.editedAt.get('m1')).toBe(5);
  });
});

describe('고칠 수 있는 메시지', () => {
  const mine = (bodyText: string, status = 'sent') => ({ senderId: 'Alice', bodyText, status });

  it('내 글 · 내 답장은 고칠 수 있다 (아이디 대소문자 무시)', () => {
    expect(canEditMessage(mine('안녕'), 'alice')).toBe(true);
    const reply = encodeReplyBodyText({ messageId: 'm0', senderId: 'b', snippet: 'x' }, '답');
    expect(canEditMessage(mine(reply), 'alice')).toBe(true);
    expect(editableTextOf(reply)).toBe('답');
  });

  it('남의 글 · 보내는 중 · 실패는 못 고친다', () => {
    expect(canEditMessage(mine('안녕'), 'bob')).toBe(false);
    expect(canEditMessage(mine('안녕', 'pending'), 'alice')).toBe(false);
    expect(canEditMessage(mine('안녕', 'failed'), 'alice')).toBe(false);
  });

  it('미디어 · 스티커 · 카드 · 사라지는 메시지 · 수정본은 못 고친다', () => {
    // 미디어 봉투는 앞머리(sentinel)만 본다.
    const media = '\x1EMEDIA\x1E{"body":"AA=="}';
    expect(isEditableBodyText(media)).toBe(false);
    expect(isEditableBodyText(`${STICKER_TAG}\npack=a\nid=b`)).toBe(false);
    expect(isEditableBodyText(`${FRIEND_CARD_TAG}\nusername=bob`)).toBe(false);
    expect(isEditableBodyText(encodeTtlBodyText(5, '펑'))).toBe(false);
    expect(
      isEditableBodyText(encodeEditBodyText({ messageId: 'm1', senderId: 'a' }, 'x', 'y')),
    ).toBe(false);
    expect(isEditableBodyText(null)).toBe(false);
  });
});

describe('못 보낸 수정본', () => {
  it('실패한 수정본은 반영하지 않고 숨기기만 한다 — 보내는 중은 바로 반영', () => {
    const target = { messageId: 'm1', senderId: 'alice' };
    const failed = {
      ...row('e1', 'alice', encodeEditBodyText(target, '원본', '실패'), 2),
      status: 'failed',
    };
    const pending = {
      ...row('e2', 'alice', encodeEditBodyText(target, '원본', '보내는 중'), 3),
      status: 'pending',
    };
    expect(
      foldMessageEdits([row('m1', 'alice', '원본', 1), failed]).rows.map((r) => r.bodyText),
    ).toEqual(['원본']);
    expect(
      foldMessageEdits([row('m1', 'alice', '원본', 1), failed, pending]).rows.map(
        (r) => r.bodyText,
      ),
    ).toEqual(['보내는 중']);
  });
});

describe('위조된 수정본이 진짜 수정을 밀어내지 못한다 (2026-10-31)', () => {
  it('A 의 수정 뒤에 B 가 A 의 메시지를 겨냥한 더 늦은 줄을 보내도 A 의 수정이 남는다', () => {
    const rows = [
      row('m1', 'alice', '7시', 1),
      row(
        'e1',
        'alice',
        encodeEditBodyText({ messageId: 'm1', senderId: 'alice' }, '7시', '8시'),
        2,
      ),
      // B 가 자기를 작성자라고 적었다(보낸 사람 == 적힌 작성자) — 대상은 A 의 메시지.
      row('e2', 'bob', encodeEditBodyText({ messageId: 'm1', senderId: 'bob' }, '7시', '조작'), 3),
    ];
    const folded = foldMessageEdits(rows);
    expect(folded.rows.map((r) => [r.messageId, r.bodyText])).toEqual([['m1', '8시']]);
    expect(folded.editedIds.has('m1')).toBe(true);
    // 수정 시각도 진짜 작성자의 것 — 위조된 줄의 더 늦은 시각이 아니다.
    expect(folded.editedAt.get('m1')).toBe(2);
  });
});

describe('수정본 줄 찾기 · 미리보기 헬퍼 (2026-10-31)', () => {
  const editOf = (target: string, by: string, author = by) => ({
    senderId: by,
    bodyText: encodeEditBodyText({ messageId: target, senderId: author }, 'x', 'y'),
  });

  it('isOwnEditOf — 보낸 사람 · 적힌 작성자 · 대상이 모두 맞아야 한다(대소문자 무시)', () => {
    expect(isOwnEditOf(editOf('m1', 'Alice'), 'm1', 'alice')).toBe(true);
    expect(isOwnEditOf(editOf('m2', 'alice'), 'm1', 'alice')).toBe(false);
    expect(isOwnEditOf(editOf('m1', 'bob'), 'm1', 'alice')).toBe(false);
    expect(isOwnEditOf(editOf('m1', 'bob', 'alice'), 'm1', 'alice')).toBe(false);
    expect(isOwnEditOf({ senderId: 'alice', bodyText: '그냥 글' }, 'm1', 'alice')).toBe(false);
  });

  it('editTargetNeedle 은 수정본 본문 안에 그대로 들어 있다 — 사용자 글로는 못 만든다', () => {
    const wire = encodeEditBodyText({ messageId: 'abc123', senderId: 'a' }, 'x', 'y');
    expect(wire.includes(editTargetNeedle('abc123'))).toBe(true);
    const sneaky = encodeEditBodyText(
      { messageId: 'zzz', senderId: 'a' },
      '"messageId":"abc123"',
      '"messageId":"abc123"',
    );
    expect(sneaky.includes(editTargetNeedle('abc123'))).toBe(false);
  });

  it('editedPreviewBody — 확인된 수정본만 얹고 답장이던 원본은 인용을 둔다', () => {
    const last = { messageId: 'm1', senderId: 'alice', bodyText: '7시' };
    const edit = {
      senderId: 'alice',
      bodyText: encodeEditBodyText({ messageId: 'm1', senderId: 'alice' }, '7시', '8시'),
    };
    expect(editedPreviewBody(last, edit)).toBe('8시');
    expect(editedPreviewBody(last, null)).toBe('7시');
    expect(editedPreviewBody(last, { ...edit, senderId: 'bob' })).toBe('7시');
    const reply = encodeReplyBodyText({ messageId: 'm0', senderId: 'b', snippet: 'q' }, '답');
    const replied = editedPreviewBody({ ...last, bodyText: reply }, edit);
    expect(decodeReplyBodyText(replied ?? '')).toEqual({
      quote: { messageId: 'm0', senderId: 'b', snippet: 'q' },
      text: '8시',
    });
  });
});
