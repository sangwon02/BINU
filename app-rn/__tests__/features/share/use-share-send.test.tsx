import { act, renderHook } from '@testing-library/react-native';
import { Alert } from 'react-native';

import { SHARE_ROOM_KIND, type ShareRoomKind } from '@/features/share/share-intake-model';
import { useShareIntakeStore } from '@/features/share/share-intake-store';
import {
  SHARE_LOCK_WAIT_MS,
  SHARE_READY_POLL_MS,
  runShareSend,
  useShareSend,
  useShareSending,
  type ShareSendInput,
} from '@/features/share/use-share-send';
import { readPickedImage, type PickedFile } from '@/features/media/normal-media-picker';
import type { MediaAlbumTag } from '@/features/chats/media-album';

import {
  clearShares,
  deleteShareBatch,
  deleteSharedPhoto,
  listPendingShares,
  type ShareBatch,
} from '../../../modules/binu-share-intake';

jest.mock('../../../modules/binu-share-intake', () => ({
  listPendingShares: jest.fn(async () => []),
  deleteShareBatch: jest.fn(async () => undefined),
  deleteSharedPhoto: jest.fn(async () => undefined),
  clearShares: jest.fn(async () => undefined),
  addShareReceivedListener: jest.fn(() => ({ remove: () => undefined })),
}));

jest.mock('@/features/media/normal-media-picker', () => ({
  ...jest.requireActual('@/features/media/normal-media-picker'),
  readPickedImage: jest.fn(),
}));

const mockPlaySendSound = jest.fn();
jest.mock('@/features/chats/send-sound', () => ({
  playSendSound: () => mockPlaySendSound(),
}));

jest.mock('@/features/chats/contact-picker', () => ({ pickContact: jest.fn() }));

const read = readPickedImage as jest.Mock;
const remove = deleteShareBatch as jest.Mock;

function batch(id: string, count: number): ShareBatch {
  return {
    id,
    createdAt: 1,
    skipped: 0,
    photos: Array.from({ length: count }, (_, index) => ({
      uri: `file:///inbox/${id}/${index}.jpg`,
      fileName: `${index}.jpg`,
      mimeType: 'image/jpeg',
      fileSize: 1,
      width: 1,
      height: 1,
    })),
  };
}

function picked(uri: string): PickedFile {
  return { bytes: new Uint8Array([1]), contentType: 'image/jpeg', originalSize: 1, fileName: uri };
}

/** 방을 고른 상태까지 만든다. */
function chooseRoom(kind: ShareRoomKind, roomId: string, count = 1): void {
  const store = useShareIntakeStore.getState();
  store.offer([batch('b1', count)]);
  store.choose({ batchId: 'b1', roomId, kind });
}

const baseInput: ShareSendInput = {
  kind: SHARE_ROOM_KIND.direct,
  roomId: 'alice',
  viewing: true,
  ready: true,
  busy: false,
  send: async () => undefined,
};

async function mount(input: Partial<ShareSendInput>) {
  const view = await renderHook((props: ShareSendInput) => useShareSend(props), {
    initialProps: { ...baseInput, ...input },
  });
  return {
    rerender: (next: Partial<ShareSendInput>) => view.rerender({ ...baseInput, ...input, ...next }),
    unmount: view.unmount,
  };
}

async function flush(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 12; i += 1) await Promise.resolve();
  });
}

let alert: jest.SpyInstance;

beforeEach(() => {
  jest.clearAllMocks();
  useShareIntakeStore.getState().reset();
  read.mockImplementation(async (asset: { uri: string }) => picked(asset.uri));
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
});

afterEach(() => {
  alert.mockRestore();
  jest.useRealTimers();
});

