/**
 * 메시지 수정 시트가 자판에 가리지 않는다 (2026-10-29).
 *
 * 롱프레스 시트의 수정 칸은 autoFocus 라 열자마자 자판이 올라오는데, RN `Modal` 은 자판에
 * 맞춰 줄지 않아(iOS 는 원래, 안드로이드는 edge-to-edge) 시트 아래쪽의 수정 칸 · 저장 버튼이
 * 자판에 통째로 덮였다. 시트가 `useKeyboardLift` 의 높이만큼 아래 여백을 늘려 자판 위로
 * 올라오는지, 자판이 내려가면 예전 여백으로 돌아오는지를 잡는다.
 *
 * 올라온 시트는 칸 아래가 자판 높이만큼 차 있어서, 긴 글을 고칠 때 칸이 글만큼 길어지면 시트가
 * 화면 위로 넘친다. 수정 칸이 입력창과 같은 "최대 5줄" 에서 멈추고 안에서 스크롤하는지도 잡는다.
 */

import { act, fireEvent, render } from '@testing-library/react-native';
import React from 'react';
import {
  Dimensions,
  Keyboard,
  StyleSheet,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';

import { MessageActionMenu } from '@/features/chats/components/message-action-menu';
import { SignalMessageActionMenu } from '@/features/chats/components/signal-message-action-menu';
import type { ChatMessage } from '@/features/chats/chat-room-model';

/** 등록된 키보드 리스너를 잡아 두고 직접 발화시킨다(use-composer-bottom-inset 테스트와 같은 방식). */
function captureKeyboardListeners() {
  const handlers: Record<string, (event: unknown) => void> = {};
  const spy = jest.spyOn(Keyboard, 'addListener').mockImplementation(((
    event: string,
    cb: (event: unknown) => void,
  ) => {
    handlers[event] = cb;
    return { remove: jest.fn() };
  }) as unknown as typeof Keyboard.addListener);
  return { handlers, spy };
}

const KEYBOARD_HEIGHT = 336;
const INSET_BOTTOM = 34;

async function showKeyboard(handlers: Record<string, (event: unknown) => void>) {
  await act(async () =>
    (handlers.keyboardWillShow ?? handlers.keyboardDidShow)?.({
      endCoordinates: {
        screenY: Dimensions.get('screen').height - KEYBOARD_HEIGHT,
        height: KEYBOARD_HEIGHT,
      },
    }),
  );
}

async function hideKeyboard(handlers: Record<string, (event: unknown) => void>) {
  await act(async () => (handlers.keyboardWillHide ?? handlers.keyboardDidHide)?.(undefined));
}

function withInsets(node: React.ReactElement) {
  return (
    <SafeAreaInsetsContext.Provider value={{ top: 62, right: 0, bottom: INSET_BOTTOM, left: 0 }}>
      {node}
    </SafeAreaInsetsContext.Provider>
  );
}

function paddingBottomOf(node: { props: { style?: unknown } }) {
  return StyleSheet.flatten(node.props.style as StyleProp<ViewStyle>).paddingBottom;
}

/** 입력창(`composer-bar`)과 같은 "최대 5줄" — 한 줄 20 × 5 + 위아래 안쪽 여백 12 × 2. */
const EDIT_INPUT_MAX_HEIGHT = 20 * 5 + 12 * 2;

/** 30줄짜리 글 — 높이 제한이 없으면 칸이 이만큼 길어져 시트가 화면 위로 넘친다. */
const LONG_BODY = Array.from({ length: 30 }, (_, i) => `${i + 1}번째 줄`).join('\n');

/** 수정 칸이 최대 높이에서 멈추고(늘지 않고) 칸 안에서 스크롤하는지. */
function expectCappedEditInput(input: { props: { style?: unknown; scrollEnabled?: boolean } }) {
  const style = StyleSheet.flatten(input.props.style as StyleProp<TextStyle>);
  expect(style.maxHeight).toBe(EDIT_INPUT_MAX_HEIGHT);
  // 최대 높이가 정확히 5줄이 되려면 줄 높이 · 안쪽 여백이 그 계산과 같아야 한다.
  expect(style.lineHeight).toBe(20);
  expect(style.padding).toBe(12);
  // 넘친 글은 칸 안에서 스크롤한다 — 스크롤을 꺼 버리면 글 앞부분을 다시 못 본다.
  expect(input.props.scrollEnabled).not.toBe(false);
}

describe('SignalMessageActionMenu — 수정 칸이 자판 위로 올라온다', () => {
  const MESSAGE = { messageId: 'm1', senderId: 'me', bodyText: 'hi' };

  it('자판이 올라오면 시트 아래 여백이 자판 높이가 되고, 내려가면 안전영역으로 돌아온다', async () => {
    const { handlers, spy } = captureKeyboardListeners();
    const view = await render(
      withInsets(
        <SignalMessageActionMenu
          target={MESSAGE}
          onClose={jest.fn()}
          mine
          canEdit
          onEditSubmit={jest.fn()}
          myReaction={null}
          onPickReaction={jest.fn()}
          onDeleteSelf={jest.fn()}
          onDeleteAll={jest.fn()}
          testIDPrefix="menu"
        />,
      ),
    );
    try {
      // 닫힌 자판 — 예전과 같은 여백(안전영역).
      expect(paddingBottomOf(view.getByTestId('menu-sheet'))).toBe(INSET_BOTTOM);

      await act(async () => {
        fireEvent.press(view.getByTestId('menu-edit'));
      });
      expect(view.getByTestId('menu-edit-input')).toBeTruthy();

      // 자판 윗변과의 16 은 마지막 Cancel 줄(위아래 16)이 갖는다 — Figma 2419:6975 버튼 칸.
      await showKeyboard(handlers);
      expect(paddingBottomOf(view.getByTestId('menu-sheet'))).toBe(KEYBOARD_HEIGHT);

      await hideKeyboard(handlers);
      expect(paddingBottomOf(view.getByTestId('menu-sheet'))).toBe(INSET_BOTTOM);
    } finally {
      await view.unmount();
      spy.mockRestore();
    }
  });

  it('긴 글을 고쳐도 수정 칸은 5줄 높이에서 멈추고 안에서 스크롤한다', async () => {
    const { handlers, spy } = captureKeyboardListeners();
    const view = await render(
      withInsets(
        <SignalMessageActionMenu
          target={{ ...MESSAGE, bodyText: LONG_BODY }}
          onClose={jest.fn()}
          mine
          canEdit
          onEditSubmit={jest.fn()}
          myReaction={null}
          onPickReaction={jest.fn()}
          onDeleteSelf={jest.fn()}
          onDeleteAll={jest.fn()}
          testIDPrefix="menu"
        />,
      ),
    );
    try {
      await act(async () => {
        fireEvent.press(view.getByTestId('menu-edit'));
      });
      await showKeyboard(handlers);
      const input = view.getByTestId('menu-edit-input');
      expect(input.props.value).toBe(LONG_BODY);
      expectCappedEditInput(input);
    } finally {
      await view.unmount();
      spy.mockRestore();
    }
  });

  it('안전영역이 없는 기기에서도 Cancel 아래 16 이 남는다 — 카드가 아니라 Cancel 줄이 갖는다', async () => {
    const view = await render(
      <SignalMessageActionMenu
        target={MESSAGE}
        onClose={jest.fn()}
        mine={false}
        myReaction={null}
        onPickReaction={jest.fn()}
        onDeleteSelf={jest.fn()}
        onDeleteAll={jest.fn()}
        testIDPrefix="menu"
      />,
    );
    try {
      expect(paddingBottomOf(view.getByTestId('menu-sheet'))).toBe(0);
      const cancelRow = view.getByTestId('menu-cancel').parent;
      expect(cancelRow).not.toBeNull();
      expect(
        StyleSheet.flatten(cancelRow?.props.style as StyleProp<ViewStyle>).paddingVertical,
      ).toBe(16);
    } finally {
      await view.unmount();
    }
  });
});

describe('MessageActionMenu(레거시) — 수정 칸이 자판 위로 올라온다', () => {
  const MESSAGE: ChatMessage = {
    id: 'm1',
    senderUserId: 'me',
    senderLabel: 'me',
    body: 'hi',
    ts: '2026-10-29T00:00:00Z',
    isMine: true,
    pending: false,
    createdAtMillis: 0,
  };

  it('자판이 올라오면 안전영역 대신 자판 높이를 얹고, 내려가면 되돌린다', async () => {
    const { handlers, spy } = captureKeyboardListeners();
    const view = await render(
      withInsets(
        <MessageActionMenu
          target={MESSAGE}
          isSecretRoom={false}
          onClose={jest.fn()}
          onReply={jest.fn()}
          onEditSubmit={jest.fn()}
          onDeleteConfirm={jest.fn()}
        />,
      ),
    );
    try {
      expect(paddingBottomOf(view.getByTestId('action-menu-sheet'))).toBe(28 + INSET_BOTTOM);

      await act(async () => {
        fireEvent.press(view.getByTestId('action-edit'));
      });
      expect(view.getByTestId('edit-save')).toBeTruthy();

      await showKeyboard(handlers);
      expect(paddingBottomOf(view.getByTestId('action-menu-sheet'))).toBe(28 + KEYBOARD_HEIGHT);

      await hideKeyboard(handlers);
      expect(paddingBottomOf(view.getByTestId('action-menu-sheet'))).toBe(28 + INSET_BOTTOM);
    } finally {
      await view.unmount();
      spy.mockRestore();
    }
  });

  it('긴 글을 고쳐도 수정 칸은 5줄 높이에서 멈추고 안에서 스크롤한다', async () => {
    const { handlers, spy } = captureKeyboardListeners();
    const view = await render(
      withInsets(
        <MessageActionMenu
          target={{ ...MESSAGE, body: LONG_BODY }}
          isSecretRoom={false}
          onClose={jest.fn()}
          onReply={jest.fn()}
          onEditSubmit={jest.fn()}
          onDeleteConfirm={jest.fn()}
        />,
      ),
    );
    try {
      await act(async () => {
        fireEvent.press(view.getByTestId('action-edit'));
      });
      await showKeyboard(handlers);
      const input = view.getByTestId('edit-input');
      expect(input.props.value).toBe(LONG_BODY);
      expectCappedEditInput(input);
    } finally {
      await view.unmount();
      spy.mockRestore();
    }
  });
});
