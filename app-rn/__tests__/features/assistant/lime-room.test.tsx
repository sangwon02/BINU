/**
 * 10 · 10-1단계 — 스레드 메시지 → 분석기 입력, 헤더 AI 버튼.
 */
import { fireEvent, render } from '@testing-library/react-native';
import React from 'react';

import {
  analyzableText,
  storedTexts,
  toThreadMessages,
  type StoredLimeRow,
} from '@/features/assistant/companion/use-lime-room';
import { FRIEND_CARD_TAG } from '@/features/chats/chat-card';
import { ChatRoomHeader } from '@/features/chats/components/chat-room-header';
import { encodeReplyBodyText } from '@/features/chats/normal-reply-body-codec';
import { sealNormalBody } from '@/features/chats/normal-sealed-envelope';
import { GAME_TAG } from '@/features/games/game-body';
import { STICKER_TAG } from '@/features/stickers/sticker-body';

describe('분석할 글', () => {
  it('글 말풍선만 — 답장은 인용을 뺀 글, 사진 · 카드 · 잠긴 메시지는 없음', () => {
    expect(analyzableText('토요일 저녁 6시 어때?')).toBe('토요일 저녁 6시 어때?');
    const reply = encodeReplyBodyText(
      { messageId: 'm1', senderId: 'bob', snippet: '언제 볼까?' },
      '좋아 그때 봐',
    );
    expect(analyzableText(reply)).toBe('좋아 그때 봐');
    expect(analyzableText('\x1EMEDIA\x1E{"v":1}')).toBeNull();
    expect(analyzableText(`${FRIEND_CARD_TAG}\nusername=bob`)).toBeNull();
    expect(analyzableText(`${STICKER_TAG}\npack=masticon\nid=hello\nlabel=안녕`)).toBeNull();
    expect(analyzableText(`${GAME_TAG}\nkind=challenge\ngame=run\nlabel=Run 103점`)).toBeNull();
    expect(analyzableText(null)).toBeNull();
    expect(analyzableText('   ')).toBeNull();
  });

  it('목록(최신이 앞) → 오래된 것부터, 보내는 중(local-)은 뺀다, 보낸이는 대소문자 무시', () => {
    const out = toThreadMessages(
      [
        { messageId: 'local-1', senderId: 'Me', bodyText: '보내는 중', timestamp: 4 },
        { messageId: 'c', senderId: 'ME', bodyText: '좋아', timestamp: 3 },
        { messageId: 'b', senderId: 'bob', bodyText: '토요일?', timestamp: 2 },
      ],
      'me',
    );
    expect(out).toEqual([
      { id: 'b', sender: 'peer', text: '토요일?', ts: 2, sentAt: 2 },
      { id: 'c', sender: 'me', text: '좋아', ts: 3, sentAt: 3 },
    ]);
  });

  it('고친 메시지는 수정 시각으로 — 자리(순서)는 원본 그대로', () => {
    const out = toThreadMessages(
      [
        { messageId: 'c', senderId: 'me', bodyText: '좋아', timestamp: 3 },
        { messageId: 'b', senderId: 'bob', bodyText: '내일 5시 강남역에서 보자', timestamp: 2 },
      ],
      'me',
      new Map([['b', 9]]),
    );
    expect(out).toEqual([
      { id: 'b', sender: 'peer', text: '내일 5시 강남역에서 보자', ts: 9, sentAt: 2 },
      { id: 'c', sender: 'me', text: '좋아', ts: 3, sentAt: 3 },
    ]);
  });

  it('저장소의 옛 메시지 — 글은 분석할 글로, 없는 메시지는 null, 고친 메시지는 고친 시각만(보호 글이어도), 못 읽음 · 보호 글 · 잠긴 글 · 사진은 뺀다', async () => {
    const reply = encodeReplyBodyText(
      { messageId: 'm1', senderId: 'bob', snippet: '언제 볼까?' },
      '토요일 2시 어때?',
    );
    const sealed = sealNormalBody({
      authorId: 'bob',
      kind: 'msg',
      targetId: '',
      quoteSenderId: '',
      inner: '토요일 2시 어때?',
    });
    const rows: Record<string, StoredLimeRow | null | undefined> = {
      text: { bodyText: reply, timestamp: 5 },
      gone: null,
      unread: undefined,
      sealed: { bodyText: sealed, timestamp: 6 },
      locked: { bodyText: null, timestamp: 7, lockedByAuthorId: 'bob' },
      photo: { bodyText: '\x1EMEDIA\x1E{"v":1}', timestamp: 8 },
      // 고친 메시지의 원본 줄은 고치기 전 글이다 — 글은 넘기지 않는다.
      edited: { bodyText: '토요일 2시 어때?', timestamp: 9, editedAt: 20 },
      sealedEdited: { bodyText: sealed, timestamp: 10, editedAt: 21 },
    };
    const load = storedTexts(async (id) => {
      if (id === 'broken') throw new Error('db locked');
      return rows[id];
    });
    const out = await load([...Object.keys(rows), 'broken']);
    expect([...out.entries()]).toEqual([
      ['text', { text: '토요일 2시 어때?', sentAt: 5 }],
      ['gone', null],
      ['edited', { editedAt: 20 }],
      ['sealedEdited', { editedAt: 21 }],
    ]);
  });
});

describe('헤더 AI 버튼', () => {
  it('넘긴 방에만 그린다 — 켜짐/꺼짐 라벨 · 누르면 토글', async () => {
    const plain = await render(<ChatRoomHeader title="엄마" onBack={() => {}} />);
    expect(plain.queryByTestId('chat-header-ai')).toBeNull();
    await plain.unmount();

    const onToggle = jest.fn();
    const off = await render(
      <ChatRoomHeader title="엄마" onBack={() => {}} aiOn={false} onToggleAi={onToggle} />,
    );
    const button = off.getByTestId('chat-header-ai');
    expect(button.props.accessibilityLabel).toBe('Lime (AI) off');
    expect(button.props.accessibilityState).toMatchObject({ checked: false });
    await fireEvent.press(button);
    expect(onToggle).toHaveBeenCalledTimes(1);
    await off.unmount();

    const on = await render(
      <ChatRoomHeader title="엄마" onBack={() => {}} aiOn onToggleAi={() => {}} />,
    );
    expect(on.getByTestId('chat-header-ai').props.accessibilityLabel).toBe('Lime (AI) on');
    await on.unmount();
  });
});
