/**
 * Normal 1:1 채팅 파이프라인 훅 · Phase 1 M9 B2.
 *
 * G3(UI) 가 소비 · G1 store 위에서 · G2 파이프라인(send/receive)을 · 붙인다.
 *
 * 계약:
 *   • `messages` — 이미 복호화된 뷰 계약 배열 (`NormalMessage` from `normal-chat-model`).
 *   • `sendMessage(text)` — 옵티미스틱 append (`pending`) + 파이프라인 send. 성공하면
 *     · status='sent' 로 · 승격, 실패하면 · status='failed' 로 · 남는다.
 *   • `retryMessage(id)` — 실패한 메시지의 재전송 (같은 messageId 유지).
 *   • `markRead()` — idempotent read-mark (연속 호출 안전).
 *
 * 전송 흐름 (§ 5 · § 6 · § 8 · § 13.2):
 *   1. sessionStore.loadSession(conversationId).
 *   2. null 이면 · normalMessageApi.fetchPrekeyBundle(peerId) → initiateOutboundSession →
 *      새 SessionState + ekPub + usedOneTimePrekeyId 획득.
 *   3. SignalEnvelopeCodec.encode(peerId, plaintext, session) → wire + sessionNext.
 *      (첫 봉투 · Ratchet 만으로 · ek_pub 은 별도 필드 · Phase 1 은 · InnerEnvelope 안에 · optional 필드로 · 자동 실림.)
 *   4. normalMessageApi.sendMessage({ wire, deliveryToken? }) → messageId.
 *   5. 200 → sessionStore.save + G1 store append (status='sent') · echo 로 · messageId 교체.
 *   6. Network fail → G1 store · status='failed' · retryable.
 *
 * M9 refactor: SealSender priv 요구는 · `identityProvider.sign` 으로 · 라우팅.
 * 하드웨어 Keystore/Keychain 이 · 유효한 · 프로덕션에서도 · 발송이 · 정상 동작한다.
 * 레거시 `senderIdentityPrivProvider` 훅은 · Jest 테스트 fixture 만 사용 · 프로덕션
 * 배선에서는 · 주입하지 않는다.
 */

import { useCallback, useEffect, useMemo, useRef } from 'react';
import { AppState } from 'react-native';

import type { IdentityKeyProvider } from '@/crypto/normal/identity';
import type { MediaBody } from '@/crypto/normal/media';
import type { PrekeyStore } from '@/crypto/normal/prekeys';
import type { SessionStore } from '@/crypto/normal/session-store';
import { translate } from '@/features/i18n/language-store';
import { useAuthStore } from '@/store/auth-store';
import { useCryptoStore } from '@/store/crypto-store';

import { noteGatedSendWithoutModule } from './module-gate-notice';
import { protectOutgoingIfRoomGated } from './normal-gate-outgoing';
import { isSealedBodyText } from './normal-sealed-envelope';
import { presentNormalRow, type PresentedSealedMeta } from './normal-sealed-present';
import { usePeerModuleAttached } from './use-peer-module-attached';
import { encodeEditBodyText } from './normal-edit-body-codec';
import { fetchIdentityPub, type NormalSendOptions } from './normal-message-api';
import { randomBytes } from '@/crypto/normal/primitives/random';

import {
  NORMAL_MESSAGE_STATUS,
  type NormalMessage as NormalMessageView,
} from './normal-chat-model';
import {
  encodeMediaBodyText,
  messageIdBytesToHex,
  messageIdHexToBytes,
} from './normal-media-body-codec';
import type { MediaAlbumTag } from './media-album';
import { decodeTtlBodyText, encodeTtlBodyText } from './normal-ttl-body-codec';
import { scheduleTtlDelete } from './ttl-schedule';
import type { NormalMessage as NormalMessageRow } from './normal-message-db';
import { resendAfterPeerIdentityRotated } from './direct-resend-on-session-reset';
import { sealAndSendDirect } from './direct-send';
import {
  hasLockedOwnUnsent,
  INTERRUPTED_SEND_ERROR,
  OWN_KAUTHOR_WAIT_MS,
  planInterruptedSends,
  trackSend,
  transientFailuresToRetry,
  waitUntil,
} from './in-flight-sends';
import { isEditBodyText } from './message-edit';
import { pcCopyOf, queuePcSync } from '@/features/linked-devices/phone-device-service';
import { mergeMessageRows } from './message-page';
import { useNormalSignalMessageStore } from './normal-signal-message-store-instance';

/**
 * Zustand 스토어 hook 의 · shape 를 · 정확히 지정하지 않고 · 정상 store 인스턴스
 * 로부터 · 타입 유도. secret store 도 · `createNormalSignalMessageStore()` 로 만들
 * 어진 · 동일 shape 이므로 · 인터페이스 · 호환.
 */
export type NormalSignalMessageStoreHook = typeof useNormalSignalMessageStore;

/**
 * Hook 이 · 소비하는 · 외부 · 의존성 · 컨테이너.
 * 프로덕션은 · `useCryptoStore` · `useAuthStore` · `useNormalSignalMessageStore` 의 · getter 를 · 연결 (아래 default builder).
 * 테스트는 · 직접 · 주입.
 */
export interface NormalConversationDeps {
  currentUserId: string;
  identityProvider: IdentityKeyProvider;
  identityPub: Uint8Array;
  sessionStore: SessionStore;
  prekeyStore: PrekeyStore;
  /**
   * ⚠️ Legacy raw-priv hook · Jest 테스트 fixture 만 사용.
   * 프로덕션은 · 주입 금지 · `identityProvider.sign` 이 · 자동 사용된다.
   */
  senderIdentityPrivProvider?: () => Promise<Uint8Array>;
  /**
   * ⚠️ Legacy raw-priv hook · Jest 테스트 fixture 만 사용.
   * 프로덕션은 · 주입 금지 · `identityProvider.dh` 가 · 자동 사용된다.
   */
  recipientPrivProvider?: () => Promise<Uint8Array>;
  /** 상대 identity_pub 조회 훅 (fetchIdentityPub 를 · 캐시로 감쌈). */
  identityLookup: (userId: string) => Promise<Uint8Array | null>;
  /** ms epoch · 테스트 결정성. */
  now: () => number;
  /**
   * Delivery token 조회 (Bob 이 · 발급한 · 32B random). null 이면 · Sealed Sender 없이 · fallback.
   * 대부분의 첫 전송 · null · Phase 2 에서 · token 발급 흐름 붙이면 · 실 값이 · 여기 들어감.
   */
  getDeliveryToken?: (peerId: string) => Uint8Array | null;

