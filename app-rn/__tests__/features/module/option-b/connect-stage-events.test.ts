/**
 * 일반 재연결 `connect()` 가 연결 시트에 알리는 단계(`onConnectStage`).
 *
 *  - `linking` 은 신뢰 모듈로 보이는 후보(iOS 저장 장치 · 번호 힌트 일치)를 잡았을 때만 —
 *    근처 남의 모듈을 잡을 때마다 시트가 뜨면 2026-08-31 회귀다
 *  - `verifying` 은 앵커 대조를 통과한 뒤에만, 인증 확인(0x11) 바로 앞에서
 *  - 등록 · 기기 인수 흐름은 아무것도 알리지 않는다 (그 화면이 자기 진행을 보여 준다)
 *  - 리스너가 던져도 연결은 계속된다
 */
let mockScanCallback: ((err: unknown, device: unknown) => void) | null = null;
const mockConnectToDevice = jest.fn(async (_id: string): Promise<unknown> => {
  throw new Error('connectToDevice not set up');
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
      mockScanCallback = null;
    }
    cancelDeviceConnection(_id: string): Promise<void> {
      return Promise.resolve();
    }
    connectToDevice(id: string): Promise<unknown> {
      return mockConnectToDevice(id);
    }
    onStateChange(): { remove(): void } {
      return { remove() {} };
    }
    async state(): Promise<string> {
      return 'PoweredOn';
    }
  },
  ScanMode: { LowLatency: 2 },
  ConnectionPriority: { Balanced: 0, High: 1, LowPower: 2 },
  Device: class {},
}));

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
import { bytesToHex } from '@noble/ciphers/utils.js';
// eslint-disable-next-line import/first
import { toBase64 } from '@/crypto/encoding';
// eslint-disable-next-line import/first
import { serialTextToBytes } from '@/features/module/option-b/module-serial';
// eslint-disable-next-line import/first
import { setStoredSerialHint } from '@/features/module/option-b/module-serial-hint-store';
// eslint-disable-next-line import/first
import { RealSecretModuleClient } from '@/features/module/option-b/real-secret-module-client';
// eslint-disable-next-line import/first
import { androidLinkCache } from '@/features/module/option-b/android-link-cache';
// eslint-disable-next-line import/first
import type { ConnectStage } from '@/features/module/option-b/types';

const MY_MAC = 'CC:8B:CC:20:B8:08';
const MY_SERIAL = 'JXDCGI';
const OTHER_SERIAL = 'QWERTY';
const FP_A = new Uint8Array(16).fill(0xa1);
const FP_B = new Uint8Array(16).fill(0xb2);
const KNOWN_DEVICE_KEY = 'binu.module.known_device.v1';

function advManufacturerData(serialText: string): string {
  const serial = serialTextToBytes(serialText);
  const raw = new Uint8Array(2 + serial.length);
  raw[0] = 0xff;
  raw[1] = 0xff;
  raw.set(serial, 2);
  return toBase64(raw);
}

async function waitUntil(cond: () => boolean, maxMs = 2_000): Promise<void> {
  for (let t = 0; t < maxMs && !cond(); t += 1) {
    await jest.advanceTimersByTimeAsync(1);
  }
  expect(cond()).toBe(true);
}

function connectedDevice(id: string) {
  return {
    id,
    discoverAllServicesAndCharacteristics: jest.fn(async () => undefined),
    requestConnectionPriority: jest.fn(async () => undefined),
    cancelConnection: jest.fn(async () => undefined),
  };
}

function advertisedDevice(serialText: string, id = MY_MAC) {
  const connected = connectedDevice(id);
  return {
    id,
    rssi: -50,
    manufacturerData: advManufacturerData(serialText),
    connect: jest.fn(async () => connected),
  };
}

/**
 * 인증까지 통과하는 클라이언트 — BLE 왕복은 내부 메서드를 바꿔 끼워 건너뛴다. 단계 신호와
 * 인증 확인(0x11)이 일어난 순서를 `events` 에 함께 적는다.
 */
