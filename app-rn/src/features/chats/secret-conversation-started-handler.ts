import { useEffect } from 'react';

import { apiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { postSignalRequestSchema } from '@/api/schemas/message-actions';
import type { WsSignalEvent } from '@/api/ws/events';
import { chatSocket } from '@/api/ws/socket-client';
import { useKAuthorSessionStore } from '@/features/module/option-b/k-author-session-store';
import { useSecretModuleStore } from '@/features/module/option-b/secret-module-store';
import type { AuthorId, ConversationId } from '@/features/module/option-b/types';
import { useAuthStore } from '@/store/auth-store';

import { secretDirectRoomIdForOwner } from './secret-direct-room-id';
import {
  isSecretRoomDeleted,
  peerOwnedRooms,
  useSecretPeerConversationsStore,
  type NoteSecretRoomStartedParams,
} from './secret-peer-conversations-store';

/**
 * 비밀 1:1 · "방장 각자 생성" 시작 신호 · 전역 수신 핸들러 (task #14).
 *
 * A 가 비밀채팅을 시작하면(`use-start-secret-conversation`) peer 축
 * `secret_conversation_started` 신호를 릴레이한다. B 는 여기서 그 신호를 받아
 * **자기 소유 방을 자동으로 기록**하고(각자 자기 방 — B 목록에도 방이 뜬다),
 * 모듈이 붙어 있으면 자기 K_author 까지 미리 확보해 첫 발신 지연을 줄인다.
 *
 * `app-blast-handler` 와 같은 패턴: 순수 판정 함수 + 앱 루트에 한 번 마운트되는
 * 구독 훅. 방 화면이 열려 있지 않아도(대부분 그렇다 — 방이 아직 목록에 없으니)
 * 신호가 처리된다.
 *
 * ## 두 방향 (2026-08-09)
 *
 * 같은 신호 타입이 이제 두 가지 사실을 실어 나른다 — 구분은 `created_by` 필드다:
 *   - 없음/발신자   · "내가 방을 열었다" (D1 발신) → 방장 = 발신자.
 *   - 나(수신자)    · "네가 보낸 바로가기 카드를 눌러 들어왔다" → 방장 = 나.
 * 뒤쪽이 없으면 그룹에 뿌린 카드는 발신 기기에 아무 기록도 못 남기고, 상대의 첫
 * 메시지가 도착하는 순간 A1 추정이 방장을 정반대로 박아 버린다.
 *
 * ⚠️ 이 신호는 best-effort 다. peer 축 신호는 서버 오프라인 큐가 없어 B 가
 * 오프라인이면 유실된다 — 그 경우 첫 비밀 메시지 수신 폴백
 * (`normal-message-subscription` 의 `autoRegisterSecretPeerConversation`)이
 * 같은 기록을 한다. K_author 확보 실패도 무시한다 — 방 진입 시
 * `acquireMyKAuthor` 의 unknown_room 폴백이 mint 까지 자동 수행한다
 * (`k-author-session-store` fetchMyKAuthor).
 */

/** `POST /signals` type — 서버는 generic relay 라 서버 변경 없음 (messaging.py). */
export const SECRET_CONVERSATION_STARTED_SIGNAL = 'secret_conversation_started';

/**
 * 이 신호가 말하는 **방장** 을 명시하는 필드 (2026-08-09 추가).
 *
 * 왜 필요했나: 원래 이 신호는 "내가 방을 열었다" 뿐이라 수신자가 항상
 * `createdBy=발신자` 로 해석했다. 그런데 바로가기 카드를 **그룹에** 뿌린 경우
 * 대칭을 맞출 방법이 이 신호밖에 없는데, 방향이 정반대다 — 탭한 쪽(발신자)이
 * 아니라 카드를 보낸 쪽(수신자=나)이 방장이다. 그래서 소유자를 값으로 싣는다.
 *
 * `payload` 로 보내면 서버가 WS 이벤트 top-level 로 splat 한다
 * (`_queue_signal_for_peer` 의 `**(extra_payload or {})`) — **서버 변경 없음**.
 * `sender`/`peer_user_id` 는 서버가 직접 채우는 키라 이름이 겹치면 안 된다.
 */
export const SECRET_CONVERSATION_OWNER_FIELD = 'created_by';

export interface SecretConversationStartedDeps {
  /** 내 username — 내 신호 에코 방어 + "내가 방장" 통지 판별. */
  currentUserId: string;
  /** B1 스토어 기록 — `roomId` 는 도출된 방 id (`sd_…`). */
  noteStarted(params: NoteSecretRoomStartedParams): void;
  /** best-effort 자기 K_author 확보 (축 = 방 id) — 실패/미부착은 내부에서 삼킨다. */
  acquireMyKAuthor(conversationId: string): void;
  /**
   * 내가 지운 방인가 (지운 방 표식 · 2026-10-20). 지운 방이면 키를 확보하지 않는다 —
   * 확보가 unknown_room 폴백으로 지운 방의 키를 새로 MINT 한다. 없으면 지운 방이 없는
   * 것으로 본다.
   */
  isRoomDeleted?(roomId: string): boolean;
  /**
   * 지운 방을 새 방으로 되살린다 (`useSecretPeerConversationsStore.revive`). 방장이 직접
   * 다시 시작한 신호일 때만 부른다 — 없으면 되살리지 않는다.
   */
  revive?(params: NoteSecretRoomStartedParams): void;
}

/**
 * 프레임이 명시한 방장 — 없으면 null(옛 발신자 = 방장 해석).
 *
 * `WsSignalEvent` 스키마는 passthrough 라 splat 된 ad-hoc 키가 살아서 온다.
 * 필드를 스키마에 박지 않는 이유는 `events.ts` 가 이 작업의 담당 파일이 아니어서가
 * 아니라, 이 값이 **한 신호 타입 전용** 이라 봉투 스키마에 둘 이유가 없어서다
 * (media_message_id 류와 달리 해석 규칙이 이 파일 안에서 닫힌다).
 */
function declaredOwner(signal: WsSignalEvent): string | null {
  const raw = (signal as unknown as Record<string, unknown>)[SECRET_CONVERSATION_OWNER_FIELD];
  return typeof raw === 'string' && raw !== '' ? raw : null;
}

/**
 * `secret_conversation_started` 신호 하나를 처리. 처리했으면 true.
 *
 * sender 해석: peer 축 신호는 서버가 발신자를 `peer_user_id` 에 담는다
 * (signal-axis 규율). 옛 서버 빌드 방어로 `sender` 폴백까지 본다 — 이 신호는
 * 반드시 1:1 대상이라 전역 신호 오인 위험이 없다.
 *
 * ⚠️ room 축 프레임은 **명시적으로 버린다.** 정상 D1 발신은 항상 peer 축인데,
 * 서버 `post_signal` 은 room 축에서 signal_type 을 제한하지 않고 방 멤버십만
 * 검증한다 (presence.py) — 나와 방 하나만 공유하면 **친구가 아니어도** 이 타입을
 * `room_id` 로 방 전원에게 릴레이시킬 수 있다 (상호 팔로우 게이트는 peer 축
 * `_queue_signal_for_peer` 에만 있다). 그 프레임의 방 필드를 sender 로 오판하면
 * (1) 방 id 제목 + 👑 배지의 유령 비밀 1:1 행이 SecureStore 에 영속되고
 * (2) 모듈에 방 id 를 peer 로 한 쓰레기 K_author NVS 슬롯이 unknown_room 폴백으로
 * MINT 된다. 두 축은 배타적이라(peer 축 프레임은 방 필드를 싣지 않는다 —
 * signal-axis 규율) 이 거부는 정상 경로에 영향이 없다.
 */
export function handleSecretConversationStartedSignal(
  signal: WsSignalEvent,
  deps: SecretConversationStartedDeps,
): boolean {
  if (signal.signal_type !== SECRET_CONVERSATION_STARTED_SIGNAL) return false;
  // room 축 위조/오배선 거부 — 이 타입이 방 필드를 싣고 오는 것 자체가 비정상.
  const room = signal.conversation_id ?? signal.room_id ?? signal.room;
  if (typeof room === 'string' && room !== '') return false;
  // peer 축만 해석 — signalConversationIdWithSenderFallback 은 room 필드를
  // 먼저 보므로 여기서는 쓰지 않는다 (위 room 거부와 한 몸인 규율).
  const sender = signal.peer_user_id ?? signal.sender ?? null;
  if (sender === null || sender === '') return false;
  // 내 신호 에코 — 내 방 기록은 개설 경로(D1)가 이미 했다.
  if (deps.currentUserId !== '' && sender === deps.currentUserId) return false;
  // 방 id 도출에 내 이름이 필수다 (`H(방장, 그 상대)` 의 한쪽이 나다). 모르면
  // 어느 방인지 확정할 수 없으므로 조용히 버린다 — 잘못된 방을 세우는 것보다
  // 안 세우는 쪽이 싸고, 첫 메시지 수신 폴백(A1)이 뒤에 받친다.
  if (deps.currentUserId === '') return false;

  // 소유자 해석. 프레임이 방장을 명시하지 않으면 옛 계약대로 발신자가 방장이다
  // ("내가 방을 열었다" 통지). 명시했다면 값은 둘 중 하나만 정당하다:
  //   - 발신자      → 위와 같음.
  //   - 나          → 내가 보낸 바로가기 카드를 상대가 탭했다는 통지. 카드는 "내
  //                   비밀방으로 와" 라는 초대라 **카드를 보낸 내가** 방장이다.
  // 제3자 이름은 버린다 — peer 축 신호로 만들 수 있는 사실이 아니고, 통과시키면
  // 내 목록에 "모르는 사람이 방장" 인 행이 생긴다.
  const declared = declaredOwner(signal);
  const me = deps.currentUserId;
  let owner = sender;
  if (declared !== null && declared.toLowerCase() !== sender.toLowerCase()) {
    if (me === '' || declared.toLowerCase() !== me.toLowerCase()) return false;
    // 내 계정의 표기(대소문자)로 정규화 — 배지 비교는 이 값을 그대로 쓴다.
    owner = me;
  }

  // 방 id 도출 (6단계) — 참여자는 {나, 발신자} 둘뿐이고 방장은 그중 하나이므로
  // 방이 하나로 확정된다. 그래서 이 신호는 방 id 를 실어 나르지 않는다.
  //   - owner=발신자 → `H(발신자, 나)`  ("내가 방을 열었다")
  //   - owner=나     → `H(나, 발신자)`  (내가 뿌린 카드를 상대가 탭했다)
  const roomId = secretDirectRoomIdForOwner(owner, deps.currentUserId, sender);
  if (roomId === null) return false;

  // 기록은 멱등 — 이미 있는 방이면 그대로 둔다. 예전에는 "상대가 값으로 알려 준
  // 소유자(REMOTE)만 내 추정(INFERRED)을 교정한다" 는 규칙이 있었지만, 방 id 가
  // 결정적이 된 지금은 방장을 방 id 에서 도출할 수 있어 교정 자체가 불필요하다
  // (스토어 상단 "걷어낸 것" 참조).
  deps.noteStarted({ roomId, peer: sender, createdBy: owner });
  // 내가 지운 방이면 여기서 멈춘다 (2026-10-20). 기록은 위 멱등이 이미 막았다(지운 방
  // 표식은 신호로 되살아나지 않는다) — 남은 건 키다. 폭파를 못 받았거나 나가기만 본 상대가
  // 소켓을 열 때마다 이 신호를 다시 보내는데, 그때마다 지운 방의 키를 새로 MINT 하면 안
  // 된다. 상대가 정말 새 메시지를 보내면 수신 폴백이 방을 되살리며 키도 확보한다.
  //
  // 단, **방장이 직접 다시 시작한 신호**(방장 = 발신자)는 되살린다. 이 신호는 방장이 프로필에서
  // 비밀 대화를 다시 눌렀을 때만 나간다(`use-start-secret-conversation`) — 자동 재발신은
  // 언제나 "방장은 너" 라서 여기 오지 않는다. 되살린 방은 상대가 만든 방이라 첫 메시지 전에는
  // 목록에 안 뜬다. 표식을 남겨 두면 폭파 → 곧바로 다시 만들어 보낸 첫 메시지가 "지우기 전
  // 메시지" 시계 여유(5초) 안에 들어와 버려진다.
  if (deps.isRoomDeleted?.(roomId) === true) {
    if (owner !== sender || deps.revive === undefined) return true;
    deps.revive({ roomId, peer: sender, createdBy: owner });
  }
  deps.acquireMyKAuthor(roomId);
  return true;
}

/**
 * 서버가 peer 축 신호를 관계 게이트로 거부할 때의 상태 코드.
 *
 * `_queue_signal_for_peer` → `_peer_signal_relation_ok` 가 "친구(양방향 follow)
 * **또는** 같은 방 멤버" 를 요구하고, 아니면 403 `Peer relation not established`
 * 를 낸다. 이 코드만 **영구 실패** 다 — 재연결 재발신으로도 안 풀린다.
 */
const PEER_RELATION_FORBIDDEN = 403;

/**
 * 소유권 통지 발신 — "이 비밀 1:1 의 방장은 `owner` 다" 를 상대 기기에 알린다.
 * best-effort · 실패는 삼킨다 (호출자 흐름을 절대 막지 않는다). 다만 **조용히**
 * 삼키지는 않는다 — 성공 여부를 돌려주고 `__DEV__` 경고를 남긴다.
 *
 * 쓰임 둘:
 *   - 바로가기 카드 탭(D3): 탭한 쪽이 카드 발신자에게 `owner=카드 발신자` 를 알려
 *     준다. 그룹에 뿌린 카드는 발신 시점에 대상이 없어(누가 탭할지 모른다) 발신
 *     기기가 스스로 1:1 레코드를 만들 수 없으므로, 대칭을 세우는 유일한 경로다.
 *   - 재연결 재발신: peer 축 신호는 서버 오프라인 큐가 없어 상대가 오프라인이면
 *     그냥 drop 된다 (`_queue_signal_for_peer` — 온라인 소켓에만 릴레이).
 *
 * ## 관계 게이트 — 비친구 그룹 멤버 (2026-08-09)
 *
 * 그룹에는 초대 링크·QR 로 들어온 **비친구** 멤버가 섞인다. 서버의 peer 축 게이트가
 * 예전엔 친구(양방향 follow)만 통과시켜서, 비친구 멤버가 그룹 카드를 탭하면 이
 * 통지가 403 으로 버려지고 카드 발신자 기기는 방장을 영영 모른 채 남았다 — 그러다
 * 탭한 쪽의 첫 비밀 메시지가 도착하면 A1 추정이 `createdBy=탭한 사람` 을 박아 같은
 * 방의 방장이 두 기기에서 **정반대로 굳었다**. 재연결 재발신도 403 이라 복구축이
 * 없었다.
 *
 * 그래서 서버 게이트를 "친구 **또는** 같은 방 멤버" 로 완화했다
 * (`_peer_signal_relation_ok`). 카드를 받을 수 있는 경로는 1:1(=친구) 과
 * 그룹(=같은 방 멤버) 뿐이므로, **카드를 탭할 수 있었다면 통지도 반드시 허용된다**
 * — 이것이 두 기기 방장 표시가 결국 일치한다는 보장이다. 방 축으로 우회하지 않은
 * 이유: 이 타입의 방 축 프레임은 유령 1:1 방 위조 회귀 때문에 수신 측이 명시적으로
 * 거부한다(`handleSecretConversationStartedSignal` 의 room 거부) — 그 규율을 다시
 * 열지 않는다.
 *
 * 아직 옛 서버에 붙은 기기에서는 403 이 그대로 나온다. 그 경우는 **영구 실패**라
 * 재발신으로 안 풀리므로 별도 경고로 구분해 남긴다 (조용한 실패 금지).
 */
export async function announceSecretConversationOwner(params: {
  peerId: string;
  owner: string;
}): Promise<boolean> {
  const { peerId, owner } = params;
  if (peerId === '' || owner === '') return false;
  try {
    await apiClient.request(endpoints.signals, {
      method: 'POST',
      body: postSignalRequestSchema.parse({
        type: SECRET_CONVERSATION_STARTED_SIGNAL,
        // 신호 계약상 필수 — 방 단위 사건이라 가리킬 메시지가 없어 대화 id 를
        // 그대로 쓴다 (D1 발신과 같은 규율).
        local_message_id: peerId,
        peer_user_id: peerId,
        payload: { [SECRET_CONVERSATION_OWNER_FIELD]: owner },
      }),
    });
    return true;
  } catch (err) {
    if (__DEV__) {
      const status = (err as { status?: unknown }).status;
      if (status === PEER_RELATION_FORBIDDEN) {
        // 영구 실패 — 재연결 재발신으로도 안 풀린다. 서버가 peer 축 관계 게이트를
        // "친구 또는 같은 방 멤버" 로 완화하기 전 빌드에 붙어 있으면 비친구 그룹
        // 멤버 시나리오에서 여기로 온다. 그동안 상대 기기의 방장 표시는 A1 추정에
        // 맡겨져 내 표시와 어긋날 수 있다.
        console.warn(
          `[secret-conversation-started] 소유권 통지가 서버 관계 게이트에 막혔다 ` +
            `(403 · 영구 실패 · 재발신으로 안 풀림) · peer=${peerId} · owner=${owner}. ` +
            `서버가 peer 축을 "친구 또는 같은 방 멤버" 로 허용하는 빌드인지 확인하라 ` +
            `(_peer_signal_relation_ok). 그동안 상대 기기의 방장 표시는 A1 추정이라 ` +
            `내 표시와 어긋날 수 있다.`,
        );
      } else {
        console.warn(
          `[secret-conversation-started] 소유권 통지 실패 (무시 · 재연결 시 재발신) · peer=${peerId}:`,
          (err as Error).message,
        );
      }
    }
    return false;
  }
}

/**
 * 재발신 상한 — 재연결 한 번에 나가는 통지 수. 손님 방이 이보다 많으면 다음
 * 재연결이 이어서 보낸다(정렬 없이 앞에서부터라 결국 전부 돌지 않을 수 있지만,
 * 실제 손님 방은 손에 꼽는다 — 상한은 폭주 방어지 정확성 축이 아니다).
 */
const OWNER_REANNOUNCE_LIMIT = 16;

/**
 * 재연결 시 손님 방 소유권 재발신 — **유실 복구의 유일한 축**.
 *
 * 통지가 유실되면(상대 오프라인) 카드 발신자 기기에는 레코드가 없다가, 탭한 쪽의
 * 첫 비밀 메시지가 도착하는 순간 A1 이 `createdBy=보낸사람` 으로 **추정**을 박는다
 * — 그러면 같은 방의 방장이 두 기기에서 정반대가 된다. 그래서 소켓이 열릴 때마다
 * "상대가 방장인 방" 들에 다시 알린다.
 *
 * ⚠️ 방 id 가 결정적이 된 지금(6단계) 이 재발신은 **방장을 교정하는 층이 아니다** —
 * 방장은 방 id 에서 도출되므로 두 기기가 어긋날 여지가 없다. 남은 몫은 하나다:
 * 상대 목록에 **그 방의 행 자체를 세우는 것**. 통지가 유실되면 상대 기기에는
 * 레코드가 없어 첫 메시지가 오기 전까지 방이 목록에 안 뜬다.
 *
 * 대상은 `peerOwnedRooms` — 상대가 방장인 방. 발신량은 그 방 수와
 * `OWNER_REANNOUNCE_LIMIT` 이 묶는다. 내가 지운 방은 빠진다 (2026-10-20) — 지운 손님
 * 방을 계속 알리면 상대 기기에 빈 방이 되살아난다.
 */
export function reannounceSecretConversationOwnership(): void {
  const store = useSecretPeerConversationsStore.getState();
  void store.hydrate().then(() => {
    const rooms = peerOwnedRooms(useSecretPeerConversationsStore.getState().records);
    for (const { peer } of rooms.slice(0, OWNER_REANNOUNCE_LIMIT)) {
      // 상대가 방장인 방 — 통지 대상도 방장도 그 상대다. 통지 자체는 사용자 축
      // (peer 축 신호)이라 방 id 가 아니라 상대 username 을 싣는다.
      void announceSecretConversationOwner({ peerId: peer, owner: peer });
    }
  });
}

/**
 * 자기 K_author best-effort 확보 — 모듈 phase 가 ready 일 때만.
 *
 * 미부착이면 조용히 skip 한다: BLE 왕복이 어차피 실패하고, 방 진입 시
 * unknown_room 폴백 mint 가 최종 안전망이라 여기서 조를 이유가 없다.
 * `acquireMyKAuthor` 는 peek 가드 + in-flight 합류로 BLE 왕복을 세션당 1회로
 * 접으므로 여러 경로(D2·A1)가 겹쳐 불러도 안전하다.
 */
export function tryAcquireMyKAuthorIfModuleReady(conversationId: string, selfUserId: string): void {
  if (conversationId === '' || selfUserId === '') return;
  if (useSecretModuleStore.getState().phase !== 'ready') return;
  void useKAuthorSessionStore
    .getState()
    .acquireMyKAuthor(conversationId as ConversationId, selfUserId as AuthorId)
    .catch((err: unknown) => {
      if (__DEV__) {
        console.warn(
          `[secret-conversation-started] acquireMyKAuthor 실패 (무시 · 진입 시 mint 폴백) · conv=${conversationId}:`,
          (err as Error).message,
        );
      }
    });
}

/**
 * 앱 루트(authed shell) 마운트 훅 — `useAppBlastPurge` 와 같은 자리에 한 번.
 */
export function useSecretConversationStartedSignal(): void {
  useEffect(() => {
    const offSignal = chatSocket.onType('signal', (event) => {
      // 방 기록(지운 방 표식 포함)을 SecureStore 에서 다 읽은 뒤에 판정한다 (2026-10-20).
      // 부트 직후 상대의 재발신이 hydrate 보다 먼저 오면, 메모리에 표식이 없어 지운 방의
      // 키를 새로 MINT 한다. 이미 읽었으면 곧바로 이어진다.
      void useSecretPeerConversationsStore
        .getState()
        .hydrate()
        .then(() => {
          const self = useAuthStore.getState().username;
          handleSecretConversationStartedSignal(event as WsSignalEvent, {
            currentUserId: self,
            noteStarted: (params) => useSecretPeerConversationsStore.getState().noteStarted(params),
            isRoomDeleted: (roomId) =>
              isSecretRoomDeleted(useSecretPeerConversationsStore.getState().records[roomId]),
            revive: (params) => useSecretPeerConversationsStore.getState().revive(params),
            acquireMyKAuthor: (conversationId) =>
              tryAcquireMyKAuthorIfModuleReady(conversationId, self),
          });
        });
    });
    // 재연결마다 손님 방 소유권 재발신 — 유실된 통지의 유일한 복구 창구다
    // (`use-read-receipts` 의 ws_open 재동기화와 같은 자리·같은 이유).
    const offOpen = chatSocket.onType('ws_open', () => {
      reannounceSecretConversationOwnership();
    });
    return () => {
      offSignal();
      offOpen();
    };
  }, []);
}
