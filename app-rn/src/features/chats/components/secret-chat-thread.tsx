import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert } from 'react-native';

import { apiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { usePostSignal } from '@/api/hooks/useMessages';
import { useSecretKeyMeta } from '@/api/hooks/useSecretRoom';
import {
  pendingMessageItemSchema,
  sendMessageRequestSchema,
  sendMessageResponseSchema,
} from '@/api/schemas/messages';
import type { WsMessageEvent, WsSignalEvent } from '@/api/ws/events';
import { chatSocket } from '@/api/ws/socket-client';
import { generateFileKey, PLAIN_CHUNK_SIZE } from '@/crypto/chunked-file-crypto';
import { encryptBytes } from '@/crypto/message-crypto';
import {
  completeMediaUpload,
  createMediaUpload,
  deleteTempFile,
  encryptFileToTemp,
  uploadEncryptedBlob,
} from '@/features/media/large-media-transfer';
import {
  classifyMediaMarker,
  encodeMediaEnvelopeV1,
  encodeMediaPayload,
  encodeMediaRefPayload,
  mediaKindOfType,
  mediaPreviewLabel,
  mediaTypeFromMime,
  type ChatMediaMarker,
} from '@/features/media/media-envelope';
import {
  INLINE_VIDEO_MAX_BYTES,
  pickDocument,
  pickImageFromLibrary,
  pickVideoFromLibrary,
  uploadBlocker,
  type PickedMedia,
} from '@/features/media/media-picker';
import { useT } from '@/features/i18n/language-store';
import { readPickedBytes } from '@/features/media/read-picked-bytes';
import { useSecretMediaCache } from '@/features/media/secret-media-cache';
import { mediaViewerRoute } from '@/features/media/media-routes';
import { SECRET_CHAT_CAPTURE_TAG } from '@/features/media/screen-capture-guard';
import { useScreenCaptureGuard } from '@/features/media/use-screen-capture-guard';
import { useAvatarResolver } from '@/features/friends/use-avatar-resolver';
import { getModuleSession } from '@/features/module/module-session-provider';
import { MODULE_STATUS } from '@/features/module/types';
import { useModuleEntryGuard } from '@/features/module/use-module-entry-guard';
import { useAuthStore } from '@/store/auth-store';
import { senderKeyId, useModuleStore } from '@/store/module-store';

import {
  applyUnreadReaders,
  mergeUnreadReader,
  removeMessage,
  upsertMessage,
  wsMessageBelongsToRoom,
  type ChatMessage,
  type MediaSendProgress,
  type UnreadReaders,
} from '../chat-room-model';
import { secretMessageStore } from '../secret-message-store-instance';
import {
  applyContextSignal,
  buildSecretMessages,
  encryptSecretText,
  pendingToSecretInbound,
  sentSecretFrame,
  wsFrameToSecretInbound,
  SECRET_READ_SIGNAL,
  type SecretInboundFrame,
} from '../secret-room-model';
import { useCopresenceStore } from '../copresence-lock-store';
import { SECRET_OWNER_ROLE, secretOwnerBadgeLabel, secretOwnerRole } from '../secret-room-owner';
import { PEER_ACTIVITY, type PeerActivity } from '../peer-presence';
import { useCopresenceGate } from '../use-copresence-gate';
import { useRoomPresence } from '../use-room-presence';
import { dispatchSecretSignal, removeSecretFrame } from '../secret-signal-dispatch';
import { AttachSheet } from './attach-sheet';
import { ChatThreadView } from './chat-thread-view';
import { ConversationSettingsSheet } from './conversation-settings-sheet';
import { MessageActionMenu } from './message-action-menu';
import { signalConversationId } from '../signal-axis';

/**
 * Yield a macrotask so React can flush the "전송 중" spinner and process input
 * between the two CPU-heavy secret-video steps (binary encode + AES-GCM). RN has
 * no worker thread for JS, so this cooperative yield is our stand-in for the
 * legacy Kotlin `Dispatchers.IO` — it keeps a 20 MB encrypt from hard-freezing
 * the UI thread (ANR) the way the old synchronous JSON+base64 path did.
 */
function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Secret-room (E2EE) thread — **레거시 K_A/K_B 경로. 프로덕션에서는 렌더되지 않는다.**
 *
 * ## ⚠️ 여기를 고치기 전에 읽어라 (2026-08-09)
 *
 * 비밀 1:1 방 화면의 정본은 `features/module/option-b/components/secret-chat-thread-e2ee.tsx`
 * (`SecretE2eeChatThread`) 다. 라우트(`app/(app)/chat/[conversationId].tsx`)는
 * `secret=1` 을 받으면 `SECRET_CHAT_OPTION_B_ENABLED` 를 보는데 그 flag 는
 * `true as const` 로 고정 — 그래서 이 컴포넌트로 내려가는 분기는 **닿지 않는다**.
 * flag 를 false 로 되돌릴 때만 살아나는 동결된 폴백이다.
 *
 * 실제로 이 함정에 빠진 적이 있다: 방장 배지를 고친다며 아래 헤더 배지를 손봤는데
 * 프로덕션 화면은 그대로였다. 테스트는 통과했다 — 라우트 스위트가 flag 를 mock 으로
 * 꺼서 이 컴포넌트를 그리기 때문이다. `secret-thread-live-component.test.tsx` 가
 * 이제 **실제 flag 값**으로 그 사실을 못 박는다.
 *
 * ## 방 안 헤더에 방장 표시를 넣지 않은 이유
 *
 * 목록(chats-home-view)에는 👑 배지가 있지만 Option B 방 안에는 일부러 없다:
 *   1. 비밀 1:1 의 방장은 **권한 차이가 없다** — 2026-08-06 재정의로 둘 다 폭파 가능
 *      (`conversation-settings-sheet` 의 방장 안내줄이 그룹 전용인 이유와 같다).
 *   2. P2-CD Step 5 이후 비밀 1:1 은 peer 축 키라 상대당 방이 **하나뿐**이다 —
 *      "같은 상대와 쌓인 여러 방 중 내가 만든 게 어느 것이냐"(`secret-room-owner`
 *      docstring 의 원래 근거)를 방 안에서 가릴 일이 없다.
 *   3. Option B 헤더 한 줄은 이미 포화다(뒤로 · 접속 점 · 자물쇠 · 제목 · '내 메시지
 *      잠금' 토글 · 설정 + 부제목). 배지를 끼우면 정작 중요한 상대 닉네임이 잘린다.
 * 근거가 바뀌어 넣기로 한다면 소스는 목록과 동일하게 `secret-peer-conversations-store`
 * 의 `createdBy` 여야 한다 (secret-key-meta 는 비밀 1:1 에서 410 이다).
 *
 * ---
 *
 * Received messages are kept as RAW ciphertext frames (never plaintext) —
 * decryption happens at render via `buildSecretMessages`, keyed on the module
 * store's `senderRoomKeys` map. When the context gate wipes a peer key
 * (module_off), the next render re-locks that peer's messages with zero stale
 * plaintext in state (§S15). Outgoing messages are encrypted with K_self.
 * Server `text`/`plaintext_body` is NEVER read here — only ciphertext_body /
 * body_nonce — so a compromised server cannot inject readable plaintext.
 */
export function SecretChatThread({ roomId, peer }: { roomId: string; peer: string }) {
  const t = useT();
  const router = useRouter();
  const username = useAuthStore((s) => s.username);
  const nickname = useAuthStore((s) => s.nickname);

  // The module store's key map is the render dependency: it changes (new Map) on
  // every wipe/refill, forcing re-decryption.
  const keyMap = useModuleStore((s) => s.senderRoomKeys);
  const moduleStatus = useModuleStore((s) => s.status);
  const queryClient = useQueryClient();
  const resolveAvatarUri = useAvatarResolver();

  // FLAG_SECURE parity: block screenshots/recording while the secret thread is
  // focused (Android prevents, iOS detect-only). Plaintext is decrypted at render
  // here, so the on-screen content must not be capturable — mirrors the secure
  // media viewer.
  useScreenCaptureGuard(SECRET_CHAT_CAPTURE_TAG);

  // 모듈 미연결 상태로는 이 방에 진입/체류 불가 — 게이트를 우회한 직접 라우팅
  // (/chat?secret=1)까지 막는다. (아래 kick effect 는 체류 중 해제 전이 담당.)
  useModuleEntryGuard();

  // Kotlin ChatRoomViewModel.autoUnlockIfSecret() parity — fire ROOM_OPEN
  // unconditionally on every mount whenever the module is READY. `roomKeys`
  // in the Zustand store are in-memory only, so a JS restart (app background
  // -> foreground, force-stop, hot-reload) wipes them and the gate — which
  // already flipped to READY on first entry — never retriggers. Without this,
  // re-entry after restart renders every message as raw ciphertext ("Encrypt
  // message"). `unlockConversation` is idempotent (it just re-puts the same
  // per-sender key), so refiring on every mount is safe.
  useEffect(() => {
    if (moduleStatus !== MODULE_STATUS.ready) return;
    void getModuleSession(username).unlockConversation(roomId);
  }, [roomId, username, moduleStatus]);

  // 내 모듈이 해제(detach/error)되면 잠긴 화면에 머무는 게 아니라 방에서 강제
  // 퇴장한다 — 모듈 없이는 비밀방에 있을 자격이 없다. ready 를 한 번 본 뒤의
  // 전이만 처리해서, 마운트 직후의 일시적 non-ready(게이트 재진입 경합)로는
  // 쫓아내지 않는다. off↔error 가 flapping 해도 퇴장은 1회만 — ref 를 리셋해
  // GO_BACK 연타(스택 언더플로)를 막는다.
  const sawModuleReadyRef = useRef(false);
  useEffect(() => {
    if (moduleStatus === MODULE_STATUS.ready) {
      sawModuleReadyRef.current = true;
      return;
    }
    if (!sawModuleReadyRef.current) return;
    if (moduleStatus === MODULE_STATUS.off || moduleStatus === MODULE_STATUS.error) {
      sawModuleReadyRef.current = false;
      // 안내는 전역 ModuleStatusOverlay(인앱 바텀시트) 하나로 충분 — 여기서
      // Alert 를 띄우면 같은 사건에 팝업이 2개 뜬다. 퇴장만 조용히 수행.
      if (router.canGoBack()) router.back();
      else router.replace('/');
    }
  }, [moduleStatus, router]);

  // Persisted (encrypted-at-rest) ciphertext frames from prior sessions — fixes
  // the "re-entry renders empty" gap. Decryption still happens only at render.
  const persistedQuery = useQuery({
    queryKey: ['secret-persisted', roomId],
    queryFn: () => secretMessageStore.loadRoom(roomId),
    enabled: roomId.length > 0,
    // 로컬(SQLCipher) 읽기 — 네트워크와 무관하다. NetInfo↔onlineManager 가 배선되면
    // 전역 기본값 'online' 은 오프라인에서 이 쿼리까지 'paused' 시켜 재진입 시 빈 방이
    // 된다. 로컬 읽기를 온라인 게이팅에서 분리해 오프라인에도 캐시가 뜨게 한다.
    networkMode: 'always',
  });

  // Offline-queued secret messages (raw ciphertext frames).
  const pendingQuery = useQuery({
    queryKey: ['secret-pending', roomId],
    queryFn: () => apiClient.request(endpoints.conversationPending(roomId)),
    enabled: roomId.length > 0,
  });

  // Live socket frames (raw) + my own outgoing (plaintext I authored).
  const [liveInbound, setLiveInbound] = useState<SecretInboundFrame[]>([]);
  const [outgoing, setOutgoing] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [actionTarget, setActionTarget] = useState<ChatMessage | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [attachOpen, setAttachOpen] = useState(false);
  // True while a secret VIDEO is being encoded+encrypted+sent (heavy path). Drives
  // the composer spinner and blocks re-tapping attach mid-send.
  const [mediaSending, setMediaSending] = useState(false);

  const [peerActivity, setPeerActivity] = useState<PeerActivity>(PEER_ACTIVITY.unknown);
  // 상대 username. route 파라미터가 우선이지만 진입 경로에 따라 비어 있을 수 있어
  // (게이트가 `peer ?? ''`), presence 신호의 발신자로 채운다. 게이트가 "누구 키를
  // 잠글지" 를 알아야 하므로 빈 값이면 아무 방어도 못 한다.
  const [peerName, setPeerName] = useState<string | null>(null);
  const effectivePeer = peer && peer.length > 0 ? peer : peerName;

  // 동시 접속 요구 — 내가 이 방에 들어와 있을 때만 상대가 내 메시지를 읽을 수 있게
  // 한다. 강제는 서버가 한다 (내가 없으면 상대에게 내 wrap 을 안 준다). 여기서는
  // 설정만 토글하고, 실패하면 이전 값으로 되돌린다 — 켠 줄 알았는데 안 켜져 있는
  // 상태가 가장 나쁘다.
  const copresenceRequired = useCopresenceStore((s) => s.mine[roomId] === true);
  const setMineCopresence = useCopresenceStore((s) => s.setMine);
  const toggleCopresence = useCallback(() => {
    const next = !copresenceRequired;
    setMineCopresence(roomId, next);
    void apiClient
      .request(endpoints.peerCopresence(roomId), {
        method: 'PUT',
        body: { required: next },
      })
      .catch(() => {
        setMineCopresence(roomId, !next);
        Alert.alert('설정 실패', '동시 접속 요구를 변경하지 못했습니다.');
      });
  }, [setMineCopresence, roomId, copresenceRequired]);
  useCopresenceGate({ roomId, peer: effectivePeer, currentUser: username, peerActivity });
  // 내가 이 방에 있다는 것을 상대에게 알린다 — 상대의 동시접속 게이트가 이 신호로
  // 내 키를 잠글지 결정한다. (그동안 아무도 안 보내서 presence 가 늘 ACTIVE_OTHER 였다.)
  useRoomPresence(roomId);
  // Reply TARGET id only — never the quoted plaintext (§S15). The preview snippet
  // is resolved from the decrypt-at-render `messages` each render.
  const [replyToId, setReplyToId] = useState<string | null>(null);
  // Locally/peer-deleted message ids — filtered from the render (secret delete).
  const [removedIds, setRemovedIds] = useState<ReadonlySet<string>>(new Set());
  const postSignal = usePostSignal();

  // 안읽은 인원 수(카카오식) — 비밀방은 무저장이라 서버가 못 세므로 라이브 전용.
  // `sentThisSession`: 이번 세션에 내가 보낸 메시지 id. 재진입/재시작 시 리셋돼
  // 오래된 버블에 "1" 이 되살아나지 않는다(무저장 철학). ref 가 아니라 state 인
  // 이유는 시드가 render(messages memo)에서 읽히기 때문 — render 중 ref.current
  // 접근은 react-hooks/refs 위반이고, state 여야 값 변경이 memo 재계산을 보장한다.
  // `unreadReaders`: 상대가 보낸 `secret_read` 신호로 목격한 열람자 — applyUnreadReaders 가 이걸로 차감한다.
  const [sentThisSession, setSentThisSession] = useState<ReadonlySet<string>>(new Set());
  const [unreadReaders, setUnreadReaders] = useState<UnreadReaders>({});

  const pendingFrames = useMemo<SecretInboundFrame[]>(() => {
    const raw = pendingQuery.data;
    if (!Array.isArray(raw)) return [];
    const frames: SecretInboundFrame[] = [];
    for (const item of raw) {
      const parsed = pendingMessageItemSchema.safeParse(item);
      if (!parsed.success) continue;
      const frame = pendingToSecretInbound(parsed.data);
      if (frame) frames.push(frame);
    }
    return frames;
  }, [pendingQuery.data]);

  const persistedFrames = useMemo(() => persistedQuery.data ?? [], [persistedQuery.data]);

  const inbound = useMemo(
    () => [...persistedFrames, ...pendingFrames, ...liveInbound],
    [persistedFrames, pendingFrames, liveInbound],
  );

  // Persist offline-queued frames so they survive a re-entry (ciphertext only).
  useEffect(() => {
    for (const frame of pendingFrames) void secretMessageStore.append(roomId, frame);
  }, [pendingFrames, roomId]);

  // Decrypt-at-render: reads the key straight from `keyMap`, so a wipe/refill
  // (new Map) re-runs this and re-locks/reveals. No plaintext is stored.
  const messages = useMemo(() => {
    const resolveKey = (sender: string): Uint8Array | null =>
      keyMap.get(senderKeyId(roomId, sender)) ?? null;
    const built = buildSecretMessages({ inbound, outgoing, currentUsername: username, resolveKey });
    const visible = removedIds.size ? built.filter((m) => !removedIds.has(m.id)) : built;
    // 안읽음 배지: 이번 세션 내가 보낸 확정 메시지에 "상대 미열람 수" 를 시드한다.
    // 1:1 이므로 상대는 1 명 → 초기값 1. 그런 다음 상대 `secret_read` 관측분만큼
    // applyUnreadReaders 로 차감(0 이 되면 배지 사라짐). 옵티미스틱(pending)·수신
    // 메시지는 시드하지 않아 배지가 붙지 않는다(내가 이미 읽은 것이라 무의미).
    const seeded = visible.map((m) =>
      m.isMine && !m.pending && sentThisSession.has(m.id) ? { ...m, unreadCount: 1 } : m,
    );
    return applyUnreadReaders(seeded, unreadReaders);
  }, [inbound, outgoing, username, roomId, keyMap, removedIds, unreadReaders, sentThisSession]);

  // 상대 비밀 메시지를 열람하면 발신자에게 `secret_read` 신호를 보내 그의 안읽음
  // 배지(1)를 0 으로 떨군다. 무저장이라 일반방의 REST 읽음 영수증(chat_logs 기반)
  // 은 못 쓰고 `/signals` 릴레이를 재사용한다. 첫 관측 1회만(markedReadIds Set 중복
  // 방지). 복호화 실패(locked)한 메시지는 신호를 보내지 않는다.
  const [markedReadIds] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    for (const m of messages) {
      if (m.isMine || m.pending || m.deleted || m.locked) continue;
      if (markedReadIds.has(m.id)) continue;
      markedReadIds.add(m.id);
      postSignal.mutate({ type: SECRET_READ_SIGNAL, localMessageId: m.id, roomId });
    }
  }, [messages, postSignal, markedReadIds, roomId]);

  const replyMsg = replyToId ? messages.find((m) => m.id === replyToId) : null;

  const secretSend = useMutation({
    mutationFn: (vars: {
      ciphertextBody: string;
      bodyNonce: string;
      localId: string;
      replyToMessageId?: number;
    }) =>
      apiClient.request(endpoints.messages, {
        method: 'POST',
        body: sendMessageRequestSchema.parse({
          conversation_id: roomId,
          kind: 'text',
          ciphertext_body: vars.ciphertextBody,
          body_nonce: vars.bodyNonce,
          room_key_version: 1,
          local_id: vars.localId,
          reply_to_message_id: vars.replyToMessageId ?? null,
        }),
        schema: sendMessageResponseSchema,
      }),
  });

  // Live socket: raw secret frames + context-gate signals.
  useEffect(() => {
    if (!roomId) return;
    chatSocket.connect();
    const offMessage = chatSocket.onType('message', (event) => {
      const frame = event as WsMessageEvent;
      if (!wsMessageBelongsToRoom(frame, roomId)) return;
      const inboundFrame = wsFrameToSecretInbound(frame);
      if (inboundFrame) {
        void secretMessageStore.append(roomId, inboundFrame); // persist ciphertext
        setLiveInbound((prev) =>
          prev.some((f) => f.id === inboundFrame.id) ? prev : [...prev, inboundFrame],
        );
        // Mirror into the persisted-query cache so the media viewer's
        // `initialData` lookup finds fresh frames without a second SQLCipher
        // round-trip (removes the ~7s "보호 미디어" flash on tap-through).
        queryClient.setQueryData<SecretInboundFrame[]>(['secret-persisted', roomId], (old) => {
          if (!Array.isArray(old)) return [inboundFrame];
          if (old.some((f) => f.id === inboundFrame.id)) return old;
          return [...old, inboundFrame];
        });
      }
    });
    const offSignal = chatSocket.onType('signal', (event) => {
      const sig = event as WsSignalEvent;
      // temp(#21): 비밀채팅 블러 원인 추적용 진단 로그 — 상대 신호(module_heartbeat/
      // room_active 등)가 실제로 도달하는지 기록 (기존엔 수신 경로가 무로그였음).
      if (__DEV__) {
        console.log(
          `◀RX signal type=${sig.signal_type} from=${sig.sender} room=${sig.conversation_id ?? sig.room_id ?? sig.room}`,
        );
      }
      const room = signalConversationId(sig);
      if (room === roomId) {
        if (
          sig.signal_type === SECRET_READ_SIGNAL &&
          sig.local_message_id &&
          sig.sender &&
          sig.sender.toLowerCase() !== username.toLowerCase()
        ) {
          // 상대가 내 메시지를 읽었다 — 열람자를 기록하면 messages memo 의
          // applyUnreadReaders 가 해당 버블 unreadCount(1)를 0 으로 떨군다.
          const reader = sig.sender;
          setUnreadReaders((prev) => mergeUnreadReader(prev, sig.local_message_id!, reader));
        }
      }
      // Classification + target/room guards live in the render-free seam
      // (dispatchSecretSignal); the component only supplies the effects. Same
      // four outcomes as before, just routed — see secret-signal-dispatch.
      dispatchSecretSignal(sig, roomId, username, {
        // A `room_blast` for THIS room tears it down: purge the persisted
        // ciphertext and drop every live/queued/persisted frame so the open
        // thread empties immediately and a re-entry loads nothing (legacy
        // `purgeLocalSecretMessages`).
        onRoomBlast: () => {
          void secretMessageStore.clearRoom(roomId);
          setLiveInbound([]);
          setOutgoing([]);
          queryClient.setQueryData(['secret-persisted', roomId], []);
          queryClient.setQueryData(['secret-pending', roomId], []);
        },
        // A peer (or my other device) deleted ONE secret message: drop that frame
        // from disk + state. Message-scoped — distinct from the whole-room blast.
        onMessageDelete: (msgId) => {
          setRemovedIds((prev) => new Set(prev).add(msgId));
          removeSecretFrame({
            fromStore: () => void secretMessageStore.removeMessage(roomId, msgId),
            fromLiveInbound: () => setLiveInbound((prev) => prev.filter((f) => f.id !== msgId)),
            fromPersistedCache: () =>
              queryClient.setQueryData<SecretInboundFrame[]>(['secret-persisted', roomId], (old) =>
                Array.isArray(old) ? old.filter((f) => f.id !== msgId) : old,
              ),
          });
        },
        // Context-gate signal (module / room presence) → key-state. Stays GLOBAL:
        // applyContextSignal filters our own signals internally.
        onContextSignal: (sig) =>
          applyContextSignal({
            session: getModuleSession(username),
            conversationId: roomId,
            signalType: sig.signal_type,
            sender: sig.sender,
            currentUser: username,
          }),
        // Header presence dot: a PEER's signal updates their activity. The seam
        // applies the R-3 #102 room-scoping guard (room_active/inactive target
        // THIS room; module_* stay global; our own signals ignored).
        onPresence: (activity, sender) => {
          // 신호에 실린 발신자를 기억한다 — route 의 `peer` 파라미터는 진입 경로에
          // 따라 비어 있을 수 있고(게이트가 `peer ?? ''` 로 넘긴다), 그러면 동시
          // 접속 게이트가 "누구 키를 잠글지" 를 몰라 아무것도 못 한다.
          if (sender) setPeerName(sender);
          setPeerActivity(activity);
        },
      });
    });
    return () => {
      offMessage();
      offSignal();
    };
  }, [roomId, username, peer, queryClient]);

  const handleSend = useCallback(async () => {
    const body = draft.trim();
    if (!body || !roomId) return;
    const kSelf = keyMap.get(senderKeyId(roomId, username)) ?? null;
    if (kSelf === null) return; // Fail-closed: no own key in memory → cannot send.
    const { ciphertext_body, body_nonce } = encryptSecretText(body, kSelf);
    const localId = `local-${roomId}-${Date.now()}`;
    const replyId = replyToId;
    const optimistic: ChatMessage = {
      id: localId,
      senderUserId: username,
      senderLabel: nickname || username,
      body,
      ts: null,
      isMine: true,
      pending: true,
      createdAtMillis: Date.now(),
      // Quote resolves by id via decrypt-at-render — no plaintext snippet stored.
      ...(replyId ? { replyTo: { messageId: replyId, senderLabel: null, snippet: null } } : {}),
    };
    setOutgoing((prev) => upsertMessage(prev, optimistic));
    setDraft('');
    setReplyToId(null);
    try {
      const res = await secretSend.mutateAsync({
        ciphertextBody: ciphertext_body,
        bodyNonce: body_nonce,
        localId,
        // Optimistic id (`local-…`) 를 Number 변환하면 NaN → 서버 400/reject → 옵티미스틱
        // 롤백으로 답장 버블이 잠깐 나타났다 사라지는 flicker. Kotlin `toLongOrNull()`
        // 파리티로 로컬 id 를 건너뛴다(답장 대상이 아직 서버에 없으면 replyTo 없이 전송).
        replyToMessageId: replyId && !replyId.startsWith('local-') ? Number(replyId) : undefined,
      });
      // The server keeps secret messages only as an ephemeral relay — the SENDER
      // owns their history. Persist MY ciphertext frame (never plaintext, §S15)
      // so re-entering the room still shows what I sent, and swap the pending
      // optimistic for the confirmed frame (decrypt-at-render with K_A).
      const frame = sentSecretFrame({
        localId,
        senderUserId: username,
        senderLabel: nickname || username,
        ciphertextBody: ciphertext_body,
        bodyNonce: body_nonce,
        response: res,
        ...(replyId ? { replyToMessageId: replyId } : {}),
      });
      void secretMessageStore.append(roomId, frame);
      setSentThisSession((prev) => new Set(prev).add(frame.id)); // 이번 세션 발신 — 안읽음 배지 시드 대상
      setLiveInbound((prev) => (prev.some((f) => f.id === frame.id) ? prev : [...prev, frame]));
      queryClient.setQueryData<SecretInboundFrame[]>(['secret-persisted', roomId], (old) => {
        if (!Array.isArray(old)) return [frame];
        if (old.some((f) => f.id === frame.id)) return old;
        return [...old, frame];
      });
      setOutgoing((prev) => removeMessage(prev, localId));
    } catch {
      setOutgoing((prev) => removeMessage(prev, localId));
    }
  }, [draft, roomId, username, nickname, keyMap, secretSend, replyToId, queryClient]);

  // Encode + encrypt a picked media file into a secret media message, then send
  // it on the ordinary text channel (the server never sees the file). Kotlin
  // parity (RemoteConversationsRepository.sendMediaMessage).
  //
  // VIDEO takes the BINARY KLMD envelope (raw bytes, no base64) and is
  // encoded/encrypted off the synchronous tap path (yields + a "전송 중" spinner)
  // — a 20 MB mp4 base64-inlined into JSON and AES'd on the JS thread froze the
  // whole app (Kotlin runs the same work on Dispatchers.IO). PHOTO (≤2 MB) keeps
  // the proven JSON `MediaPayload` path unchanged. Both forms decode on the peer
  // (viewer/thread classify handle binary + JSON), so the wire stays compatible.
  // LARGE video (> inline cap): chunk-encrypt disk→disk with a fresh file key,
  // upload the ciphertext blob via presigned URL, then send only the tiny
  // `media_ref` envelope through the normal encrypted channel. The file NEVER
  // enters JS memory whole (2GB inline = OOM); the server/S3 only ever see
  // ciphertext — the file key lives exclusively inside the E2E body. Progress
  // is surfaced by rewriting the optimistic bubble's text per phase.
  const sendLargeVideo = useCallback(
    async (picked: PickedMedia, kSelf: Uint8Array) => {
      const kind = mediaKindOfType(mediaTypeFromMime(picked.mime));
      if (kind === null) {
        Alert.alert('첨부 불가', '지원하지 않는 미디어 형식입니다.');
        return;
      }
      const marker: ChatMediaMarker = { kind, name: picked.name };
      const localId = `local-${roomId}-${Date.now()}`;
      const optimistic: ChatMessage = {
        id: localId,
        senderUserId: username,
        senderLabel: nickname || username,
        body: picked.name || '동영상',
        ts: null,
        isMine: true,
        pending: true,
        createdAtMillis: Date.now(),
        media: marker,
        progress: { phase: 'encrypting', fraction: 0 },
      };
      const setProgress = (progress: MediaSendProgress) =>
        setOutgoing((prev) => upsertMessage(prev, { ...optimistic, progress }));
      setMediaSending(true);
      setOutgoing((prev) => upsertMessage(prev, optimistic));
      let encTempUri: string | null = null;
      try {
        const fileKey = generateFileKey();
        let lastPct = -1;
        // Drive the bubble's progress bar per phase. 1% steps keep motion smooth
        // while re-rendering only the single optimistic bubble.
        const onPhaseProgress = (phase: MediaSendProgress['phase']) => (fraction: number) => {
          const pct = Math.floor(fraction * 100);
          if (pct !== lastPct) {
            lastPct = pct;
            setProgress({ phase, fraction });
          }
        };
        const enc = await encryptFileToTemp(
          picked.uri,
          picked.size,
          fileKey,
          onPhaseProgress('encrypting'),
        );
        encTempUri = enc.uri;
        lastPct = -1;
        const created = await createMediaUpload(roomId, enc.encryptedSize);
        await uploadEncryptedBlob(created.upload, enc.uri, onPhaseProgress('uploading'));
        await completeMediaUpload(created.media_id);
        const envelopeText = encodeMediaRefPayload({
          type: mediaTypeFromMime(picked.mime),
          mime: picked.mime,
          name: picked.name,
          size: picked.size,
          mediaId: created.media_id,
          fileKey,
          chunkSize: PLAIN_CHUNK_SIZE,
          chunkCount: enc.chunkCount,
        });
        const enc2 = encryptSecretText(envelopeText, kSelf);
        const res = await secretSend.mutateAsync({
          ciphertextBody: enc2.ciphertext_body,
          bodyNonce: enc2.body_nonce,
          localId,
        });
        const frame = sentSecretFrame({
          localId,
          senderUserId: username,
          senderLabel: nickname || username,
          ciphertextBody: enc2.ciphertext_body,
          bodyNonce: enc2.body_nonce,
          response: res,
        });
        void secretMessageStore.append(roomId, frame);
        setSentThisSession((prev) => new Set(prev).add(frame.id)); // 이번 세션 발신 — 안읽음 배지 시드 대상
        setLiveInbound((prev) => (prev.some((f) => f.id === frame.id) ? prev : [...prev, frame]));
        queryClient.setQueryData<SecretInboundFrame[]>(['secret-persisted', roomId], (old) => {
          if (!Array.isArray(old)) return [frame];
          if (old.some((f) => f.id === frame.id)) return old;
          return [...old, frame];
        });
        setOutgoing((prev) => removeMessage(prev, localId));
        // No RAM self-preview for large videos (2GB cannot live in the byte
        // cache) — the viewer streams it back through the blob path instead.
      } catch (error) {
        setOutgoing((prev) => removeMessage(prev, localId));
        const detail = error instanceof Error && error.message ? `\n(${error.message})` : '';
        Alert.alert('전송 실패', `동영상을 보내지 못했습니다.${detail}`);
      } finally {
        if (encTempUri) void deleteTempFile(encTempUri); // ciphertext hygiene
        setMediaSending(false);
      }
    },
    [roomId, username, nickname, secretSend, queryClient],
  );

  const sendPickedMedia = useCallback(
    async (picked: PickedMedia) => {
      const blocker = uploadBlocker(picked, { largeVideoAllowed: true });
      if (blocker) {
        Alert.alert('첨부 불가', blocker);
        return;
      }
      const kSelf = keyMap.get(senderKeyId(roomId, username)) ?? null;
      if (kSelf === null) {
        Alert.alert('전송 불가', '보안 모듈이 준비되지 않았습니다.');
        return;
      }

      const isVideo = picked.mime.toLowerCase().startsWith('video/');
      // Large videos take the blob path — BEFORE readPickedBytes, which would
      // pull the whole file into RAM.
      if (isVideo && picked.size > INLINE_VIDEO_MAX_BYTES) {
        await sendLargeVideo(picked, kSelf);
        return;
      }

      let bytes: Uint8Array;
      try {
        bytes = await readPickedBytes(picked.uri);
      } catch {
        Alert.alert('전송 실패', '파일을 읽지 못했습니다.');
        return;
      }
      let ciphertextBody: string;
      let bodyNonce: string;
      let marker: ChatMediaMarker;

      if (isVideo) {
        const kind = mediaKindOfType(mediaTypeFromMime(picked.mime));
        if (kind === null) {
          Alert.alert('첨부 불가', '지원하지 않는 미디어 형식입니다.');
          return;
        }
        marker = { kind, name: picked.name };
        setMediaSending(true);
        try {
          await yieldToEventLoop();
          const envelope = encodeMediaEnvelopeV1(
            {
              type: mediaTypeFromMime(picked.mime),
              mime: picked.mime,
              name: picked.name,
              size: bytes.length,
            },
            bytes,
          );
          await yieldToEventLoop();
          const enc = encryptBytes(envelope, kSelf);
          ciphertextBody = enc.ciphertextBody;
          bodyNonce = enc.bodyNonce;
        } catch {
          setMediaSending(false);
          Alert.alert('전송 실패', '동영상을 준비하지 못했습니다.');
          return;
        }
      } else {
        const envelopeText = encodeMediaPayload({
          type: mediaTypeFromMime(picked.mime),
          mime: picked.mime,
          name: picked.name,
          bytes,
        });
        const photoMarker = classifyMediaMarker(envelopeText);
        if (!photoMarker) {
          Alert.alert('첨부 불가', '지원하지 않는 미디어 형식입니다.');
          return;
        }
        marker = photoMarker;
        const enc = encryptSecretText(envelopeText, kSelf);
        ciphertextBody = enc.ciphertext_body;
        bodyNonce = enc.body_nonce;
      }

      const localId = `local-${roomId}-${Date.now()}`;
      const optimistic: ChatMessage = {
        id: localId,
        senderUserId: username,
        senderLabel: nickname || username,
        body: mediaPreviewLabel(marker),
        ts: null,
        isMine: true,
        pending: true,
        createdAtMillis: Date.now(),
        media: marker,
      };
      setOutgoing((prev) => upsertMessage(prev, optimistic));
      try {
        const res = await secretSend.mutateAsync({ ciphertextBody, bodyNonce, localId });
        const frame = sentSecretFrame({
          localId,
          senderUserId: username,
          senderLabel: nickname || username,
          ciphertextBody,
          bodyNonce,
          response: res,
        });
        void secretMessageStore.append(roomId, frame);
        setSentThisSession((prev) => new Set(prev).add(frame.id)); // 이번 세션 발신 — 안읽음 배지 시드 대상
        setLiveInbound((prev) => (prev.some((f) => f.id === frame.id) ? prev : [...prev, frame]));
        queryClient.setQueryData<SecretInboundFrame[]>(['secret-persisted', roomId], (old) => {
          if (!Array.isArray(old)) return [frame];
          if (old.some((f) => f.id === frame.id)) return old;
          return [...old, frame];
        });
        setOutgoing((prev) => removeMessage(prev, localId));
        // Self-preview: cache the plaintext bytes (RAM-only, zero-filled on wipe)
        // so the sender's own video opens instantly without re-decrypting the
        // stored frame — Kotlin parity (secretMediaCache.put on send).
        if (isVideo) {
          useSecretMediaCache
            .getState()
            .put(frame.id, roomId, [
              { kind: marker.kind, mime: picked.mime, name: picked.name, bytes },
            ]);
        }
      } catch (error) {
        setOutgoing((prev) => removeMessage(prev, localId));
        const detail = error instanceof Error && error.message ? `\n(${error.message})` : '';
        Alert.alert('전송 실패', `미디어를 보내지 못했습니다.${detail}`);
      } finally {
        if (isVideo) setMediaSending(false);
      }
    },
    [roomId, username, nickname, keyMap, secretSend, queryClient, sendLargeVideo],
  );

  const attachOptions = useMemo(
    () => [
      {
        key: 'photo',
        icon: '📷',
        label: t('Photos', '사진'),
        onPress: () => {
          void (async () => {
            const p = await pickImageFromLibrary();
            if (p) await sendPickedMedia(p);
          })();
        },
      },
      {
        key: 'video',
        icon: '🎬',
        label: t('Videos', '동영상'),
        onPress: () => {
          void (async () => {
            const p = await pickVideoFromLibrary();
            if (p) await sendPickedMedia(p);
          })();
        },
      },
      {
        key: 'document',
        icon: '📄',
        label: t('Files', '파일'),
        onPress: () => {
          void (async () => {
            const p = await pickDocument();
            if (p) await sendPickedMedia(p);
          })();
        },
      },
    ],
    [sendPickedMedia, t],
  );

  const handleAttachPress = useCallback(() => setAttachOpen(true), []);

  // Secret delete: post a `delete` signal (server broadcasts to peers) and drop
  // the ciphertext frame locally. No HTTP DELETE, no plaintext involved.
  const onDeleteConfirm = useCallback(
    (message: ChatMessage) => {
      setRemovedIds((prev) => new Set(prev).add(message.id));
      postSignal.mutate(
        { type: 'delete', localMessageId: message.id, roomId },
        {
          onSuccess: () => {
            removeSecretFrame({
              fromStore: () => void secretMessageStore.removeMessage(roomId, message.id),
              fromLiveInbound: () =>
                setLiveInbound((prev) => prev.filter((f) => f.id !== message.id)),
              fromPersistedCache: () =>
                queryClient.setQueryData<SecretInboundFrame[]>(
                  ['secret-persisted', roomId],
                  (old) => (Array.isArray(old) ? old.filter((f) => f.id !== message.id) : old),
                ),
            });
            // Outgoing (my own optimistic sends) isn't a "frame" — drop it too.
            setOutgoing((prev) => removeMessage(prev, message.id));
          },
          onError: () =>
            setRemovedIds((prev) => {
              const next = new Set(prev);
              next.delete(message.id);
              return next;
            }),
        },
      );
    },
    [postSignal, roomId, queryClient],
  );

  const title = messages.find((m) => !m.isMine)?.senderLabel ?? (peer || '비밀 대화');

  // 방장(= `SecretConversationKey.created_by`). 비밀 1:1 은 대화를 시작할 때마다
  // 새 방이 만들어져 같은 상대와도 방이 여럿 쌓이고, 그중 폭파할 수 있는 방은 내가
  // 만든 것뿐이다 — 어느 방에 들어와 있는지를 헤더에서 바로 보여 준다. 설정 시트가
  // 쓰는 것과 같은 쿼리키라 캐시를 공유한다(추가 요청 없음). 404(메타 없음)면
  // created_by 가 undefined → 배지 미표시(잘못 단정하지 않는다).
  // 배지에 상대 이름은 넣지 않는다 — 바로 왼쪽 제목이 이미 상대 닉네임이라 중복이고,
  // 헤더 한 줄에 동시접속 토글까지 들어가 자리가 좁다.
  //
  // ⚠️ 이 배지는 **레거시 경로에서만 살아 있다** — 프로덕션(Option B)의 방 안 헤더에는
  // 방장 표시가 없다. 위 컴포넌트 주석의 판단 근거 참조. 여기 소스를 로컬 방 기록으로
  // 바꿔 봐야 프로덕션 화면은 1픽셀도 안 변한다.
  const ownerRole = secretOwnerRole(useSecretKeyMeta(roomId).data?.created_by, username);
  const ownerBadge = secretOwnerBadgeLabel(ownerRole);

  return (
    <>
      <ChatThreadView
        title={`🔒 ${title}`}
        messages={messages}
        draft={draft}
        onChangeText={setDraft}
        onOpenProfile={(user) => router.push(`/friend/${user}`)}
        resolveAvatarUri={resolveAvatarUri}
        onSend={handleSend}
        sending={secretSend.isPending || mediaSending}
        loading={pendingQuery.isLoading}
        onBack={() => router.back()}
        onMediaPress={(messageId) => router.push(mediaViewerRoute(messageId, roomId, true))}
        onLongPress={setActionTarget}
        onAttachPress={mediaSending ? undefined : handleAttachPress}
        replyPreview={
          replyMsg ? { senderLabel: replyMsg.senderLabel, snippet: replyMsg.body } : null
        }
        onCancelReply={() => setReplyToId(null)}
        onOpenSettings={() => setSettingsOpen(true)}
        peerActivity={peerActivity}
        ownerBadge={ownerBadge}
        ownerBadgeMine={ownerRole === SECRET_OWNER_ROLE.mine}
        copresenceRequired={copresenceRequired}
        onToggleCopresence={toggleCopresence}
        emptyLabel="비밀 메시지가 없습니다."
      />
      <AttachSheet
        visible={attachOpen}
        options={attachOptions}
        onClose={() => setAttachOpen(false)}
      />
      <MessageActionMenu
        key={actionTarget?.id ?? 'none'}
        target={actionTarget}
        isSecretRoom
        onClose={() => setActionTarget(null)}
        onReply={(m) => setReplyToId(m.id)}
        // Secret rooms never expose edit (gated out); this is unreachable.
        onEditSubmit={() => {}}
        onDeleteConfirm={onDeleteConfirm}
      />
      {settingsOpen ? (
        <ConversationSettingsSheet
          roomId={roomId}
          isSecretRoom
          // '채팅참여자' 행이 상대 프로필로 가려면 상대를 알아야 한다. 비밀 1:1 은
          // 방 id 에서 상대를 역산할 수 없어 이 prop 이 유일한 경로다.
          peerUserId={peer}
          onClose={() => setSettingsOpen(false)}
        />
      ) : null}
    </>
  );
}
