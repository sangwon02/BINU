/**
 * Option B · Secret Module · Zustand store.
 *
 * UI 가 · 모듈 상태 · Bootstrap 완료 여부를 · 관찰. Client 인스턴스 · Bootstrap
 * 결과는 · 이 store 가 · 소유 · 앱 전역 · 하나.
 *
 * ## 상태
 *
 * - `phase`: 'idle' → 'bootstrapping' → 'ready' | 'error'
 * - `error`: 마지막 실패 사유 · retry UX 판단용.
 * - `client`: SecretModuleClient (Mock 또는 Real) · 상위가 주입.
 *
 * ## 정책
 *
 * - K_seal 및 vault key 는 · 이 store 에 · **저장하지 않음** (일시 캐시 위험 회
 *   피). Bootstrap 결과 (`BootstrapResult`) 는 · caller (예 · crypto-store · 세
 *   션 오픈 훅) 가 · 소비 · 즉시 · SQLCipher open · dispose.
 * - `phase = 'ready'` 는 · Bootstrap 이 성공적으로 완료됐고 · caller 가 · vault
 *   key 를 · 소비했다는 · 신호. UI 는 · 잠금 해제 · 대화 진입 허용.
 * - 모듈 분리 · presence off 등 · client.status() 가 · disconnected 로 바뀌면 ·
 *   caller 가 · `markDisconnected()` 호출 · phase → 'idle' · UI 잠금.
 */

import { create } from 'zustand';

import { useConnectSheetStore } from '../connect-sheet-store';
import { lockEpochSessions } from '@/features/chats/epoch/epoch-lifecycle';

import { bootstrapSecretModule, type BootstrapResult } from './secret-module-bootstrap';
import type { SecretModuleClient } from './secret-module-client';
import { SecretModuleRequestError, type OptionBModuleError } from './types';

/** 세션 부트스트랩 phase. */
export type SecretModulePhase = 'idle' | 'bootstrapping' | 'ready' | 'error';

