import { BleModuleSession } from '@/features/module/ble/ble-module-session';
import type { BleGattClient } from '@/features/module/ble/ble-gatt-client';
import { chatSocket } from '@/api/ws/socket-client';
import { createModuleStore } from '@/store/module-store';

/**
 * 급사(전원 차단) 감지 — 부재 프로브.
 *
 * 자석 분리는 펌웨어가 DETACH_IMMINENT 를 먼저 쏘고 죽지만, 전원이 끊기면 그럴
 * 틈이 없다. 그 경우 폰은 링크 손실을 스스로 알아낸 뒤 6초 디바운스까지 기다려야
 * 해서 상대 화면 잠금이 크게 늦었다.
 *
 * 여기서 고정하는 계약: **꺼진 모듈은 광고할 수 없다**. 링크가 끊긴 직후 짧게
 * 스캔해서 안 보이면 즉시 module_off, 보이면 (순간 끊김이므로) 기존 디바운스를
 * 그대로 유지한다 — flapping 방지 성질을 잃지 않는 것이 핵심이다.
 */

jest.mock('@/api/ws/socket-client', () => ({
  chatSocket: { connect: jest.fn(), send: jest.fn() },
}));

jest.mock('@/features/module/ble/module-binding', () => ({
  getModuleBinding: jest.fn().mockResolvedValue({ fingerprint: 'ff', bleAddress: 'AA:BB' }),
  setModuleBinding: jest.fn(),
  clearModuleBinding: jest.fn(),
  getInstallDeviceId: jest.fn().mockResolvedValue('dev-1'),
}));

function buildSession(probePresence: jest.Mock) {
  const gatt = {
    probePresence,
    teardown: jest.fn().mockResolvedValue(undefined),
    read: jest.fn().mockResolvedValue(undefined),
  } as unknown as BleGattClient;
  const store = createModuleStore();
  const session = new BleModuleSession({ store, currentUser: 'alice', gatt });
  const fail = (session as unknown as { fail(msg: string): void }).fail.bind(session);
  return { session, store, fail };
}

/** fail() 이 띄운 부재 프로브(비동기)가 끝날 때까지 마이크로태스크를 흘려보낸다. */
async function flush(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}

describe('BleModuleSession absence probe', () => {
  let warn: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => warn.mockRestore());

  it('모듈이 광고에서 사라졌으면 디바운스를 건너뛰고 즉시 module_off', async () => {
    const probe = jest.fn().mockResolvedValue(false); // 전원 차단 = 광고 없음
    const { fail } = buildSession(probe);

    fail('링크 끊김');
    await flush();

    expect(probe).toHaveBeenCalled();
    expect(chatSocket.send).toHaveBeenCalledTimes(1);
  });

  it('모듈이 아직 광고 중이면 즉시 전송하지 않는다 (디바운스 유지 = flapping 방지)', async () => {
    const probe = jest.fn().mockResolvedValue(true); // 순간 GATT 드롭
    const { fail } = buildSession(probe);

    fail('링크 끊김');
    await flush();

    expect(probe).toHaveBeenCalled();
    expect(chatSocket.send).not.toHaveBeenCalled();
  });

  it('프로브가 예외를 던져도 즉시 전송하지 않는다 (부재의 증거가 아님)', async () => {
    const probe = jest.fn().mockRejectedValue(new Error('scan unavailable'));
    const { fail } = buildSession(probe);

    fail('링크 끊김');
    await flush();

    expect(chatSocket.send).not.toHaveBeenCalled();
  });

  it('로컬 키 폐기와 화면 잠금은 프로브 결과와 무관하게 즉시', async () => {
    const probe = jest.fn().mockResolvedValue(true); // 살아있다고 답해도
    const { store, fail } = buildSession(probe);
    store.getState().putSenderRoomKey('conv-1', 'alice', new Uint8Array(32).fill(9));

    fail('링크 끊김');

    // await 없이 — fail() 은 동기 구간에서 이미 정리를 마쳐야 한다.
    expect(store.getState().getSenderRoomKey('conv-1', 'alice')).toBeNull();
    expect(store.getState().status).toBe('error');
    await flush();
  });
});
