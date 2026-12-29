/**
 * 미디어 진행률 스토어 — 말풍선 안 원형 링의 **유일한** 구독점.
 *
 * ## 왜 zustand 인가
 *
 * 진행률을 보여 줄 자리(말풍선·전체화면 뷰어·입력창 위 카드)와 진행률을 만드는 자리
 * (업로드/다운로드 훅, 청크 암복호 루프)가 컴포넌트 트리에서 완전히 떨어져 있다.
 * props 로 내리면 스레드 → 리스트 → 말풍선까지 관통해야 하고, 그 경로에 있는 모든
 * 컴포넌트가 1% 마다 다시 그려진다. React Query 는 쓸 수 없다 — 스레드/홈 테스트에
 * `QueryClientProvider` 가 **일부러** 없어서 컴포넌트에 `useQuery` 를 새로 넣으면
 * 스위트가 렌더 단계에서 통째로 죽는다(`message-reactions-store` 와 같은 이유로
 * 여기도 zustand 다).
 *
 * ## 리렌더 규율 (중요)
 *
 * `byKey` 는 **갱신될 때마다 새 Map** 으로 교체하되, 손대지 않은 키의 엔트리 객체는
 * 참조를 그대로 유지한다. 구독자는 `useMediaProgress(key)` 로 자기 키 하나만 고르므로
 * 다른 전송이 아무리 자주 갱신돼도 `Object.is` 가 같아 리렌더가 일어나지 않는다.
 * 즉 사진 20장이 동시에 내려와도 각 말풍선은 자기 것만 다시 그린다.
 *
 * 갱신 **빈도** 는 스토어가 아니라 생산자가 줄인다 — {@link createProgressThrottle}
 * 를 쓰면 2% 단위 또는 100ms 간격으로만 스토어에 닿는다. 스토어에서 throttle 하면
 * 마지막 프레임(100%)이 삼켜질 수 있어 생산자 쪽에 둔다.
 *
 * ## 정직성 규율
 *
 * `ratio: null` 은 "**진행률을 만들 수 없는 단계**" 라는 뜻이다(불확정 링). 인라인
 * 미디어의 봉인(`mediaSeal`)·복호(`mediaOpen`)는 청크 루프가 없는 단일 AES-GCM 호출이라
 * 중간 지점이 물리적으로 존재하지 않는다. 거기에 타이머로 0→90% 를 그려 넣는 것은
 * 가짜 진행률이므로 하지 않는다 — 단계 라벨만 정직하게 보여 준다.
 */

import { create } from 'zustand';

/** 링이 그리는 4단계. enum 금지 규율에 따라 const 객체 + union 타입. */
export const MEDIA_PROGRESS_PHASE = {
  /** 보내는 쪽 · 파일 봉인 중. */
  encrypting: 'encrypting',
  /** 보내는 쪽 · 서버/CDN 업로드 중. */
  uploading: 'uploading',
  /** 받는 쪽 · 암호문 내려받는 중. */
  downloading: 'downloading',
  /** 받는 쪽 · 복호 중. */
  decrypting: 'decrypting',
} as const;

export type MediaProgressPhase = (typeof MEDIA_PROGRESS_PHASE)[keyof typeof MEDIA_PROGRESS_PHASE];

export interface MediaProgressEntry {
  phase: MediaProgressPhase;
  /** 계정·방·전송 경로. 화면 재진입 시 진행 중인 업로드를 다시 찾는다. */
  sendScope?: string;
  /**
   * [0,1] 진행률. **null 이면 불확정** — 이 단계는 진행률을 낼 수 없다는 뜻이고
   * 링은 회전하는 호(arc)를 그린다. 위 "정직성 규율" 참조.
   */
  ratio: number | null;
  /** 실측 바이트(있을 때만). 링 밑 보조 문구에 쓴다. */
  bytesDone?: number;
  bytesTotal?: number;
  /** 파일명 등 사람이 읽는 꼬리표. 입력창 위 전송 카드가 쓴다. */
  label?: string;
  /**
   * 이 전송이 **동영상인가**. 방 안 '보내는 중' 말풍선(`SendingVideoBubble`)이
   * 이 값만 보고 그릴지 말지를 정한다 — 인라인 경로는 사진·문서도 같은 키를
   * 쓰기 때문에, 이 게이트가 없으면 사진을 보낼 때도 동영상 스켈레톤이 뜬다.
   */
  isVideo?: boolean;
  /** 실패 사유(그대로 사용자에게 보이는 한국어). 있으면 링 대신 재시도 표시. */
  failure?: string;
  /**
   * 이 단계에서 취소가 **실제로 가능한가**. true 일 때만 링이 ✕ 를 그린다.
   * 취소 콜백 자체는 엔트리 밖(모듈 로컬 맵)에 둔다 — 엔트리에 함수를 넣으면
   * 갱신마다 참조가 바뀌어 위 리렌더 규율이 깨진다.
   */
  cancellable?: boolean;
}

