/**
 * 채팅 반응 · 2026-09-29 목업 회귀 방어.
 *
 *  - 기본 이모티콘 5종(❤️ 😀 👀 👍 ✅) · 모르는 wire 값은 조용히 버린다(옛/새 앱 공존).
 *  - 말풍선 아래 칩: 같은 이모지는 칩 하나 · "이모지 + 인원 수" · 누르면 추가/해제.
 *  - 롱프레스 시트: 5칸 타일 · 고르면 내려가며 닫힌다(2026-10-18) · 고른 것엔 체크 배지 ·
 *    Delete for me / Delete for everyone 은 내 메시지에만 · Cancel 로 닫힌다 ·
 *    Edit 은 비밀방(canEdit)의 내 평문 메시지에만(2026-10-18 되살림).
 */

import { act, fireEvent, render } from '@testing-library/react-native';
import React from 'react';

import { ReactionRow } from '@/features/chats/components/reaction-row';
import { SignalMessageActionMenu } from '@/features/chats/components/signal-message-action-menu';
import {
  REACTION_EMOJI,
  REACTION_ORDER,
  isReactionEmoji,
  nextReaction,
  reactionsFromJson,
  summarize,
} from '@/features/chats/reactions';

describe('반응 모델 · 5종', () => {
  it('목업 순서의 5종이다', () => {
    expect(REACTION_ORDER).toEqual(['heart', 'grin', 'eyes', 'thumbs_up', 'check']);
  });

  it('새 종류도 저장본에서 살아남고, 모르는 값은 버린다', () => {
    const map = reactionsFromJson(
      JSON.stringify({ a: 'heart', b: 'thumbs_up', c: 'eyes', d: 'rocket' }),
    );
    expect(map).toEqual({ a: 'heart', b: 'thumbs_up', c: 'eyes' });
    expect(isReactionEmoji('rocket')).toBe(false);
    expect(isReactionEmoji('grin')).toBe(true);
  });

  it('한 사람은 하나만 — 같은 것을 다시 누르면 해제, 다른 것은 교체', () => {
    expect(nextReaction({ me: 'eyes' }, 'me', REACTION_EMOJI.eyes)).toBeNull();
    expect(nextReaction({ me: 'eyes' }, 'me', REACTION_EMOJI.grin)).toBe('grin');
    const summary = summarize({ me: 'grin', you: 'grin', them: 'check' }, 'me');
    expect(summary.counts.grin).toBe(2);
    expect(summary.counts.check).toBe(1);
    expect(summary.counts.heart).toBe(0);
    expect(summary.mine).toBe('grin');
  });
});

describe('말풍선 아래 반응 칩', () => {
  it('말풍선이 눌러서 보기로 가려져 있으면 칩도 숨긴다', async () => {
    const view = await render(
      <ReactionRow reactions={{ a: 'check' }} selfId="me" mine={false} hidden />,
    );
    expect(view.queryByTestId('reaction-chip-check')).toBeNull();

    await view.rerender(<ReactionRow reactions={{ a: 'check' }} selfId="me" mine={false} />);
    expect(view.getByTestId('reaction-chip-check')).toBeTruthy();
  });

  it('같은 이모지는 칩 하나로 모아 인원 수를 쓴다 (목업 순서)', async () => {
    const view = await render(
      <ReactionRow reactions={{ a: 'check', b: 'heart', c: 'check' }} selfId="me" mine />,
    );
    expect(view.getByTestId('reaction-chip-heart')).toBeTruthy();
    expect(view.getByTestId('reaction-chip-check')).toBeTruthy();
    expect(view.queryByTestId('reaction-chip-grin')).toBeNull();
    expect(view.getByText('2')).toBeTruthy();
    await view.unmount();
  });

  it('아무 반응도 없으면 아무것도 그리지 않는다', async () => {
    const view = await render(<ReactionRow reactions={{}} selfId="me" mine={false} />);
    expect(view.toJSON()).toBeNull();
    await view.unmount();
  });

  it('칩을 누르면 그 이모지로 토글한다', async () => {
    const onToggle = jest.fn();
    const view = await render(
      <ReactionRow reactions={{ a: 'eyes' }} selfId="me" mine={false} onToggle={onToggle} />,
    );
    await act(async () => {
      fireEvent.press(view.getByTestId('reaction-chip-eyes'));
    });
    expect(onToggle).toHaveBeenCalledWith('eyes');
    await view.unmount();
  });
});

