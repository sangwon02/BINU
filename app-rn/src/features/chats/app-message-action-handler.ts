/**
 * App-level WS signal handler for `delete` (peer 가 · 모두에게 삭제 요청) 과 ·
 * `edit` (peer 가 · 메시지 수정 · 새 · K_author 봉인 ciphertext 전송) 이벤트를 ·
 * 처리한다. `useAppBlastPurge` 와 · 나란히 · `(app)/_layout.tsx` 에서 · 마운트 ·
 * 어느 · 화면이 · 열려 있어도 · 로컬 SQLCipher DB 가 · peer 와 · consistent 하도록
 * 유지. in-room handler 는 · 방이 열린 상태에서만 · 동작하므로 · closed / background
 * 방으로 · 온 · action 도 · 여기서 · 흡수.
 *
 * ⚠️ 이 handler 는 · `useAppBlastPurge` 와 · 다르게 · **개별 메시지** 만 · 대상.
 * `room_blast` (방 전체 wipe) 는 · `useAppBlastPurge` 가 · 담당 · 스코프 · 분리.
 *
 * `edit` payload 계약 (server 는 · `POST /signals` · body.payload 를 · WS 이벤트에
 * splat top-level 로 · 얹음 · services/messaging._queue_signal_for_room):
 *   - `ciphertext_kauthor_b64` · string · K_author AES-GCM ciphertext + tag base64
 *   - `nonce_kauthor_b64`      · string · 12B TRNG nonce base64
 *
 * DAO · updateMessageBody 는 · K_author 재봉인 시맨틱 · secret store 만 · 지원 ·
 * normal store 에는 · no-op fallback (`updateMessageBody` · 미구현 DAO 는 · skip).
 *
 * ## [보안] `edit` · `delete` 는 작성자만 (2026-08-05)
 *
 * 예전엔 시그널이 **누구한테서 왔는지 보지 않고** 대상 messageId 만 믿고 로컬 본문을
 * 덮어쓰거나 지웠다. 같은 방의 다른 참가자가 `POST /signals` 에 남의 messageId 를 실어
 * 보내면 그 사람의 메시지를 영구 파괴할 수 있었다 — 비밀방은 서버에 원본이 없어(무저장
 * relay) 되돌릴 방법도 없다. `edit` 은 더 나쁘다: 임의의 ciphertext 로 갈아치우면 그
 * 방의 K_author 로는 복호가 아예 안 돼 🔒 로 굳는다.
 *
 * 그래서 두 signal 은 **시그널 발신자 == 대상 메시지 작성자** 일 때만 반영한다.
 * `sender` 는 서버가 인증된 호출자로 직접 박는 값이라(services/messaging.py 의
 * `_queue_signal_for_room` · 라이브 push · `/pending` 재생 양쪽 모두) 본문과 달리
 * 클라이언트가 위조할 수 없다.
 *
 * 왜 `disappear` 는 같이 막지 않았나: 그건 "N 초 뒤 네 화면에서도 지워라" 는 발신자
 * 자기 메시지 한정 규약이고, 지울 저장소가 방 종류에 따라 normal/secret 로 갈려서
 * 작성자 조회 축이 이 파일 하나로 안 잡힌다. 파괴 범위가 로컬 1건이라 `delete` 와
 * 같은 규율을 나중에 적용해야 하지만, 이번 변경에서 3초펑 경로를 흔들지 않으려고
 * 범위 밖으로 뒀다.
 */

import { useEffect } from 'react';

import type { WsSignalEvent } from '@/api/ws/events';
import { chatSocket } from '@/api/ws/socket-client';
import { useAuthStore } from '@/store/auth-store';
import { fromBase64 } from '@/crypto/encoding';

import {
  deleteDisappearedMessage,
  forgetDisappearDeadline,
  parseDisappearIsSecret,
  parseDisappearSeconds,
  rememberReceivedDisappear,
} from './disappearing-messages';
import { isGroupConversationId } from '@/crypto/group/group-identity';

