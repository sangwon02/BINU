/**
 * "나 이 비밀 그룹 멤버들의 K_author 가 없다" 를 **읽는 쪽이 직접 신고**한다 (2026-10-21).
 *
 * ## 왜 필요한가 (실기기 · 4대)
 *
 * 그룹 K_author 는 작성자가 **자기 방 화면을 열 때**(또는 모듈을 다시 붙일 때)만 멤버들에게
 * 다시 뿌린다(`sealAndRelayKAuthor`). 서버는 저장하지 않고(relay-only) 읽는 쪽 캐시는 메모리라,
 * 앱을 다시 켠 멤버는 남들이 방을 다시 열기 전까지 그 사람들의 메시지를 열 수 없었다 —
 * 예전 메시지는 잠기고, **새 메시지는 아예 안 보였다**(키를 기다리는 큐에 묶여서). 1:1 은
 * 읽는 쪽이 `kauthor_request` 로 당겨 오는데 그룹에는 그 대칭이 없었다.
 *
 * `gkek-request-signal` 과 같은 방식이다 — 방 축 신호라 서버가 오프라인 멤버 몫을 큐에 담아
 * 다음 접속 때 재생하고, 받은 멤버 앱은 방 화면을 안 열어도 자기 K_author 를 다시 뿌린다
 * (`app-group-kauthor-request-handler`). 옛 앱은 이 신호를 모르니 무시한다 — 예전과 같다.
 */

import { apiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { postSignalRequestSchema } from '@/api/schemas/message-actions';
import { kauthorRelaySocket } from '@/api/ws/kauthor-relay-socket';

import { useGroupKAuthorSessionStore } from './group-kauthor-session-store';
import { kauthorRelayDispatcher } from './kauthor-relay-dispatcher';

/** 신호 `type`. 서버는 해석하지 않고 그대로 중계한다. */
export const GROUP_KAUTHOR_REQUEST_SIGNAL = 'group_kauthor_request';

/**
 * 같은 방에 대한 반복 요청을 접는 창. 방 진입과 "키 없는 메시지 수신" 두 곳에서 부르고, 메시지가
 * 여러 장 몰리면 장마다 부른다 — 멤버가 답해 키가 도착하는 한 왕복보다 길게 잡는다.
 */
export const GROUP_KAUTHOR_REQUEST_WINDOW_MS = 30_000;
const requestedAt = new Map<string, number>();

/**
 * 요청했는데 아직 키가 안 온 작성자가 있으면 **다시 요청하는 간격** (2026-10-21 · 에뮬 실측).
 *
 * 재배포는 실시간 릴레이뿐이라, 앱을 막 켜서 소켓이 다시 붙는 순간에 온 답은 사라진다. 그때
 * 예전엔 다음 트리거(방 진입 · 새 메시지)가 올 때까지 그 사람들 메시지가 잠긴 채였다. 첫
 * 간격은 답하는 쪽이 같은 사람의 요청을 접는 창(2초)보다 길어야 실제로 다시 답한다.
 */
export const GROUP_KAUTHOR_FOLLOW_UP_MS = [6_000, 20_000, 60_000] as const;
/**
 * 방을 열어 둔 동안 잠긴 메시지가 남아 있으면 **이 간격으로 계속** 다시 요청한다 (2026-10-21 ·
 * 2차 QA). 위의 다시 요청은 세 번(약 1분 반)에서 끝나, 그 뒤에 답할 수 있게 된 작성자(예: 잠금을
 * 켜고 방 밖에 있다가 앱만 다시 켠 사람)의 메시지가 6분 넘게 잠긴 채였다.
 */
export const GROUP_KAUTHOR_LOCKED_RECHECK_MS = 90_000;

/** 방별 · 키를 기다리는 작성자 · 다음 확인 타이머. */
const awaiting = new Map<
  string,
  { authors: Set<string>; attempt: number; timer: ReturnType<typeof setTimeout> | null }
>();

/** 테스트 격리용 — 프로덕션에서 호출하지 않는다. */
export function __resetGroupKAuthorRequestDedup(): void {
  requestedAt.clear();
  for (const w of awaiting.values()) if (w.timer !== null) clearTimeout(w.timer);
  awaiting.clear();
}

function scheduleFollowUp(groupId: string): void {
  const w = awaiting.get(groupId);
  if (w === undefined || w.timer !== null) return;
  const delay = GROUP_KAUTHOR_FOLLOW_UP_MS[w.attempt];
  if (delay === undefined) {
    awaiting.delete(groupId); // 다 썼다 — 다음 트리거(방 진입 · 새 메시지)에 맡긴다.
    return;
  }
  w.timer = setTimeout(() => {
    w.timer = null;
    const sessions = useGroupKAuthorSessionStore.getState();
    for (const a of [...w.authors]) if (sessions.peek(groupId, a) !== null) w.authors.delete(a);
    if (w.authors.size === 0) {
      awaiting.delete(groupId);
      return;
    }
    w.attempt += 1;
    requestedAt.delete(groupId); // 창을 풀고 바로 다시 요청한다.
    console.warn(
      `[P2-E] K_author 아직 없음 · 다시 요청 · gid=${groupId} · 대상=${[...w.authors].join(',')}`,
    );
    sendRequest(groupId, Date.now());
    scheduleFollowUp(groupId);
  }, delay);
}

/**
 * 키를 받을 소켓이 (다시) 붙었다 — 기다리는 키가 있는 방에 **곧바로 다시 요청한다**.
 *
 * 앱을 켠 직후엔 메시지 소켓이 먼저 붙어 키 없는 메시지를 받고 요청을 보내는데, 답이 오는
 * K_author 소켓은 아직 안 붙어 그 답이 사라진다(에뮬 실측: 첫 요청은 매번 무응답). 위의 다시
 * 요청(6초 뒤)으로도 복구되지만, 소켓이 붙는 순간이 "이제 받을 수 있다" 는 가장 빠른 신호다.
 */
export function retryAwaitingGroupKAuthorRequests(): void {
  const sessions = useGroupKAuthorSessionStore.getState();
  for (const [groupId, w] of awaiting) {
    for (const a of [...w.authors]) if (sessions.peek(groupId, a) !== null) w.authors.delete(a);
    if (w.authors.size === 0) continue;
    requestedAt.delete(groupId);
    console.warn(`[P2-E] K_author 소켓 연결 · 기다리던 키 다시 요청 · gid=${groupId}`);
    sendRequest(groupId, Date.now());
  }
}

/**
 * 지금 화면의 행 중 **현재 멤버**가 쓴 잠긴 메시지의 작성자들. 나간 사람의 메시지는 일부러
 * 잠긴 채 두므로(재초대 전까지) 요청하지 않는다.
 */
export function lockedMemberAuthors(
  rows: readonly { lockedByAuthorId?: string }[] | undefined,
  members: readonly string[],
  currentUserId: string,
): string[] {
  const memberSet = new Set(members);
  const out = new Set<string>();
  for (const r of rows ?? []) {
    const a = r.lockedByAuthorId;
    if (a !== undefined && a !== currentUserId && memberSet.has(a)) out.add(a);
  }
  return [...out];
}

/**
 * 멤버들에게 K_author 재배포를 요청한다. **fire-and-forget** — 실패해도 화면을 막지 않는다.
 *
 * @param waitingFor 키를 기다리는 작성자들. 주면 그 키가 실제로 올 때까지 몇 번 더 요청한다.
 */
export function requestGroupKAuthors(
  groupId: string,
  now: number = Date.now(),
  waitingFor: readonly string[] = [],
): boolean {
  if (!groupId.startsWith('sg_')) return false;
  if (waitingFor.length > 0) {
    const w = awaiting.get(groupId) ?? { authors: new Set<string>(), attempt: 0, timer: null };
    for (const a of waitingFor) w.authors.add(a);
    awaiting.set(groupId, w);
  }
  const sent = sendRequest(groupId, now);
  scheduleFollowUp(groupId);
  return sent;
}

function sendRequest(groupId: string, now: number): boolean {
  // 답(`group_kauthor_offered`)을 받을 K_author 소켓이 아직 안 열렸으면 보내지 않는다
  // (2026-10-21 · 에뮬 실측). 보내 봐야 답이 사라지고, 답하는 쪽은 같은 사람의 요청을 잠깐
  // 접으므로(2초) 소켓이 열리자마자 다시 보낸 요청까지 무시됐다 — 앱을 켤 때마다 첫 요청이
  // 허탕이던 원인이다. 기다리는 키는 남겨 두고, 소켓이 열리면
  // `retryAwaitingGroupKAuthorRequests` 가 · 그 전에 타이머가 돌면 다음 확인이 보낸다.
  //
  // 소켓만 열려서도 안 된다 — 그 프레임을 받아 키를 설치하는 디스패처가 붙어 있어야 한다
  // (실측: 소켓이 먼저 열리고 디스패처는 암호화 준비 뒤에 붙어, 그 사이 온 답 4건이 버려졌다).
  if (!kauthorRelaySocket.connected || !kauthorRelayDispatcher.mounted) return false;
  const last = requestedAt.get(groupId);
  if (last !== undefined && now - last < GROUP_KAUTHOR_REQUEST_WINDOW_MS) return false;
  requestedAt.set(groupId, now);
  const authors = [...(awaiting.get(groupId)?.authors ?? [])];
  // ⚠️ release 에서도 남긴다 — "왜 남의 메시지가 안 열리지" 를 가르는 단서다.
  console.warn(`[P2-E] K_author 재배포 요청 · gid=${groupId}`);
  void apiClient
    .request(endpoints.signals, {
      method: 'POST',
      body: postSignalRequestSchema.parse({
        type: GROUP_KAUTHOR_REQUEST_SIGNAL,
        // 신호 계약상 필수 슬롯. 방 단위 사건이라 가리킬 메시지가 없어 방 id 를 쓴다.
        local_message_id: groupId,
        room_id: groupId,
        // 키를 기다리는 작성자 — 받는 멤버 중 **이 사람들만** 답한다(모듈이 키를 다시 봉인하는
        // 일이 멤버 수만큼 일어나지 않게). 모르면 비워 두고, 그때는 예전처럼 모두가 답한다.
        ...(authors.length > 0 && { payload: { authors } }),
      }),
    })
    .catch((err: unknown) => {
      // 다음 트리거(방 진입 · 키 없는 메시지)에서 다시 요청할 수 있게 창을 푼다.
      requestedAt.delete(groupId);
      console.warn(`[P2-E] K_author 재배포 요청 실패 · gid=${groupId} ·`, (err as Error).message);
    });
  return true;
}
