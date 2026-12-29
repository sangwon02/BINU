import { bytesToUtf8 } from '@noble/ciphers/utils.js';

import type { PendingMessageItem, SendMessageResponse } from '@/api/schemas/messages';
import type { WsMessageEvent } from '@/api/ws/events';
import { decrypt, decryptToBytes, encrypt } from '@/crypto/message-crypto';
import { wrapRoomKey } from '@/crypto/secret-room-key-crypto';
import { classifyMediaMarkerBytes, mediaPreviewLabel } from '@/features/media/media-envelope';
import type { ModuleSession } from '@/features/module/types';

import {
  isMine,
  parseTimestampMillis,
  sortMessages,
  upsertMessage,
  type ChatMessage,
} from './chat-room-model';

/**
 * Secret-room (E2EE) message logic. Encryption/decryption goes through the
 * merged, golden-vector-verified `MessageCrypto` (AES-256-GCM, ct‖tag + separate
 * Base64 nonce) — the wire format is FROZEN and is used here as-is.
 *
 * FAIL-CLOSED (HANDOFF §S15): a message decrypts only with the SENDER's room key
 * (K_sender). When that key is absent — never fetched, or wiped by the context
 * gate after the peer goes module_off — decryption is impossible and the bubble
 * shows a locked placeholder. There is no plaintext fallback: no key ⇒ locked.
 */

export const ENCRYPTED_PLACEHOLDER = '[Encrypted message]';

/** Resolves the room key for a given sender (per-sender K from the module store). */
export type KeyResolver = (senderUserId: string) => Uint8Array | null;

/** Encrypt outgoing secret text with the caller's OWN room key (K_self). */
export function encryptSecretText(
  text: string,
  kSelf: Uint8Array,
  nonce?: Uint8Array,
): { ciphertext_body: string; body_nonce: string } {
  const { ciphertextBody, bodyNonce } = encrypt(text, kSelf, nonce);
  return { ciphertext_body: ciphertextBody, body_nonce: bodyNonce };
}

export interface SecretDecryptInput {
  ciphertextBody: string | null | undefined;
  bodyNonce: string | null | undefined;
  senderUserId: string;
}

/**
 * Decrypt a secret body with the sender's key.
 *  - no ciphertext/nonce      → `{ text: null, locked: false }` (not a secret payload)
 *  - key absent OR tag fails  → `{ text: null, locked: true }`  (fail-closed)
 *  - success                  → `{ text, locked: false }`
 */
export function decryptSecretBody(
  input: SecretDecryptInput,
  resolveKey: KeyResolver,
): { text: string | null; locked: boolean } {
  if (!input.ciphertextBody || !input.bodyNonce) {
    return { text: null, locked: false };
  }
  const key = resolveKey(input.senderUserId);
  if (key === null) {
    return { text: null, locked: true };
  }
  const plain = decrypt(input.ciphertextBody, input.bodyNonce, key);
  if (plain === null) {
    return { text: null, locked: true };
  }
  return { text: plain, locked: false };
}

/**
 * Decrypt a secret body to raw BYTES with the sender's key. Same fail-closed
 * contract as {@link decryptSecretBody} (no ct/nonce → not a payload; key absent
 * or tag fails → locked) but returns bytes so the caller can distinguish a
 * BINARY media envelope (KLMD/KLM2) from UTF-8 text without a lossy string
 * round-trip. Used by the render path to classify + label media.
 */
export function decryptSecretBodyBytes(
  input: SecretDecryptInput,
  resolveKey: KeyResolver,
): { bytes: Uint8Array | null; locked: boolean } {
  if (!input.ciphertextBody || !input.bodyNonce) {
    return { bytes: null, locked: false };
  }
  const key = resolveKey(input.senderUserId);
  if (key === null) {
    return { bytes: null, locked: true };
  }
  const bytes = decryptToBytes(input.ciphertextBody, input.bodyNonce, key);
  if (bytes === null) {
    return { bytes: null, locked: true };
  }
  return { bytes, locked: false };
}

/**
 * Wrap a freshly generated room key per recipient (ECIES via the merged
 * SecretRoomKeyCrypto, wire frozen) for secret-room CREATE. The sender wrap
 * (own module key) is required; the recipient wrap is optional — omitted when
 * the peer's module public key is unavailable (self-only fallback; the peer
 * publishes theirs later).
 */
export interface SecretRoomWraps {
  wrapped_room_key_for_sender: string;
  wrapped_room_key_for_recipient?: string;
}

