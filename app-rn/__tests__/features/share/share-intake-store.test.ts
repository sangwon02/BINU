import {
  clearShareIntake,
  discardShareBatch,
  scanShares,
  useShareIntakeStore,
} from '@/features/share/share-intake-store';
import { SHARE_ROOM_KIND } from '@/features/share/share-intake-model';

import {
  clearShares,
  deleteShareBatch,
  listPendingShares,
  type ShareBatch,
} from '../../../modules/binu-share-intake';

jest.mock('../../../modules/binu-share-intake', () => ({
  listPendingShares: jest.fn(async () => []),
  deleteShareBatch: jest.fn(async () => undefined),
  clearShares: jest.fn(async () => undefined),
  addShareReceivedListener: jest.fn(() => ({ remove: () => undefined })),
}));

const list = listPendingShares as jest.Mock;
const remove = deleteShareBatch as jest.Mock;

function batch(id: string): ShareBatch {
  return {
    id,
    createdAt: 1,
    skipped: 0,
    photos: [
      {
        uri: `file:///inbox/${id}/0.jpg`,
        fileName: '0.jpg',
        mimeType: 'image/jpeg',
        fileSize: 1,
        width: 1,
        height: 1,
      },
    ],
  };
}

const direct = (batchId: string, roomId = 'alice') => ({
  batchId,
  roomId,
  kind: SHARE_ROOM_KIND.direct,
});

const state = () => useShareIntakeStore.getState();

beforeEach(() => {
  jest.clearAllMocks();
  list.mockResolvedValue([]);
  remove.mockResolvedValue(undefined);
  state().reset();
});

describe('어떤 묶음을 다루나', () => {
  it('가장 오래된 묶음 하나만 올린다', () => {
    state().offer([batch('a'), batch('b')]);
    expect(state().batch?.id).toBe('a');
  });

  it('피커에 올라 있으면 스캔이 바꾸지 않는다', () => {
    state().offer([batch('a')]);
    state().offer([batch('z'), batch('a')]);
    expect(state().batch?.id).toBe('a');
  });

  it('보내는 중이면 새 묶음이 와도 그대로다', () => {
    state().offer([batch('a')]);
    state().choose(direct('a'));
    state().claim(SHARE_ROOM_KIND.direct, 'alice');
    state().offer([batch('a'), batch('b')]);
    expect(state().batch?.id).toBe('a');
    expect(state().target?.batchId).toBe('a');
    expect(state().claimed).toBe(true);
  });

  it('방을 골라 둔 채 기다리는 동안 같은 묶음만 있으면 요청을 지킨다', () => {
    state().offer([batch('a')]);
    state().choose(direct('a'));
    state().offer([batch('a')]);
    expect(state().target?.batchId).toBe('a');
  });

  it('기다리는 동안 새 공유가 오면 고른 방을 내려놓고 오래된 묶음부터 다시 묻는다', () => {
    state().offer([batch('a')]);
    state().choose(direct('a'));
    state().offer([batch('a'), batch('b')]);
    expect(state().target).toBeNull();
    expect(state().batch?.id).toBe('a');
  });
});

describe('방 고르기 · 가져가기', () => {
  beforeEach(() => state().offer([batch('a')]));

  it('비밀방 id 는 거절한다', () => {
    expect(state().choose(direct('a', 'sd_abc'))).toBe(false);
    expect(state().choose({ batchId: 'a', roomId: 'sg_abc', kind: SHARE_ROOM_KIND.group })).toBe(
      false,
    );
    expect(state().target).toBeNull();
  });

  it('지금 묶음이 아니면 거절한다', () => {
    expect(state().choose(direct('other'))).toBe(false);
  });

  it('한 번만 가져간다', () => {
    state().choose(direct('a', 'Alice'));
    expect(state().claim(SHARE_ROOM_KIND.direct, 'alice')?.batch.id).toBe('a');
    expect(state().claim(SHARE_ROOM_KIND.direct, 'alice')).toBeNull();
  });

  it('다른 방 · 다른 종류는 가져가지 못한다', () => {
    state().choose({ batchId: 'a', roomId: 'g_1', kind: SHARE_ROOM_KIND.group });
    expect(state().claim(SHARE_ROOM_KIND.direct, 'g_1')).toBeNull();
    expect(state().claim(SHARE_ROOM_KIND.group, 'g_2')).toBeNull();
    expect(state().claimed).toBe(false);
    expect(state().claim(SHARE_ROOM_KIND.group, 'g_1')?.target.roomId).toBe('g_1');
  });
});

