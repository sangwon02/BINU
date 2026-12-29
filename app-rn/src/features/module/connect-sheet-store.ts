import { create } from 'zustand';

import { SHEET_OPEN_MS } from '@/components/use-sheet-entrance';

import { CONNECT_STAGE, type ConnectStage } from './option-b/types';

/**
 * 보안 모듈 연결 시트가 **무엇을 언제 보여 줄지** 정하는 곳. 화면(`ModuleStatusOverlay`)은
 * 여기 `sheet` 를 그리기만 한다.
 *
 * ## 왜 화면 밖에 두나 (2026-10-18 Codex 리뷰)
 *
 * 단계 신호는 한 프레임 안에 몰려 온다 — mock 은 `linking → verifying → 성공` 을 동기로
 * 내고, iOS 대기 연결도 수십 ms 안에 끝난다. 화면이 렌더 결과(store 값)를 보고 전환을
 * 추론하면 React 가 중간 값을 건너뛰어 `idle → verifying` 만 보게 되고, "linking 에서만
 * 연다" 는 규칙에 걸려 시트가 아예 안 뜬다. 그래서 신호를 **받는 순서대로** 여기서 기록하고
 * 단계마다 최소 노출 시간을 지켜 차례로 보여 준다.
 *
 * ## 진행 시트를 다시 열지 않는 규칙 (2026-08-31 회귀 방어)
 *
 * 진행 시트("Connecting to module")를 한 번 뺐던 이유는 연결 시도마다 시트가 떠서
 * "시도때도 없이" 나타났기 때문이다. 그래서:
 *  - 진행 시트는 **한 번 열 자격(armed)** 이 있을 때만 연다. 자격은 앱 시작과 **실제로
 *    떨어졌다(READY → 해제) 다시 붙을 때** 만 생긴다. 실패 · Hide · 자동 재시도는 자격을
 *    되살리지 않는다 — 실패한 뒤 백오프 재시도가 돌아도 진행 시트는 다시 안 뜬다.
 *  - 스캔만으로는 신호가 오지 않는다. 클라이언트는 신뢰 모듈로 보이는 장치를 잡았을 때만
 *    `linking` 을, 앵커 대조를 통과했을 때만 `verifying` 을 낸다(근처 남의 모듈 방어).
 *
 * ## 완료는 bootstrap 결과로 받는다
 *
 * READY 는 `runBootstrap` 이 끝나는 순간 {@link ConnectSheetState.succeeded} 로 바로 받는다.
 * 그 뒤 브릿지가 옮겨 오는 MODULE_STATUS 의 READY 경계는 이미 처리한 것이므로 한 번
 * 삼킨다(`swallowNextAttach`). 경계를 기다렸다 처리하면 그 사이 회차가 끝나 Hide 기록이
 * 사라지고, 숨긴 시트가 연결됨으로 다시 떴다.
 *
 * ## 해제 안내는 0.5초 보이고 스스로 내려간다 (QA 2026-10-16 · 10-17)
 *
 * READY 에서 떨어지면 해제 안내("Loading Contacts...")가 다 올라온 뒤
 * {@link DETACHED_AUTO_CLOSE_MS} 동안 보이고 스스로 내려간다(사용자 지시: "올라오고 0.5초
 * 지나면 다시 내려가게"). 그 사이에 오는 진행 단계 · 연결됨은 시트를 바로 바꾸지 않고, 이
 * 시간을 채운 뒤 이어서 보여 준다 — mock(에뮬레이터)처럼 수십 ms 만에 다시 붙으면 해제
 * 안내가 한 번도 안 보였다. 사용자가 닫으면 기다리던 것도 함께 버린다.
 */

export type ConnectSheetKind = 'connecting' | 'verifying' | 'attached' | 'detached';

type ProgressKind = 'connecting' | 'verifying';

export interface ConnectSheet {
  kind: ConnectSheetKind;
  /** 열릴 때마다 새 번호 — 시트 몸통의 key 라서 새로 열면 등장 애니메이션이 처음부터 돈다. */
  id: number;
  /** false 면 내려가는 중. 몸통이 퇴장을 마치면(`exited`) 치운다. */
  visible: boolean;
}

/**
 * 단계마다 최소 노출 시간. 실제 단계가 이보다 빨리 끝나도 문구를 읽을 수 있게 붙잡아 둔다
 * — 표시만 늦을 뿐 비밀 대화 잠금 해제는 실제 READY 에 바로 일어난다.
 */
