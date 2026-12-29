import type { WsSignalEvent } from '@/api/ws/events';

import { isSecretDirectRoomId } from './secret-direct-room-id';

/**
 * WS `signal` 프레임이 **어느 대화를 가리키는가** — 두 축을 한 자리에서 해석한다.
 *
 * ## 왜 필요
 *
 * 서버는 신호를 두 축으로 릴레이한다 (`services/presence.post_signal`):
 *
 * - **room 축** (그룹) — `_queue_signal_for_room` 이 `room_id` + `conversation_id`
 *   를 실어 보낸다.
 * - **peer 축** (1:1) — P2-CD 에서 1:1 서버 방을 폐기해 실을 방 id 가 없다.
 *   `_queue_signal_for_peer` 는 대신 **`peer_user_id` 에 발신자를 담는다**.
 *   수신자 관점에서 그 값이 곧 이 대화의 id 다 (1:1 의 conversationId 는 상대
 *   username 이므로).
 *
 * 앱에는 이 해석이 **13곳에 복붙**돼 있었고 대부분이 room 축만 봤다:
 *
 * ```ts
 * const room = sig.conversation_id ?? sig.room_id ?? sig.room ?? null;
 * if (room !== conversationId) return;   // peer 축 → null → 전부 버림
 * ```
 *
 * 그래서 비밀 1:1 의 **미디어 저장 승인 요청이 작성자에게 도달하지 못했다**
 * (2026-08-06 실기기 · 상대 폰에 승인 팝업이 뜨지 않음). 같은 가드를 쓰는
 * 방 폭파 · presence · 컨텍스트 신호도 1:1 에서 함께 죽어 있었다.
 *
 * 읽음 커서(`use-read-receipts`)와 삭제/수정/리액션(`app-message-action-handler`)
 * 은 각자 peer 축을 따로 구현해 살아 있었다 — 즉 고쳐진 사본과 안 고쳐진 사본이
 * 섞여 있었다. 그 갈라짐을 없애려고 한 함수로 모은다.
 *
 * ## 규율
 *
 * room 축 프레임은 `peer_user_id` 를 싣지 않고 peer 축 프레임은 방 필드를 싣지
 * 않는다 — 두 축은 서로 배타적이라 폴백 순서가 축을 오판할 수 없다.
 *
 * 전역 신호(`module_off` · `module_heartbeat`)는 둘 다 없어 `null` 이 된다.
 * 특정 대화에 매이지 않는다는 뜻이므로 호출부가 "이 방 것인가" 를 물으면
 * 자연히 탈락한다 — 기존 동작 그대로다.
 */
export function signalConversationId(signal: WsSignalEvent): string | null {
  const room = signal.conversation_id ?? signal.room_id ?? signal.room ?? null;
  if (room !== null && room !== '') return room;
  const peer = signal.peer_user_id;
  if (typeof peer === 'string' && peer.length > 0) return peer;
  return null;
}

/**
 * `signalConversationId` + `sender` 폴백.
 *
 * peer 축 프레임에 `peer_user_id` 가 없더라도 발신자가 곧 1:1 대화 id 라는 사실은
 * 변하지 않는다. 옛 서버 빌드와 섞여 돌 때를 위한 방어로, 삭제/수정/리액션 경로가
 * 원래 쓰던 폴백이다. **전역 신호를 특정 대화로 오인시킬 수 있으므로** 대상이
 * 반드시 1:1/그룹 중 하나인 신호에만 쓴다.
 */
export function signalConversationIdWithSenderFallback(signal: WsSignalEvent): string | null {
  const resolved = signalConversationId(signal);
  if (resolved !== null) return resolved;
  const sender = signal.sender;
  if (typeof sender === 'string' && sender.length > 0) return sender;
  return null;
}

/**
 * peer 축 신호 payload 에 실을 **방 지목** — 비밀 1:1(`sd_…`) 일 때만 `{ room_id }`.
 *
 * ## 왜 (2026-10-20)
 *
 * 비밀 1:1 은 방장별로 방이 갈려 같은 상대와 방이 **둘**(H(나,상대) · H(상대,나))일 수
 * 있다. 그런데 peer 축 프레임은 라우팅 값(상대 username)만 싣고 오므로, 받는 쪽은 둘 중
 * 어느 방 일인지 모른다. 그래서 읽음 커서는 열려 있는 아무 방에 반영됐고, 삭제 · 수정은
 * 상대 username 축으로 작성자를 찾다 못 찾아 조용히 버려졌고, 리액션은 엉뚱한 키로
 * 저장됐다.
 *
 * 방 id 를 **payload 안에** 실으면 서버가 WS 이벤트 top-level 로 펴 주고
 * (`_queue_signal_for_peer` 의 `**extra_payload`), 받는 쪽 `signalConversationId` 가
 * 방 필드를 먼저 읽어 그 방을 되찾는다 — 폭파(`pending-secret-blasts`) · 나감 알림
 * (`leave-notice-signal`)이 이미 이 규율로 돈다. ⚠️ 최상위 `room_id` 로 실으면 서버가
 * 방 축으로 라우팅해 아무에게도 안 간다.
 *
 * 일반 1:1 은 싣지 않는다 — 대화 id 가 양쪽에서 서로 다르다(각자 상대 username). 내
 * 대화 id 를 실으면 받는 쪽에는 **자기 이름**이 방으로 보여 오히려 아무 방에도 안 맞는다.
 * 방 id 형식이 아닌 옛 비밀 1:1 id 도 같은 이유로 싣지 않는다 (예전 그대로).
 */
export function secretDirectRoomScope(conversationId: string): { room_id?: string } {
  return isSecretDirectRoomId(conversationId) ? { room_id: conversationId } : {};
}
