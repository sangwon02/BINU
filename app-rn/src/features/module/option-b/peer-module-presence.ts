/**
 * Option B · 상대 **모듈 부착 여부** · 앱 RAM 레지스트리 · Phase 2.
 *
 * ## 왜 필요한가 (2026-07-29)
 *
 * 비밀 채팅 헤더의 presence 점은 `peer-presence.ts` 가 WS `signal` 프레임의
 * `module_heartbeat` / `module_off` 로 그리게 돼 있다. 그런데 Option B 이관 뒤로
 * 그 두 프레임을 **아무도 안 보낸다**:
 *   - `software-module-session.ts` · `connect()` 에서 15초 WS heartbeat 제거
 *   - `module-session-provider.ts` · `BleModuleSession`(다른 유일한 발신자) 생성 금지
 * 그래서 상대가 자석을 뗐다 붙여도 헤더는 **영영 안 바뀌었다**. 들어오는 신호는
 * `room_active` / `room_inactive` 뿐인데 그건 "대화창에 있나" 지 "모듈이 붙었나" 가
 * 아니다.
 *
 * 정작 모듈 상태는 **다른 소켓**(`/kauthor/relay`)으로 이미 실시간 도착하고 있다:
 *   - `revoke_kauthor`  · 상대 모듈 떨어짐 (자석 뗌 / BLE 끊김)
 *   - `restore_kauthor` · 상대 모듈 다시 붙음 (Mutual Auth 완결)
 * `kauthor-relay-dispatcher` 가 이 프레임을 K_author 캐시에만 반영하고 UI presence
 * 로는 넘기지 않았다. 이 스토어가 그 다리다 — 프레임 도착 즉시(비동기 릴레이 왕복을
 * 기다리지 않고) 헤더가 바뀐다.
 *
 * ## P2-CD Step 6 (2026-08-03) · peer 축 재배선
 *
 * 원 · roomId · 축 · → · peerId. 비밀 1:1 은 · 서버 방 개념 없이 · peer 축이라 · 이 · 스토어
 * · 도 · 같은 축으로 · 이관 (event `peerIds` · entry `peers` · read/hook 은 · peerId).
 * scope 문자열 값 (`'room'`) 은 · 안정성 · 위해 · 유지 (동시 접속 표시용 하나뿐이라
 * · 값 자체 재해석 없음).
 *
 * ## 보안 · 이 값은 게이트가 아니다
 *
 * 여기 담기는 건 **표시용** 상태다. 실제 열람 가부는 `k-author-session-store` 의
 * K_author 캐시가 결정하고, 그건 모듈 왕복 + Ed25519 서명 검증을 거친다. 이 스토어를
 * 위조해도 잠긴 말풍선은 열리지 않는다. 반대 방향으로만 세게 잡는다 — fail-closed 를
 * 위해 `detached` 는 어떤 신호보다 우선한다(`readPeerModuleState`).
 *
 * ## 순수 로직 분리 (RNTL #16)
 *
 * 이 레포는 컴포넌트를 테스트에서 렌더할 수 없다. 판정은 전부 순수 함수
 * (`reducePeerModulePresence` · `readPeerModuleState`) 에 두고 스토어는 얇게 감싸기만
 * 한다.
 */

import { create } from 'zustand';

/** 상대 모듈이 지금 붙어 있는지에 대한 우리 쪽 판정. */
export const PEER_MODULE_STATE = {
  attached: 'attached',
  detached: 'detached',
  unknown: 'unknown',
} as const;
export type PeerModuleState = (typeof PEER_MODULE_STATE)[keyof typeof PEER_MODULE_STATE];

/** 신호의 적용 범위. */
export const PEER_MODULE_SCOPE = {
  /** 기기 단위 · 자석 뗌/붙임 · 그 사람의 모든 peer 관계에 동시 적용. */
  device: 'device',
  /**
   * peer 단위 · 동시 접속(copresence) · 프레임의 `peer_ids` 에만 적용.
   * P2-CD Step 6 · 원 이름 `room` · peer 축 재배선 이후에도 · scope 값 자체는 · wire
   * 프로토콜 · API surface · 안정성 · 위해 · 문자열 그대로 유지.
   */
  room: 'room',
} as const;
export type PeerModuleScope = (typeof PEER_MODULE_SCOPE)[keyof typeof PEER_MODULE_SCOPE];

export interface PeerModulePresenceEvent {
  authorId: string;
  /**
   * `scope='room'` 일 때만 의미가 있다. device 범위면 무시된다.
   *
   * P2-CD Step 6 · 원 · `roomIds` · → · `peerIds` (WS · `peer_ids` 필드). 값은 · peer
   * user id 배열.
   */
  peerIds: readonly unknown[];
  attached: boolean;
  scope: PeerModuleScope;
}

