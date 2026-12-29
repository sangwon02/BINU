import { translate, useLanguageStore } from '@/features/i18n/language-store';
import type { MessageResponse } from '@/api/schemas/messages';
import type { WsMessageEvent } from '@/api/ws/events';
import type { ChatMediaMarker } from '@/features/media/media-envelope';

/**
 * Pure ChatRoom message logic (normal-room TEXT only), ported from the legacy
 * `ChatRoomViewModel` / `RemoteConversationsRepository` reconcile + dedupe paths.
 * Kept free of React/IO so it is unit-testable (RNTL render is unavailable here).
 *
 * Out of scope for slice-1 (follow-ups): secret-room ciphertext, media, timers,
 * reply/edit/delete, read-receipt UI.
 */

/** Live status of an optimistic large-media send, driving the bubble's progress bar. */
export interface MediaSendProgress {
  /** Which pipeline phase is running: chunk-encrypting, then uploading the blob. */
  phase: 'encrypting' | 'uploading';
  /** Progress of the current phase in [0, 1]. */
  fraction: number;
}

export interface ChatMessage {
  /** Server `message_id`, or a `local-…` id while the send is optimistic. */
  id: string;
  senderUserId: string;
  senderLabel: string;
  body: string;
  /** ISO-8601 wire timestamp, or null while optimistic (rendered as "방금 전"). */
  ts: string | null;
  isMine: boolean;
  /** True for an optimistic placeholder not yet acked by the server. */
  pending: boolean;
  /** Epoch millis used for ordering (optimistic) and tie-breaking. */
  createdAtMillis: number;
  /**
   * Secret room: true when the ciphertext could not be decrypted (key wiped by
   * the fail-closed context gate or absent) — the bubble shows a locked
   * placeholder. Undefined/false for normal-room and successfully-decrypted
   * messages.
   */
  locked?: boolean;
  /**
   * Set when the decrypted secret body is a media envelope (not text). The bubble
   * shows a preview label and taps through to the secure viewer; the plaintext
   * bytes are NEVER held here — only in the RAM cache (SecretMediaCache).
   */
  media?: ChatMediaMarker;
  /**
   * Set on an optimistic outgoing large-media bubble while it is being
   * chunk-encrypted then uploaded — the bubble renders a progress bar instead
   * of text. Cleared (the optimistic message is removed) once the send lands.
   */
  progress?: MediaSendProgress;
  /** Server message `kind` (e.g. "text"/"media"). Edit is gated to text. */
  kind?: string;
  /**
   * 일반채팅 서버 미디어(이슈 #10): 파일 스토리지 다운로드 참조 "/media/{id}". 바이트는
   * 여기 두지 않고 RAM 캐시(useNormalMediaCache)에서 비동기로 받는다. 비밀 `media` 마커와 무관.
   */
  mediaUrl?: string;
  /** 서버 미디어 MIME (이미지/파일 분기에 사용). */
  mimeType?: string;
  /** 서버 미디어 바이트 크기(파일카드 표시용). */
  fileSize?: number;
  /** 문서(HWP/Word) 미리보기 변환 상태(이슈 #16): "pending"/"ready"/"failed"/undefined(문서 아님). */
  previewStatus?: string;
  /** 문서 미리보기 페이지 이미지 media_url 목록(ready 일 때). 탭하면 페이지 이미지 뷰어. */
  previewPages?: string[];
  /** True when the server reports `edited_at` — bubble shows an "(수정됨)" mark. */
  isEdited?: boolean;
  /** True when the message was deleted (tombstone) — no actions, "삭제된 메시지". */
  deleted?: boolean;
  /**
   * 서버 read-receipt 상태: `"read"` / `"delivered"` / undefined. 내 버블에서만
   * 시각화(`읽음`/`전달됨`) — 상대 버블은 표시하지 않는다. Kotlin `receiptStatus` 파리티.
   */
  receiptStatus?: string | null;
  /**
   * Reply quote, when this message replies to another. `snippet` is the quoted
   * preview text — for SECRET rooms it is resolved by decrypt-at-render (never
   * stored), so it may be null here until the bubble renders.
   */
  replyTo?: ReplyQuote;
  /**
   * 사라지는 메시지(디스어피어링) — 이 메시지가 만료되는 epoch millis. 서버
   * `expires_at` 가 있으면 그 값, 없으면 발신측 폴백(createdAt + expireAfterSec*1000)
   * 으로 발신자도 상대 열람 전에 카운트다운을 본다. null/undefined = 타이머 없음.
   * Kotlin `ChatMessageItem.expiresAtMillis` 파리티.
   */
  expiresAtMillis?: number | null;
  /** 선택한 사라짐 시간(초) — 버블의 "⏱ N초" 표시용. null = 타이머 없음. */
  expireAfterSec?: number | null;
  /**
   * 카카오식 안읽은 인원 수 — 발신자를 제외한 방 멤버 중 아직 read 영수증이 없는
   * 사람 수. 0 이면 표시하지 않는다. null/undefined = 서버가 계산 안 한 경로
   * (비밀방·옵티미스틱 등). WS `message.read` 로 라이브 감소한다.
   */
  unreadCount?: number | null;
}

