/**
 * 목록 미리보기 — 무엇을 보여주고 무엇을 가리는가.
 *
 * ⚠️ 회귀 방어: 미리보기가 보호를 우회하면 안 된다.
 *   - 비밀방은 모듈 게이트를 통과해야 열람할 수 있다.
 *   - 비밀번호가 걸린 방은 사용자가 직접 "들어올 때 확인받겠다" 고 건 잠금이다.
 * 둘 중 하나라도 본문이 새면 그 보호를 건 이유가 사라진다.
 */

import type { ChatRow } from '@/features/chats/chats-model';
import { listPreviewText } from '@/features/chats/list-preview-text';
import { encodeEditBodyText } from '@/features/chats/message-edit';
import { encodeMediaBodyText } from '@/features/chats/normal-media-body-codec';
import { useRoomLockStore } from '@/features/chats/room-lock-store';
import { PREVIEW_HIDDEN_REASON } from '@/features/chats/components/chat-preview-sheet';
import {
  PREVIEW_LIMIT,
  previewVisibility,
  toPreviewMessages,
} from '@/features/chats/use-chat-preview';

function row(over: Partial<ChatRow> = {}): ChatRow {
  return {
    id: 'r_1',
    title: 'bob',
    preview: '',
    timeLabel: '',
    lastMessageAt: null,
    unreadCount: 0,
    isGroup: false,
    isSecret: false,
    isSecretGroup: false,
    memberCount: null,
    peerUsername: 'bob',
    ...over,
  } as ChatRow;
}

beforeEach(() => {
  useRoomLockStore.setState({ locked: {}, hydrated: true });
});

describe('previewVisibility', () => {
  it('일반방은 본문을 보여준다', () => {
    expect(previewVisibility(row()).hidden).toBe(false);
  });

  it('비밀 1:1 은 가린다', () => {
    const v = previewVisibility(row({ isSecret: true }));
    expect(v.hidden).toBe(true);
    expect(v.reason).toBe(PREVIEW_HIDDEN_REASON.secret);
  });

  it('비밀 단톡도 가린다', () => {
    expect(previewVisibility(row({ isSecretGroup: true })).hidden).toBe(true);
  });

  it('비밀번호가 걸린 일반방도 가린다', () => {
    useRoomLockStore.getState().setLocked('r_1', true);
    const v = previewVisibility(row());
    expect(v.hidden).toBe(true);
    expect(v.reason).toBe(PREVIEW_HIDDEN_REASON.locked);
  });

  it('잠금을 풀면 다시 보여준다', () => {
    useRoomLockStore.getState().setLocked('r_1', true);
    useRoomLockStore.getState().setLocked('r_1', false);
    expect(previewVisibility(row()).hidden).toBe(false);
  });

  it('가릴 때는 항상 사유가 있다 — 이유 없는 빈 화면은 고장으로 읽힌다', () => {
    // 사유 코드가 있어야 화면이 아이콘·제목·부제를 고를 수 있다(문구 표는 화면 몫).
    expect(previewVisibility(row({ isSecret: true })).reason).not.toBeNull();
    expect(previewVisibility(row()).reason).toBeNull();
  });
});

describe('toPreviewMessages', () => {
  const msgs = [
    { messageId: 'a', senderId: 'bob', bodyText: '1', timestamp: 1 },
    { messageId: 'b', senderId: 'me', bodyText: '2', timestamp: 2 },
    { messageId: 'c', senderId: 'bob', bodyText: '3', timestamp: 3 },
    { messageId: 'd', senderId: 'me', bodyText: '4', timestamp: 4 },
  ];

  it('시간 순서를 유지한다 — 맨 뒤가 가장 최근이다', () => {
    const out = toPreviewMessages(msgs, 'me');
    expect(out.map((m) => m.messageId)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('최근 PREVIEW_LIMIT 개까지만 자른다', () => {
    const many = Array.from({ length: PREVIEW_LIMIT + 5 }, (_, i) => ({
      messageId: `m${i}`,
      senderId: 'bob',
      bodyText: String(i),
      timestamp: i,
    }));
    const out = toPreviewMessages(many, 'me');

    expect(out).toHaveLength(PREVIEW_LIMIT);
    // 잘리는 쪽은 **오래된 앞부분**이다 — 최신이 사라지면 미리보기가 아니다.
    expect(out[out.length - 1].messageId).toBe(`m${PREVIEW_LIMIT + 4}`);
  });

  it('내 메시지를 구분한다 (대소문자 무관)', () => {
    const out = toPreviewMessages(msgs, 'ME');
    expect(out.map((m) => m.mine)).toEqual([false, true, false, true]);
  });

  it('본문 없는 미디어 메시지는 종류만 알려 준다', () => {
    const out = toPreviewMessages([{ ...msgs[0], bodyText: null }], 'me');
    expect(out[0].bodyText).toBe('(Attachment)');
  });

  it('메시지가 없으면 빈 배열', () => {
    expect(toPreviewMessages([], 'me')).toEqual([]);
  });
});

describe('toPreviewMessages · 봉투', () => {
  const media = (album?: { id: string; index: number; count: number }) =>
    encodeMediaBodyText(
      {
        contentType: 'image/jpeg',
        originalSize: 1024,
        attachmentId: 'att',
        digest: new Uint8Array(32),
        mediaKey: new Uint8Array(32),
        mediaNonce: new Uint8Array(12),
      },
      { filename: 'IMG_8446.jpg', ...(album && { album }) },
    );
  const row = (n: number, bodyText: string | null) => ({
    messageId: `m${n}`,
    senderId: 'peer',
    bodyText,
    timestamp: n,
  });

  it('사진은 봉투 원문이 아니라 문구로 보인다', () => {
    const [out] = toPreviewMessages([row(1, media())], 'me');
    expect(out?.bodyText).toBe(listPreviewText(media()));
    expect(out?.bodyText).not.toContain('IMG_8446');
    expect(out?.bodyText).not.toContain('"album"');
  });

  it('묶음 사진은 장마다 줄이 생기지 않고 한 줄로 접힌다', () => {
    const album = (index: number) => ({ id: 'a1', index, count: 2 });
    const out = toPreviewMessages(
      [row(1, media(album(0))), row(2, media(album(1))), row(3, '안녕')],
      'me',
    );
    expect(out.map((m) => m.messageId)).toEqual(['m2', 'm3']);
    expect(out[0]?.bodyText).toBe(listPreviewText(media(album(0))));
    expect(out[0]?.albumMembers?.map((m) => m.messageId)).toEqual(['m1', 'm2']);
  });

  it('수정본 줄은 따로 안 보이고 원본 글이 고쳐진 글로 보인다', () => {
    const out = toPreviewMessages(
      [
        row(1, '오타'),
        { ...row(2, encodeEditBodyText({ messageId: 'm1', senderId: 'peer' }, '오타', '고친 글')) },
      ],
      'me',
    );
    expect(out.map((m) => m.bodyText)).toEqual(['고친 글']);
  });
});