/** `start()` 가 받는 초기값 — phase 외에는 전부 선택. */
export type MediaProgressInit = Omit<MediaProgressEntry, 'phase' | 'failure'>;

interface MediaProgressState {
  /** key → 진행 상태. 키 규약은 이 파일 하단의 key 헬퍼 참조. */
  byKey: Map<string, MediaProgressEntry>;
  /** 단계 시작/전환. 이전 엔트리의 failure 는 지워진다(재시도 = 새 시작). */
  start(key: string, phase: MediaProgressPhase, init?: MediaProgressInit): void;
  /**
   * 같은 단계 안에서 비율/바이트만 갱신. 엔트리가 없으면 무시(완료 후 늦게 온 콜백).
   *
   * `bytesDone`/`bytesTotal` 은 **키를 명시하면 undefined 로 지울 수 있다**
   * (`{ bytesDone: undefined }`). 다운로드가 끝나고 복호로 넘어갈 때 이전 단계의
   * 바이트가 그대로 남아 '푸는 중' 밑에 완료된 다운로드 바이트가 계속 찍히던 것을
   * 지우기 위한 통로다.
   */
  update(key: string, patch: Partial<MediaProgressEntry>): void;
  /**
   * 실패로 마감. 엔트리는 남는다 — 링이 '실패 · 재시도' 를 그려야 하기 때문.
   *
   * ⚠️ `update` 와 **같은 규율**로 없는 엔트리는 만들지 않는다. 실패 표시가 필요한
   * 소유자(말풍선·뷰어)가 아직 살아 있으면 엔트리도 살아 있다. 반대로 이미 정리된
   * (완료·취소·언마운트) 키에 늦게 도착한 실패가 엔트리를 **새로 만들면**, 그것을
   * 지울 사람이 아무도 없어 그 메시지를 다시 그릴 때마다 '받는 중 실패' 유령 링이
   * 영구히 덮인다(자동 다운로드가 없는 동영상·문서·대용량 사진은 회복 불가).
   */
  fail(key: string, reason: string): void;
  /** 완료/언마운트 정리. 취소 콜백도 같이 버린다(누수 금지). */
  clear(key: string): void;
  /** 로그아웃·테스트 초기화. */
  clearAll(): void;
  /** 렌더 밖(콜백 안)에서 현재 값을 읽을 때. */
  progressOf(key: string): MediaProgressEntry | null;
  /**
   * 취소 콜백 등록. `cancel` 이 null 이면 등록 해제하고 `cancellable` 도 내린다.
   * 진행률을 만드는 쪽이 "여기는 정말 끊을 수 있다" 고 선언하는 지점이다.
   */
  registerCancel(key: string, cancel: (() => void) | null): void;
  /** 링의 ✕ 가 부른다. 등록된 콜백이 없으면 아무 일도 하지 않는다. */
  cancel(key: string): void;
}

/**
 * 취소 콜백은 스토어 **밖** 에 둔다. 엔트리 안에 함수를 넣으면 `update` 로 엔트리를
 * 새로 만들 때마다 참조가 바뀌어, 그 키를 구독하지 않는 컴포넌트까지 흔들 여지가
 * 생긴다(그리고 함수는 직렬화·비교 대상이 아니다).
 */
const cancelCallbacks = new Map<string, () => void>();

function withEntry(
  byKey: Map<string, MediaProgressEntry>,
  key: string,
  next: MediaProgressEntry,
): Map<string, MediaProgressEntry> {
  const merged = new Map(byKey);
  merged.set(key, next);
  return merged;
}

/**
 * `bytesDone`/`bytesTotal` 처럼 **지울 수도 있어야 하는** 선택 숫자 필드 대입.
 *
 * 키를 아예 안 넘기면 그대로 두고(종전 동작), `{ bytesDone: undefined }` 처럼 키를
 * 명시하면 지운다. 단계가 바뀔 때 이전 단계의 바이트를 남겨 두면 링 밑 보조 문구가
 * '푸는 중' 인데도 완료된 다운로드 바이트를 계속 보여 준다.
 */
