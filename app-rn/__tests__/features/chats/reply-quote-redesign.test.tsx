/**
 * 답장 인용 블록 · "답장 중" 바 — 2026-08 리디자인 회귀 방어.
 *
 * 머지 감사에서 이 두 컴포넌트만 옛 라임(#C6E96B)과 그 파생색(#B4D75F 등)을
 * 하드코딩한 채 남아 있었다. 말풍선·전송 버튼은 리디자인 라임(#D8F859)이라
 * 답장을 쓸 때·답장 버블마다 라임이 두 종류로 튀었다 — 스레드 자체 주석의
 * '같은 화면에 라임 두 종류 금지' 규칙 위반. 이 테스트는 강조색이 리디자인
 * 토큰 축(라임 위 onLimeHeadline/onLimeBody · 어두운 위 lime/onDarkAccent)에
 * 고정돼 있는지 못박는다.
 *
 * 두 컴포넌트는 훅이 없는 순수 표시 컴포넌트라 QueryClientProvider 불필요.
 */

import { render } from '@testing-library/react-native';
import React from 'react';
import { StyleSheet } from 'react-native';

import { ReplyComposerBar, ReplyQuoteBlock } from '@/features/chats/components/reply-quote';
// 2026-11-03: 채팅방 강조색 = 고른 마스티콘 색(기본 라임 #E0EC63, 내 말풍선과 같은 색).
import { MASTICON_COLOR } from '@/features/chats/veil-masticon';
import { redesignColors } from '@/theme/redesign';

import type { ReplyQuoteWire } from '@/features/chats/normal-reply-body-codec';
import { useVeilPatternStore } from '@/features/chats/veil-pattern-store';

// 내 말풍선 · 상대 온라인 배지 색은 설정의 마스티콘을 따른다(2026-10-02). 이 파일의 색 단언은
// 라임 말풍선 기준이라 라임(기본값)으로 고정한다(문어=파랑은 흰 글자 — my-bubble-color.test).
beforeEach(() => useVeilPatternStore.setState({ pattern: 'lime' }));
afterEach(() => useVeilPatternStore.setState({ pattern: 'lime' }));

const QUOTE: ReplyQuoteWire = {
  messageId: 'm_origin',
  senderId: 'yuna',
  snippet: '원본 메시지',
};

/** 렌더 트리 전체의 style 을 평탄화해 색 값만 모은다 — 옛 라임 잔존 검사용. */
function collectColors(node: unknown, out: string[] = []): string[] {
  if (Array.isArray(node)) {
    node.forEach((child) => collectColors(child, out));
    return out;
  }
  if (!node || typeof node !== 'object') return out;
  const typed = node as { props?: { style?: unknown }; children?: unknown };
  if (typed.props?.style !== undefined) {
    const flat = StyleSheet.flatten(typed.props.style as never) as Record<string, unknown>;
    for (const key of ['color', 'backgroundColor', 'borderLeftColor', 'borderColor']) {
      const value = flat[key];
      if (typeof value === 'string') out.push(value);
    }
  }
  collectColors(typed.children, out);
  return out;
}

const OLD_LIME_FAMILY = ['#C6E96B', '#B4D75F', '#3E5A00', '#2C4200'];

describe('답장 인용 · 리디자인', () => {
  it('내 인용 블록(라임 말풍선 위)은 onLime 축 — 옛 라임 파생색이 없다', async () => {
    const view = await render(<ReplyQuoteBlock quote={QUOTE} mine />);

    // 2026-09-29 목업: 왼쪽 강조 막대 대신 "Reply to …" · 원문 · 아래 구분선.
    const block = view.getByTestId('reply-quote-block');
    expect(StyleSheet.flatten(block.props.style).borderLeftWidth).toBeUndefined();
    expect(view.getByTestId('reply-quote-divider')).toBeTruthy();

    const author = view.getByText('Reply to yuna');
    expect(StyleSheet.flatten(author.props.style).color).toBe(redesignColors.onLimeHeadline);
    const snippet = view.getByText('원본 메시지');
    expect(StyleSheet.flatten(snippet.props.style).color).toBe(redesignColors.onLimeHeadline);
    // 원문은 최대 2줄.
    expect(snippet.props.numberOfLines).toBe(2);

    await view.unmount();
  });

  it('상대 인용 블록(어두운 말풍선 위)의 강조는 리디자인 라임이다', async () => {
    const view = await render(<ReplyQuoteBlock quote={QUOTE} mine={false} />);

    const author = view.getByText('Reply to yuna');
    expect(StyleSheet.flatten(author.props.style).color).toBe(MASTICON_COLOR.lime);

    await view.unmount();
  });

  it('"답장 중" 바는 surface 띠 위 라임 "Reply to …" 다', async () => {
    const view = await render(<ReplyComposerBar quote={QUOTE} onCancel={() => {}} />);

    const bar = view.getByTestId('reply-composer-bar');
    expect(StyleSheet.flatten(bar.props.style).backgroundColor).toBe(redesignColors.surface);

    const author = view.getByText('Reply to yuna');
    expect(StyleSheet.flatten(author.props.style).color).toBe(MASTICON_COLOR.lime);

    await view.unmount();
  });

  it('옛 라임(#C6E96B) 계열이 어디에도 남아 있지 않다', async () => {
    const mine = await render(<ReplyQuoteBlock quote={QUOTE} mine />);
    const theirs = await render(<ReplyQuoteBlock quote={QUOTE} mine={false} />);
    const composer = await render(<ReplyComposerBar quote={QUOTE} onCancel={() => {}} />);

    const all = [
      ...collectColors(mine.toJSON()),
      ...collectColors(theirs.toJSON()),
      ...collectColors(composer.toJSON()),
    ].map((c) => c.toUpperCase());

    for (const banned of OLD_LIME_FAMILY) {
      expect(all).not.toContain(banned);
    }

    await mine.unmount();
    await theirs.unmount();
    await composer.unmount();
  });
});

describe('답장 인용 · 원작자 이름', () => {
  // 인용 wire 에는 senderId 만 실린다. 닉네임 조인은 방을 아는 스레드 몫이라,
  // 이 컴포넌트는 넘겨받은 표시명을 쓰고 없으면 예전처럼 아이디로 떨어진다.
  it('authorLabel 을 주면 그것을, 안 주면 senderId 를 그린다', async () => {
    const labelled = await render(
      <ReplyQuoteBlock quote={QUOTE} mine={false} authorLabel="유나" />,
    );
    expect(labelled.queryByText('Reply to 유나')).not.toBeNull();
    expect(labelled.queryByText('Reply to yuna')).toBeNull();
    await labelled.unmount();

    const bare = await render(<ReplyQuoteBlock quote={QUOTE} mine={false} />);
    expect(bare.queryByText('Reply to yuna')).not.toBeNull();
    await bare.unmount();
  });

  it('"답장 중" 바도 같은 규칙을 쓴다', async () => {
    const view = await render(
      <ReplyComposerBar quote={QUOTE} onCancel={() => {}} authorLabel="유나" />,
    );
    expect(view.queryByText('Reply to 유나')).not.toBeNull();
    await view.unmount();
  });
});
