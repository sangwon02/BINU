/**
 * 메시지 롱프레스 메뉴 (2026-10-31 보강) — `signal-message-action-menu.tsx`.
 *
 * 지키는 것:
 *   - '댓글' 은 메뉴 Modal 이 **완전히 사라진 뒤에** 댓글 화면을 연다(iOS). 시트가 내려가는
 *     애니메이션만 끝나고 Modal 이 아직 해제 중일 때 두 번째 Modal 을 띄우면 iOS 가 조용히 버린다
 *     (`useSheetActionLaunch`). 신호가 안 오면 안전망 시간 뒤에 연다. 안드로이드는 바로 연다.
 *   - 수정 저장은 iOS 조합 중인 한글을 확정한 글로 보낸다.
 *   - 공감 줄은 끌 수 있다(댓글 화면 안의 메뉴).
 */

import { act, fireEvent, render } from '@testing-library/react-native';
import React, { useState } from 'react';
import { Platform } from 'react-native';

import {
  SignalMessageActionMenu,
  useLaunchAfterMenu,
} from '@/features/chats/components/signal-message-action-menu';

const mockSetString = jest.fn(async (_text: string) => true);
jest.mock('expo-clipboard', () => ({
  setStringAsync: (text: string) => mockSetString(text),
}));

const mockComposition: { can: boolean; committed: string | null } = { can: false, committed: null };
jest.mock('@/features/chats/text-composition', () => ({
  canCommitTextComposition: () => mockComposition.can,
  commitTextComposition: async () => mockComposition.committed,
}));

interface Msg {
  messageId: string;
  senderId: string;
  bodyText: string | null;
}

const TARGET: Msg = { messageId: 'm1', senderId: 'bob', bodyText: '점심 뭐 먹지' };

function Host({ open, initial = TARGET }: { open: (m: Msg) => void; initial?: Msg }) {
  const [target, setTarget] = useState<Msg | null>(initial);
  const launch = useLaunchAfterMenu(open);
  return (
    <SignalMessageActionMenu
      key={target?.messageId ?? 'none'}
      target={target}
      onClose={() => setTarget(null)}
      mine={false}
      myReaction={null}
      onPickReaction={() => undefined}
      onDeleteSelf={() => undefined}
      onDeleteAll={() => undefined}
      onComment={launch.run}
      onDismiss={launch.onDismiss}
      testIDPrefix="m"
    />
  );
}

function setPlatform(os: 'ios' | 'android'): () => void {
  const original = Platform.OS;
  Object.defineProperty(Platform, 'OS', { configurable: true, get: () => os });
  return () => Object.defineProperty(Platform, 'OS', { configurable: true, get: () => original });
}

beforeEach(() => {
  mockComposition.can = false;
  mockComposition.committed = null;
});

describe("'댓글' — 메뉴가 다 사라진 뒤에 연다", () => {
  it('iOS — 메뉴 Modal 의 onDismiss 뒤에 한 번만 연다', async () => {
    const restore = setPlatform('ios');
    try {
      const open = jest.fn();
      const view = await render(<Host open={open} />);
      // 닫히면 Modal 이 트리에서 빠지므로 열려 있을 때 집어 둔다.
      const dismiss = view.getByTestId('m-modal').props.onDismiss as () => void;
      await act(async () => {
        fireEvent.press(view.getByTestId('m-comment'));
      });
      expect(open).not.toHaveBeenCalled();
      await act(async () => {
        dismiss();
      });
      expect(open).toHaveBeenCalledTimes(1);
      expect(open).toHaveBeenCalledWith(TARGET);
    } finally {
      restore();
    }
  });

  it('iOS — 해제 신호가 끝내 안 와도 안전망 시간 뒤에는 연다', async () => {
    const restore = setPlatform('ios');
    jest.useFakeTimers();
    try {
      const open = jest.fn();
      const view = await render(<Host open={open} />);
      await act(async () => {
        fireEvent.press(view.getByTestId('m-comment'));
      });
      expect(open).not.toHaveBeenCalled();
      await act(async () => {
        jest.advanceTimersByTime(1000);
      });
      expect(open).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
      restore();
    }
  });

  it('안드로이드 — 누르는 즉시 연다', async () => {
    const restore = setPlatform('android');
    try {
      const open = jest.fn();
      const view = await render(<Host open={open} />);
      await act(async () => {
        fireEvent.press(view.getByTestId('m-comment'));
      });
      expect(open).toHaveBeenCalledWith(TARGET);
    } finally {
      restore();
    }
  });
});