export interface PeerModulePresenceEntry {
  /** 기기 단위 판정. */
  device: PeerModuleState;
  /**
   * peer 단위 판정 (peerId → state). device 판정이 바뀌면 통째로 비워진다.
   *
   * P2-CD Step 6 · 원 · `rooms` · → · `peers`. key 는 · peer user id.
   */
  peers: Readonly<Record<string, PeerModuleState>>;
}

export type PeerModulePresenceMap = Readonly<Record<string, PeerModulePresenceEntry>>;

const EMPTY_ENTRY: PeerModulePresenceEntry = {
  device: PEER_MODULE_STATE.unknown,
  peers: {},
};

/**
 * 순수 리듀서. **변화가 없으면 `prev` 를 그대로 돌려준다** — 같은 신호가 반복
 * 도착해도(신호 폭주 · dispatcher 재진입) 참조가 그대로라 리렌더가 안 난다.
 */
export function reducePeerModulePresence(
  prev: PeerModulePresenceMap,
  event: PeerModulePresenceEvent,
): PeerModulePresenceMap {
  const authorId = typeof event.authorId === 'string' ? event.authorId.trim() : '';
  if (authorId === '') return prev;

  const next = event.attached ? PEER_MODULE_STATE.attached : PEER_MODULE_STATE.detached;
  const current = prev[authorId] ?? EMPTY_ENTRY;

  if (event.scope === PEER_MODULE_SCOPE.device) {
    // 기기 단위 사건은 peer 단위 판정을 덮어쓴다 — 자석을 뗐으면 "그 관계엔 들어와 있음"
    // 이 남아 있을 이유가 없고, 다시 붙였는데 옛 peer 판정이 남아 잠겨 보이면 안 된다.
    const peersEmpty = Object.keys(current.peers).length === 0;
    if (current.device === next && peersEmpty) return prev;
    return { ...prev, [authorId]: { device: next, peers: {} } };
  }

  const peers: Record<string, PeerModuleState> = { ...current.peers };
  let mutated = false;
  for (const raw of event.peerIds) {
    if (typeof raw !== 'string' || raw === '') continue;
    if (peers[raw] === next) continue;
    peers[raw] = next;
    mutated = true;
  }
  if (!mutated) return prev;
  return { ...prev, [authorId]: { device: current.device, peers } };
}

/**
 * 순수 조회. 우선순위는 **fail-closed**:
 *   1. 기기 단위 `detached` (자석 뗌) — peer 판정이 뭐든 이긴다.
 *   2. 이 peer 의 `detached` (동시 접속 요구 관계에서 상대가 나감).
 *   3. 기기 단위 `attached`.
 *   4. 이 peer 의 판정 · 없으면 `unknown`.
 *
 * P2-CD Step 6 · 원 · `roomId` 파라미터 · → · `peerId`. 2번째 arg 는 · 이제 · peer user id.
 */
export function readPeerModuleState(
  map: PeerModulePresenceMap,
  authorId: string,
  peerId: string,
): PeerModuleState {
  if (authorId === '' || peerId === '') return PEER_MODULE_STATE.unknown;
  const entry = map[authorId];
  if (entry === undefined) return PEER_MODULE_STATE.unknown;
  if (entry.device === PEER_MODULE_STATE.detached) return PEER_MODULE_STATE.detached;
  const peer = entry.peers[peerId];
  if (peer === PEER_MODULE_STATE.detached) return PEER_MODULE_STATE.detached;
  if (entry.device === PEER_MODULE_STATE.attached) return PEER_MODULE_STATE.attached;
  return peer ?? PEER_MODULE_STATE.unknown;
}

/**
 * 방과 무관한 **기기 단위** 판정만 읽는다 — 친구 프로필처럼 방이 없는 화면용.
 *
 * `readPeerModuleState` 는 roomId 가 필수라(빈 문자열이면 늘 `unknown`) 프로필에서는
 * 쓸 수 없다. 여기서 보는 `device` 는 자석 뗌/붙임(`revoke_kauthor` /
 * `restore_kauthor`) 이 그대로 반영되는 값이라, 상대가 모듈을 떼면 즉시 바뀐다.
 */
export function readPeerModuleDeviceState(
  map: PeerModulePresenceMap,
  authorId: string,
): PeerModuleState {
  if (authorId === '') return PEER_MODULE_STATE.unknown;
  return map[authorId]?.device ?? PEER_MODULE_STATE.unknown;
}

