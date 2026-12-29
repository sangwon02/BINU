/**
 * 안드로이드 BLE 스캔 쿼터(30초에 5회)를 앱이 스스로 지키는지 검증한다.
 *
 * 이 로직이 없을 때 실기기에서 "모듈을 계속 탐색 중" 이 풀리지 않았다 — 초과한
 * 스캔은 에러 없이 버려지므로, 앱은 광고가 없는 것으로 오인하고 재시도를 반복하며
 * 예산을 더 태웠다 (2026-09-27).
 */
jest.mock('react-native', () => ({ Platform: { OS: 'android' } }));

import { BLE_SCAN_BUDGET, bleScanBudget } from '@/features/module/ble/ble-scan-budget';

describe('bleScanBudget', () => {
  beforeEach(() => {
    bleScanBudget.reset();
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('창 안에서 허용 횟수까지는 기다리지 않는다', async () => {
    for (let i = 0; i < BLE_SCAN_BUDGET.MAX_STARTS; i += 1) {
      await expect(bleScanBudget.acquire()).resolves.toBe(0);
    }
    const snap = bleScanBudget.snapshot();
    expect(snap.used).toBe(BLE_SCAN_BUDGET.MAX_STARTS);
    expect(snap.waitMs).toBeGreaterThan(0);
  });

  it('예산을 넘기면 스캔을 쏘지 않고 창이 지날 때까지 기다린다', async () => {
    for (let i = 0; i < BLE_SCAN_BUDGET.MAX_STARTS; i += 1) await bleScanBudget.acquire();

    const pending = bleScanBudget.acquire();
    let settled = false;
    void pending.then(() => {
      settled = true;
    });

    // 창이 지나기 전에는 통과시키지 않는다 — 여기서 통과하면 안드로이드가
    // 그 스캔을 조용히 버려 "광고 없음" 으로 오인하게 된다.
    await jest.advanceTimersByTimeAsync(BLE_SCAN_BUDGET.WINDOW_MS - 1_000);
    expect(settled).toBe(false);

    await jest.advanceTimersByTimeAsync(2_000);
    await expect(pending).resolves.toBeGreaterThan(0);
  });

  it('블루투스를 껐다 켜면(reset) 다시 즉시 통과한다', async () => {
    for (let i = 0; i < BLE_SCAN_BUDGET.MAX_STARTS; i += 1) await bleScanBudget.acquire();
    expect(bleScanBudget.snapshot().waitMs).toBeGreaterThan(0);

    bleScanBudget.reset();

    expect(bleScanBudget.snapshot().used).toBe(0);
    await expect(bleScanBudget.acquire()).resolves.toBe(0);
  });

  it('창이 굴러가면 오래된 기록이 빠져 슬롯이 생긴다', async () => {
    for (let i = 0; i < BLE_SCAN_BUDGET.MAX_STARTS; i += 1) await bleScanBudget.acquire();

    await jest.advanceTimersByTimeAsync(BLE_SCAN_BUDGET.WINDOW_MS + 1_000);

    expect(bleScanBudget.snapshot().used).toBe(0);
    await expect(bleScanBudget.acquire()).resolves.toBe(0);
  });

  it('기다리는 중 취소되면 슬롯을 쓰지 않고 곧바로 빠진다 (acquireUnless)', async () => {
    for (let i = 0; i < BLE_SCAN_BUDGET.MAX_STARTS; i += 1) await bleScanBudget.acquire();

    let cancelled = false;
    let result: number | null | undefined;
    void bleScanBudget
      .acquireUnless(() => cancelled)
      .then((r) => {
        result = r;
      });

    await jest.advanceTimersByTimeAsync(1_000);
    expect(result).toBeUndefined();

    // 등록 화면 진입 등으로 연결을 취소한다 — 창(30초)이 끝날 때까지 기다리지 않는다.
    cancelled = true;
    await jest.advanceTimersByTimeAsync(300);
    expect(result).toBeNull();
    // 슬롯을 잡지 않았다.
    expect(bleScanBudget.snapshot().used).toBe(BLE_SCAN_BUDGET.MAX_STARTS);
  });

  it('처음부터 취소돼 있으면 슬롯을 쓰지 않는다', async () => {
    await expect(bleScanBudget.acquireUnless(() => true)).resolves.toBeNull();
    expect(bleScanBudget.snapshot().used).toBe(0);
  });
});
