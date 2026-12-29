/**
 * 1:1 X3DH 세션 재수립 요청 · **발신자 측** handler.
 *
 * 그룹 축의 `sender-key-dist-request-handler` 와 같은 자리의 1:1 대칭이다.
 *
 * ## 무엇을 고치는가
 *
 * 상대(수신자)가 자기 Signal 세션을 잃으면(재설치 · 로그아웃 · vault 삭제) 내 봉투는
 * 전부 버려진다. 내 세션은 멀쩡하니 나는 `ek_pub` 없는 continuation 봉투를 계속
 * 보내는데, 상대는 세션이 없어 X3DH respond 를 못 하기 때문이다
 * (`one_to_one.ek_pub required for X3DH respond`). 상대 화면에는 아무것도 안 뜨고,
 * 나는 그 사실을 알 방법이 없었다 — **영구 단방향 불통**.
 *
 * 이제 상대가 그 상황을 감지하면 서버에 `POST /messages/session_reset/request` 를
 * 호출하고, 서버는 나에게 이 signal 을 push 한다. 이 모듈은 그 프레임을 받아 **내
 * 세션을 버린다.** 그러면 다음 발송이 자동으로 X3DH init 경로를 타 `ek_pub` 이 실리고,
 * 상대가 respond 할 수 있게 된다.
 *
 * ## 왜 세션만 버리고 끝내는가
 *
 * 여기서 먼저 메시지를 보내지 않는다. 보낼 내용이 없고, 빈 메시지를 만들면 대화에
 * 유령 줄이 생긴다. 다음 실제 발송에서 자연히 복구되는 것으로 충분하다 — 그룹 축이
 * 새 SKDM 을 즉시 배포하는 것과 다른 점인데, 그쪽은 보낼 것(seed)이 있고 이쪽은 없다.
 *
 * ## 왜 세션 축이 peer 인가
 *
 * Signal 세션 축은 방이 아니라 **상대 username** 이다(`use-normal-conversation` 의
 * `loadSession(peerUserId)`). 그래서 같은 상대와 방이 둘이어도 세션은 하나고, 하나만
 * 버리면 그 상대와의 모든 방이 함께 복구된다.
 *
 * ## dedup
 *
 * 상대는 밀려 있던 프레임 수만큼 요청을 보낼 수 있다. 짧은 창 안의 같은 requester
 * 요청은 한 번만 처리한다 — 세션을 여러 번 지우는 것 자체는 무해하지만, 지운 직후
 * 새로 맺은 세션을 곧바로 다시 지우면 복구가 계속 뒤로 밀린다.
 */

import { kauthorRelaySocket, type Unsubscribe } from '@/api/ws/kauthor-relay-socket';
import type { SessionStore } from '@/crypto/normal/session-store';
import { withPeerSession } from './crypto-state-lock';
import { forgetResendFor } from './group-resend-on-key-request';
import { forgetKeyRequestDedupFor } from './sender-key-dist-request-handler';
import { forgetSkdmDeliveryEverywhere } from './skdm-delivery-tracker';

/**
 * 같은 상대의 반복 요청을 접는 창.
 *
 * 상대가 세션을 다시 맺기까지는 내 다음 발송 한 번이 필요하다. 그보다 짧게 잡으면
 * 방금 맺은 세션을 다시 버려 복구가 계속 미뤄진다.
 */
const RESET_DEDUP_WINDOW_MS = 30_000;

const resetSeenAt = new Map<string, number>();

/** 테스트 격리용 — 프로덕션에서 호출하지 않는다. */
export function __resetSessionResetDedup(): void {
  resetSeenAt.clear();
}

