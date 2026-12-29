/**
 * 방 비밀번호 — **해제할 때 확인**, **걸면 그 자리에서 다시 묻기**.
 *
 * 두 구멍이 있었다(2026-07-28 제보):
 *   1. 해제가 확인 없이 즉시 됐다. 잠긴 방을 잠깐 열어 둔 상태면 누구든 잠금을 지울 수
 *      있어서, 잠금이 잠금이 아니었다.
 *   2. 방 **안** 에서 비밀번호를 걸어도 그 방은 계속 열려 있었다. 설정 화면은 스레드 위에
 *      쌓이므로 돌아와도 언마운트가 안 되고, 게이트는 마운트 때 한 번만 판정했기 때문.
 *      잠가 놓고 확인 한 번 없이 계속 볼 수 있으면 잠근 의미가 없다.
 */

jest.mock('expo-secure-store', () => {
  const store = new Map<string, string>();
  return {
    __store: store,
    setItemAsync: jest.fn(async (k: string, v: string) => {
      store.set(k, v);
    }),
    getItemAsync: jest.fn(async (k: string) => (store.has(k) ? store.get(k)! : null)),
    deleteItemAsync: jest.fn(async (k: string) => {
      store.delete(k);
    }),
  };
});

const mockBack = jest.fn();
const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ back: mockBack, push: mockPush, replace: jest.fn() }),
  useLocalSearchParams: () => ({ conversationId: 'r_pw' }),
}));

import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import React from 'react';
import { Text } from 'react-native';
import * as SecureStore from 'expo-secure-store';

import { RoomPinGate } from '@/features/chats/components/room-pin-gate';
import { lockRoom, unlockRoom, useRoomLockStore } from '@/features/chats/room-lock-store';
import { hasPin, setPin, verifyPin } from '@/features/chats/secret-pin-lock';

// 화면은 라우트 파일이라 default export 로 가져온다.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const SecretPinScreen = require('@/app/(app)/secret-pin/[conversationId]')
  .default as () => React.ReactElement;

const store = (SecureStore as unknown as { __store: Map<string, string> }).__store;
const ROOM = 'r_pw';

beforeEach(() => {
  store.clear();
  mockBack.mockClear();
  mockPush.mockClear();
  useRoomLockStore.setState({ locked: {}, hydrated: true });
});

afterEach(() => cleanup());

/** 해제 화면(Remove Password)의 자체 키패드로 숫자를 누른다. */
async function typeOnKeypad(view: Awaited<ReturnType<typeof render>>, digits: string) {
  for (const d of digits) {
    await act(async () => {
      fireEvent.press(view.getByTestId(`keypad-${d}`));
    });
  }
}

describe('비밀번호 해제 — 지금 비밀번호를 확인한다 (Remove Password)', () => {
  it('걸려 있는 방은 새 비밀번호 칸이 아니라 해제 화면을 보여 준다', async () => {
    await setPin(ROOM, '1234');
    const view = await render(<SecretPinScreen />);
    await waitFor(() => expect(view.queryByText('Remove\nPassword')).not.toBeNull());
    expect(view.queryByTestId('pin-new-input')).toBeNull();
    expect(await hasPin(ROOM)).toBe(true);
  });

  it('틀린 비밀번호로는 해제되지 않는다', async () => {
    await setPin(ROOM, '1234');
    const view = await render(<SecretPinScreen />);
    await waitFor(() => expect(view.queryByTestId('keypad-1')).not.toBeNull());

    await typeOnKeypad(view, '9999');

    await waitFor(() => expect(view.queryByText('Incorrect password.')).not.toBeNull());
    expect(await hasPin(ROOM)).toBe(true);
    expect(mockBack).not.toHaveBeenCalled();
  });

  it('맞는 4자리를 누르면 바로 해제되고 돌아간다', async () => {
    await setPin(ROOM, '1234');
    const view = await render(<SecretPinScreen />);
    await waitFor(() => expect(view.queryByTestId('keypad-1')).not.toBeNull());

    await typeOnKeypad(view, '1234');

    await waitFor(async () => expect(await hasPin(ROOM)).toBe(false));
    expect(mockBack).toHaveBeenCalled();
  });

  it('지우기 키로 고쳐 넣을 수 있다', async () => {
    await setPin(ROOM, '1234');
    const view = await render(<SecretPinScreen />);
    await waitFor(() => expect(view.queryByTestId('keypad-1')).not.toBeNull());

    await typeOnKeypad(view, '12');
    await act(async () => {
      fireEvent.press(view.getByTestId('keypad-backspace'));
    });
    await typeOnKeypad(view, '234');

    await waitFor(async () => expect(await hasPin(ROOM)).toBe(false));
  });

  it('목업 전에 걸어 둔 5자리 이상 비밀번호로도 풀 수 있다', async () => {
    await setPin(ROOM, '123456');
    const view = await render(<SecretPinScreen />);
    await waitFor(() => expect(view.queryByTestId('keypad-1')).not.toBeNull());

    await typeOnKeypad(view, '123456');

    await waitFor(async () => expect(await hasPin(ROOM)).toBe(false));
  });
});

