/**
 * 방 재실 게이트 — **"내 메시지 잠금" 을 켠 방**에서 방을 나가면 자석을 뗀 것처럼.
 *
 * ## 규칙
 *
 * 기본은 그대로다. 모듈을 붙이면 상대는 내 글을 읽는다.
 *
 * 잠금을 켠 방에서만 조건이 하나 더 붙는다 — **내가 그 방에 들어가 있어야 한다.**
 * 방을 나가 대화목록이나 다른 방으로 가면 그 방 상대 화면에서 내 메시지가 잠긴다.
 * 잠그지 않은 방은 이 파일이 아무것도 하지 않는다.
 *
 * 서버는 같은 규칙으로 **새 요청**을 막는다 (`_author_present` · `active_rooms`).
 * 여기서 보내는 신호는 **이미 상대 RAM 에 들어간 사본**을 지금 버리게 하는 몫이다.
 * 둘 다 있어야 잠금이 실제로 잠금이 된다.
 *
 * ## 축 — `room_active` 와 K_author 는 같은 축이어야 한다 (이제 둘 다 방 id)
 *
 * `active_rooms` 에 담기는 값은 채팅 화면이 `room_active` 로 보내는 **대화 id**
 * 이고 (`chats/use-room-presence`), 서버 게이트는 그것을 K_author 요청이 실은
 * 축과 비교한다. 두 축이 어긋나면 **잠금을 켠 방이 에러 없이 영구 차단된다** —
 * 서버는 "작성자가 그 방에 없다" 고만 답하고, 사용자에게는 그냥 안 열리는 대화로
 * 보인다. 그래서 K_author 축 이름을 {@link ConversationId} 로 통일했고, 서버
 * 게이트도 요청이 실어 온 대화 id 로 비교하도록 맞췄다 (`kauthor.py`
 * `_author_present`). 지금 값이 우연히 맞는 것은 대화 id == 상대 이름이기
 * 때문이지, 축이 같아서가 아니었다.
 *
 * ## 새 프로토콜을 만들지 않았다
 *
 * 이미 있는 `author_offline` / `author_online` 에 **누구에게** 를 붙였을 뿐이다.
 * 서버는 예전부터 peer 마다 하나씩 push 하고 있었고, 받는 쪽은 `reason` 이
 * `copresence` 면 그 관계만 놓고 나머지 대화는 유지하도록 이미 배선돼 있었다
 * (`handleInboundRevoke`). 없던 것은 "방을 나갔다" 를 알리는 발신 한 줄뿐이었다.
 *
 * ## 비밀 그룹은 다른 축을 쓴다
 *
 * 1:1 K_author 는 대화 축({@link ConversationId})이지만, 비밀 그룹의 K_author 는
 * 그룹 축 relay 다. 그래서 그룹은 `group_kauthor_revoked` relay 로 같은 일을 한다.
 * 복귀는 경로가 둘이다:
 *   - **방 재진입(마운트)** — 그룹 화면이 마운트마다 wrap 을 다시 relay 한다
 *     (`useSecretGroupKAuthorHydration`). 재진입이 곧 복구다.
 *   - **앱 백그라운드→포그라운드** — 리마운트가 아니라 hydration 이 다시 돌지
 *     않는다 (deps 불변). leave 에서 나간 회수를 여기서 직접 되돌린다
 *     (`enterRoomPresence` 의 `restoreGroupWrap`). 그룹 축은 서버가 relay 만
 *     하고 저장하지 않아 회수당한 상대가 스스로 재획득할 길이 없다 — 복구는
 *     언제나 작성자인 내가 다시 보내야 한다 (1:1 의 `sendAuthorOnline` 대칭).
 *
 * ⚠️ 그룹 회수는 **로컬 wrap 캐시를 지우지 않는다.** 나가기·폭파용
 * `revokeMyGroupKAuthor` 는 캐시까지 지우는데, 방을 잠깐 벗어난 것뿐인데 그걸
 * 지우면 재진입마다 모듈 BLE 왕복을 다시 해야 한다. 여기서 필요한 건 상대 RAM
 * 의 사본을 버리게 하는 것뿐이다.
 *
 * ## 무엇을 보장하지 않나
 *
 * 이건 상대 앱이 이미 RAM 에 들고 있는 사본을 지금 버리게 하는 층이다. 개조된
 * 앱이 신호를 무시하면 그 사본은 남는다 — 더 강한 보장은 내 모듈이 새 요청을
 * 거절하는 쪽에 있고, 그건 이 파일 밖의 층이다.
 */

import { relayGroupAuthorKey, revokeGroupAuthorKey } from '@/api/schemas/group-author-key';
import { toBase64 } from '@/crypto/encoding';
import { isGroupConversationId } from '@/crypto/group/group-identity';
import { isCopresenceRequiredFor } from '@/features/chats/copresence-lock-store';
import { useCryptoStore } from '@/store/crypto-store';