describe('롱프레스 반응 시트', () => {
  const MESSAGE = { messageId: 'm1', senderId: 'me', bodyText: 'hi' };

  function renderMenu(
    overrides: Partial<React.ComponentProps<typeof SignalMessageActionMenu>> = {},
  ) {
    const props = {
      target: MESSAGE,
      onClose: jest.fn(),
      mine: true,
      myReaction: null,
      onPickReaction: jest.fn(),
      onDeleteSelf: jest.fn(),
      onDeleteAll: jest.fn(),
      testIDPrefix: 'menu',
      ...overrides,
    };
    return { props, viewPromise: render(<SignalMessageActionMenu {...props} />) };
  }

  it('5칸 타일이고, 고르면 반응을 보낸 뒤 시트가 내려가며 닫힌다', async () => {
    const order: string[] = [];
    const onPickReaction = jest.fn(() => order.push('pick'));
    const onClose = jest.fn(() => order.push('close'));
    const { viewPromise } = renderMenu({ onPickReaction, onClose });
    const view = await viewPromise;
    expect(view.getByText('Reactions')).toBeTruthy();
    for (const emoji of REACTION_ORDER) {
      expect(view.getByTestId(`menu-react-${emoji}`)).toBeTruthy();
    }
    await act(async () => {
      fireEvent.press(view.getByTestId('menu-react-thumbs_up'));
    });
    expect(onPickReaction).toHaveBeenCalledWith('thumbs_up');
    // 반응이 먼저 나가고 닫힌다 — 닫힌 뒤엔 스레드가 대상 메시지를 잊는다.
    expect(order).toEqual(['pick', 'close']);
    await view.unmount();
  });

  it('고른 반응에만 체크 배지가 붙는다', async () => {
    const { viewPromise } = renderMenu({ myReaction: 'eyes' });
    const view = await viewPromise;
    expect(view.getByTestId('menu-react-eyes-selected')).toBeTruthy();
    expect(view.queryByTestId('menu-react-heart-selected')).toBeNull();
    await view.unmount();
  });

  it('내 메시지에만 Delete for me / Delete for everyone 이 있다', async () => {
    const mine = await renderMenu().viewPromise;
    expect(mine.getByText('Delete for me')).toBeTruthy();
    expect(mine.getByText('Delete for everyone')).toBeTruthy();
    await mine.unmount();

    const theirs = await renderMenu({ mine: false }).viewPromise;
    expect(theirs.queryByText('Delete for me')).toBeNull();
    expect(theirs.queryByText('Delete for everyone')).toBeNull();
    await theirs.unmount();
  });

  // 2026-10-18 되살림 — 비밀방(canEdit + onEditSubmit)의 내 평문 메시지에만 Edit 이 뜬다.
  it('Edit 은 canEdit · 콜백 · 내 메시지가 모두 있을 때만 보인다', async () => {
    const onEditSubmit = jest.fn();
    const shown = await renderMenu({ canEdit: true, onEditSubmit }).viewPromise;
    expect(shown.getByTestId('menu-edit')).toBeTruthy();
    await shown.unmount();

    for (const overrides of [
      { onEditSubmit },
      { canEdit: true },
      { canEdit: true, onEditSubmit, mine: false },
    ]) {
      const hidden = await renderMenu(overrides).viewPromise;
      expect(hidden.queryByTestId('menu-edit')).toBeNull();
      await hidden.unmount();
    }
  });

  it('Edit → 고친 본문을 저장하면 다듬은 글로 넘기고 닫힌다 · 그대로면 저장 불가', async () => {
    const onEditSubmit = jest.fn();
    const { props, viewPromise } = renderMenu({ canEdit: true, onEditSubmit });
    const view = await viewPromise;
    await act(async () => {
      fireEvent.press(view.getByTestId('menu-edit'));
    });
    expect(view.getByText('Edit Message')).toBeTruthy();
    expect(view.getByTestId('menu-edit-save').props.accessibilityState.disabled).toBe(true);

    await act(async () => {
      fireEvent.changeText(view.getByTestId('menu-edit-input'), '  hello  ');
    });
    await act(async () => {
      fireEvent.press(view.getByTestId('menu-edit-save'));
    });
    expect(onEditSubmit).toHaveBeenCalledWith(MESSAGE, 'hello');
    expect(props.onClose).toHaveBeenCalledTimes(1);
    await view.unmount();
  });

  it('Cancel 을 누르면 닫힌다', async () => {
    const { props, viewPromise } = renderMenu();
    const view = await viewPromise;
    await act(async () => {
      fireEvent.press(view.getByTestId('menu-cancel'));
    });
    expect(props.onClose).toHaveBeenCalledTimes(1);
    await view.unmount();
  });
});
