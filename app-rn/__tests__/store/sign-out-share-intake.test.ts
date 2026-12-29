/**
 * 로그아웃 · 전체 삭제가 공유 받은 사진을 지우는가 — `sign-out-media-progress` 처럼 실제 정리 함수를
 * 그대로 돌려 본다. 공유 묶음은 일반 저장소 바깥(`share-inbox`)에 있어 다른 단계가 대신 지워 주지 않는다.
 */
import { SHARE_ROOM_KIND } from '@/features/share/share-intake-model';
import { useShareIntakeStore } from '@/features/share/share-intake-store';
import { runLocalDataWipe, runSignOutCleanup } from '@/store/sign-out-cleanup';

import { clearShares } from '../../modules/binu-share-intake';

jest.mock('../../modules/binu-share-intake', () => ({
  listPendingShares: jest.fn(async () => []),
  deleteShareBatch: jest.fn(async () => undefined),
  clearShares: jest.fn(async () => undefined),
  addShareReceivedListener: jest.fn(() => ({ remove: () => undefined })),
}));

jest.setTimeout(30_000);

function holdShare(): void {
  const store = useShareIntakeStore.getState();
  store.offer([{ id: 'a', createdAt: 1, skipped: 0, photos: [] }]);
  store.choose({ batchId: 'a', roomId: 'alice', kind: SHARE_ROOM_KIND.direct });
}

beforeEach(() => {
  jest.clearAllMocks();
  useShareIntakeStore.getState().reset();
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => jest.restoreAllMocks());

describe('공유 받은 사진 정리', () => {
  it('로그아웃하면 메모리의 요청과 저장된 묶음을 지운다', async () => {
    holdShare();
    await runSignOutCleanup();
    expect(useShareIntakeStore.getState().batch).toBeNull();
    expect(useShareIntakeStore.getState().target).toBeNull();
    expect(clearShares).toHaveBeenCalledTimes(1);
  });

  it('전체 삭제도 같다', async () => {
    holdShare();
    await runLocalDataWipe();
    expect(useShareIntakeStore.getState().batch).toBeNull();
    expect(clearShares).toHaveBeenCalledTimes(1);
  });

  it('로그인 직전의 정리는 로그아웃 상태에서 공유한 사진을 남긴다', async () => {
    holdShare();
    await runLocalDataWipe({ keepPendingShares: true });
    expect(useShareIntakeStore.getState().batch).toBeNull();
    expect(clearShares).not.toHaveBeenCalled();
  });
});
