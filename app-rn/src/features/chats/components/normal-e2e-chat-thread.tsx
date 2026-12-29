import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert } from 'react-native';

import { apiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { useConversations } from '@/api/hooks/useConversations';
import {
  useDeleteMessage,
  useMarkRead,
  useMessageHistory,
  useSendMediaMessage,
  usePostSignal,
} from '@/api/hooks/useMessages';
import { useUploadMedia } from '@/api/hooks/useMedia';
import {
  pendingMessageItemSchema,
  sendMessageRequestSchema,
  sendMessageResponseSchema,
} from '@/api/schemas/messages';
import type { WsMessageEvent, WsSignalEvent } from '@/api/ws/events';
import { chatSocket } from '@/api/ws/socket-client';
import { useT } from '@/features/i18n/language-store';
import { useAvatarResolver } from '@/features/friends/use-avatar-resolver';
import {
  pickDocument,
  pickImageFromLibrary,
  pickVideoFromLibrary,
  uploadBlocker,
  type PickedMedia,
} from '@/features/media/media-picker';
import { useNormalMediaCache } from '@/features/media/normal-media-cache';
import { readLocalFileBytes } from '@/features/media/normal-media-transfer';
import { useAuthStore } from '@/store/auth-store';

import {
  applyUnreadReaders,
  isDocumentMime,
  mapMessageResponse,
  mapWsMessageEvent,
  mergeUnreadReader,
  normalMediaPreviewLabel,
  reconcileOptimistic,
  removeMessage,
  sortMessages,
  upsertMessage,
  wsMessageBelongsToRoom,
  type ChatMessage,
  type UnreadReaders,
} from '../chat-room-model';
import { buildContactCardBody, buildFriendCardBodyFromSummary } from '../chat-card';
import { pickContact } from '../contact-picker';
import { useSecretShortcut } from '../use-secret-shortcut';
import { forwardTargets, forwardTextToRooms } from '../forward';
import { acceptRoomKeyWrap, ensureChatKey, wrapRoomKeyForPeer } from '../normal-key-manager';
import { useNormalKeyStore } from '../normal-key-store';
import {
  isRoomKeyProvisioner,
  mergeMediaHistory,
  normalPeer,
  NORMAL_EDIT_SIGNAL,
  NORMAL_ROOM_KEY_REQUEST_SIGNAL,
  NORMAL_ROOM_KEY_SIGNAL,
} from '../normal-e2e-model';
import { PEER_ACTIVITY, peerActivityUpdate, type PeerActivity } from '../peer-presence';
import { secretMessageStore } from '../secret-message-store-instance';
import {
  buildSecretMessages,
  encryptSecretText,
  pendingToSecretInbound,
  sentSecretFrame,
  wsFrameToSecretInbound,
  SECRET_READ_SIGNAL,
  type SecretInboundFrame,
} from '../secret-room-model';
import { AttachSheet } from './attach-sheet';
import { ChatThreadView } from './chat-thread-view';
import { ConversationSettingsSheet } from './conversation-settings-sheet';
import { DocumentPreviewModal } from './document-preview-modal';
import { FriendSharePicker } from './friend-share-picker';
import { MessageActionMenu } from './message-action-menu';
import { signalConversationId } from '../signal-axis';

/**
 * 일반채팅 E2E(1:1) 스레드 — "하드웨어 모듈 없는 소프트웨어 키 비밀채팅"(HANDOFF §0).
 *
 * 텍스트는 대화당 단일 공유 방키(D1)로 E2E 암호화되고 서버는 릴레이만·무저장(D2).
 * 수신 프레임은 RAW ciphertext 로만 들고 있다가 render 시점에 복호(decrypt-at-render,
 * `buildSecretMessages`) — 방키가 아직 없으면(교환 전) 잠긴 placeholder 로 뜬다.
 * 서버 `text`/`plaintext_body` 는 절대 읽지 않는다(비밀 스레드와 동일 fail-closed).
 *
 * 미디어는 D10 하이브리드 — 사진·영상·문서는 기존 서버 업로드 경로를 그대로 쓰고
 * (서버가 봄), 렌더에서 서버 미디어 히스토리(`kind==="media"`)를 로컬 텍스트 프레임과
 * 타임스탬프로 병합한다(`mergeMediaHistory`). 텍스트=E2E, 미디어=서버로 소스가 갈려
 * 이중 표시가 없다.
 *
 * 방키 교환: 두 참가자 username 사전순 작은 쪽이 provisioner(결정론적 race-free) — K
 * 를 생성해 상대 `chat_enc_public_key` 로 wrap, `room_key` 시그널로 1회 전달한다.
 * 큰 쪽은 수신자로서 `room_key` 를 받아 `acceptRoomKeyWrap` 으로 로컬에만 저장하고,
 * 아직 못 받았으면 `room_key_request` 로 재전송을 청한다. 서버는 릴레이만.
 *
 * ⚠️ 실제 종단 전달은 서버가 일반방 시그널·ciphertext 를 릴레이하는 Phase 8 배포 후
 * 동작한다(그 전엔 빌드·유닛테스트만). 그룹(type=group)은 여기서 다루지 않는다(Phase 6).
 */
export function NormalE2EChatThread({ roomId }: { roomId: string }) {
  const t = useT();
  const router = useRouter();
  const username = useAuthStore((s) => s.username);
  const nickname = useAuthStore((s) => s.nickname);
  const resolveAvatarUri = useAvatarResolver();
  const queryClient = useQueryClient();

  // 상대 username — 참가자 목록(대화 리스트 캐시)에서 나를 뺀 쪽. 방키 교환의 주체
  // 판정·상대 키 조회·시그널 타겟에 필요하다. presence 신호로 폴백.
  const conversations = useConversations();
  const summary = conversations.data?.find((c) => c.conversation_id === roomId);
  const [peerName, setPeerName] = useState<string | null>(null);
  const peer = useMemo(
    () => normalPeer(summary?.participant_user_ids ?? [], username) ?? peerName,
    [summary?.participant_user_ids, username, peerName],
  );

  // 방키(단일 공유) — store 구독이 render 의존성. 방키가 도착하면(new Map) 재복호된다.
  const roomKey = useNormalKeyStore((s) => s.roomKeys.get(roomId) ?? null);

  // 비밀채팅 바로가기 — 카드 탭 시 이 대화 상대와 비밀채팅 생성·진입(1:1).
  const secretShortcut = useSecretShortcut(peer);
  const { buildCardBody: buildSecretShortcutBody } = secretShortcut;

  const history = useMessageHistory(roomId);
  const upload = useUploadMedia();
  const sendMedia = useSendMediaMessage(roomId);
  const del = useDeleteMessage(roomId);
  const markRead = useMarkRead();
  const postSignal = usePostSignal();

  // 텍스트: RAW ciphertext 프레임 3소스 — 영속(SQLCipher) + 오프라인 pending + 라이브 WS.
  const persistedQuery = useQuery({
    queryKey: ['normal-e2e-persisted', roomId],
    queryFn: () => secretMessageStore.loadRoom(roomId),
    enabled: roomId.length > 0,
    // 로컬(SQLCipher) 읽기 — 오프라인에도 캐시가 뜨게 온라인 게이팅에서 분리한다
    // (목록·일반채팅 히스토리와 동일 규율). pendingQuery 는 네트워크라 그대로 둔다.
    networkMode: 'always',
  });
  const pendingQuery = useQuery({
    queryKey: ['normal-e2e-pending', roomId],
    queryFn: () => apiClient.request(endpoints.conversationPending(roomId)),
    enabled: roomId.length > 0,
  });
  const [liveInbound, setLiveInbound] = useState<SecretInboundFrame[]>([]);
  const [outgoing, setOutgoing] = useState<ChatMessage[]>([]);
  // 미디어(D10): 서버 히스토리와 병합할 라이브/옵티미스틱 미디어 버블.
  const [liveMedia, setLiveMedia] = useState<ChatMessage[]>([]);

  const [draft, setDraft] = useState('');
  const [actionTarget, setActionTarget] = useState<ChatMessage | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [friendCardOpen, setFriendCardOpen] = useState(false);
  const [attachOpen, setAttachOpen] = useState(false);
  const [docPreview, setDocPreview] = useState<ChatMessage | null>(null);
  const [replyToId, setReplyToId] = useState<string | null>(null);
  const [removedIds, setRemovedIds] = useState<ReadonlySet<string>>(new Set());
  const [edits, setEdits] = useState<Record<string, { ciphertextBody: string; bodyNonce: string }>>(
    {},
  );
  const [peerActivity, setPeerActivity] = useState<PeerActivity>(PEER_ACTIVITY.unknown);
  // 안읽은 인원 수(1:1→1) — 무저장이라 서버가 못 세므로 라이브 전용(비밀 스레드와 동일).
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

  // 오프라인 pending 프레임을 영속화 — 재진입에도 남게(ciphertext only).
  useEffect(() => {
    for (const frame of pendingFrames) void secretMessageStore.append(roomId, frame);
  }, [pendingFrames, roomId]);

  // Decrypt-at-render: 단일 공유 방키로 복호. roomKey 가 dep 이라 키 도착/교체 시 재실행.
  const textMessages = useMemo(() => {
    const resolveKey = (): Uint8Array | null => useNormalKeyStore.getState().getRoomKey(roomId);
    // edit 오버레이 적용 — 발신자가 수정한 ciphertext 로 프레임 본문을 교체한다.
    const patched = inbound.map((f) => {
      const e = edits[f.id];
      return e ? { ...f, ciphertextBody: e.ciphertextBody, bodyNonce: e.bodyNonce } : f;
    });
    const built = buildSecretMessages({
      inbound: patched,
      outgoing,
      currentUsername: username,
      resolveKey,
    });
    const visible = removedIds.size ? built.filter((m) => !removedIds.has(m.id)) : built;
    // 이번 세션 내가 보낸 확정 텍스트에 "상대 미열람 1" 시드 → secret_read 로 차감.
    return visible.map((m) =>
      m.isMine && !m.pending && sentThisSession.has(m.id) ? { ...m, unreadCount: 1 } : m,
    );
    // roomKey 는 resolveKey 가 getState 로 읽지만, 키 도착 시 재복호를 강제하려 dep 로 둔다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inbound, outgoing, username, roomId, roomKey, removedIds, edits, sentThisSession]);

  // D10 하이브리드: 텍스트(E2E) + 서버 미디어 히스토리 + 라이브/옵티미스틱 미디어를 병합.
  const messages = useMemo(() => {
    const merged = mergeMediaHistory(textMessages, history.data ?? [], username);
    let acc = merged;
    for (const m of liveMedia) acc = upsertMessage(acc, m);
    return applyUnreadReaders(sortMessages(acc), unreadReaders);
  }, [textMessages, history.data, liveMedia, username, unreadReaders]);

  const replyMsg = replyToId ? messages.find((m) => m.id === replyToId) : null;

  // 읽음: 텍스트(E2E) 는 `secret_read` 시그널(무저장), 미디어(서버) 는 REST markRead.
  const [markedReadIds] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    for (const m of messages) {
      if (m.isMine || m.pending || m.deleted || m.locked) continue;
      if (m.kind === 'media') {
        // 서버 미디어: 옵티미스틱 local id 는 서버 확정 전이라 마킹하지 않고(set 추가
        // 안 함) 재시도로 미룬다 — 서버 receipt 기반 REST markRead.
        if (m.id.startsWith('local-')) continue;
        if (m.receiptStatus === 'read') continue;
        if (markedReadIds.has(m.id)) continue;
        markedReadIds.add(m.id);
        markRead.mutate(m.id);
      } else {
        // E2E 텍스트: peer 프레임 id 는 그들의 localId(=`local-…`)이며, 그게 바로
        // secret_read 가 실어야 할 대상 id 다 — 여기선 `local-` 를 걸러선 안 된다.
        if (markedReadIds.has(m.id)) continue;
        markedReadIds.add(m.id);
        postSignal.mutate({ type: SECRET_READ_SIGNAL, localMessageId: m.id, roomId });
      }
    }
  }, [messages, markedReadIds, markRead, postSignal, roomId]);

  // 방을 나갈 때 대화 목록 무효화 — 읽음이 목록 배지에 반영되게.
  useEffect(
    () => () => void queryClient.invalidateQueries({ queryKey: ['conversations'] }),
    [queryClient],
  );

  // 방키 교환 — 키가 없고 상대를 알면, provisioner 는 K 배포, 수신자는 재요청. 키가
  // 도착하면(roomKey non-null) effect 가 재실행돼 early-return, 인터벌이 정리된다.
  useEffect(() => {
    if (!peer || roomKey) return;
    let cancelled = false;
    const attempt = async () => {
      if (cancelled || useNormalKeyStore.getState().getRoomKey(roomId) !== null) return;
      await ensureChatKey();
      if (isRoomKeyProvisioner(username, peer)) {
        const wrap = await wrapRoomKeyForPeer(roomId, peer);
        if (!cancelled && wrap) {
          postSignal.mutate({
            type: NORMAL_ROOM_KEY_SIGNAL,
            localMessageId: roomId,
            roomId,
            payload: { room_key_wrap: wrap },
          });
        }
      } else {
        postSignal.mutate({ type: NORMAL_ROOM_KEY_REQUEST_SIGNAL, localMessageId: roomId, roomId });
      }
    };
    void attempt();
    const timer = setInterval(() => void attempt(), 5000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [peer, roomKey, roomId, username]);

  // 로컬 프레임의 ciphertext 를 교체·영속화 후 상태에 반영(edit 수신·발신 공용).
  const replaceFrameCiphertext = useCallback(
    async (messageId: string, ciphertextBody: string, bodyNonce: string) => {
      setEdits((prev) => ({ ...prev, [messageId]: { ciphertextBody, bodyNonce } }));
      const rows = await secretMessageStore.loadRoom(roomId);
      const target = rows.find((f) => f.id === messageId);
      if (target) {
        await secretMessageStore.removeMessage(roomId, messageId);
        await secretMessageStore.append(roomId, { ...target, ciphertextBody, bodyNonce });
      }
    },
    [roomId],
  );

  // 라이브 소켓: 텍스트 ciphertext 프레임 / 서버 미디어 / 방키·edit·읽음·삭제·presence.
  useEffect(() => {
    if (!roomId) return;
    chatSocket.connect();
    const offMessage = chatSocket.onType('message', (event) => {
      const frame = event as WsMessageEvent;
      if (!wsMessageBelongsToRoom(frame, roomId)) return;
      // 텍스트: ciphertext 프레임 → decrypt-at-render 소스에 추가·영속.
      if (frame.ciphertext_body && frame.body_nonce) {
        const inboundFrame = wsFrameToSecretInbound(frame);
        if (!inboundFrame) return;
        void secretMessageStore.append(roomId, inboundFrame);
        setLiveInbound((prev) =>
          prev.some((f) => f.id === inboundFrame.id) ? prev : [...prev, inboundFrame],
        );
        queryClient.setQueryData<SecretInboundFrame[]>(['normal-e2e-persisted', roomId], (old) => {
          if (!Array.isArray(old)) return [inboundFrame];
          if (old.some((f) => f.id === inboundFrame.id)) return old;
          return [...old, inboundFrame];
        });
        return;
      }
      // 미디어(D10): 서버 경로 그대로 — 라이브 버블에 추가(평문 text 프레임은 무시).
      const media = mapWsMessageEvent(frame, username);
      if (media && media.kind === 'media') {
        setLiveMedia((prev) => upsertMessage(prev, media));
      }
    });
    const offSignal = chatSocket.onType('signal', (event) => {
      const sig = event as WsSignalEvent;
      const room = signalConversationId(sig);
      const fromPeer = !!sig.sender && sig.sender.toLowerCase() !== username.toLowerCase();
      if (room === roomId) {
        // 인밴드 방키 전달(수신자) — unwrap 해 로컬 저장 → roomKey 구독 갱신 → 재복호.
        if (sig.signal_type === NORMAL_ROOM_KEY_SIGNAL && sig.room_key_wrap && fromPeer) {
          void acceptRoomKeyWrap(roomId, sig.room_key_wrap);
        } else if (sig.signal_type === NORMAL_ROOM_KEY_REQUEST_SIGNAL && fromPeer && peer) {
          // 재요청(provisioner) — 기존 K 유지한 채 상대용으로 다시 wrap 해 재전송.
          if (isRoomKeyProvisioner(username, peer)) {
            void wrapRoomKeyForPeer(roomId, peer).then((wrap) => {
              if (wrap)
                postSignal.mutate({
                  type: NORMAL_ROOM_KEY_SIGNAL,
                  localMessageId: roomId,
                  roomId,
                  payload: { room_key_wrap: wrap },
                });
            });
          }
        } else if (
          sig.signal_type === NORMAL_EDIT_SIGNAL &&
          sig.local_message_id &&
          sig.ciphertext_body &&
          sig.body_nonce &&
          fromPeer
        ) {
          void replaceFrameCiphertext(sig.local_message_id, sig.ciphertext_body, sig.body_nonce);
        } else if (sig.signal_type === SECRET_READ_SIGNAL && sig.local_message_id && fromPeer) {
          setUnreadReaders((prev) => mergeUnreadReader(prev, sig.local_message_id!, sig.sender!));
        } else if (sig.signal_type === 'delete' && sig.local_message_id && fromPeer) {
          const msgId = sig.local_message_id;
          setRemovedIds((prev) => new Set(prev).add(msgId));
          void secretMessageStore.removeMessage(roomId, msgId);
          setLiveInbound((prev) => prev.filter((f) => f.id !== msgId));
          queryClient.setQueryData<SecretInboundFrame[]>(['normal-e2e-persisted', roomId], (old) =>
            Array.isArray(old) ? old.filter((f) => f.id !== msgId) : old,
          );
        }
      }
      // Header presence dot — 상대 신호로 활동 표시(방 스코핑·자기신호 필터는 helper).
      const next = peerActivityUpdate(sig, roomId, username);
      if (next) {
        if (sig.sender) setPeerName((prev) => prev ?? sig.sender ?? null);
        setPeerActivity(next);
      }
    });
    return () => {
      offMessage();
      offSignal();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomId, username, peer, queryClient, replaceFrameCiphertext]);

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

  // 확정된 내 프레임을 영속·상태·캐시에 반영(텍스트 발신 공통 뒤처리).
  const commitSentFrame = useCallback(
    (frame: SecretInboundFrame) => {
      void secretMessageStore.append(roomId, frame);
      setSentThisSession((prev) => new Set(prev).add(frame.id));
      setLiveInbound((prev) => (prev.some((f) => f.id === frame.id) ? prev : [...prev, frame]));
      queryClient.setQueryData<SecretInboundFrame[]>(['normal-e2e-persisted', roomId], (old) => {
        if (!Array.isArray(old)) return [frame];
        if (old.some((f) => f.id === frame.id)) return old;
        return [...old, frame];
      });
    },
    [roomId, queryClient],
  );

  const sendEncryptedText = useCallback(
    async (body: string, replyId: string | null) => {
      const kRoom = useNormalKeyStore.getState().getRoomKey(roomId);
      if (kRoom === null) {
        Alert.alert('전송 불가', '방 암호키 준비 전이에요. 잠시 후 다시 시도해 주세요.');
        return;
      }
      const { ciphertext_body, body_nonce } = encryptSecretText(body, kRoom);
      const localId = `local-${roomId}-${Date.now()}`;
      const optimistic: ChatMessage = {
        id: localId,
        senderUserId: username,
        senderLabel: nickname || username,
        body,
        ts: null,
        isMine: true,
        pending: true,
        createdAtMillis: Date.now(),
        ...(replyId ? { replyTo: { messageId: replyId, senderLabel: null, snippet: null } } : {}),
      };
      setOutgoing((prev) => upsertMessage(prev, optimistic));
      try {
        const res = await secretSend.mutateAsync({
          ciphertextBody: ciphertext_body,
          bodyNonce: body_nonce,
          localId,
          replyToMessageId: replyId && !replyId.startsWith('local-') ? Number(replyId) : undefined,
        });
        const frame = sentSecretFrame({
          localId,
          senderUserId: username,
          senderLabel: nickname || username,
          ciphertextBody: ciphertext_body,
          bodyNonce: body_nonce,
          response: res,
          ...(replyId ? { replyToMessageId: replyId } : {}),
        });
        commitSentFrame(frame);
        setOutgoing((prev) => removeMessage(prev, localId));
      } catch {
        setOutgoing((prev) => removeMessage(prev, localId));
      }
    },
    [roomId, username, nickname, secretSend, commitSentFrame],
  );

  const handleSend = useCallback(async () => {
    const body = draft.trim();
    if (!body || !roomId) return;
    const replyId = replyToId;
    setDraft('');
    setReplyToId(null);
    await sendEncryptedText(body, replyId);
  }, [draft, roomId, replyToId, sendEncryptedText]);

  // 카드(친구/연락처, #17) — magic-tag body 를 E2E 텍스트로 전송(draft/reply 불변).
  const sendBody = useCallback(
    async (body: string) => {
      if (!body || !roomId) return;
      await sendEncryptedText(body, null);
    },
    [roomId, sendEncryptedText],
  );

  // 미디어(D10): 기존 서버 업로드/REST 경로 그대로 — 암호화하지 않는다. 옵티미스틱
  // 버블은 liveMedia 에서 관리하고 서버 echo 로 reconcile.
  const sendPicked = useCallback(
    async (picked: PickedMedia, isDoc: boolean) => {
      const blocker = uploadBlocker(picked);
      if (blocker !== null) {
        Alert.alert('전송할 수 없어요', blocker);
        return;
      }
      const localId = `local-${roomId}-${Date.now()}`;
      const cache = useNormalMediaCache.getState();
      const isImage = picked.mime.startsWith('image/');
      let localBytes: Uint8Array | null = null;
      if (isImage) {
        try {
          localBytes = await readLocalFileBytes(picked.uri);
          cache.put(localId, { bytes: localBytes, mime: picked.mime, name: picked.name });
        } catch {
          // 미리보기는 best-effort.
        }
      }
      const optimistic: ChatMessage = {
        id: localId,
        senderUserId: username,
        senderLabel: nickname || username,
        body: normalMediaPreviewLabel(picked.mime),
        ts: null,
        isMine: true,
        pending: true,
        createdAtMillis: Date.now(),
        kind: 'media',
        mediaUrl: picked.uri,
        mimeType: picked.mime,
        fileSize: picked.size,
        previewStatus: isDoc ? 'pending' : undefined,
      };
      setLiveMedia((prev) => upsertMessage(prev, optimistic));
      try {
        const uploaded = await upload.mutateAsync({
          uri: picked.uri,
          name: picked.name,
          mime: picked.mime,
        });
        const res = await sendMedia.mutateAsync({
          mediaUrl: uploaded.media_url,
          mimeType: uploaded.mime_type ?? picked.mime,
          fileSize: uploaded.file_size ?? picked.size,
          thumbnailUrl: uploaded.thumbnail_url ?? undefined,
          localId,
        });
        if ('message_id' in res) {
          const server = mapMessageResponse(res, username);
          if (!isDoc && localBytes)
            cache.put(server.id, { bytes: localBytes, mime: picked.mime, name: picked.name });
          setLiveMedia((prev) => reconcileOptimistic(prev, localId, server));
        }
      } catch (error) {
        setLiveMedia((prev) => removeMessage(prev, localId));
        const detail = error instanceof Error && error.message ? `\n(${error.message})` : '';
        Alert.alert('전송 실패', `미디어를 보내지 못했습니다.${detail}`);
      }
    },
    [roomId, username, nickname, upload, sendMedia],
  );

  const attachOptions = useMemo(
    () => [
      {
        key: 'photo',
        icon: '📷',
        label: t('Photos', '사진'),
        onPress: () =>
          void (async () => {
            const p = await pickImageFromLibrary();
            if (p) await sendPicked(p, false);
          })(),
      },
      {
        key: 'video',
        icon: '🎬',
        label: t('Videos', '동영상'),
        onPress: () =>
          void (async () => {
            const p = await pickVideoFromLibrary();
            if (p) await sendPicked(p, false);
          })(),
      },
      {
        key: 'document',
        icon: '📄',
        label: t('Files', '파일'),
        onPress: () =>
          void (async () => {
            const p = await pickDocument();
            if (p) await sendPicked(p, true);
          })(),
      },
      {
        key: 'contact',
        icon: '👤',
        label: t('Contacts', '연락처'),
        onPress: () =>
          void (async () => {
            const contact = await pickContact();
            if (contact) await sendBody(buildContactCardBody(contact.name, contact.phone));
          })(),
      },
      {
        key: 'friend',
        icon: '🤝',
        label: t('Share Friend', '친구 공유'),
        onPress: () => setFriendCardOpen(true),
      },
      {
        key: 'secret-shortcut',
        icon: '🔒',
        label: t('Share Secret Chat', '비밀 채팅 공유'),
        // 보내기 전에 내가 방장인 비밀방을 확보해 카드에 싣는다 — 그래야 받는 쪽이
        // 같은 방으로 온다. 실패하면 null 이라 아무것도 보내지 않는다.
        onPress: () =>
          void buildSecretShortcutBody().then((body) => {
            if (body !== null) void sendBody(body);
          }),
      },
    ],
    [sendPicked, sendBody, buildSecretShortcutBody, t],
  );

  const handleAttach = useCallback(() => {
    if (roomId) setAttachOpen(true);
  }, [roomId]);

  // 받은 사진을 갤러리에 저장(#10) / 문서는 미리보기(#16) — 서버 미디어 경로 그대로.
  const handleOpenMedia = useCallback(
    (messageId: string) => {
      const target = messages.find((message) => message.id === messageId);
      if (!target?.mediaUrl) return;
      if (
        isDocumentMime(target.mimeType) &&
        target.previewStatus === 'ready' &&
        (target.previewPages?.length ?? 0) > 0
      ) {
        setDocPreview(target);
      } else {
        Alert.alert('미리보기 불가', '이 파일은 이 화면에서 열 수 없습니다.');
      }
    },
    [messages],
  );

  const onEditSubmit = useCallback(
    (message: ChatMessage, text: string) => {
      const kRoom = useNormalKeyStore.getState().getRoomKey(roomId);
      if (kRoom === null) return;
      const { ciphertext_body, body_nonce } = encryptSecretText(text, kRoom);
      void replaceFrameCiphertext(message.id, ciphertext_body, body_nonce);
      postSignal.mutate({
        type: NORMAL_EDIT_SIGNAL,
        localMessageId: message.id,
        roomId,
        payload: { ciphertext_body, body_nonce },
      });
    },
    [roomId, postSignal, replaceFrameCiphertext],
  );

  // 삭제 — 텍스트(E2E) 는 `delete` 시그널 + 로컬 프레임 제거(무저장), 미디어(서버) 는 REST.
  const onDeleteConfirm = useCallback(
    (message: ChatMessage) => {
      setRemovedIds((prev) => new Set(prev).add(message.id));
      if (message.kind === 'media') {
        del.mutate(message.id, {
          onError: () =>
            setRemovedIds((prev) => {
              const next = new Set(prev);
              next.delete(message.id);
              return next;
            }),
        });
        setLiveMedia((prev) => removeMessage(prev, message.id));
        return;
      }
      postSignal.mutate(
        { type: 'delete', localMessageId: message.id, roomId },
        {
          onSuccess: () => {
            void secretMessageStore.removeMessage(roomId, message.id);
            setLiveInbound((prev) => prev.filter((f) => f.id !== message.id));
            setOutgoing((prev) => removeMessage(prev, message.id));
            queryClient.setQueryData<SecretInboundFrame[]>(
              ['normal-e2e-persisted', roomId],
              (old) => (Array.isArray(old) ? old.filter((f) => f.id !== message.id) : old),
            );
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
    [del, postSignal, roomId, queryClient],
  );

  const title = messages.find((m) => !m.isMine)?.senderLabel ?? (peer || '대화');
  const targets = useMemo(
    () => forwardTargets(conversations.data ?? [], roomId, false),
    [conversations.data, roomId],
  );
  const onForward = useCallback(
    (message: ChatMessage, targetIds: string[]) => void forwardTextToRooms(message.body, targetIds),
    [],
  );

  return (
    <>
      <ChatThreadView
        title={title}
        messages={messages}
        draft={draft}
        onChangeText={setDraft}
        onSend={handleSend}
        sending={secretSend.isPending}
        loading={history.isLoading && messages.length === 0}
        onBack={() => router.back()}
        peerActivity={peerActivity}
        onAttachPress={handleAttach}
        onMediaPress={handleOpenMedia}
        onLongPress={setActionTarget}
        replyPreview={
          replyMsg ? { senderLabel: replyMsg.senderLabel, snippet: replyMsg.body } : null
        }
        onCancelReply={() => setReplyToId(null)}
        onOpenSettings={() => setSettingsOpen(true)}
        viewerNickname={nickname}
        onOpenProfile={(user) => router.push(`/friend/${user}`)}
        onOpenSecretShortcut={secretShortcut.open}
        resolveAvatarUri={resolveAvatarUri}
      />
      {docPreview ? (
        <DocumentPreviewModal message={docPreview} onClose={() => setDocPreview(null)} />
      ) : null}
      <AttachSheet
        visible={attachOpen}
        options={attachOptions}
        onClose={() => setAttachOpen(false)}
      />
      <MessageActionMenu
        key={actionTarget?.id ?? 'none'}
        target={actionTarget}
        isSecretRoom={false}
        onClose={() => setActionTarget(null)}
        onReply={(m) => setReplyToId(m.id)}
        onEditSubmit={onEditSubmit}
        onDeleteConfirm={onDeleteConfirm}
        forwardTargets={targets}
        onForward={onForward}
      />
      {friendCardOpen ? (
        <FriendSharePicker
          onClose={() => setFriendCardOpen(false)}
          // 2026-09-29 목업: 여러 명을 골라 한 번에 — 고른 순서대로 카드를 한 장씩 보낸다.
          onSend={(picked) => {
            setFriendCardOpen(false);
            void (async () => {
              for (const friend of picked) {
                await sendBody(buildFriendCardBodyFromSummary(friend));
              }
            })();
          }}
        />
      ) : null}
      {settingsOpen ? (
        <ConversationSettingsSheet
          roomId={roomId}
          isSecretRoom={false}
          onClose={() => setSettingsOpen(false)}
        />
      ) : null}
    </>
  );
}