import { deleteEditRows } from './edit-row-cascade';
import { useNormalSignalMessageStore } from './normal-signal-message-store-instance';
import { useNormalGroupStore } from './normal-group-store-instance';
import { useSecretGroupMessageStore } from './secret-group-message-store-instance';
import { useSecretSignalMessageStore } from './secret-signal-message-store-instance';
import { useMessageReactionsStore } from './message-reactions-store';
import { isReactionEmoji, type ReactionEmoji } from './reactions';
import { REACTION_SIGNAL_TYPE } from './use-message-reactions';
import { applyPeerModuleGate } from './module-gate-peer-apply';
import { MODULE_GATE_SIGNAL_TYPE } from './module-gate-peer';
import { signalConversationIdWithSenderFallback } from './signal-axis';

/**
 * 대화 id 추출. 삭제/수정/사라짐/리액션은 대상이 반드시 1:1 이나 그룹 중 하나라
 * `sender` 폴백까지 쓰는 쪽(`signal-axis`)을 고른다.
 *
 * 이 해석이 원래 여기에만 있었다 — 다른 11곳은 방 축만 보고 있어서 비밀 1:1 의
 * 저장 승인 · 폭파 · presence 가 조용히 죽어 있었다 (2026-08-06 실기기).
 *
 * 비밀 1:1 발신측은 방 id 를 payload 로 싣는다 (2026-10-20 · `secretDirectRoomScope`).
 * 서버가 그걸 top-level `room_id` 로 펴 주므로 여기서는 `sd_` 방이 나온다. 방 id 를
 * 안 싣는 옛 빌드의 프레임은 예전처럼 상대 username 으로 떨어진다.
 */
const targetConversationId = signalConversationIdWithSenderFallback;

function devWarn(...args: unknown[]): void {
  if (typeof __DEV__ !== 'undefined' && __DEV__) {
    console.warn(...args);
  }
}

/**
 * 시그널 발신자와 대상 메시지 작성자가 같은 사람인가.
 *
 * 대소문자를 무시한다 — username 은 정규화 전/후가 경로마다 섞여 들어와서(같은 파일의
 * 저장 요청 배너도 `toLowerCase()` 로 비교한다), 대소문자만 다른 자기 시그널을 남의
 * 것으로 오판하면 **정상 수정/삭제가 통째로 안 먹는** 회귀가 된다.
 */
function sameActor(sender: unknown, author: string | null): boolean {
  if (typeof sender !== 'string' || author === null) return false;
  if (sender.length === 0 || author.length === 0) return false;
  return sender.toLowerCase() === author.toLowerCase();
}

/**
 * 대상 메시지의 작성자 조회.
 *
 * 이 handler 의 존재 이유가 **닫힌 방** 으로 온 action 흡수라, 화면에 없는 방은 store
 * Map 이 비어 있다. 그때는 DB 에서 한 번 hydrate 해서 확인한다 — 안 그러면 닫힌 방으로
 * 온 정상 수정까지 전부 떨어진다.
 *
 * 저장소는 `deleteEverywhere` 와 같은 라우팅이다 — 방 종류(id 접두)로 그룹/1:1 을
 * 가르고, 그 안에서는 정상/비밀 **둘 다** 본다. 비밀 1:1 저장소 하나만 보면 다른 세
 * 방 종류의 정상 수정/삭제가 전부 "작성자 확인 불가" 로 떨어진다 — 검증 게이트가
 * 그대로 기능 회귀가 된다.
 *
 * 그래도 못 찾으면 null. 로컬에 그 메시지가 없다는 뜻이라 지우거나 고칠 대상 자체가
 * 없고, 반영을 건너뛰어도 잃는 것이 없다. DB 조회가 실패해도(미바인딩 · DB 오류)
 * null — 검증하지 못한 파괴적 동작을 통과시키는 쪽이 훨씬 비싸다.
 */