export interface SessionResetHandlerDeps {
  /**
   * 정상 채팅 세션 저장소. 비밀 1:1 은 vault 쪽이라 아래 `secretSessionStore` 를 쓴다.
   * 어느 쪽에 세션이 있는지 모르므로 **둘 다** 지운다 — 없으면 no-op 이다.
   */
  sessionStore: SessionStore | null;
  /** 비밀 1:1 vault 세션 저장소 (vault 가 안 열렸으면 null). */
  secretSessionStore: SessionStore | null;
  /** 내가 아는 그룹 id 들 — 상대가 잃은 내 그룹 키(SKDM) 기록을 지울 대상. */
  knownGroupIds?: () => Iterable<string>;
  /**
   * 세션을 버린 뒤 그 사람에게 최근 내 1:1 메시지를 새 세션으로 다시 보낸다
   * (`direct-resend-on-session-reset`). 옛 세션으로 봉인된 메시지는 상대가 영영 못 연다.
   */
  resendRecentDirect?: (requesterId: string) => Promise<unknown>;
}

/**
 * `mount` 는 멱등이다 — 여러 번 불러도 소켓 구독은 한 번만 걸린다.
 */
export class SessionResetRequestHandler {
  private unsubscribe: Unsubscribe | null = null;
  private readonly getDeps: () => SessionResetHandlerDeps;

  constructor(getDeps: () => SessionResetHandlerDeps) {
    this.getDeps = getDeps;
  }

  mount(): void {
    if (this.unsubscribe !== null) return;
    this.unsubscribe = kauthorRelaySocket.onFrame((frame) => {
      if (frame.kind !== 'session_reset_request') return;
      const requesterId = frame.requester_id;
      if (typeof requesterId !== 'string' || requesterId.length === 0) return;
      void this.handle(requesterId);
    });
  }

  unmount(): void {
    if (this.unsubscribe !== null) {
      this.unsubscribe();
      this.unsubscribe = null;
    }
  }

  private async handle(requesterId: string): Promise<void> {
    const now = Date.now();
    const last = resetSeenAt.get(requesterId) ?? 0;
    if (now - last < RESET_DEDUP_WINDOW_MS) return;
    resetSeenAt.set(requesterId, now);
    // 그 사람은 곧 내 단톡 키를 다시 요청한다(새 앱 · `normal-group-subscription`). 방금 옛 세션으로
    // 키를 보낸 기록이 중복 억제에 걸려 그 요청을 막지 않게 **먼저** 지운다 (2026-11-11). 세션을 지운
    // 뒤에 지우면, 그 사이 도착한 요청이 이미 버려졌다. 순서는 세션 구간(`withPeerSession`)이 지킨다 —
    // 이 뒤의 세션 삭제가 먼저 줄을 서서, 키는 새 세션으로 봉인된다. 키를 여기서 먼저 보내지는
    // 않는다 — 옛 앱이 최신 키를 받으면 아직 못 연 앞 메시지를 버린다.
    forgetKeyRequestDedupFor(requesterId);

    const { sessionStore, secretSessionStore, knownGroupIds, resendRecentDirect } = this.getDeps();
    // 세션을 잃은 상대는 내 그룹 키도 잃었다 — "이미 받은 사람" 기록에서 빼 두어야 다음 단톡
    // 메시지가 키보다 먼저 가서 영구히 못 여는 일이 없다 (`forgetSkdmDeliveryEverywhere`).
    forgetSkdmDeliveryEverywhere(requesterId, knownGroupIds?.() ?? []);
    // 그 사이 다시 보낸 최근 메시지도 옛 세션 키와 함께 헛것이 됐다 — 다음 요청에 다시 보내게 한다.
    forgetResendFor(requesterId);
    // 어느 축에 세션이 있는지 모르니 둘 다 지운다. 없으면 no-op 이라 안전하다.
    for (const store of [sessionStore, secretSessionStore]) {
      if (store === null) continue;
      try {
        // 세션 구간 (`crypto-state-lock.ts`) — 이 상대와 주고받는 중인 메시지와 겹치지 않게.
        await withPeerSession(store, requesterId, () => store.deleteSession(requesterId));
      } catch (err) {
        // 한쪽이 실패해도 나머지는 지운다 — 상대는 다음 프레임에서 다시 요청한다.
        console.warn(
          `[session-reset] deleteSession failed · peer=${requesterId}:`,
          (err as Error).message,
        );
      }
    }
    // 세션을 버린 **뒤에** — 다시 보내는 첫 통이 새 X3DH 로 나가야 상대가 연다.
    await resendRecentDirect?.(requesterId).catch((err: unknown) => {
      console.warn(
        `[session-reset] 최근 1:1 메시지 다시 보내기 실패 · peer=${requesterId}:`,
        (err as Error).message,
      );
    });

    // ⚠️ release 에서도 남긴다. 세션 폐기는 다음 발송의 동작을 바꾸는 사건이라
    // 조용히 지나가면 "왜 갑자기 X3DH 를 다시 하지" 를 추적할 수 없다.
    console.warn(
      `[session-reset] 상대 요청으로 세션 폐기 · peer=${requesterId} · 다음 발송에서 X3DH 재수립`,
    );
  }
}