describe('언제 보내나', () => {
  it('화면이 보일 때까지 기다린다', async () => {
    const send = jest.fn(async () => undefined);
    chooseRoom(SHARE_ROOM_KIND.direct, 'alice');
    const view = await mount({ viewing: false, send });
    await flush();
    expect(send).not.toHaveBeenCalled();
    expect(useShareIntakeStore.getState().claimed).toBe(false);
    await view.rerender({ viewing: true, send });
    await flush();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('세션이 준비될 때까지 기다리고 그동안 가져가지 않는다', async () => {
    const send = jest.fn(async () => undefined);
    chooseRoom(SHARE_ROOM_KIND.direct, 'alice');
    const view = await mount({ ready: false, send });
    await flush();
    expect(send).not.toHaveBeenCalled();
    expect(useShareIntakeStore.getState().claimed).toBe(false);
    expect(remove).not.toHaveBeenCalled();
    await view.rerender({ ready: true, send });
    await flush();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('이미 보내는 중이면 끝날 때까지 기다린다', async () => {
    const send = jest.fn(async () => undefined);
    chooseRoom(SHARE_ROOM_KIND.direct, 'alice');
    const view = await mount({ busy: true, send });
    await flush();
    expect(send).not.toHaveBeenCalled();
    await view.rerender({ busy: false, send });
    await flush();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('방이 이미 열려 있었어도 요청이 오면 보낸다', async () => {
    const send = jest.fn(async () => undefined);
    await mount({ send });
    await flush();
    await act(async () => chooseRoom(SHARE_ROOM_KIND.direct, 'alice'));
    await flush();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('1:1 은 대소문자가 달라도 같은 방이다', async () => {
    const send = jest.fn(async () => undefined);
    chooseRoom(SHARE_ROOM_KIND.direct, 'Alice');
    await mount({ roomId: 'alice', send });
    await flush();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('다른 방은 건드리지 않는다', async () => {
    const send = jest.fn(async () => undefined);
    chooseRoom(SHARE_ROOM_KIND.direct, 'bob');
    await mount({ roomId: 'alice', send });
    await flush();
    expect(send).not.toHaveBeenCalled();
  });

  it('단톡 요청은 임시로 뜬 1:1 화면이 가져가지 못하고, 단톡 화면이 뜨면 보낸다', async () => {
    const send = jest.fn(async () => undefined);
    chooseRoom(SHARE_ROOM_KIND.group, 'g_1');
    // 서버 목록이 오기 전 라우트는 단톡 id 로도 1:1 스레드를 그린다.
    const temporary = await mount({ kind: SHARE_ROOM_KIND.direct, roomId: 'g_1', send });
    await flush();
    expect(send).not.toHaveBeenCalled();
    expect(useShareIntakeStore.getState().claimed).toBe(false);
    await temporary.unmount();

    await mount({ kind: SHARE_ROOM_KIND.group, roomId: 'g_1', send });
    await flush();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('두 화면이 같이 떠 있어도 한 번만 보낸다', async () => {
    const send = jest.fn(async () => undefined);
    chooseRoom(SHARE_ROOM_KIND.direct, 'alice');
    await mount({ send });
    await mount({ send });
    await flush();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('보내는 중 다시 그려져도 한 번만 시작한다', async () => {
    let finish: () => void = () => undefined;
    const send = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    chooseRoom(SHARE_ROOM_KIND.direct, 'alice');
    const view = await mount({ send });
    await flush();
    await view.rerender({ busy: true, send });
    await view.rerender({ busy: false, send });
    await flush();
    expect(send).toHaveBeenCalledTimes(1);
    finish();
    await flush();
  });
});

describe('단톡 sender chain', () => {
  it('만들어질 때까지 확인을 되풀이하고 그전에는 가져가지 않는다', async () => {
    jest.useFakeTimers();
    const send = jest.fn(async () => undefined);
    const checkReady = jest
      .fn<Promise<boolean>, []>()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(false)
      .mockResolvedValue(true);
    chooseRoom(SHARE_ROOM_KIND.group, 'g_1');
    await mount({ kind: SHARE_ROOM_KIND.group, roomId: 'g_1', checkReady, send });
    await flush();
    expect(send).not.toHaveBeenCalled();
    expect(useShareIntakeStore.getState().claimed).toBe(false);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(SHARE_READY_POLL_MS);
    });
    expect(send).not.toHaveBeenCalled();
    await act(async () => {
      await jest.advanceTimersByTimeAsync(SHARE_READY_POLL_MS);
    });
    await flush();
    expect(checkReady).toHaveBeenCalledTimes(3);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('확인이 실패하면 준비 안 된 것으로 치고 기다린다', async () => {
    jest.useFakeTimers();
    const send = jest.fn(async () => undefined);
    const checkReady = jest.fn(async () => {
      throw new Error('db');
    });
    chooseRoom(SHARE_ROOM_KIND.group, 'g_1');
    await mount({ kind: SHARE_ROOM_KIND.group, roomId: 'g_1', checkReady, send });
    await flush();
    expect(send).not.toHaveBeenCalled();
    expect(useShareIntakeStore.getState().claimed).toBe(false);
  });

  it('방을 벗어나면 확인을 멈춘다', async () => {
    jest.useFakeTimers();
    const checkReady = jest.fn(async () => false);
    chooseRoom(SHARE_ROOM_KIND.group, 'g_1');
    const view = await mount({ kind: SHARE_ROOM_KIND.group, roomId: 'g_1', checkReady });
    await flush();
    await view.rerender({ viewing: false });
    const calls = checkReady.mock.calls.length;
    await act(async () => {
      await jest.advanceTimersByTimeAsync(SHARE_READY_POLL_MS * 3);
    });
    expect(checkReady).toHaveBeenCalledTimes(calls);
  });
});

describe('입력창 잠금', () => {
  it('이유를 알리고 보내지 않고 묶음을 지운다', async () => {
    const send = jest.fn(async () => undefined);
    chooseRoom(SHARE_ROOM_KIND.direct, 'alice');
    await mount({ lockedReason: '차단한 사용자에게는 메시지를 보낼 수 없어요', send });
    await flush();
    expect(send).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert.mock.calls[0]?.[1]).toBe('차단한 사용자에게는 메시지를 보낼 수 없어요');
    expect(remove).toHaveBeenCalledWith('b1');
    expect(useShareIntakeStore.getState().batch).toBeNull();
  });

  it('잠금 안내도 방이 보일 때 뜬다', async () => {
    chooseRoom(SHARE_ROOM_KIND.direct, 'alice');
    const view = await mount({ viewing: false, lockedReason: '잠김' });
    await flush();
    expect(alert).not.toHaveBeenCalled();
    await view.rerender({ viewing: true });
    await flush();
    expect(alert).toHaveBeenCalledTimes(1);
  });

  it('잠겼는지 아직 모르면 기다렸다가 판단한다', async () => {
    const send = jest.fn(async () => undefined);
    chooseRoom(SHARE_ROOM_KIND.direct, 'alice');
    const view = await mount({ lockSettled: false, send });
    await flush();
    expect(send).not.toHaveBeenCalled();
    await view.rerender({ lockSettled: true, lockedReason: '잠김', send });
    await flush();
    expect(send).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledTimes(1);
  });

  it('끝내 모르면 입력창처럼 열린 것으로 보고 보낸다', async () => {
    jest.useFakeTimers();
    const send = jest.fn(async () => undefined);
    chooseRoom(SHARE_ROOM_KIND.direct, 'alice');
    await mount({ lockSettled: false, send });
    await flush();
    expect(send).not.toHaveBeenCalled();
    await act(async () => {
      await jest.advanceTimersByTimeAsync(SHARE_LOCK_WAIT_MS);
    });
    await flush();
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe('보내기', () => {
  it('한 장은 묶음 표식 없이 첨부 사진과 같게 보낸다', async () => {
    const send = jest.fn(async (_picked: PickedFile, _album?: MediaAlbumTag) => undefined);
    chooseRoom(SHARE_ROOM_KIND.direct, 'alice');
    await mount({ send });
    await flush();
    expect(read).toHaveBeenCalledTimes(1);
    expect(read.mock.calls[0]?.[0]).toMatchObject({ uri: 'file:///inbox/b1/0.jpg' });
    expect(send.mock.calls[0]?.[1]).toBeUndefined();
    expect(mockPlaySendSound).toHaveBeenCalledTimes(1);
  });

  it('여러 장은 고른 순서대로 한 장씩, 같은 묶음 표식으로 보낸다', async () => {
    const order: string[] = [];
    const finishers: (() => void)[] = [];
    const send = jest.fn(
      (file: PickedFile, _album?: MediaAlbumTag) =>
        new Promise<void>((resolve) => {
          order.push(file.fileName ?? '');
          finishers.push(resolve);
        }),
    );
    chooseRoom(SHARE_ROOM_KIND.direct, 'alice', 3);
    await mount({ send });
    await flush();
    // 첫 장이 끝나기 전에는 다음 장을 읽지도 않는다.
    expect(read).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
    for (const count of [2, 3]) {
      await act(async () => finishers.at(-1)?.());
      await flush();
      expect(send).toHaveBeenCalledTimes(count);
    }
    await act(async () => finishers.at(-1)?.());
    await flush();
    expect(order).toEqual([
      'file:///inbox/b1/0.jpg',
      'file:///inbox/b1/1.jpg',
      'file:///inbox/b1/2.jpg',
    ]);
    const tags = send.mock.calls.map((call) => call[1]);
    expect(tags.map((tag) => tag?.index)).toEqual([0, 1, 2]);
    expect(tags.every((tag) => tag?.count === 3 && tag.id === tags[0]?.id)).toBe(true);
    expect(mockPlaySendSound).toHaveBeenCalledTimes(1);
  });

  it('시작할 때 받은 함수로 끝까지 가서 자기 잠금에 걸리지 않는다', async () => {
    // 스레드의 `sendPickedFile` 처럼 렌더마다 busy 를 붙잡는 함수.
    const sent: number[] = [];
    const makeSend = (busy: boolean) => async (_file: PickedFile, album?: MediaAlbumTag) => {
      if (busy) throw new Error('still sending');
      sent.push(album?.index ?? -1);
    };
    chooseRoom(SHARE_ROOM_KIND.direct, 'alice', 3);
    const view = await mount({ send: makeSend(false) });
    await view.rerender({ busy: true, send: makeSend(true) });
    await flush();
    expect(sent).toEqual([0, 1, 2]);
    expect(alert).not.toHaveBeenCalled();
  });

  it('보내는 동안 이 방의 첨부 잠금이 켜지고 끝나면 풀린다', async () => {
    let finish: () => void = () => undefined;
    const send = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    chooseRoom(SHARE_ROOM_KIND.direct, 'alice');
    const sending = await renderHook(() => useShareSending(SHARE_ROOM_KIND.direct, 'ALICE'));
    expect(sending.result.current).toBe(false);
    await mount({ send });
    await flush();
    expect(sending.result.current).toBe(true);
    await act(async () => finish());
    await flush();
    expect(sending.result.current).toBe(false);
  });

  it('끝나면 묶음을 지운다', async () => {
    chooseRoom(SHARE_ROOM_KIND.direct, 'alice', 2);
    await mount({ send: async () => undefined });
    await flush();
    expect(remove).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledWith('b1');
    expect(useShareIntakeStore.getState().batch).toBeNull();
    expect(useShareIntakeStore.getState().target).toBeNull();
  });

  it('한 장이 실패해도 나머지를 보내고 한 번만 알린 뒤 묶음을 지운다', async () => {
    const send = jest
      .fn<Promise<void>, [PickedFile, MediaAlbumTag?]>()
      .mockRejectedValueOnce(new Error('네트워크'))
      .mockResolvedValue(undefined);
    chooseRoom(SHARE_ROOM_KIND.direct, 'alice', 3);
    await mount({ send });
    await flush();
    expect(send).toHaveBeenCalledTimes(3);
    expect(alert).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledWith('b1');
  });

  it('끝나면 기다리던 다음 묶음을 찾는다', async () => {
    (listPendingShares as jest.Mock).mockResolvedValueOnce([batch('b2', 1)]);
    chooseRoom(SHARE_ROOM_KIND.direct, 'alice');
    await mount({ send: async () => undefined });
    await flush();
    expect(useShareIntakeStore.getState().batch?.id).toBe('b2');
  });

  it('보내는 중 로그아웃하면 남은 사진을 보내지 않고 알리지도 않는다', async () => {
    const finishers: (() => void)[] = [];
    const send = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          finishers.push(resolve);
        }),
    );
    chooseRoom(SHARE_ROOM_KIND.direct, 'alice', 3);
    await mount({ send });
    await flush();
    expect(send).toHaveBeenCalledTimes(1);
    await act(async () => {
      useShareIntakeStore.getState().reset();
      await clearShares();
    });
    await act(async () => finishers[0]?.());
    await flush();
    expect(send).toHaveBeenCalledTimes(1);
    expect(alert).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(listPendingShares).not.toHaveBeenCalled();
  });

  it('사진을 읽는 사이 로그아웃하면 그 사진은 보내지 않는다', async () => {
    chooseRoom(SHARE_ROOM_KIND.direct, 'alice', 1);
    const claimed = useShareIntakeStore.getState().claim(SHARE_ROOM_KIND.direct, 'alice');
    if (claimed === null) throw new Error('가져가지 못했다');
    let finishRead: (picked: PickedFile) => void = () => undefined;
    read.mockImplementationOnce(() => new Promise<PickedFile>((resolve) => (finishRead = resolve)));
    const send = jest.fn(async () => undefined);
    const running = runShareSend(claimed, send);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    useShareIntakeStore.getState().reset();
    finishRead({ bytes: new Uint8Array([1]), contentType: 'image/jpeg', originalSize: 1 });
    await running;
    expect(send).not.toHaveBeenCalled();
    expect(alert).not.toHaveBeenCalled();
  });

  it('보낸 사진은 그때그때 파일을 지워 앱이 죽어도 남은 사진만 다시 뜬다', async () => {
    chooseRoom(SHARE_ROOM_KIND.direct, 'alice', 2);
    const claimed = useShareIntakeStore.getState().claim(SHARE_ROOM_KIND.direct, 'alice');
    if (claimed === null) throw new Error('가져가지 못했다');
    read.mockImplementation(async () => ({
      bytes: new Uint8Array([1]),
      contentType: 'image/jpeg',
      originalSize: 1,
    }));
    const deletedAtSend: string[][] = [];
    const removeFile = deleteSharedPhoto as jest.Mock;
    const send = jest.fn(async () => {
      deletedAtSend.push(removeFile.mock.calls.map((call) => String(call[1])));
    });
    await runShareSend(claimed, send);
    expect(deletedAtSend).toEqual([[], ['0.jpg']]);
    expect(removeFile.mock.calls).toEqual([
      ['b1', '0.jpg'],
      ['b1', '1.jpg'],
    ]);
  });

  it('뜻밖의 오류로 끝나도 묶음을 놓아 방의 첨부가 잠긴 채 남지 않는다', async () => {
    chooseRoom(SHARE_ROOM_KIND.direct, 'alice', 2);
    const claimed = useShareIntakeStore.getState().claim(SHARE_ROOM_KIND.direct, 'alice');
    if (claimed === null) throw new Error('가져가지 못했다');
    // 묶음 전송은 실패를 끝에서 알린다 — 그 알림까지 터지면 오류가 밖으로 나온다.
    alert.mockImplementationOnce(() => {
      throw new Error('alert');
    });
    const failing = async () => {
      throw new Error('네트워크');
    };
    await expect(runShareSend(claimed, failing)).rejects.toThrow('alert');
    expect(remove).toHaveBeenCalledWith('b1');
    expect(useShareIntakeStore.getState().claimed).toBe(false);
  });
});
