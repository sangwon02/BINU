/**
 * 재연결 스캔의 **모듈 번호 힌트** 를 검증한다.
 *
 * 일반 재연결은 1.2초 동안 광고를 모아 신호가 가장 센 모듈을 골랐다 — 광고만 보고는
 * 어느 것이 내 모듈인지 몰랐기 때문이다. 이제 신뢰하는 모듈의 번호를 기억해 두고, 그
 * 번호의 광고를 보면 창이 끝나기를 기다리지 않고 바로 고른다.
 *
 * 힌트는 순서만 정한다. 판정은 여전히 TOFU 가 하므로, 힌트가 없거나 맞는 광고가 없으면
 * 예전과 똑같이 창 끝까지 모아 가장 센 신호를 골라야 한다.
 */
let mockScanCallback: ((err: unknown, device: unknown) => void) | null = null;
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
    async state(): Promise<string> {
      return 'PoweredOn';
    }
  },
  ScanMode: { LowLatency: 2 },
  Device: class {},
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
import { RealSecretModuleClient } from '@/features/module/option-b/real-secret-module-client';
// eslint-disable-next-line import/first
import { serialTextToBytes } from '@/features/module/option-b/module-serial';
// eslint-disable-next-line import/first
import {
  getStoredSerialHint,
  serialHintForAnchor,
  setStoredSerialHint,
} from '@/features/module/option-b/module-serial-hint-store';
// eslint-disable-next-line import/first
import { toBase64 } from '@/crypto/encoding';
// eslint-disable-next-line import/first
import { bytesToHex } from '@noble/ciphers/utils.js';

/** `[company_lo][company_hi][serial 4B]` — 펌웨어 광고와 같은 형식. */
function advManufacturerData(serialText: string): string {
  const serial = serialTextToBytes(serialText);
  const raw = new Uint8Array(2 + serial.length);
  raw[0] = 0xff;
  raw[1] = 0xff;
  raw.set(serial, 2);
  return toBase64(raw);
}

const MY_MAC = 'CC:8B:CC:20:B8:08';
const MY_SERIAL = 'JXDCGI';
const OTHER_MAC = 'AA:BB:CC:DD:EE:FF';
const OTHER_SERIAL = 'AAAAAB';

type CollectView = {
  preferredSerial: Uint8Array | null;
  scanCandidates: { id: string }[];
  collectBestAdvertisement(windowMs: number): Promise<{ id: string } | null>;
};

function view(client: RealSecretModuleClient): CollectView {
  return client as unknown as CollectView;
}

