/**
 * Normal 1:1 messages · WS subscription wiring · Phase 1 M9 B2.
 *
 * `_layout.tsx` 가 · auth + crypto 하이드레이션 이후 · 이 훅 하나로 · Signal
 * `/messages/subscribe` 소켓을 · 열어둔다. inbound E2EE 봉투를 · 복호 후 · 로컬
 * `useNormalSignalMessageStore` 에 · append — 스레드 진입 시 · 별도 fetch 없이
 * 즉시 · 렌더된다.
 *
 * Gating:
 *   • username.length > 0 (crypto `ready` 는 보지 않는다 — 아래 effect 주석)
 *   • identityProvider · sessionStore · prekeyStore 모두 · non-null
 *   위 조건이 · 하나라도 · 깨지면 · 조용히 · skip (unmount 처럼 · unsubscribe).
 *   재로그인 · 계정 전환 시 · username 변화 → 이전 구독 정리 후 · 새로 열림.
 *
 * M9 refactor: `recipientPrivProvider` 훅 · 제거. Sealed Sender unwrap 은 · 이제
 * `identityProvider.dh` 로 · 라우팅 · X3DH respond 의 DH2 도 · 마찬가지. 따라서
 * · Native Keystore / iOS Keychain 이 · 유효한 · 프로덕션 부트에서도 · WS 는
 * · 정상 동작. `respondPrekeyMaterial` 은 · signed prekey (priv/pub) + identity_pub
 * 만 반환 · identity_priv 는 · 더 이상 · 넘기지 않는다.
 */

import { useEffect } from 'react';

import type { IdentityKeyProvider } from '@/crypto/normal/identity';
import type { PrekeyStore } from '@/crypto/normal/prekeys';
import type { SessionStore } from '@/crypto/normal/session-store';
import { chatSocket } from '@/api/ws/socket-client';
import { useAuthStore } from '@/store/auth-store';
import { useCryptoStore } from '@/store/crypto-store';

import { kauthorRelayDispatcher } from '@/features/module/option-b/kauthor-relay-dispatcher';
import {
  onlinePeerFromPresence,
  pendingSecretKAuthorAxes,
} from '@/features/module/option-b/offline-peer-secret-lock';
import { useKAuthorSessionStore } from '@/features/module/option-b/k-author-session-store';
import { fetchModuleIdentityPub } from '@/features/module/option-b/module-identity-api';
import { useSecretVaultStore } from '@/features/module/option-b/secret-vault-store';
import { isBlockedUser, useBlockedUsersStore } from '@/features/friends/blocked-users-store';
import type { AuthorId, ConversationId } from '@/features/module/option-b/types';

import type { WsSignalEvent } from '@/api/ws/events';

import { handleMessageActionSignal } from './app-message-action-handler';
import { useMessageReactionsStore } from './message-reactions-store';
import { adjustIncomingBody } from './module-gate-peer';
import { decodeEditBodyText, isEditBodyText } from './normal-edit-body-codec';
import { shouldDropBlockedSender } from './blocked-sender-check';
import { decodeTtlBodyText } from './normal-ttl-body-codec';
import { isSealedBodyText } from './normal-sealed-envelope';
import {
  isTtlMessage,
  releaseTtl,
  rememberTtl,
  scheduleTtlDelete,
  startTtlSeenOnPc,
  ttlLeftSec,
} from './ttl-schedule';
import { fetchIdentityPub, requestSessionReset } from './normal-message-api';
import { dropPeerSessionsLocally } from './session-reset-request-handler';
import { resendAfterPeerIdentityRotated } from './direct-resend-on-session-reset';
import { deriveKAuthorConversationId, SecretSignalInsertError } from './secret-signal-message-db';
import { useSystemNoticeStore } from './system-notice-store';
import type { SecretSignalMessageDao } from './secret-signal-message-db';
import { inInboundLane } from './crypto-state-lock';
import {
  processDelivery,
  secretInboundLane,
  subscribeNormalMessages,
  type DecodedNormalMessage,
  type NormalMessageWsConfig,
  type RespondPrekeyMaterialProvider,
} from './normal-message-ws';
import { publishIncomingNormalMessage } from '@/features/notifications/incoming-message-bus';
import { useUnreadStore } from '@/features/notifications/unread-store';
import {
  HISTORY_PER_PEER,
  historyRowsOf,
  pcCopyOf,
  queuePcSync,
  startPhoneDevices,
} from '@/features/linked-devices/phone-device-service';
import { learnPokeKey, pokeKeyFor } from '@/features/poke/poke-actions';
import { applyPcSchedule } from '@/features/schedule/pc-schedule';
import { sealAndSendDirect } from './direct-send';
import { isModuleGateRoom } from './module-gate-room-store';
import {
  acceptDeviceGroupMessage,
  groupUnreadAfter,
  loadGroupHistoryForPc,
  loadGroupMessageForPc,
} from './normal-group-subscription';
import { protectOutgoingIfRoomGated } from './normal-gate-outgoing';
import { messageIdHexToBytes } from './normal-media-body-codec';
import { relayPcGroupText, runPcRoomCommand, savePcRoomKey } from './pc-room-requests';
import { loadPcSettings, watchPcSettings } from './pc-settings';
import { pushOwnReadCursors } from './push-own-read-cursors';
import { bytesToBase64 } from '@/crypto/normal/prekeys';
import {
  getCtDoublePendingStore,
  registerCtDoubleReplayHandler,
  registerPendingInsertFlusher,
} from '@/features/module/option-b/ct-double-pending-store';

import { buildDefaultRespondPrekeyMaterial } from './respond-prekey-material';
import { useNormalSignalMessageStore } from './normal-signal-message-store-instance';
import { useReadReceiptStore } from './read-receipt-store';
import { tryAcquireMyKAuthorIfModuleReady } from './secret-conversation-started-handler';
import { secretDirectOwnerUserId } from './secret-direct-room-id';
import {
  predatesSecretRoomDeletion,
  useSecretPeerConversationsStore,
} from './secret-peer-conversations-store';
import { useSecretSignalMessageStore } from './secret-signal-message-store-instance';
import type { NormalMessage } from './normal-message-db';

export interface BuildNormalMessageWsConfigInput {
  currentUserId: string;
  identityProvider: IdentityKeyProvider;
  identityPub: Uint8Array;
  sessionStore: SessionStore;
  prekeyStore: PrekeyStore;
  /**
   * Slice 10 · Option A · § 7 · chain_state · vault 이관.
   * 서버가 · WS 프레임에 · roomId 를 · 실었으면 · vault SessionStore · 사용해 · decode.
   * 미제공 이거나 · null · 이면 · 정상 sessionStore · fallback (Slice 9 · 이전 · 동작).
   */
  secretSessionStore?: SessionStore | null;
  onDecodedMessage: (msg: DecodedNormalMessage) => void;
  onError?: (err: Error, receiptId: string | null) => void;
  /** 테스트 · 결정성 override 훅. */
  now?: () => number;
  identityLookup?: (userId: string) => Promise<Uint8Array | null>;
  respondPrekeyMaterial?: RespondPrekeyMaterialProvider;
}

