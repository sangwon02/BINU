import type { WsMessageEvent, WsSecretGroupMessageEvent } from '@/api/ws/events';
import { listPreviewText } from '@/features/chats/list-preview-text';
import { translate } from '@/features/i18n/language-store';
import { classifyMediaMarker } from '@/features/media/media-envelope';

import type { AppSoundId } from './app-sounds';

/**
 * Pure notification decision logic for incoming chat messages. React-free and
 * free of `expo-notifications` / `expo-router` imports so the suppression rules
 * (secret / own / active room) are unit-testable without a native module or a
 * router — same split as `chats-model.ts` vs its components.
 *
 * The side-effecting half (permission, channel, post, tap, dismiss) lives in
 * `chat-notifications.ts`.
 */

/** Android channel ids — 알림음(1번 ~ 6번)마다 따로다 (2026-10-30).
 *
 *  Distinct id from legacy's `binu3_lite_v2_messages` — this is a fresh channel on a fresh
 *  package, and channel settings are immutable once created, so reusing the legacy id would
 *  inherit whatever the user had set. 채널 **소리**도 만든 뒤에는 앱이 바꿀 수 없어서, 알림음을 바꾸면
 *  그 소리의 채널을 새로 만든다(`ensureMessageChannels`). 서버(push.py `android_channel_id`)와 같은
 *  문자열이어야 한다. 알림음을 고르기 이전의 채널(기본음)은 `LEGACY_…` 다.
 *
 *  ⚠️ 일반 채팅의 `LEGACY_…` 채널은 **지우지 않는다** (2026-10-31). 옛 서버와, 새 서버라도 알림음을
 *  등록하지 않은 토큰 행(`notify_sound` NULL)은 원격 알림을 이 채널로 보낸다. 지우면 그 알림이
 *  안드로이드 기본 채널(헤드업 없음 · 사용자가 끈 설정 무시)로 떨어지고, 지우는 순간 그 채널에 떠 있던
 *  알림도 모두 사라진다. 비밀 채팅의 `LEGACY_…` 는 원격 알림이 오지 않아 설정을 옮긴 뒤 지운다. */
export function normalMessageChannelId(sound: AppSoundId): string {
  return `binu_normal_messages_${sound}`;
}
export const LEGACY_NORMAL_MESSAGE_CHANNEL_ID = 'binu_normal_messages';
export function normalMessageChannelName(): string {
  return translate('General chat messages', '일반 채팅 메시지');
}
/** 남겨 두는 예전 일반 채널의 이름 (2026-10-31) — 알림음을 고르기 전 기본음 채널이라 그렇게 적는다. */
export function legacyNormalMessageChannelName(): string {
  return translate('General chat messages (default sound)', '일반 채팅 메시지 (기본음)');
}

/** Secret rooms get their own channel so the user can mute them independently. 알림음마다 따로인
 *  것은 위 일반 채널과 같다. */
export function secretMessageChannelId(sound: AppSoundId): string {
  return `binu_secret_messages_${sound}`;
}
export const LEGACY_SECRET_MESSAGE_CHANNEL_ID = 'binu_secret_messages';
export function secretMessageChannelName(): string {
  return translate('Secret chat messages', '비밀 채팅 메시지');
}

/** Shown when a normal message carries media but no text body. */
export function mediaOnlyBody(): string {
  return translate('Sent media', '미디어를 보냈습니다');
}

/** Secret-room notification body — legacy `ChatNotificationHelper` parity.
 *  NEVER the message content: ciphertext is undecryptable here anyway, and the
 *  P0/P1 checklist forbids plaintext in notification body/extras. The arrival
 *  itself (+ sender label, which is plaintext frame metadata the server already
 *  knows) is all this reveals. */
export function secretMessageBody(): string {
  return translate('🔒 You have a new message', '🔒 새 메시지가 도착했어요');
}

function fileLabel(): string {
  return translate('File', '파일');
}

/** OS 알림에는 복호화된 미디어 봉투(JSON·키·토큰) 대신 파일명만 싣는다. */
export function notificationBodyPreview(raw: string): string {
  const marker = classifyMediaMarker(raw);
  if (marker) return marker.name.replace(/\.binu$/i, '').trim() || fileLabel();

  const preview = listPreviewText(raw).trim();
  if (!preview.startsWith('{') || !preview.includes('"token"')) return preview;
  try {
    const value: unknown = JSON.parse(preview);
    if (typeof value !== 'object' || value === null || !('token' in value)) return preview;
    const record = value as Record<string, unknown>;
    const filename = typeof record.filename === 'string' ? record.filename : record.name;
    return typeof filename === 'string'
      ? filename.replace(/\.binu$/i, '').trim() || fileLabel()
      : fileLabel();
  } catch {
    // Broken token envelopes must not leak their raw contents into an OS notification.
    return fileLabel();
  }
}

