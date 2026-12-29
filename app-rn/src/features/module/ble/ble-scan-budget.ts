import { Platform } from 'react-native';

/**
 * 안드로이드 BLE 스캔 **횟수 예산**을 앱 스스로 지키게 한다.
 *
 * ⚠️ 안드로이드(N 이상)는 앱당 `startScan()` 을 **30초에 5회**로 막는다. 초과하면
 * 예외도, 에러 콜백도, 빈 결과도 주지 않는다 — 그냥 **콜백이 영영 안 온다.**
 * 앱에서는 "광고가 안 잡힌다" 와 구분할 방법이 없다(logcat 에만
 * `App 'com.klstudio.binu' is scanning too frequently` 가 찍힌다).
 *
 * 그래서 이 한도를 넘기면 증상이 "연결이 한 번 실패한다" 가 아니라 **"그 뒤로 계속
 * 못 찾는다"** 가 된다. 실제로 그랬다 (2026-09-27):
 *
 *   use-secret-module-bootstrap 이 phase='error' 를 **1.5초마다** idle 로 되돌림
 *     └ 되돌 때마다 connect() → TOFU 재시도마다 스캔을 새로 시작 (세션당 최대 10회)
 *   → 30초에 스캔 수십 회 → 예산 영구 초과 → 스캔 결과 0
 *   → 계속 error → 1.5초 뒤 또 시도 → 스스로 빠져나올 수 없음
 *
 * 모듈은 30~60ms 마다 정상 광고 중이었고(PC 스캔으로 15초에 105회 확인), 펌웨어에도
 * 앱 스캔 설정에도 문제가 없었다. 순수하게 **스캔을 너무 자주 시작한 것**이 원인이다.
 *
 * 이 모듈은 슬롯이 없으면 스캔을 쏘지 않고 **기다린다.** 조용한 영구 실패가 예측
 * 가능한 지연으로 바뀐다 — 최악이라도 창 하나(30초) 안에는 반드시 스캔이 나간다.
 *
 * iOS 에는 이런 쿼터가 없어 그냥 통과시킨다.
 */

/** 안드로이드가 세는 창. */
const WINDOW_MS = 30_000;

/** 창 안에서 허용되는 `startScan` 횟수. */
const MAX_STARTS = 5;

/**
 * 창 경계에서 한 칸 비켜 기다린다.
 *
 * 안드로이드의 창 시작점과 우리 타임스탬프는 몇 십 ms 어긋날 수 있다. 경계에
 * 딱 맞춰 쏘면 우리는 5회째라고 믿는데 안드로이드는 6회째로 세어 조용히 버린다 —
 * 그러면 이 모듈이 있으나 마나다. 여유를 두고 확실히 다음 창에서 쏜다.
 */
const BOUNDARY_MARGIN_MS = 300;

const isAndroid = Platform.OS === 'android';

/** 예산 대기 중 취소 여부를 확인하는 간격 ({@link BleScanBudget.acquireUnless}). */
const ABORT_POLL_MS = 250;

class BleScanBudget {
  /** 최근 `startScan` 시각들 (오래된 것부터). 창 밖으로 나간 값은 버린다. */
  private starts: number[] = [];

  /**
   * `acquire()` 직렬화용 꼬리.
   *
   * 두 곳(자동 연결 루프 · 등록 화면)이 동시에 들어오면, 둘 다 "슬롯이 있다" 를
   * 보고 같이 통과해 버린다. 순서를 세워 한 번에 하나만 판정하게 한다.
   */
  private tail: Promise<void> = Promise.resolve();

  /** 창 밖으로 나간 기록을 버린다. */
  private prune(now: number): void {
    const cutoff = now - WINDOW_MS;
    while (this.starts.length > 0 && this.starts[0] <= cutoff) this.starts.shift();
  }

  /**
   * 스캔 슬롯 하나를 확보한다. 필요하면 **기다린 뒤** 반환한다.
   *
   * @returns 실제로 기다린 밀리초 (0 이면 즉시 통과)
   */
  async acquire(): Promise<number> {
    return (await this.acquireUnless(() => false)) ?? 0;
  }

  /**
   * {@link acquire} 와 같지만, 기다리는 도중 `shouldAbort()` 가 참이 되면 **슬롯을 잡지
   * 않고** null 을 돌려준다.
   *
   * 모듈 연결을 취소했는데(등록·인수 화면 진입) 예산 대기가 끝날 때까지 — 최대 30초 —
   * 그 흐름이 멈춰 있으면 안 된다. 대기는 `ABORT_POLL_MS` 단위로 쪼개 확인한다.
   */
  async acquireUnless(shouldAbort: () => boolean): Promise<number | null> {
    if (!isAndroid) return shouldAbort() ? null : 0;

    let release!: () => void;
    const previous = this.tail;
    this.tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;

    try {
      let waited = 0;
      for (;;) {
        if (shouldAbort()) return null;
        const now = Date.now();
        this.prune(now);
        if (this.starts.length < MAX_STARTS) {
          this.starts.push(now);
          return waited;
        }
        // 가장 오래된 기록이 창 밖으로 나가면 한 칸이 빈다.
        const sleepMs = this.starts[0] + WINDOW_MS - now + BOUNDARY_MARGIN_MS;
        if (waited === 0) {
          console.warn(
            `[ble-scan-budget] 스캔 예산 소진 (${MAX_STARTS}회/${WINDOW_MS / 1000}초) · ` +
              `${sleepMs}ms 대기 후 스캔`,
          );
        }
        const chunk = Math.min(sleepMs, ABORT_POLL_MS);
        await new Promise<void>((resolve) => setTimeout(resolve, chunk));
        waited += chunk;
      }
    } finally {
      release();
    }
  }

  /** 지금 몇 칸 썼는지 · 다음 슬롯까지 몇 ms 인지 (로그·화면용). */
  snapshot(): { used: number; max: number; waitMs: number } {
    if (!isAndroid) return { used: 0, max: MAX_STARTS, waitMs: 0 };
    const now = Date.now();
    this.prune(now);
    const used = this.starts.length;
    const waitMs =
      used < MAX_STARTS ? 0 : Math.max(0, this.starts[0] + WINDOW_MS - now + BOUNDARY_MARGIN_MS);
    return { used, max: MAX_STARTS, waitMs };
  }

  /**
   * 기록을 비운다.
   *
   * 사용자가 블루투스를 껐다 켜면 안드로이드 쪽 카운터도 리셋되므로, 우리 기록만
   * 남겨 두면 쓸 수 있는 슬롯을 놀리게 된다. 어댑터가 다시 켜졌을 때 호출한다.
   */
  reset(): void {
    this.starts.length = 0;
  }
}

export const bleScanBudget = new BleScanBudget();

/** 테스트·화면에서 쓰는 상수 공개. */
export const BLE_SCAN_BUDGET = { WINDOW_MS, MAX_STARTS } as const;
