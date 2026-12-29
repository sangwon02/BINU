/**
 * ct_double Pending Store · Phase D · K_author 미도착 시 임시 보관
 *
 * ## 목적
 *
 * Bob 이 · Alice ct_double 수신 · Alice K_author 없음 (자석 뗌 · BG flush 후 등)
 * · Signal 복호 시도조차 안 하고 · ct_double 을 · 여기 큐에 보관. Alice 자석 복
 * 귀 → K_author 도착 → 다음 서버 재전송 시 · 정상 처리 (또는 미래 · 명시적 drain).
 *
 * ## Race window 구조적 폐쇄
 *
 * 이 큐에 들어가 있는 동안 · 평문은 · 앱 RAM 어디에도 · 생성되지 않는다. Signal
 * ratchet 도 · 앞으로 · 가지 않는다 (recv 시도 자체 안 함).
 *
 * ## MVP 정책 · 복구 경로
 *
 * **Primary 복구 · 서버 재전송.** WS 프레임 NO-ACK → 서버가 · 재전송 큐에 유지 →
 * 다음 subscribe drain 시 · 재발송. K_author 있으면 · 그때 정상 처리 · ACK.
 *
 * **Optional 최적화 (미배선) · 명시적 drain.** K_author 획득 hook 에서 · 이 큐를
 * · `drainByAuthor` 하고 · 재 processDelivery. 서버 재전송보다 빠른 UX. 후속 이슈로
 * 배선 예정 (설계 · `docs/PHASE_D_WIRE_KAUTHOR_WRAP.md` §6).
 *
 * ## 저장 위치
 *
 * MVP · 인메모리 Map. 세션 재시작 시 · 소실 (서버 재전송이 · 자연 복구). 후속 ·
 * SQLCipher `messages.db` (K_seal 파생 vault key) · 영속 저장 가능.
 *
 * ## Ack 정책
 *
 * 큐 enqueue 시 · WS 프레임 · **NO-ACK**. 서버는 · 재전송 계속. 기존 ·
 * `secretSessionStore` 미준비 상태의 동일한 fail-closed 규율 (normal-message-ws.ts
 * 참고).
 *
 * ## Zeroize
 *
 * ct_double 자체는 · 이미 · K_author 봉인 상태 (평문 없음) · 큐에서 · pop 후
 * · 별도 zeroize 불요 · GC 처리.
 */

export interface CtDoublePendingEntry {
  /** 작성자 · ct_double 봉인 열쇠 소유자 · peekAuthorIdFromCtDouble 결과와 같음. */
  authorId: string;
  /** 봉인된 wire 그대로 (K_author 로 unwrap 필요). */
  ctDouble: Uint8Array;
  /** 서버 receipt · K_author 도착 후 drain · 처리 성공 시 · 이 값으로 ackDelivery. */
  receiptId: string;
  /** ms epoch · 관측/디버깅. */
  enqueuedAt: number;
  /**
   * Phase D · 그룹 프레임 · 그룹 K_author 조회에 필요. 1:1 은 미제공.
   * 관측/디버깅 · 라우팅용 · drain API 는 authorId 축 유지 (같은 authorId 그룹 여러 개
   * 이면 · 실제 처리는 unwrap 시도 · 성공만 pop).
   */
  groupId?: string;
}

export interface CtDoublePendingStore {
  /** 큐에 · 프레임 · 추가. 같은 receiptId · 중복 · 무해 (Map 축은 authorId 이므로 append). */
  enqueue(entry: CtDoublePendingEntry): void;
  /** 특정 작성자 · 큐 · 전량 · pop 후 · 반환 (Map 에서 · 그 authorId · 제거). */
  drainByAuthor(authorId: string): CtDoublePendingEntry[];
  /** 특정 작성자 · 큐 · 크기 · peek (drain 없음). */
  sizeByAuthor(authorId: string): number;
  /** 전체 · 큐 · 크기. */
  size(): number;
  /** 큐 · 전량 · 삭제 (로그아웃 · 앱 종료 등). */
  clear(): void;
}

