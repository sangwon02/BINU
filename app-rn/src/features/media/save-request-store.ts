import { create } from 'zustand';

/**
 * Secret-media save (gallery-download) approval coordinator.
 *
 * Ports the legacy `DownloadRequestCoordinator.kt` (app/.../media/download) —
 * receiver taps [저장] on the viewer → owner sees a banner → [허용] / [거부] /
 * 30-second timeout. Signals flow through `POST /signals` (server relays as WS
 * `signal` frames to room members), so the state is volatile and lives only in
 * RAM. One request per (mediaMessageId), replaced on re-request with a new
 * requestId; stale responses (older requestId) are ignored.
 */

export const SAVE_SIGNAL = {
  request: 'secret_media_save_request',
  response: 'secret_media_save_response',
} as const;

export const SAVE_DECISION = {
  accept: 'accept',
  deny: 'deny',
  expired: 'expired',
} as const;
export type SaveDecision = (typeof SAVE_DECISION)[keyof typeof SAVE_DECISION];

/** Banner counts down 30s from the moment the owner opens the room. */
export const SAVE_BANNER_TIMEOUT_MS = 30_000;
/** Fallback so the requester never spins forever if the owner is offline. */
export const SAVE_REQUESTER_MAX_WAIT_MS = 120_000;

export const SAVE_REQUEST_STATE = {
  idle: 'IDLE',
  waiting: 'WAITING',
  approved: 'APPROVED',
  denied: 'DENIED',
  expired: 'EXPIRED',
} as const;
export type SaveRequestState = (typeof SAVE_REQUEST_STATE)[keyof typeof SAVE_REQUEST_STATE];

export interface OutgoingSaveRequest {
  requestId: string;
  mediaMessageId: string;
  conversationId: string;
  state: SaveRequestState;
  startedAtMs: number;
}

export interface IncomingSaveRequest {
  requestId: string;
  mediaMessageId: string;
  conversationId: string;
  requester: string;
  /**
   * 요청 대상의 파일명(요청자가 `file_name` 으로 실어 보낸 값, 없을 수 있음).
   *
   * 배너가 "사진 저장을 요청" 으로만 떠서, 방에 사진과 문서가 섞여 있으면 방장은
   * 무엇을 허용하는지 모르는 채 판단해야 했다. 승인 결정에 필요한 정보라 신호에
   * 같이 싣는다 — E2E 본문이 아니라 relay 신호라 서버가 파일명을 보게 되는 점은
   * 감수한 트레이드오프이며, 실제 바이트/키는 여전히 서버에 없다.
   */
  fileName?: string;
  /** 0 while the owner hasn't yet opened the room; then the 30s countdown starts. */
  bannerShownAtMs: number;
}

/**
 * 이미 처리한(응답했거나 만료된) 요청 id 를 기억하는 개수.
 *
 * 왜 필요한가 — 서버는 WS push 로 신호를 보내면서 `delivered_at` 을 **일부러 안 찍는다**
 * (확정 배달은 `GET /pending`). 그런데 라이브 비밀 스레드는 그 따라잡기를 쓰지 않아서,
 * 저장 요청 신호가 큐에 미배달로 남아 **WS 를 다시 붙일 때마다 재생**된다. 그러면
 * 방장 화면에는 "요청한 적 없는데 상대가 저장을 요청했다" 는 배너가 계속 뜬다.
 * 서버 쪽 수명도 줄였지만(3분), 그 안에서도 재접속마다 반복되므로 여기서 한 번 본
 * 요청은 다시 띄우지 않는다.
 */
const HANDLED_HISTORY_MAX = 200;

interface SaveRequestStoreState {
  outgoing: Map<string, OutgoingSaveRequest>;
  incoming: Map<string, IncomingSaveRequest>;
  /** 처리 끝난 요청 id — 재생된 신호를 걸러 낸다(오래된 것부터 버린다). */
  handledRequestIds: string[];