import type { GroupId } from './group-kauthor-session-store';
import { getGroupSecretModuleClient } from './group-secret-module-provider';
import { useGroupKAuthorWrapCacheStore } from './group-kauthor-wrap-cache';
import { kauthorRelayDispatcher } from './kauthor-relay-dispatcher';
import { sealAndRelayKAuthor } from './use-group-kauthor-hydration';

/**
 * 지금 "들어가 있다" 고 알린 방. 나갈 때 무엇을 취소할지 알아야 해서 들고 있다.
 *
 * 한 번에 하나만 둔다 — 화면은 한 번에 한 방만 보인다. 방 A 에서 방 B 로 바로
 * 넘어가면 B 의 enter 가 A 의 leave 를 대신 처리한다 (RN 은 새 화면 mount 가
 * 옛 화면 unmount 보다 **먼저** 도는 경우가 있어, unmount 만 믿으면 방금 켠
 * 방을 도로 끄는 순서가 생긴다).
 */
let activeRoomId: string | null = null;
let activePeers: readonly string[] = [];

/** 진단·테스트용. 지금 들어가 있다고 알린 방. */
export function currentPresenceRoom(): string | null {
  return activeRoomId;
}

/**
 * 이 비밀 그룹의 내 K_author 를 **지금 다시 보내도 되는가** (2026-10-21 · 2차 QA).
 *
 * "내 메시지 잠금" 을 켠 방은 내가 그 방 화면에 있을 때만 상대가 읽어야 한다. 방을 나갈 때
 * 회수는 했는데, 상대가 키를 다시 달라고 하면(`group_kauthor_request`) · 소켓이 다시
 * 붙으면(`restoreGroupKAuthorsOnModuleReady`) 방 밖에서도 그대로 다시 보내 잠금이 몇 초 만에
 * 풀렸다(4대 실측). 다시 보내는 모든 경로가 이것을 먼저 본다.
 */
export function mayRelayGroupKAuthorNow(groupId: string): boolean {
  return !isCopresenceRequiredFor(groupId) || activeRoomId === groupId;
}

/** 테스트 격리 · 로그아웃. 신호는 보내지 않고 상태만 비운다. */
export function resetRoomPresence(): void {
  activeRoomId = null;
  activePeers = [];
}

/**
 * 방에 들어왔다고 알린다. 그 방 상대들만 내 글을 다시 읽을 수 있게 된다.
 *
 * 같은 방을 두 번 알려도 안전하다 (신호는 idempotent — 받는 쪽은 이미 가진 키면
 * 재획득을 건너뛴다). 다른 방이 활성이면 그 방을 먼저 닫는다.
 */
export interface EnterRoomPresenceOptions {
  /**
   * 앱 백그라운드→포그라운드 복귀 경로에서만 true. 그룹 wrap 재-relay 를 이
   * 호출이 직접 수행한다.
   *
   * 마운트 경로는 false(기본) — 그 경로는 `useSecretGroupKAuthorHydration` 이
   * 이미 relay 하므로, 여기서 또 보내면 같은 프레임이 두 번 나가기만 한다.
   * 반면 포그라운드 복귀는 리마운트가 아니라 hydration 이 다시 돌지 않는다 —
   * 이 플래그가 없으면 leave 의 회수만 나가고 복구가 없어, 내가 방을 나갔다
   * 다시 들어오기 전까지 멤버 화면에서 내 메시지가 잠긴 채 남는다.
   */
  readonly restoreGroupWrap?: boolean;
}

export async function enterRoomPresence(
  roomId: string,
  selfId: string,
  peers: readonly string[],
  options?: EnterRoomPresenceOptions,
): Promise<void> {
  if (roomId === '' || selfId === '') return;
  const recipients = peers.filter((p) => p !== selfId && p !== '');

  if (activeRoomId !== null && activeRoomId !== roomId) {
    await leaveRoomPresence(activeRoomId, selfId, activePeers);
  }

  activeRoomId = roomId;
  activePeers = recipients;

  if (recipients.length === 0) return;

  // 잠그지 않은 방은 애초에 회수한 적이 없다 — 복구할 것도 없다.
  if (!isCopresenceRequiredFor(roomId)) return;

  if (isGroupConversationId(roomId)) {
    // 마운트 경로는 hydration 이 relay 한다. 포그라운드 복귀만 여기서 복구한다
    // (옵션 docstring 참조).
    if (options?.restoreGroupWrap === true) {
      await restoreGroupWrapOnResume(roomId as GroupId, selfId, recipients);
    }
    return;
  }
  // 두 축을 함께 싣는다 — 라우팅은 상대 username(`recipients`), 재실/복구 대상은
  // **방 id**. 방장별 방 분리 이후 K_author 축이 방 id 라 두 값이 갈렸고, 서버의
  // `_record_room_presence` 도 이 방 축으로 기록해야 `_author_present` 게이트가
  // 맞는 값을 비교한다 (안 그러면 잠금을 켠 방이 에러 없이 영구 차단된다).
  kauthorRelayDispatcher.sendAuthorOnline(selfId, recipients, [roomId]);
}