describe('스캔', () => {
  it('목록을 못 읽어도 죽지 않고 다루던 묶음을 지킨다', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    state().offer([batch('a')]);
    list.mockRejectedValueOnce(new Error('boom'));
    await scanShares();
    expect(state().batch?.id).toBe('a');
    warn.mockRestore();
  });

  it('도는 중에 또 부르면 한 바퀴 더 돌아 그사이 온 묶음을 본다', async () => {
    let release: (value: ShareBatch[]) => void = () => undefined;
    list.mockImplementationOnce(
      () =>
        new Promise<ShareBatch[]>((resolve) => {
          release = resolve;
        }),
    );
    list.mockResolvedValueOnce([batch('late')]);
    const first = scanShares();
    const second = scanShares();
    release([]);
    await Promise.all([first, second]);
    expect(list).toHaveBeenCalledTimes(2);
    expect(state().batch?.id).toBe('late');
  });
});

describe('묶음 끝내기', () => {
  it('지운 뒤 다음 묶음으로 넘어가고, 그때까지 손에서 놓지 않는다', async () => {
    state().offer([batch('a')]);
    state().choose(direct('a'));
    state().claim(SHARE_ROOM_KIND.direct, 'alice');
    let finishDelete: () => void = () => undefined;
    remove.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishDelete = resolve;
        }),
    );
    list.mockResolvedValue([batch('b')]);
    const done = discardShareBatch('a');
    expect(state().claimed).toBe(true);
    finishDelete();
    await done;
    expect(remove).toHaveBeenCalledWith('a');
    expect(state().batch?.id).toBe('b');
    expect(state().target).toBeNull();
    expect(state().claimed).toBe(false);
  });

  it('지우기가 실패해도 같은 묶음을 다시 묻지 않는다', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    state().offer([batch('a')]);
    remove.mockRejectedValueOnce(new Error('disk'));
    list.mockResolvedValue([batch('a')]);
    await discardShareBatch('a');
    expect(state().batch).toBeNull();
    warn.mockRestore();
  });
});

describe('로그아웃', () => {
  it('메모리와 저장된 사진을 함께 지운다', async () => {
    state().offer([batch('a')]);
    state().choose(direct('a'));
    await clearShareIntake();
    expect(clearShares).toHaveBeenCalledTimes(1);
    expect(state().batch).toBeNull();
    expect(state().target).toBeNull();
  });

  it('로그아웃 전에 시작한 스캔 결과는 버린다', async () => {
    let release: (value: ShareBatch[]) => void = () => undefined;
    list.mockImplementationOnce(
      () =>
        new Promise<ShareBatch[]>((resolve) => {
          release = resolve;
        }),
    );
    const scanning = scanShares();
    await clearShareIntake();
    release([batch('old-account')]);
    await scanning;
    expect(state().batch).toBeNull();
  });

  it('지우는 사이 로그아웃했으면 다음 묶음을 찾지 않는다', async () => {
    state().offer([batch('a')]);
    let finishDelete: () => void = () => undefined;
    remove.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishDelete = resolve;
        }),
    );
    const done = discardShareBatch('a');
    await clearShareIntake();
    finishDelete();
    await done;
    expect(list).not.toHaveBeenCalled();
  });
});