  /** Requester: create/replace an outgoing entry with a new requestId. */
  createOutgoing(vars: {
    requestId: string;
    conversationId: string;
    mediaMessageId: string;
    nowMs: number;
  }): void;
  /** Requester: server responded → transition to APPROVED / DENIED / EXPIRED. */
  applyResponse(vars: { requestId: string; mediaMessageId: string; decision: string }): void;
  /** Requester: user acknowledged the resolved state → free the entry for re-request. */
  clearOutgoing(mediaMessageId: string): void;

  /** Owner: an incoming request signal arrived → track it (banner is deferred). */
  addIncoming(vars: {
    requestId: string;
    conversationId: string;
    mediaMessageId: string;
    requester: string;
    fileName?: string | undefined;
  }): void;
  /** Owner: banner is now visible on the room → begin the 30s countdown. */
  markBannerShown(conversationId: string, nowMs: number): void;
  /** Owner: consume + remove the entry (caller then dispatches the response signal). */
  consumeIncoming(requestId: string): IncomingSaveRequest | null;
  /** Owner: bulk drop everything tied to a conversation (module-off / room-leave). */
  clearConversation(conversationId: string): void;

  /** Tick: transition expired banners / requester max-wait to EXPIRED. */
  tick(nowMs: number): { expiredIncoming: IncomingSaveRequest[] };
}

/** 처리 이력에 id 를 밀어 넣는다(중복 없이 · 상한 초과분은 오래된 것부터 버린다). */
function rememberHandled(history: string[], ids: string[]): string[] {
  const fresh = ids.filter((id) => !history.includes(id));
  if (fresh.length === 0) return history;
  const next = [...history, ...fresh];
  return next.length > HANDLED_HISTORY_MAX ? next.slice(next.length - HANDLED_HISTORY_MAX) : next;
}