export const CONNECT_SHEET_MIN_DWELL_MS: Record<ProgressKind, number> = {
  connecting: 500,
  verifying: 1100,
};

/** 해제 안내가 다 올라온 뒤 스스로 내려가기까지 (위 "해제 안내" 주석). */
export const DETACHED_AUTO_CLOSE_MS = 500;
/**
 * "Security module connected" 가 보인 뒤 스스로 내려가기까지 (2026-10-20 사용자 지시:
 * "모듈 연결됐는 모달창이 자동 2초뒤에 닫히도록"). `Confirm` 으로 먼저 닫아도 된다.
 */
export const ATTACHED_AUTO_CLOSE_MS = 2000;
/** 해제 안내를 붙잡아 두는 시간 — 올라오는 동안 + 보여 주는 시간. */
const DETACHED_HOLD_MS = SHEET_OPEN_MS + DETACHED_AUTO_CLOSE_MS;

interface Episode {
  /** 떠 있던 해제 안내(detached)를 이어받아 시작했다 — 실패하면 그 안내로 되돌린다. */
  fromDetached: boolean;
  /** 사용자가 시트를 내렸다 — 이 회차의 나머지(완료 포함)는 시트 없이 지나간다. */
  hidden: boolean;
  /** 지금 보이는 단계. */
  shown: ProgressKind;
  /** `shown` 이 화면에 오른 시각(ms). */
  shownAt: number;
  /** 차례를 기다리는 다음 화면들. */
  queue: ConnectSheetKind[];
}

export interface ConnectSheetState {
  sheet: ConnectSheet | null;
  /** 진행 중인 연결 회차. 연결됨을 보여 주거나, 실패·해제·취소로 끝나면 null. */
  episode: Episode | null;
  /** 진행 시트를 새로 열 자격. 위 주석의 "다시 열지 않는 규칙" 참조. */
  armed: boolean;
  /** 다음 MODULE_STATUS READY 경계는 이미 {@link succeeded} 로 처리했다. */
  swallowNextAttach: boolean;
  /**
   * 시트를 그릴 화면이 없다(로그아웃 중 · 로그인 전) — 이 동안 오는 신호는 모두 버린다.
   * 초기화를 한 번 하는 것만으로는 늦게 도착한 단계 · 경계가 시트를 다시 연다(Codex 리뷰).
   */
  suspended: boolean;
  /**
   * 해제 안내를 붙잡아 두는 중이다(위 "해제 안내" 주석). 이 동안 오는 진행 단계 · 연결됨은
   * 시트를 바꾸지 않고 기다렸다가, 붙잡기가 끝날 때 이어서 보여 준다.
   */
  holdingDetached: boolean;
  /** 붙잡는 동안 진행 회차 없이 READY 경계가 왔다 — 끝나면 내려가는 대신 연결됨으로 바꾼다. */
  pendingAttach: boolean;

  /** 클라이언트의 연결 단계 신호 (bootstrap 실행이 검증한 뒤 넘긴다). */
  stage(stage: ConnectStage): void;
  /** bootstrap 성공 — 연결과 K_seal 수령까지 끝났다. */
  succeeded(): void;
  /** bootstrap 실패 — 진행 중이던 시트를 조용히 거둔다. */
  failed(): void;
  /**
   * 세션이 끊겼다(`markDisconnected`). READY 가 MODULE_STATUS 로 옮겨지기 전에 끊기면 READY
   * 경계도 해제 경계도 오지 않는다 — 기다리던 연결됨과 "삼킬 경계" 기록을 여기서 버린다.
   */
  moduleLost(): void;
  /** MODULE_STATUS 의 READY 경계(`resolveOverlayTransition`). */
  statusEdge(edge: 'attached' | 'detached'): void;
  /** 사용자가 닫았다 — Hide · Confirm · 백드롭 · 그랩바 드래그. */
  close(id: number): void;
  /** 시트 몸통이 퇴장 애니메이션을 마쳤다. */
  exited(id: number): void;
  /** 등록 · 기기 인수 흐름 진입 — 그 화면이 자기 진행을 보여 준다. 진행 시트만 거둔다. */
  cancelProgress(): void;
  /** 로그아웃 · 클라이언트 교체 — 전부 처음 상태로. */
  resetForSession(): void;
  /** 시트를 그리는 화면이 사라지거나(로그아웃) 다시 생길 때. 어느 쪽이든 처음 상태로 돌린다. */
  setSuspended(on: boolean): void;
}

