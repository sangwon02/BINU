import {
  addShareReceivedListener,
  clearShares,
  deleteShareBatch,
  deleteSharedPhoto,
  listPendingShares,
  type ShareBatch,
} from '../../../modules/binu-share-intake';

/**
 * `modules/binu-share-intake` JS 층. jest 에는 네이티브 모듈이 없다 — 모듈을 뺀 dev client 와 같은 상황이다.
 */

describe('share intake without the native module', () => {
  it('lists nothing', async () => {
    await expect(listPendingShares()).resolves.toEqual([]);
  });

  it('delete and clear do nothing', async () => {
    await expect(deleteShareBatch('batch')).resolves.toBeUndefined();
    await expect(deleteSharedPhoto('batch', '0.jpg')).resolves.toBeUndefined();
    await expect(clearShares()).resolves.toBeUndefined();
  });

  it('gives a listener that can be removed and never fires', () => {
    const listener = jest.fn();
    const subscription = addShareReceivedListener(listener);
    expect(() => subscription.remove()).not.toThrow();
    expect(listener).not.toHaveBeenCalled();
  });
});

describe('share intake with the native module', () => {
  const batch: ShareBatch = {
    id: 'batch',
    createdAt: 1,
    skipped: 0,
    photos: [
      {
        uri: 'file:///inbox/batch/0.jpg',
        fileName: '0.jpg',
        mimeType: 'image/jpeg',
        fileSize: 10,
        width: 3,
        height: 4,
      },
    ],
  };

  /** jest-expo 의 `requireOptionalNativeModule` 도 앱과 같이 `globalThis.expo.modules` 를 본다. */
  function loadWithNative(native: object): typeof import('../../../modules/binu-share-intake') {
    const expo = (globalThis as unknown as { expo: { modules?: Record<string, object> } }).expo;
    const modules = expo.modules ?? {};
    expo.modules = modules;
    modules.BinuShareIntake = native;
    let loaded: typeof import('../../../modules/binu-share-intake') | undefined;
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- 격리된 모듈 그래프에서 다시 읽는다
      loaded = require('../../../modules/binu-share-intake');
    });
    delete modules.BinuShareIntake;
    if (loaded === undefined) throw new Error('모듈을 읽지 못했다');
    return loaded;
  }

  it('forwards every call', async () => {
    const remove = jest.fn();
    const native = {
      listPendingShares: jest.fn().mockResolvedValue([batch]),
      deleteShareBatch: jest.fn().mockResolvedValue(undefined),
      deleteSharedPhoto: jest.fn().mockResolvedValue(undefined),
      clearShares: jest.fn().mockResolvedValue(undefined),
      addListener: jest.fn().mockReturnValue({ remove }),
    };
    const intake = loadWithNative(native);
    const listener = jest.fn();

    await expect(intake.listPendingShares()).resolves.toEqual([batch]);
    await intake.deleteShareBatch('batch');
    await intake.deleteSharedPhoto('batch', '0.jpg');
    await intake.clearShares();
    intake.addShareReceivedListener(listener).remove();

    expect(native.deleteShareBatch).toHaveBeenCalledWith('batch');
    expect(native.deleteSharedPhoto).toHaveBeenCalledWith('batch', '0.jpg');
    expect(native.clearShares).toHaveBeenCalledTimes(1);
    expect(native.addListener).toHaveBeenCalledWith('onShareReceived', listener);
    expect(remove).toHaveBeenCalledTimes(1);
  });
});