export function buildSecretRoomWraps(
  roomKey: Uint8Array,
  selfModulePublicKey: Uint8Array,
  peerModulePublicKey?: Uint8Array,
): SecretRoomWraps {
  const wrapped_room_key_for_sender = wrapRoomKey(roomKey, selfModulePublicKey);
  if (peerModulePublicKey === undefined) {
    return { wrapped_room_key_for_sender };
  }
  return {
    wrapped_room_key_for_sender,
    wrapped_room_key_for_recipient: wrapRoomKey(roomKey, peerModulePublicKey),
  };
}

/** One `PUT /conversations/{id}/per-sender-keys` row (server `PerSenderKeyPutPayload`). */
export interface PerSenderRow {
  sender: string;
  wrapped_for_sender: string;
  wrapped_for_recipient: string;
}

/**
 * The two per-sender-key rows a secret-room CREATOR publishes for the v3 gate
 * (server `put_per_sender_key`, Kotlin `RemoteConversationsRepository` §884).
 * The creator generates BOTH send keys — K_A (mine) and K_B (the peer's) — and
 * wraps each to BOTH modules so either side's chip can on-chip-unwrap:
 *
 *   row(me)   = K_A → { for_sender: my module, for_recipient: peer module }
 *   row(peer) = K_B → { for_sender: peer module, for_recipient: my module }
 *
 * On the gate, `get_per_sender_key(sender, viewer)` returns `for_sender` when
 * viewer==sender (own send key) else `for_recipient` (the other's send key), so
 * each device recovers K_A (self) + K_B (peer). Pure — golden-vector tested.
 */
export function buildPerSenderRows(params: {
  me: string;
  peer: string;
  kSelf: Uint8Array;
  kPeer: Uint8Array;
  myModulePublicKey: Uint8Array;
  peerModulePublicKey: Uint8Array;
}): { me: PerSenderRow; peer: PerSenderRow } {
  const { me, peer, kSelf, kPeer, myModulePublicKey, peerModulePublicKey } = params;
  return {
    me: {
      sender: me,
      wrapped_for_sender: wrapRoomKey(kSelf, myModulePublicKey),
      wrapped_for_recipient: wrapRoomKey(kSelf, peerModulePublicKey),
    },
    peer: {
      sender: peer,
      wrapped_for_sender: wrapRoomKey(kPeer, peerModulePublicKey),
      wrapped_for_recipient: wrapRoomKey(kPeer, myModulePublicKey),
    },
  };
}

export interface ContextSignalParams {
  session: ModuleSession;
  conversationId: string;
  signalType: string | null | undefined;
  sender: string | null | undefined;
  currentUser: string;
}

/**
 * Apply a WS context-gate `signal` to the module session (HANDOFF §S15).
 * A PEER's `module_off` zeroizes that peer's room key (their messages lock);
 * their `module_heartbeat` re-unwraps and restores it. Our OWN signals are
 * ignored — we must never wipe our own key. Other signal types are no-ops here.
 */
export function applyContextSignal(params: ContextSignalParams): void {
  const { session, conversationId, signalType, sender, currentUser } = params;
  if (!sender) return;
  if (sender.toLowerCase() === currentUser.toLowerCase()) return;
  if (signalType === 'module_off') {
    session.lockSenderRoomKey(conversationId, sender);
    // Legacy secret-group-store lockSenderKey · P2-E 폐기 시 함께 제거. 그룹
    // K_S 캐시는 P2-E K_author dispatcher (peer revoke broadcast) 로 대체.
  } else if (signalType === 'module_heartbeat') {
    session.refillSenderRoomKey(conversationId, sender);
    // Note: 그룹 K_S 는 heartbeat 로 자동 refill 하지 않음. peer 가 재연결하면
    // 자기 K_S 를 PUT 한 이후 우리가 다음 gate/refetch 시 다시 캐시.
  }
}

/**
 * True for the WS `signal_type`s that tear a whole secret room down, so the
 * device must purge its locally-persisted ciphertext for that room (legacy
 * `room_blast` → `purgeLocalSecretMessages`). A `delete` signal removes a SINGLE
 * message (not the room) and the module/room_* signals are gate/transient, so
 * none of those are teardowns. Callers wire this to `secretMessageStore.clearRoom`.
 */
