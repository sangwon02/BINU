/**
 * 재연결 `connect()` 의 취소 · 재시도 규칙을 검증한다.
 *
 *  - 등록·인수 흐름이 끼어들 수 있게 `cancelSearch()` 로 어느 단계에서든 멈춘다
 *    (수집 창 · 대기 스캔 · 서비스 탐색)
 *  - 일시적 실패(연결 끊김 · 시간 초과)는 같은 장치로 곧바로 두 번 더 시도하고, 그래도 실패한
 *    MAC 은 영구히가 아니라 잠시만 건너뛴다 (재부팅한 내 모듈일 수 있다)
 *  - 모듈의 전원 게이트 거부(자석 분리 처리 중)는 건너뛰지 않고 같은 모듈을 다시 찾는다
 *  - 안드로이드는 연결 직후 HIGH, ready 뒤 BALANCED
 */
let mockScanCallback: ((err: unknown, device: unknown) => void) | null = null;
const mockCancelDeviceConnection = jest.fn(async (_id: string): Promise<void> => undefined);
const mockConnectToDevice = jest.fn(async (_id: string, _options?: unknown): Promise<unknown> => {
  throw new Error('connectToDevice not set up');
});
/** 블루투스 켜짐/꺼짐 구독 — 테스트가 상태 변화를 흘려 넣는다. */
let mockStateListeners: ((state: string) => void)[] = [];
const mockStopDeviceScan = jest.fn(() => {
  mockScanCallback = null;
});

jest.mock('react-native-ble-plx', () => ({
  BleManager: class {
    startDeviceScan(
      _uuids: unknown,
      _opts: unknown,
      cb: (err: unknown, device: unknown) => void,
    ): void {
      mockScanCallback = cb;
    }
    stopDeviceScan(): void {
      mockStopDeviceScan();
    }
    cancelDeviceConnection(id: string): Promise<void> {
      return mockCancelDeviceConnection(id);
    }
    connectToDevice(id: string, options?: unknown): Promise<unknown> {
      // iOS 는 옵션 없이 부른다 — 인자 수를 그대로 남겨 호출 모양을 확인할 수 있게 한다.
      return options === undefined ? mockConnectToDevice(id) : mockConnectToDevice(id, options);
    }
    onStateChange(listener: (state: string) => void): { remove(): void } {
      mockStateListeners.push(listener);
      return {
        remove: () => {
          mockStateListeners = mockStateListeners.filter((l) => l !== listener);
        },
      };
    }
    async state(): Promise<string> {
      return 'PoweredOn';
    }
  },
  ScanMode: { LowLatency: 2 },
  ConnectionPriority: { Balanced: 0, High: 1, LowPower: 2 },
  Device: class {},
}));

// 안드로이드 경로 테스트에서 런타임 권한 요청(PermissionsAndroid)을 건너뛴다.
jest.mock('@/features/module/ble/ble-permissions', () => ({
  ensureBlePermissions: jest.fn(async () => true),
}));

const mockStore = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (key: string) => mockStore.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => {
    mockStore.set(key, value);
  }),
  deleteItemAsync: jest.fn(async (key: string) => {
    mockStore.delete(key);
  }),
  AFTER_FIRST_UNLOCK: 'AFTER_FIRST_UNLOCK',
}));

// eslint-disable-next-line import/first -- jest.mock 팩토리가 위에 와야 mock 으로 로드된다
import { Platform } from 'react-native';
// eslint-disable-next-line import/first
import { RealSecretModuleClient } from '@/features/module/option-b/real-secret-module-client';
// eslint-disable-next-line import/first
import { androidLinkCache } from '@/features/module/option-b/android-link-cache';
// eslint-disable-next-line import/first
import { serialTextToBytes } from '@/features/module/option-b/module-serial';
// eslint-disable-next-line import/first
import { setStoredSerialHint } from '@/features/module/option-b/module-serial-hint-store';
// eslint-disable-next-line import/first
import { SecretModuleRequestError } from '@/features/module/option-b/types';
// eslint-disable-next-line import/first
import { toBase64 } from '@/crypto/encoding';
// eslint-disable-next-line import/first
import { bytesToHex } from '@noble/ciphers/utils.js';

const MY_MAC = 'CC:8B:CC:20:B8:08';
const MY_SERIAL = 'JXDCGI';
const FP_A = new Uint8Array(16).fill(0xa1);

function advManufacturerData(serialText: string): string {
  const serial = serialTextToBytes(serialText);
  const raw = new Uint8Array(2 + serial.length);
  raw[0] = 0xff;
  raw[1] = 0xff;
  raw.set(serial, 2);
  return toBase64(raw);
}

/** 연결이 항상 실패하는 광고 장치. */
function failingDevice(id: string, rssi = -50) {
  return {
    id,
    rssi,
    manufacturerData: advManufacturerData(MY_SERIAL),
    connect: jest.fn(async () => {
      throw new Error('connect failed');
    }),
  };
}

/** 조건이 맞을 때까지 가짜 시간을 조금씩 흘린다. */
async function waitUntil(cond: () => boolean, maxMs = 2_000): Promise<void> {
  for (let t = 0; t < maxMs && !cond(); t += 1) {
    await jest.advanceTimersByTimeAsync(1);
  }
  expect(cond()).toBe(true);
}