describe('수정 저장 · 공감 줄', () => {
  function EditHost({ onEditSubmit }: { onEditSubmit: (m: Msg, body: string) => void }) {
    return (
      <SignalMessageActionMenu
        target={{ messageId: 'm2', senderId: 'me', bodyText: '내일 7시' }}
        onClose={() => undefined}
        mine
        canEdit
        myReaction={null}
        onPickReaction={() => undefined}
        onEditSubmit={onEditSubmit}
        onDeleteSelf={() => undefined}
        onDeleteAll={() => undefined}
        testIDPrefix="e"
      />
    );
  }

  it('iOS 조합 중인 한글을 확정한 글로 저장한다', async () => {
    mockComposition.can = true;
    mockComposition.committed = '내일 8시야';
    const onEditSubmit = jest.fn();
    const view = await render(<EditHost onEditSubmit={onEditSubmit} />);
    await act(async () => {
      fireEvent.press(view.getByTestId('e-edit'));
    });
    await act(async () => {
      fireEvent.changeText(view.getByTestId('e-edit-input'), '내일 8시ㅇ');
    });
    await act(async () => {
      fireEvent.press(view.getByTestId('e-edit-save'));
    });
    expect(onEditSubmit).toHaveBeenCalledTimes(1);
    expect(onEditSubmit.mock.calls[0]?.[1]).toBe('내일 8시야');
  });

  it('확정한 글이 원래 글과 같으면 보내지 않는다', async () => {
    mockComposition.can = true;
    mockComposition.committed = '내일 7시';
    const onEditSubmit = jest.fn();
    const view = await render(<EditHost onEditSubmit={onEditSubmit} />);
    await act(async () => {
      fireEvent.press(view.getByTestId('e-edit'));
    });
    await act(async () => {
      fireEvent.changeText(view.getByTestId('e-edit-input'), '내일 7시ㅇ');
    });
    await act(async () => {
      fireEvent.press(view.getByTestId('e-edit-save'));
    });
    expect(onEditSubmit).not.toHaveBeenCalled();
  });

  it('showReactions={false} 면 공감 줄이 없다', async () => {
    const view = await render(
      <SignalMessageActionMenu
        target={TARGET}
        onClose={() => undefined}
        mine
        showReactions={false}
        myReaction={null}
        onPickReaction={() => undefined}
        onDeleteSelf={() => undefined}
        onDeleteAll={() => undefined}
        testIDPrefix="c"
      />,
    );
    expect(view.queryByTestId('c-react-heart')).toBeNull();
    expect(view.getByTestId('c-delete-all')).toBeTruthy();
  });
});

describe('복사 (2026-11-09)', () => {
  function CopyHost({
    copyText,
    veiled = false,
  }: {
    copyText?: (m: Msg) => string | null;
    veiled?: boolean;
  }) {
    const [target, setTarget] = useState<Msg | null>(TARGET);
    return (
      <SignalMessageActionMenu
        target={target}
        onClose={() => setTarget(null)}
        mine={false}
        myReaction={null}
        onPickReaction={() => undefined}
        onDeleteSelf={() => undefined}
        onDeleteAll={() => undefined}
        {...(copyText && { copyText })}
        veiled={veiled}
        testIDPrefix="m"
      />
    );
  }

  beforeEach(() => mockSetString.mockClear());

  it('글이면 복사 버튼이 서고, 누르면 그 글을 클립보드에 넣는다', async () => {
    const view = await render(<CopyHost copyText={(m) => m.bodyText} />);
    await act(async () => {
      fireEvent.press(view.getByTestId('m-copy'));
    });
    expect(mockSetString).toHaveBeenCalledWith('점심 뭐 먹지');
  });

  it('글이 아니면(null) · 가려진 글이면 버튼이 없다', async () => {
    const none = await render(<CopyHost copyText={() => null} />);
    expect(none.queryByTestId('m-copy')).toBeNull();
    await none.unmount();
    const veiled = await render(<CopyHost copyText={(m) => m.bodyText} veiled />);
    expect(veiled.queryByTestId('m-copy')).toBeNull();
  });
});
