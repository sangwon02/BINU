/**
 * 등록 스캔 창이 **반드시 닫히는지** 검증한다.
 *
 * 번호를 지목한 등록 스캔은 첫 일치 광고를 본 뒤 짧은 확인 창(`ENROLL_CONFIRM_MS`)만
 * 더 듣고 끝나야 한다. 그런데 그 창을 거는 함수가 일치 광고마다 불리면서, 같은 모듈이
 * 계속 잡히는 동안 **타이머를 취소하고 다시 걸기**를 반복했다. 모듈은 30~60ms 마다
 * 광고하므로 800ms 가 지나기 전에 항상 다음 광고가 오고, 결국 창이 영영 닫히지
 * 않았다 — 첫 광고에서 원래의 6초 안전망까지 지워져 빠져나갈 구멍도 없었다.
 *
 * 실기기에서 `Start Scan with callback` 뒤 `Stop Scan` 이 5분 넘게 찍히지 않았고,
 * 등록 화면은 "모듈을 찾는 중…" 에서 멈춰 있었다 (2026-09-27).
 * **모듈이 가까이서 잘 광고할수록 확실하게 멈추는** 반대 동작이었다.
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
  },
  ScanMode: { LowLatency: 2 },
  Device: class {},
}));

// eslint-disable-next-line import/first -- jest.mock 팩토리가 위에 와야 ble-plx 가 mock 으로 로드된다
import { RealSecretModuleClient } from '@/features/module/option-b/real-secret-module-client';
// eslint-disable-next-line import/first
import { serialTextToBytes } from '@/features/module/option-b/module-serial';
// eslint-disable-next-line import/first
import { toBase64 } from '@/crypto/encoding';

/** `[company_lo][company_hi][serial 4B]` — 펌웨어 광고와 같은 형식. */
function advManufacturerData(serialText: string): string {
  const serial = serialTextToBytes(serialText);
  const raw = new Uint8Array(2 + serial.length);
  raw[0] = 0xff;
  raw[1] = 0xff;
  raw.set(serial, 2);
  return toBase64(raw);
}

const MODULE_MAC = 'CC:8B:CC:20:B8:08';
const SERIAL = 'JXDCGI';

describe('등록 스캔 창', () => {
  beforeEach(() => {
    mockScanCallback = null;
    mockStopDeviceScan.mockClear();
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  /** 모듈처럼 `intervalMs` 마다 같은 광고를 계속 흘려보낸다. */
  async function advertiseFor(totalMs: number, intervalMs: number): Promise<void> {
    const mfg = advManufacturerData(SERIAL);
    for (let elapsed = 0; elapsed < totalMs; elapsed += intervalMs) {
      mockScanCallback?.(null, { id: MODULE_MAC, rssi: -50, manufacturerData: mfg });
      await jest.advanceTimersByTimeAsync(intervalMs);
    }
  }

  it('모듈이 30ms 마다 계속 광고해도 창이 닫힌다', async () => {
    const client = new RealSecretModuleClient('tester');
    // 번호 지목 등록 경로로 들어간다 (private 필드 — 이 경로를 타야 확인 창이 걸린다).
    (client as unknown as { enrollmentSerial: Uint8Array }).enrollmentSerial =
      serialTextToBytes(SERIAL);

    const collect = (
      client as unknown as {
        collectBestAdvertisement(windowMs: number): Promise<{ id: string } | null>;
      }
    ).collectBestAdvertisement(6_000);

    // 확인 창(800ms)보다 촘촘하게, 창 전체(6초)보다 길게 광고한다.
    await advertiseFor(3_000, 30);

    const best = await collect;

    expect(mockStopDeviceScan).toHaveBeenCalled();
    expect(best).not.toBeNull();
    expect(best?.id).toBe(MODULE_MAC);
  });

  it('번호가 다른 모듈만 보이면 창이 열린 채로 남지 않는다', async () => {
    const client = new RealSecretModuleClient('tester');
    (client as unknown as { enrollmentSerial: Uint8Array }).enrollmentSerial =
      serialTextToBytes(SERIAL);

    const collect = (
      client as unknown as {
        collectBestAdvertisement(windowMs: number): Promise<{ id: string } | null>;
      }
    ).collectBestAdvertisement(6_000);

    const otherMfg = advManufacturerData('AAAAAB');
    for (let elapsed = 0; elapsed < 7_000; elapsed += 30) {
      mockScanCallback?.(null, { id: 'AA:BB:CC:DD:EE:FF', rssi: -50, manufacturerData: otherMfg });
      await jest.advanceTimersByTimeAsync(30);
    }

    await expect(collect).resolves.toBeNull();
    expect(mockStopDeviceScan).toHaveBeenCalled();
  });
});