/** 수집 창(1.2초)을 지나 대기 스캔(10초)까지 들어간다. */
async function enterLongWait(): Promise<void> {
  await waitUntil(() => mockScanCallback !== null);
  await jest.advanceTimersByTimeAsync(1_200);
  await waitUntil(() => mockScanCallback !== null);
}

type ClientView = {
  connect(): Promise<void>;
  cancelSearch(): void;
};

describe('연결 취소 · 건너뛰기 규칙', () => {
  beforeEach(() => {
    mockStore.clear();
    mockScanCallback = null;
    mockStopDeviceScan.mockClear();
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('cancelSearch() 로 멈추면 진행 중인 connect() 가 끝난다 (등록·인수 흐름 진입)', async () => {
    const client = new RealSecretModuleClient('tester') as unknown as ClientView;
    const run = client.connect().catch((e: unknown) => e);
    await enterLongWait();

    client.cancelSearch();
    const err = await run;
    expect(err).toBeInstanceOf(SecretModuleRequestError);
    expect((err as SecretModuleRequestError).kind).toBe('timeout');
    expect(mockScanCallback).toBeNull();
  });

  it('수집 창(1.2초) 중에 온 취소도 놓치지 않는다 — 늦게 온 광고로 연결하지 않는다', async () => {
    const client = new RealSecretModuleClient('tester') as unknown as ClientView;
    const run = client.connect().catch((e: unknown) => e);
    await waitUntil(() => mockScanCallback !== null);

    // 아직 수집 창 — 이 순간 등록 화면이 취소를 건다. 취소는 한 번만 부른다.
    const scanCallback = mockScanCallback;
    client.cancelSearch();
    // 취소 직후 모듈 광고가 (이미 큐에 있던 콜백으로) 들어와도 후보가 되지 않는다.
    const module = failingDevice(MY_MAC);
    scanCallback?.(null, module);
    await jest.advanceTimersByTimeAsync(1_200);

    const err = await run;
    expect(err).toBeInstanceOf(SecretModuleRequestError);
    expect((err as SecretModuleRequestError).kind).toBe('timeout');
    expect(module.connect).not.toHaveBeenCalled();
    expect(mockScanCallback).toBeNull();
  });

  it('서비스 탐색 중에 온 취소도 그 연결을 끊어 connect() 를 끝낸다', async () => {
    // 탐색이 응답 없이 매달린다 — 연결이 끊겨야만 실패한다.
    let failDiscovery: ((e: Error) => void) | null = null;
    const connected = {
      id: MY_MAC,
      discoverAllServicesAndCharacteristics: jest.fn(
        () =>
          new Promise<void>((_resolve, reject) => {
            failDiscovery = reject;
          }),
      ),
      cancelConnection: jest.fn(async () => undefined),
    };
    mockCancelDeviceConnection.mockImplementationOnce(async () => {
      failDiscovery?.(new Error('device disconnected'));
    });
    const advertised = {
      id: MY_MAC,
      rssi: -50,
      manufacturerData: advManufacturerData(MY_SERIAL),
      connect: jest.fn(async () => connected),
    };

    const client = new RealSecretModuleClient('tester') as unknown as ClientView;
    const run = client.connect().catch((e: unknown) => e);
    await waitUntil(() => mockScanCallback !== null);
    mockScanCallback?.(null, advertised);
    await jest.advanceTimersByTimeAsync(1_200);
    await waitUntil(() => connected.discoverAllServicesAndCharacteristics.mock.calls.length === 1);

    client.cancelSearch();
    const err = await run;
    expect(mockCancelDeviceConnection).toHaveBeenCalledWith(MY_MAC);
    expect(err).toBeInstanceOf(SecretModuleRequestError);
    // 다음 후보로 넘어가지 않았다 — 스캔을 다시 켜지 않는다.
    expect(mockScanCallback).toBeNull();
  });

  it('일시적 실패는 같은 장치로 곧바로 두 번 더 시도하고, 그래도 안 되면 잠시만 건너뛴다', async () => {
    const client = new RealSecretModuleClient('tester') as unknown as ClientView;
    const run = client.connect().catch((e: unknown) => e);

    // 첫 시도 — 수집 창에서 잡혀 연결을 시도했다가 실패한다 (BLE 스택 오류 = 일시적 실패).
    const module = failingDevice(MY_MAC);
    await waitUntil(() => mockScanCallback !== null);
    mockScanCallback?.(null, module);
    await jest.advanceTimersByTimeAsync(1_200);
    await waitUntil(() => module.connect.mock.calls.length === 1);

    // 10초 건너뛰지 않고, 스캔 없이 같은 장치에 0.5초 간격으로 두 번 더 붙어 본다.
    // 예전에는 여기서 곧바로 10초 건너뛰기에 들어가 "가끔 10초" 가 됐다.
    await waitUntil(() => module.connect.mock.calls.length === 3, 1_500);
    expect(module.connect).toHaveBeenLastCalledWith({ timeout: 4_000 });

    // 그래도 실패하면 이제 건너뛴다 — 다음 시도의 수집 창 → 대기 스캔(10초).
    await enterLongWait();
    // 곧바로 다시 광고해도(재부팅 직후) 아직은 건너뛴다.
    mockScanCallback?.(null, module);
    await jest.advanceTimersByTimeAsync(100);
    expect(module.connect).toHaveBeenCalledTimes(3);

    // 건너뛰기 시간(10초)이 지나면 — 대기 스캔이 끝나기 전에 — 다시 후보로 본다.
    await jest.advanceTimersByTimeAsync(8_800);
    mockScanCallback?.(null, module);
    await waitUntil(() => module.connect.mock.calls.length === 4);

    // 취소 한 번으로 끝난다.
    client.cancelSearch();
    await jest.advanceTimersByTimeAsync(2_000);
    await expect(run).resolves.toBeInstanceOf(SecretModuleRequestError);
  });
});

describe('게이트 거부 · 같은 모듈 재시도', () => {
  beforeEach(() => {
    mockStore.clear();
    mockScanCallback = null;
    mockStopDeviceScan.mockClear();
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('자석 분리 처리 중(NOT_CONNECTED) 거부는 건너뛰지 않고 힌트로 같은 모듈을 곧바로 다시 고른다', async () => {
    mockStore.set('binu.module.fingerprint.v1', bytesToHex(FP_A));
    await setStoredSerialHint(FP_A, serialTextToBytes(MY_SERIAL));

    const client = new RealSecretModuleClient('tester');
    const internals = client as unknown as {
      bindCharacteristics(): Promise<void>;
      subscribePersistentNotifications(): void;
      performMutualAuthInit(): Promise<unknown>;
    };
    jest.spyOn(internals, 'bindCharacteristics').mockResolvedValue(undefined);
    jest.spyOn(internals, 'subscribePersistentNotifications').mockImplementation(() => undefined);
    // 모듈의 전원 게이트가 매번 거부한다 (상태 바이트 0x01 = NOT_CONNECTED).
    const authInit = jest
      .spyOn(internals, 'performMutualAuthInit')
      .mockRejectedValue(
        new SecretModuleRequestError('not_connected', 'AUTH_INIT: status=NOT_CONNECTED', 0x01),
      );

    const module = {
      id: MY_MAC,
      rssi: -60,
      manufacturerData: advManufacturerData(MY_SERIAL),
      connect: jest.fn(async () => ({
        discoverAllServicesAndCharacteristics: jest.fn(async () => undefined),
        cancelConnection: jest.fn(async () => undefined),
      })),
    };

    const run = client.connect().catch((e: unknown) => e);

    // 첫 시도 — 힌트 번호라 바로 고른다.
    await waitUntil(() => mockScanCallback !== null);
    mockScanCallback?.(null, module);
    await waitUntil(() => authInit.mock.calls.length === 1);

    // 재시도 1·2 — 같은 MAC 을 건너뛰지 않고, 힌트가 남아 있어 수집 창을 기다리지 않는다.
    for (let retry = 2; retry <= 3; retry += 1) {
      await waitUntil(() => mockScanCallback !== null);
      mockScanCallback?.(null, module);
      await jest.advanceTimersByTimeAsync(50);
      expect(module.connect).toHaveBeenCalledTimes(retry);
    }
    expect(authInit).toHaveBeenCalledTimes(3);

    // 재시도 횟수(2)를 넘기면 예전처럼 건너뛴다 — 위조 응답으로 무한 재시도를 열지 않는다.
    await waitUntil(() => mockScanCallback !== null);
    mockScanCallback?.(null, module);
    await jest.advanceTimersByTimeAsync(2_000);
    expect(module.connect).toHaveBeenCalledTimes(3);

    await jest.advanceTimersByTimeAsync(30_000);
    const err = await run;
    expect(err).toBeInstanceOf(SecretModuleRequestError);
  });

  it('형식이 맞지 않는 응답(malformed)은 같은 장치 재시도 없이 곧바로 건너뛴다', async () => {
    const client = new RealSecretModuleClient('tester');
    const internals = client as unknown as {
      bindCharacteristics(): Promise<void>;
      subscribePersistentNotifications(): void;
      performMutualAuthInit(): Promise<unknown>;
    };
    jest.spyOn(internals, 'bindCharacteristics').mockResolvedValue(undefined);
    jest.spyOn(internals, 'subscribePersistentNotifications').mockImplementation(() => undefined);
    // 옛 펌웨어 · 남의 장치 — 링크 문제가 아니라 응답 형식이 틀렸다.
    const authInit = jest
      .spyOn(internals, 'performMutualAuthInit')
      .mockRejectedValue(new SecretModuleRequestError('malformed', 'AUTH_INIT: expected 144B'));

    const module = {
      id: MY_MAC,
      rssi: -60,
      manufacturerData: advManufacturerData(MY_SERIAL),
      connect: jest.fn(async () => ({
        discoverAllServicesAndCharacteristics: jest.fn(async () => undefined),
        cancelConnection: jest.fn(async () => undefined),
      })),
    };

    const run = client.connect().catch((e: unknown) => e);
    await waitUntil(() => mockScanCallback !== null);
    mockScanCallback?.(null, module);
    await jest.advanceTimersByTimeAsync(1_200);
    await waitUntil(() => authInit.mock.calls.length === 1);

    // 같은 장치에 다시 붙지 않는다 — 다음 시도는 스캔이고, 이 MAC 은 건너뛴다.
    await waitUntil(() => mockScanCallback !== null);
    mockScanCallback?.(null, module);
    await jest.advanceTimersByTimeAsync(2_000);
    expect(module.connect).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(30_000);
    await expect(run).resolves.toBeInstanceOf(SecretModuleRequestError);
  });
});

describe('연결 우선순위 · 안드로이드 HIGH → BALANCED', () => {
  const originalOs = Platform.OS;

  beforeEach(() => {
    mockStore.clear();
    mockScanCallback = null;
    mockStopDeviceScan.mockClear();
    jest.useFakeTimers();
    Object.defineProperty(Platform, 'OS', { value: 'android', configurable: true });
  });

  afterEach(() => {
    Object.defineProperty(Platform, 'OS', { value: originalOs, configurable: true });
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  /** 인증까지 통과하는 클라이언트 — BLE 왕복은 내부 메서드를 바꿔 끼워 건너뛴다. */
  function readyClient() {
    mockStore.set('binu.module.fingerprint.v1', bytesToHex(FP_A));
    const client = new RealSecretModuleClient('tester');
    const internals = client as unknown as {
      bindCharacteristics(): Promise<void>;
      subscribePersistentNotifications(): void;
      performMutualAuthInit(): Promise<unknown>;
      performMutualAuthVerify(): Promise<number>;
      subscribeLiveness(): Promise<void>;
      startLivenessWatchdog(): void;
    };
    jest.spyOn(internals, 'bindCharacteristics').mockResolvedValue(undefined);
    jest.spyOn(internals, 'subscribePersistentNotifications').mockImplementation(() => undefined);
    jest.spyOn(internals, 'performMutualAuthInit').mockResolvedValue({
      fingerprint: FP_A,
      identityPub: new Uint8Array(32).fill(7),
      sessionKey: new Uint8Array(32).fill(9),
      ephemeralAppPub: new Uint8Array(32),
      ephemeralModulePub: new Uint8Array(32),
    });
    jest.spyOn(internals, 'performMutualAuthVerify').mockResolvedValue(0x00); // owner
    jest.spyOn(internals, 'subscribeLiveness').mockResolvedValue(undefined);
    jest.spyOn(internals, 'startLivenessWatchdog').mockImplementation(() => undefined);

    const connected = {
      id: MY_MAC,
      discoverAllServicesAndCharacteristics: jest.fn(async () => undefined),
      requestConnectionPriority: jest.fn(async () => undefined),
      cancelConnection: jest.fn(async () => undefined),
    };
    const advertised = {
      id: MY_MAC,
      rssi: -50,
      manufacturerData: advManufacturerData(MY_SERIAL),
      connect: jest.fn(async () => connected),
    };
    return { client, connected, advertised };
  }

  it('연결 직후 HIGH 를 요청하고, ready 3초 뒤 BALANCED 로 되돌린다', async () => {
    const { client, connected, advertised } = readyClient();
    const run = client.connect();
    await waitUntil(() => mockScanCallback !== null);
    mockScanCallback?.(null, advertised);
    await jest.advanceTimersByTimeAsync(1_200);
    await run;

    expect(client.status()).toBe('ready');
    // 연결 시간 제한도 함께 건다.
    expect(advertised.connect).toHaveBeenCalledWith({ timeout: 4_000 });
    expect(connected.requestConnectionPriority.mock.calls).toEqual([[1]]); // High
    // HIGH 는 서비스 탐색보다 먼저 큐에 들어간다.
    expect(connected.requestConnectionPriority.mock.invocationCallOrder[0]).toBeLessThan(
      connected.discoverAllServicesAndCharacteristics.mock.invocationCallOrder[0],
    );

    await jest.advanceTimersByTimeAsync(2_900);
    expect(connected.requestConnectionPriority).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(100);
    expect(connected.requestConnectionPriority.mock.calls).toEqual([[1], [0]]); // → Balanced
  });

  it('ready 직후 끊기면 BALANCED 를 보내지 않는다 (끊긴 링크에 손대지 않음)', async () => {
    const { client, connected, advertised } = readyClient();
    const run = client.connect();
    await waitUntil(() => mockScanCallback !== null);
    mockScanCallback?.(null, advertised);
    await jest.advanceTimersByTimeAsync(1_200);
    await run;

    client.disconnect();
    await jest.advanceTimersByTimeAsync(5_000);
    expect(connected.requestConnectionPriority.mock.calls).toEqual([[1]]);
  });
});

describe('앵커 없는 재연결 · 이 계정의 모듈인지 대조', () => {
  const PUB_MINE = new Uint8Array(32).fill(0x11);
  const PUB_OTHER = new Uint8Array(32).fill(0x22);

  beforeEach(() => {
    mockStore.clear();
    mockScanCallback = null;
    mockStopDeviceScan.mockClear();
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  /** 앵커 없는 폰 · 모듈이 identity_pub=modulePub 로 인증에 응한다. */
  function setup(accountPub: Uint8Array | null, modulePub: Uint8Array) {
    const client = new RealSecretModuleClient('tester');
    client.setAccountModuleIdentityPub(accountPub);
    const internals = client as unknown as {
      bindCharacteristics(): Promise<void>;
      subscribePersistentNotifications(): void;
      performMutualAuthInit(): Promise<unknown>;
      performMutualAuthVerify(): Promise<number>;
      subscribeLiveness(): Promise<void>;
      startLivenessWatchdog(): void;
    };
    jest.spyOn(internals, 'bindCharacteristics').mockResolvedValue(undefined);
    jest.spyOn(internals, 'subscribePersistentNotifications').mockImplementation(() => undefined);
    jest.spyOn(internals, 'performMutualAuthInit').mockResolvedValue({
      fingerprint: FP_A,
      identityPub: modulePub,
      sessionKey: new Uint8Array(32).fill(9),
      ephemeralAppPub: new Uint8Array(32),
      ephemeralModulePub: new Uint8Array(32),
    });
    // 모듈은 폰(device 키)을 기억하므로 어느 계정이 로그인해 있든 owner 라고 답한다.
    const verify = jest.spyOn(internals, 'performMutualAuthVerify').mockResolvedValue(0x00);
    jest.spyOn(internals, 'subscribeLiveness').mockResolvedValue(undefined);
    jest.spyOn(internals, 'startLivenessWatchdog').mockImplementation(() => undefined);
    const connected = {
      id: MY_MAC,
      discoverAllServicesAndCharacteristics: jest.fn(async () => undefined),
      cancelConnection: jest.fn(async () => undefined),
    };
    const advertised = {
      id: MY_MAC,
      rssi: -50,
      manufacturerData: advManufacturerData(MY_SERIAL),
      connect: jest.fn(async () => connected),
    };
    return { client, verify, advertised };
  }

  async function deliver(advertised: unknown): Promise<void> {
    await waitUntil(() => mockScanCallback !== null);
    mockScanCallback?.(null, advertised);
    await jest.advanceTimersByTimeAsync(1_200);
  }

  it('재로그인한 같은 계정 — 서버에 올라간 내 모듈이면 다시 앵커를 박는다', async () => {
    const { client, verify, advertised } = setup(PUB_MINE, PUB_MINE);
    const run = client.connect();
    await deliver(advertised);
    await run;

    expect(verify).toHaveBeenCalledTimes(1);
    expect(client.status()).toBe('ready');
    expect(mockStore.get('binu.module.identity_pub.trusted.v1')).toBe(bytesToHex(PUB_MINE));
  });

  it('같은 폰의 다른 계정 — 앞 계정의 모듈이 owner 라고 답해도 박지 않는다', async () => {
    const { client, verify, advertised } = setup(PUB_OTHER, PUB_MINE);
    const run = client.connect().catch((e: unknown) => e);
    await deliver(advertised);
    await waitUntil(() => mockScanCallback !== null);

    // 인증(device 서명)까지 가지 않고 건너뛴다.
    expect(verify).not.toHaveBeenCalled();
    expect(mockStore.has('binu.module.identity_pub.trusted.v1')).toBe(false);

    client.cancelSearch();
    await expect(run).resolves.toBeInstanceOf(SecretModuleRequestError);
  });

  it('서버에 이 계정의 모듈 기록이 없으면 앵커 없는 일반 재연결은 어떤 모듈도 받지 않는다', async () => {
    const { client, verify, advertised } = setup(null, PUB_MINE);
    const run = client.connect().catch((e: unknown) => e);
    await deliver(advertised);
    await waitUntil(() => mockScanCallback !== null);

    expect(verify).not.toHaveBeenCalled();
    client.cancelSearch();
    await expect(run).resolves.toBeInstanceOf(SecretModuleRequestError);
  });

  it('같은 계정 · 다른 폰에 등록된 내 모듈(stranger) — 재스캔하지 않고 not_owner 로 놓는다', async () => {
    // 안드로이드 재설치 · 새 폰 · 모듈을 넘겼는데 서버 기록이 남은 경우 (2026-11-15).
    // 예전에는 이 MAC 을 10초 건너뛰고 다시 스캔해 같은 모듈을 ~10초마다 다시 잡았다.
    const { client, verify, advertised } = setup(PUB_MINE, PUB_MINE);
    verify.mockResolvedValue(0x02);
    const run = client.connect().catch((e: unknown) => e);
    await deliver(advertised);
    const err = await run;

    expect(err).toBeInstanceOf(SecretModuleRequestError);
    expect((err as SecretModuleRequestError).kind).toBe('not_owner');
    expect(verify).toHaveBeenCalledTimes(1);
    // 남의 것으로 답한 모듈은 앵커로 박지 않는다 (§19.2b ④).
    expect(mockStore.has('binu.module.identity_pub.trusted.v1')).toBe(false);
    expect(mockStore.has('binu.module.fingerprint.v1')).toBe(false);
    expect(client.unauthorizedModuleSeen()).toBe(true);
  });
});

describe('iOS 대기 연결 · 아는 모듈은 스캔 없이 OS 가 기다린다', () => {
  const originalOs = Platform.OS;
  const KNOWN_DEVICE_KEY = 'binu.module.known_device.v1';

  beforeEach(() => {
    mockStore.clear();
    mockScanCallback = null;
    mockStopDeviceScan.mockClear();
    mockCancelDeviceConnection.mockClear();
    mockConnectToDevice.mockReset();
    jest.useFakeTimers();
    Object.defineProperty(Platform, 'OS', { value: 'ios', configurable: true });
    // 이 폰은 FP_A 모듈을 신뢰하고, 그 모듈의 iOS 장치 식별자를 안다.
    mockStore.set('binu.module.fingerprint.v1', bytesToHex(FP_A));
    mockStore.set(KNOWN_DEVICE_KEY, `${bytesToHex(FP_A)}|${MY_MAC}`);
  });

  afterEach(() => {
    Object.defineProperty(Platform, 'OS', { value: originalOs, configurable: true });
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  /** 인증까지 통과하는 클라이언트 — BLE 왕복은 내부 메서드를 바꿔 끼워 건너뛴다. */
  function readyClient() {
    const client = new RealSecretModuleClient('tester');
    const internals = client as unknown as {
      bindCharacteristics(): Promise<void>;
      subscribePersistentNotifications(): void;
      performMutualAuthInit(): Promise<unknown>;
      performMutualAuthVerify(): Promise<number>;
      subscribeLiveness(): Promise<void>;
      startLivenessWatchdog(): void;
    };
    jest.spyOn(internals, 'bindCharacteristics').mockResolvedValue(undefined);
    jest.spyOn(internals, 'subscribePersistentNotifications').mockImplementation(() => undefined);
    jest.spyOn(internals, 'performMutualAuthInit').mockResolvedValue({
      fingerprint: FP_A,
      identityPub: new Uint8Array(32).fill(7),
      sessionKey: new Uint8Array(32).fill(9),
      ephemeralAppPub: new Uint8Array(32),
      ephemeralModulePub: new Uint8Array(32),
    });
    jest.spyOn(internals, 'performMutualAuthVerify').mockResolvedValue(0x00);
    jest.spyOn(internals, 'subscribeLiveness').mockResolvedValue(undefined);
    jest.spyOn(internals, 'startLivenessWatchdog').mockImplementation(() => undefined);
    return client;
  }

  function connectedDevice(id: string) {
    return {
      id,
      discoverAllServicesAndCharacteristics: jest.fn(async () => undefined),
      cancelConnection: jest.fn(async () => undefined),
    };
  }

  it('스캔하지 않고 연결 요청을 걸어 두었다가, 모듈이 켜지는 순간 연결한다', async () => {
    const os: { attach: (d: unknown) => void } = { attach: () => undefined };
    mockConnectToDevice.mockImplementation(
      () =>
        new Promise((resolve) => {
          os.attach = resolve;
        }),
    );
    const client = readyClient();
    const run = client.connect();
    await waitUntil(() => mockConnectToDevice.mock.calls.length === 1);
    expect(mockConnectToDevice).toHaveBeenCalledWith(MY_MAC);

    // 자석을 붙이기 전 — 몇 분이 지나도 앱은 스캔을 켜지 않고, 요청도 끝나지 않는다.
    await jest.advanceTimersByTimeAsync(5 * 60_000);
    expect(mockScanCallback).toBeNull();
    expect(client.status()).toBe('connecting');

    // 자석을 붙여 모듈이 켜졌다 — OS 가 연결해 준다.
    os.attach(connectedDevice(MY_MAC));
    await run;
    expect(client.status()).toBe('ready');
    expect(mockScanCallback).toBeNull();
  });

  it('등록·인수 진입 등으로 취소하면 걸어 둔 요청을 거두고 connect() 를 끝낸다', async () => {
    mockConnectToDevice.mockImplementation(() => new Promise(() => undefined));
    const client = readyClient();
    const run = client.connect().catch((e: unknown) => e);
    await waitUntil(() => mockConnectToDevice.mock.calls.length === 1);

    client.cancelSearch();
    const err = await run;
    expect(err).toBeInstanceOf(SecretModuleRequestError);
    expect((err as SecretModuleRequestError).kind).toBe('timeout');
    expect(mockCancelDeviceConnection).toHaveBeenCalledWith(MY_MAC);
    expect(mockScanCallback).toBeNull();
  });

  it('OS 가 그 식별자를 모르면 예전처럼 스캔으로 찾는다', async () => {
    mockConnectToDevice.mockRejectedValue(new Error('Device not found'));
    const client = readyClient();
    const run = client.connect().catch((e: unknown) => e);
    await waitUntil(() => mockScanCallback !== null);

    client.cancelSearch();
    await jest.advanceTimersByTimeAsync(2_000);
    await expect(run).resolves.toBeInstanceOf(SecretModuleRequestError);
  });

  it('스캔으로 붙은 신뢰 모듈의 식별자를 앵커와 묶어 저장한다 (다음 재연결부터 대기 연결)', async () => {
    mockStore.delete(KNOWN_DEVICE_KEY);
    const client = readyClient();
    const advertised = {
      id: MY_MAC,
      rssi: -50,
      manufacturerData: advManufacturerData(MY_SERIAL),
      connect: jest.fn(async () => connectedDevice(MY_MAC)),
    };
    const run = client.connect();
    await waitUntil(() => mockScanCallback !== null);
    mockScanCallback?.(null, advertised);
    await jest.advanceTimersByTimeAsync(1_200);
    await run;

    expect(mockConnectToDevice).not.toHaveBeenCalled();
    await waitUntil(() => mockStore.has(KNOWN_DEVICE_KEY));
    expect(mockStore.get(KNOWN_DEVICE_KEY)).toBe(`${bytesToHex(FP_A)}|${MY_MAC}`);
  });

  it('iOS 대기 연결은 옵션 없이 식별자만 넘긴다', async () => {
    mockConnectToDevice.mockImplementation(() => new Promise(() => undefined));
    const client = readyClient();
    const run = client.connect().catch((e: unknown) => e);
    await waitUntil(() => mockConnectToDevice.mock.calls.length === 1);
    expect(mockConnectToDevice.mock.calls[0]).toEqual([MY_MAC]);
    client.cancelSearch();
    await run;
  });
});

describe('안드로이드 대기 연결 · autoConnect, 이번 블루투스 켜짐 동안 본 모듈만', () => {
  const originalOs = Platform.OS;
  const KNOWN_DEVICE_KEY = 'binu.module.known_device.v1';

  beforeEach(() => {
    mockStore.clear();
    mockScanCallback = null;
    mockStateListeners = [];
    mockStopDeviceScan.mockClear();
    mockCancelDeviceConnection.mockClear();
    mockConnectToDevice.mockReset();
    androidLinkCache.resetForTests();
    jest.useFakeTimers();
    Object.defineProperty(Platform, 'OS', { value: 'android', configurable: true });
    // 이 폰은 FP_A 모듈을 신뢰하고, 그 모듈의 MAC 을 안다.
    mockStore.set('binu.module.fingerprint.v1', bytesToHex(FP_A));
    mockStore.set(KNOWN_DEVICE_KEY, `${bytesToHex(FP_A)}|${MY_MAC}`);
  });

  afterEach(() => {
    Object.defineProperty(Platform, 'OS', { value: originalOs, configurable: true });
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  function readyClient() {
    const client = new RealSecretModuleClient('tester');
    const internals = client as unknown as {
      bindCharacteristics(): Promise<void>;
      subscribePersistentNotifications(): void;
      performMutualAuthInit(): Promise<unknown>;
      performMutualAuthVerify(): Promise<number>;
      subscribeLiveness(): Promise<void>;
      startLivenessWatchdog(): void;
    };
    jest.spyOn(internals, 'bindCharacteristics').mockResolvedValue(undefined);
    jest.spyOn(internals, 'subscribePersistentNotifications').mockImplementation(() => undefined);
    jest.spyOn(internals, 'performMutualAuthInit').mockResolvedValue({
      fingerprint: FP_A,
      identityPub: new Uint8Array(32).fill(7),
      sessionKey: new Uint8Array(32).fill(9),
      ephemeralAppPub: new Uint8Array(32),
      ephemeralModulePub: new Uint8Array(32),
    });
    jest.spyOn(internals, 'performMutualAuthVerify').mockResolvedValue(0x00);
    jest.spyOn(internals, 'subscribeLiveness').mockResolvedValue(undefined);
    jest.spyOn(internals, 'startLivenessWatchdog').mockImplementation(() => undefined);
    return client;
  }

  function connectedDevice(id: string) {
    return {
      id,
      discoverAllServicesAndCharacteristics: jest.fn(async () => undefined),
      cancelConnection: jest.fn(async () => undefined),
      requestConnectionPriority: jest.fn(async () => undefined),
    };
  }

  it('이번 켜짐 동안 본 적 없으면 스캔으로 찾고, 그다음 재연결부터 autoConnect 로 기다린다', async () => {
    // 첫 연결 — 블루투스 스택이 모듈의 주소 종류를 아직 모를 수 있다. 스캔한다.
    const first = readyClient();
    const firstRun = first.connect();
    await waitUntil(() => mockScanCallback !== null);
    expect(mockConnectToDevice).not.toHaveBeenCalled();
    mockScanCallback?.(null, {
      id: MY_MAC,
      rssi: -50,
      manufacturerData: advManufacturerData(MY_SERIAL),
      connect: jest.fn(async () => connectedDevice(MY_MAC)),
    });
    await jest.advanceTimersByTimeAsync(1_200);
    await firstRun;
    expect(first.status()).toBe('ready');
    expect(androidLinkCache.has(MY_MAC)).toBe(true);

    // 자석을 뗐다 다시 붙이는 재연결 — 스캔 없이 OS 가 기다린다.
    mockScanCallback = null;
    const os: { attach: (d: unknown) => void } = { attach: () => undefined };
    mockConnectToDevice.mockImplementation(
      () =>
        new Promise((resolve) => {
          os.attach = resolve;
        }),
    );
    const second = readyClient();
    const secondRun = second.connect();
    await waitUntil(() => mockConnectToDevice.mock.calls.length === 1);
    expect(mockConnectToDevice).toHaveBeenCalledWith(MY_MAC, { autoConnect: true });

    await jest.advanceTimersByTimeAsync(5 * 60_000);
    expect(mockScanCallback).toBeNull();
    expect(second.status()).toBe('connecting');

    os.attach(connectedDevice(MY_MAC));
    await secondRun;
    expect(second.status()).toBe('ready');
    expect(mockScanCallback).toBeNull();
  });

  it('취소하면 걸어 둔 autoConnect 요청을 거두고 connect() 를 끝낸다', async () => {
    androidLinkCache.note(MY_MAC);
    mockConnectToDevice.mockImplementation(() => new Promise(() => undefined));
    const client = readyClient();
    const run = client.connect().catch((e: unknown) => e);
    await waitUntil(() => mockConnectToDevice.mock.calls.length === 1);

    client.cancelSearch();
    const err = await run;
    expect((err as SecretModuleRequestError).kind).toBe('timeout');
    expect(mockCancelDeviceConnection).toHaveBeenCalledWith(MY_MAC);
    expect(mockScanCallback).toBeNull();
  });

  it('대기 연결이 실패하면 그 장치를 잊고 스캔으로 찾는다', async () => {
    androidLinkCache.note(MY_MAC);
    mockConnectToDevice.mockRejectedValue(new Error('GATT 133'));
    const client = readyClient();
    const run = client.connect().catch((e: unknown) => e);
    await waitUntil(() => mockScanCallback !== null);
    expect(androidLinkCache.has(MY_MAC)).toBe(false);

    client.cancelSearch();
    await jest.advanceTimersByTimeAsync(2_000);
    await expect(run).resolves.toBeInstanceOf(SecretModuleRequestError);
  });

  it('블루투스가 꺼지면 기록을 지워, 다시 켠 뒤 첫 연결은 스캔부터 한다', async () => {
    androidLinkCache.note(MY_MAC);
    mockConnectToDevice.mockImplementation(() => new Promise(() => undefined));
    const first = readyClient();
    const firstRun = first.connect().catch((e: unknown) => e);
    await waitUntil(() => mockConnectToDevice.mock.calls.length === 1);
    first.cancelSearch();
    await firstRun;

    // 사용자가 블루투스를 껐다 켰다 — 스택은 모듈의 주소 종류를 잊었다.
    for (const listener of mockStateListeners) listener('PoweredOff');
    expect(androidLinkCache.has(MY_MAC)).toBe(false);

    const second = readyClient();
    const secondRun = second.connect().catch((e: unknown) => e);
    await waitUntil(() => mockScanCallback !== null);
    expect(mockConnectToDevice).toHaveBeenCalledTimes(1);
    second.cancelSearch();
    await jest.advanceTimersByTimeAsync(2_000);
    await secondRun;
  });

  it('저장된 식별자가 없던 연결에서도 블루투스 꺼짐을 지켜본다 (등록 직후 껐다 켠 경우)', async () => {
    // 아직 대기 연결할 식별자가 없다 — 그래도 이번 스캔이 본 장치를 기록하므로 감시가 필요하다.
    mockStore.delete(KNOWN_DEVICE_KEY);
    const client = readyClient();
    const run = client.connect().catch((e: unknown) => e);
    await waitUntil(() => mockScanCallback !== null);
    mockScanCallback?.(null, failingDevice(MY_MAC));
    expect(androidLinkCache.has(MY_MAC)).toBe(true);
    client.cancelSearch();
    await jest.advanceTimersByTimeAsync(2_000);
    await run;

    for (const listener of mockStateListeners) listener('PoweredOff');
    expect(androidLinkCache.has(MY_MAC)).toBe(false);
  });

  it('준비 단계에서 온 취소면 대기 연결을 아예 걸지 않는다', async () => {
    androidLinkCache.note(MY_MAC);
    mockConnectToDevice.mockImplementation(() => new Promise(() => undefined));
    const client = readyClient();
    // connect() 는 첫 await(권한 확인) 전에 돌아온다 — 그 순간 취소한다.
    const run = client.connect().catch((e: unknown) => e);
    client.cancelSearch();
    const err = await run;

    expect((err as SecretModuleRequestError).kind).toBe('timeout');
    expect(mockConnectToDevice).not.toHaveBeenCalled();
  });

  it('네이티브에 늦게 들어간 요청도 거두고, 다음 연결은 그 회수가 끝난 뒤에 건다', async () => {
    androidLinkCache.note(MY_MAC);
    // ble-plx 는 네이티브에 넘기기 전에 isDeviceConnected 를 기다린다 — 50ms 뒤에야 요청이 선다.
    const events: string[] = [];
    let live: ((err: unknown) => void) | null = null;
    mockConnectToDevice.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          events.push('connect-call');
          setTimeout(() => {
            events.push('native-registered');
            live = reject;
          }, 50);
        }),
    );
    mockCancelDeviceConnection.mockImplementation(async () => {
      if (live === null) {
        events.push('cancel-missed'); // 아직 거둘 요청이 없다
        return;
      }
      events.push('withdrawn');
      const reject = live;
      live = null;
      reject(new Error('cancelled'));
    });

    const first = readyClient();
    const firstRun = first.connect().catch((e: unknown) => e);
    await waitUntil(() => mockConnectToDevice.mock.calls.length === 1);
    first.cancelSearch(); // 요청이 서기 전
    await firstRun;

    // 곧바로 다음 연결(예: 등록 흐름).
    const second = readyClient();
    const secondRun = second.connect().catch((e: unknown) => e);
    await jest.advanceTimersByTimeAsync(1_000);

    // 헛친 회수 → 늦게 선 요청 → 늦은 회수로 거둠 → 그 뒤에야 다음 요청.
    expect(events.slice(0, 5)).toEqual([
      'connect-call',
      'cancel-missed',
      'native-registered',
      'withdrawn',
      'connect-call',
    ]);

    second.cancelSearch();
    await jest.advanceTimersByTimeAsync(1_000);
    await secondRun;
  });

  it('등록·인수처럼 번호로 지목한 연결은 대기 연결을 걸지 않는다', async () => {
    androidLinkCache.note(MY_MAC);
    const client = readyClient();
    const run = client.connectForEnrollment(MY_SERIAL).catch((e: unknown) => e);
    await waitUntil(() => mockScanCallback !== null);
    expect(mockConnectToDevice).not.toHaveBeenCalled();
    client.cancelSearch();
    await jest.advanceTimersByTimeAsync(15_000);
    await run;
  });
});