/**
 * 앱 전역 singleton — `_layout.tsx` 가 mount/unmount 한다.
 * deps 는 주입식이라, 주입 전이거나 로그아웃 후에는 조용히 no-op 이 된다
 * (그룹 축 `senderKeyDistRequestHandler` 와 같은 규율).
 */
let _depsProvider: (() => SessionResetHandlerDeps) | null = null;

export const sessionResetRequestHandler = new SessionResetRequestHandler(() =>
  _depsProvider === null ? { sessionStore: null, secretSessionStore: null } : _depsProvider(),
);

/** `_layout.tsx` 가 크립토 준비 시점에 주입. 언마운트/로그아웃 시 null 로 되돌린다. */
export function setSessionResetDepsProvider(
  provider: (() => SessionResetHandlerDeps) | null,
): void {
  _depsProvider = provider;
}

/**
 * **내** 세션도 버린다 — 상대에게 요청을 보내기 직전에 부른다.
 *
 * ## 왜 양쪽을 다 버려야 하나 (2026-08-17 실기기 실측)
 *
 * 세션은 **두 사람이 공유하는 상태**다. 한쪽만 버리면 그 순간부터 반대 방향이
 * 깨진다 — 버린 쪽은 세션이 없어 상대의 continuation(`ekPub` 없음)을 못 열고,
 * 안 버린 쪽은 멀쩡하다고 믿으며 계속 continuation 을 보낸다.
 *
 * 실제로 그 상태를 만들었다. 방장이 실기기에 리셋을 요청 → 실기기만 세션 폐기 →
 * 방장은 자기 세션으로 SKDM 을 계속 continuation 으로 봉인 → 실기기는
 * `missing one_to_one.ekPub` 로 4번 연속 실패. 그 사이 방장이 보낸 그룹 메시지
 * 4건은 `UnknownSender` 로 보류됐고, 뒤늦게 SKDM 이 도착했을 때는 체인이 이미
 * 4까지 진행돼 **그 4건이 영구 복호 불가**가 됐다
 * (`Replay: header.messageNumber=0 < chain.messageNumber=4`).
 *
 * 양쪽이 모두 버리면 다음에 말하는 쪽이 X3DH init(`ekPub` 포함)을 보내고 받는
 * 쪽이 respond 해 한 번에 정합해진다.
 *
 * 원래의 1:1 시나리오(요청자가 세션을 **잃어서** 요청하는 경우)에서는 지울 것이
 * 없어 no-op 이므로 기존 동작이 그대로다.
 */
export async function dropPeerSessionsLocally(peerId: string): Promise<void> {
  if (peerId === '') return;
  const deps = _depsProvider === null ? null : _depsProvider();
  if (deps === null) return;
  for (const store of [deps.sessionStore, deps.secretSessionStore]) {
    if (store === null) continue;
    try {
      // 이 함수는 수신 중(세션 구간 안)에 `void` 로 불린다 — 기다리지 않으므로 그 프레임이
      // 끝난 뒤에 지워진다.
      await withPeerSession(store, peerId, () => store.deleteSession(peerId));
    } catch (err) {
      console.warn(`[session-reset] 내 세션 폐기 실패 · peer=${peerId}:`, (err as Error).message);
    }
  }
  console.warn(`[session-reset] 내 세션도 폐기 · peer=${peerId} · 양쪽 모두 X3DH 재수립`);
}