/**
 * 인메모리 · MVP 구현. 프로세스 종료 시 소실. K_author 도착 · NO-ACK 서버 재전송
 * · 두 경로로 · 복구.
 */
export function createInMemoryCtDoublePendingStore(): CtDoublePendingStore {
  const queues = new Map<string, CtDoublePendingEntry[]>();

  return {
    enqueue(entry) {
      const list = queues.get(entry.authorId);
      if (list === undefined) {
        queues.set(entry.authorId, [entry]);
      } else {
        list.push(entry);
      }
    },
    drainByAuthor(authorId) {
      const list = queues.get(authorId);
      if (list === undefined) return [];
      queues.delete(authorId);
      return list;
    },
    sizeByAuthor(authorId) {
      return queues.get(authorId)?.length ?? 0;
    },
    size() {
      let total = 0;
      for (const list of queues.values()) total += list.length;
      return total;
    },
    clear() {
      queues.clear();
    },
  };
}

/**
 * 모듈 · 싱글톤 · 인스턴스. WS 수신 handler · KAUTHOR_RESPONSE dispatcher · 양쪽에서
 * · 참조. 로그아웃 · signOut cleanup · `clear` 호출.
 */
let singleton: CtDoublePendingStore | null = null;

export function getCtDoublePendingStore(): CtDoublePendingStore {
  if (singleton === null) {
    singleton = createInMemoryCtDoublePendingStore();
  }
  return singleton;
}

/** 테스트 · 격리 · 신규 인스턴스로 · 교체. */
export function resetCtDoublePendingStore(): void {
  singleton = createInMemoryCtDoublePendingStore();
  delete replayHandlers.oneToOne;
  delete replayHandlers.group;
  // DAO pending flusher 도 함께 — 안 지우면 앞 테스트가 등록한 flusher 가 다음
  // 테스트의 notifyKAuthorArrived 에서 되살아난다.
  delete pendingInsertFlushers.oneToOne;
  delete pendingInsertFlushers.group;
}

// ── K_author 도착 · pending drain hook ───────────────────────────────────────
//
// 서버 재전송이 · primary 복구 경로이지만 · 재전송 간격 (5-30초) 만큼 · UX 지연.
// K_author 획득 순간 · 즉시 drain + re-process 하면 · 지연 제거.
//
// 아키텍처 · 관측자 패턴 · pending store 는 · replay 함수만 알고 · 실제 재처리는
// · caller (WS subscription) 가 · registerReplayHandler 로 · 주입. K_author 획득
// 훅 (k-author-session-store · group-kauthor-session-store) 은 · 획득 성공 후 ·
// notifyKAuthorArrived(authorId) · 호출 · pending store 는 · 큐 drain 후 · 등록된
// replay 함수를 · 각 entry 에 대해 · 호출.
//
// 실패 처리 · replay 자체가 throw · onError · 큐 다시 넣지 않음 · 서버 재전송이
// · 최후 안전망. 결과 · Hook 성공 시 · 즉시 · Hook 실패 시 · 서버 재전송으로 fallback.

/**
 * pending entry 를 · 정상 WS 이벤트처럼 · 재처리하는 함수. WS subscription 이
 * · 등록. `oneToOne` 은 1:1 subscription 이 · `group` 은 그룹 subscription 이 등록.
 * notifyKAuthorArrived · 각 entry.groupId 유무로 · 라우팅.
 */
export type CtDoubleReplayHandler = (entry: CtDoublePendingEntry) => Promise<void>;

const replayHandlers: { oneToOne?: CtDoubleReplayHandler; group?: CtDoubleReplayHandler } = {};

/**
 * K_author 도착 hook 이 · pending entry 를 · 실제로 · 재처리하는 방법을 · 주입.
 * WS subscription 초기화 시 · 1회 호출.
 *
 * @param kind 'oneToOne' (정상 1:1 subscription) or 'group' (그룹 subscription)
 */
export function registerCtDoubleReplayHandler(
  kind: 'oneToOne' | 'group',
  handler: CtDoubleReplayHandler,
): void {
  replayHandlers[kind] = handler;
}