export interface ChatNotificationContent {
  conversationId: string;
  title: string;
  body: string;
  /** Routes the post to the secret channel and the tap to `/chat/[id]?secret=1`. */
  isSecret: boolean;
  /** Secret GROUP rooms also open at `/chat/[id]` — the screen branches on the
   *  `sg_` id prefix (legacy `/secret-group/[id]` route was deleted in P2-E). */
  isSecretGroup?: boolean;
  /** 보낸 사람 프사(절대 주소). 비밀방에는 넣지 않는다 — 비밀방 알림은 누가 보냈는지 그리지 않는다. */
  senderAvatarUri?: string;
  /** 단톡방 이름 — 인앱 배너의 둘째 줄. 1:1 에는 없다. */
  groupName?: string;
  /** 메시지를 보낸 시각(epoch ms). 없으면 방금 온 것으로 친다. */
  sentAt?: number;
}

/** 인앱 배너의 시각 — `1h ago` · `1시간 전`. 1분이 안 됐거나 모르면 지금 온 것이다. */
export function notificationAgeLabel(sentAt: number | undefined, now: number): string {
  const minutes = sentAt === undefined ? 0 : Math.floor((now - sentAt) / 60_000);
  if (minutes < 1) return translate('now', '방금');
  if (minutes < 60) return translate(`${minutes}m ago`, `${minutes}분 전`);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return translate(`${hours}h ago`, `${hours}시간 전`);
  const days = Math.floor(hours / 24);
  return translate(`${days}d ago`, `${days}일 전`);
}

export interface BuildChatNotificationDeps {
  /** Logged-in user's `username`; own-message echoes must not notify. */
  currentUsername: string;
  /** Conversation currently on screen, or null. Legacy `!conversationIsActive`. */
  activeConversationId: string | null;
}

/** `data` payload on the posted notification. Room id + secret flag only —
 *  never message text (P1: no plaintext in notification extras). */
export interface ChatNotificationData extends Record<string, unknown> {
  conversationId: string;
  /** Tap must route secret rooms to `/chat/[id]?secret=1` (SecretModuleGate) —
   *  the legacy `/gate/[id]` screen was retired in the Option B cutover. */
  isSecret?: boolean;
  /** Secret GROUP flag. Tap still opens `/chat/[id]` — `[conversationId].tsx`
   *  branches on the `sg_` prefix (legacy `/secret-group/[id]` deleted, P2-E). */
  isSecretGroup?: boolean;
}

/**
 * True when the frame is (or might be) a secret-room message. FAIL-CLOSED: any
 * hint of E2EE — a ciphertext envelope or a room key version — suppresses the
 * notification. A normal-room frame carries neither, so this never over-blocks
 * in practice, and if the server ever grows a new E2EE field this still errs
 * toward silence rather than leaking a preview.
 */
export function isSecretMessageFrame(frame: WsMessageEvent): boolean {
  return frame.ciphertext_body != null || frame.room_key_version != null;
}

/**
 * Build the notification for an incoming `message` frame, or null when it must
 * not notify.
 *
 * Suppression rules, in order: unknown room → own echo → room already on
 * screen → (normal only) empty body.
 *
 * SECRET rooms notify with a fixed content-free body (legacy
 * `ChatNotificationHelper` parity): the ciphertext frame is undecryptable here
 * and the P0/P1 checklist forbids plaintext in the body/extras — so the post
 * carries only "a secret message arrived" + the sender label, both of which
 * are plaintext frame metadata the server already knows.
 */
export function buildChatNotification(
  frame: WsMessageEvent,
  deps: BuildChatNotificationDeps,
): ChatNotificationContent | null {
  const conversationId = frame.conversation_id ?? frame.room_id ?? frame.room ?? null;
  if (!conversationId) return null;
  // Own echo: the server fans the frame back to the sender too.
  if (frame.from != null && frame.from === deps.currentUsername) return null;
  if (conversationId === deps.activeConversationId) return null;

  const title =
    frame.from_nickname?.trim() || frame.from?.trim() || translate('New message', '새 메시지');

  if (isSecretMessageFrame(frame)) {
    return { conversationId, title, body: secretMessageBody(), isSecret: true };
  }

  const text = notificationBodyPreview(frame.text ?? '');
  const body = text || (frame.media_url ? mediaOnlyBody() : '');
  if (!body) return null;

  return { conversationId, title, body, isSecret: false };
}

