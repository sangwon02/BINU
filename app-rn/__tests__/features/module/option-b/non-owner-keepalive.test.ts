/**
 * 주인 아닌 세션 keepalive — 펌웨어 연결 감시와 짝이 되는 앱 쪽 동작.
 *
 * 모듈은 하나뿐인 연결을 주인이 아닌 상대(미등록 S3 · 남 S5)가 쥐고 있지 못하게, 게이트를
 * 통과한 요청이 15초 동안 없으면 끊는다 (firmware_optb ble_control_service.c · link guard).
 * 등록 · 초기화 · 인수 화면은 연결한 채로 사용자를 기다리므로, 그동안 0x72 를 5초마다
 * 보내 연결을 유지해야 한다. 반대로 흐름이 끝나거나 화면을 떠나면 **반드시 멈춰야** 한다 —
 * 멈추지 않으면 앱이 스스로 남의 모듈을 계속 붙잡아, 고치려던 "주인 폰이 못 붙음" 이
 * 그대로 되살아난다.
 */
jest.mock('react-native-ble-plx', () => ({
  BleManager: class {
    startDeviceScan(): void {}
    stopDeviceScan(): void {}
    cancelDeviceConnection(): Promise<void> {
      return Promise.resolve();
    }
  },
  ScanMode: { LowLatency: 2 },
  Device: class {},
}));

// eslint-disable-next-line import/first -- jest.mock 팩토리가 위에 와야 ble-plx 가 mock 으로 로드된다
import { RealSecretModuleClient } from '@/features/module/option-b/real-secret-module-client';
// eslint-disable-next-line import/first
import {
  OPTION_B_MODULE_STATUS,
  PEER_STATE,
  type PeerState,
} from '@/features/module/option-b/types';

interface ClientInternals {
  status_: string;
  peerState_: PeerState | null;
  nonOwnerKeepalive: ReturnType<typeof setInterval> | null;
  connect(): Promise<void>;
  getOwnerInfo(): Promise<unknown>;
}

function internals(client: RealSecretModuleClient): ClientInternals {
  return client as unknown as ClientInternals;
}

/** connect() 를 "이 상태로 붙었다" 로 바꾼다 — BLE 왕복 없이 흐름 진입점만 검증한다. */
function stubConnect(client: RealSecretModuleClient, peer: PeerState): jest.Mock {
  const c = internals(client);
  const ownerInfo = jest.fn(() =>
    Promise.resolve({ bound: false, ownerEpoch: 0, accountHash: null }),
  );
  c.connect = jest.fn(() => {
    c.status_ = OPTION_B_MODULE_STATUS.ready;
    c.peerState_ = peer;
    return Promise.resolve();
  });
  c.getOwnerInfo = ownerInfo;
  return ownerInfo;
}

describe('주인 아닌 세션 keepalive', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('등록 화면(미등록 모듈)이 기다리는 동안 0x72 를 5초마다 보낸다', async () => {
    const client = new RealSecretModuleClient('tester');
    const ownerInfo = stubConnect(client, PEER_STATE.unbound);

    await expect(client.connectForEnrollment('JXDCGI')).resolves.toBe(PEER_STATE.unbound);
    expect(ownerInfo).not.toHaveBeenCalled();

    // 사용자가 초기화 코드를 정하는 데 60초 — 펌웨어 한도(15초) 안에 꾸준히 보낸다.
    await jest.advanceTimersByTimeAsync(60_000);
    expect(ownerInfo).toHaveBeenCalledTimes(12);
    client.disconnect();
  });

  it('인수 · 초기화 흐름(남의 모듈)에서도 붙잡는다', async () => {
    const client = new RealSecretModuleClient('tester');
    const ownerInfo = stubConnect(client, PEER_STATE.stranger);

    await expect(client.connectForOwnershipAction()).resolves.toBe(PEER_STATE.stranger);
    await jest.advanceTimersByTimeAsync(15_000);
    expect(ownerInfo).toHaveBeenCalledTimes(3);
    client.disconnect();
  });

  it('주인 세션이면 시작하지 않는다 — 주인 연결은 펌웨어가 끊지 않는다', async () => {
    const client = new RealSecretModuleClient('tester');
    const ownerInfo = stubConnect(client, PEER_STATE.owner);

    await client.connectForOwnershipAction();
    await jest.advanceTimersByTimeAsync(30_000);
    expect(ownerInfo).not.toHaveBeenCalled();
    expect(internals(client).nonOwnerKeepalive).toBeNull();
    client.disconnect();
  });

  it('등록이 끝나 주인이 되면 스스로 멈춘다', async () => {
    const client = new RealSecretModuleClient('tester');
    const ownerInfo = stubConnect(client, PEER_STATE.unbound);
    await client.connectForEnrollment('JXDCGI');

    await jest.advanceTimersByTimeAsync(10_000);
    expect(ownerInfo).toHaveBeenCalledTimes(2);

    // enrollOwner 성공 = peerState owner (real-secret-module-client.ts enrollOwner).
    internals(client).peerState_ = PEER_STATE.owner;
    await jest.advanceTimersByTimeAsync(30_000);
    expect(ownerInfo).toHaveBeenCalledTimes(2);
    expect(internals(client).nonOwnerKeepalive).toBeNull();
    client.disconnect();
  });

  it('화면을 떠나 disconnect() 하면 멈춘다 — 앱이 남의 모듈을 계속 붙잡지 않는다', async () => {
    const client = new RealSecretModuleClient('tester');
    const ownerInfo = stubConnect(client, PEER_STATE.stranger);
    await client.connectForEnrollment('JXDCGI');

    await jest.advanceTimersByTimeAsync(5_000);
    expect(ownerInfo).toHaveBeenCalledTimes(1);

    client.disconnect();
    expect(internals(client).nonOwnerKeepalive).toBeNull();
    await jest.advanceTimersByTimeAsync(60_000);
    expect(ownerInfo).toHaveBeenCalledTimes(1);
  });

  it('직전 keepalive 가 응답을 기다리는 동안에는 겹쳐 보내지 않는다', async () => {
    const client = new RealSecretModuleClient('tester');
    const c = internals(client);
    stubConnect(client, PEER_STATE.unbound);
    let release: () => void = () => undefined;
    const slow = jest.fn(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ bound: false, ownerEpoch: 0, accountHash: null });
        }),
    );
    await client.connectForEnrollment('JXDCGI');
    c.getOwnerInfo = slow;

    await jest.advanceTimersByTimeAsync(5_000);
    expect(slow).toHaveBeenCalledTimes(1);
    // 응답이 오지 않는 동안 두 틱이 더 지나도 새로 보내지 않는다.
    await jest.advanceTimersByTimeAsync(10_000);
    expect(slow).toHaveBeenCalledTimes(1);

    release();
    await jest.advanceTimersByTimeAsync(5_000);
    expect(slow).toHaveBeenCalledTimes(2);
    client.disconnect();
  });

  it('keepalive 가 실패해도 타이머는 계속 돈다 (다음 틱에서 다시 보낸다)', async () => {
    const client = new RealSecretModuleClient('tester');
    const c = internals(client);
    stubConnect(client, PEER_STATE.unbound);
    await client.connectForEnrollment('JXDCGI');
    const failing = jest.fn(() => Promise.reject(new Error('timeout')));
    c.getOwnerInfo = failing;

    await jest.advanceTimersByTimeAsync(15_000);
    expect(failing).toHaveBeenCalledTimes(3);
    client.disconnect();
  });
});