function trackedClient(moduleFingerprint: Uint8Array = FP_A) {
  const events: string[] = [];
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
  jest.spyOn(internals, 'performMutualAuthInit').mockImplementation(async () => {
    events.push('auth-init');
    return {
      fingerprint: moduleFingerprint,
      identityPub: new Uint8Array(32).fill(7),
      sessionKey: new Uint8Array(32).fill(9),
      ephemeralAppPub: new Uint8Array(32),
      ephemeralModulePub: new Uint8Array(32),
    };
  });
  jest.spyOn(internals, 'performMutualAuthVerify').mockImplementation(async () => {
    events.push('auth-verify');
    return 0x00; // owner
  });
  jest.spyOn(internals, 'subscribeLiveness').mockResolvedValue(undefined);
  jest.spyOn(internals, 'startLivenessWatchdog').mockImplementation(() => undefined);
  client.onConnectStage((stage: ConnectStage) => events.push(stage));
  return { client, events };
}

const originalOs = Platform.OS;

beforeEach(() => {
  mockStore.clear();
  mockScanCallback = null;
  mockConnectToDevice.mockReset();
  androidLinkCache.resetForTests();
  jest.useFakeTimers();
  // 이 폰은 FP_A 모듈을 신뢰한다.
  mockStore.set('binu.module.fingerprint.v1', bytesToHex(FP_A));
});

afterEach(() => {
  Object.defineProperty(Platform, 'OS', { value: originalOs, configurable: true });
  jest.restoreAllMocks();
  jest.useRealTimers();
});