  /**
   * Slice 9 · Option B · 비밀 채팅 모드 · 있으면:
   *   1. `messageStore` 로 · 로컬 store 를 · 완전 대체 (정상 store 대신).
   *   2. `conversationId` 를 · storage 키 · 및 · sendMessage() API `conversation_id`
   *      로 · 서버에 · relay (수신측이 · 같은 store 로 · 라우팅).
   *
   * 미주입 시 · 기존 정상 채팅 동작 (`useNormalSignalMessageStore` · storageKey =
   * peerUserId).
   */
  secretConversation?: {
    conversationId: string;
    messageStore: NormalSignalMessageStoreHook;
  };

  /**
   * Phase D · Wire K_author 봉인 · 자기 K_author bytes 조회.
   *
   * 있으면 · send 시 · Signal Sealed Sender wire 를 · 이 K_author 로 · 한 번 더 · 봉인
   * (ct_double) · 서버 · relay. 없으면 · 기존 wire · 그대로 (Phase 1 · 하위 호환).
   *
   * 프로덕션 · `use-secret-conversation` · 이 · `useKAuthorSessionStore.getState()
   * .peek(peerId, currentUserId)?.bytes ?? null` · 로 · 주입.
   *
   * null 반환 시 · 봉인 실패 (K_author 캐시 miss · 자석 뗌 등) · sendMessage · 는 ·
   * 오류로 처리 · 재요청 로직은 caller (`use-secret-conversation`) 가 담당.
   *
   * 인자는 **K_author 축** = `secretConversation.conversationId` (비밀 1:1 이면 방
   * id · 비밀 그룹/기타는 그 대화 id). 예전엔 peerUserId 를 넘겼는데, 방장별 방
   * 분리로 같은 상대에 방이 둘이라 그 축으로는 두 방이 같은 키를 공유하게 된다.
   */
  getMyKAuthorBytes?: (conversationId: string) => Uint8Array | null;
}

/**
 * `sendMediaMessage` caller 는 · CDN 업로드 (`uploadNormalMedia`) 를 · 이미 · 수행해서
 * MediaBody 를 · 확보한 후 · 이 hook 을 · 호출한다. Hook 은 · 이후 · 파이프라인
 * (sentinel-encoded plaintext → Ratchet → Sealed Sender → send) 만 · 담당.
 * 미리 · 계산한 · outer messageId 를 · 넘기는 이유는 · 미디어 seal AD 가 · 같은
 * 값을 · 이미 · 사용했기 때문 (§ 11.2 STEP 2·§ 8 · Sealed Sender msgId 정합).
 */
export interface SendMediaMessageInput {
  mediaBody: MediaBody;
  /** 16B UUID · mediaSeal AD 와 · 반드시 · 동일. */
  messageId: Uint8Array;
  /** 옵션 · 원본 filename · 수신측 doc/audio bubble 라벨. */
  filename?: string;
  /** 옵션 · 여러 장 사진 묶음 표식 — 받는 쪽이 같은 묶음끼리 한 덩어리로 그린다. */
  album?: MediaAlbumTag;
  /**
   * 옵션 · 3초펑(초). 0/미지정 = 타이머 없음(기존 동작 그대로).
   *
   * 타이머 껍질(`\x1ETTL\x1E…`)은 **wire 평문에만** 씌운다 — 옵티미스틱 row 는
   * 미디어 sentinel 그대로 저장해야 말풍선의 `isMediaBodyText` 분기가 깨지지 않고,
   * 수신측 row 도 구독 층(`decodedToRow`)이 껍질을 벗겨 저장하므로 양쪽 DB 모두
   * 깨끗하다. 수신측 예약은 그 껍질이 `rememberTtl` 을 걸어 준다. **발신측 예약**
   * (`scheduleTtlDelete`)은 텍스트 경로와 같은 규율로 호출부 책임이다.
   *
   * 알려진 한계: 재시도(`retryMessage`)는 row 본문 기준이라 껍질 없이 다시 나간다
   * — 그 경우 수신측 타이머만 빠진다(발신측 영속 예약은 이미 걸려 있다).
   */
  ttlSec?: number;
}

export interface UseNormalConversationResult {
  messages: NormalMessageView[];
  /**
   * 발송 완료 · 옵티미스틱 row · messageId · 반환 · 3초펑 등 · 자동 삭제 timer · 스케줄용.
   * `options.silent` — 원격 알림 없이(메시지 수정본 · 2026-10-31 · `NormalSendOptions`).
   */
  sendMessage: (text: string, options?: NormalSendOptions) => Promise<string>;
  /**
   * 미디어 메시지 · 발송. 이미 CDN 업로드 완료된 · MediaBody + outer messageId 를
   * · 받아 · sentinel 프리픽스 · JSON 으로 · 인코딩한 뒤 · 텍스트와 · 동일한 · 파이프
   * 라인 (`sendViaPipeline`) 을 · 태운다.
   */
  sendMediaMessage: (input: SendMediaMessageInput) => Promise<void>;
  retryMessage: (messageId: string) => Promise<void>;
  /** 내 글 메시지 수정 — 비밀 1:1 은 재봉인 경로라 이 함수를 쓰지 않는다. */
  editMessage?: (messageId: string, text: string) => Promise<void>;
  markRead: () => void;
}

