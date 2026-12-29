/**
 * UnknownGroup · 자동 복구 · sender-side handler.
 *
 * 목적 · Bob (수신자) 이 · Alice (sender) 의 · 그룹 메시지를 · SKDM 없이 · 먼저
 * · 받은 · 상황을 · 앱 재시작 · 없이 · 자체 · 복구한다. Bob 은 · UnknownGroup 감지 →
 * · `POST /groups/{group_id}/sender_key_dist/request` · 호출 · 서버는 · Alice
 * 에게 · WS `sender_key_dist_request` · signal 을 · push. 이 · 모듈은 · Alice
 * 앱에서 · 그 · 프레임을 · 받아 · 자기 · 현재 · Sender Chain seed 를 · Bob 에게 ·
 * 다시 · 봉인·배포한다.
 *
 * dedup · 서버는 · storm 을 · 만들지 · 않지만 · 프레임이 · 여러 번 · 도착할 수
 * · 있으므로 · 짧은 · 창 · 안의 · 같은 · (group,requester) · 조합은 · 한 번만 ·
 * 처리한다.
 *
 * 실패 정책 · 이 · 배급이 · 실패해도 · 시스템은 · 다음 · UnknownGroup 도착에서
 * · 다시 · 재요청 · 사이클을 · 돈다. 로컬 · state 를 · 변경하지 · 않으므로 · 부분
 * · 실패는 · 무해.
 */

import { kauthorRelaySocket, type Unsubscribe } from '@/api/ws/kauthor-relay-socket';
import { inviteMember } from '@/crypto/normal/sender-keys';
import type { IdentityKeyProvider } from '@/crypto/normal/identity';
import type { PrekeyStore } from '@/crypto/normal/prekeys';
import type { SessionStore } from '@/crypto/normal/session-store';

import {
  sealSenderKeyDistributionFor,
  type NormalGroupLifecycleCryptoDeps,
} from './normal-group-lifecycle-client';
import { conversationsQueryKey } from '@/api/hooks/useConversations';
import type { ConversationSummary } from '@/api/schemas/conversations';
import { queryClient } from '@/lib/query-client';

import { postSenderKeyDist } from './normal-group-api';
import { sameUsername } from './secret-destructive-model';

interface HandlerDeps extends NormalGroupLifecycleCryptoDeps {
  sessionStore: SessionStore;
  /**
   * 키를 다시 준 뒤, 그 사람에게만 최근 내 메시지를 다시 보낸다 (`group-resend-on-key-request`).
   * 키를 요청했다는 건 그 사이 내 메시지를 못 열었다는 뜻이다 — 키만 주면 그 메시지들은 영영 못 연다.
   */
  resendRecent?: (groupId: string, requesterId: string) => Promise<unknown>;
}

/**
 * dedup 창 · 같은 · (group,requester) · 조합의 · signal 이 · 여러 번 · 도착할 수
 * 있음 (서버 · 재요청 · flood 방지는 · 클라이언트가 · 재요청 · 창을 · 60초로 · 잡고
 * 있어서 · 실제로는 · 드묾. 여기선 · 좀 더 · 짧게 · 10초 · 잡아 · rate 를 · 줄인다).
 */
const REQUEST_DEDUP_WINDOW_MS = 10_000;
const requestSeenAt = new Map<string, number>();

/**
 * 대화 목록을 아직 못 받았을 때(앱을 막 켠 직후) 요청을 버리지 않고, 목록이 들어오는 순간 다시
 * 본다 (2026-11-11). 서버가 보관해 둔 요청은 접속하자마자 오는데, 그때는 목록이 비어 있어
 * 예전엔 거부하고 끝났다. 타이머 대신 쿼리 캐시를 지켜본다 — 목록이 오면 바로, 안 오면 아무것도
 * 하지 않는다(잘못 주지는 않는다 · fail-closed 는 그대로).
 */
const WAITING_FOR_ROOMS_MAX = 200;
const waitingForRooms = new Map<string, () => void>();
let stopWatchingRooms: (() => void) | null = null;

/**
 * 그 사람의 키 요청 중복 억제 기록을 지운다 — 그 사람과 세션을 새로 맺은 직후에 부른다 (2026-11-11).
 * 방금 옛 세션으로 키를 보낸 기록이 남아 있으면, 새 세션으로 다시 보내 달라는 요청이 10초 동안
 * 막혔다.
 */
