/**
 * 1:1 세션을 새로 맺자는 상대에게 **최근에 보낸 내 1:1 메시지를 다시 보낸다** (2026-10-21).
 *
 * ## 왜 필요한가 (운영 테스트플라이트 실측)
 *
 * 상대가 앱을 새로 깔면(다른 빌드에서 넘어옴 · 재설치) 상대 기기에는 나와의 세션이 없다. 그 사이 내가
 * 보낸 1:1 메시지는 옛 세션으로 봉인돼 있어 상대가 영영 열지 못한다 — 상대 앱은 "세션을 새로 맺자"
 * 고만 요청하고(`session_reset_request`) 그 메시지는 버려졌다. 첫 "ㅎㅇ" 가 안 보이던 원인이다.
 * 단톡의 `group-resend-on-key-request` 와 같은 방식으로, 요청을 받아 내 세션을 버린 직후 그 사람에게
 * 최근 내 메시지를 새 세션(X3DH)으로 다시 봉인해 보낸다.
 *
 * ## 무엇을 다시 보내나
 *
 * - **내가 보낸**, 이미 나간(`sent`) 메시지만 — 보내는 중 · 실패는 원래 재시도 경로가 맡는다.
 * - 최근 {@link DIRECT_RESEND_WINDOW_MS} 안, 대화마다 최대 {@link DIRECT_RESEND_MAX} 통.
 * - 일반 1:1 과, 그 상대와의 비밀 1:1 두 방(내가 방장 · 상대가 방장). 비밀 방은 내 K_author 로
 *   겉봉투를 씌운다(평소 발송과 같다). 내 K_author 가 앱에 없으면 그 방은 건너뛴다.
 * - 같은 메시지 id · 원래 시각 그대로 — 이미 가진 사람은 받는 쪽이 열지도 않고 넘긴다
 *   (`isDirectMessageAlreadyStored`).
 *
 * ## 상대 identity 가 바뀐 것을 알았을 때도 (2026-10-21 · Android 재설치 실측)
 *
 * Android 는 앱을 지우면 identity 까지 사라진다. 지워져 있던 동안 보낸 메시지는 **옛 identity 로
 * 겉봉투(Sealed Sender)가 봉인**돼, 새로 깐 앱은 겉봉투부터 못 연다(`sealed cert: AEAD tag verify
 * failed`). 누가 보냈는지도 겉봉투 안에 있어 상대는 재수립을 요청할 수조차 없다. 그래서 내 쪽에서
 * 상대 identity 가 바뀐 것을 처음 알게 되는 두 순간 — 내가 보내려다 알았을 때(`sealAndSendDirect`)와
 * 상대가 새 identity 로 첫 메시지를 보냈을 때(`normal-message-ws`) — 에도 같은 방식으로 다시 보낸다
 * ({@link resendAfterPeerIdentityRotated}).
 */

import type { IdentityKeyProvider } from '@/crypto/normal/identity';
import type { SessionStore } from '@/crypto/normal/session-store';

import { sealAndSendDirect } from './direct-send';
import { isEditBodyText } from './message-edit';
import type { NormalMessage } from './normal-message-db';
import { protectOutgoingIfRoomGated } from './normal-gate-outgoing';
import { messageIdHexToBytes } from './normal-media-body-codec';
import { secretDirectRoomIdsFor } from './secret-direct-room-id';

/** 다시 보내는 범위 — 상대가 새로 깔고 세션을 다시 맺자고 하기까지 걸리는 시간보다 넉넉히. */
export const DIRECT_RESEND_WINDOW_MS = 10 * 60_000;
/** 대화 하나에서 한 번에 다시 보내는 최대 수. */
export const DIRECT_RESEND_MAX = 30;
/** 같은 상대에게 다시 보내는 것을 접는 창 (재수립 요청이 겹쳐 와도 한 번). */
const RESEND_DEDUP_MS = 120_000;
const resentAt = new Map<string, number>();

/** 테스트 격리용 — 프로덕션에서 호출하지 않는다. */
export function __resetDirectResendDedup(): void {
  resentAt.clear();
}

/** 다시 보낼 내 메시지 — 오래된 것부터. */
export function pickDirectMessagesToResend(
  rows: readonly NormalMessage[],
  input: { currentUserId: string; now: number },
): NormalMessage[] {
  const since = input.now - DIRECT_RESEND_WINDOW_MS;
  return rows
    .filter(
      (r) =>
        r.senderId === input.currentUserId &&
        r.status === 'sent' &&
        r.lockedByAuthorId === undefined &&
        typeof r.bodyText === 'string' &&
        r.bodyText.length > 0 &&
        r.timestamp >= since &&
        messageIdHexToBytes(r.messageId) !== null,
    )
    .sort((a, b) =>
      a.timestamp !== b.timestamp
        ? a.timestamp - b.timestamp
        : a.messageId < b.messageId
          ? -1
          : a.messageId > b.messageId
            ? 1
            : 0,
    )
    .slice(-DIRECT_RESEND_MAX);
}

export interface DirectResendDeps {
  currentUserId: string;
  identityProvider: IdentityKeyProvider;
  identityPub: Uint8Array;
  /** 일반 1:1 세션 저장소. */
  sessionStore: SessionStore | null;
  /** 비밀 1:1 세션 저장소 (vault 가 안 열렸으면 null — 비밀 방은 건너뛴다). */
  secretSessionStore: SessionStore | null;
  identityLookup: (userId: string) => Promise<Uint8Array | null>;
  now: () => number;
  /** 대화 하나의 저장된 행 — 일반 1:1 은 상대 id, 비밀 1:1 은 방 id. */
  loadRows: (conversationId: string, secret: boolean) => Promise<NormalMessage[]>;
  /** 비밀 1:1 방의 내 K_author. 없으면 null. */
  myKAuthorBytes: (roomId: string) => Uint8Array | null;
}