function assignOptionalNumber(
  target: MediaProgressEntry,
  field: 'bytesDone' | 'bytesTotal',
  patch: Partial<MediaProgressEntry>,
): void {
  if (!(field in patch)) return;
  const value = patch[field];
  if (value === undefined) delete target[field];
  else target[field] = value;
}

/** 표시에 영향을 주는 필드가 전부 같은가 — `update` 의 no-op 가드. */
function sameEntry(a: MediaProgressEntry, b: MediaProgressEntry): boolean {
  return (
    a.phase === b.phase &&
    a.ratio === b.ratio &&
    a.bytesDone === b.bytesDone &&
    a.bytesTotal === b.bytesTotal &&
    a.label === b.label &&
    a.isVideo === b.isVideo &&
    a.failure === b.failure &&
    a.cancellable === b.cancellable
  );
}

/** ratio 를 [0,1] 로 조인다. null(불확정)은 그대로 통과. */
function clampRatio(ratio: number | null | undefined): number | null {
  if (ratio === null || ratio === undefined) return null;
  if (!Number.isFinite(ratio)) return null;
  return Math.max(0, Math.min(1, ratio));
}

export const useMediaProgressStore = create<MediaProgressState>((set, get) => ({
  byKey: new Map(),

  start(key, phase, init) {
    const entry: MediaProgressEntry = { phase, ratio: clampRatio(init?.ratio ?? null) };
    if (init?.sendScope !== undefined) entry.sendScope = init.sendScope;
    if (init?.bytesDone !== undefined) entry.bytesDone = init.bytesDone;
    if (init?.bytesTotal !== undefined) entry.bytesTotal = init.bytesTotal;
    if (init?.label !== undefined) entry.label = init.label;
    if (init?.isVideo !== undefined) entry.isVideo = init.isVideo;
    if (init?.cancellable === true) entry.cancellable = true;
    set((s) => ({ byKey: withEntry(s.byKey, key, entry) }));
  },

  update(key, patch) {
    const cur = get().byKey.get(key);
    // 완료·취소 뒤에 도착한 콜백이 엔트리를 되살리면 링이 유령처럼 다시 뜬다.
    if (cur === undefined) return;
    const next: MediaProgressEntry = { ...cur };
    if (patch.phase !== undefined) next.phase = patch.phase;
    if ('ratio' in patch) next.ratio = clampRatio(patch.ratio);
    assignOptionalNumber(next, 'bytesDone', patch);
    assignOptionalNumber(next, 'bytesTotal', patch);
    if (patch.label !== undefined) next.label = patch.label;
    if (patch.cancellable !== undefined) next.cancellable = patch.cancellable;
    // 값이 하나도 안 바뀐 갱신은 여기서 끊는다. throttle 의 100ms 규칙은 **상한이
    // 아니라 하한**이라(값이 멈춰 있어도 100ms 마다 통과) 정체 구간에서는 같은
    // 비율이 초당 10번 들어온다. 그때마다 `withEntry` 가 Map 을 통째로 복사하고 새
    // 엔트리를 만들면, 사진 20장이 동시에 내려오는 방은 값 변화 없이 초당 200회
    // Map 복사 + 링 20개 리렌더를 한다.
    if (sameEntry(cur, next)) return;
    set((s) => ({ byKey: withEntry(s.byKey, key, next) }));
  },

  fail(key, reason) {
    const cur = get().byKey.get(key);
    // `update` 와 같은 규율 — 없는 엔트리는 만들지 않는다(위 인터페이스 주석 참조).
    if (cur === undefined) return;
    // 실패하면 더 이상 끊을 것이 없다 — 취소 콜백은 여기서 버린다.
    cancelCallbacks.delete(key);
    const next: MediaProgressEntry = { ...cur, failure: reason };
    delete next.cancellable;
    set((s) => ({ byKey: withEntry(s.byKey, key, next) }));
  },

  clear(key) {
    cancelCallbacks.delete(key);
    set((s) => {
      if (!s.byKey.has(key)) return s;
      const merged = new Map(s.byKey);
      merged.delete(key);
      return { byKey: merged };
    });
  },

  clearAll() {
    cancelCallbacks.clear();
    set((s) => (s.byKey.size === 0 ? s : { byKey: new Map() }));
  },

  progressOf(key) {
    return get().byKey.get(key) ?? null;
  },

  registerCancel(key, cancel) {
    if (cancel === null) {
      cancelCallbacks.delete(key);
      const cur = get().byKey.get(key);
      if (cur === undefined || cur.cancellable !== true) return;
      const next: MediaProgressEntry = { ...cur };
      delete next.cancellable;
      set((s) => ({ byKey: withEntry(s.byKey, key, next) }));
      return;
    }
    cancelCallbacks.set(key, cancel);
    const cur = get().byKey.get(key);
    if (cur === undefined || cur.cancellable === true) return;
    set((s) => ({ byKey: withEntry(s.byKey, key, { ...cur, cancellable: true }) }));
  },

  cancel(key) {
    const fn = cancelCallbacks.get(key);
    if (fn === undefined) return;
    cancelCallbacks.delete(key);
    try {
      fn();
    } catch {
      // 취소는 best-effort — 실패해도 UI 는 정리한다.
    }
    get().clear(key);
  },
}));