/** 화면이 쓰는 라이브 훅의 결과 — 비밀 1:1 은 이 훅을 지나지 않는다. */
export interface UseNormalConversationLive extends UseNormalConversationResult {
  /** 지금 보내면 실제로 나가는가. 거짓이면 `sendMediaMessage` 가 조용히 아무것도 하지 않는다. */
  sendReady: boolean;
}

export { sessionMatchesPeerIdentity } from './direct-send';

/**
 * DAO row (`NormalMessage` from normal-message-db) → 뷰 계약 (`NormalMessage` from normal-chat-model).
 * bodyText null (media only) 은 · UI 에서 · Phase 2 에서 · 처리 · 지금은 · 빈 문자열.
 */
function rowToView(
  row: NormalMessageRow,
  sealed: PresentedSealedMeta | null = null,
): NormalMessageView {
  const status: NormalMessageView['status'] =
    row.status === 'sending' ? NORMAL_MESSAGE_STATUS.pending : row.status;
  const view: NormalMessageView = {
    messageId: row.messageId,
    senderId: row.senderId,
    bodyText: row.bodyText ?? '',
    timestamp: row.timestamp,
    status,
  };
  // 비밀 채팅 · K_author 부재 · lockedByAuthorId · sentinel · 보존. 이 없으면 · UI ·
  // isLocked · false · bodyText · 빈 문자열 · "메시지 안 보임" · 착시.
  if (row.lockedByAuthorId !== undefined) view.lockedByAuthorId = row.lockedByAuthorId;
  // 실패 사유(DAO `error_message`)는 여기서 실어 보내야 UI 가 'failed' 말고 이유를 띄운다.
  if (row.errorMessage !== undefined) view.errorMessage = row.errorMessage;
  // 일반 1:1 모듈 보호(UI 방식) — 보호된 작성자의 글이면 겉 정보(`normal-sealed-present`).
  if (sealed !== null) {
    view.protectedAuthor = true;
    if (sealed.sealedKind !== undefined) view.sealedKind = sealed.sealedKind;
    if (sealed.sealedTargetId !== undefined) view.sealedTargetId = sealed.sealedTargetId;
    if (sealed.sealedBroken === true) view.sealedBroken = true;
  }
  return view;
}

/** 상대가 보낸 보호 글이 있나 — 있을 때만 상대 모듈 상태를 받는다(`usePeerModuleAttached`). */
function hasProtectedRowFrom(rows: readonly NormalMessageRow[], senderId: string): boolean {
  const sender = senderId.toLowerCase();
  return rows.some((r) => r.senderId.toLowerCase() === sender && isSealedBodyText(r.bodyText));
}

/** 보낼 수 있나 — 준비 전에는 세션 · 신원 키 자리에 null 이 캐스팅돼 들어온다(`useNormalConversation`). */
function canSendWith(
  d: Pick<NormalConversationDeps, 'currentUserId' | 'sessionStore' | 'identityProvider'>,
): boolean {
  return (
    d.currentUserId !== '' &&
    (d.sessionStore as unknown) != null &&
    (d.identityProvider as unknown) != null
  );
}

/**
 * 실제 파이프라인 훅. `deps` 는 · 모든 · 외부 게이트를 · 열어 넣음 (테스트 격리).
 *
 * `peerUserId` — 1:1 상대방의 user_id. peer-side 서버 호출 (`fetchPrekeyBundle` ·
 * `identityLookup` · `recipientId`) 은 · 이 값 사용.
 *
 * `conversationId` — 정상 1:1 은 P2-CD Step 4 이후 서버 방이 없어서 route param
 * 이 실제로는 peerUserId 를 담고 있다 (즉 conversationId === peerUserId 인 것이
 * 정상). 비밀 1:1 (`deps.secretConversation`) 은 여전히 서버 방을 쓰므로 진짜
 * roomId 가 들어온다 · storage key · WS conversation_id 로 사용.
 */
