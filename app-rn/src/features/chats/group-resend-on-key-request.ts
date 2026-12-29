/**
 * 내 그룹 키(SKDM)를 다시 달라는 멤버에게 **최근에 보낸 내 메시지를 다시 보낸다** (2026-10-21).
 *
 * ## 왜 필요한가 (에뮬 실측)
 *
 * 멤버가 키를 통째로 잃으면(다른 계정에 다녀옴 · 재설치) 나는 그 사실을 모른 채 "이미 내 키를 받은
 * 사람" 으로 보고 다음 단톡 메시지를 키 없이 보낸다. 받는 쪽은 그 메시지를 붙잡아 두고 키를 요청하는데
 * (`sender_key_dist_request`), 다시 보내 준 키는 이미 그 메시지 **뒤** 의 체인이라 붙잡아 둔 메시지는
 * 영영 열리지 않는다(`Replay`) — 그 한 통이 누락됐다. 체인은 되돌릴 수 없으므로 키만 다시 주는 것으로는
 * 고칠 수 없다. Signal 의 재전송 요청과 같은 방식으로, 키를 다시 준 직후 그 사람에게만 최근 내 메시지를
 * 새 체인으로 다시 봉인해 보낸다.
 *
 * ## 무엇을 다시 보내나
 *
 * - **내가 보낸**, 이미 나간(`sent`) 메시지만 — 보내는 중 · 실패는 원래 재시도 경로가 맡는다.
 * - 최근 {@link GROUP_RESEND_WINDOW_MS} 안, 최대 {@link GROUP_RESEND_MAX} 통.
 * - 그 사람이 **이 방에 들어온 뒤**(서버 `joined_at`) 것만. 나가 있던 동안의 대화나 들어오기 전
 *   대화를 다시 보내면 안 된다(비밀 단톡 재초대 규칙). 들어온 시각을 모르면 아무것도 안 보낸다.
 * - 같은 메시지 id · 원래 시각 그대로 — 이미 가진 사람은 받는 쪽이 한 줄로 합치고 배지도 올리지
 *   않는다(`isGroupMessageAlreadyStored`).
 *
 * 비밀 단톡은 내 K_author 로 겉봉투를 한 번 더 씌운다(평소 발송과 같다). 내 K_author 가 앱에 없으면
 * (모듈 미연결) 다시 보내지 않는다. 모듈에 새 명령을 보내지 않는다.
 *
 * 다시 봉인할 때마다 내 체인이 한 칸씩 나아간다. 다른 멤버는 그 칸들을 못 받지만, 다음 메시지에서
 * 앞으로 건너뛰므로(`groupRecv` skip forward) 문제없다.
 */

import { apiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { parseGroupMembers } from '@/api/hooks/useGroups';
import {
  encodeCtDouble,
  GroupEnvelopeCodec,
  sealGroupEnvelopeForRecipientViaProvider,
} from '@/crypto/normal/envelope';
import type { IdentityKeyProvider } from '@/crypto/normal/identity';
import type { SessionStore } from '@/crypto/normal/session-store';

import { inSendLane, withSenderChain } from './crypto-state-lock';
import { isEditBodyText } from './message-edit';
import type { NormalGroupMessage } from './normal-group-message-db';
import { protectOutgoingIfRoomGated } from './normal-gate-outgoing';
import { messageIdHexToBytes } from './normal-media-body-codec';
import { fetchIdentityPub, sendMessage as apiSendMessage } from './normal-message-api';

/** 다시 보내는 범위 — 키를 잃은 뒤 다시 요청하기까지 걸리는 시간보다 넉넉히. */
export const GROUP_RESEND_WINDOW_MS = 10 * 60_000;
/** 한 번에 다시 보내는 최대 수. */
export const GROUP_RESEND_MAX = 30;
/** 들어온 시각과 내 시계의 어긋남 여유 — 들어오기 직전 메시지가 섞이지 않게 조금 뒤부터. */
const JOIN_SKEW_MS = 2_000;
/** 같은 사람 · 같은 방에 다시 보내는 것을 접는 창 (키 요청이 몇 번 겹쳐 와도 한 번). */
const RESEND_DEDUP_MS = 120_000;
const resentAt = new Map<string, number>();

/** 테스트 격리용 — 프로덕션에서 호출하지 않는다. */
export function __resetGroupResendDedup(): void {
  resentAt.clear();
}

/**
 * 그 사람이 1:1 세션을 새로 맺자고 했다(키를 잃은 기기) — 그 사람에게 다시 보낸 기록을 모든 방에서
 * 지운다 (2026-10-21 · 운영 시험: 새로 설치한 옛 앱).
 *
 * 새로 설치한 기기는 내 옛 1:1 세션으로 봉인한 키(SKDM)를 못 연다. 그래서 키를 다시 달라고 했을 때
 * 보낸 키와 **같이 보낸 최근 메시지가 모두 헛것**이 되고, 세션을 새로 맺은 뒤 다시 온 요청에는 위의
 * 2분 창에 걸려 다시 보내지 않았다 — 첫 메시지가 그대로 누락됐다. 지워 두면 다음 요청에 새 세션으로
 * 키를 보낸 **뒤에** 다시 보낸다.
 */
export function forgetResendFor(requesterId: string): void {
  for (const key of [...resentAt.keys()])
    if (key.endsWith(`::${requesterId}`)) resentAt.delete(key);
}

/** 다시 보낼 내 메시지 — 오래된 것부터. */
export function pickMessagesToResend(
  rows: readonly NormalGroupMessage[],
  input: { currentUserId: string; now: number; joinedAt: number },
): NormalGroupMessage[] {
  const since = Math.max(input.now - GROUP_RESEND_WINDOW_MS, input.joinedAt + JOIN_SKEW_MS);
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
    .slice(-GROUP_RESEND_MAX);
}

/** 서버 멤버 목록의 그 사람 `joined_at` (ms). 모르면 null. */
async function joinedAtFromServer(groupId: string, userId: string): Promise<number | null> {
  try {
    const raw = await apiClient.request(endpoints.conversationMembers(groupId));
    const joined = parseGroupMembers(raw).find((m) => m.username === userId)?.joined_at;
    if (typeof joined !== 'string' || joined === '') return null;
    const ms = Date.parse(joined.replace(/(\.\d{3})\d+/, '$1'));
    return Number.isFinite(ms) ? ms : null;
  } catch {
    return null;
  }
}

export interface GroupResendDeps {
  currentUserId: string;
  identityProvider: IdentityKeyProvider;
  identityPub: Uint8Array;
  sessionStore: SessionStore;
  identityLookup?: (userId: string) => Promise<Uint8Array | null>;
  now: () => number;
  /** 이 방의 저장된 행 (일반 / 비밀 그룹 저장소). */
  loadRows: (groupId: string) => Promise<NormalGroupMessage[]>;
  /** 비밀 그룹의 내 K_author (겉봉투). 없으면 null. */
  myGroupKAuthorBytes: (groupId: string) => Uint8Array | null;
  /** 그 사람이 이 방에 들어온 서버 시각 — 테스트 주입용, 기본은 서버 멤버 목록. */
  joinedAtOf?: (groupId: string, userId: string) => Promise<number | null>;
}

/**
 * 내 단톡 글 하나를 **그 사람들에게만** 지금 체인으로 봉인해 보낸다(원래 id · 시각 그대로). 평소 발송처럼 암호화는
 * 한 번이라 체인은 한 칸만 간다. 못 보낸 사람을 돌려주고, 내 체인이 아직 없으면 null. 평소 발송과 같은 줄 · 같은
 * 열쇠 — 같은 그룹의 발송 · 수신과 체인이 겹치지 않게.
 */
export async function sealAndSendGroupRow(
  groupId: string,
  row: { messageId: Uint8Array; body: string; timestamp: number; silent: boolean },
  recipients: readonly { id: string; pub: Uint8Array }[],
  deps: Pick<
    GroupResendDeps,
    'currentUserId' | 'identityProvider' | 'identityPub' | 'sessionStore' | 'identityLookup'
  >,
  kAuthor: Uint8Array | null,
): Promise<{ id: string; error: unknown }[] | null> {
  return inSendLane(`group:${groupId}`, async () => {
    const inner = await withSenderChain(deps.sessionStore, groupId, async () => {
      const state = await deps.sessionStore.loadSenderChain(groupId);
      if (state === null || state.ownChain.chainKey.length === 0) return null;
      const codec = new GroupEnvelopeCodec({
        identityProvider: deps.identityProvider,
        senderId: deps.currentUserId,
        recipientLookup: deps.identityLookup ?? fetchIdentityPub,
        now: () => row.timestamp,
      });
      const enc = await codec.encodeGroup(groupId, new TextEncoder().encode(row.body), state);
      await deps.sessionStore.saveSenderChain(groupId, enc.stateNext);
      return enc.wire;
    });
    if (inner === null) return null;
    const failed: { id: string; error: unknown }[] = [];
    for (const r of recipients) {
      try {
        let wire = await sealGroupEnvelopeForRecipientViaProvider({
          innerEnvelopeBytes: inner,
          recipientId: r.id,
          recipientIdentityPub: r.pub,
          timestamp: row.timestamp,
          messageId: row.messageId,
          senderId: deps.currentUserId,
          senderIdentityPub: deps.identityPub,
          senderSign: (msg) => deps.identityProvider.sign(msg),
        });
        if (kAuthor !== null) wire = encodeCtDouble(kAuthor, deps.currentUserId, wire).ctDouble;
        // 수정본은 처음 보낼 때처럼 원격 알림 없이 — 다시 보낸 수정본마다 그 사람 폰에 "새 메시지"
        // 배너가 떴다 (2026-10-31 · `OutboundEnvelope.silent`).
        await apiSendMessage({
          recipientId: r.id,
          wire,
          conversationId: groupId,
          ...(row.silent && { silent: true }),
        });
      } catch (error) {
        failed.push({ id: r.id, error });
      }
    }
    return failed;
  });
}

/**
 * `requesterId` 에게만 최근 내 메시지를 다시 보낸다. 보낸 수를 돌려준다.
 * 실패해도 던지지 않는다 — 키 재배포는 이미 끝났고, 다시 보내기는 덤이다.
 */
export async function resendRecentGroupMessagesTo(
  groupId: string,
  requesterId: string,
  deps: GroupResendDeps,
): Promise<number> {
  if (requesterId === '' || requesterId === deps.currentUserId) return 0;
  const key = `${groupId}::${requesterId}`;
  const now = deps.now();
  const last = resentAt.get(key);
  if (last !== undefined && now - last < RESEND_DEDUP_MS) return 0;

  const joinedAt = await (deps.joinedAtOf ?? joinedAtFromServer)(groupId, requesterId);
  if (joinedAt === null) return 0; // 들어온 시각을 모르면 보내지 않는다(fail-closed).
  const kAuthor = groupId.startsWith('sg_') ? deps.myGroupKAuthorBytes(groupId) : null;
  if (groupId.startsWith('sg_') && kAuthor === null) return 0;

  let picks: NormalGroupMessage[];
  try {
    picks = pickMessagesToResend(await deps.loadRows(groupId), {
      currentUserId: deps.currentUserId,
      now,
      joinedAt,
    });
  } catch {
    return 0;
  }
  if (picks.length === 0) return 0;
  resentAt.set(key, now);

  const lookup = deps.identityLookup ?? fetchIdentityPub;
  const recipientPub = await lookup(requesterId).catch(() => null);
  if (recipientPub === null) return 0;

  let sent = 0;
  for (const row of picks) {
    const messageId = messageIdHexToBytes(row.messageId);
    const stored = row.bodyText;
    if (messageId === null || stored === null) continue;
    try {
      // 일반 단톡 모듈 보호 — 내 저장 줄은 평문이라, 이 방에 가리기를 켰으면 평소 발송처럼 보호 표시로 다시
      // 싼다(2026-11-02 · 방 설정 기준 2026-11-03).
      // 잠금 밖에서 — 등록 기록 읽기가 같은 그룹의 수신 복호를 막지 않게.
      const body = groupId.startsWith('sg_')
        ? stored
        : await protectOutgoingIfRoomGated(stored, deps.currentUserId, groupId);
      const out = { messageId, body, timestamp: row.timestamp, silent: isEditBodyText(stored) };
      const to = [{ id: requesterId, pub: recipientPub }];
      const failed = await sealAndSendGroupRow(groupId, out, to, deps, kAuthor);
      if (failed === null) continue;
      if (failed.length > 0) throw failed[0]!.error;
      sent += 1;
    } catch (err) {
      console.warn(
        `[group-resend] 다시 보내기 실패 · group=${groupId} · to=${requesterId} · id=${row.messageId} ·`,
        (err as Error).message,
      );
    }
  }
  // ⚠️ release 에서도 남긴다 — "왜 그 사람에게만 옛 메시지가 다시 갔나" 를 가르는 단서다.
  console.warn(
    `[group-resend] 키를 다시 달라는 멤버에게 최근 메시지 다시 보냄 · group=${groupId} · to=${requesterId} · ${sent}/${picks.length}`,
  );
  return sent;
}
