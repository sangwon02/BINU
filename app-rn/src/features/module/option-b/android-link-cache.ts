import type { BleManager } from 'react-native-ble-plx';

/**
 * 안드로이드 **대기 연결**(autoConnect)을 걸어도 되는 장치 — 이번 블루투스 켜짐 동안 스캔이나
 * 연결로 본 장치.
 *
 * ## 왜 필요한가
 *
 * 안드로이드의 autoConnect 연결은 블루투스 스택이 기억하는 그 장치의 주소 종류(공개 · 랜덤)로
 * 광고를 기다린다. 모듈은 static random 주소로 광고하는데, 블루투스를 껐다 켜거나 폰을 다시
 * 켜면 스택은 이 주소를 본 적 없는 장치로 여겨 공개 주소로 기다린다. 그러면 모듈이 광고해도
 * 맞춰 보지 못해 연결 요청이 영영 끝나지 않는다 — 시간 제한도 없어서 사용자는 "연결 중" 에
 * 갇힌다.
 *
 * 그래서 이번 켜짐 동안 한 번이라도 본 장치에만 대기 연결을 건다. 앱을 켠 뒤 첫 연결은 지금처럼
 * 스캔으로 찾고(그때 스택이 주소 종류를 배운다), 그 뒤 자석을 뗐다 붙이는 재연결부터 대기
 * 연결을 쓴다.
 *
 * ## 무엇을 기준으로 지우나
 *
 * - 블루투스가 꺼지면(스택이 기억을 잃는다) 전부 지운다.
 * - 대기 연결이 실패하면 그 장치를 지운다 — 다음 시도는 스캔부터 한다.
 *
 * 앱 프로세스 안에서만 유지한다. 프로세스가 새로 뜨면 스택이 기억하고 있어도 모르는 것으로
 * 보고 스캔 한 번을 더 쓴다(안전한 쪽).
 *
 * iOS 는 쓰지 않는다 — CoreBluetooth 는 식별자로 연결 요청을 받으면 주소를 스스로 관리한다.
 */
const seen = new Set<string>();
let watching = false;
/**
 * 취소한 대기 연결을 늦게 한 번 더 거두는 중이면 그 작업. 네이티브 연결 요청은 앱 프로세스에
 * 하나라서 클라이언트 인스턴스가 아니라 여기 둔다 — 로그아웃 뒤 새로 만든 클라이언트의 연결도
 * 이 회수가 끝난 뒤에 시작해야 한다.
 */
let withdrawal: Promise<void> | null = null;

export const androidLinkCache = {
  /** 이번 켜짐 동안 본 장치인가. */
  has(deviceId: string): boolean {
    return seen.has(deviceId);
  },

  /** 스캔 결과로 보았거나 연결에 성공했다. */
  note(deviceId: string): void {
    seen.add(deviceId);
  },

  /** 대기 연결이 실패했다 — 다음에는 스캔으로 다시 배운다. */
  forget(deviceId: string): void {
    seen.delete(deviceId);
  },

  /**
   * 블루투스 상태를 지켜본다. 켜짐이 아닌 상태(꺼짐 · 재시작 중)가 오면 전부 지운다.
   * 한 번만 건다 — BleManager 는 앱에 하나이고, 기록도 프로세스에 하나다.
   */
  watch(manager: Pick<BleManager, 'onStateChange'>): void {
    if (watching) return;
    watching = true;
    manager.onStateChange((state) => {
      if (state !== 'PoweredOn') seen.clear();
    }, false);
  },

  /** 늦은 회수가 진행 중이면 그 작업 — 다음 연결은 이게 끝난 뒤에 시작한다. */
  pendingWithdrawal(): Promise<void> | null {
    return withdrawal;
  },

  /** 늦은 회수를 기록한다. 끝나면 스스로 지운다(그 사이 새 회수가 걸렸으면 그대로 둔다). */
  trackWithdrawal(run: Promise<void>): void {
    const tracked: Promise<void> = run.then(() => {
      if (withdrawal === tracked) withdrawal = null;
    });
    withdrawal = tracked;
  },

  /** 테스트 전용 — 기록 · 구독 표시 · 늦은 회수를 비운다. */
  resetForTests(): void {
    seen.clear();
    watching = false;
    withdrawal = null;
  },
};