/**
 * 화면에 그릴 3분류. `PeerModuleState`(신호 축) 와 상대 접속 여부를 합친 **표시 축**이다.
 *
 * 왜 별도 축인가: 프로필 배지와 대화 목록 행이 같은 판정을 서로 다른 곳에서 다시 짜면
 * 두 화면이 같은 상대를 두고 다른 말을 하게 된다. 판정은 여기 한 곳, 문구/색만 화면이
 * 고른다.
 */
export const PEER_MODULE_DISPLAY = {
  connected: 'connected',
  disconnected: 'disconnected',
  unknown: 'unknown',
} as const;
export type PeerModuleDisplay = (typeof PEER_MODULE_DISPLAY)[keyof typeof PEER_MODULE_DISPLAY];

/**
 * 표시 판정 — **모르면 모른다고 한다**.
 *
 * ## 왜 3분류인가 (2026-08-09)
 *
 * 예전엔 연결됨/해제됨 둘뿐이라 `unknown` 을 "해제됨" 으로 접었다(fail-closed). 방향은
 * 옳았지만 **문구가 거짓말**이었다: 이 스토어는 앱을 켤 때마다 비어 있고 갱신은
 * `revoke_kauthor`/`restore_kauthor` 가 **도착해야** 일어난다. 즉 앱을 막 켠 직후에는
 * 모든 상대가 신호 미수신 상태라, 상대가 자석을 붙이고 있어도 화면은 "모듈 해제됨" 이라고
 * 단정했다. 사용자는 그걸 "상대가 방금 자석을 뗐다" 는 관측 사실로 읽는다 — 우리가 관측한
 * 적이 없는 사실이다.
 *
 * ## fail-closed 는 그대로다
 *
 * 규율의 알맹이는 "확실히 알 때만 연결됨이라고 말한다" 이지 "모르면 해제됨이라고 말한다"
 * 가 아니다. `unknown` 은 여전히 연결됨 쪽으로 절대 넘어가지 않으므로, 못 쓰는 모듈을 쓸
 * 수 있다고 말하는 일은 여기서도 일어나지 않는다.
 *
 * ## 상대가 오프라인이면
 *
 * 앱이 꺼져 있으면 모듈이 붙어 있든 그 모듈로 아무것도 못 하고, 그 사이 자석을 뗐는지도
 * 알 방법이 없다(신호를 보낼 앱이 없다). 그래서 마지막 신호가 `attached` 여도 오프라인이면
 * **연결됨이 아니라 알 수 없음**이다. 반대로 `detached` 는 우리가 실제로 받은 관측이라
 * 상대가 오프라인이 돼도 마지막으로 아는 사실 그대로 "해제됨" 을 유지한다 — 연결됨 쪽으로
 * 올라가는 일만 막으면 된다.
 */
export function peerModuleDisplay(state: PeerModuleState, peerOnline: boolean): PeerModuleDisplay {
  if (state === PEER_MODULE_STATE.detached) return PEER_MODULE_DISPLAY.disconnected;
  if (state === PEER_MODULE_STATE.attached && peerOnline) return PEER_MODULE_DISPLAY.connected;
  return PEER_MODULE_DISPLAY.unknown;
}

/**
 * 친구 프로필 배지의 기기 단위 판정 — 이 기기가 받은 신호와 서버가 기억하는 값 중
 * **나중 것**을 쓴다 (2026-10-21).
 *
 * ## 왜 서버 값이 필요한가
 *
 * 이 스토어는 앱을 켤 때마다 비고, 붙임/뗌 신호(`restore_kauthor` / `revoke_kauthor`)는
 * **키를 주고받은 상대에게만** 간다. 그래서 비밀 대화를 한 번도 안 연 친구는 상대가 모듈을
 * 붙이고 있어도 늘 "알 수 없음" 이었다(5대 실측). 서버는 그 신호를 모두 받으므로 기억해
 * 두고 프로필(`GET /friends/{id}` 의 `module_state` · 5초 폴링)에 실어 준다.
 *
 * ## 왜 "나중 것" 인가
 *
 * 실시간 신호는 즉시 오지만 놓칠 수 있고(소켓이 잠깐 끊긴 사이), 서버 값은 놓치지 않지만
 * 최대 5초 늦다. 둘 다 이 기기 시계로 받은 시각을 비교한다 — 서버 응답은 그 순간까지의
 * 모든 신호를 반영하므로, 그보다 뒤에 온 실시간 신호만 서버 값을 이긴다. 응답을 못 받았으면
 * (`undefined`) 실시간 신호만 본다.
 *
 * 서버가 "모른다"(`null`) 고 답한 것도 답이다 — 그보다 오래된 '붙어 있음' 은 확인이 끝난 값이라 버린다
 * (2026-12-11 · 휴대폰과 PC 가 다 꺼져도 열어 둔 방의 글이 계속 보였다). '뗌' 은 실제로 받은 관측이라
 * 그대로 둔다.
 */