/**
 * 세션 재수립 요청 dedup 창.
 *
 * 세션이 한 번 끊기면 그 상대의 프레임이 여러 개 밀려 있어, 프레임마다 요청하면 같은
 * signal 이 무더기로 나간다. 상대가 세션을 버리고 다음 발송을 하기까지의 왕복을
 * 감안해 넉넉히 잡는다 — 그래도 안 나으면 다음 창에서 다시 요청한다.
 */
const SESSION_RESET_REQUEST_DEDUP_MS = 30_000;
const sessionResetRequestedAt = new Map<string, number>();

/**
 * 테스트 격리용 — 모듈 수명 동안 살아 있는 dedup 맵을 비운다.
 * 프로덕션에서 호출하지 않는다 (그룹 축 `__testing.resetDedup` 과 같은 규율).
 */
export function __resetSessionResetRequestDedup(): void {
  sessionResetRequestedAt.clear();
}

/**
 * 크립토 store 재료로 · `NormalMessageWsConfig` 조립. 테스트는 ·
 * `respondPrekeyMaterial` 를 · override 해서 · fixture 세팅.
 */
export function buildNormalMessageWsConfig(
  input: BuildNormalMessageWsConfigInput,
): NormalMessageWsConfig {
  return {
    currentUserId: input.currentUserId,
    identityProvider: input.identityProvider,
    sessionStore: input.sessionStore,
    prekeyStore: input.prekeyStore,
    // Slice 10 · null/undefined · 둘 다 · 안전 fallback · 로 · 라우팅 층이 · 판정.
    secretSessionStore: input.secretSessionStore ?? null,
    identityLookup: input.identityLookup ?? fetchIdentityPub,
    now: input.now ?? (() => Date.now()),
    respondPrekeyMaterial:
      input.respondPrekeyMaterial ??
      buildDefaultRespondPrekeyMaterial({
        identityPub: input.identityPub,
        prekeyStore: input.prekeyStore,
      }),
    onDecodedMessage: input.onDecodedMessage,
    ...(input.onError !== undefined && { onError: input.onError }),
    // 내 세션이 죽었다는 확정 신호 — 상대에게 재수립을 요청한다 (2026-08-16).
    // 이게 없으면 상대는 자기 봉투가 버려지는 걸 알 방법이 없어 영구 단방향 불통이다.
    // 짧은 창 안의 중복 요청은 접는다 — 한 번 끊긴 세션은 프레임이 여러 개 밀려 있어
    // 프레임마다 요청하면 같은 신호가 무더기로 나간다.
    isAlreadyStored: (conversationId: string, messageId: string, secret: boolean) =>
      isDirectMessageAlreadyStored(
        secret ? useSecretSignalMessageStore : useNormalSignalMessageStore,
        conversationId,
        messageId,
      ),
    onPeerSessionLost: (peerId: string) => {
      const now = Date.now();
      const last = sessionResetRequestedAt.get(peerId) ?? 0;
      if (now - last < SESSION_RESET_REQUEST_DEDUP_MS) return;
      sessionResetRequestedAt.set(peerId, now);
      // ⚠️ **내 세션도 버린다** (2026-08-17). 세션은 두 사람이 공유하는 상태라
      // 한쪽만 버리면 반대 방향이 즉시 깨진다 — 자세한 경위는
      // `dropPeerSessionsLocally` 주석 참고. 원래의 "내가 세션을 잃어서 요청하는"
      // 시나리오에서는 지울 것이 없어 no-op 이다.
      void dropPeerSessionsLocally(peerId);
      void requestSessionReset(peerId).catch((err: unknown) => {
        // 실패해도 다음 프레임에서 같은 판정이 다시 나므로 재시도는 자연히 일어난다.
        console.warn(
          `[normal-message-subscription] session reset request failed · peer=${peerId}:`,
          (err as Error).message,
        );
      });
    },
    // 상대가 새 identity 로 왔다 — 옛 identity 로 봉인돼 못 연 내 최근 메시지를 다시 보낸다.
    onPeerIdentityRotated: resendAfterPeerIdentityRotated,
    // Phase D · Wire K_author 봉인 · 비밀 프레임 · unwrap 재료.
    //
    // 상대 K_author lookup · axis (conversationId=self, authorId=sender). 캐시 miss · null 반환
    // → recv handler · ct_double 을 · pending 큐에 · 넣고 · NO-ACK · 서버 재전송 시 재시도.
    // K_author 축은 WS 층이 봉투 버전을 보고 정해 넘겨준다 (v3=방 id · v2=내 이름).
    getRemoteKAuthorBytes: (authorId: string, conversationId: string) => {
      const cached = useKAuthorSessionStore
        .getState()
        .peek(authorId as AuthorId, conversationId as ConversationId);
      return cached?.bytes ?? null;
    },
    ctDoublePendingStore: getCtDoublePendingStore(),
    // K_author 캐시 miss → 그 자리에서 릴레이 획득 시작 (2026-08-06 fix).
    //
    // 이게 없으면 새 상대의 첫 비밀 메시지가 영영 안 보인다 — pending 큐는
    // 넣기만 하고 drain 은 획득 성공 시에만 돌기 때문이다. 수신자는 복호 전이라
    // 알림도 배지도 못 받아 방을 열 이유가 없으니, 아무도 획득을 시작하지 않는
    // 교착이었다 (normal-message-ws.ts 의 onRemoteKAuthorMissing 주석 참고).
    //
    // conversationId 는 나 자신이다 — 상대가 작성자인 K_author 의 peer 축은 수신자다
    // (deriveKAuthorConversationId 규율). fire-and-forget · 실패는 서버 재전송과 방
    // 진입 effect 가 받는다. 중복 호출은 store 의 in-flight coalescing 이 합친다.
    // 겉봉투가 안 열리면 낡은 키다 — 버려야 다음 재전송이 "키 없음" 경로를 타고
    // 재획득으로 이어진다. 안 버리면 같은 실패를 무한 반복한다 (폭파 뒤 상대가
    // 새 K_author 를 발급한 경우).
    onStaleKAuthor: (authorId, conversationId) => {
      useKAuthorSessionStore
        .getState()
        .releaseKAuthor(authorId as AuthorId, conversationId as ConversationId);
    },
    onRemoteKAuthorMissing: (authorId, conversationId) => {
      void acquireRemoteKAuthorViaRelay({
        authorId: authorId as AuthorId,
        conversationId: conversationId as ConversationId,
      }).catch((err: unknown) => {
        if (__DEV__) {
          // eslint-disable-next-line no-console
          console.warn(
            `[normal-message-subscription] pending K_author 획득 실패 · author=${authorId} ·`,
            (err as Error).message,
          );
        }
      });
    },
  };
}