export function isRoomTeardownSignal(signalType: string | null | undefined): boolean {
  // `room_kick_blast` 은 **대상 한 명에게만** 가는 폭파다(강퇴). 받는 쪽이 하는 일은
  // 방 폭파와 같으므로 — 그 방을 자기 기기에서 지운다 — 같은 경로를 태운다. 다른 것은
  // 보내는 쪽뿐이다: 방 전원이 아니라 peer 축으로 한 사람에게만 간다.
  // ⚠️ 권한 검증은 여기가 아니라 `isAuthorizedBlast` 다. 타입만으로 통과시키면
  // 아무나 프레임 한 장으로 남의 방을 지울 수 있다.
  return signalType === 'room_blast' || signalType === 'room_kick_blast';
}

/**
 * True for the message-scoped `delete` signal (legacy: a secret-message delete is
 * dispatched as `POST /signals {type:"delete"}` and arrives back as this signal,
 * carrying `local_message_id`). The handler removes that single frame — distinct
 * from {@link isRoomTeardownSignal} (whole-room blast). No plaintext involved.
 */
export function isMessageDeleteSignal(signalType: string | null | undefined): boolean {
  return signalType === 'delete';
}

/**
 * `POST /signals` type for a secret-chat read receipt (카카오식 "안읽은 인원 수").
 * 비밀방은 무저장(relay-only)이라 일반방의 `POST /messages/{id}/read`(chat_logs
 * 기반)를 못 쓴다 — 대신 이 신호를 `_queue_signal_for_room` 릴레이로 방 피어에게
 * 보내, 발신자가 자기 버블의 안읽음 수(1:1→1, 단체→N-1)를 라이브로 0 까지 줄인다.
 * `local_message_id` 는 열람한 메시지의 프레임 id(1:1=local_id / 단체=uuid4, 양쪽
 * 공유), `sender`(서버가 채움)는 열람자. 서버 저장 없음 — 라이브 전용.
 */
export const SECRET_READ_SIGNAL = 'secret_read';

// --- Decrypt-at-render: raw frames in state, plaintext only at render ---------

/**
 * A received secret message as kept in component state — ciphertext ONLY, never
 * plaintext. Decryption happens at render via {@link buildSecretMessages}, so a
 * key wipe (context gate) re-locks every message with zero stale plaintext.
 */
export interface SecretInboundFrame {
  id: string;
  senderUserId: string;
  senderLabel: string;
  ciphertextBody: string;
  bodyNonce: string;
  ts: string | null;
  /**
   * Id of the message this one replies to, if any. METADATA ONLY (the id, never
   * the quoted plaintext) — the quote snippet is resolved by decrypt-at-render in
   * {@link buildSecretMessages}, so no plaintext snippet ever rests in state/disk.
   */
  replyToMessageId?: string;
}

/** Extract a raw secret frame from an inbound WS `message`. Null if not a usable secret payload. */
export function wsFrameToSecretInbound(event: WsMessageEvent): SecretInboundFrame | null {
  const id = event.message_id != null ? String(event.message_id) : (event.local_id ?? null);
  if (!id || !event.ciphertext_body || !event.body_nonce) return null;
  const senderUserId = event.from ?? '';
  return {
    id,
    senderUserId,
    senderLabel: event.from_nickname ?? senderUserId,
    ciphertextBody: event.ciphertext_body,
    bodyNonce: event.body_nonce,
    ts: event.ts ?? null,
    ...(event.reply_to_message_id ? { replyToMessageId: event.reply_to_message_id } : {}),
  };
}

/**
 * Build MY OWN persisted frame from the send ack. The server keeps secret
 * messages only as an ephemeral relay (receipt has `local_id`, no message_id),
 * so the SENDER is the sole holder of their history — without appending this
 * frame to the encrypted-at-rest store, re-entering the room loses every sent
 * message (only inbound frames were persisted). Ciphertext only, never the
 * plaintext (§S15); the id stays the localId so a WS/pending echo dedupes.
 */
export function sentSecretFrame(params: {
  localId: string;
  senderUserId: string;
  senderLabel: string;
  ciphertextBody: string;
  bodyNonce: string;
  response: SendMessageResponse;
  replyToMessageId?: string;
}): SecretInboundFrame {
  const res = params.response;
  const ts = 'created_at' in res ? res.created_at : (res.ts ?? null);
  return {
    id: params.localId,
    senderUserId: params.senderUserId,
    senderLabel: params.senderLabel,
    ciphertextBody: params.ciphertextBody,
    bodyNonce: params.bodyNonce,
    ts,
    ...(params.replyToMessageId ? { replyToMessageId: params.replyToMessageId } : {}),
  };
}