async function messageAuthorOf(roomId: string, messageId: string): Promise<string | null> {
  if (isGroupConversationId(roomId)) {
    const groupStores = [useNormalGroupStore, useSecretGroupMessageStore] as const;
    for (const store of groupStores) {
      const inMemory = store
        .getState()
        .messagesByGroup.get(roomId)
        ?.find((m) => m.messageId === messageId);
      if (inMemory !== undefined) return inMemory.senderId;
    }
    for (const store of groupStores) {
      try {
        const rows = await store.getState().loadGroup(roomId);
        const found = rows.find((m) => m.messageId === messageId);
        if (found !== undefined) return found.senderId;
        // 쪽 단위 store(비밀 단톡)는 최근 쪽만 읽는다 — 더 오래된 메시지는 저장소에서 직접 찾는다.
        // 화면 배열에는 올리지 않는다(올리면 방을 열 때 방 전체를 다시 그린다).
        if (store.getState().olderByGroup.get(roomId) === true) {
          const all = (await store.getState().dao?.loadByGroup(roomId)) ?? [];
          const older = all.find((m) => m.messageId === messageId);
          if (older !== undefined) return older.senderId;
        }
      } catch (err) {
        devWarn('[app-msg-handler] group author lookup failed', err);
      }
    }
    return null;
  }
  const signalStores = [useNormalSignalMessageStore, useSecretSignalMessageStore] as const;
  for (const store of signalStores) {
    const inMemory = store
      .getState()
      .messagesByConversation.get(roomId)
      ?.find((m) => m.messageId === messageId);
    if (inMemory !== undefined) return inMemory.senderId;
  }
  for (const store of signalStores) {
    try {
      const rows = await store.getState().loadConversation(roomId);
      const found = rows.find((m) => m.messageId === messageId);
      if (found !== undefined) return found.senderId;
      // 쪽 단위 store(비밀 1:1)는 최근 쪽만 읽는다 — 더 오래된 메시지는 저장소에서 직접 찾는다.
      if (store.getState().olderByConversation.get(roomId) === true) {
        const all = (await store.getState().dao?.loadByConversation(roomId)) ?? [];
        const older = all.find((m) => m.messageId === messageId);
        if (older !== undefined) return older.senderId;
      }
    } catch (err) {
      devWarn('[app-msg-handler] author lookup failed · dropping action', err);
    }
  }
  return null;
}

/**
 * 상대가 그 방의 '모듈 없으면 가리기' 를 켜거나 껐다 (2026-11-03) — 그 시각 이전의 상대 글을 다시 저장한다.
 * 보낸 사람(`sender`)은 서버가 토큰으로 정한 값이라, 남의 글을 가리게 만들 수는 없다(그 사람 글에만 적용).
 * 메시지 내용은 없고 켜짐/꺼짐 · 시각만 싣는다. 옛 앱은 이 신호를 모른 채 넘긴다.
 */
async function handleModuleGateSignal(signal: WsSignalEvent): Promise<void> {
  const sender = signal.sender;
  if (typeof sender !== 'string' || sender.length === 0) return;
  if (sender.toLowerCase() === useAuthStore.getState().username.toLowerCase()) return;
  const payload = signal as unknown as { gate_on?: unknown; gate_at?: unknown };
  if (typeof payload.gate_on !== 'boolean' || typeof payload.gate_at !== 'number') return;
  const room = targetConversationId(signal);
  if (room === null || room === undefined || room === '') return;
  await applyPeerModuleGate(room, sender, payload.gate_on, payload.gate_at).catch(
    (err: unknown) => {
      devWarn('[app-module-gate] apply failed', err);
    },
  );
}

/**
 * `signal` WS 프레임 하나를 처리한다.
 *
 * hook 밖으로 뺀 이유: 작성자 검증은 회귀가 곧 보안 사고라 렌더 없이 직접 호출해
 * 검증할 수 있어야 한다. hook 은 이 함수를 소켓에 매다는 일만 한다.
 */