let nextSheetId = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
/** 해제 안내 붙잡기 타이머 — 단계 노출 타이머(`timer`)와 따로 돈다. */
let holdTimer: ReturnType<typeof setTimeout> | null = null;

// ── 다른 일을 하는 중 (2026-11-10) ───────────────────────────────────────────
//
// 자판을 쓰거나 프로필 수정 같은 다른 화면에 있으면 모듈 시트를 새로 띄우지 않는다(사용자
// 지시: "그냥 진동만 살짝"). 진행 · 연결됨 · 해제 안내 모두 같다. 무엇이 "다른 일" 인지는
// 화면(`ModuleStatusOverlay`)이 알려 준다 — 여기서는 시트를 열려는 순간에 한 번 묻는다.
// 이미 떠 있는 시트는 그대로 둔다(그 위에서는 백드롭이 화면을 덮어 다른 일을 못 한다).
let busyProbe: () => boolean = () => false;

/** 지금 시트를 띄우면 방해가 되는지 묻는 함수를 건다. 화면이 내려가면 기본값(false)으로 되돌린다. */
export function setConnectSheetBusyProbe(probe: (() => boolean) | null): void {
  busyProbe = probe ?? (() => false);
}

function isBusy(): boolean {
  try {
    return busyProbe();
  } catch {
    return false;
  }
}

function clearTimer(): void {
  if (timer !== null) clearTimeout(timer);
  timer = null;
}

function clearHoldTimer(): void {
  if (holdTimer !== null) clearTimeout(holdTimer);
  holdTimer = null;
}

function isProgress(kind: ConnectSheetKind): kind is ProgressKind {
  return kind === 'connecting' || kind === 'verifying';
}

/** 떠 있는 시트는 **내용만** 바꾼다 — 다시 아래에서 올라오면 튄다. 내려가는 중이거나 없으면 새로 연다. */
function openOrMorph(current: ConnectSheet | null, kind: ConnectSheetKind): ConnectSheet {
  return current?.visible ? { ...current, kind } : { kind, id: ++nextSheetId, visible: true };
}

const INITIAL = {
  sheet: null,
  episode: null,
  armed: true,
  swallowNextAttach: false,
  suspended: false,
  holdingDetached: false,
  pendingAttach: false,
} satisfies Partial<ConnectSheetState>;