describe('재연결 스캔 · 모듈 번호 힌트', () => {
  beforeEach(() => {
    mockScanCallback = null;
    mockStopDeviceScan.mockClear();
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('힌트 번호의 광고를 보면 창을 기다리지 않고 그 모듈을 고른다', async () => {
    const client = view(new RealSecretModuleClient('tester'));
    client.preferredSerial = serialTextToBytes(MY_SERIAL);

    let picked: { id: string } | null | undefined;
    void client.collectBestAdvertisement(1_200).then((d) => {
      picked = d;
    });
    // 스캔 예산 확인(await) 뒤에 스캔이 시작된다.
    await jest.advanceTimersByTimeAsync(0);

    // 남의 모듈이 더 강한 신호로 먼저 잡힌다.
    mockScanCallback?.(null, {
      id: OTHER_MAC,
      rssi: -40,
      manufacturerData: advManufacturerData(OTHER_SERIAL),
    });
    await jest.advanceTimersByTimeAsync(50);
    expect(picked).toBeUndefined();

    mockScanCallback?.(null, {
      id: MY_MAC,
      rssi: -70,
      manufacturerData: advManufacturerData(MY_SERIAL),
    });
    await jest.advanceTimersByTimeAsync(0);

    expect(picked?.id).toBe(MY_MAC);
    expect(mockStopDeviceScan).toHaveBeenCalled();
    // 먼저 본 남의 모듈은 버리지 않고 재시도용으로 남긴다.
    expect(client.scanCandidates.map((d) => d.id)).toEqual([OTHER_MAC]);
  });

  it('힌트와 맞는 광고가 없으면 예전처럼 창 끝까지 모아 가장 센 신호를 고른다', async () => {
    const client = view(new RealSecretModuleClient('tester'));
    client.preferredSerial = serialTextToBytes(MY_SERIAL);

    let picked: { id: string } | null | undefined;
    void client.collectBestAdvertisement(1_200).then((d) => {
      picked = d;
    });
    await jest.advanceTimersByTimeAsync(0);

    mockScanCallback?.(null, {
      id: OTHER_MAC,
      rssi: -40,
      manufacturerData: advManufacturerData(OTHER_SERIAL),
    });
    // 번호 계산에 실패한 모듈(번호 0)은 힌트와 맞지 않는다.
    mockScanCallback?.(null, { id: MY_MAC, rssi: -70, manufacturerData: null });

    await jest.advanceTimersByTimeAsync(1_100);
    expect(picked).toBeUndefined();

    await jest.advanceTimersByTimeAsync(100);
    expect(picked?.id).toBe(OTHER_MAC);
  });

  it('힌트가 없으면 내 번호가 보여도 창 끝까지 기다린다 (기존 동작)', async () => {
    const client = view(new RealSecretModuleClient('tester'));

    let picked: { id: string } | null | undefined;
    void client.collectBestAdvertisement(1_200).then((d) => {
      picked = d;
    });
    await jest.advanceTimersByTimeAsync(0);

    mockScanCallback?.(null, {
      id: MY_MAC,
      rssi: -70,
      manufacturerData: advManufacturerData(MY_SERIAL),
    });
    await jest.advanceTimersByTimeAsync(1_100);
    expect(picked).toBeUndefined();

    await jest.advanceTimersByTimeAsync(100);
    expect(picked?.id).toBe(MY_MAC);
  });
});

describe('모듈 번호 힌트 저장소', () => {
  const FP_A = new Uint8Array(16).fill(0xa1);
  const FP_B = new Uint8Array(16).fill(0xb2);

  beforeEach(() => {
    mockStore.clear();
  });

  it('저장한 앵커에 대해서만 번호를 돌려준다', async () => {
    const serial = serialTextToBytes(MY_SERIAL);
    await setStoredSerialHint(FP_A, serial);

    const hint = await getStoredSerialHint();
    expect(serialHintForAnchor(hint, FP_A)).toEqual(serial);
    // 앵커가 바뀌었으면(모듈 교체·인수) 옛 번호를 우선하지 않는다.
    expect(serialHintForAnchor(hint, FP_B)).toBeNull();
    // 앵커가 없으면(첫 페어링 전·초기화 후) 힌트도 없다.
    expect(serialHintForAnchor(hint, null)).toBeNull();
  });

  it('손상된 값은 지우고 null 을 돌린다', async () => {
    mockStore.set('binu.module.serial_hint.v1', 'not-a-valid-hint');
    await expect(getStoredSerialHint()).resolves.toBeNull();
    expect(mockStore.has('binu.module.serial_hint.v1')).toBe(false);
  });

  it('길이가 틀린 값은 저장하지 않는다', async () => {
    await setStoredSerialHint(FP_A, new Uint8Array(3));
    expect(mockStore.size).toBe(0);
  });
});

describe('번호 힌트 · 위조 광고 방어', () => {
  const FP_A = new Uint8Array(16).fill(0xa1);

  beforeEach(() => {
    mockStore.clear();
    mockScanCallback = null;
    mockStopDeviceScan.mockClear();
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  /** 조건이 맞을 때까지 가짜 시간을 조금씩 흘린다 (비동기 단계 사이의 마이크로태스크 포함). */
  async function waitUntil(cond: () => boolean, maxMs = 2_000): Promise<void> {
    for (let t = 0; t < maxMs && !cond(); t += 1) {
      await jest.advanceTimersByTimeAsync(1);
    }
    expect(cond()).toBe(true);
  }

  /** 연결이 항상 실패하는 광고 장치. */
  function failingDevice(id: string, rssi: number) {
    return {
      id,
      rssi,
      manufacturerData: advManufacturerData(MY_SERIAL),
      connect: jest.fn(async () => {
        throw new Error('connect failed');
      }),
    };
  }

  it('힌트로 고른 후보가 실패하면 남은 시도는 창 끝까지 모아 가장 센 신호를 고른다', async () => {
    // 이 폰은 FP_A 모듈을 신뢰하고, 그 모듈의 번호를 힌트로 갖고 있다.
    mockStore.set('binu.module.fingerprint.v1', bytesToHex(FP_A));
    await setStoredSerialHint(FP_A, serialTextToBytes(MY_SERIAL));

    // 번호는 위조할 수 있다 — 공격 장치가 ID 를 바꿔 가며 내 번호를 약한 신호로 광고한다.
    const spoof1 = failingDevice('SP:00:00:00:00:01', -80);
    const spoof2 = failingDevice('SP:00:00:00:00:02', -80);
    const trusted = failingDevice(MY_MAC, -50);

    const client = new RealSecretModuleClient('tester');
    const run = client.connect().catch((e: unknown) => e);

    // 첫 시도 — 힌트 번호의 광고를 보자마자 고른다.
    await waitUntil(() => mockScanCallback !== null);
    mockScanCallback?.(null, spoof1);
    await waitUntil(() => spoof1.connect.mock.calls.length === 1);

    // 두 번째 시도 — 힌트를 끄고 예전처럼 창 끝까지 모은다.
    await waitUntil(() => mockScanCallback !== null);
    mockScanCallback?.(null, spoof2);
    mockScanCallback?.(null, trusted);
    await jest.advanceTimersByTimeAsync(100);
    expect(spoof2.connect).not.toHaveBeenCalled();
    expect(trusted.connect).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(1_200);
    expect(trusted.connect).toHaveBeenCalledTimes(1);
    // 신호가 더 센 진짜 모듈을 먼저 시도한다. 위조 장치는 재시도용 후보로 남았다가
    // 진짜 모듈이 실패한 뒤에야 시도된다 (이 테스트에서는 모두 실패하도록 만들었다).
    const trustedOrder = trusted.connect.mock.invocationCallOrder[0];
    const spoof2Order = spoof2.connect.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY;
    expect(trustedOrder).toBeLessThan(spoof2Order);

    // 남은 시도를 소진시켜 connect() 를 끝낸다 (모두 실패하도록 만든 장치들이다).
    await jest.advanceTimersByTimeAsync(30_000);
    await expect(run).resolves.toBeInstanceOf(Error);
  });
});