export async function handleMessageActionSignal(signal: WsSignalEvent): Promise<void> {
  const signalType = signal.signal_type;
  devWarn(
    `[app-msg-handler] signal received · type=${signalType} · room=${signal.conversation_id ?? signal.room_id ?? signal.room ?? 'n/a'} · msgId=${signal.local_message_id ?? 'n/a'}`,
  );
  if (signalType === MODULE_GATE_SIGNAL_TYPE) {
    await handleModuleGateSignal(signal);
    return;
  }
  if (
    signalType !== 'delete' &&
    signalType !== 'edit' &&
    signalType !== 'disappear' &&
    signalType !== REACTION_SIGNAL_TYPE
  )
    return;

  const roomId = targetConversationId(signal);
  const messageId = signal.local_message_id;
  if (roomId === null || roomId === undefined) return;
  if (messageId === null || messageId === undefined) return;

  if (signalType === REACTION_SIGNAL_TYPE) {
    const sender = signal.sender;
    if (typeof sender !== 'string' || sender.length === 0) return;
    const payload = signal as unknown as { emoji?: unknown };
    const raw = payload.emoji;
    let emoji: ReactionEmoji | null;
    if (raw === null) emoji = null;
    else if (isReactionEmoji(raw)) emoji = raw;
    else return;
    // 리액션은 파괴적이지 않다(누가 눌렀는지가 곧 key 라 남의 것을 덮어쓸 수 없다) —
    // 아래 작성자 검증 대상이 아니다.
    await useMessageReactionsStore
      .getState()
      .setRemoteReaction(roomId, messageId, sender, emoji)
      .catch((err: unknown) => {
        devWarn('[app-msg-reaction] failed', err);
      });
    return;
  }

  if (signalType === 'disappear') {
    // Companion · 사라지는 · 메시지 · 시그널 · payload.seconds · N 초 · 후 · 로컬 삭제.
    // Sender · 자기 · 이미 · schedule · 별도 · peer · 는 · 여기서 · 받은 시점 · 기준 ·
    // schedule. 두 · timer · 독립 · setTimeout · JS · runtime · 앱 · 재시작 시 · 리셋
    // · V1 · 한계 (Timer · persistence · Phase 2 · 추후).
    //
    // ⚠️ 지울 저장소는 방 종류에 따라 다르다. 예전엔 **비밀 저장소만** 지워서, 일반
    // 채팅에 사라지는 메시지를 걸면 시그널은 오는데 아무것도 안 지워졌다.
    const payload = signal as unknown as { seconds?: unknown; is_secret?: unknown };
    const seconds = parseDisappearSeconds(payload);
    if (seconds === 0) return;
    const isSecret = parseDisappearIsSecret(payload);
    // 보낸 사람 = 그 메시지 작성자(사라지는 메시지는 자기 메시지에만 건다). 일반방은 작성자가 그
    // 메시지를 고친 수정본 줄도 함께 지운다 (2026-10-31 · `edit-row-cascade.ts`).
    const disappearAuthor = typeof signal.sender === 'string' ? signal.sender : undefined;
    // 받은 쪽은 사라질 시각을 장부(`rememberDisappearDeadline`)에 적지 않는다 (2026-10-31) — 이
    // 신호는 작성자를 확인하지 않아(파일 상단 [보안]), 남이 내 메시지 id 로 보낸 신호가 내가 그
    // 메시지를 고칠 때 수정본에 타이머를 걸게 만들 수 있었다. 장부는 내가 보낸 메시지에만 쓴다
    // (수정은 내 메시지만 한다 · `useDisappearOnSend`). 라임이 제보에서 빼는 표시는 따로 남긴다
    // (2026-11-06) — 남이 보낸 신호여도 글 하나가 제보에서 빠질 뿐이다.
    rememberReceivedDisappear(messageId);
    setTimeout(() => {
      deleteDisappearedMessage(roomId, messageId, isSecret, undefined, disappearAuthor);
    }, seconds * 1000);
    return;
  }

  // ── 여기부터 `delete` · `edit` — 되돌릴 수 없는 두 동작. ────────────────────
  // 작성자 본인이 보낸 시그널만 반영한다(파일 상단 [보안] 절 참고).
  const author = await messageAuthorOf(roomId, messageId);
  if (!sameActor(signal.sender, author)) {
    devWarn(
      `[app-msg-handler] ${signalType} · 작성자 불일치 · 무시 · sender=${String(signal.sender)} author=${String(author)} msgId=${messageId}`,
    );
    return;
  }

  if (signalType === 'delete') {
    forgetDisappearDeadline(messageId);
    await deleteEverywhere(roomId, messageId, author);
    return;
  }

  // signalType === 'edit'
  // passthrough 스키마 · 커스텀 필드는 · 런타임 접근 · unknown 캐스팅.
  const payload = signal as unknown as {
    ciphertext_kauthor_b64?: unknown;
    nonce_kauthor_b64?: unknown;
  };
  const ctxtB64 = payload.ciphertext_kauthor_b64;
  const nonceB64 = payload.nonce_kauthor_b64;
  if (typeof ctxtB64 !== 'string' || typeof nonceB64 !== 'string') {
    devWarn('[app-msg-edit] missing ciphertext/nonce · dropping', signal);
    return;
  }
  let ciphertext: Uint8Array;
  let nonce: Uint8Array;
  try {
    ciphertext = fromBase64(ctxtB64);
    nonce = fromBase64(nonceB64);
  } catch (err) {
    devWarn('[app-msg-edit] base64 decode failed', err);
    return;
  }
  await editEverywhere(roomId, messageId, ciphertext, nonce);
}