describe('처음 설정 — 목업 (숫자 4자리 · 두 칸 일치)', () => {
  it('처음 설정은 확인할 게 없으므로 바로 새 비밀번호를 받는다', async () => {
    const view = await render(<SecretPinScreen />);
    await waitFor(() => expect(view.queryByTestId('pin-new-input')).not.toBeNull());
    expect(view.queryByTestId('pin-current-input')).toBeNull();
    expect(view.queryByText('Set Password')).not.toBeNull();
  });

  it('두 칸이 다르면 걸리지 않고 불일치를 알린다', async () => {
    const view = await render(<SecretPinScreen />);
    await waitFor(() => expect(view.queryByTestId('pin-new-input')).not.toBeNull());

    await act(async () => {
      fireEvent.changeText(view.getByTestId('pin-new-input'), '1234');
      fireEvent.changeText(view.getByTestId('pin-confirm-input'), '4321');
    });
    await act(async () => {
      fireEvent.press(view.getByTestId('pin-set'));
    });

    expect(view.getByTestId('pin-confirm-error').props.children).toBe('Passwords do not match.');
    expect(await hasPin(ROOM)).toBe(false);
  });

  it('숫자 4자리가 아니면 걸리지 않는다', async () => {
    const view = await render(<SecretPinScreen />);
    await waitFor(() => expect(view.queryByTestId('pin-new-input')).not.toBeNull());

    await act(async () => {
      fireEvent.changeText(view.getByTestId('pin-new-input'), '12a');
      fireEvent.changeText(view.getByTestId('pin-confirm-input'), '12a');
    });
    await act(async () => {
      fireEvent.press(view.getByTestId('pin-set'));
    });

    expect(await hasPin(ROOM)).toBe(false);
  });

  it('두 칸이 같은 4자리면 걸리고 돌아간다', async () => {
    const view = await render(<SecretPinScreen />);
    await waitFor(() => expect(view.queryByTestId('pin-new-input')).not.toBeNull());

    await act(async () => {
      fireEvent.changeText(view.getByTestId('pin-new-input'), '1234');
      fireEvent.changeText(view.getByTestId('pin-confirm-input'), '1234');
    });
    await act(async () => {
      fireEvent.press(view.getByTestId('pin-set'));
    });

    await waitFor(async () => expect(await verifyPin(ROOM, '1234')).toBe(true));
    expect(mockBack).toHaveBeenCalled();
  });
});

describe('설정 화면 오류 문구 (목업 Error Case)', () => {
  async function renderSet() {
    const view = await render(<SecretPinScreen />);
    await waitFor(() => expect(view.queryByTestId('pin-new-input')).not.toBeNull());
    return view;
  }

  it('칸을 떠나기 전에는 아무 오류도 말하지 않는다', async () => {
    const view = await renderSet();
    await act(async () => {
      fireEvent.changeText(view.getByTestId('pin-new-input'), '12');
    });
    expect(view.queryByTestId('pin-new-error')).toBeNull();
  });

  it('비워 두고 떠나면 Password is required.', async () => {
    const view = await renderSet();
    await act(async () => {
      fireEvent(view.getByTestId('pin-new-input'), 'blur');
    });
    expect(view.getByTestId('pin-new-error').props.children).toBe('Password is required.');
  });

  it('4자리가 아니면 Password must be 4 digits.', async () => {
    const view = await renderSet();
    await act(async () => {
      fireEvent.changeText(view.getByTestId('pin-new-input'), '12');
      fireEvent(view.getByTestId('pin-new-input'), 'blur');
    });
    expect(view.getByTestId('pin-new-error').props.children).toBe('Password must be 4 digits.');
  });

  it('확인 칸을 비워 두고 떠나면 Password is required.', async () => {
    const view = await renderSet();
    await act(async () => {
      fireEvent(view.getByTestId('pin-confirm-input'), 'blur');
    });
    expect(view.getByTestId('pin-confirm-error').props.children).toBe('Password is required.');
  });

  it('맞게 고치면 오류가 사라진다', async () => {
    const view = await renderSet();
    await act(async () => {
      fireEvent.changeText(view.getByTestId('pin-new-input'), '12');
      fireEvent(view.getByTestId('pin-new-input'), 'blur');
    });
    await act(async () => {
      fireEvent.changeText(view.getByTestId('pin-new-input'), '1234');
    });
    expect(view.queryByTestId('pin-new-error')).toBeNull();
  });

  it('저장이 실패하면 Something went wrong. Please try again later.', async () => {
    const view = await renderSet();
    (SecureStore.setItemAsync as jest.Mock).mockRejectedValueOnce(new Error('keystore'));
    await act(async () => {
      fireEvent.changeText(view.getByTestId('pin-new-input'), '1234');
      fireEvent.changeText(view.getByTestId('pin-confirm-input'), '1234');
    });
    await act(async () => {
      fireEvent.press(view.getByTestId('pin-set'));
    });
    await waitFor(() =>
      expect(view.getByTestId('pin-submit-error').props.children).toBe(
        'Something went wrong. Please try again later.',
      ),
    );
    expect(mockBack).not.toHaveBeenCalled();
  });
});

