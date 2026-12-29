/**
 * 답장 인용 · 이모티콘 / 게임 원문 — 2026-12-15 제보.
 *
 * 이모티콘에 답장하면 인용 줄에 `[[BINU_STICKER]] pack=pink…` 가 그대로 보였다. 스니펫에는
 * 원본 본문(태그 + key=value 줄)이 120자까지 실려 오기 때문이다. 보여 줄 때 라벨로 바꾼다 —
 * 이미 오간 답장 · 옛 앱이 보낸 답장도 같은 원문을 싣고 오니 보내는 쪽이 아니라 표시 쪽에서.
 */

import { render } from '@testing-library/react-native';
import React from 'react';

import { ReplyComposerBar, ReplyQuoteBlock } from '@/features/chats/components/reply-quote';
import { useLanguageStore } from '@/features/i18n/language-store';
import { buildStickerBody } from '@/features/stickers/sticker-body';

import type { ReplyQuoteWire } from '@/features/chats/normal-reply-body-codec';

const STICKER_BODY = buildStickerBody({ pack: 'pink', id: 'hello', tint: 'lime' }, '안녕');

function quoteOf(snippet: string): ReplyQuoteWire {
  return { messageId: 'm_origin', senderId: 'yuna', snippet };
}

afterEach(() => useLanguageStore.setState({ language: 'ko' }));

describe('답장 인용 · 이모티콘 / 게임', () => {
  beforeEach(() => useLanguageStore.setState({ language: 'ko' }));

  it('말풍선 인용 — 이모티콘 원문 대신 "이모티콘"', async () => {
    const view = await render(<ReplyQuoteBlock quote={quoteOf(STICKER_BODY)} mine />);
    expect(view.getByText('이모티콘')).toBeTruthy();
    expect(view.queryByText(/BINU_STICKER/)).toBeNull();
  });

  it('120자에서 잘린 스니펫도 이모티콘으로 읽는다', async () => {
    const cut = `  ${STICKER_BODY}`.slice(0, 20);
    const view = await render(<ReplyQuoteBlock quote={quoteOf(cut)} mine={false} />);
    expect(view.getByText('이모티콘')).toBeTruthy();
  });

  it('입력창 위 "답장 중" 바도 같은 라벨', async () => {
    const view = await render(
      <ReplyComposerBar quote={quoteOf(STICKER_BODY)} onCancel={() => {}} />,
    );
    expect(view.getByText('이모티콘')).toBeTruthy();
    expect(view.queryByText(/BINU_STICKER/)).toBeNull();
  });

  it('게임 원문은 "게임"', async () => {
    const view = await render(
      <ReplyQuoteBlock quote={quoteOf('[[BINU_GAME]]\nkind=challenge\ngame=rps')} mine />,
    );
    expect(view.getByText('게임')).toBeTruthy();
    expect(view.queryByText(/BINU_GAME/)).toBeNull();
  });

  it('영어 화면에서는 Sticker', async () => {
    useLanguageStore.setState({ language: 'en' });
    const view = await render(<ReplyQuoteBlock quote={quoteOf(STICKER_BODY)} mine />);
    expect(view.getByText('Sticker')).toBeTruthy();
  });

  it('보통 글은 그대로', async () => {
    const view = await render(<ReplyQuoteBlock quote={quoteOf('스티커 어디서 받아?')} mine />);
    expect(view.getByText('스티커 어디서 받아?')).toBeTruthy();
  });
});