/**
 * 사라지는 메시지 per-message 타이머 프리셋(초) — 작성기에서 선택. Kotlin
 * `ChatRoomUiState.timerOptions` 의 3초/5초/10초 프리셋 파리티(직접입력/꺼짐 제외).
 */
export const DISAPPEAR_TIMER_PRESETS_SEC = [3, 5, 10] as const;

/**
 * 사라지는 메시지 만료 시각(epoch millis) 계산 — 서버 `expires_at` 우선, 없으면
 * 발신측 폴백 `createdAt + expireAfterSec*1000`. 타이머가 없으면(mode "none" 또는
 * expireAfterSec 없음) null. Kotlin `ConversationsRemoteMappers` 만료 해석 파리티.
 */
export function resolveExpiresAtMillis(params: {
  expiresAt: string | null | undefined;
  disappearMode: string | null | undefined;
  expireAfterSec: number | null | undefined;
  createdAtMillis: number;
}): number | null {
  const fromServer = parseTimestampMillis(params.expiresAt ?? null);
  if (fromServer != null) return fromServer;
  if (
    params.expireAfterSec != null &&
    params.expireAfterSec > 0 &&
    (params.disappearMode ?? 'none') !== 'none'
  ) {
    return params.createdAtMillis + params.expireAfterSec * 1000;
  }
  return null;
}

export interface ReplyQuote {
  messageId: string;
  senderLabel: string | null;
  /** Quoted preview text; null for a secret quote whose key/source is absent. */
  snippet: string | null;
}

export interface MessageMenuActions {
  canEdit: boolean;
  canDelete: boolean;
  canReply: boolean;
  canForward: boolean;
}

/**
 * Long-press action availability for a bubble. SECRET rooms NEVER expose edit
 * (the frozen `PATCH /messages/{id}` is plaintext-only, so editing a secret
 * message would leak plaintext). Edit is also text-and-mine-only; pending
 * (optimistic) and deleted messages expose nothing.
 */
export function messageMenuActions(
  message: ChatMessage,
  isSecretRoom: boolean,
): MessageMenuActions {
  const actionable = !message.pending && !message.deleted;
  const isText = !message.media && (message.kind ?? 'text') === 'text';
  return {
    canEdit: actionable && message.isMine && !isSecretRoom && isText,
    canDelete: actionable && message.isMine,
    canReply: actionable && !message.locked,
    // Forward sends the plaintext body (#17). Non-secret + text only — a secret
    // forward would need per-room re-encryption (out of scope).
    canForward: actionable && !isSecretRoom && isText && message.body.trim().length > 0,
  };
}

/**
 * 눌러서 보기(tap-to-reveal): 이 버블의 본문 텍스트를 숨겨야 하는지. 정책 ON +
 * 아직 공개 안 됨 + "평문 텍스트 버블"일 때만 숨긴다. 미디어(일반/비밀)·잠김·삭제
 * 버블은 대상이 아니다(Kotlin: v3 미디어 예외, 텍스트만 Color.Transparent 로 숨김).
 * 카드(친구/연락처) 제외는 payload 를 아는 호출부(버블)에서 AND 로 처리한다.
 */