export interface SecretModuleState {
  /** Client 인스턴스 · 앱 상위에서 · Mock 또는 Real 을 · 한 번 주입. */
  client: SecretModuleClient | null;
  /** 현재 phase. */
  phase: SecretModulePhase;
  /** 마지막 · Bootstrap 실패 사유 · retry UX. */
  error: string | null;
  /**
   * 마지막 실패의 **기계가 읽는** 사유. `error` 는 사람이 읽는 문구라 분기에 못 쓴다.
   *
   * 이게 필요한 이유는 재시도 가능 여부가 사유마다 다르기 때문이다. 스캔 실패는
   * 기다리면 풀리지만 `not_bound`(모듈이 아직 아무에게도 등록되지 않음)는 **사용자가
   * 최초 등록을 하기 전엔 몇 번을 다시 붙어도 같은 거절**이다. 구분이 없으면 훅이
   * 영원히 재시도만 돌면서 사용자에겐 아무것도 안 알린다(2026-09-08 실기기 실측:
   * `getKSeal FAILED status=NOT_BOUND` → `재시도 · phase → idle` 무한 반복).
   */
  errorKind: OptionBModuleError | null;
  /**
   * 연속 실패 횟수. 성공하면 0 으로 돌아간다.
   *
   * 두 가지에 쓴다.
   *  1. **재시도 간격 백오프** — 실패가 쌓이는데도 1.5초마다 다시 붙으면 안드로이드
   *     스캔 예산(30초에 5회)을 몇 초 만에 태워 버려, 그 뒤로는 모듈이 바로 옆에서
   *     광고 중이어도 영영 못 찾는다 (`ble/ble-scan-budget.ts`).
   *  2. **화면 문구** — 재시도가 도는 동안 게이트는 error→idle→bootstrapping 을
   *     오가며 스피너만 보여 준다. 사용자 눈에는 "계속 연결 중" 으로만 보여서 기다려야
   *     할지 뭔가 해야 할지 알 수 없었다. 몇 번 실패한 뒤에는 그 사실을 말해 준다.
   */
  searchFailures: number;
  /**
   * 최초 등록 화면이 **모듈 번호로 직접 연결하는 동안** `true`.
   *
   * 이 동안 bootstrap 훅은 (a) `disconnected` 이벤트에 재부트스트랩을 걸지 않고
   * (b) phase=idle 이어도 `runBootstrap()` 을 돌리지 않는다. 등록 흐름은 시작할 때
   * 기존 세션을 끊고 번호 필터를 걸어 다시 스캔하는데, 그 `disconnect()` 를 훅이
   * 보고 자기 `connect()`(번호 필터 없는 일반 재연결 경로)를 띄우면 **두 연결이
   * 겹쳐** 엉뚱한 모듈에 붙거나 스캔이 꼬인다.
   */
  enrollmentFlowActive: boolean;
  /**
   * 모듈에 붙어도 되는 때가 왔는지 (2026-10-04 · 2026-10-16 복원).
   *
   * 로그인·회원가입을 마치고 탭 화면(친구·채팅 목록)에 들어선 뒤 5초가 지나야 `true`
   * 가 된다(`useArmModuleConnect`). bootstrap 훅은 이게 false 인 동안 client 를 만들지
   * 않는다 — 앱이 켜지는 중이나 온보딩 중에 "연결됨" 진동이 울리지 않게. 로그아웃하면
   * 다시 false. 2026-10-05 머지(3738c0b)에서 빠졌다가 같은 제보로 되살렸다.
   */
  connectArmed: boolean;
  /**
   * 모듈이 "배터리를 갈아야 한다" 고 말하고 있는 동안 `true`.
   *
   * 펌웨어가 800ms Liveness ping 의 status 바이트(0x01 = BATTERY_LOW)로 알린다.
   * 모듈은 세션이 READY 가 된 뒤 8초를 기다렸다가 9.6초 간격으로 3회 재고, 그 3회가
   * 모두 2.60V 이하일 때만 이 상태로 넘어간다(liveness_ping.c § 배터리 감시). 측정을
   * 일부러 넓게 벌려 두는 이유는 BLE 통신 버스트 하나가 3회를 모두 덮어 오경보를
   * 내는 것을 막기 위해서다 — **앱에서 또 디바운스하면 알람만 늦어진다.**
   *
   * 왜 이걸 알려야 하나: 배터리가 죽으면 자석이 붙어 있어도 모듈이 멈추고, 그러면
   * K_author 가 회수돼 **비밀 대화를 못 읽는다**. 사용자가 "왜 갑자기 안 되지" 를
   * 겪기 **전에** 알아야 하는 정보다.
   *
   * ⚠️ 이건 상태(state)이지 이벤트가 아니다. 토스트처럼 한 번 띄우고 사라지면 안
   * 되고, 저전압인 동안 계속 보여야 한다. 회복되면 펌웨어가 HEALTHY 로 되돌리고
   * 이 값도 따라 내려간다.
   */
  batteryLow: boolean;
  /**
   * 이 사용자에게서 모듈을 **찾아야 하는가** — 모듈 자동 연결(스캔·재시도 루프)의 게이트.
   *
   * 대부분의 사용자는 모듈 없이 일반 채팅만 쓴다. 그들에게 앱이 켜져 있는 내내 스캔과
   * 재시도를 돌리면 배터리만 쓰므로, 모듈을 등록한 사용자에게만 돌린다:
   *  - mock 클라이언트 → true (에뮬레이터 흐름)
   *  - 이 폰에 신뢰 앵커(TOFU)가 있다 → true
   *  - 앵커는 없지만 이 계정 이름으로 서버에 모듈 공개키가 올라가 있다 → true
   *    (로그아웃이 앵커를 지운 뒤 같은 계정으로 다시 로그인한 경우)
   *  - 그 밖 → false · 로그인 전 · 로그아웃 중 → false
   *
   * null 은 아직 확인 중이다(그동안도 찾지 않는다). 설정 → 모듈 등록 흐름은 이 값과
   * 무관하게 직접 연결한다. 값은 bootstrap 훅이 정한다.
   */
  moduleExpected: boolean | null;
  // ── Actions ─────────────────────────────────────────────────
  /** 상위에서 · Mock 또는 Real client 를 · 주입. 여러 번 · 주입 안전 (idempotent). */
  setClient(client: SecretModuleClient): void;
  /**
   * Bootstrap 실행 · Caller 가 · 완료 후 · BootstrapResult 소비. `phase` 는 ·
   * 실행 동안 · 'bootstrapping' · 성공 시 · 'ready' · 실패 시 · 'error'.
   *
   * @throws  Bootstrap 실패 · 상위 (SQLCipher opener) 로 · 그대로 · 전파.
   */
  runBootstrap(): Promise<BootstrapResult>;
  /**
   * 모듈 분리 · 세션 종료 시 · 호출. phase → 'idle' · error 초기화. Client 는
   * · 유지 (재연결 · 재bootstrap 가능하도록).
   */
  markDisconnected(): void;
  /**
   * 에러 상태 해제 · retry 준비. `phase` 를 · 'idle' 로 되돌림.
   *
   * ⚠️ **자동 재시도 타이머가 쓰는 경로다.** `searchFailures` 를 건드리지 않는다 —
   * 여기서 0 으로 되돌리면 백오프가 영원히 1단계에 머물러 스캔 예산을 태운다.
   * 사용자가 버튼을 눌러 재시도할 때는 {@link retryNow} 를 쓴다.
   */
  clearError(): void;
  /**
   * 사용자가 [다시 시도] 를 눌렀을 때. 실패 누적을 지우고 곧바로 다시 붙는다.
   *
   * 사람이 직접 누른 것이므로 백오프를 적용하지 않는다 — 모듈을 다시 붙였거나
   * 블루투스를 껐다 켠 직후일 가능성이 높고, 그때는 즉시 시도하는 게 맞다.
   */
  retryNow(): void;
  /** 등록 화면 진입/이탈 시 호출. 이탈 시 반드시 `false` 로 되돌릴 것. */
  setEnrollmentFlowActive(active: boolean): void;
  setConnectArmed(armed: boolean): void;
  /** Liveness ping 의 status 바이트를 받은 쪽(bootstrap 훅)이 호출. */
  setBatteryLow(low: boolean): void;
  /** bootstrap 훅이 등록 여부를 확인한 뒤 호출. {@link moduleExpected}. */
  setModuleExpected(expected: boolean | null): void;
}