/**
 * 앱 부팅 · 인증 · 후 · 마운트. handler 는 · `signal` 타입 · WS 프레임을 · 필터링
 * 해서 · `delete` · `edit` 두 · signal_type 만 · 처리. 나머지는 · silent skip.
 */
export function useAppMessageActionHandler(): void {
  useEffect(() => {
    const off = chatSocket.onType('signal', (event) => {
      void handleMessageActionSignal(event as WsSignalEvent);
    });
    return off;
  }, []);
}

/**
 * '모두에게 삭제' 신호를 받아 **그 방이 어느 저장소를 쓰든** 지운다.
 *
 * 예전에는 비밀 1:1 저장소 하나만 지웠다. 그래서 일반 1:1·일반 그룹·비밀 그룹에서는
 * 신호가 도착해도 아무 일이 안 일어났다 (2026-08-06 실기기 · 일반 그룹 삭제가 내
 * 화면에만 반영). 방 종류는 **id 접두가 정본**이다 — 서버가 주는 type 은 비밀
 * 그룹도 'group' 이라 못 믿는다 [[sg-prefix-is-truth]].
 *
 * 네 저장소를 모두 시도하는 이유: 이 신호만으로는 정상/비밀을 구분할 수 없다
 * (그 정보는 방 종류지 신호에 없다). 없는 행 삭제는 idempotent no-op 이라 헛치는
 * 비용이 실패보다 싸다 — 반대로 한 곳만 고르려다 틀리면 조용히 안 지워진다.
 */
async function deleteEverywhere(
  roomId: string,
  messageId: string,
  author: string | null,
): Promise<void> {
  const stores = isGroupConversationId(roomId)
    ? [useNormalGroupStore, useSecretGroupMessageStore]
    : [useNormalSignalMessageStore, useSecretSignalMessageStore];
  for (const store of stores) {
    try {
      await store.getState().deleteMessage(roomId, messageId);
    } catch (err) {
      devWarn('[app-msg-delete] failed', err);
    }
  }
  // 일반방 — 작성자가 그 메시지를 고친 수정본 줄도 지운다 (2026-10-31 · `edit-row-cascade.ts`).
  // 고치기 전 · 고친 글이 수정본 줄에 그대로 남아 채팅 검색에 걸렸다. 작성자는 위에서 신호 발신자와
  // 같다고 확인한 사람이다 — 남의 댓글 · 다른 사람의 줄은 건드리지 않는다. 보낸 쪽이 새 앱이면 수정본
  // 줄마다 삭제 신호도 따로 오지만(옛 앱용), 이미 지운 뒤라 작성자를 못 찾아 그냥 넘어간다.
  if (author !== null) await deleteEditRows(roomId, messageId, author);
}

/**
 * '수정' 신호를 받아 **그 방이 쓰는 저장소**의 봉인 body 를 갈아끼운다.
 *
 * 삭제와 같은 구멍이 있었다 — 비밀 1:1 저장소 하나만 알아서, 비밀 그룹에서
 * 수정하면 신호는 도착하는데 (로그에 `signal received · type=edit · room=sg_...`)
 * 상대 화면이 그대로였다 (2026-08-07 실기기).
 *
 * 수정은 K_author 재봉인이라 **비밀 방만** 지원한다. 일반 방 DAO 에는
 * `updateMessageBody` 가 없고, 그쪽 store 는 명시적으로 throw 하므로 아예 시도하지
 * 않는다 — 일반 방에서 이 신호가 오는 것 자체가 프로토콜 위반이다.
 */
async function editEverywhere(
  roomId: string,
  messageId: string,
  ciphertext: Uint8Array,
  nonce: Uint8Array,
): Promise<void> {
  const store = isGroupConversationId(roomId)
    ? useSecretGroupMessageStore
    : useSecretSignalMessageStore;
  try {
    await store.getState().updateMessageBody(roomId, messageId, ciphertext, nonce);
  } catch (err) {
    devWarn('[app-msg-edit] failed', err);
  }
}