/**
 * 포그라운드 복귀 시 그룹 wrap 재-relay — leave 가 보낸 회수를 되돌린다.
 *
 * 회수는 로컬 wrap 캐시를 지우지 않으므로 (헤더 주석) 대개는 캐시된 wrap 을
 * BLE 왕복 없이 그대로 다시 보내면 끝이다. 캐시가 비어 있으면 (백그라운드 30초
 * flush · `k-author-background-flush`) 모듈로 재봉인부터 다시 한다 — MINT/SEAL
 * 은 멱등이라 키가 회전하지 않고, 모듈이 안 붙어 있으면 `sealAndRelayKAuthor`
 * 가 조용히 접는다 (그때는 재부착 복구 경로 `restoreGroupKAuthorsOnModuleReady`
 * 가 다시 뿌린다).
 *
 * 실패는 조용히 넘긴다 — 여기 실패의 폴백은 방 재진입(마운트 hydration)이다.
 */
async function restoreGroupWrapOnResume(
  groupId: GroupId,
  selfId: string,
  recipients: readonly string[],
): Promise<void> {
  const cached = useGroupKAuthorWrapCacheStore.getState().getWrap(groupId);
  if (cached !== null) {
    try {
      await relayGroupAuthorKey(groupId, {
        wrap_base64: toBase64(cached.wrap),
        signature_base64: toBase64(cached.signature),
        recipient_ids: [...recipients],
      });
    } catch (err) {
      if (typeof __DEV__ !== 'undefined' && __DEV__) {
        console.warn(`[presence] 그룹 wrap 재-relay 실패 · gid=${groupId}`, err);
      }
    }
    return;
  }
  const identityProvider = useCryptoStore.getState().identityProvider;
  if (identityProvider === null) return;
  await sealAndRelayKAuthor(
    getGroupSecretModuleClient(),
    groupId,
    selfId,
    [...recipients, selfId],
    identityProvider,
  );
}

/**
 * 방을 나갔다고 알린다 — 잠그지 않은 방이면 아무것도 하지 않는다.
 *
 * 실패해도 조용히 넘긴다. 신호가 못 나간 경우의 폴백은 이미 있다: 상대 앱의
 * 백그라운드 30초 flush 와 90초 생존 증명 만료가 같은 방향(잠금)으로 수렴한다.
 */
export async function leaveRoomPresence(
  roomId: string,
  selfId: string,
  peers: readonly string[],
): Promise<void> {
  if (roomId === '' || selfId === '') return;
  // 이미 다른 방으로 넘어갔으면 이 unmount 는 뒤늦게 도착한 것이다. 처리하면
  // 방금 들어간 방을 도로 끈다.
  if (activeRoomId !== null && activeRoomId !== roomId) return;

  activeRoomId = null;
  activePeers = [];

  if (!isCopresenceRequiredFor(roomId)) return;

  const recipients = peers.filter((p) => p !== selfId && p !== '');
  if (recipients.length === 0) return;

  if (isGroupConversationId(roomId)) {
    try {
      await revokeGroupAuthorKey(roomId as GroupId, { recipient_ids: [...recipients] });
    } catch (err) {
      if (typeof __DEV__ !== 'undefined' && __DEV__) {
        console.warn(`[presence] 그룹 회수 실패 · gid=${roomId}`, err);
      }
    }
    return;
  }
  kauthorRelayDispatcher.sendAuthorOffline(selfId, recipients, [roomId]);
}

/**
 * 지금 들어가 있는 방을 다시 알린다 — 소켓이 다시 열렸을 때.
 *
 * 서버의 재실 기록은 메모리라 서버 재시작이나 소켓 끊김이면 비는데, 방에 앉아
 * 있는 사용자는 다시 알릴 계기가 없다. 그러면 잠근 방에서 상대가 K_author 를
 * 요청할 때마다 서버가 막고, 방을 나갔다 들어오기 전까지 대화가 통째로 막힌다
 * (2026-08-07 실기기).
 *
 * 채팅 소켓 쪽에도 같은 복구가 있다 (`chats/use-room-presence`). 두 소켓이 따로
 * 끊기므로 각자 자기 축을 복구해야 한다.
 */
export function reannounceRoomPresence(selfId: string): void {
  const roomId = activeRoomId;
  if (selfId === '' || roomId === null) return;
  if (!isCopresenceRequiredFor(roomId)) return;
  if (isGroupConversationId(roomId)) return;
  if (activePeers.length === 0) return;
  kauthorRelayDispatcher.sendAuthorOnline(selfId, activePeers, [roomId]);
}