export function forgetKeyRequestDedupFor(requesterId: string): void {
  for (const key of [...requestSeenAt.keys()]) {
    if (key.endsWith(`::${requesterId}`)) requestSeenAt.delete(key);
  }
}

function runWhenRoomsLoaded(key: string, run: () => void): void {
  if (waitingForRooms.size >= WAITING_FOR_ROOMS_MAX && !waitingForRooms.has(key)) return;
  waitingForRooms.set(key, run);
  if (stopWatchingRooms !== null) return;
  stopWatchingRooms = queryClient.getQueryCache().subscribe(() => {
    if (queryClient.getQueryData(conversationsQueryKey()) === undefined) return;
    const runs = [...waitingForRooms.values()];
    waitingForRooms.clear();
    stopWatchingRooms?.();
    stopWatchingRooms = null;
    for (const r of runs) r();
  });
}
function dedupKey(groupId: string, requesterId: string): string {
  return `${groupId}::${requesterId}`;
}

/**
 * 배급 재시도 · 상태 · dependencies · 캡슐화. `mount` · idempotent · 여러 번 · 호출
 * 해도 · 소켓 · 구독은 · 한 번만 · 이루어진다. `unmount` · 구독 해제.
 */
export class SenderKeyDistRequestHandler {
  private unsubscribe: Unsubscribe | null = null;
  private readonly getDeps: () => HandlerDeps | null;

  constructor(getDeps: () => HandlerDeps | null) {
    this.getDeps = getDeps;
  }

  mount(): void {
    if (this.unsubscribe !== null) return;
    this.unsubscribe = kauthorRelaySocket.onFrame((frame) => {
      if (frame.kind !== 'sender_key_dist_request') return;
      const { group_id: groupId, requester_id: requesterId } = frame;
      if (typeof groupId !== 'string' || groupId.length === 0) return;
      if (typeof requesterId !== 'string' || requesterId.length === 0) return;
      void this.handle(groupId, requesterId);
    });
  }

  unmount(): void {
    if (this.unsubscribe !== null) {
      this.unsubscribe();
      this.unsubscribe = null;
    }
  }