/**
 * Build the notification for an incoming `secret_group_message` frame, or null
 * when it must not notify (own echo / room on screen). Same CONTENT-FREE rule
 * as 1:1 secret rooms: the envelope is undecryptable here and P0/P1 forbids
 * plaintext in body/extras — only "arrived" + sender username (server-known
 * frame metadata) is revealed.
 */
export function buildSecretGroupChatNotification(
  frame: WsSecretGroupMessageEvent,
  deps: BuildChatNotificationDeps,
): ChatNotificationContent | null {
  const conversationId = frame.conversation_id;
  if (!conversationId) return null;
  if (frame.sender_username === deps.currentUsername) return null;
  if (conversationId === deps.activeConversationId) return null;
  return {
    conversationId,
    title: frame.sender_username?.trim() || translate('Secret group chat', '비밀 단체채팅'),
    body: secretMessageBody(),
    isSecret: true,
    isSecretGroup: true,
  };
}

/**
 * The conversation the user is looking at, derived from the router path.
 * `/chat/[conversationId]` renders ALL threads — normal, 1:1-secret, and secret
 * group (the screen branches on the `sg_` id prefix; the legacy
 * `/secret-group/[id]` route was deleted in P2-E) — so a message for the
 * on-screen room must not notify.
 * Secret provisioning now runs INSIDE `/chat/[id]` (SecretModuleGate — the
 * legacy `/gate/[conversationId]` screen is a redirect stub since the Option B
 * cutover), so a message landing while the gate provisions matches the on-screen
 * room and does not notify — fine, the user is already headed into that room.
 */
export function activeConversationIdFromPath(pathname: string): string | null {
  const match = /^\/chat\/([^/]+)\/?$/.exec(pathname);
  return match ? decodeURIComponent(match[1]) : null;
}

/** Read the conversation id back off a tapped notification's `data`, or null. */
export function conversationIdFromNotificationData(data: unknown): string | null {
  if (typeof data !== 'object' || data === null) return null;
  const id = (data as Partial<ChatNotificationData>).conversationId;
  return typeof id === 'string' && id.length > 0 ? id : null;
}

/**
 * 서버의 친구 요청 알림인가 (2026-10-23, `services/push.py::push_friend_request`). 누르면 받은
 * 요청 화면을 연다. 방 id 를 싣지 않으므로 `conversationIdFromNotificationData` 는 null 이다.
 */
export function isFriendRequestNotificationData(data: unknown): boolean {
  if (typeof data !== 'object' || data === null) return false;
  return (data as { type?: unknown }).type === 'friend_request';
}

/**
 * 콕 찌르기 알림(2026-11-11 · 서버 `services/poke.py`). `type=poke` 는 받은 콕(반응 시트),
 * `type=poke_room` 은 열린 콕 채팅(그 방). 다른 알림이면 null.
 */
export type PokeNotificationTarget =
  | { kind: 'poke'; pokeId: string }
  | { kind: 'room'; roomId: string };

export function pokeTargetFromNotificationData(data: unknown): PokeNotificationTarget | null {
  if (typeof data !== 'object' || data === null) return null;
  const d = data as { type?: unknown; pokeId?: unknown; roomId?: unknown };
  if (d.type === 'poke' && typeof d.pokeId === 'string' && d.pokeId) {
    return { kind: 'poke', pokeId: d.pokeId };
  }
  if (d.type === 'poke_room' && typeof d.roomId === 'string' && d.roomId) {
    return { kind: 'room', roomId: d.roomId };
  }
  return null;
}

/** Read the secret flag back off a tapped notification's `data` (default false). */
export function isSecretFromNotificationData(data: unknown): boolean {
  if (typeof data !== 'object' || data === null) return false;
  return (data as Partial<ChatNotificationData>).isSecret === true;
}

/** Read the secret-GROUP flag back off a tapped notification's `data` (default false). */
export function isSecretGroupFromNotificationData(data: unknown): boolean {
  if (typeof data !== 'object' || data === null) return false;
  return (data as Partial<ChatNotificationData>).isSecretGroup === true;
}