export const useConnectSheetStore = create<ConnectSheetState>((set, get) => {
  /** 대기열 맨 앞을 보여 줄 차례면 보여 주고, 아니면 남은 시간만큼 기다린다. */
  function pump(): void {
    clearTimer();
    // 해제 안내를 붙잡는 동안은 넘기지 않는다 — 붙잡기가 끝날 때(`releaseDetached`) 다시 돈다.
    if (get().holdingDetached) return;
    const { episode, sheet } = get();
    if (episode === null || sheet === null || !sheet.visible || episode.queue.length === 0) return;
    const wait = CONNECT_SHEET_MIN_DWELL_MS[episode.shown] - (Date.now() - episode.shownAt);
    if (wait > 0) {
      timer = setTimeout(pump, wait);
      return;
    }
    const [next, ...rest] = episode.queue;
    if (isProgress(next)) {
      set({
        sheet: { ...sheet, kind: next },
        episode: { ...episode, shown: next, shownAt: Date.now(), queue: rest },
      });
      pump();
      return;
    }
    // 연결됨 — 회차가 끝난다.
    set({ sheet: { ...sheet, kind: next }, episode: null });
  }

  function enqueue(kind: ConnectSheetKind): void {
    const { episode } = get();
    if (episode === null || episode.hidden) return;
    if (episode.shown === kind || episode.queue.includes(kind)) return;
    set({ episode: { ...episode, queue: [...episode.queue, kind] } });
    pump();
  }

  /** 해제 안내를 보여 주고 붙잡기를 시작한다. 떠 있는 시트는 내용만 바꾼다. */
  function showDetached(): void {
    clearHoldTimer();
    set({
      sheet: openOrMorph(get().sheet, 'detached'),
      holdingDetached: true,
      pendingAttach: false,
    });
    holdTimer = setTimeout(releaseDetached, DETACHED_HOLD_MS);
  }

  /** 붙잡기가 끝났다 — 기다리던 진행 · 연결됨을 이어 보여 주고, 없으면 스스로 내려간다. */
  function releaseDetached(): void {
    holdTimer = null;
    const { sheet, episode, pendingAttach } = get();
    set({ holdingDetached: false, pendingAttach: false });
    if (sheet === null || !sheet.visible || sheet.kind !== 'detached') return;
    if (episode !== null && !episode.hidden) {
      // 붙잡는 동안 시작한 회차 — 지금부터 그 단계를 보여 주고 최소 노출 시간을 센다.
      set({
        sheet: { ...sheet, kind: episode.shown },
        episode: { ...episode, shownAt: Date.now() },
      });
      pump();
      return;
    }
    if (pendingAttach) {
      set({ sheet: { ...sheet, kind: 'attached' } });
      return;
    }
    set({ sheet: { ...sheet, visible: false } });
  }

  function start(kind: ProgressKind): void {
    const { sheet, holdingDetached } = get();
    // 다른 일을 하는 중이면 처음부터 숨긴 회차로 시작한다 — 완료까지 시트 없이 지나간다.
    const busy = !holdingDetached && isBusy();
    set({
      // 해제 안내를 붙잡는 동안에는 시트를 그대로 둔다 — 붙잡기가 끝날 때 이 단계로 이어진다.
      sheet: holdingDetached || busy ? sheet : openOrMorph(sheet, kind),
      episode: {
        fromDetached: sheet?.visible === true && sheet.kind === 'detached',
        hidden: busy,
        shown: kind,
        shownAt: Date.now(),
        queue: [],
      },
      // 자격은 한 회차에 한 번 쓴다 — 이 회차가 실패하거나 숨겨져도 자동 재시도가 다시 못 연다.
      armed: false,
    });
  }

  /** 회차를 버린다 — 진행 시트는 조용히 거두되, 해제 안내를 이어받았던 회차면 그 안내로 되돌린다. */
  function abandon(): void {
    const { episode, sheet } = get();
    clearTimer();
    set({ episode: null });
    if (episode === null || episode.hidden || sheet === null || !sheet.visible) return;
    if (!isProgress(sheet.kind)) return;
    // 실패했다고 "떨어졌다" 는 사실까지 지우면 안 된다. 되돌린 해제 안내도 0.5초 뒤 내려간다.
    if (episode.fromDetached) {
      showDetached();
      return;
    }
    set({ sheet: { ...sheet, visible: false } });
  }

  return {
    ...INITIAL,

    stage(stage) {
      if (get().suspended) return;
      const { episode, armed } = get();
      if (stage === CONNECT_STAGE.linking) {
        // 회차 안의 linking 은 후보 교체(TOFU 건너뜀 · 같은 장치 재시도)다. 보이는 단계는
        // 뒤로 가지 않는다 — 문구가 왔다 갔다 하면 그게 더 불안해 보인다.
        if (episode !== null || !armed) return;
        start('connecting');
        return;
      }
      if (episode !== null) {
        enqueue('verifying');
        return;
      }
      // 번호 힌트가 없어 linking 을 못 낸 연결(첫 페어링 직후 등)은 여기서 시작한다.
      if (armed) start('verifying');
    },

    succeeded() {
      if (get().suspended) return;
      const { episode } = get();
      if (episode === null) return; // 진행 시트가 없던 연결 — READY 경계가 연결됨을 연다.
      set({ swallowNextAttach: true });
      if (episode.hidden) {
        set({ episode: null });
        return;
      }
      enqueue('attached');
    },

    failed() {
      if (get().suspended) return;
      abandon();
    },

    moduleLost() {
      if (get().suspended) return;
      abandon();
      // 자격은 되살리지 않는다 — READY 까지 가지 못한 끊김이 반복되면(링크 불안정) 그때마다
      // 진행 시트가 뜨게 된다. 자격은 READY 였다가 떨어지는 해제 경계에서만 생긴다.
      set({ swallowNextAttach: false });
    },

    statusEdge(edge) {
      if (get().suspended) return;
      if (edge === 'attached') {
        if (get().swallowNextAttach) {
          set({ swallowNextAttach: false });
          return;
        }
        // 진행 시트 없이 붙은 연결(등록 화면 · 단계 신호가 없던 경로). 혹시 남은 회차가 있으면
        // 여기서 끝낸다 — 대기열이 연결됨 위에 진행 단계를 다시 얹지 않게.
        clearTimer();
        if (get().holdingDetached) {
          // 해제 안내가 제 시간을 채운 뒤 연결됨으로 바뀐다.
          set({ pendingAttach: true, episode: null });
          return;
        }
        // 다른 일을 하는 중이면 연결됨 시트 없이 지나간다(진동은 화면이 살짝으로 바꿔 준다).
        if (isBusy()) {
          set({ episode: null });
          return;
        }
        set({ sheet: openOrMorph(get().sheet, 'attached'), episode: null });
        return;
      }
      // 해제는 최소 노출보다 앞선다 — 기다리던 연결됨이 해제 뒤에 뜨면 거짓말이 된다.
      clearTimer();
      set({ episode: null, armed: true, swallowNextAttach: false });
      // 다른 일을 하는 중이면 해제 안내도 띄우지 않는다. 떠 있던 진행 시트만 거둔다.
      if (isBusy()) {
        const { sheet } = get();
        if (sheet?.visible && sheet.kind !== 'detached')
          set({ sheet: { ...sheet, visible: false } });
        return;
      }
      showDetached();
    },

    close(id) {
      const { sheet, episode } = get();
      if (sheet?.id !== id) return;
      clearTimer();
      // 사용자가 닫았으면 해제 안내 뒤에 기다리던 연결됨도 버린다.
      clearHoldTimer();
      set({ holdingDetached: false, pendingAttach: false });
      // 이미 성공을 받아 연결됨을 기다리던 회차는 여기서 끝낸다 — 남겨 두면 더 올 신호가 없다.
      const finished = episode === null || episode.queue.includes('attached');
      set({
        sheet: { ...sheet, visible: false },
        episode: finished ? null : { ...episode, hidden: true, queue: [] },
      });
    },

    exited(id) {
      const { sheet } = get();
      // 내려가는 사이 새 시트가 열렸으면(번호가 다름) 그것은 건드리지 않는다.
      if (sheet?.id === id && !sheet.visible) set({ sheet: null });
    },

    cancelProgress() {
      const { sheet } = get();
      clearTimer();
      set({ episode: null });
      if (sheet?.visible && isProgress(sheet.kind)) set({ sheet: { ...sheet, visible: false } });
    },

    resetForSession() {
      clearTimer();
      clearHoldTimer();
      set({ ...INITIAL });
    },

    setSuspended(on) {
      if (!on && !get().suspended) return; // 처음 그려질 때 — 이미 기록 중인 회차는 살린다.
      clearTimer();
      clearHoldTimer();
      set({ ...INITIAL, suspended: on });
    },
  };
});