/**
 * 복호된 봉투를 · 로컬 store row 로 · 매핑 후 · append. plaintext 는 · UTF-8
 * 텍스트로 · decode (media 봉투는 · Phase 2 에서 · JSON payload 로 · 확장).
 *
 * Phase 1 M9 · Slice 9 · Option B · `storageKey` 는 · row 의 · conversationId 필드 ·
 * 및 · store 의 · Map 키로 · 함께 사용된다. 정상 채팅은 · peerUserId (=senderId),
 * 비밀 채팅은 · WS 프레임에서 · 복원한 · roomId · 를 · 사용해 · 두 방의 · rows 가
 * · 서로 · 다른 · store 에 · 저장되도록 · 한다.
 */
function decodedToRow(
  currentUserId: string,
  msg: DecodedNormalMessage,
  storageKey: string,
): NormalMessage {
  const raw = new TextDecoder().decode(msg.plaintext);
  // 3초펑 — 타이머 껍질은 **저장 전에 벗긴다.** 화면·DAO 는 타이머를 몰라도 되고,
  // 껍질째 저장하면 본문에 헤더가 그대로 보인다. 카운트는 여기서 걸지 않는다 —
  // 받은 순간이 아니라 **읽은 순간**부터여야 한다 (`markReadWithTtl`).
  const ttl = decodeTtlBodyText(raw);
  // 상대가 이 방의 '모듈 없으면 가리기' 를 켜거나 끈 시각 이전 글이면 그 설정대로 저장한다(2026-11-03).
  const bodyText = adjustIncomingBody(storageKey, msg.senderId, msg.timestamp, ttl?.body ?? raw);
  if (ttl !== null) rememberTtl(storageKey, msg.messageId, ttl.sec);
  return {
    messageId: msg.messageId,
    conversationId: storageKey,
    senderId: msg.senderId,
    recipientId: currentUserId,
    bodyText,
    timestamp: msg.timestamp,
    status: 'delivered',
  };
}

/**
 * K_author 원격 획득 · 릴레이 소켓 왕복 후 · 스토어에 캐시. 성공 시 · caller 가
 * flushPending → 재-insert 순으로 회복.
 *
 * ⚠️ authorIkPub · 은 · **상대 모듈** 의 Ed25519 identity_pub · 이어야 한다.
 * KAUTHOR_SERVE 는 · 저자 폰이 · 저자 **모듈** 의 identity_priv (NVS) · 로 서명 ·
 * KAUTHOR_ACCEPT 검증 · 은 · 같은 · 저자 모듈의 · identity_pub · 로 · 이루어진다.
 * 폰의 X3DH identity_pub · 을 · 넘기면 · 항상 · AUTH_FAIL. 상대 모듈 pub 은 · 서버 ·
 * `/module_identity/{user_id}` · 파이프라인 · (fetchModuleIdentityPub) 로 · 조회.
 */
async function acquireRemoteKAuthorViaRelay(params: {
  authorId: AuthorId;
  conversationId: ConversationId;
}): Promise<void> {
  const authorIkPub = await fetchModuleIdentityPub(params.authorId);
  if (authorIkPub === null) {
    throw new Error(
      `normal-message-subscription: peer module identity not registered · author=${params.authorId} · cannot verify K_author`,
    );
  }
  await useKAuthorSessionStore.getState().acquireRemoteKAuthor({
    authorId: params.authorId,
    conversationId: params.conversationId,
    authorIkPub,
    sendToServer: (payload) => kauthorRelayDispatcher.requestRemoteKAuthor(payload),
  });
}

/**
 * 방장 각자 생성 (task #14) · 첫 비밀 메시지 수신 폴백.
 *
 * 시작 신호(`secret_conversation_started`)는 peer 축이라 서버 오프라인 큐가 없어
 * 수신자가 오프라인이었으면 유실된다. 첫 비밀 메시지 도착이 방 존재의 확실한
 * 증거이므로, append 성공 직후 여기서 방 기록 + 자기 K_author 확보를 보장한다.
 *
 * ⚠️ 절대 throw 하면 안 된다 — 이 함수는 onDecodedMessage 의 try 안에서 돌고,
 * throw 는 곧 NO-ACK(서버 재전송)이다. 방 기록 실패는 목록 노출 지연일 뿐이라
 * 수신 계약을 흔들 이유가 없다. K_author 확보는 모듈 미부착이면 조용히 skip
 * (진입 시 unknown_room 폴백 mint 가 최종 안전망).
 *
 * 내가 지운 방이면 **되살린다** (2026-10-20) — "지우더라도 상대방이 메시지를 보내면
 * 거기서부터 새로 생긴다". 여기 오는 메시지는 지운 뒤에 보낸 새 메시지뿐이다 (지우기
 * 전에 보낸 것은 저장 전에 `isStaleMessageForDeletedSecretRoom` 이 버린다). 옛 이력은
 * 지울 때 이미 없어졌으므로 방은 이 메시지부터 시작한다.
 */
export function autoRegisterSecretPeerConversation(
  storageKey: string,
  senderId: string,
  selfUserId: string,
): void {
  try {
    // `storageKey` 는 WS 층이 정한 저장 축이다 — v3 봉투면 **방 id**, v2 면 발신자.
    // 1:1 수신이라 이 대화의 상대는 어느 쪽이든 발신자다.
    //
    // 방장은 **방 id 에서 도출**한다 (정본). 도출이 안 되는 v2 축에서만 예전
    // 추정("보낸 쪽이 방장")으로 떨어진다 — 그 추정이 두 기기에서 어긋나던 문제가
    // 방 id 도출로 사라진 자리다.
    const owner = secretDirectOwnerUserId(storageKey, selfUserId, senderId) ?? senderId;
    // 살아 있는 방이면 noteStarted 와 똑같이 멱등이다 — 다른 점은 지운 방을 되살리는 것뿐.
    useSecretPeerConversationsStore
      .getState()
      .revive({ roomId: storageKey, peer: senderId, createdBy: owner });
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn(
      '[normal-message-subscription] secret peer 방 기록 실패 (수신 계약엔 무해):',
      (err as Error).message,
    );
  }
  tryAcquireMyKAuthorIfModuleReady(storageKey, selfUserId);
}

