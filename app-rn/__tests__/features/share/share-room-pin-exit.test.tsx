/**
 * 공유할 방에서 전송이 시작되기 전에 나가면 공유가 취소된다.
 *
 * 그대로 두면 나중에 그 방을 열 때 안내 없이 사진이 나간다. 잠긴 방의 비밀번호 화면도, 잠기지 않은
 * 방의 준비 중도 같다. 사람이 나간 경우만 취소하고, 전송이 시작됐거나 스택 정리로 사라지거나 이미
 * 다른 요청이 된 경우에는 손대지 않는다.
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

jest.mock('expo-router', () => ({
  useRouter: () => ({ back: jest.fn(), push: jest.fn(), replace: jest.fn() }),
}));

jest.mock('../../../modules/binu-share-intake', () => ({
  listPendingShares: jest.fn(async () => []),
  deleteShareBatch: jest.fn(async () => undefined),
  clearShares: jest.fn(async () => undefined),
  addShareReceivedListener: jest.fn(() => ({ remove: () => undefined })),
}));

import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import * as SecureStore from 'expo-secure-store';
import React from 'react';
import { Text } from 'react-native';

import { useToastStore } from '@/components/toast';
import { RoomPinGate } from '@/features/chats/components/room-pin-gate';
import { useRoomLockStore } from '@/features/chats/room-lock-store';
import { setPin } from '@/features/chats/secret-pin-lock';
import { SHARE_ROOM_KIND, type ShareTarget } from '@/features/share/share-intake-model';
import { useShareIntakeStore } from '@/features/share/share-intake-store';
import { AUTH_STATUS } from '@/store/auth';
import { useAuthStore } from '@/store/auth-store';

import { deleteShareBatch, type ShareBatch } from '../../../modules/binu-share-intake';

const ROOM = 'alice';
const remove = deleteShareBatch as jest.Mock;
const keys = (SecureStore as unknown as { __store: Map<string, string> }).__store;

const batch: ShareBatch = {
  id: 'b1',
  createdAt: 1,
  skipped: 0,
  photos: [],
};

function chooseRoom(roomId = ROOM): ShareTarget {
  const target: ShareTarget = { batchId: 'b1', kind: SHARE_ROOM_KIND.direct, roomId };
  useShareIntakeStore.setState({ batch, target, claimed: false });
  return target;
}

async function renderGate() {
  const view = await render(
    <RoomPinGate conversationId={ROOM}>
      <Text testID="room-open">room</Text>
    </RoomPinGate>,
  );
  return view;
}

async function renderLockedGate() {
  await setPin(ROOM, '1234');
  useRoomLockStore.setState({ locked: { [ROOM]: true }, hydrated: true });
  const view = await renderGate();
  await waitFor(() => expect(view.queryByTestId('keypad-1')).not.toBeNull());
  return view;
}

async function unlock(view: Awaited<ReturnType<typeof render>>) {
  for (const digit of '1234') {
    await act(async () => {
      fireEvent.press(view.getByTestId(`keypad-${digit}`));
    });
  }
}

/** 방 화면이 요청을 가져갔다(`useShareSend`). */
async function startSending() {
  await act(async () => {
    useShareIntakeStore.getState().claim(SHARE_ROOM_KIND.direct, ROOM);
  });
}

async function leave(view: { unmount(): Promise<void> | void }) {
  await act(async () => {
    await view.unmount();
  });
}

beforeEach(() => {
  keys.clear();
  remove.mockClear();
  useRoomLockStore.setState({ locked: {}, hydrated: true });
  useShareIntakeStore.getState().reset();
  useToastStore.setState({ current: null });
  useAuthStore.setState({ status: AUTH_STATUS.authenticated, username: 'me', signingOut: false });
});

afterEach(() => cleanup());

describe('공유할 방에서 전송 전에 나가기', () => {
  it('풀지 않고 나가면 공유를 취소하고 알린다', async () => {
    chooseRoom();
    const view = await renderLockedGate();
    await leave(view);
    expect(remove).toHaveBeenCalledWith('b1');
    expect(useToastStore.getState().current).not.toBeNull();
    await waitFor(() => expect(useShareIntakeStore.getState().target).toBeNull());
  });

  it('비밀번호를 풀고 전송이 시작됐으면 취소하지 않는다', async () => {
    chooseRoom();
    const view = await renderLockedGate();
    await unlock(view);
    await waitFor(() => expect(view.queryByTestId('room-open')).not.toBeNull());
    await startSending();
    await leave(view);
    expect(remove).not.toHaveBeenCalled();
    expect(useToastStore.getState().current).toBeNull();
  });

  it('비밀번호를 풀었어도 전송이 시작되기 전에 나가면 취소한다', async () => {
    chooseRoom();
    const view = await renderLockedGate();
    await unlock(view);
    await waitFor(() => expect(view.queryByTestId('room-open')).not.toBeNull());
    await leave(view);
    expect(remove).toHaveBeenCalledWith('b1');
  });

  it('잠기지 않은 방도 전송이 시작되기 전에 나가면 취소한다', async () => {
    chooseRoom();
    const view = await renderGate();
    await waitFor(() => expect(view.queryByTestId('room-open')).not.toBeNull());
    await leave(view);
    expect(remove).toHaveBeenCalledWith('b1');
    expect(useToastStore.getState().current).not.toBeNull();
  });

  it('잠기지 않은 방에서 전송이 시작됐으면 취소하지 않는다', async () => {
    chooseRoom();
    const view = await renderGate();
    await waitFor(() => expect(view.queryByTestId('room-open')).not.toBeNull());
    await startSending();
    await leave(view);
    expect(remove).not.toHaveBeenCalled();
  });

  it('전송이 끝나 요청이 비워졌으면 취소 안내를 띄우지 않는다', async () => {
    chooseRoom();
    const view = await renderGate();
    await waitFor(() => expect(view.queryByTestId('room-open')).not.toBeNull());
    await act(async () => {
      useShareIntakeStore.setState({ batch: null, target: null, claimed: false });
    });
    await leave(view);
    expect(remove).not.toHaveBeenCalled();
    expect(useToastStore.getState().current).toBeNull();
  });

  it('공유하기 전부터 떠 있던 화면이 스택 정리로 사라져도 취소하지 않는다', async () => {
    const view = await renderLockedGate();
    await act(async () => {
      chooseRoom();
    });
    await leave(view);
    expect(remove).not.toHaveBeenCalled();
    expect(useShareIntakeStore.getState().target?.roomId).toBe(ROOM);
  });

  it('그사이 방을 다시 골랐으면 새 요청을 건드리지 않는다', async () => {
    chooseRoom();
    const view = await renderLockedGate();
    await act(async () => {
      chooseRoom();
    });
    await leave(view);
    expect(remove).not.toHaveBeenCalled();
  });

  it('다른 방으로 보내는 공유는 건드리지 않는다', async () => {
    chooseRoom('bob');
    const view = await renderLockedGate();
    await leave(view);
    expect(remove).not.toHaveBeenCalled();
  });

  it('로그아웃으로 끌려 나가면 정리에 맡긴다', async () => {
    chooseRoom();
    const view = await renderLockedGate();
    useAuthStore.setState({ signingOut: true });
    await leave(view);
    expect(remove).not.toHaveBeenCalled();
  });
});