export function shouldHideRevealText(
  message: ChatMessage,
  tapToRevealEnabled: boolean,
  revealed: boolean,
): boolean {
  if (!tapToRevealEnabled || revealed) return false;
  if (message.deleted || message.locked) return false;
  if (message.mediaUrl != null || message.media != null) return false;
  return true;
}

export interface MessageOverlays {
  /** messageId → optimistically-edited body. */
  edits: Record<string, string>;
  /** Optimistically-deleted message ids (tombstoned until the server confirms). */
  deletedIds: ReadonlySet<string>;
}

/**
 * Apply optimistic edit/delete overlays to a derived message list (normal room).
 * Delete wins over a pending edit on the same id. Pure — the thread reverts the
 * overlay on mutation error to roll back.
 */
export function applyMessageOverlays(
  messages: ChatMessage[],
  overlays: MessageOverlays,
): ChatMessage[] {
  return messages.map((m) => {
    if (overlays.deletedIds.has(m.id)) return { ...m, deleted: true, body: '' };
    const edited = overlays.edits[m.id];
    if (edited !== undefined) return { ...m, body: edited, isEdited: true };
    return m;
  });
}

/** Bubble alignment: a message is "mine" when its sender equals the current user (case-insensitive). */
export function isMine(senderUserId: string, currentUsername: string): boolean {
  if (!senderUserId || !currentUsername) return false;
  return senderUserId.toLowerCase() === currentUsername.toLowerCase();
}

export function parseTimestampMillis(ts: string | null | undefined): number | null {
  if (!ts) return null;
  const millis = Date.parse(ts);
  return Number.isNaN(millis) ? null : millis;
}

/** Is this a normal-chat server-media message (이슈 #10) — kind="media" with a download ref. */
export function isServerMediaMessage(
  kind: string | null | undefined,
  mediaUrl: string | null | undefined,
): boolean {
  return kind === 'media' && mediaUrl != null;
}

/** 문서(HWP/Word) MIME 집합(서버 DOCUMENT_MEDIA_TYPES 와 일치, 이슈 #16). */
const DOCUMENT_MIME_TYPES = new Set<string>([
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/x-hwp',
  'application/haansofthwp',
  'application/vnd.hancom.hwp',
  'application/vnd.hancom.hwpx',
]);

/** 문서(HWP/Word) 미디어인지 — 서버가 페이지 이미지로 변환·미리보기(이슈 #16). */
export function isDocumentMime(mime: string | null | undefined): boolean {
  return mime != null && DOCUMENT_MIME_TYPES.has(mime.split(';')[0].trim().toLowerCase());
}

interface PreviewDescriptor {
  status?: string;
  pages?: string[];
}

/** thumbnail_url 의 미리보기 디스크립터 JSON `{status, pages[]}` 파싱. 비-JSON/실패면 null. */
export function parsePreviewDescriptor(
  thumbnailUrl: string | null | undefined,
): PreviewDescriptor | null {
  if (!thumbnailUrl) return null;
  const raw = thumbnailUrl.trim();
  if (!raw.startsWith('{')) return null;
  try {
    const parsed = JSON.parse(raw) as PreviewDescriptor;
    return typeof parsed === 'object' && parsed !== null ? parsed : null;
  } catch {
    return null;
  }
}

/** Bubble preview label for a server-media message, by MIME. */
export function normalMediaPreviewLabel(mime: string | null | undefined): string {
  if (mime && mime.startsWith('image/')) return translate('(Photo)', '(사진)');
  if (mime && mime.startsWith('video/')) return translate('(Video)', '(동영상)');
  if (mime === 'application/pdf') return translate('(File)', '(파일)');
  if (isDocumentMime(mime)) return translate('(Document)', '(문서)');
  return translate('(Media)', '(미디어)');
}