/**
 * 지운 비밀 1:1 방에 **지우기 전에 보낸** 메시지가 늦게 왔는가 (2026-10-20).
 *
 * 지운 뒤에도 서버 큐 · 재전송으로 옛 메시지가 들어온다 (오프라인이던 동안 쌓인 것, 키가
 * 없어 NO-ACK 됐던 것). 그걸 저장하면 지운 방이 옛 대화로 되살아나므로, 호출부는 저장하지
 * 않고 **ACK 만** 해서 서버 큐를 비운다. 판정은 보낸 시각 대 지운 시각 — 시계 차이 여유는
 * `predatesSecretRoomDeletion` 참조.
 *
 * 방 기록(지운 방 표식)이 SecureStore 에서 다 올라온 뒤에 판정한다 — 부트 직후 서버가 큐를
 * 쏟아낼 때 hydrate 가 아직이면 표식을 못 보고 옛 메시지를 저장한다.
 */
export async function isStaleMessageForDeletedSecretRoom(
  storageKey: string,
  timestamp: number,
): Promise<boolean> {
  await useSecretPeerConversationsStore.getState().hydrate();
  return predatesSecretRoomDeletion(
    useSecretPeerConversationsStore.getState().records[storageKey],
    timestamp,
  );
}

/**
 * 이 대화에 그 메시지가 이미 저장돼 있는가 — 화면 캐시를 먼저 보고, 없으면 저장소를 본다.
 * 저장소를 못 읽으면 "없다" 로 본다(예전처럼 저장 · 알림 — 빠뜨리는 것보다 낫다).
 */
export async function isDirectMessageAlreadyStored(
  store: typeof useNormalSignalMessageStore,
  conversationId: string,
  messageId: string,
): Promise<boolean> {
  const state = store.getState();
  const rows = state.messagesByConversation.get(conversationId);
  if (rows?.some((m) => m.messageId === messageId) === true) return true;
  try {
    return (await state.dao?.hasMessage?.(messageId)) === true;
  } catch {
    return false;
  }
}

/**
 * 그 작성자의 K_author 가 막 들어왔다 — 그 사람 때문에 잠긴(🔒) 행을 들고 있는 비밀 1:1 방을
 * 다시 읽는다 (2026-10-23). 다시 읽은 방 수를 돌려준다.
 *
 * 잠김은 **읽는 순간** 정해진다 — DAO 가 행을 풀 때 캐시를 본다(`rowToMessage`). 그래서 이미
 * 그려진 🔒 는 키가 캐시에 들어와도 저절로 풀리지 않고, 누군가 방을 다시 읽어야 한다. 그런데
 * 키가 들어오는 길 중 다시 읽는 것은 restore 스윕 성공 · 방 진입뿐이었고, 키 없는 프레임을 받아
 * 그 자리에서 획득한 경우(`onRemoteKAuthorMissing`)와 작성자 재접속 재요청은 키만 넣고 끝났다.
 * 실기기(2026-10-22): 상대가 잠깐 백그라운드에 다녀온 뒤 restore 스윕이 두 번 다 실패해 다시
 * 읽기를 건너뛰었고 키는 그 뒤 다른 길로 왔다 — 열린 방은 11통 중 9통이 잠긴 채였는데 DB 를
 * 다시 읽으면 0통이었다.
 *
 * 그래서 모든 도착이 지나는 `notifyKAuthorArrived` 에서 부른다. 다시 읽는 방은 둘 다 맞을 때뿐이다:
 *   - 그 작성자 때문에 잠긴 행을 **들고 있다** — 안 들고 있는 방은 열 때 어차피 새로 읽는다.
 *     다 풀린 뒤에는 도착이 되풀이돼도 다시 읽지 않는다.
 *   - 그 방의 K_author 축으로 키가 **실제로 캐시에 있다** — 그룹 키나 다른 방의 키가 왔을
 *     때는 다시 읽어 봐야 그대로 잠겨 있다.
 * 다시 읽기는 들고 있는 만큼만 푼다(`loadConversation` 의 쪽 규칙) — 방 전체를 읽지 않는다.
 */
export async function reloadSecretRoomsLockedBy(
  authorId: string,
  selfUserId: string,
): Promise<number> {
  const rooms: string[] = [];
  for (const [roomId, rows] of useSecretSignalMessageStore.getState().messagesByConversation) {
    if (!rows.some((m) => m.lockedByAuthorId === authorId)) continue;
    // DAO 가 이 방의 행을 풀 때 보는 축과 같은 값이다 (`rowToMessage`).
    const axis = deriveKAuthorConversationId(authorId as AuthorId, roomId, selfUserId as AuthorId);
    if (useKAuthorSessionStore.getState().peek(authorId as AuthorId, axis) === null) continue;
    rooms.push(roomId);
  }
  for (const roomId of rooms) {
    try {
      await useSecretSignalMessageStore.getState().loadConversation(roomId);
    } catch (err) {
      console.warn(
        `[normal-message-subscription] K_author 도착 · 잠긴 방 다시 읽기 실패 · room=${roomId}:`,
        (err as Error).message,
      );
    }
  }
  return rooms.length;
}

/**
 * Root layout 훅. auth + crypto 준비되면 · 한 번만 · 구독을 · 열고 · username
 * 변화 · 언마운트 시 · 언서브. 재구독은 · React effect cleanup 이 · 담당.
 */