export function resolvePeerModuleDeviceState(input: {
  local: PeerModuleState;
  /** 이 상대의 기기 단위 신호를 마지막으로 받은 시각(ms). 받은 적 없으면 undefined. */
  localAt: number | undefined;
  /** 서버가 실어 준 값 — `'attached'` · `'detached'` · 서버도 모르면 null · 응답이 없으면 undefined. */
  server: string | null | undefined;
  /** 서버 응답을 받은 시각(ms · React Query `dataUpdatedAt`). */
  serverAt: number;
  /** 이 시각(ms)보다 먼저 확인한 '붙어 있음' 은 믿지 않는다. 안 주면 시간으로 버리지 않는다. */
  validSince?: number;
}): PeerModuleState {
  const { local, server, serverAt, validSince = 0 } = input;
  const localAt = input.localAt ?? 0;
  if (server === undefined || (local !== PEER_MODULE_STATE.unknown && localAt > serverAt)) {
    return local === PEER_MODULE_STATE.attached && localAt < validSince
      ? PEER_MODULE_STATE.unknown
      : local;
  }
  if (server === PEER_MODULE_STATE.detached) return PEER_MODULE_STATE.detached;
  if (server === PEER_MODULE_STATE.attached && serverAt >= validSince) {
    return PEER_MODULE_STATE.attached;
  }
  return local === PEER_MODULE_STATE.detached ? local : PEER_MODULE_STATE.unknown;
}

export interface PeerModulePresenceStoreState {
  presence: PeerModulePresenceMap;
  /**
   * 기기 단위 신호를 마지막으로 받은 시각(authorId → ms · 이 기기 시계). 판정이 그대로여도
   * 갱신한다 — 서버 값과 어느 쪽이 최신인지 가르는 데 쓴다(`resolvePeerModuleDeviceState`).
   */
  deviceAt: Readonly<Record<string, number>>;
  /** WS 프레임 → 판정 반영. 변화가 없으면 `presence` 참조는 그대로다. */
  apply(event: PeerModulePresenceEvent): void;
  /** 로그아웃 · 테스트 리셋. */
  reset(): void;
}

export const usePeerModulePresenceStore = create<PeerModulePresenceStoreState>((set, get) => ({
  presence: {},
  deviceAt: {},

  apply(event): void {
    const prev = get().presence;
    const next = reducePeerModulePresence(prev, event);
    const authorId = typeof event.authorId === 'string' ? event.authorId.trim() : '';
    const stamp = event.scope === PEER_MODULE_SCOPE.device && authorId !== '';
    if (next === prev && !stamp) return;
    set({
      ...(next !== prev ? { presence: next } : {}),
      ...(stamp ? { deviceAt: { ...get().deviceAt, [authorId]: Date.now() } } : {}),
    });
  },

  reset(): void {
    set({ presence: {}, deviceAt: {} });
  },
}));

/**
 * 헤더 점 렌더용 훅. 판정은 순수 함수라 값이 안 바뀌면 리렌더도 없다.
 *
 * P2-CD Step 6 · 원 · `roomId` 파라미터 · → · `peerId`. 비밀 1:1 이 · peer 축.
 */
export function usePeerModuleState(authorId: string, peerId: string): PeerModuleState {
  return usePeerModulePresenceStore((s) => readPeerModuleState(s.presence, authorId, peerId));
}

/**
 * 친구 프로필처럼 방이 없는 화면용 — 기기 단위 판정만 본다.
 *
 * `server` 를 주면(프로필 응답의 `module_state` 와 받은 시각) 그것과 합친다
 * (`resolvePeerModuleDeviceState` · `validSince` 도 거기).
 */
export function usePeerModuleDeviceState(
  authorId: string,
  server?: { state: string | null | undefined; at: number },
  validSince?: number,
): PeerModuleState {
  const local = usePeerModulePresenceStore((s) => readPeerModuleDeviceState(s.presence, authorId));
  const localAt = usePeerModulePresenceStore((s) => s.deviceAt[authorId]);
  return resolvePeerModuleDeviceState({
    local,
    localAt,
    server: server?.state,
    serverAt: server?.at ?? 0,
    validSince,
  });
}