  private async handle(groupId: string, requesterId: string): Promise<void> {
    const key = dedupKey(groupId, requesterId);
    const now = Date.now();
    const last = requestSeenAt.get(key) ?? 0;
    if (now - last < REQUEST_DEDUP_WINDOW_MS) return;
    requestSeenAt.set(key, now);

    const deps = this.getDeps();
    if (deps === null) {
      // 크립토가 · 아직 · 준비되지 · 않았다면 · silently · drop. dedup 창이 · 지나면
      // · 다음 · signal · 도착 시 · 재시도.
      return;
    }
    if (requesterId === deps.currentUserId) return; // 자기 자신에게 재배급 불가.

    try {
      const state = await deps.sessionStore.loadSenderChain(groupId);
      if (state === null) {
        // 이 · 그룹에 · 대한 · 자기 · chain 이 · 없음 (aleady left · 아직 · bootstrap
        // · 안 됨). 재배급 · 대상이 · 아님. 이후 · bootstrap effect 가 · 자기 chain 을
        // · 초기화할 · 때 · fan-out 하면서 · requester 도 · 자동 포함.
        if (__DEV__) {
          // eslint-disable-next-line no-console
          console.warn(
            '[sender-key-dist-request] no local sender chain · group=',
            groupId,
            '· dropping request from=',
            requesterId,
          );
        }
        return;
      }
      if (state.ownChain.chainKey.length === 0) {
        // owner 배포는 · 받았지만 · 자기 chain 은 · 아직 · 없는 · 상태. join
        // bootstrap effect 가 · 이후 · 처리 · 여기서는 · 재배급 · 대상이 · 아님.
        return;
      }

      // ⚠️ **요청자가 아직 이 방 멤버인가** (2026-08-16 감사).
      //
      // 이 핸들러는 원격 signal 로 트리거되고, 예전에는 요청자가 누구인지 전혀
      // 확인하지 않고 자기 chain 을 다시 봉인해 보냈다. 그래서 강퇴당하거나 스스로
      // 나간 사람이 `sender_key_dist_request` 한 장만 보내면 **남은 사람들이 자기
      // 키를 다시 쥐여 줬다** — 강퇴가 사실상 되돌려졌고, 나간 사람은 계속 방의
      // 새 메시지를 읽을 수 있었다.
      //
      // 서버 대화 요약의 참가자 목록이 정본이다. 목록을 아직 못 받았으면(콜드
      // 스타트) **거부**한다 — 못 준 건 다음 요청에서 주면 되지만, 잘못 준 키는
      // 되돌릴 수 없다(fail-closed · 폭파 인가와 같은 규율).
      const summaries = queryClient.getQueryData<ConversationSummary[]>(conversationsQueryKey());
      if (summaries === undefined) {
        // 목록을 아직 못 받았다 — 거부하지 말고 목록이 들어오면 다시 본다(잘못 주지는 않는다).
        runWhenRoomsLoaded(key, () => {
          requestSeenAt.delete(key);
          void this.handle(groupId, requesterId);
        });
        return;
      }
      const room = summaries.find((c) => c.conversation_id === groupId);
      const stillMember = (room?.participant_user_ids ?? []).some((u) =>
        sameUsername(u, requesterId),
      );
      if (!stillMember) {
        console.warn(
          `[sender-key-dist-request] 방 멤버가 아닌 요청 · 거부 · group=${groupId} · requester=${requesterId}`,
        );
        return;
      }

      const { distribution } = inviteMember({
        state,
        callerId: deps.currentUserId,
        // inviteMember 는 · newMemberId 를 · 로깅 · 용도로만 · 사용 · 실제 · 대상은
        // · fan-out 배열에서 · 결정. requester 를 · 그대로 · 넘긴다.
        newMemberId: requesterId,
        groupId,
      });
      const envelope = await sealSenderKeyDistributionFor(requesterId, distribution, deps);
      await postSenderKeyDist(groupId, [envelope]);
      // 키보다 먼저 가지 않게 키를 보낸 **뒤에** — 먼저 도착해도 받는 쪽이 키를 기다렸다 연다.
      await deps.resendRecent?.(groupId, requesterId).catch((err: unknown) => {
        console.warn(
          `[sender-key-dist-request] 최근 메시지 다시 보내기 실패 · group=${groupId} · requester=${requesterId} ·`,
          (err as Error).message,
        );
      });
      if (__DEV__) {
        // eslint-disable-next-line no-console
        console.log(
          '[sender-key-dist-request] re-distributed SKDM · group=',
          groupId,
          '· requester=',
          requesterId,
        );
      }
    } catch (err) {
      // 배급 실패 · 다음 · signal 도착 시 · 창이 · 지나면 · 재시도. dedup 창은 · 유
      // 지해 · storm 을 · 막는다.
      if (__DEV__) {
        // eslint-disable-next-line no-console
        console.warn(
          '[sender-key-dist-request] re-distribution failed · group=',
          groupId,
          '· requester=',
          requesterId,
          (err as Error).message,
        );
      }
    }
  }
}

/** App-wide singleton · `_layout.tsx` 가 · crypto 준비 · 후 · mount. */
export const senderKeyDistRequestHandler = new SenderKeyDistRequestHandler(() => {
  // Late-bound · circular · 회피 (`_layout.tsx` 가 · 실제 · deps · 주입).
  const provider = _getDepsFn();
  return provider === null ? null : provider();
});

let _getDepsFn: () => (() => HandlerDeps | null) | null = () => null;

/**
 * `_layout.tsx` 가 · crypto store 준비 · 시점에 · 호출 · deps 조립기를 · 주입한다.
 * 언마운트 · signOut 시 · null 로 · 재설정해 · handler 가 · silently · drop 하도록.
 */
export function setSenderKeyDistRequestDepsProvider(
  provider: (() => HandlerDeps | null) | null,
): void {
  _getDepsFn = () => provider;
}

// Testing surface —————————————————————————————————————————————————
export const __testing = {
  resetDedup: (): void => {
    requestSeenAt.clear();
    waitingForRooms.clear();
    stopWatchingRooms?.();
    stopWatchingRooms = null;
  },
  createHandler: (getDeps: () => HandlerDeps | null): SenderKeyDistRequestHandler =>
    new SenderKeyDistRequestHandler(getDeps),
};