describe('방 안에서 비밀번호를 걸어도 그 자리에서는 다시 묻지 않는다 (2026-09-29)', () => {
  it('잠금 없이 들어온 방에 잠금이 생겨도 방 내용은 그대로 보인다', async () => {
    const view = await render(
      <RoomPinGate conversationId={ROOM}>
        <Text testID="thread">방 내용</Text>
      </RoomPinGate>,
    );
    await waitFor(() => expect(view.queryByTestId('thread')).not.toBeNull());

    // 방 안에서 비밀번호를 걸었다(설정 화면이 하는 일과 동일).
    await act(async () => {
      await lockRoom(ROOM, '1234');
    });

    // 방금 두 번 입력해 건 사람에게 또 묻지 않는다.
    expect(view.queryByTestId('thread')).not.toBeNull();
    expect(view.queryByTestId('room-pin-gate')).toBeNull();
    await view.unmount();

    // 잠금은 걸려 있다 — 다시 들어오면 묻는다.
    const again = await render(
      <RoomPinGate conversationId={ROOM}>
        <Text testID="thread">방 내용</Text>
      </RoomPinGate>,
    );
    await waitFor(() => expect(again.queryByTestId('pin-current-input')).not.toBeNull());
    expect(again.queryByTestId('thread')).toBeNull();
  });

  it('잠긴 방은 비밀번호를 맞춰야 열린다', async () => {
    await setPin(ROOM, '1234');
    useRoomLockStore.getState().setLocked(ROOM, true);
    const view = await render(
      <RoomPinGate conversationId={ROOM}>
        <Text testID="thread">방 내용</Text>
      </RoomPinGate>,
    );
    await waitFor(() => expect(view.queryByTestId('pin-current-input')).not.toBeNull());

    await typeOnKeypad(view, '9999');
    await waitFor(() => expect(view.queryByText('Incorrect password.')).not.toBeNull());
    expect(view.queryByTestId('thread')).toBeNull();

    // 틀린 4자리를 지우고 다시 넣는다.
    for (let i = 0; i < 4; i++) {
      await act(async () => {
        fireEvent.press(view.getByTestId('keypad-backspace'));
      });
    }
    await typeOnKeypad(view, '1234');
    await waitFor(() => expect(view.queryByTestId('thread')).not.toBeNull());

    // 비밀번호를 바꿔도(여전히 잠긴 방) 방금 증명한 사람은 그대로 본다.
    await act(async () => {
      await lockRoom(ROOM, '5678');
    });
    expect(view.queryByTestId('thread')).not.toBeNull();
  });
});

describe('입장 화면 · Forgot your password? Remove password (2026-09-29 목업)', () => {
  async function renderLockedGate() {
    await setPin(ROOM, '1234');
    useRoomLockStore.getState().setLocked(ROOM, true);
    const view = await render(
      <RoomPinGate conversationId={ROOM}>
        <Text testID="thread">방 내용</Text>
      </RoomPinGate>,
    );
    await waitFor(() => expect(view.queryByTestId('pin-current-input')).not.toBeNull());
    return view;
  }

  it('제목은 Enter Chat Password', async () => {
    const view = await renderLockedGate();
    expect(view.queryByText('Enter Chat\nPassword')).not.toBeNull();
  });

  it('Remove password 를 누르면 해제 화면으로 간다 (그 화면도 비밀번호가 맞아야 푼다)', async () => {
    const view = await renderLockedGate();
    await act(async () => {
      fireEvent.press(view.getByTestId('pin-forgot'));
    });
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/secret-pin/[conversationId]',
      params: { conversationId: ROOM },
    });
    // 누르기만 해서는 열리지 않는다.
    expect(view.queryByTestId('thread')).toBeNull();
  });

  it('해제 화면에서 풀고 돌아오면 바로 열린다', async () => {
    const view = await renderLockedGate();
    // 해제 화면이 하는 일과 동일.
    await act(async () => {
      await unlockRoom(ROOM);
    });
    await waitFor(() => expect(view.queryByTestId('thread')).not.toBeNull());
  });
});