/**
 * `peerUserId` 에게만 최근 내 1:1 메시지를 다시 보낸다. 보낸 수를 돌려준다.
 * 실패해도 던지지 않는다 — 세션 재수립은 이미 끝났고, 다시 보내기는 덤이다.
 */
export async function resendRecentDirectMessagesTo(
  peerUserId: string,
  deps: DirectResendDeps,
): Promise<number> {
  if (peerUserId === '' || peerUserId === deps.currentUserId) return 0;
  const now = deps.now();
  const last = resentAt.get(peerUserId);
  if (last !== undefined && now - last < RESEND_DEDUP_MS) return 0;
  resentAt.set(peerUserId, now);

  const targets: { conversationId: string; secret: boolean }[] = [
    { conversationId: peerUserId, secret: false },
    ...secretDirectRoomIdsFor(deps.currentUserId, peerUserId).map((roomId) => ({
      conversationId: roomId,
      secret: true,
    })),
  ];
  let sent = 0;
  let tried = 0;
  for (const target of targets) {
    const store = target.secret ? deps.secretSessionStore : deps.sessionStore;
    if (store === null) continue;
    const kAuthor = target.secret ? deps.myKAuthorBytes(target.conversationId) : null;
    if (target.secret && kAuthor === null) continue;
    let picks: NormalMessage[];
    try {
      picks = pickDirectMessagesToResend(
        await deps.loadRows(target.conversationId, target.secret),
        {
          currentUserId: deps.currentUserId,
          now,
        },
      );
    } catch {
      continue;
    }
    for (const row of picks) {
      const messageId = messageIdHexToBytes(row.messageId);
      const body = row.bodyText;
      if (messageId === null || body === null) continue;
      tried += 1;
      try {
        // 일반 1:1 모듈 보호 — 내 저장 줄은 평문이라, 이 방에 가리기를 켰으면 평소 발송처럼 보호 표시로 다시
        // 싼다(방 설정 기준 · 2026-11-03). 안 싸면 다시 보낸 글이 상대 화면에서 가려지지 않았다(2026-11-02).
        const wire = target.secret
          ? body
          : await protectOutgoingIfRoomGated(body, deps.currentUserId, target.conversationId);
        // 평소 발송과 같은 줄 · 같은 열쇠 · 같은 봉인 (`sealAndSendDirect`). 내 세션은 방금
        // 버렸으므로 첫 통이 새 X3DH 로 나간다. 수정본은 처음 보낼 때처럼 원격 알림 없이 —
        // 다시 보낸 수정본마다 상대 폰에 "새 메시지" 배너가 떴다 (2026-10-31 · `NormalSendOptions`).
        await sealAndSendDirect(
          {
            currentUserId: deps.currentUserId,
            identityProvider: deps.identityProvider,
            identityPub: deps.identityPub,
            sessionStore: store,
            identityLookup: deps.identityLookup,
            ...(kAuthor !== null && {
              secretConversationId: target.conversationId,
              getMyKAuthorBytes: () => kAuthor,
            }),
          },
          peerUserId,
          new TextEncoder().encode(wire),
          {
            externalMessageId: messageId,
            sendTs: row.timestamp,
            ...(isEditBodyText(body) && { silent: true }),
          },
        );
        sent += 1;
      } catch (err) {
        console.warn(
          `[direct-resend] 다시 보내기 실패 · to=${peerUserId} · id=${row.messageId} ·`,
          (err as Error).message,
        );
      }
    }
  }
  // 하나도 못 보냈으면(망 끊김 등) 접는 창을 풀어 다음 신호에 다시 해 본다.
  if (tried > 0 && sent === 0) resentAt.delete(peerUserId);
  if (tried > 0) {
    // ⚠️ release 에서도 남긴다 — "왜 그 사람에게만 옛 메시지가 다시 갔나" 를 가르는 단서다.
    console.warn(
      `[direct-resend] 키를 잃었거나 identity 가 바뀐 상대에게 최근 1:1 메시지 다시 보냄 · to=${peerUserId} · ${sent}/${tried}`,
    );
  }
  return sent;
}

let depsProvider: (() => DirectResendDeps | null) | null = null;

/** 앱 루트가 로그인 · 크립토 준비 뒤 주입한다. null 이면 다시 보내지 않는다. */
export function setDirectResendDepsProvider(
  provider: (() => DirectResendDeps | null) | null,
): void {
  depsProvider = provider;
}

/** 주입된 재료로 {@link resendRecentDirectMessagesTo}. 재료가 없으면 0. */
export async function resendRecentDirectTo(peerUserId: string): Promise<number> {
  const deps = depsProvider?.() ?? null;
  if (deps === null) return 0;
  return resendRecentDirectMessagesTo(peerUserId, deps);
}

/**
 * 상대 identity 가 바뀐 것을 알았다 — 옛 identity 로 봉인돼 상대가 못 여는 최근 내 메시지를 다시
 * 보낸다 (기다리지 않는다). 지금 하던 발송 · 수신의 잠금이 풀린 뒤 같은 줄로 나간다.
 */
export function resendAfterPeerIdentityRotated(peerUserId: string): void {
  void resendRecentDirectTo(peerUserId).catch((err: unknown) => {
    console.warn(
      `[direct-resend] identity 회전 후 다시 보내기 실패 · to=${peerUserId} ·`,
      (err as Error).message,
    );
  });
}