describe('connect() 단계 신호', () => {
  it('iOS 대기 연결 — 기다리는 동안은 조용하다가, OS 가 붙여 주면 linking → verifying', async () => {
    Object.defineProperty(Platform, 'OS', { value: 'ios', configurable: true });
    mockStore.set(KNOWN_DEVICE_KEY, `${bytesToHex(FP_A)}|${MY_MAC}`);
    const os: { attach: (d: unknown) => void } = { attach: () => undefined };
    mockConnectToDevice.mockImplementation(
      () =>
        new Promise((resolve) => {
          os.attach = resolve;
        }),
    );
    const { client, events } = trackedClient();
    const run = client.connect();
    await waitUntil(() => mockConnectToDevice.mock.calls.length === 1);

    // 자석을 붙이기 전 — 아무리 기다려도 시트를 띄울 신호는 없다.
    await jest.advanceTimersByTimeAsync(60_000);
    expect(events).toEqual([]);

    os.attach(connectedDevice(MY_MAC));
    await run;
    expect(client.status()).toBe('ready');
    expect(events).toEqual(['linking', 'auth-init', 'verifying', 'auth-verify']);
  });

  it('안드로이드 대기 연결(이번 켜짐 동안 본 모듈) — 기다리는 동안은 조용하다가 linking → verifying', async () => {
    Object.defineProperty(Platform, 'OS', { value: 'android', configurable: true });
    mockStore.set(KNOWN_DEVICE_KEY, `${bytesToHex(FP_A)}|${MY_MAC}`);
    androidLinkCache.note(MY_MAC);
    const os: { attach: (d: unknown) => void } = { attach: () => undefined };
    mockConnectToDevice.mockImplementation(
      () =>
        new Promise((resolve) => {
          os.attach = resolve;
        }),
    );
    const { client, events } = trackedClient();
    const run = client.connect();
    await waitUntil(() => mockConnectToDevice.mock.calls.length === 1);

    await jest.advanceTimersByTimeAsync(60_000);
    expect(events).toEqual([]);
    expect(mockScanCallback).toBeNull();

    os.attach(connectedDevice(MY_MAC));
    await run;
    expect(client.status()).toBe('ready');
    expect(events).toEqual(['linking', 'auth-init', 'verifying', 'auth-verify']);
  });

  it('신뢰 모듈의 번호를 광고한 장치 — linking → verifying', async () => {
    Object.defineProperty(Platform, 'OS', { value: 'android', configurable: true });
    await setStoredSerialHint(FP_A, serialTextToBytes(MY_SERIAL));
    const { client, events } = trackedClient();
    const run = client.connect();
    await waitUntil(() => mockScanCallback !== null);
    mockScanCallback?.(null, advertisedDevice(MY_SERIAL));
    await jest.advanceTimersByTimeAsync(1_200);
    await run;

    expect(client.status()).toBe('ready');
    expect(events).toEqual(['linking', 'auth-init', 'verifying', 'auth-verify']);
  });

  it('번호 힌트가 없으면 linking 없이, 앵커 대조를 통과한 뒤 verifying 만 알린다', async () => {
    Object.defineProperty(Platform, 'OS', { value: 'android', configurable: true });
    const { client, events } = trackedClient();
    const run = client.connect();
    await waitUntil(() => mockScanCallback !== null);
    mockScanCallback?.(null, advertisedDevice(OTHER_SERIAL));
    await jest.advanceTimersByTimeAsync(1_200);
    await run;

    expect(events).toEqual(['auth-init', 'verifying', 'auth-verify']);
  });

  it('내 번호를 광고해도 앵커와 다른 모듈이면 verifying 까지 가지 않는다', async () => {
    Object.defineProperty(Platform, 'OS', { value: 'android', configurable: true });
    await setStoredSerialHint(FP_A, serialTextToBytes(MY_SERIAL));
    const { client, events } = trackedClient(FP_B);
    const run = client.connect().catch((e: unknown) => e);
    await waitUntil(() => mockScanCallback !== null);
    mockScanCallback?.(null, advertisedDevice(MY_SERIAL));
    await waitUntil(() => events.includes('auth-init'));

    client.cancelSearch();
    await run;
    expect(events).not.toContain('verifying');
    expect(events).not.toContain('auth-verify');
  });

  it('등록 흐름(번호로 지목한 연결)은 아무것도 알리지 않는다', async () => {
    Object.defineProperty(Platform, 'OS', { value: 'android', configurable: true });
    const { client, events } = trackedClient();
    const run = client.connectForEnrollment(MY_SERIAL);
    await waitUntil(() => mockScanCallback !== null);
    mockScanCallback?.(null, advertisedDevice(MY_SERIAL));
    await jest.advanceTimersByTimeAsync(1_200);
    await run;

    expect(events).toEqual(['auth-init', 'auth-verify']);
  });

  it('이미 붙어 있으면 다시 부른 connect() 는 조용하다', async () => {
    Object.defineProperty(Platform, 'OS', { value: 'android', configurable: true });
    await setStoredSerialHint(FP_A, serialTextToBytes(MY_SERIAL));
    const { client, events } = trackedClient();
    const run = client.connect();
    await waitUntil(() => mockScanCallback !== null);
    mockScanCallback?.(null, advertisedDevice(MY_SERIAL));
    await jest.advanceTimersByTimeAsync(1_200);
    await run;
    events.length = 0;

    await client.connect();
    expect(events).toEqual([]);
  });

  it('리스너가 던져도 연결은 끝까지 가고, 다른 리스너는 계속 받는다', async () => {
    Object.defineProperty(Platform, 'OS', { value: 'android', configurable: true });
    await setStoredSerialHint(FP_A, serialTextToBytes(MY_SERIAL));
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { client, events } = trackedClient();
    client.onConnectStage(() => {
      throw new Error('ui exploded');
    });
    const later: ConnectStage[] = [];
    client.onConnectStage((stage) => later.push(stage));

    const run = client.connect();
    await waitUntil(() => mockScanCallback !== null);
    mockScanCallback?.(null, advertisedDevice(MY_SERIAL));
    await jest.advanceTimersByTimeAsync(1_200);
    await run;

    expect(client.status()).toBe('ready');
    expect(events).toContain('verifying');
    expect(later).toEqual(['linking', 'verifying']);
  });
});