/** Map a REST `MessageResponse` (history / send echo) to a `ChatMessage`. */
export function mapMessageResponse(message: MessageResponse, currentUsername: string): ChatMessage {
  const deleted = message.deleted_at != null;
  const serverMedia = isServerMediaMessage(message.kind, message.media_url);
  const preview =
    serverMedia && isDocumentMime(message.mime_type)
      ? parsePreviewDescriptor(message.thumbnail_url)
      : null;
  const createdAtMillis = parseTimestampMillis(message.created_at) ?? 0;
  const disappearing = (message.disappear_mode ?? 'none') !== 'none';
  return {
    id: message.message_id,
    senderUserId: message.sender_user_id,
    senderLabel: message.sender_display_name ?? message.sender_user_id,
    body: deleted
      ? ''
      : serverMedia
        ? normalMediaPreviewLabel(message.mime_type)
        : (message.text ?? message.plaintext_body ?? ''),
    ts: message.created_at,
    isMine: isMine(message.sender_user_id, currentUsername),
    pending: false,
    createdAtMillis,
    kind: message.kind,
    mediaUrl: serverMedia ? (message.media_url ?? undefined) : undefined,
    mimeType: serverMedia ? (message.mime_type ?? undefined) : undefined,
    fileSize: serverMedia ? (message.file_size ?? undefined) : undefined,
    previewStatus: preview?.status,
    previewPages: preview?.pages,
    isEdited: message.edited_at != null,
    deleted,
    receiptStatus: message.receipt_status ?? undefined,
    // Normal-room quote uses the server-provided plaintext snippet directly.
    replyTo:
      message.reply_to_message_id != null
        ? {
            messageId: message.reply_to_message_id,
            senderLabel: message.reply_to_sender ?? null,
            snippet: message.reply_to_snippet ?? null,
          }
        : undefined,
    expireAfterSec: disappearing ? (message.expire_after_sec ?? null) : null,
    expiresAtMillis: resolveExpiresAtMillis({
      expiresAt: message.expires_at,
      disappearMode: message.disappear_mode,
      expireAfterSec: message.expire_after_sec,
      createdAtMillis,
    }),
    unreadCount: message.unread_member_count ?? null,
  };
}

/** Map an inbound WS `message` frame to a `ChatMessage`, or null if it has no usable id. */
export function mapWsMessageEvent(
  event: WsMessageEvent,
  currentUsername: string,
): ChatMessage | null {
  const id = event.message_id != null ? String(event.message_id) : (event.local_id ?? null);
  if (!id) return null;
  const senderUserId = event.from ?? '';
  const serverMedia = isServerMediaMessage(event.kind, event.media_url);
  const preview =
    serverMedia && isDocumentMime(event.mime_type)
      ? parsePreviewDescriptor(event.thumbnail_url)
      : null;
  const createdAtMillis = parseTimestampMillis(event.ts) ?? 0;
  const disappearing = (event.disappear_mode ?? 'none') !== 'none';
  return {
    id,
    senderUserId,
    senderLabel: event.from_nickname ?? senderUserId,
    body: serverMedia ? normalMediaPreviewLabel(event.mime_type) : (event.text ?? ''),
    ts: event.ts ?? null,
    isMine: isMine(senderUserId, currentUsername),
    pending: false,
    createdAtMillis,
    kind: event.kind ?? undefined,
    mediaUrl: serverMedia ? (event.media_url ?? undefined) : undefined,
    mimeType: serverMedia ? (event.mime_type ?? undefined) : undefined,
    fileSize: serverMedia ? (event.file_size ?? undefined) : undefined,
    previewStatus: preview?.status,
    previewPages: preview?.pages,
    expireAfterSec: disappearing ? (event.expire_after_sec ?? null) : null,
    expiresAtMillis: resolveExpiresAtMillis({
      expiresAt: event.expires_at,
      disappearMode: event.disappear_mode,
      expireAfterSec: event.expire_after_sec,
      createdAtMillis,
    }),
  };
}

/**
 * 일반방 라이브 WS `message` 프레임을 로컬 히스토리 캐시용 REST `MessageResponse`
 * 형태로 변환한다. 캐시는 서버가 확정한 메시지만 담으므로 서버 미확정 프레임
 * (message_id/from/ts 없음 — 옵티미스틱 echo 등)은 null.
 */