/** 테스트 · 격리용 · 등록 해제. */
export function clearCtDoubleReplayHandlers(): void {
  delete replayHandlers.oneToOne;
  delete replayHandlers.group;
  delete pendingInsertFlushers.oneToOne;
  delete pendingInsertFlushers.group;
}

/**
 * **DAO 안쪽 pending 큐**를 비우는 함수. 위 replay handler 와는 다른 큐다.
 *
 * 큐가 둘인 이유: ct_double 을 못 연 프레임(이 파일의 큐)과, Signal 복호까지는 됐지만
 * K_author 가 없어 재봉인을 못 한 메시지(DAO 안쪽 큐)는 실패 지점이 다르다.
 *
 * ⚠️ 예전엔 DAO 큐를 비우는 `flushPendingForAuthor` 가 **수신 catch 블록 안에서만**
 * 불렸다. 그 안의 인라인 재시도(0·2·5초)가 실패하면 메시지는 RAM 큐에 남고, 그 뒤
 * K_author 가 relay 로 도착해도 **아무도 큐를 꺼내지 않았다.** 서버 재전송이 최후
 * 안전망이라고 적혀 있었지만 서버는 WS 접속 순간에만 drain 하므로, 앱이 계속 켜져
 * 있으면 그 메시지는 영영 화면에 안 뜬다 (2026-08-16).
 */
export type PendingInsertFlusher = (authorId: string) => Promise<number>;

const pendingInsertFlushers: { oneToOne?: PendingInsertFlusher; group?: PendingInsertFlusher } = {};

/** K_author 도착 시 DAO pending 큐를 비우는 방법을 주입. subscription 초기화에서 1회. */
export function registerPendingInsertFlusher(
  kind: 'oneToOne' | 'group',
  flusher: PendingInsertFlusher,
): void {
  pendingInsertFlushers[kind] = flusher;
}

/**
 * K_author 도착 시 · 호출. 큐 drain + entry.groupId 로 라우팅 · 각 entry 재처리.
 * handler 미등록 (kind 별) · 조용히 no-op (서버 재전송으로 fallback).
 *
 * @returns 처리한 entry 수 (0 이면 · 큐 비어있음 or 라우팅된 handler 미등록)
 */
export async function notifyKAuthorArrived(authorId: string): Promise<number> {
  // ⚠️ DAO pending 큐를 **먼저, 그리고 무조건** 비운다 (2026-08-16).
  // 아래 ct_double 큐가 비어 있어도 DAO 큐에는 남아 있을 수 있다 — 실패 지점이 다른
  // 별개 큐다. 예전엔 `entries.length === 0` 에서 곧바로 return 해 버려서, K_author 가
  // 뒤늦게 도착해도 DAO 큐가 그대로 남았고 그 메시지는 영영 화면에 안 떴다.
  for (const flusher of [pendingInsertFlushers.oneToOne, pendingInsertFlushers.group]) {
    if (flusher === undefined) continue;
    try {
      await flusher(authorId);
    } catch (err) {
      // 한쪽이 실패해도 나머지는 돌린다 — 다음 도착에서 다시 시도된다.
      console.warn(
        `[ct-double-pending-store] pending insert flush failed · author=${authorId}`,
        err,
      );
    }
  }

  const store = getCtDoublePendingStore();
  const entries = store.drainByAuthor(authorId);
  if (entries.length === 0) return 0;
  let processed = 0;
  for (const entry of entries) {
    const handler = entry.groupId !== undefined ? replayHandlers.group : replayHandlers.oneToOne;
    if (handler === undefined) {
      // handler 미등록 · entry 다시 큐에 · 서버 재전송에 위임.
      store.enqueue(entry);
      continue;
    }
    try {
      await handler(entry);
      processed += 1;
    } catch (err) {
      // replay 실패 · 서버 재전송 fallback · 로그만 · entry 재큐잉 안 함.
      if (typeof __DEV__ !== 'undefined' && __DEV__) {
        // eslint-disable-next-line no-console
        console.warn(
          `[ct-double-pending-store] replay failed · author=${authorId} · receipt=${entry.receiptId}`,
          err,
        );
      }
    }
  }
  return processed;
}