export function useNormalConversationWithDeps(
  conversationId: string,
  peerUserId: string,
  deps: NormalConversationDeps,
): UseNormalConversationResult {
  // Slice 9 · Option B · 라우팅. 비밀 모드가 · 있으면 · secret store · 그렇지
  // 않으면 · 정상 store. `deps.secretConversation.messageStore` 참조는 · 컴포넌트
  // · 마운트 · 라이프사이클 동안 · 안정 (caller `useSecretConversation` · vs ·
  // `useNormalConversation` 이 · 매 프레임마다 · 다른 store 를 넘기지 않으므로
  // · Rules of Hooks 안전).
  const store = deps.secretConversation?.messageStore ?? useNormalSignalMessageStore;
  const messagesByConversation = store((s) => s.messagesByConversation);
  const appendMessage = store((s) => s.appendMessage);
  const updateMessageStatus = store((s) => s.updateMessageStatus);
  const loadConversation = store((s) => s.loadConversation);
  const markConversationRead = store((s) => s.markConversationRead);
  // 저장소가 열렸나 (2026-10-27). 앱이 꺼진 상태에서 위젯 · 딥링크로 방이 **바로** 열리면 방이
  // 저장소보다 먼저 뜬다 — 저장소는 루트 레이아웃이 로그인 확인 뒤에 연다. 그때 읽으면
  // `not bound` 로 실패하고 다시 읽지 않아서 방이 빈 채로 남았고, 새 메시지도 붙지 않았다
  // (`appendMessage` 는 한 번 읽은 방에만 붙인다). 열린 뒤에 읽는다.
  const daoReady = store((s) => s.dao !== null);
  // 보낼 준비가 됐나 — 콜드 스타트에서는 저장소가 암호화보다 먼저 열린다. 그 사이에는 끊긴 전송을
  // 건드리지 않고 기다린다(아래 hydrate effect). 이 값이 바뀌면 그 effect 가 다시 돈다.
  const sendReady = canSendWith(deps);

  // deps 를 · ref 로 · 잡아 · callback identity 를 · 안정화 (재렌더 시 · 새 함수 참조 방지).
  const depsRef = useRef(deps);
  useEffect(() => {
    depsRef.current = deps;
  });

  // 로컬 message-store · session-store 키.
  //   • 정상 채팅 : **peerUserId** (receiver 도 · sender_id 를 storage 키로 씀).
  //   • 비밀 채팅 : **conversationId (roomId)** — WS 프레임 · conversation_id 로
  //     · 라우팅된 · SecretSignalMessageStore 안에서 · 같은 키로 · 저장·조회.
  // WS wire outbound (send 시 · 서버에 · relay 실을 값) 은 · 아래 파이프라인에서
  // · `depsRef.current.secretConversation?.conversationId` 로 · 참조.
  const storageKey = deps.secretConversation?.conversationId ?? peerUserId;
  // 일반 1:1 모듈 보호(UI 방식) — 상대의 보호 글은 상대 모듈이 붙어 있을 때만 보여 준다. 내 글은 늘 보인다.
  const isSecretRoom = deps.secretConversation !== undefined;
  const storedRows = messagesByConversation.get(storageKey);
  const watchPeerModule =
    !isSecretRoom && peerUserId !== '' && hasProtectedRowFrom(storedRows ?? [], peerUserId);
  const peerAttached = usePeerModuleAttached(peerUserId, watchPeerModule);
  const selfUserId = deps.currentUserId;
  const messages = useMemo<NormalMessageView[]>(() => {
    const rows = storedRows ?? [];
    if (isSecretRoom) return rows.map((row) => rowToView(row));
    const me = selfUserId.toLowerCase();
    const peer = peerUserId.toLowerCase();
    const unlocked = (authorId: string): boolean => {
      const author = authorId.toLowerCase();
      return author === me || (author === peer && peerAttached);
    };
    return rows.map((row) => {
      const presented = presentNormalRow(row, unlocked);
      return rowToView(presented.row, presented.meta);
    });
  }, [storedRows, isSecretRoom, selfUserId, peerUserId, peerAttached]);

  const sendViaPipelineRef = useRef<
    | ((
        id: string,
        text: string,
        outer?: Uint8Array,
        timestamp?: number,
        silent?: boolean,
      ) => Promise<unknown>)
    | null
  >(null);

  /**
   * 일시적으로 실패한 내 메시지(네트워크 · 시간 초과 · 앱이 뒤로 가 끊김)를 **자동으로 다시
   * 보낸다** — 방을 열 때와 앱이 다시 앞으로 나올 때 (2026-10-21 · `transientFailuresToRetry`).
   * 같은 메시지 id · 원래 시각이라 받는 쪽에 두 번 생기지 않는다.
   */
  const retryTransientFailures = useCallback(
    async (rows: readonly NormalMessageRow[]): Promise<void> => {
      const d = depsRef.current;
      // 암호화 준비 전이면 손대지 않는다 — 빈 세션으로 나가면 다시 보낼 수 없는 오류로 굳는다.
      if (!canSendWith(d)) return;
      for (const row of transientFailuresToRetry(rows, d.currentUserId, d.now())) {
        const send = sendViaPipelineRef.current;
        if (send === null) return;
        const body = row.bodyText ?? '';
        const outer = messageIdHexToBytes(row.messageId) ?? undefined;
        try {
          await trackSend(row.messageId, async () => {
            await updateMessageStatus(row.messageId, NORMAL_MESSAGE_STATUS.pending);
            await send(row.messageId, body, outer, row.timestamp, isEditBodyText(body));
          });
        } catch {
          // 실패 표시는 파이프라인이 남긴다 — 다음 것을 계속 보낸다.
        }
      }
    },
    [updateMessageStatus],
  );
  const rowsRef = useRef<readonly NormalMessageRow[]>([]);
  useEffect(() => {
    rowsRef.current = messagesByConversation.get(storageKey) ?? [];
  });
  useEffect(() => {
    if (!storageKey) return undefined;
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') void retryTransientFailures(rowsRef.current);
    });
    return () => sub.remove();
  }, [storageKey, retryTransientFailures]);

  useEffect(() => {
    if (!storageKey) return;
    if (!daoReady) return;
    // Hydrate 방 처음 진입 시. store 는 · idempotent.
    void loadConversation(storageKey)
      .then(async (loaded) => {
        // 쪽 단위 store(비밀 1:1)는 최근 쪽만 읽는다 — 그 밖에 남은 내 미전송 행도 함께 본다.
        const withOwnUnsent = async (base: NormalMessageRow[]) =>
          mergeMessageRows(
            base,
            await store
              .getState()
              .loadOwnUnsentConversation(storageKey, depsRef.current.currentUserId)
              .catch(() => []),
          );
        let rows = await withOwnUnsent(loaded);
        // 비밀 1:1 — 진입 직후엔 내 K_author 를 받아 오는 중이라 내 행이 잠겨 본문을 못 읽는다.
        // 그대로 계획하면 보내다 끊긴 내 메시지가 전부 실패로 굳는다(`hasLockedOwnUnsent`).
        // 키가 올 때까지 잠깐 기다렸다 다시 읽는다.
        const myKey = depsRef.current.getMyKAuthorBytes;
        const keyAxis = depsRef.current.secretConversation?.conversationId;
        if (
          myKey !== undefined &&
          keyAxis !== undefined &&
          hasLockedOwnUnsent(rows, depsRef.current.currentUserId)
        ) {
          const ready = await waitUntil(() => myKey(keyAxis) !== null, OWN_KAUTHOR_WAIT_MS);
          if (ready) rows = await withOwnUnsent(await loadConversation(storageKey));
        }
        // 암호화가 아직 준비 중이면(위젯 · 딥링크 콜드 스타트) 읽기만 한다. 이대로 계획하면 다시
        // 보낼 메시지가 실패로 굳는다. 준비되면 이 effect 가 다시 돈다 (2026-10-27).
        if (!sendReady) return;
        // 보내다가 앱이 죽어 "보내는 중" 으로 남은 내 메시지 → **자동으로 다시 보낸다**
        // (2026-10-21 · `planInterruptedSends`). 같은 메시지 id · 원래 시각이라 받는 쪽에
        // 두 번 생기지 않는다. 보낼 준비가 안 됐거나 하루가 지난 것만 실패로 돌린다.
        const d = depsRef.current;
        const canSend =
          d.currentUserId !== '' &&
          (d.sessionStore as unknown) != null &&
          (d.identityProvider as unknown) != null;
        const plan = planInterruptedSends(rows, d.currentUserId, { now: d.now(), canSend });
        for (const id of plan.fail) {
          await updateMessageStatus(id, NORMAL_MESSAGE_STATUS.failed, INTERRUPTED_SEND_ERROR);
        }
        for (const row of plan.resend) {
          const send = sendViaPipelineRef.current;
          const body = row.bodyText ?? '';
          if (send === null) {
            await updateMessageStatus(
              row.messageId,
              NORMAL_MESSAGE_STATUS.failed,
              INTERRUPTED_SEND_ERROR,
            );
            continue;
          }
          const outer = messageIdHexToBytes(row.messageId) ?? undefined;
          try {
            // 다시 보내는 수정본도 원격 알림 없이 (`NormalSendOptions`).
            await trackSend(row.messageId, () =>
              send(row.messageId, body, outer, row.timestamp, isEditBodyText(body)),
            );
          } catch {
            // 실패 표시는 파이프라인이 남긴다 — 다음 것을 계속 보낸다.
          }
          // 사라지는 메시지 — 보내던 화면(내 PC 의 부탁)이 걸었어야 할 카운트가 앱과 함께 사라졌다.
          if (d.secretConversation === undefined) {
            scheduleTtlDelete(storageKey, row.messageId, decodeTtlBodyText(body)?.sec ?? 0);
          }
        }
        // 일시적으로 실패해 남아 있던 것도 다시 보낸다 (위 `retryTransientFailures`).
        await retryTransientFailures(rows);
      })
      .catch(() => {
        // best-effort — 실패해도 · UI 는 · 빈 배열로 · 정상 렌더.
      });
  }, [
    storageKey,
    daoReady,
    sendReady,
    loadConversation,
    store,
    updateMessageStatus,
    retryTransientFailures,
  ]);

  /**
   * plaintext 를 · Ratchet 세션에 · 태워 · Sealed Sender 로 감싸 · 서버로 · POST.
   * 이미 옵티미스틱 append 된 · 메시지 id 를 · 인자로 받아 · 성공/실패에 · 따라 · 상태를 · 승격.
   */
  const sendViaPipeline = useCallback(
    async (
      localMessageId: string,
      text: string,
      /**
       * 미디어 · 발송 시 · caller (`sendMediaMessage`) 가 · mediaSeal AD 로 · 이미 사용한
       * · 16B messageId 를 · 그대로 · 넘긴다. 순수 텍스트 send 는 · undefined · codec 이
       * · 자체 생성.
       */
      externalMessageId?: Uint8Array,
      /**
       * 봉투에 실을 발신 timestamp (ms epoch). caller 가 옵티미스틱 row 에 쓴 값과
       * **반드시 같아야** 양쪽 기기의 정렬 키가 일치한다 — 예전엔 여기서 d.now() 를
       * 다시 불러 row 와 봉투가 몇 ms 어긋났고, retry 는 재시도 시각으로 갈려
       * 상대 화면에서만 순서가 밀렸다. 미지정 시에만 d.now() (구 호출부 호환).
       */
      sendTimestamp?: number,
      /** 원격 알림 없이 — 메시지 수정본(`NormalSendOptions.silent`). */
      silent?: boolean,
      /**
       * 화면에 행이 없는 전송(메시지 수정 봉투 · `editMessage`) — 실패를 행 상태로 못 남기므로
       * 호출부에 throw 한다.
       */
      rethrow = false,
    ): Promise<void> => {
      const d = depsRef.current;
      const sendTs = sendTimestamp ?? d.now();
      if (d.currentUserId === '' || conversationId === '' || peerUserId === '') {
        if (rethrow) throw new Error('missing user id');
        await updateMessageStatus(localMessageId, NORMAL_MESSAGE_STATUS.failed, 'missing user id');
        return;
      }
      // 일반 1:1 모듈 보호(UI 방식) — 이 방에 '모듈 없으면 가리기' 를 켰으면 보호 표시로 싸서 보낸다(기본 꺼짐 ·
      // 2026-11-03). 내 줄은 평문 그대로 둔다.
      const wireText =
        d.secretConversation === undefined
          ? await protectOutgoingIfRoomGated(text, d.currentUserId, conversationId)
          : text;
      // 가렸는데 내 모듈이 없으면 내 화면 맨 아래에 안내 한 줄.
      if (wireText !== text) noteGatedSendWithoutModule(conversationId);
      const plaintext = new TextEncoder().encode(wireText);
      try {
        // ⚠️ 연달아 보낸 메시지가 **같은 카운터로 암호화**되던 문제 (2026-10-20 실측).
        // 첫 메시지가 서버 응답을 기다리는 동안 두 번째가 같은 옛 세션을 읽었다. 상대는 첫
        // 번째를 열고 두 번째를 "이미 쓴 번호" 로 거부해, 그 메시지는 서버 큐에 남아 접속할
        // 때마다 재전송되고 매번 실패했다 — "보냈는데 안 보인다". 세 겹으로 막는다:
        //
        //   1. 발신 줄(`inSendLane`) — 이 상대에게 보내는 메시지는 하나씩, 보낸 순서대로.
        //   2. 세션 구간(`withPeerSession`) — 읽기 · 봉인 · 저장이 받기와도 겹치지 않는다.
        //   3. **저장한 뒤에 보낸다** (이어지는 봉투). 보낸 뒤에 저장하면 그 사이에 앱이
        //      죽거나(보내고 바로 앱을 쓸어 닫기) 응답만 늦게 와 실패로 본 경우에, 서버는
        //      이미 받았는데 카운터가 그대로라 다음 메시지가 같은 번호로 나갔다. 먼저 저장
        //      하면 보내기에 실패해도 번호 하나를 건너뛸 뿐이고, 상대는 건너뛴 번호를
        //      Ratchet 이 그대로 처리한다(재시도는 새 번호로 나가고 같은 메시지 id 라 상대
        //      화면에서는 한 줄이다).
        //
        // 전송(네트워크)은 세션 구간 **밖**에서 한다. 안에서 하면 응답이 늦는 동안 이
        // 상대에게서 온 메시지까지 못 연다.
        await sealAndSendDirect(
          {
            ...d,
            ...(d.secretConversation !== undefined && {
              secretConversationId: d.secretConversation.conversationId,
            }),
            // 상대가 identity 를 갈았다 — 옛 identity 로 봉인해 못 연 최근 메시지를 다시 보낸다.
            onPeerIdentityRotated: resendAfterPeerIdentityRotated,
          },
          peerUserId,
          plaintext,
          {
            ...(externalMessageId !== undefined && { externalMessageId }),
            sendTs,
            ...(silent === true && { silent: true }),
          },
        );

        // PC 비누 — 상대 PC · 내 PC 에도(일반 1:1 만). 보낼 목록에 넣고 기다리지 않는다.
        if (d.secretConversation === undefined) {
          queuePcSync({
            kind: 'direct',
            peer: peerUserId,
            id: localMessageId,
            ...pcCopyOf(text, wireText !== text),
          });
        }

        // 7. 옵티미스틱 row · status='sent' 로 승격 (localMessageId 그대로 유지).
        await updateMessageStatus(localMessageId, NORMAL_MESSAGE_STATUS.sent);
      } catch (err) {
        console.warn(
          '[normal-e2ee] sendViaPipeline FAILED · localId:',
          localMessageId,
          '· peer:',
          peerUserId,
          '· err:',
          err instanceof Error ? err.message : String(err),
          err instanceof Error && err.stack
            ? '·stack: ' + err.stack.split('\n').slice(0, 4).join(' | ')
            : '',
        );
        if (rethrow) throw err;
        await updateMessageStatus(
          localMessageId,
          NORMAL_MESSAGE_STATUS.failed,
          err instanceof Error ? err.message : String(err),
        );
      }
    },
    [conversationId, peerUserId, updateMessageStatus],
  );

  /**
   * 발신 timestamp · Lamport 클램프.
   *
   * 정렬 키가 "발신자 폰 시계" 라서 두 기기의 시계가 어긋나면(실측 5초) 상대 메시지를
   * 보고 답장해도 답장 timestamp 가 원문보다 **과거**가 되어 두 화면 모두에서 답장이
   * 원문 위로 끼어들었다. 답장은 항상 원문을 로컬 store 에 넣은 **뒤에** 보내므로,
   * `max(내 시계, 방 마지막 ts + 1)` 로 찍으면 인과 순서가 timestamp 순서로 보존되고
   * 이 값이 봉투에 실려 가니 양쪽 기기가 같은 순서를 렌더한다.
   */
  const nextSendTimestamp = useCallback((): number => {
    const d = depsRef.current;
    const rows = store.getState().messagesByConversation.get(storageKey) ?? [];
    let maxTs = 0;
    for (const r of rows) if (r.timestamp > maxTs) maxTs = r.timestamp;
    return Math.max(d.now(), maxTs + 1);
  }, [store, storageKey]);

  const sendMessage = useCallback(
    async (text: string, options?: NormalSendOptions): Promise<string> => {
      if (text.length === 0) return '';
      const d = depsRef.current;
      const now = nextSendTimestamp();
      // Sender · 옵티미스틱 · 로컬 id · 를 · wire messageId 로 · 통일 · peer · 도 · 같은
      // · hex id · 로 · row 저장 · 삭제/수정 · signal 매칭 · 정상 동작. 이전 · `local-*`
      // · prefix · 는 · peer 와 · id 불일치 · delete/edit · no-op · 원인. 미디어는 · 이미
      // · 동일 규율 (rowId = messageIdBytesToHex(input.messageId)).
      const messageIdBytes = randomBytes(16);
      const messageId = messageIdBytesToHex(messageIdBytes);

      // 1. 옵티미스틱 append · G1 store · status='pending'.
      //    storage key · 정상 → peerUserId · 비밀 → conversationId (roomId).
      const optimistic: NormalMessageRow = {
        messageId,
        conversationId: storageKey,
        senderId: d.currentUserId,
        recipientId: peerUserId,
        bodyText: text,
        timestamp: now,
        status: 'pending',
      };
      // 보내는 동안 "보내는 중" 으로 표시해 둔다 — 방을 다시 열 때 중단된 전송과 구분한다
      // (`in-flight-sends.ts`).
      await trackSend(messageId, async () => {
        await appendMessage(optimistic);

        // 2. 파이프라인 실행 · externalMessageId · 전달 · encode 시 · 재생성 · 안 하고
        //    이 · id · 그대로 · 사용 · sender/peer · row · id · 일치.
        await sendViaPipeline(messageId, text, messageIdBytes, now, options?.silent === true);
      });
      return messageId;
    },
    [appendMessage, conversationId, nextSendTimestamp, peerUserId, sendViaPipeline, storageKey],
  );

  /**
   * 내 메시지 수정(2026-10-31) — 내 화면의 본문을 먼저 바꾸고, 수정 봉투(`normal-edit-body-codec`)를
   * 평범한 메시지처럼 암호화해 상대에게 보낸다. 상대는 새 말풍선 대신 원래 메시지 본문을 바꾼다.
   * 수정 봉투는 화면 행이 없어서 실패하면 throw 한다 — 호출부가 알린다. 내 화면은 이미 바뀌어 있다.
   */
  const editMessage = useCallback(
    async (messageId: string, text: string): Promise<void> => {
      const body = text.trim();
      if (body.length === 0) return;
      const d = depsRef.current;
      const changed = await store.getState().editMessageText(messageId, d.currentUserId, body);
      if (!changed) throw new Error('이 메시지는 수정할 수 없어요');
      const idBytes = randomBytes(16);
      await sendViaPipeline(
        messageIdBytesToHex(idBytes),
        encodeEditBodyText(messageId, body),
        idBytes,
        nextSendTimestamp(),
        true, // silent — 수정본은 원격 알림 없이
        true, // rethrow
      );
    },
    [nextSendTimestamp, sendViaPipeline, store],
  );

  /**
   * 미디어 발송 (§ 11.2 STEP 6 · outer 봉투 조립).
   *
   * caller (`useNormalMediaSend`) 는 · CDN 업로드 · 봉인까지 · 완료해 · MediaBody 와
   * outer messageId 를 · 확보한 뒤 · 이 함수를 · 호출한다. 이 함수는:
   *   1. MediaBody 를 · sentinel + JSON 텍스트로 · 인코딩.
   *   2. 옵티미스틱 · row 를 · **outer messageId 의 hex 형태** 로 · appendMessage
   *      (수신측 echo 도 · 같은 hex · 자연 상충 없음 · sender-side self-echo 필터가
   *      이미 · ws 층에 · 있으므로 · UI 는 · 한 번만 · 그려짐).
   *   3. `sendViaPipeline` 를 · 같은 · sentinel 텍스트로 · 태워 · 파이프라인 통과.
   */
  const sendMediaMessage = useCallback(
    async (input: SendMediaMessageInput): Promise<void> => {
      const d = depsRef.current;
      if (input.messageId.length !== 16) {
        throw new Error(`sendMediaMessage: messageId must be 16B, got ${input.messageId.length}`);
      }
      const encoded = encodeMediaBodyText(input.mediaBody, {
        ...(input.filename !== undefined && { filename: input.filename }),
        ...(input.album !== undefined && { album: input.album }),
      });
      const now = nextSendTimestamp();
      const rowId = messageIdBytesToHex(input.messageId);
      const optimistic: NormalMessageRow = {
        messageId: rowId,
        conversationId: storageKey,
        senderId: d.currentUserId,
        recipientId: peerUserId,
        bodyText: encoded,
        timestamp: now,
        status: 'pending',
        mediaAttachmentId: input.mediaBody.attachmentId,
        mediaContentType: input.mediaBody.contentType,
        mediaOriginalSize: input.mediaBody.originalSize,
      };
      await trackSend(rowId, async () => {
        await appendMessage(optimistic);
        // 3초펑 — 타이머 껍질은 wire 에만 (0/미지정이면 encodeTtlBodyText 가 그대로
        // 돌려줘 기존 호출부 무영향). 이유는 SendMediaMessageInput.ttlSec 주석 참고.
        await sendViaPipeline(
          rowId,
          encodeTtlBodyText(input.ttlSec ?? 0, encoded),
          input.messageId,
          now,
        );
      });
    },
    [appendMessage, nextSendTimestamp, peerUserId, sendViaPipeline, storageKey],
  );

  // 위 hydrate effect 가 중단된 전송을 다시 보낼 때 쓴다 — effect 가 이 함수보다 먼저 선언돼
  // 있어 ref 로 최신 것을 건넨다.
  useEffect(() => {
    sendViaPipelineRef.current = sendViaPipeline;
  });

  const retryMessage = useCallback(
    async (messageId: string): Promise<void> => {
      const row = (messagesByConversation.get(storageKey) ?? []).find(
        (m) => m.messageId === messageId,
      );
      if (row === undefined) return;
      if (row.bodyText === null || row.bodyText.length === 0) return;

      // 재시도는 봉투 messageId 를 **행 id 에서 되살려야** 한다.
      //
      // 예전엔 여기서 externalMessageId 를 안 넘겼다. 그러면 codec 이 makeMessageId()
      // 로 새 16B 를 뽑아 버려서, 화면의 행 id 와 실제로 나간 봉투 id 가 갈렸다.
      // 두 가지가 조용히 깨졌다:
      //   • '모두에게 삭제' · '수정' · 3초펑 시그널은 내 행 id 를 실어 보내는데,
      //     상대는 봉투 id 로 행을 만들었으니 매칭이 안 돼 전부 no-op 이었다.
      //   • 미디어 행을 재시도하면 봉투 messageId 가 mediaSeal AD 와 어긋나
      //     받는 쪽이 첨부를 복호하지 못했다. 보낸 쪽은 'sent' 로 보이고 받는 쪽만
      //     "(첨부를 표시할 수 없습니다)" 가 떠서 원인 찾기가 어려웠다.
      //
      // 최초 발송 경로(sendMessage · sendMediaMessage)는 이미 행 id 를 outer
      // messageId 의 32자 hex 로 통일해 두었으므로, 그 hex 를 16B 로 되돌리면
      // 처음 나간 봉투와 같은 id 로 다시 나간다.
      //
      // hex 가 아닌 경우 = `local-<ts>-<rand8>` 형식으로 저장된 **옛 버전 앱이 남긴
      // 실패 행** (id 를 hex 로 통일하기 전에 만들어져 DB 에 남아 있는 것들). 그런
      // 행은 애초에 상대와 공유되는 id 자체가 없으므로 복원할 것이 없고, 지금처럼
      // codec 이 새 16B 를 뽑게 둔다.
      const outerMessageId = messageIdHexToBytes(messageId);

      // status → 'pending' 로 · 초기화 후 · 다시 · sendViaPipeline (같은 localMessageId 유지).
      // timestamp 는 **원문 발송 시각(row.timestamp)** 그대로 — 재시도 시각으로 찍으면
      // 내 화면(원문 위치)과 상대 화면(재시도 위치)의 순서가 갈린다.
      const body = row.bodyText;
      // 수정본을 다시 보낼 때도 원격 알림 없이 — 처음 보낼 때와 같다(`NormalSendOptions`).
      await trackSend(messageId, async () => {
        await updateMessageStatus(messageId, NORMAL_MESSAGE_STATUS.pending);
        await sendViaPipeline(
          messageId,
          body,
          outerMessageId ?? undefined,
          row.timestamp,
          isEditBodyText(body),
        );
      });
    },
    [storageKey, messagesByConversation, sendViaPipeline, updateMessageStatus],
  );

  const markRead = useCallback((): void => {
    void markConversationRead(conversationId).catch(() => {
      // best-effort — 다음 markRead 로 · 자연 복구.
    });
  }, [conversationId, markConversationRead]);

  return { messages, sendMessage, sendMediaMessage, retryMessage, editMessage, markRead };
}

