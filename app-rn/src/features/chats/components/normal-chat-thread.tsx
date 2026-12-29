import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert } from 'react-native';

import { useUploadMedia } from '@/api/hooks/useMedia';
import {
  messagesKeys,
  useDeleteMessage,
  useEditMessage,
  useMarkRead,
  useMessageHistory,
  useSendMediaMessage,
  useSendMessage,
} from '@/api/hooks/useMessages';
import { useConversationPolicy } from '@/api/hooks/useSecretRoom';
import type { WsMessageEvent, WsSignalEvent } from '@/api/ws/events';
import { wsReadReceiptEventSchema } from '@/api/ws/events';
import { chatSocket } from '@/api/ws/socket-client';
import {
  pickDocument,
  pickImageFromLibrary,
  pickVideoFromLibrary,
  uploadBlocker,
  type PickedMedia,
} from '@/features/media/media-picker';
import { useT } from '@/features/i18n/language-store';
import { useAvatarResolver } from '@/features/friends/use-avatar-resolver';
import { useNormalMediaCache } from '@/features/media/normal-media-cache';
import { readLocalFileBytes } from '@/features/media/normal-media-transfer';
import { useAuthStore } from '@/store/auth-store';

import {
  applyMessageOverlays,
  applyReceiptOverrides,
  applyUnreadReaders,
  dropExpiredMessages,
  expiredMineServerIds,
  hasActiveTimers,
  mergeReceiptOverride,
  mergeUnreadReader,
  isDocumentMime,
  makeOptimisticMessage,
  mapMessageResponse,
  mapWsMessageEvent,
  normalMediaPreviewLabel,
  reconcileOptimistic,
  removeMessage,
  sortMessages,
  upsertMessage,
  wsMessageBelongsToRoom,
  wsMessageToResponse,
  type ChatMessage,
  type ReceiptOverrides,
  type UnreadReaders,
} from '../chat-room-model';
import {
  normalMessageStore,
  persistNormalHistorySnapshot,
  persistNormalMessages,
} from '../normal-message-store';
import { buildContactCardBody, buildFriendCardBodyFromSummary } from '../chat-card';
import { pickContact } from '../contact-picker';
import { normalPeer } from '../normal-e2e-model';
import { useSecretShortcut } from '../use-secret-shortcut';
import { forwardTargets, forwardTextToRooms } from '../forward';
import { extractMentionQuery, replaceMentionToken } from '../mention-util';
import { PEER_ACTIVITY, peerActivityUpdate, type PeerActivity } from '../peer-presence';
import { useGroupRoom } from '../use-group-room';
import { AttachSheet } from './attach-sheet';
import { ChatThreadView } from './chat-thread-view';
import { DisappearTimerSheet } from './disappear-timer-sheet';
import { ConversationSettingsSheet } from './conversation-settings-sheet';
import { DocumentPreviewModal } from './document-preview-modal';
import { FriendSharePicker } from './friend-share-picker';
import { MentionAutocomplete } from './mention-autocomplete';
import { MessageActionMenu } from './message-action-menu';

/**
 * Normal-room (plaintext) thread. REST history is DERIVED (useMemo); only the
 * optimistic-send + live-socket messages live in local state, reconciled against
 * the server echo. Edit/delete apply optimistic overlays rolled back on error.
 *
 * 로컬 히스토리 캐시: 서버 확정 메시지(REST 히스토리·send echo·라이브 WS)를
 * SQLCipher `normal_messages` 에 write-through 하고, REST 가 도착하기 전(재진입
 * 즉시 표시)과 실패 시(오프라인)엔 캐시를 base 로 렌더한다. 서버가 SoT — REST
 * 데이터가 있으면 항상 캐시보다 우선한다.
 */