/** Extract a raw secret frame from a `GET /pending` item (kind="message"). */
export function pendingToSecretInbound(item: PendingMessageItem): SecretInboundFrame | null {
  if (item.kind !== 'message') return null;
  if (!item.ciphertext_body || !item.body_nonce) return null;
  const id = item.local_id ?? null;
  if (!id) return null;
  const senderUserId = item.from ?? '';
  return {
    id,
    senderUserId,
    senderLabel: item.from_nickname ?? senderUserId,
    ciphertextBody: item.ciphertext_body,
    bodyNonce: item.body_nonce,
    ts: item.ts ?? null,
    ...(item.reply_to_message_id ? { replyToMessageId: item.reply_to_message_id } : {}),
  };
}

function inboundToChatMessage(
  frame: SecretInboundFrame,
  currentUsername: string,
  resolveKey: KeyResolver,
): ChatMessage {
  const { bytes, locked } = decryptSecretBodyBytes(
    {
      ciphertextBody: frame.ciphertextBody,
      bodyNonce: frame.bodyNonce,
      senderUserId: frame.senderUserId,
    },
    resolveKey,
  );
  // Decode-hook: a decrypted media envelope renders as a preview-label bubble that
  // taps through to the secure viewer. Classify from the decrypted BYTES so BOTH
  // the binary KLMD/KLM2 form (video) and the JSON MediaPayload form (photo) are
  // recognized; only a non-media body is treated as UTF-8 text. The plaintext
  // bytes are never held in message state — only the marker (kind/name); the
  // viewer caches the bytes.
  const media = !locked && bytes !== null ? classifyMediaMarkerBytes(bytes) : null;
  let text: string | null = null;
  if (!locked && bytes !== null && media === null) {
    try {
      text = bytesToUtf8(bytes);
    } catch {
      text = null;
    }
  }
  return {
    id: frame.id,
    senderUserId: frame.senderUserId,
    senderLabel: frame.senderLabel,
    body: locked ? ENCRYPTED_PLACEHOLDER : media ? mediaPreviewLabel(media) : (text ?? ''),
    ts: frame.ts,
    isMine: isMine(frame.senderUserId, currentUsername),
    pending: false,
    createdAtMillis: parseTimestampMillis(frame.ts) ?? 0,
    locked,
    ...(media ? { media } : {}),
    // Reply linkage placeholder — the quoted snippet/sender is resolved by the
    // decrypt-at-render pass in buildSecretMessages (never stored as plaintext).
    ...(frame.replyToMessageId
      ? { replyTo: { messageId: frame.replyToMessageId, senderLabel: null, snippet: null } }
      : {}),
  };
}

/**
 * Resolve each message's reply quote from the ALREADY-decrypted message set:
 * the snippet is the referenced message's rendered body (locked → null), so the
 * quote re-locks with the message and no plaintext snippet is ever stored. A
 * reference outside the loaded window resolves to a null snippet.
 */
function resolveReplyQuotes(messages: ChatMessage[]): ChatMessage[] {
  const byId = new Map(messages.map((m) => [m.id, m]));
  return messages.map((m) => {
    if (!m.replyTo) return m;
    const ref = byId.get(m.replyTo.messageId);
    const snippet = ref && !ref.locked ? ref.body : null;
    return {
      ...m,
      replyTo: { messageId: m.replyTo.messageId, senderLabel: ref?.senderLabel ?? null, snippet },
    };
  });
}

export interface BuildSecretMessagesParams {
  /** Raw received frames (WS + pending) — ciphertext only. */
  inbound: SecretInboundFrame[];
  /** My own sent messages (optimistic/echoed) — plaintext I authored, mine. */
  outgoing: ChatMessage[];
  currentUsername: string;
  resolveKey: KeyResolver;
}

/**
 * Build the rendered secret thread: decrypt each raw inbound frame NOW (locking
 * when keyless), merge my own outgoing messages, dedupe + sort. Call this inside
 * a render memo whose deps include the module store's key map, so a wipe/refill
 * immediately re-locks/re-reveals with no plaintext ever held in state.
 */
export function buildSecretMessages(params: BuildSecretMessagesParams): ChatMessage[] {
  let acc: ChatMessage[] = [];
  for (const frame of params.inbound) {
    acc = upsertMessage(
      acc,
      inboundToChatMessage(frame, params.currentUsername, params.resolveKey),
    );
  }
  for (const mine of params.outgoing) {
    acc = upsertMessage(acc, mine);
  }
  return resolveReplyQuotes(sortMessages(acc));
}