export function wsMessageToResponse(
  event: WsMessageEvent,
  conversationId: string,
): MessageResponse | null {
  if (event.message_id == null || !event.from || !event.ts) return null;
  return {
    message_id: String(event.message_id),
    conversation_id: conversationId,
    kind: event.kind ?? 'text',
    sender_user_id: event.from,
    sender_display_name: event.from_nickname ?? null,
    text: event.text ?? null,
    media_url: event.media_url ?? null,
    thumbnail_url: event.thumbnail_url ?? null,
    mime_type: event.mime_type ?? null,
    file_size: event.file_size ?? null,
    view_once: false,
    requires_sender_approval: false,
    block_capture: false,
    block_download: false,
    disappear_mode: event.disappear_mode ?? 'none',
    expire_after_sec: event.expire_after_sec ?? null,
    expires_at: event.expires_at ?? null,
    reply_to_message_id: event.reply_to_message_id ?? null,
    created_at: event.ts,
  };
}

/** Does an inbound WS frame target this room? (conversation_id → room_id → room). */
export function wsMessageBelongsToRoom(event: WsMessageEvent, conversationId: string): boolean {
  const target = event.conversation_id ?? event.room_id ?? event.room ?? null;
  return target === conversationId;
}

export interface OptimisticParams {
  conversationId: string;
  body: string;
  currentUserId: string;
  currentLabel: string;
  nowMillis: number;
  /** 사라지는 메시지 시간(초). 설정 시 옵티미스틱 버블도 즉시 카운트다운을 시작한다. */
  expireAfterSec?: number | null;
}

/** Build the optimistic placeholder appended the instant the user hits send. */
export function makeOptimisticMessage(params: OptimisticParams): ChatMessage {
  const expireAfterSec =
    params.expireAfterSec != null && params.expireAfterSec > 0 ? params.expireAfterSec : null;
  return {
    id: `local-${params.conversationId}-${params.nowMillis}`,
    senderUserId: params.currentUserId,
    senderLabel: params.currentLabel,
    body: params.body,
    ts: null,
    isMine: true,
    pending: true,
    createdAtMillis: params.nowMillis,
    expireAfterSec,
    expiresAtMillis: expireAfterSec != null ? params.nowMillis + expireAfterSec * 1000 : null,
  };
}

/**
 * 만료된 사라지는 메시지를 목록에서 숨긴다(로컬 즉시 반영). `expiresAtMillis` 가
 * 지난 메시지를 제거 — pending 옵티미스틱도 폴백 카운트다운이 끝나면 사라진다.
 * Kotlin ChatRoomViewModel 의 expireState/expiresAtMillis 필터 파리티.
 */
export function dropExpiredMessages(messages: ChatMessage[], nowMillis: number): ChatMessage[] {
  return messages.filter((m) => m.expiresAtMillis == null || m.expiresAtMillis > nowMillis);
}

/**
 * 내가 보낸(서버에 존재하는) 메시지 중 이미 만료된 id — 서버 삭제 예약용. Kotlin
 * `delay(expireAfterSec*1000) → deleteMessage` 파리티(옵티미스틱/local- 는 제외).
 */
export function expiredMineServerIds(messages: ChatMessage[], nowMillis: number): string[] {
  return messages
    .filter(
      (m) =>
        m.isMine &&
        !m.pending &&
        !m.id.startsWith('local-') &&
        m.expiresAtMillis != null &&
        m.expiresAtMillis <= nowMillis,
    )
    .map((m) => m.id);
}

/** 타이머가 걸린 메시지가 하나라도 있는지 — 있을 때만 1초 틱을 돌린다. */
export function hasActiveTimers(messages: ChatMessage[]): boolean {
  return messages.some((m) => m.expiresAtMillis != null);
}

function sortKey(message: ChatMessage): number {
  const parsed = parseTimestampMillis(message.ts);
  return parsed ?? message.createdAtMillis;
}