export function useNormalMessageSubscription(): void {
  const username = useAuthStore((s) => s.username);
  const identityProvider = useCryptoStore((s) => s.identityProvider);
  const identityPub = useCryptoStore((s) => s.identityPub);
  const sessionStore = useCryptoStore((s) => s.sessionStore);
  const prekeyStore = useCryptoStore((s) => s.prekeyStore);
  // Slice 10 · Option A · vault SessionStore · phase='open' · 시 · non-null · 서버가
  // WS · 프레임에 · roomId · 실었을 · 때 · 이 · store · 로 · decode. vault · 준비 안 됨
  // (phase !== 'open') · 이면 · null · processDelivery · 정상 sessionStore · fallback.
  const secretSessionStore = useSecretVaultStore((s) => s.sessionStore);
  const appendMessage = useNormalSignalMessageStore((s) => s.appendMessage);
  const appendSecretMessage = useSecretSignalMessageStore((s) => s.appendMessage);

  useEffect(() => {
    // ⚠️ crypto `ready` 도, 서버 identity 등록(`identityRegistered`)도 **기다리지 않는다.**
    // 로컬 스토어 넷이 나오면 바로 연다. `ready` 는 서버 등록 왕복(몇 초)까지 끝나야
    // 올라가서, 그걸 기다리면 앱을 켠 뒤 그 몇 초 동안 채팅이 안 오다가 한꺼번에 몰려
    // 왔다(2026-10-17). 스토어는 crypto-store 가 3단계 직후 먼저 내놓는다.
    //
    // 수신·복호는 로컬 스토어(identityProvider · sessionStore · prekeyStore)만 있으면
    // 된다. 서버 등록은 "남이 나에게 새 대화를 걸 수 있는가" 의 문제라 수신 채널을
    // 여는 조건이 아니다. 예전에는 이걸 조건으로 걸어서, 부트 때 네트워크가 잠깐
    // 없어 등록이 실패하면 **수신 채널이 아예 안 열리고** 앱을 껐다 켤 때까지 그대로
    // 굳었다 — 보내기는 되는데 받기만 안 되는 상태였고, 서버 큐에 쌓인 메시지도
    // 못 받았다(2026-07-28 실기기). 등록 실패는 crypto-store 가 백오프로 재시도한다.
    if (username.length === 0) return;
    if (
      identityProvider === null ||
      identityPub === null ||
      sessionStore === null ||
      prekeyStore === null
    )
      return;

    // 차단 목록 저장분을 소켓을 열기 **전에** 동기로 올린다(2026-10-27) — 서버 목록(`/me` →
    // `/blocks`)보다 대기열이 먼저 쏟아지는 앱 시작 직후에도 아래 차단 거름이 듣는다.
    useBlockedUsersStore.getState().hydrate(username);

    const config = buildNormalMessageWsConfig({
      currentUserId: username,
      identityProvider,
      identityPub,
      sessionStore,
      prekeyStore,
      secretSessionStore,
      onDecodedMessage: async (msg) => {
        // P2-CD Step 9 (2026-08-03) · 라우팅 축 · serverConversationId → serverMessageKind.
        // 서버 · MessageSendReq.conversation_id · pattern · `^[rg]_[0-9a-f]{8,62}$` ·
        // peer username · 을 · 거부 · 그래서 · 비밀 1:1 · 은 · kind='secret' · 로 relay.
        // storageKey · 도 · 비밀 1:1 · 은 · peer 축 (msg.conversationId = sender_id 를
        // 그대로 사용 · 정상/비밀 · 공용 · peer 축 key).
        // Slice 10 · code-review · CRIT #4 · fix: appendMessage · 결과 · await ·
        // throw 시 · processDelivery · onError · NO-ACK · 서버 재전송. 이전 ·
        // fire-and-forget · void.catch · store bind 경합 시 · 메시지 · 영구 소실.
        const isSecret = msg.serverMessageKind === 'secret';
        const storageKey = msg.conversationId;
        // 내가 차단한 사람의 1:1 메시지 (2026-10-27) — 저장 · 알림 없이 그대로 돌아간다. 정상
        // 반환이라 processDelivery 가 ACK 해서 서버 큐가 빈다(안 ACK 하면 계속 다시 온다).
        // 새 서버는 차단한 사람의 1:1 을 애초에 큐에 넣지 않는다 — 여기서 걸리는 건 차단하기
        // **전에** 큐에 들어가 있던 봉투, 아니면 차단을 모르는 서버다. 그룹 프레임
        // (`serverConversationId` 가 있는 것)은 건드리지 않는다 — 단톡은 차단과 무관하다.
        // 차단 목록은 앱 셸이 받아 두는 동기 사본이다(`blocked-users-store`).
        // 버리는 건 **확실할 때만**이다(2026-10-29) — 사본이 로그아웃 뒤 남은 저장분뿐이면 그 사이
        // 다른 기기에서 풀었을 수 있어 서버 목록을 잠깐(최대 5초) 다시 받아 보고, 못 받으면 저장한다
        // (`shouldDropBlockedSender`).
        if (
          !msg.serverConversationId &&
          msg.senderId !== username &&
          (await shouldDropBlockedSender(msg.senderId))
        ) {
          console.warn(
            `[normal-message-subscription] 차단한 사용자의 1:1 메시지 · 저장 없이 ACK · sender=${msg.senderId}`,
          );
          return;
        }
        // 내가 지운 비밀방에 **지우기 전에 보낸** 메시지가 늦게 왔다 (2026-10-20) — 저장하지
        // 않고 그대로 돌아간다. 정상 반환이라 processDelivery 가 ACK 해서 서버 큐가 빈다.
        // 저장하면 지운 방이 옛 대화로 되살아나고, 안 ACK 하면 서버가 계속 다시 보낸다.
        // 알림·배지도 안 낸다(아래 발행 전에 돌아간다). 타이머 껍질 기억(`decodedToRow`)도
        // 남기지 않도록 그보다 먼저 판정한다.
        if (
          isSecret &&
          msg.senderId !== username &&
          (await isStaleMessageForDeletedSecretRoom(storageKey, msg.timestamp))
        ) {
          console.warn(
            `[normal-message-subscription] 지운 비밀방의 옛 메시지 · 저장 없이 ACK · room=${storageKey} · sender=${msg.senderId}`,
          );
          return;
        }
        // 이미 있는 메시지가 다시 왔다 — 키를 잃은 상대에게 발신자가 최근 메시지를 다시 보냈거나
        // (`direct-resend-on-session-reset`) 발신자가 재시도했다. 배지 · 알림을 다시 올리지 않는다.
        if (
          await isDirectMessageAlreadyStored(
            isSecret ? useSecretSignalMessageStore : useNormalSignalMessageStore,
            storageKey,
            msg.messageId,
          )
        ) {
          console.log(
            `[normal-message-subscription] 이미 있는 메시지 · 건너뜀 · conv=${storageKey} · id=${msg.messageId}`,
          );
          return;
        }
        const row = decodedToRow(username, msg, storageKey);
        // 메시지 수정(일반 1:1 · 2026-10-31) — 새 말풍선이 아니라 같은 작성자의 원래 메시지 본문만
        // 바꾼다. 알림 · 배지도 내지 않는다(아래 발행 전에 돌아간다). 작성자 검증은 DAO 가 SQL 에서
        // 한다 — 남의 메시지 id 를 실어 보내도 안 바뀐다. 못 바꿨어도(원래 메시지가 없다) ACK 한다.
        if (!isSecret && isEditBodyText(row.bodyText)) {
          const edit = decodeEditBodyText(row.bodyText);
          if (edit !== null) {
            await useNormalSignalMessageStore
              .getState()
              .editMessageText(edit.targetId, msg.senderId, edit.text);
          }
          return;
        }
        const target = isSecret ? appendSecretMessage : appendMessage;
        try {
          await target(row);
          // PC 비누 — 휴대폰이 받은 일반 1:1 을 내 PC 들에도 전달한다(옛 앱 친구는 PC 로 직접 못 보낸다).
          // 다른 사람의 PC 가 보낸 것은 그 PC 가 내 PC 에도 직접 보냈으니 넘기지 않는다. 같은 것이 두 길로 가도
          // PC 가 id 로 합친다. 원문을 줄지는 받은 그대로(타이머 · 보호 표식 포함)를 보고 정한다.
          if (
            !isSecret &&
            !msg.serverConversationId &&
            msg.senderId !== username &&
            msg.viaLinkedDevice !== true
          ) {
            queuePcSync({
              kind: 'forward',
              peer: msg.senderId,
              id: msg.messageId,
              ...pcCopyOf(new TextDecoder().decode(msg.plaintext), isSealedBodyText(row.bodyText)),
            });
          }
          // 방장 각자 생성 (task #14) · 첫 비밀 메시지 폴백 — append 성공 직후에만.
          // (실패한 메시지로 방을 세우면 눌러도 내용 없는 행이 된다.)
          if (isSecret && msg.senderId !== username) {
            autoRegisterSecretPeerConversation(storageKey, msg.senderId, username);
          }
          // 나갔던 사람이 **다시 말을 걸었다** → 그 사람의 "나갔습니다" 줄을 거둔다.
          //
          // 나갔던 사람이 다시 말을 걸어도 **나감 줄을 거두지 않는다** (2026-09-27).
          // 거두면 나간 사실이 기록에서 사라진다. 비밀 1:1 은 방 id 가 결정적이라
          // 같은 방에 줄이 남지만, 이제 자리가 시간순으로 고정되므로 지난 사건으로
          // 제자리에 남을 뿐 대화 한가운데로 끼어들지 않는다.
          // 저장 성공 후에만 알린다 — 삽입이 실패한(=화면에 없는) 메시지로
          // 알림을 띄우면 사용자가 탭했을 때 아무것도 없다.
          //
          // 비밀방도 발행한다. 무알림은 제품 규율이 맞지만 그걸 "발행 안 함" 으로
          // 구현했더니 목록 **안읽음 배지까지 같이 꺼졌다**. 여기서는 도착 사실만
          // 알리고, 알림을 띄울지 말지는 구독자가 isSecret 을 보고 정한다.
          if (msg.senderId !== username) {
            publishIncomingNormalMessage({
              // 배지·목록은 방 축으로 세야 한다 — 비밀방은 서버 방 id 가 그 축이다.
              conversationId: storageKey,
              senderId: msg.senderId,
              bodyText: row.bodyText ?? '',
              isSecret,
              sentAt: msg.timestamp,
              ...(msg.liveActivityAlerted === true && { liveActivityAlerted: true }),
              // 모듈 보호(2026-11-01) — 봉인 메시지는 알림에 내용을 싣지 않는다(깨진 봉투 포함).
              ...(!isSecret && isSealedBodyText(row.bodyText) && { contentFree: true }),
            });
          }
        } catch (err) {
          // ⚠️ release 에서도 남긴다. 수신 실패는 "메시지가 상대에게 안 보인다" 로
          // 직결되는 증상인데 __DEV__ 로 막아두면 release 빌드에서 **아무 흔적 없이**
          // 사라져 추적이 불가능해진다 (실제로 이 침묵 때문에 한참 헤맸다).
          // eslint-disable-next-line no-console
          console.warn(
            `[normal-message-subscription] ${isSecret ? 'secret' : 'normal'} appendMessage failed:`,
            (err as Error).message,
          );
          // Phase 2 · K_author 배급 · 자동 회복. 비밀 채팅 · 상대 K_author 미획득
          // 만 · 즉시 · 회복 시도. `kauthor_missing_self` 는 · 자기 모듈이 · 붙어야
          // 회복되는 · 사용자 조작 이벤트 · 여기서 · 재시도해도 · 무의미하니 · 그대로
          // NO-ACK 로 · 위임 (서버 · 재전송 · TTL 안에 · 사용자가 · 모듈 재연결).
          if (err instanceof SecretSignalInsertError && err.kind === 'kauthor_missing_remote') {
            try {
              // ⚠️ 자동 재시도 · 상대가 · 아직 · 자기 K_author mint 안 함 (앱은
              // 켰지만 · 이 · 대화방 · 미진입) · 첫 요청 · dispatcher 15초 timeout.
              // 그 사이 상대가 · 방에 · 진입해 · mint 완료할 시간을 · 짧은 backoff
              // 로 · 벌어 준다. 이 없으면 · 두 번째 프레임 · 도착 시까지 · 첫 프레임이
              // · 화면에 · 안 뜨고 · 두 개 · 동시 도착 · 튀는 UX (2026-08-03 재현).
              // Backoff · 2s · 5s · 총 · 22초까지 · 대기 · 이래도 실패면 · NO-ACK ·
              // 서버 재전송 · 다음 subscribe drain 시 · 재시도. 서버 rate limit
              // (5 req/sec per sender) 여유 · caller side · 조용한 backoff.
              const retryDelaysMs = [0, 2000, 5000];
              let lastErr: unknown = null;
              let acquired = false;
              for (const delay of retryDelaysMs) {
                if (delay > 0) await new Promise((r) => setTimeout(r, delay));
                try {
                  await acquireRemoteKAuthorViaRelay({
                    authorId: err.authorId,
                    conversationId: err.kauthorConversationId,
                  });
                  acquired = true;
                  break;
                } catch (e) {
                  lastErr = e;
                  if (!(e instanceof Error) || !/timeout|author_offline/.test(e.message)) {
                    // 재시도 무의미한 에러 (malformed · rate_limited) · 즉시 상위로.
                    throw e;
                  }
                }
              }
              if (!acquired) throw lastErr as Error;
              // K_author 획득 완료 · pending 큐를 · 다시 · 흘려보내 · 원 메시지가
              // 재봉인·재삽입 되게 한다. flushPendingForAuthor 는 · DAO 계약이라
              // store 의 dao 필드에서 직접 · SecretSignalMessageDao 로 · cast.
              const dao = useSecretSignalMessageStore.getState()
                .dao as SecretSignalMessageDao | null;
              if (dao !== null) {
                const flushed = await dao.flushPendingForAuthor(err.authorId);
                if (__DEV__) {
                  // eslint-disable-next-line no-console
                  console.log(
                    `[normal-message-subscription] kauthor recovered · flushed=${flushed} author=${err.authorId} peer=${err.kauthorConversationId}`,
                  );
                }
              }
              // ⚠️ flushPendingForAuthor · DAO 직접 · insertMessage · store · Map · 안 건드림
              // · loadConversation · 강제 재-hydrate · Alice UI · rerender · 첫 답장 · 즉시 · 표시.
              // 이 없이는 · Alice · DB · 에 · Bob · 첫 메시지 · 있어도 · 화면 · 안 뜸 · 두 번째
              // · 메시지 · 도착 시 · appendMessage · Map · 재계산 · 때 · 늦게 · 반영.
              // Step 5 (2026-08-03) · loadConversation · 의 · storage key · 는 · 이제 · conversationId.
              try {
                // ⚠️ **UI 축** · `err.conversationId` (row.conversation_id = 자기 관점
                // 상대) 로 재-hydrate. `err.kauthorConversationId` 는 · K_author store 관계 축
                // (author != self 이면 self) 이라 · loadConversation 이 · 아무 row 도
                // 못 찾는다 (2026-08-03 재현 · 상대 첫 응답 프레임 · 화면 미출력).
                await useSecretSignalMessageStore.getState().loadConversation(err.conversationId);
              } catch (reloadErr) {
                if (__DEV__) {
                  // eslint-disable-next-line no-console
                  console.warn(
                    `[normal-message-subscription] kauthor recovered · loadConversation FAILED · peer=${err.kauthorConversationId}`,
                    reloadErr,
                  );
                }
              }
              // 회복 성공 → 메시지가 큐에서 · 다시 · insert 되었으므로 · ACK.
              return;
            } catch (recoveryErr) {
              // release 에서도 남긴다 — K_author 회복 실패는 상대 메시지가 영영
              // 안 보이는 상태로 굳는다는 뜻이라 반드시 관측 가능해야 한다.
              // eslint-disable-next-line no-console
              console.warn(
                `[normal-message-subscription] kauthor recovery failed author=${err.authorId} peer=${err.kauthorConversationId}:`,
                (recoveryErr as Error).message,
              );
              throw recoveryErr; // NO-ACK · 서버 · 재전송 · 다음 시도 대기.
            }
          }
          throw err; // upstream · processDelivery · onError · NO-ACK · 서버 재전송.
        }
      },
      onError: (err, receiptId) => {
        // ⚠️ 절대 __DEV__ 로 감싸지 말 것. 이 콜백이 곧 "수신 실패" 의 유일한 신호인데
        // release 에서 침묵하면 사용자는 "메시지가 안 보인다" 만 겪고 로그에는
        // 아무것도 안 남아 원인 추적이 불가능하다.
        // eslint-disable-next-line no-console
        console.warn(
          `[normal-message-subscription] delivery error (receipt=${receiptId ?? 'null'}):`,
          err.message,
        );
      },
    });

    const unsubscribe = subscribeNormalMessages(config);
    // PC 비누 — 다른 사람의 PC 가 보낸 1:1 도 같은 수신 경로로(서버 기능이 꺼져 있으면 아무것도 안 한다).
    const pcRoomDeps = {
      currentUserId: username,
      identityProvider,
      identityPub,
      sessionStore,
      prekeyStore,
      identityLookup: fetchIdentityPub,
      now: Date.now,
    };
    const stopDevices = startPhoneDevices({
      username,
      identityProvider,
      identityPub,
      sessionStore,
      prekeyStore,
      onDecodedMessage: config.onDecodedMessage,
      recordOwnSent: async (m) => {
        if (await isDirectMessageAlreadyStored(useNormalSignalMessageStore, m.peer, m.messageId)) {
          return;
        }
        const left = m.ttlSec === undefined ? null : ttlLeftSec(m.ttlSec, m.timestamp);
        if (left !== null && left <= 0) return; // 휴대폰이 꺼진 사이 이미 사라졌다
        await appendMessage({
          messageId: m.messageId,
          conversationId: m.peer,
          senderId: username,
          recipientId: m.peer,
          bodyText: m.text,
          timestamp: m.timestamp,
          status: 'sent',
        });
        scheduleTtlDelete(m.peer, m.messageId, left ?? 0);
      },
      loadMessageText: async (messageId) => {
        const row = await useNormalSignalMessageStore.getState().dao?.loadMessage?.(messageId);
        return row ? { bodyText: row.bodyText ?? '', timestamp: row.timestamp } : null;
      },
      // 내 PC 가 옛 앱 상대에게 대신 보내 달라고 했다 — 휴대폰에서 보낸 것과 같은 길(같은 줄 · 같은 봉인 · 방의
      // 모듈 보호)로 보내고, 내 대화에 내 메시지로 남긴다.
      sendForPc: async (m) => {
        const store = useNormalSignalMessageStore.getState();
        const existing = (await store.dao?.loadMessage?.(m.messageId)) ?? null;
        // 같은 id 가 다른 방 · 다른 사람 것이면 건드리지 않는다.
        if (
          existing !== null &&
          (existing.senderId !== username || existing.conversationId !== m.peer)
        ) {
          return { ok: false, plain: false };
        }
        const wire = await protectOutgoingIfRoomGated(m.text, username, m.peer);
        const copy = pcCopyOf(m.text, wire !== m.text);
        if (
          existing !== null &&
          (existing.status === 'sent' ||
            existing.status === 'delivered' ||
            existing.status === 'read')
        ) {
          return { ok: true, ...copy }; // 이미 보냈다(요청이 다시 왔다)
        }
        // 휴대폰에서 차단한 상대에게는 PC 가 부탁해도 보내지 않는다.
        if (isBlockedUser(m.peer)) return { ok: false, ...copy };
        const messageIdBytes = messageIdHexToBytes(m.messageId);
        if (messageIdBytes === null) return { ok: false, ...copy };
        if (existing === null) {
          await appendMessage({
            messageId: m.messageId,
            conversationId: m.peer,
            senderId: username,
            recipientId: m.peer,
            bodyText: m.text,
            timestamp: m.timestamp,
            status: 'pending',
          });
        }
        try {
          await sealAndSendDirect(
            {
              currentUserId: username,
              identityProvider,
              identityPub,
              sessionStore,
              identityLookup: fetchIdentityPub,
              onPeerIdentityRotated: resendAfterPeerIdentityRotated,
            },
            m.peer,
            new TextEncoder().encode(wire),
            { externalMessageId: messageIdBytes, sendTs: m.timestamp },
          );
          await store.updateMessageStatus(m.messageId, 'sent');
          scheduleTtlDelete(m.peer, m.messageId, copy.ttlSec ?? 0); // 보낸 순간부터 센다
          return { ok: true, ...copy };
        } catch (err) {
          console.warn(
            '[linked-devices] PC 대신 보내기 실패 · to=',
            m.peer,
            (err as Error).message,
          );
          await store.updateMessageStatus(m.messageId, 'failed', (err as Error).message);
          // 휴대폰에서 쓴 글처럼 못 보냈어도 센다 — 나중에 다시 보내면 안 지워지는 글로 남는다.
          scheduleTtlDelete(m.peer, m.messageId, copy.ttlSec ?? 0);
          return { ok: false, ...copy };
        }
      },
      loadHistory: async () => {
        const dao = useNormalSignalMessageStore.getState().dao;
        if (dao === null) return [];
        const out: { peer: string; rows: ReturnType<typeof historyRowsOf>; peerReadTs?: number }[] =
          [];
        for (const s of await dao.loadAllConversationSummaries()) {
          // 일반 1:1 만(대화 id = 상대 아이디). 나 자신과의 방은 뺀다.
          if (s.conversationId !== s.peerUserId || s.peerUserId === username) continue;
          const rows = await dao.loadByConversation(s.conversationId, HISTORY_PER_PEER);
          const roomGated = await isModuleGateRoom(s.conversationId);
          out.push({
            peer: s.peerUserId,
            rows: historyRowsOf(rows, {
              me: username,
              roomGated,
              isTtl: (id) => isTtlMessage(s.conversationId, id),
              reactionsOf: useMessageReactionsStore.getState().reactionsOf,
            }),
            // 상대가 읽은 곳 — PC 가 가져온 내 메시지의 "1" 을 맞춘다.
            peerReadTs:
              useReadReceiptStore.getState().cursors[s.conversationId]?.[
                s.peerUserId.toLowerCase()
              ],
          });
        }
        return out;
      },
      // 일반 단톡(2026-12-04) — 기기 봉투로 온 단톡 글 · PC 로 보낼 단톡 원문 · 이전 단톡 대화.
      onGroupMessage: (m) => acceptDeviceGroupMessage(m, username),
      releaseGroupTtl: releaseTtl,
      startTtlSeenOnPc,
      relayGroupMessage: (m, to) => relayPcGroupText(m, to, pcRoomDeps),
      saveRoomKey: savePcRoomKey,
      runRoomCommand: (c) => runPcRoomCommand(c, pcRoomDeps),
      loadGroupMessageText: loadGroupMessageForPc,
      loadGroupHistory: () => loadGroupHistoryForPc(username),
      loadPcSettings,
      applyPcSchedule,
      loadPokeKey: pokeKeyFor,
      savePokeKey: learnPokeKey,
      applySelfRead: async (peer, upTo) => {
        const left = await useNormalSignalMessageStore
          .getState()
          .advanceConversationRead(peer, upTo);
        if (left === null) return;
        useUnreadStore.getState().lowerTo(peer, left);
        useReadReceiptStore.getState().noteRead(peer, username, upTo);
      },
      applyGroupSelfRead: async (groupId, upTo) => {
        const left = await groupUnreadAfter(groupId, upTo, username);
        useUnreadStore.getState().lowerTo(groupId, left);
        useReadReceiptStore.getState().noteRead(groupId, username, upTo);
      },
      pushSelfReads: (known) => pushOwnReadCursors(username, known),
      // 상대에게서 온 신호와 같은 처리 — 삭제는 내가 쓴 글만(작성자 확인도 같이 탄다).
      applyOwnSignal: (s) =>
        handleMessageActionSignal({
          type: 'signal',
          signal_type: s.type,
          local_message_id: s.id,
          conversation_id: s.group ?? s.to,
          sender: username,
          ...(s.type === 'reaction' && { emoji: s.emoji }),
        } as WsSignalEvent),
    });
    const stopSettings = watchPcSettings();
    // Phase D · pending ct_double 재처리 handler 등록. K_author 도착 시
    // (k-author-session-store · notifyKAuthorArrived) · 큐에서 · 각 entry 를
    // 원 WS 이벤트처럼 재구성 · processDelivery 재호출. 성공 시 · 내부에서 · ACK.
    //
    // 원래 프레임과 같은 줄(작성자별)에 세운다 — 그 작성자의 새 프레임과 겹쳐 세션을
    // 동시에 고치지 않게. **기다리지 않는다**: K_author 도착 알림은 그 줄 안(수신 중
    // 재획득)에서도 오는데, 거기서 같은 줄을 기다리면 서로를 기다리며 멈춘다.
    registerCtDoubleReplayHandler('oneToOne', async (entry) => {
      void inInboundLane(secretInboundLane(entry.authorId), () =>
        processDelivery(config, {
          delivery_receipt_id: entry.receiptId,
          envelope_base64: bytesToBase64(entry.ctDouble),
          kind: 'secret',
        }),
      ).catch((err: unknown) => {
        console.warn('[normal-message-subscription] 보류 재처리 실패:', (err as Error).message);
      });
    });
    // DAO 안쪽 pending 큐도 K_author 도착 시 비운다 — ct_double 큐와 **다른 큐**다.
    // 예전엔 아래 catch 안의 인라인 재시도가 실패하면 그 메시지가 RAM 큐에 남고
    // 아무도 꺼내지 않았다. 서버 재전송이 안전망이라 적혀 있었지만 서버는 WS 접속
    // 순간에만 drain 하므로, 앱이 켜져 있는 동안엔 영영 화면에 안 떴다 (2026-08-16).
    // 작성자가 다시 접속하면, 그 사람 키가 없어 못 연 비밀 메시지의 키를 다시 받아 본다
    // (`pendingSecretKAuthorAxes` 주석). 친구 접속 알림 구독은 `useOfflinePeerSecretLock`
    // 이 소켓이 열릴 때마다 보낸다.
    const offPresence = chatSocket.onType('presence_change', (event) => {
      const author = onlinePeerFromPresence(event, username);
      if (author === null) return;
      for (const axis of pendingSecretKAuthorAxes(getCtDoublePendingStore(), author, username)) {
        console.warn(
          `[normal-message-subscription] 작성자 재접속 · 못 연 비밀 메시지 키 재요청 · author=${author}`,
        );
        void acquireRemoteKAuthorViaRelay({
          authorId: author as AuthorId,
          conversationId: axis as ConversationId,
        }).catch((err: unknown) => {
          console.warn(
            `[normal-message-subscription] 재접속 키 재요청 실패 · author=${author}:`,
            (err as Error).message,
          );
        });
      }
    });
    registerPendingInsertFlusher('oneToOne', async (authorId) => {
      const dao = useSecretSignalMessageStore.getState().dao as SecretSignalMessageDao | null;
      if (dao === null) return 0;
      const flushed = await dao.flushPendingForAuthor(authorId);
      if (flushed > 0) {
        // 화면 갱신 — 흘려보내기만 하면 DB 에는 들어가도 목록/스레드가 안 바뀐다.
        await useSecretSignalMessageStore.getState().loadAllSummaries();
      }
      // 키가 들어왔다 — 열린 방에 그 사람 메시지가 🔒 로 남아 있으면 다시 읽는다. 어느 길로
      // 들어온 키든 여기를 지난다 (`reloadSecretRoomsLockedBy`). 기다렸다 돌아간다 — 보류
      // 프레임 재처리(`notifyKAuthorArrived` 가 이 다음에 돌린다)가 붙이는 새 행이 다시 읽은
      // 배열 위에 얹히게.
      await reloadSecretRoomsLockedBy(authorId, username);
      return flushed;
    });
    return () => {
      offPresence();
      unsubscribe();
      stopSettings();
      stopDevices();
    };
  }, [
    username,
    identityProvider,
    identityPub,
    sessionStore,
    prekeyStore,
    secretSessionStore,
    appendMessage,
    appendSecretMessage,
  ]);
}