/**
 * 내 키 하나만 구독한다. 다른 전송이 갱신돼도 이 훅은 같은 참조를 돌려주므로
 * 리렌더가 일어나지 않는다 (위 "리렌더 규율").
 *
 * @param key null 이면 항상 null — 조건부 훅 호출을 피하려고 null 을 허용한다.
 */
export function useMediaProgress(key: string | null): MediaProgressEntry | null {
  return useMediaProgressStore((s) => (key === null ? null : (s.byKey.get(key) ?? null)));
}

/** 키만 구독하므로 진행률이 바뀔 때마다 채팅 화면 전체를 다시 그리지 않는다. */
export function useMediaSendProgressKey(
  scope: string | undefined,
  localKey: string | null,
): string | null {
  return useMediaProgressStore((s) => {
    if (scope === undefined) return localKey !== null && s.byKey.has(localKey) ? localKey : null;
    for (const [key, entry] of s.byKey) {
      if (entry.sendScope === scope) return key;
    }
    return null;
  });
}

/** 같은 상대의 일반·비밀방, 다른 계정의 업로드가 섞이지 않게 한다. */
export function mediaSendScope(authorId: string, conversationId: string, secret = false): string {
  return JSON.stringify([authorId, secret ? 'secret' : 'normal', conversationId]);
}

// ---------------------------------------------------------------------------
// key 규약
// ---------------------------------------------------------------------------

/**
 * 받는 쪽 인라인 미디어 — 키는 **봉투 messageId 의 hex** 다.
 *
 * 말풍선이 그리는 row 의 `messageId` 와 정확히 같은 값이라, 같은 메시지를 두 화면
 * (스레드 말풍선 + 전체화면 뷰어/비밀 모달)이 동시에 보고 있어도 링이 하나로 묶인다.
 *
 * ## 4방 링 커버리지 (오해 방지 · 2026-08-09)
 *
 * 키가 같다고 **링이 뜨는 자리**까지 같지는 않다. 링은 "전송이 있을 때" 만 뜨고,
 * 전송을 시작하는 주체가 방마다 다르다:
 *
 *   - 일반 1:1 · 일반 그룹 → 말풍선이 직접 받는다(자동 다운로드 · 탭). 그래서
 *     **말풍선 안 링**이 정상 경로다(사진·동영상은 프레임 위 오버레이, 문서·음성은
 *     카드 왼쪽 작은 링).
 *   - 비밀 1:1 · 비밀 그룹 → 말풍선은 `previewOnly` 라 **절대 받지 않는다**
 *     (`shouldAutoDownloadMedia` 가 previewOnly 를 먼저 false 로 끊는다). 복호된 평문이
 *     목록에 깔리는 것 자체가 그 방의 전제와 어긋나기 때문이다. 실제 전송은 탭해서
 *     여는 `SecretMediaModal`(전체화면)이 시작하므로, **비밀방의 링은 뷰어 링**이다.
 *     그 시점의 말풍선 링은 같은 값을 들고 있지만 모달에 완전히 가려져 보이지 않는다.
 *
 * 즉 "4방 전부 링" 은 맞지만 "4방 전부 말풍선 안 링" 은 아니다 — 비밀 두 방은 설계상
 * 뷰어 링이다. 보내는 쪽(암호화 중 → 올리는 중)은 4방 모두 입력창 위 전송 카드가 쓴다.
 */
export function mediaReceiveProgressKey(messageIdHex: string): string {
  return `recv:${messageIdHex}`;
}

/**
 * 대용량 동영상(블롭) **재생** 경로 — 키는 서버 `media_id` 다. 봉투 messageId 가
 * 아니라 media_id 인 이유: 같은 블롭을 여러 화면(말풍선 카드 · 전체화면 플레이어)이
 * 같은 전송으로 봐야 하기 때문이다.
 */
export function mediaBlobProgressKey(mediaId: string): string {
  return `blob:${mediaId}`;
}