/** Ascending by timestamp (optimistic last), tie-broken by createdAt then id. */
export function sortMessages(messages: ChatMessage[]): ChatMessage[] {
  return [...messages].sort((a, b) => {
    const byTs = sortKey(a) - sortKey(b);
    if (byTs !== 0) return byTs;
    const byCreated = a.createdAtMillis - b.createdAtMillis;
    if (byCreated !== 0) return byCreated;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

function isContentDuplicate(existing: ChatMessage, incoming: ChatMessage): boolean {
  return (
    !incoming.isMine &&
    !existing.isMine &&
    existing.senderUserId === incoming.senderUserId &&
    existing.body === incoming.body &&
    existing.ts === incoming.ts
  );
}

/**
 * Insert or update a message. Same id → replace (idempotent WS re-delivery).
 * A non-mine content duplicate (same sender+body+ts) is skipped — guards against
 * the WS echo of a message already added via REST.
 */
export function upsertMessage(messages: ChatMessage[], incoming: ChatMessage): ChatMessage[] {
  if (messages.some((m) => m.id === incoming.id)) {
    return sortMessages(messages.map((m) => (m.id === incoming.id ? incoming : m)));
  }
  if (messages.some((m) => isContentDuplicate(m, incoming))) {
    return messages;
  }
  return sortMessages([...messages, incoming]);
}

/** Replace the optimistic placeholder (by local id) with the server message. */
export function reconcileOptimistic(
  messages: ChatMessage[],
  localId: string,
  serverMessage: ChatMessage,
): ChatMessage[] {
  if (messages.some((m) => m.id === localId)) {
    return sortMessages(messages.map((m) => (m.id === localId ? serverMessage : m)));
  }
  return upsertMessage(messages, serverMessage);
}

/** Remove a message by id (optimistic rollback when a send fails). */
export function removeMessage(messages: ChatMessage[], id: string): ChatMessage[] {
  return messages.filter((m) => m.id !== id);
}

// --- 읽음/보냄 영수증(receipt) ------------------------------------------------

/**
 * receipt 상태 순위. 승격은 순위가 오를 때만 반영하고 절대 내리지 않는다(WS 재정렬·
 * 재전달에도 "읽음"이 "보냄"으로 되돌아가지 않게). Kotlin `ConversationFormat.receiptRank`
 * 파리티. 알 수 없는/없는 값은 -1.
 */
const RECEIPT_RANK: Record<string, number> = { sent: 0, delivered: 1, read: 2 };

export function receiptRank(status: string | null | undefined): number {
  return status != null ? (RECEIPT_RANK[status] ?? -1) : -1;
}

/** 더 높은 순위의 receipt 로만 승격(Kotlin `mergeReceiptStatus` 파리티). */
export function mergeReceiptStatus(
  current: string | null | undefined,
  incoming: string | null | undefined,
): string | null {
  return receiptRank(incoming) > receiptRank(current) ? (incoming ?? null) : (current ?? null);
}

/** messageId → receipt 상태. WS `message.read` 로 받은 승격을 history refetch 전까지 유지. */
export type ReceiptOverrides = Record<string, string>;

/**
 * WS `message.read` 로 받은 receipt 를 override 맵에 순위 승격 병합. 순위가 오르지
 * 않으면 같은 참조를 반환(불필요한 리렌더 방지). Kotlin `ReadReceiptOverrides` 파리티.
 */
export function mergeReceiptOverride(
  overrides: ReceiptOverrides,
  messageId: string,
  status: string,
): ReceiptOverrides {
  const merged = mergeReceiptStatus(overrides[messageId], status);
  if (merged == null || merged === overrides[messageId]) return overrides;
  return { ...overrides, [messageId]: merged };
}

/**
 * override 맵을 목록에 적용 — 내 버블의 `receiptStatus` 를 순위 승격한다(receipt 라벨은
 * 내 버블에만 노출되므로 mine 만 반영). Kotlin `applyReceiptStatusOverride` 파리티.
 */
export function applyReceiptOverrides(
  messages: ChatMessage[],
  overrides: ReceiptOverrides,
): ChatMessage[] {
  if (Object.keys(overrides).length === 0) return messages;
  return messages.map((m) => {
    if (!m.isMine) return m;
    const merged = mergeReceiptStatus(m.receiptStatus, overrides[m.id]);
    return merged === m.receiptStatus ? m : { ...m, receiptStatus: merged };
  });
}

// --- 안읽은 인원 수(unread member count) 라이브 차감 ---------------------------

/** messageId → 이 세션에서 WS `message.read` 로 목격한 read 유저 집합. */
export type UnreadReaders = Record<string, ReadonlySet<string>>;

/**
 * `message.read` 목격을 병합. 이미 기록된 (message, reader) 는 같은 참조를
 * 반환해 불필요한 리렌더를 막는다 (receipt override 와 동일 규율).
 */
export function mergeUnreadReader(
  readers: UnreadReaders,
  messageId: string,
  readerUsername: string,
): UnreadReaders {
  const existing = readers[messageId];
  if (existing?.has(readerUsername)) return readers;
  const next = new Set(existing ?? []);
  next.add(readerUsername);
  return { ...readers, [messageId]: next };
}

/**
 * 라이브 read 목격으로 각 메시지의 `unreadCount` 를 차감한다. 발신자 자신의
 * 영수증은 세지 않는다(서버 `compute_unread_member_count` 와 동일 규칙).
 * 서버 refetch 스냅샷이 이미 반영된 영수증을 다시 빼지 않도록, 호출부는 새
 * 히스토리가 도착할 때 readers 를 리셋한다.
 */
export function applyUnreadReaders(messages: ChatMessage[], readers: UnreadReaders): ChatMessage[] {
  if (Object.keys(readers).length === 0) return messages;
  return messages.map((m) => {
    if (m.unreadCount == null || m.unreadCount <= 0) return m;
    const seen = readers[m.id];
    if (!seen || seen.size === 0) return m;
    let readerCount = 0;
    for (const reader of seen) {
      if (reader.toLowerCase() !== m.senderUserId.toLowerCase()) readerCount += 1;
    }
    if (readerCount === 0) return m;
    return { ...m, unreadCount: Math.max(0, m.unreadCount - readerCount) };
  });
}

/**
 * "h:mm AM/PM" from a 24-hour clock (pure, timezone-free). 표시 언어가 한국어면
 * "오후 3:20" 처럼 오전/오후를 앞에 둔다.
 */
export function formatClockTime(hour24: number, minute: number): string {
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  const clock = `${hour12}:${minute.toString().padStart(2, '0')}`;
  if (useLanguageStore.getState().language === 'ko') {
    return `${hour24 < 12 ? '오전' : '오후'} ${clock}`;
  }
  return `${clock} ${hour24 < 12 ? 'AM' : 'PM'}`;
}

/** Bubble timestamp: "방금 전" while optimistic, a device-local clock label otherwise. */
export function formatMessageTime(ts: string | null): string {
  if (!ts) return translate('Just now', '방금 전');
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return '';
  return formatClockTime(date.getHours(), date.getMinutes());
}

/**
 * Phase 1 M9 · B2 — E2EE'd 일반 채팅 뷰 계약을 이 파일의 리치 `ChatMessage`
 * 로 얹기 위한 얇은 파라미터. `NormalMessage` 는 파이프라인 계층 (`normal-chat-model`)
 * 이 소유하지만 여기서 알아야 할 최소 필드만 duck-typed 로 받아 순환 import 를
 * 피한다 — 실제 런타임 값은 `messageId`/`senderId`/`bodyText`/`timestamp`/`status` 를
 * 갖는 아무 객체나 통과한다 (unit-test 가 로컬 fixture 로 검증할 수 있는 형태).
 *
 * 배치 컷오버(`NORMAL_E2EE_ENABLED`) 가 켜지기 전까지는 이 헬퍼가 실 dispatch
 * 경로에서 호출되지 않아 기존 평문 경로는 그대로 살아 있다 (feature-flag 전제).
 */
export interface NormalMessageLike {
  messageId: string;
  senderId: string;
  senderLabel?: string | null;
  bodyText: string;
  timestamp: number;
  status: string;
}

/**
 * 파이프라인이 내려준 `NormalMessage` 를 이 파일의 리치 `ChatMessage` 로
 * 매핑한다. 렌더-헬퍼(예: `formatMessageTime`) 재활용용 — 로직은 결정론적이라
 * 프리즘(pure) 이고, 실제 wire-up 은 dispatch 대상 컴포넌트에서 한다.
 *
 * • `pending`/`failed` 는 리치 `pending: true` 로 접어 넣어 옵티미스틱 버블 렌더
 *   규칙(회색 시간·"방금 전")을 그대로 사용한다.
 * • `read`/`delivered`/`sent` 는 receiptStatus 로 승격 — 내 발신 버블 라벨 승계.
 * • ts 는 epoch → ISO 로 변환하되, 미확정(`pending`) 은 null 로 둔다.
 */
export function chatMessageFromNormal(
  msg: NormalMessageLike,
  currentUsername: string,
): ChatMessage {
  const pendingLike = msg.status === 'pending' || msg.status === 'failed';
  const receipt =
    msg.status === 'read' || msg.status === 'delivered' || msg.status === 'sent'
      ? msg.status
      : undefined;
  const ts =
    pendingLike || !Number.isFinite(msg.timestamp) ? null : new Date(msg.timestamp).toISOString();
  return {
    id: msg.messageId,
    senderUserId: msg.senderId,
    senderLabel: msg.senderLabel ?? msg.senderId,
    body: msg.bodyText,
    ts,
    isMine: isMine(msg.senderId, currentUsername),
    pending: pendingLike,
    createdAtMillis: Number.isFinite(msg.timestamp) ? msg.timestamp : 0,
    kind: 'text',
    receiptStatus: receipt,
  };
}

/**
 * 말풍선 위에 찍을 발신자 이름.
 *
 * ⚠️ 서버가 내려 준 라벨이 **발신자 아이디 그대로**면 라벨이 없는 것으로 친다.
 *
 * 서버는 메시지를 저장할 때 `from_nickname` 을 함께 적는데 그 칼럼의 기본값이 빈
 * 문자열이라(`models.py` 의 `Field(default="")`), 값을 안 넘긴 경로로 쓰인 행은 직렬화
 * 단계에서 `from_nickname or from_user` 를 타고 **계정 아이디**가 실려 나온다
 * (`serialization.py`). 그 아이디는 `uxe99po2s1p6x` 같은 난수라 화면에 그대로 찍히면
 * 사람이 못 읽는다 — 실제로 실기기에서 상대 말풍선 위에 그 문자열이 떴다(2026-08-20 제보).
 * 같은 화면의 헤더는 대화 목록·친구 캐시에서 이름을 따로 뽑아서 멀쩡했기 때문에,
 * 증상이 **말풍선에만** 나타났다.
 *
 * 방 제목이 이미 같은 방어를 하고 있다 — `normal-chat-thread-e2ee` 의 `roomTitle` 은
 * 요약 제목이 `peerUserId` 와 같으면 그걸 버리고 친구 캐시로 내려간다. 이 함수는 그
 * 관용구를 말풍선 라벨에도 그대로 적용한다.
 *
 * ⚠️ 비교는 **대소문자를 구분한다.** 이 파일의 `isMine` 은 아이디를 `toLowerCase()` 로
 * 비교하지만 여기서 같은 규칙을 쓰면 안 된다 — 아이디가 `bob` 인 사람이 닉네임을 `Bob`
 * 으로 지으면 그건 멀쩡한 닉네임인데 폴백으로 버려진다(`normal-chat-thread.test.tsx` 가
 * 그 계약을 고정하고 있고, 실제로 이 함수의 첫 판이 그 테스트를 깼다).
 * 누수 쪽은 서버가 `from_nickname or from_user` 로 **같은 문자열을 그대로** 넣는 것이라
 * 정확 비교로 충분히 잡힌다.
 */
export function senderDisplayLabel(
  senderLabel: string | null | undefined,
  senderId: string,
  fallback: string,
): string {
  const label = (senderLabel ?? '').trim();
  if (label.length === 0) return fallback;
  if (label === senderId.trim()) return fallback;
  return label;
}