/**
 * Global · Option B · Secret Module store. 앱 부팅 시 · Mock 또는 Real client
 * 를 · `setClient()` 로 · 한 번 주입 후 · `runBootstrap()` 을 · 세션 시작 시 ·
 * 호출.
 */
/**
 * `runBootstrap` 실행 번호. 연결 단계 신호는 **지금 도는 실행**의 것만 연결 시트로 넘긴다 —
 * 클라이언트 교체 · 겹친 실행에서 늦게 도착한 신호가 새 회차를 흔들지 않게.
 */
let bootstrapRun = 0;

export const useSecretModuleStore = create<SecretModuleState>((set, get) => ({
  client: null,
  phase: 'idle',
  error: null,
  errorKind: null,
  searchFailures: 0,
  enrollmentFlowActive: false,
  connectArmed: false,
  batteryLow: false,
  moduleExpected: null,

  setClient(client: SecretModuleClient): void {
    // 다른 클라이언트로 바로 갈아끼우면 앞 클라이언트의 연결 안내는 무효다. 설정의 mock↔real
    // 토글은 client 를 null 로 비운 뒤 다시 주입하므로 여기를 지나지 않는다 — 그쪽은
    // `swapModuleClient` 가 직접 시트를 처음 상태로 돌린다.
    if (get().client !== null && get().client !== client) {
      useConnectSheetStore.getState().resetForSession();
    }
    set({ client });
  },

  async runBootstrap(): Promise<BootstrapResult> {
    const { client } = get();
    if (client === null) {
      throw new Error('useSecretModuleStore.runBootstrap: client not set');
    }
    const run = ++bootstrapRun;
    set({ phase: 'bootstrapping', error: null, errorKind: null });
    const sheet = () => useConnectSheetStore.getState();
    // 연결 단계 신호 → 연결 시트. 렌더를 거치지 않고 받는 순서대로 넘긴다(한 프레임에 몰려
    // 와도 빠지지 않게). 넘기기 전에 매번 지금 상태로 확인한다 — 이 실행 · 이 클라이언트 ·
    // 아직 연결 중 · 등록 화면이 아님(등록 흐름이 기존 connect() 끝나기를 기다리는 동안).
    const unsubscribe = client.onConnectStage?.((stage) => {
      const s = get();
      if (run !== bootstrapRun || s.client !== client || s.phase !== 'bootstrapping') return;
      if (s.enrollmentFlowActive) return;
      sheet().stage(stage);
    });
    try {
      const result = await bootstrapSecretModule(client);
      // 세대(epoch) 가드 — bootstrap 이 도는 사이 설정 토글(mock↔real)이
      // resetSecretModuleClient() 로 클라이언트를 갈아끼웠으면, 이 결과는 **버려진
      // 클라이언트의 것**이다. 그대로 phase 를 쓰면 새 클라이언트의 상태를 구
      // 클라이언트의 성패가 덮어써 ready→error→idle 플래핑이 났다(2026-08-05 에뮬
      // 실측 — 버려진 real 클라이언트의 6초 타임아웃 실패가 mock 의 ready 를 지움).
      if (get().client !== client) {
        throw new Error('useSecretModuleStore.runBootstrap: client swapped mid-bootstrap');
      }
      // 같은 클라이언트라도 이 실행이 그새 무효가 됐으면(세션 끊김 · 다음 실행 시작) phase 는
      // 지금 실행이 정한다. 예전엔 늦게 끝난 앞 실행이 뒤 실행의 ready 를 error 로 덮었다.
      if (run !== bootstrapRun) return result;
      set({ phase: 'ready', error: null, errorKind: null, searchFailures: 0 });
      // 완료는 여기서 곧바로 알린다. 브릿지가 MODULE_STATUS 로 옮기는 READY 는 그 뒤에
      // 오므로, 연결 시트는 그 경계를 이미 처리한 것으로 삼킨다(`swallowNextAttach`).
      sheet().succeeded();
      return result;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // 실패도 같은 가드 — 구 클라이언트 · 무효가 된 실행의 실패로 지금 phase 를 오염시키지
      // 않는다(새 쪽은 자기 bootstrap 이 따로 돌고 있다).
      if (get().client === client && run === bootstrapRun) {
        set({
          phase: 'error',
          error: message,
          errorKind: err instanceof SecretModuleRequestError ? err.kind : null,
          searchFailures: get().searchFailures + 1,
        });
        sheet().failed();
      }
      throw err;
    } finally {
      unsubscribe?.();
    }
  },

  markDisconnected(): void {
    lockEpochSessions();
    // 모듈을 뗀 것은 탐색 실패가 아니다. 누적을 지워, 다시 붙였을 때 백오프 없이
    // 곧바로 연결되게 한다.
    //
    // 배터리 경고도 함께 내린다. 모듈이 사라진 마당에 "이 모듈 배터리를 갈아라" 를
    // 계속 띄우면, 다른 모듈을 붙였을 때도 옛 모듈의 경고가 남아 거짓말이 된다.
    // 새로 붙은 모듈이 정말 저전압이면 60초 안에 다시 올라온다.
    //
    // 돌고 있던 bootstrap 은 무효로 만든다 — 끊긴 연결의 늦은 결과가 phase 와 연결 시트를
    // 흔들지 않게. READY 가 MODULE_STATUS 로 옮겨지기 전에 끊긴 경우도 시트가 정리한다.
    bootstrapRun += 1;
    set({ phase: 'idle', error: null, errorKind: null, searchFailures: 0, batteryLow: false });
    useConnectSheetStore.getState().moduleLost();
  },

  clearError(): void {
    const { phase } = get();
    if (phase === 'error') set({ phase: 'idle', error: null, errorKind: null });
  },

  retryNow(): void {
    set({ phase: 'idle', error: null, errorKind: null, searchFailures: 0 });
  },

  setEnrollmentFlowActive(active: boolean): void {
    set({ enrollmentFlowActive: active });
  },

  setConnectArmed(armed: boolean): void {
    set({ connectArmed: armed });
  },

  setBatteryLow(low: boolean): void {
    // 같은 값이면 set 을 건너뛴다 — ping 은 800ms 마다 오는데 매번 set 하면
    // 구독 컴포넌트가 초당 1.25회 재렌더된다 (값은 하루 종일 그대로인데도).
    if (get().batteryLow === low) return;
    set({ batteryLow: low });
  },

  setModuleExpected(expected: boolean | null): void {
    if (get().moduleExpected === expected) return;
    set({ moduleExpected: expected });
  },
}));