export function NormalChatThread({ roomId }: { roomId: string }) {
  const t = useT();
  const router = useRouter();
  const username = useAuthStore((s) => s.username);
  const nickname = useAuthStore((s) => s.nickname);
  const resolveAvatarUri = useAvatarResolver();

  // Group (#17): summary / members / owner-only gate for this room. Isolated in
  // its own hook so the React Compiler analyzes that derivation independently.
  const { summary, isGroup, members, canPost, conversations } = useGroupRoom(roomId);

  // 비밀채팅 바로가기(1:1 전용) — 그룹은 상대가 특정되지 않아 비활성(peer=null).
  const secretPeer = isGroup ? null : normalPeer(summary?.participant_user_ids ?? [], username);
  const secretShortcut = useSecretShortcut(secretPeer);
  const { buildCardBody: buildSecretShortcutBody } = secretShortcut;

  // 눌러서 보기 정책 — 그룹 방만 서버 정책 API 대상. 정상 1:1 은 P2-CD 이후
  // 서버에 방이 없어 · GET /conversations/{peer}/policy · 가 · 403 (방 없음) · 이라
  // 아예 조회를 · 끄고 · 기본값 OFF · 로 · 렌더한다. (예전엔 `!isGroup` · 였는데 ·
  // 정상 1:1 · 이 · 계속 · 403 · 을 · 찍어 · 로그 소음 · + · 안 · 뜨는 · 정책 · 을 ·
  // 계속 · 시도 · 했다.)
  const policy = useConversationPolicy(roomId, isGroup);
  const tapToRevealEnabled = policy.data?.tap_to_reveal_enabled ?? false;

  const queryClient = useQueryClient();
  const history = useMessageHistory(roomId);
  const send = useSendMessage(roomId);
  const upload = useUploadMedia();
  const sendMedia = useSendMediaMessage(roomId);
  const edit = useEditMessage(roomId);
  const del = useDeleteMessage(roomId);
  const markRead = useMarkRead();

  const [liveMessages, setLiveMessages] = useState<ChatMessage[]>([]);
  // 이번 세션에서 이미 markRead 를 호출한 id — messages 참조가 바뀔 때마다 재호출되는
  // 걸 막아 서버 트래픽/노이즈를 줄인다. Mutation 은 idempotent 라 오프라인 재시도도 안전.
  const [markedReadIds] = useState<Set<string>>(() => new Set());
  const [draft, setDraft] = useState('');
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [deletedIds, setDeletedIds] = useState<ReadonlySet<string>>(new Set());
  const [actionTarget, setActionTarget] = useState<ChatMessage | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // 친구 공유 카드(#17) 대상 선택 모달.
  const [friendCardOpen, setFriendCardOpen] = useState(false);
  // 첨부 시트 (Android Alert 3버튼 제한 → 시트로 렌더).
  const [attachOpen, setAttachOpen] = useState(false);
  // 사라지는 메시지: 다음 전송에 적용할 시간(초, null=꺼짐) + 선택 시트 열림 상태.
  const [timerSeconds, setTimerSeconds] = useState<number | null>(null);
  const [timerOpen, setTimerOpen] = useState(false);
  // 1초 틱 시계 — 타이머가 걸린 메시지가 있을 때만 갱신되어 만료 메시지를 숨긴다.
  const [nowMillis, setNowMillis] = useState(() => Date.now());
  // 이미 서버 삭제를 요청한(만료된 내 메시지) id — 중복 DELETE 를 막는다.
  const expiringRef = useRef<Set<string>>(new Set());
  // 문서(HWP/Word) 미리보기 대상(이슈 #16). 문서 버블 탭 시 set, 닫으면 null.
  const [docPreview, setDocPreview] = useState<ChatMessage | null>(null);
  const [peerActivity, setPeerActivity] = useState<PeerActivity>(PEER_ACTIVITY.unknown);
  // 읽음/보냄: WS `message.read` 로 받은 상대의 열람을 내 발신 버블에 라이브 반영한다.
  // history refetch 전까지 override 맵으로 유지(순위 승격, 되돌림 없음).
  const [receiptOverrides, setReceiptOverrides] = useState<ReceiptOverrides>({});
  // 안읽은 인원 수 라이브 차감 — message.read 로 목격한 (message, reader) 집합.
  // 새 히스토리 스냅샷이 도착하면 리셋된다(서버 값과 이중 차감 방지).
  const [unreadReaders, setUnreadReaders] = useState<UnreadReaders>({});
  // 라이브 수신 메시지의 초기 안읽음 수 = 발신자를 뺀 멤버 수 (1:1 은 1). ref 로
  // 들고 있어 소켓 effect 가 멤버 수 변화에 재구독하지 않는다.
  const liveUnreadRef = useRef(1);
  useEffect(() => {
    liveUnreadRef.current = Math.max((isGroup ? members.length : 2) - 1, 1);
  }, [isGroup, members.length]);
  // Store only the reply TARGET id; the preview snippet is derived from the live
  // `messages` each render (uniform with the secret thread's no-plaintext rule).
  const [replyToId, setReplyToId] = useState<string | null>(null);

  // 로컬 히스토리 캐시 로드 — REST 도착 전/실패 시(오프라인 포함) base 폴백.
  // staleTime 0: 전역 30s 기본값이면 재진입 시 SQLite 재조회 없이 stale 스냅샷이
  // 그대로 서비스돼 방금 write-through 된 메시지가 빠질 수 있다.
  // networkMode 'always': queryFn 은 네트워크가 아니라 로컬 SQLite 만 읽는다. 전역
  // 기본값 'online' 이면 (NetInfo↔onlineManager 가 배선되는 순간) 오프라인에서 이
  // 로컬 쿼리까지 'paused' 되어 persisted.data 가 undefined → base 가 [] 로 붕괴,
  // "메시지 0개 + 스피너 없음" 빈 화면이 된다. 로컬 읽기를 온라인 게이팅에서 분리한다.
  const persisted = useQuery({
    queryKey: messagesKeys.persisted(roomId),
    queryFn: () => normalMessageStore.loadRoom(roomId),
    enabled: roomId.length > 0,
    staleTime: 0,
    networkMode: 'always',
  });

  const base = useMemo(() => {
    const source = history.data ?? persisted.data ?? [];
    return sortMessages(source.map((m) => mapMessageResponse(m, username)));
  }, [history.data, persisted.data, username]);

  // REST 히스토리 도착 시 방 캐시를 스냅샷 교체 — 서버에서 삭제된 메시지가 캐시에
  // 부활하지 않는다. 지문이 같으면(내용 무변화 refetch) 전량 재기록을 스킵.
  const persistedFingerprint = useRef<string | null>(null);
  useEffect(() => {
    if (!history.data) return;
    const fp =
      roomId +
      '|' +
      history.data
        .map(
          (m) =>
            `${m.message_id}:${m.edited_at ?? ''}:${m.deleted_at ?? ''}:${m.receipt_status ?? ''}:${m.unread_member_count ?? ''}`,
        )
        .join('|');
    if (fp === persistedFingerprint.current) return;
    persistedFingerprint.current = fp;
    // 새 서버 스냅샷 기준으로 라이브 차감을 리셋 — refetch 에 이미 반영된 read 를
    // 다시 빼는 이중 차감을 막는다.
    setUnreadReaders({});
    persistNormalHistorySnapshot(roomId, history.data);
  }, [history.data, roomId]);

  // 만료 필터 적용 전 목록 — 서버 삭제 예약(만료된 내 메시지 탐지)에 쓴다.
  const resolved = useMemo(() => {
    let merged = base;
    for (const m of liveMessages) merged = upsertMessage(merged, m);
    const withOverlays = applyMessageOverlays(merged, { edits, deletedIds });
    return applyUnreadReaders(applyReceiptOverrides(withOverlays, receiptOverrides), unreadReaders);
  }, [base, liveMessages, edits, deletedIds, receiptOverrides, unreadReaders]);

  // 사라지는 메시지: 만료된 건 즉시 숨긴다(로컬). 실제 서버 삭제는 아래 effect.
  const messages = useMemo(() => dropExpiredMessages(resolved, nowMillis), [resolved, nowMillis]);

  // 타이머가 걸린 메시지가 있을 때만 1초 틱을 돌려 만료 메시지를 사라지게 한다.
  const timersActive = useMemo(() => hasActiveTimers(resolved), [resolved]);
  useEffect(() => {
    if (!timersActive) return;
    const id = setInterval(() => setNowMillis(Date.now()), 1000);
    return () => clearInterval(id);
  }, [timersActive]);

  // 내가 보낸 메시지가 만료되면 서버에서도 삭제(Kotlin delay→deleteMessage 파리티).
  // 상대 메시지는 상대 클라이언트가 자기 것을 삭제하므로 여기선 로컬로만 숨긴다.
  useEffect(() => {
    for (const id of expiredMineServerIds(resolved, nowMillis)) {
      if (expiringRef.current.has(id)) continue;
      expiringRef.current.add(id);
      del.mutate(id);
    }
  }, [resolved, nowMillis, del]);

  // 마운트 후 peer 메시지 중 아직 읽음이 아닌 것들에 대해 markRead 를 호출한다.
  // 서버 optimistic 처럼 즉시 receiptStatus 를 바꾸지 않으니, 다음 refetch(WS/타이머)
  // 로 상대 버블의 "읽음" 이 갱신되는 흐름 (Kotlin 파리티). local- 메시지는 옵티미스틱
  // 이라 스킵.
  useEffect(() => {
    for (const m of messages) {
      if (m.isMine || m.pending || m.deleted) continue;
      if (m.id.startsWith('local-')) continue;
      if (m.receiptStatus === 'read') continue;
      if (markedReadIds.has(m.id)) continue;
      markedReadIds.add(m.id);
      markRead.mutate(m.id);
    }
  }, [messages, markRead, markedReadIds]);

  // 방을 나갈 때 대화 목록을 무효화 — 이 방에서 처리한 markRead 가 목록 배지
  // (unread_count)에 즉시 반영되게 한다.
  useEffect(() => {
    return () => {
      void queryClient.invalidateQueries({ queryKey: ['conversations'] });
    };
  }, [queryClient]);

  const replyMsg = replyToId ? messages.find((m) => m.id === replyToId) : null;

  useEffect(() => {
    if (!roomId) return;
    chatSocket.connect();
    const offMessage = chatSocket.onType('message', (event) => {
      const frame = event as WsMessageEvent;
      if (!wsMessageBelongsToRoom(frame, roomId)) return;
      const incoming = mapWsMessageEvent(frame, username);
      if (incoming) {
        // 라이브 초기 안읽음 = 발신자를 뺀 멤버 수. 이후 message.read 로 차감된다.
        setLiveMessages((prev) =>
          upsertMessage(prev, { ...incoming, unreadCount: liveUnreadRef.current }),
        );
      }
      // 서버 확정 수신 메시지는 로컬 히스토리 캐시에도 write-through. WS 프레임은
      // receipt/보호 플래그가 없는 재구성이라 insert 모드 — REST 정본을 덮지 않는다.
      const wire = wsMessageToResponse(frame, roomId);
      if (wire) persistNormalMessages(roomId, [wire], 'insert');
    });
    // Header presence dot — legacy shows the same dot in normal rooms (Figma). A
    // PEER's room_active/inactive (this room) or module_* (global) updates their
    // activity; room-scoping + own-signal filtering live in peerActivityUpdate.
    const offSignal = chatSocket.onType('signal', (event) => {
      const next = peerActivityUpdate(event as WsSignalEvent, roomId, username);
      if (next) setPeerActivity(next);
    });
    // 읽음/보냄: 상대가 내 메시지를 열람하면 서버가 `message.read` 를 브로드캐스트한다.
    // 내가 상대 메시지를 읽은 이벤트(username===나)는 내 발신 버블 승격이 아니므로 무시.
    const offRead = chatSocket.onType('message.read', (event) => {
      const parsed = wsReadReceiptEventSchema.safeParse(event);
      if (!parsed.success) return;
      const frame = parsed.data;
      const target = frame.conversation_id ?? frame.room_id ?? frame.room ?? null;
      if (target !== roomId) return;
      if (frame.message_id == null || !frame.status) return;
      const id = String(frame.message_id);
      // 안읽은 인원 수 라이브 차감 — 내 read(내가 상대 메시지를 읽음)도 그 메시지의
      // 카운트를 줄이므로 자기-이벤트 필터보다 먼저 기록한다.
      if (frame.status === 'read' && frame.username) {
        const reader = frame.username;
        setUnreadReaders((prev) => mergeUnreadReader(prev, id, reader));
      }
      if (frame.username && frame.username.toLowerCase() === username.toLowerCase()) return;
      setReceiptOverrides((prev) => mergeReceiptOverride(prev, id, frame.status as string));
    });
    return () => {
      offMessage();
      offSignal();
      offRead();
    };
  }, [roomId, username]);

  const handleSend = useCallback(async () => {
    const body = draft.trim();
    if (!body || !roomId) return;
    const reply = replyToId ? (messages.find((m) => m.id === replyToId) ?? null) : null;
    // 이번 전송에 적용할 사라짐 시간(초). 전송 후 선택은 초기화한다(Kotlin 파리티).
    const expireAfterSec = timerSeconds;
    const optimistic: ChatMessage = {
      ...makeOptimisticMessage({
        conversationId: roomId,
        body,
        currentUserId: username,
        currentLabel: nickname || username,
        nowMillis: Date.now(),
        expireAfterSec,
      }),
      ...(reply
        ? { replyTo: { messageId: reply.id, senderLabel: reply.senderLabel, snippet: reply.body } }
        : {}),
    };
    setLiveMessages((prev) => upsertMessage(prev, optimistic));
    setDraft('');
    setReplyToId(null);
    setTimerSeconds(null);
    try {
      const res = await send.mutateAsync({
        body,
        localId: optimistic.id,
        // Optimistic id (`local-…`) 를 Number 변환하면 NaN → 서버 400/reject → 옵티미스틱
        // 롤백으로 답장 버블 flicker. Kotlin `toLongOrNull()` 파리티로 로컬 id 는 건너뛴다
        // (답장 대상이 아직 서버에 없으면 replyTo 없이 전송).
        replyToMessageId: reply && !reply.id.startsWith('local-') ? Number(reply.id) : undefined,
        expireAfterSec,
      });
      if ('message_id' in res) {
        persistNormalMessages(roomId, [res]);
        const server = mapMessageResponse(res, username);
        setLiveMessages((prev) => reconcileOptimistic(prev, optimistic.id, server));
      }
    } catch {
      setLiveMessages((prev) => removeMessage(prev, optimistic.id));
    }
  }, [draft, roomId, username, nickname, send, replyToId, messages, timerSeconds]);

  // 카드(친구/연락처, #17)를 텍스트 메시지로 전송 — magic-tag body. 옵티미스틱 버블 후
  // 서버 echo 로 reconcile (draft/reply 를 안 건드리는 것 외엔 handleSend 와 동일).
  const sendBody = useCallback(
    async (body: string) => {
      if (!body || !roomId) return;
      const optimistic = makeOptimisticMessage({
        conversationId: roomId,
        body,
        currentUserId: username,
        currentLabel: nickname || username,
        nowMillis: Date.now(),
      });
      setLiveMessages((prev) => upsertMessage(prev, optimistic));
      try {
        const res = await send.mutateAsync({ body, localId: optimistic.id });
        if ('message_id' in res) {
          persistNormalMessages(roomId, [res]);
          const server = mapMessageResponse(res, username);
          setLiveMessages((prev) => reconcileOptimistic(prev, optimistic.id, server));
        }
      } catch {
        setLiveMessages((prev) => removeMessage(prev, optimistic.id));
      }
    },
    [roomId, username, nickname, send],
  );

  // 픽 → 업로드 → kind="media" 전송(이슈 #10, #16). 옵티미스틱 버블 + (이미지)송신측
  // 로컬 바이트 캐시로 즉시 미리보기, 서버 echo 로 reconcile. 문서는 서버 변환 미리보기.
  const sendPicked = useCallback(
    async (picked: PickedMedia, isDoc: boolean) => {
      // 서버 화이트리스트(2MB 이미지 / 20MB mp4) 사전 검증 — 통과 못 하면 업로드
      // 없이 바로 이유를 알려준다 (기존엔 415/413 로 말풍선만 조용히 사라졌음).
      const blocker = uploadBlocker(picked);
      if (blocker !== null) {
        Alert.alert('전송할 수 없어요', blocker);
        return;
      }
      const localId = `local-${roomId}-${Date.now()}`;
      const cache = useNormalMediaCache.getState();
      // 로컬 바이트 프리뷰는 이미지에만 (동영상 #17 은 통째로 RAM 로딩 방지 — 캐시 안 함).
      const isImage = picked.mime.startsWith('image/');
      let localBytes: Uint8Array | null = null;
      if (isImage) {
        try {
          localBytes = await readLocalFileBytes(picked.uri);
          cache.put(localId, { bytes: localBytes, mime: picked.mime, name: picked.name });
        } catch {
          // 미리보기는 best-effort — 실패해도 업로드/전송은 진행한다.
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
      setLiveMessages((prev) => upsertMessage(prev, optimistic));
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
          persistNormalMessages(roomId, [res]);
          const server = mapMessageResponse(res, username);
          if (!isDoc && localBytes)
            cache.put(server.id, { bytes: localBytes, mime: picked.mime, name: picked.name });
          setLiveMessages((prev) => reconcileOptimistic(prev, localId, server));
        }
      } catch (error) {
        // 실패를 조용히 삼키지 않는다: 말풍선 제거 + 원인 안내 (413/415 등 detail 포함).
        setLiveMessages((prev) => removeMessage(prev, localId));
        const detail = error instanceof Error && error.message ? `\n(${error.message})` : '';
        Alert.alert('전송 실패', `미디어를 보내지 못했습니다.${detail}`);
      }
    },
    [roomId, username, nickname, upload, sendMedia],
  );

  // 첨부 옵션 (AttachSheet — Android Alert 3버튼 제한 때문에 시트로 렌더).
  const attachOptions = useMemo(
    () => [
      {
        key: 'photo',
        icon: '📷',
        label: t('Photos', '사진'),
        onPress: () => {
          void (async () => {
            const picked = await pickImageFromLibrary();
            if (picked) await sendPicked(picked, false);
          })();
        },
      },
      {
        key: 'video',
        icon: '🎬',
        label: t('Videos', '동영상'),
        onPress: () => {
          void (async () => {
            const picked = await pickVideoFromLibrary();
            if (picked) await sendPicked(picked, false);
          })();
        },
      },
      {
        key: 'document',
        icon: '📄',
        label: t('Files', '파일'),
        onPress: () => {
          void (async () => {
            const picked = await pickDocument();
            if (picked) await sendPicked(picked, true);
          })();
        },
      },
      {
        key: 'contact',
        icon: '👤',
        label: t('Contacts', '연락처'),
        onPress: () => {
          void (async () => {
            const contact = await pickContact();
            if (contact) await sendBody(buildContactCardBody(contact.name, contact.phone));
          })();
        },
      },
      {
        key: 'friend',
        icon: '🤝',
        label: t('Share Friend', '친구 공유'),
        onPress: () => setFriendCardOpen(true),
      },
      // 비밀채팅 바로가기는 1:1 전용(그룹은 상대 특정 불가).
      ...(isGroup
        ? []
        : [
            {
              key: 'secret-shortcut',
              icon: '🔒',
              label: t('Share Secret Chat', '비밀 채팅 공유'),
              // 보내기 전에 내가 방장인 비밀방을 확보해 카드에 싣는다 — 그래야 받는
              // 쪽이 같은 방으로 온다. 실패하면 null 이라 아무것도 보내지 않는다.
              onPress: () =>
                void buildSecretShortcutBody().then((body) => {
                  if (body !== null) void sendBody(body);
                }),
            },
          ]),
    ],
    [sendPicked, sendBody, isGroup, buildSecretShortcutBody, t],
  );

  const handleAttach = useCallback(() => {
    if (!roomId) return;
    setAttachOpen(true);
  }, [roomId]);

  // 받은 사진을 기기 갤러리에 저장(이슈 #10): 캐시 바이트가 없으면 다운로드 후 저장.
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
      setEdits((prev) => ({ ...prev, [message.id]: text }));
      edit.mutate(
        { messageId: message.id, text },
        {
          // On error, roll the optimistic body back. On success we KEEP the overlay
          // (the invalidated refetch carries the same edited body, so it is
          // idempotent) — clearing here would flash the old body for a frame.
          onError: () =>
            setEdits((prev) => {
              const next = { ...prev };
              delete next[message.id];
              return next;
            }),
        },
      );
    },
    [edit],
  );

  const onDeleteConfirm = useCallback(
    (message: ChatMessage) => {
      setDeletedIds((prev) => new Set(prev).add(message.id));
      del.mutate(message.id, {
        onError: () =>
          setDeletedIds((prev) => {
            const next = new Set(prev);
            next.delete(message.id);
            return next;
          }),
      });
    },
    [del],
  );

  const peerTitle = messages.find((m) => !m.isMine)?.senderLabel ?? '대화';
  const title = isGroup ? summary?.title?.trim() || '단톡방' : peerTitle;
  const subtitle = isGroup ? `멤버 ${summary?.member_count ?? members.length}명` : undefined;
  // Active @mention query (group only) → member autocomplete above the composer.
  const mentionQuery = isGroup ? extractMentionQuery(draft) : null;
  // Forward (#17): non-secret targets (self excluded). Send the body to each pick.
  const targets = useMemo(
    () => forwardTargets(conversations, roomId, false),
    [conversations, roomId],
  );
  const onForward = useCallback(
    (message: ChatMessage, targetIds: string[]) => void forwardTextToRooms(message.body, targetIds),
    [],
  );

  return (
    <>
      <ChatThreadView
        title={title}
        subtitle={subtitle}
        messages={messages}
        draft={draft}
        onChangeText={setDraft}
        onSend={handleSend}
        sending={send.isPending}
        // 캐시된 히스토리가 이미 떠 있으면 REST 로딩 스피너로 가리지 않는다.
        loading={history.isLoading && messages.length === 0}
        onBack={() => router.back()}
        peerActivity={isGroup ? undefined : peerActivity}
        onAttachPress={canPost ? handleAttach : undefined}
        onTimerPress={canPost ? () => setTimerOpen(true) : undefined}
        timerSeconds={timerSeconds}
        onMediaPress={handleOpenMedia}
        onLongPress={setActionTarget}
        replyPreview={
          replyMsg ? { senderLabel: replyMsg.senderLabel, snippet: replyMsg.body } : null
        }
        onCancelReply={() => setReplyToId(null)}
        onOpenSettings={isGroup ? undefined : () => setSettingsOpen(true)}
        // 그룹 정보 라우트(`/group/[conversationId]`)는 2026-08-09 에 복원됐지만,
        // 이 레거시 평문 스레드는 `NORMAL_E2EE_ENABLED=true` 라 그룹에 대해 더는
        // 렌더되지 않는다(살아 있는 두 그룹 스레드가 진입점을 갖는다). 죽은 화면에
        // 새 라우팅을 붙이면 검증되지 않는 경로가 하나 더 생기므로, 여기서는 공지
        // 표시만 유지하고 탭 이동은 붙이지 않는다.
        composerAccessory={
          isGroup && mentionQuery !== null ? (
            <MentionAutocomplete
              members={members}
              query={mentionQuery}
              onPick={(nickname) => setDraft(replaceMentionToken(draft, nickname))}
            />
          ) : undefined
        }
        composerDisabled={isGroup && !canPost}
        composerDisabledLabel={t(
          'Only the owner and admins can send messages.',
          '방장과 관리자만 메시지를 보낼 수 있어요.',
        )}
        highlightMentions={isGroup}
        viewerNickname={nickname}
        onOpenProfile={(user) => router.push(`/friend/${user}`)}
        onOpenSecretShortcut={isGroup ? undefined : secretShortcut.open}
        resolveAvatarUri={resolveAvatarUri}
        tapToRevealEnabled={tapToRevealEnabled}
      />
      {docPreview ? (
        <DocumentPreviewModal message={docPreview} onClose={() => setDocPreview(null)} />
      ) : null}
      <AttachSheet
        visible={attachOpen}
        options={attachOptions}
        onClose={() => setAttachOpen(false)}
      />
      <DisappearTimerSheet
        visible={timerOpen}
        value={timerSeconds}
        onSelect={setTimerSeconds}
        onClose={() => setTimerOpen(false)}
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