// ── 연결됨 자동 닫힘 (2026-10-20) ─────────────────────────────────────────────
//
// 연결됨은 세 갈래(대기열 · 해제 안내 뒤 · READY 경계)에서 뜬다. 갈래마다 타이머를 달면
// 하나를 빠뜨리기 쉬워서, 시트 상태를 지켜보다가 "연결됨이 보이기 시작한 순간" 에 건다.
// 같은 시트가 다른 내용으로 바뀌거나(해제) 사용자가 먼저 닫으면 거둔다. 새로 올라온 시트면
// 올라오는 시간(`SHEET_OPEN_MS`)을 더해, 다 보인 뒤 2초를 센다.
let attachedTimer: ReturnType<typeof setTimeout> | null = null;
let attachedSheetId: number | null = null;

useConnectSheetStore.subscribe((state, prev) => {
  const current = state.sheet;
  const showing = current !== null && current.visible && current.kind === 'attached';
  if (showing && attachedSheetId === current.id) return;
  if (attachedTimer !== null) clearTimeout(attachedTimer);
  attachedTimer = null;
  attachedSheetId = null;
  if (!showing) return;
  const id = current.id;
  const freshlyOpened = prev.sheet?.id !== id;
  attachedSheetId = id;
  attachedTimer = setTimeout(
    () => {
      attachedTimer = null;
      attachedSheetId = null;
      useConnectSheetStore.getState().close(id);
    },
    ATTACHED_AUTO_CLOSE_MS + (freshlyOpened ? SHEET_OPEN_MS : 0),
  );
});