/**
 * 같은 블롭의 **저장(갤러리)** 경로 — 재생과 **다른 키**를 쓴다.
 *
 * 예전엔 둘이 같은 키를 공유했는데, 뷰어에서 [저장]과 재생 다운로드는 형제로 동시에
 * 살아 있을 수 있다. 그래서 (1) 저장이 `start` 하면 '푸는 중 80%' 이던 재생 링이
 * '받는 중 0%' 로 되감기고, (2) 먼저 끝난 쪽의 `clear` 가 **아직 도는 쪽의 엔트리까지**
 * 지워 상대 링이 영구히 사라졌다(이후 `update` 는 부재 가드에 막힌다). 전송이 둘이면
 * 링도 둘이다.
 */
export function mediaBlobSaveProgressKey(mediaId: string): string {
  return `blob:${mediaId}:save`;
}

/**
 * 보내는 쪽 — 서버 messageId 가 **아직 없다.** 인라인 경로는 봉인 전에 16B messageId 를
 * 만들지만(그 hex 를 그대로 써도 된다), 대용량 경로는 본문 문자열만 돌려주고 messageId 를
 * 전송 단계가 새로 만든다. 그래서 전송 진행률은 클라이언트 로컬 키를 쓴다.
 */
export function mediaSendProgressKey(localId: string): string {
  return `send:${localId}`;
}

let sendKeySeq = 0;

/** 전송 1건마다 유일한 로컬 키. 같은 방에서 두 전송이 겹쳐도 링이 섞이지 않는다. */
export function newMediaSendProgressKey(): string {
  sendKeySeq += 1;
  return mediaSendProgressKey(`${Date.now().toString(36)}-${sendKeySeq}`);
}

// ---------------------------------------------------------------------------
// throttle (순수 함수 — 컴포넌트 렌더 없이 단위 테스트한다)
// ---------------------------------------------------------------------------

export interface ProgressThrottleOptions {
  /** 몇 % 단위로 통과시킬지. 기본 2%. */
  stepPct?: number;
  /** 비율이 거의 안 움직여도 이 간격이 지나면 한 번 통과. 기본 100ms. */
  intervalMs?: number;
  /** 테스트 주입용 시계. */
  now?: () => number;
}

/**
 * "지금 이 비율을 스토어에 반영할까?" 를 판정하는 게이트.
 *
 * 네이티브 업로드/다운로드 콜백은 초당 수십 번 오고, 청크 루프는 청크마다 온다.
 * 그대로 setState 하면 큰 파일에서 렌더가 진행을 못 따라잡는다
 * (`use-normal-large-video-send` 가 이미 1% 스로틀로 같은 문제를 처리하고 있었다).
 *
 * 규칙: 첫 호출 · 2% 버킷이 바뀔 때 · 100ms 가 지날 때는 통과.
 * **완료(1.0)는 무조건 통과** — 마지막 프레임을 삼키면 링이 98% 에서 멈춘 채 사라진다.
 *
 * ⚠️ 100ms 규칙은 **상한이 아니라 하한**이다(OR 조건). 값이 전혀 안 움직여도 100ms
 * 마다 통과시키는 건 정체 구간에서 링이 살아 있음을 보이려는 의도지만, 그대로 두면
 * 값이 같은 갱신이 계속 스토어에 닿는다. 그 뒤처리는 스토어의 `update` no-op 가드가
 * 한다 — 값이 그대로면 Map 복사도 리렌더도 일어나지 않는다.
 *
 * 단계마다 새로 만들어 쓴다(단계가 바뀌면 버킷도 0 부터 다시 세야 한다).
 */
export function createProgressThrottle(
  options?: ProgressThrottleOptions,
): (ratio: number) => boolean {
  const stepPct = options?.stepPct ?? 2;
  const intervalMs = options?.intervalMs ?? 100;
  const now = options?.now ?? Date.now;
  let lastBucket = -1;
  let lastAt = -Infinity;
  let seen = false;
  return (ratio: number): boolean => {
    const clamped = clampRatio(ratio) ?? 0;
    const at = now();
    if (!seen) {
      seen = true;
      lastBucket = Math.floor((clamped * 100) / stepPct);
      lastAt = at;
      return true;
    }
    if (clamped >= 1) {
      lastBucket = Math.floor(100 / stepPct);
      lastAt = at;
      return true;
    }
    const bucket = Math.floor((clamped * 100) / stepPct);
    if (bucket !== lastBucket || at - lastAt >= intervalMs) {
      lastBucket = bucket;
      lastAt = at;
      return true;
    }
    return false;
  };
}