export const useSaveRequestStore = create<SaveRequestStoreState>()((set, get) => ({
  outgoing: new Map(),
  incoming: new Map(),
  handledRequestIds: [],

  createOutgoing({ requestId, conversationId, mediaMessageId, nowMs }) {
    set((state) => {
      const next = new Map(state.outgoing);
      next.set(mediaMessageId, {
        requestId,
        mediaMessageId,
        conversationId,
        state: SAVE_REQUEST_STATE.waiting,
        startedAtMs: nowMs,
      });
      return { outgoing: next };
    });
  },

  applyResponse({ requestId, mediaMessageId, decision }) {
    set((state) => {
      const current = state.outgoing.get(mediaMessageId);
      // Stale response (different requestId) — ignore. Re-request would race.
      if (!current || current.requestId !== requestId) return state;
      const nextState: SaveRequestState =
        decision === SAVE_DECISION.accept
          ? SAVE_REQUEST_STATE.approved
          : decision === SAVE_DECISION.deny
            ? SAVE_REQUEST_STATE.denied
            : SAVE_REQUEST_STATE.expired;
      const next = new Map(state.outgoing);
      next.set(mediaMessageId, { ...current, state: nextState });
      return { outgoing: next };
    });
  },

  clearOutgoing(mediaMessageId) {
    set((state) => {
      if (!state.outgoing.has(mediaMessageId)) return state;
      const next = new Map(state.outgoing);
      next.delete(mediaMessageId);
      return { outgoing: next };
    });
  },

  addIncoming({ requestId, conversationId, mediaMessageId, requester, fileName }) {
    set((state) => {
      // 재생된 신호 방어 — 이미 답했거나 만료시킨 요청은 다시 띄우지 않는다.
      if (state.handledRequestIds.includes(requestId)) return state;
      // 아직 답하지 않은 같은 요청이 또 왔다면 그대로 둔다. 덮어쓰면 `bannerShownAtMs`
      // 가 0 으로 돌아가 30초 카운트다운이 재접속마다 처음부터 다시 시작한다.
      if (state.incoming.has(requestId)) return state;
      const next = new Map(state.incoming);
      const entry: IncomingSaveRequest = {
        requestId,
        mediaMessageId,
        conversationId,
        requester,
        bannerShownAtMs: 0,
      };
      if (fileName !== undefined && fileName.length > 0) entry.fileName = fileName;
      next.set(requestId, entry);
      return { incoming: next };
    });
  },

  markBannerShown(conversationId, nowMs) {
    set((state) => {
      let changed = false;
      const next = new Map(state.incoming);
      for (const [id, req] of next) {
        if (req.conversationId === conversationId && req.bannerShownAtMs === 0) {
          next.set(id, { ...req, bannerShownAtMs: nowMs });
          changed = true;
        }
      }
      if (!changed) return state;
      return { incoming: next };
    });
  },

  consumeIncoming(requestId) {
    const current = get().incoming.get(requestId) ?? null;
    if (!current) return null;
    set((state) => {
      const next = new Map(state.incoming);
      next.delete(requestId);
      return {
        incoming: next,
        handledRequestIds: rememberHandled(state.handledRequestIds, [requestId]),
      };
    });
    return current;
  },

  clearConversation(conversationId) {
    set((state) => {
      let changed = false;
      const incoming = new Map(state.incoming);
      const dropped: string[] = [];
      for (const [id, req] of incoming) {
        if (req.conversationId === conversationId) {
          incoming.delete(id);
          dropped.push(id);
          changed = true;
        }
      }
      const outgoing = new Map(state.outgoing);
      for (const [id, req] of outgoing) {
        if (req.conversationId === conversationId && req.state === SAVE_REQUEST_STATE.waiting) {
          outgoing.set(id, { ...req, state: SAVE_REQUEST_STATE.expired });
          changed = true;
        }
      }
      if (!changed) return state;
      // 버린 요청도 '처리함' 으로 남긴다 — 안 그러면 큐가 그대로 재생해 되살아난다.
      return {
        incoming,
        outgoing,
        handledRequestIds: rememberHandled(state.handledRequestIds, dropped),
      };
    });
  },

  tick(nowMs) {
    const expiredIncoming: IncomingSaveRequest[] = [];
    let incomingChanged = false;
    const nextIncoming = new Map(get().incoming);
    for (const [id, req] of nextIncoming) {
      if (req.bannerShownAtMs > 0 && nowMs - req.bannerShownAtMs >= SAVE_BANNER_TIMEOUT_MS) {
        expiredIncoming.push(req);
        nextIncoming.delete(id);
        incomingChanged = true;
      }
    }
    let outgoingChanged = false;
    const nextOutgoing = new Map(get().outgoing);
    for (const [id, req] of nextOutgoing) {
      if (
        req.state === SAVE_REQUEST_STATE.waiting &&
        nowMs - req.startedAtMs >= SAVE_REQUESTER_MAX_WAIT_MS
      ) {
        nextOutgoing.set(id, { ...req, state: SAVE_REQUEST_STATE.expired });
        outgoingChanged = true;
      }
    }
    // Never touch state (or subscribers) when nothing changed — the banner
    // countdown re-renders via its own local `now` state, not the store.
    if (!incomingChanged && !outgoingChanged) return { expiredIncoming };
    set((state) => ({
      ...(incomingChanged ? { incoming: nextIncoming } : {}),
      ...(outgoingChanged ? { outgoing: nextOutgoing } : {}),
      // 만료시킨 요청은 다시 띄우지 않는다 — 큐 재생으로 되살아나면 30초 배너가
      // 재접속마다 반복된다.
      ...(incomingChanged
        ? {
            handledRequestIds: rememberHandled(
              state.handledRequestIds,
              expiredIncoming.map((req) => req.requestId),
            ),
          }
        : {}),
    }));
    return { expiredIncoming };
  },
}));

/** Convenience selector: the requester's entry for a given media message, or null. */
export function selectOutgoingFor(
  state: SaveRequestStoreState,
  mediaMessageId: string,
): OutgoingSaveRequest | null {
  return state.outgoing.get(mediaMessageId) ?? null;
}

/** Convenience selector: incoming requests for a given room (owner side). */
export function selectIncomingForRoom(
  state: SaveRequestStoreState,
  conversationId: string,
): IncomingSaveRequest[] {
  const out: IncomingSaveRequest[] = [];
  for (const req of state.incoming.values()) {
    if (req.conversationId === conversationId) out.push(req);
  }
  return out;
}