/**
 * 프로덕션 wrapper · UI 가 · conversationId + peerUserId 를 · 넘겨 사용.
 *
 * - `useAuthStore` · `useCryptoStore` 에서 · 라이브 slice 를 · 뽑아 deps 조립.
 * - crypto/auth 준비 안 됨 → noop 반환 (첫 진입 시 · console.warn 1회).
 * - 준비 완료 → 실제 파이프라인 (`useNormalConversationWithDeps`) 로 delegate.
 *
 * peer resolution 은 · 컴포넌트 (route wire) 가 담당 · 여기선 · 인자를 · 그대로 전달.
 */
export function useNormalConversation(
  conversationId: string,
  peerUserId: string,
): UseNormalConversationLive {
  const currentUserId = useAuthStore((s) => s.username);
  const identityProvider = useCryptoStore((s) => s.identityProvider);
  const sessionStore = useCryptoStore((s) => s.sessionStore);
  const prekeyStore = useCryptoStore((s) => s.prekeyStore);
  const identityPub = useCryptoStore((s) => s.identityPub);

  const store = useNormalSignalMessageStore;
  const messagesByConversation = store((s) => s.messagesByConversation);
  const fallbackMessages = useMemo<NormalMessageView[]>(() => {
    const rows = messagesByConversation.get(conversationId) ?? [];
    // 준비 전 화면도 상대의 보호 글은 가린다(상대 모듈 상태를 아직 모른다) — 내 글만 보인다.
    const me = currentUserId.toLowerCase();
    return rows.map((row) => {
      const presented = presentNormalRow(row, (authorId) => authorId.toLowerCase() === me);
      return rowToView(presented.row, presented.meta);
    });
  }, [messagesByConversation, conversationId, currentUserId]);

  // "준비 안 됨" 경고는 한 번만 — 렌더마다 찍으면 로그가 이 줄로 덮인다.
  // 모듈 전역 변수로 두면 렌더 중에 모듈 스코프를 재대입하게 되어(동시 렌더에서
  // 값이 튄다) 훅 안의 ref 로 들인다. 훅 인스턴스당 한 번이면 목적에 충분하다.
  const noopWarnedRef = useRef(false);

  const noopAsync = useCallback(async () => {
    // deps 미주입 상태 · UI 는 · 정상 렌더 · 전송만 · 자연 무시.
  }, []);
  const noopSendMessage = useCallback(async (): Promise<string> => {
    throw new Error(
      translate(
        "Chat encryption storage isn't ready. Please restart the app.",
        '일반채팅 암호화 저장소가 준비되지 않았습니다. 앱을 다시 시작해 주세요.',
      ),
    );
  }, []);
  const noopMediaAsync = useCallback(async (_input: SendMediaMessageInput) => {
    // deps 미주입 상태 · UI 는 · 정상 렌더 · 미디어 전송만 · 자연 무시.
  }, []);
  const noopSync = useCallback(() => {
    // idempotent no-op.
  }, []);

  const ready =
    currentUserId !== '' &&
    peerUserId !== '' &&
    identityProvider !== null &&
    sessionStore !== null &&
    prekeyStore !== null &&
    identityPub !== null;

  // deps 객체는 · ready 여부와 무관하게 · 안정된 shape 로 생성 (Rules of Hooks · unconditional).
  // ready 아니면 · 아래에서 · noop 스텁을 · 반환하지만 · `useNormalConversationWithDeps` 는 · 항상 · 호출.
  const deps = useMemo<NormalConversationDeps>(
    () => ({
      currentUserId,
      identityProvider: identityProvider as IdentityKeyProvider,
      identityPub: identityPub as Uint8Array,
      sessionStore: sessionStore as SessionStore,
      prekeyStore: prekeyStore as PrekeyStore,
      identityLookup: (userId: string) => fetchIdentityPub(userId),
      now: Date.now,
    }),
    [currentUserId, identityProvider, identityPub, sessionStore, prekeyStore],
  );

  // ready 여부와 무관하게 · 항상 · 호출 (Rules of Hooks).
  // ready 아닐 때 · 내부 파이프라인 dep 는 · placeholder 이지만 · 이 branch 의 결과는 · 사용하지 않는다.
  const wired = useNormalConversationWithDeps(conversationId, peerUserId, deps);

  // "준비 안 됨" 경고는 렌더가 아니라 effect 에서 — 렌더 중에 ref 를 만지면 동시
  // 렌더에서 값이 튀고, 로그는 애초에 부수효과라 렌더에 있을 이유가 없다.
  useEffect(() => {
    if (ready || noopWarnedRef.current) return;
    noopWarnedRef.current = true;
    console.warn(
      '[normal-e2ee] hook noop · crypto/auth not ready · currentUserId:',
      currentUserId,
      '· peerUserId:',
      peerUserId,
      '· crypto ready:',
      identityProvider !== null &&
        sessionStore !== null &&
        prekeyStore !== null &&
        identityPub !== null,
    );
  }, [ready, currentUserId, peerUserId, identityProvider, sessionStore, prekeyStore, identityPub]);

  if (!ready) {
    return {
      messages: fallbackMessages,
      sendMessage: noopSendMessage,
      sendMediaMessage: noopMediaAsync,
      retryMessage: noopAsync,
      markRead: noopSync,
      sendReady: false,
    };
  }
  return { ...wired, sendReady: true };
}
