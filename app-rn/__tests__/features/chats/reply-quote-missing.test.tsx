/**
 * 원래 메시지가 사라진 인용 (2026-10-31) — 흐름에 남긴 댓글(`foldComments` `orphanIds`)의 인용에는
 * 지운 원래 메시지의 글이 사본으로 들어 있다. 그 글을 그리면 '모두에게서 삭제' · 사라지는 메시지 ·
 * 3초펑으로 지운 글이 댓글 말풍선에 그대로 되살아난다.
 *
 * 지키는 것: `missing` 이면 사본 대신 중립 문구를 그리고, 눌러도 아무 데로 가지 않는다(길게 누르면
 * 말풍선 메뉴는 그대로). `missing` 이 아니면 예전 그대로다.
 */

import { fireEvent, render } from '@testing-library/react-native';
import React from 'react';

import { ReplyQuoteBlock } from '@/features/chats/components/reply-quote';
import { useLanguageStore } from '@/features/i18n/language-store';

import type { ReplyQuoteWire } from '@/features/chats/normal-reply-body-codec';

const QUOTE: ReplyQuoteWire = {
  messageId: 'm-deleted',
  senderId: 'yuna',
  snippet: '내일 7시 X에서',
};

afterEach(() => {
  useLanguageStore.setState({ language: 'en' });
});

describe('ReplyQuoteBlock · 원래 메시지가 사라진 인용', () => {
  it('사본 글 대신 중립 문구를 그린다', async () => {
    const view = await render(<ReplyQuoteBlock quote={QUOTE} mine={false} missing />);
    expect(view.queryByText('내일 7시 X에서')).toBeNull();
    expect(view.getByTestId('reply-quote-missing').props.children).toBe(
      'Original message not found',
    );
    // 누구의 말에 단 것인지는 그대로 보인다(글은 아니다).
    expect(view.getByText('Reply to yuna')).toBeTruthy();
    await view.unmount();
  });

  it('한국어 문구', async () => {
    useLanguageStore.setState({ language: 'ko' });
    const view = await render(<ReplyQuoteBlock quote={QUOTE} mine missing />);
    expect(view.getByText('원본 메시지를 찾을 수 없어요')).toBeTruthy();
    await view.unmount();
  });

  it('누를 곳이 아니다 — onPress 를 받아도 버튼을 만들지 않는다(갈 곳이 없다)', async () => {
    const view = await render(
      <ReplyQuoteBlock quote={QUOTE} mine={false} onPress={jest.fn()} missing />,
    );
    // ⚠️ RNTL 의 fireEvent 는 조상 컴포넌트의 prop 까지 거슬러 올라가 부르므로 누름으로는 못 가른다 —
    // 버튼(원본으로 이동)이 그려졌는지를 본다. 스레드는 이때 onPress 자체를 넘기지 않는다.
    expect(view.queryByRole('button')).toBeNull();
    expect(view.queryByLabelText('Go to the original message')).toBeNull();
    await view.unmount();
  });

  it('missing 이 아니면 예전 그대로 — 사본 글을 그리고 누르면 원래 메시지로', async () => {
    const onPress = jest.fn();
    const view = await render(<ReplyQuoteBlock quote={QUOTE} mine={false} onPress={onPress} />);
    expect(view.getByText('내일 7시 X에서')).toBeTruthy();
    expect(view.queryByTestId('reply-quote-missing')).toBeNull();
    expect(view.getByRole('button')).toBeTruthy();
    fireEvent.press(view.getByTestId('reply-quote-block'));
    expect(onPress).toHaveBeenCalledWith('m-deleted');
    await view.unmount();
  });
});
