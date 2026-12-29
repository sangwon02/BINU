import { useCallback, useRef } from 'react';
import { Alert } from 'react-native';

import { translate } from '@/features/i18n/language-store';
import { useAuthStore } from '@/store/auth-store';

import type { SecretShortcutCardPayload } from './chat-card';
import { secretShortcutCardBody } from './attach-actions-model';
import { useOpenChatRoom } from './use-open-chat-room';
import { conversationRoute, NEW_CONVERSATION_MODE } from './new-conversation';
import { announceSecretConversationOwner } from './secret-conversation-started-handler';
import { cancelPendingSecretBlast } from './pending-secret-blasts';
import { secretDirectRoomId, secretDirectRoomIdForOwner } from './secret-direct-room-id';
import { useSecretPeerConversationsStore } from './secret-peer-conversations-store';
import { cachedMutualFriend, loadMutualFriend } from './secret-mutual-gate';
import {
  resolveSecretShortcutTarget,
  SECRET_SHORTCUT_ACTION,
  secretShortcutNotMutualTarget,
} from './secret-shortcut-target';

/**
 * 비밀채팅 "바로가기" 카드 — **보내기**와 **탭해서 들어가기** 양쪽.
 *
 * ## P2-CD Step 5 · peer 축 재배선 (2026-08-03)
 *
 * 원 · 로직은 · 카드 · 전송 · 전 · 서버에 · 방을 · 확보해 · roomId 를 · 카드에 · 실었다.
 * 새 로직은 · **서버 방 개념 폐기** · 카드는 · label · 만 · 담고 · 탭한 쪽은 · 봉투가 ·
 * 인증한 발신자 · 를 · 그대로 · peer · 로 삼는다.
 *
 * ## 왜 build 흐름이 단순해졌나
 *
 * - 서버 왕복 (`POST /conversations/direct`) · 제거 (Step 1 · 410).
 * - MINT · 도 · 여기서는 · 안 한다 · 카드 · 를 · 보내는 사람이 · 그 대화에 · 반드시 · 들
 *   어가는 · 건 · 아니고 · 실 대화 · 진입 · 시 · `useSecretConversation` · effect · 가 ·
 *   자동 · MINT + acquire.
 * - 실패 · 요인 · 이 · 없어 · 옛 · 에러 alert · 도 · 제거.
 *
 * ## 카드 탭 = "그 대화의 상대와의 방" 진입 · 방장은 카드 발신자 (task #14 · D3)
 *
 * 카드는 초대다 — "내 비밀방으로 와". 그래서 탭해서 들어가는 방의 방장은 **카드를
 * 보낸 사람**이다. 다만 **갈 곳**은 그와 다른 축이다: 그 카드가 놓인 대화의 상대다.
 * 상대가 보낸 카드에서는 두 값이 겹치지만(발신자가 곧 상대), 내가 보낸 카드를 내가
 * 탭하면 갈라진다 — peer=이 방의 상대, owner=나. 판정은 `secret-shortcut-target`
 * 이 하고 이 훅은 그 두 값을 그대로 쓴다(추론 금지 · `enter` 주석).
 *
 * 일반 1:1 · 일반 그룹 · 비밀 1:1 · 비밀 그룹 네 스레드가 모두 이 훅의 `open` 하나로
 * 수렴하므로, 여기 한 곳에 두면 **그룹에서 받은 카드도** 같은 규칙을 탄다(그룹
 * 메시지의 발신자가 그 방의 방장). 반대로 **내가 그룹에 뿌린 카드**를 내가 탭하는
 * 건 상대가 한 명으로 안 좁혀져 갈 곳이 없다 — 판정부가 그 사정을 그대로 말하는
 * 문구로 unavailable 을 낸다.
 *
 * ## 대칭 — 방장 표시가 두 기기에서 반대로 뜨던 결함 (2026-08-09)
 *
 * 탭한 기기만 기록하면 절반짜리다. 카드를 **보낸** 기기에는 레코드가 없다가, 탭한
 * 쪽의 첫 비밀 메시지가 도착하는 순간 A1 폴백이 `createdBy=보낸사람(=상대)` 이라는
 * **추정**을 박는다 — 그러면 A 는 "B 가 방장", B 는 "A 가 방장" 을 보게 된다.
 * 그래서 이 훅은 양쪽 끝을 모두 기록한다:
 *
 *   - 1:1 카드 발신(`buildCardBody`) — 발신 기기에 `noteStarted(peer, self)`.
 *     상대를 알고 있으니 로컬만으로 대칭이 선다(D1 과 같은 모양).
 *   - 카드 탭(`enter`) — 탭한 기기에 `noteStarted(peer, owner)` + **상대에게 소유권
 *     통지**. 상대가 보낸 카드면 통지는 발신자에게 "네가 방장" 을 되돌리는 것이고
 *     (그룹에 뿌린 카드는 발신 시점에 대상이 없어 — 누가 탭할지 모른다 — 이 통지가
 *     발신 기기에 레코드를 세우는 유일한 경로다), 내가 보낸 카드를 내가 탭한 경우엔
 *     상대에게 "내가 방을 열었다" 를 알리는 D1 과 같은 모양이 된다.
 */
export function useSecretShortcut(peer: string | null) {
  const username = useAuthStore((s) => s.username);
  const openChatRoom = useOpenChatRoom();

  /**
   * 카드가 가리키는 대화로 진입.
   *
   * 두 인자는 **다른 축**이다 (2026-08-09 · 판정부에서 값으로 받는다):
   *   - `peerId`  · 갈 곳 = 그 대화의 상대.
   *   - `ownerId` · 방장 = 카드를 보낸 사람.
   * 상대가 보낸 카드면 둘이 같고(발신자가 곧 상대), 내가 보낸 카드를 내가 탭하면
   * 갈라진다(peer=상대, owner=나). 그래서 여기서 owner 를 peer 로부터 **추론하지
   * 않는다** — 추론하던 옛 코드가 내가 보낸 카드를 막던 원인이다.
   */
  const enter = useCallback(
    (peerId: string, ownerId: string) => {
      // 방 id 도출 (6단계) — **카드 발신자가 방장인 방**이 곧 목적지다.
      //
      // 참여자는 {나, peerId} 둘뿐이고 ownerId 는 그중 하나다(판정부가 보장한다).
      // 그래서 방장만 정해지면 방 id 가 하나로 확정된다:
      //   - 상대가 보낸 카드 (owner=상대=peerId) → `H(peerId, 나)`
      //   - 내가 보낸 카드   (owner=나)          → `H(나, peerId)`
      // 예전에는 두 경우가 같은 방(peerId)으로 접혀 "카드 발신자가 방장" 이라는
      // 사실을 표시로만 들고 있었다. 이제 그게 방 id 자체가 된다.
      const roomId = secretDirectRoomIdForOwner(ownerId, username, peerId);
      if (roomId === null) {
        // 내 이름을 모르면(부트 경합) 어느 방인지 확정할 수 없다. 잘못된 방에
        // 들여보내는 것보다 조용히 알리고 멈추는 쪽이 낫다.
        Alert.alert(
          translate("Couldn't Open Secret Chat", '비밀채팅 열기 실패'),
          translate(
            "Couldn't verify your sign-in info. Please try again in a moment.",
            '로그인 정보를 확인하지 못했어요. 잠시 후 다시 시도해 주세요.',
          ),
        );
        return;
      }
      // 방장 각자 생성 (task #14) — **카드를 보낸 쪽이 방장**으로 기록된다.
      //
      // 왜 발신자인가: 바로가기 카드는 "내 비밀방으로 와" 라는 초대다. A 가 B 에게
      // 카드를 보내고 B 가 탭했다면, B 는 A 가 연 방에 들어간 손님이지 방을 만든
      // 사람이 아니다. 여기서 createdBy=self(=탭한 사람) 로 기록하면 카드를 받은
      // 쪽 목록에 👑 가 뜨는, 사실과 반대인 표시가 된다. 그래서 createdBy 는
      // ownerId(=카드 발신자) 다 — D2(시작 신호 수신)·A1(첫 메시지 수신)이
      // createdBy=sender 로 기록하는 것과 정확히 같은 축이다. 내가 보낸 카드를 내가
      // 탭한 경우엔 ownerId=나 이고, `buildCardBody` 가 발신 시점에 이미 같은 값을
      // 박아 뒀으므로 이 기록은 멱등하게 그대로 통과한다.
      //
      // 멱등이라 이미 기록이 있으면(예: 내가 먼저 개설한 방 · D1 createdBy=self)
      // 그대로 유지된다 — 상대가 보낸 카드를 탭했다고 내 방의 방장이 바뀌지 않는다.
      //
      // ⚠️ **push 보다 먼저** 호출한다. 진입 화면(`useSecretConversation`)은 지금
      // noteStarted 를 호출하지 않지만, 나중에 어떤 진입 경로가 createdBy=self 로
      // 기록하게 되더라도 첫 기록이 이기는 멱등 규율 덕에 이 순서면 소유권이
      // 안전하다. 순서를 뒤집으면 그때부터 조용히 깨진다.
      //
      // `revive` — 카드를 눌러 들어가는 건 내가 직접 여는 것이라, 내가 지웠거나 상대가
      // 폭파했던 방이어도 새 방으로 되살린다 (2026-10-20). 폭파 표식도 함께 거둬 들어가자마자
      // "폭파된 방" 으로 튕기지 않는다. 살아 있는 방이면 noteStarted 와 같은 멱등이다.
      useSecretPeerConversationsStore
        .getState()
        .revive({ roomId, peer: peerId, createdBy: ownerId });
      // 내가 전에 폭파한 이 방의 지시가 아직 상대에게 안 갔다면 버린다 — 늦게 도착한 옛
      // 지시가 다시 연 방을 지운다. 보관된 지시는 모두 내 방이라, 상대가 방장인 방이면
      // 아무 일도 없다 (`pending-secret-blasts`).
      void cancelPendingSecretBlast(roomId).catch(() => undefined);
      // 상대 기기에도 같은 방장을 세운다 (best-effort · 흐름을 막지 않는다).
      // 그룹에 뿌린 카드는 발신 시점에 대상이 없어 이 통지가 유일한 대칭 경로이고,
      // 1:1 카드에서도 발신 기기가 재설치 등으로 기록을 잃었을 때 복구가 된다.
      // 유실되면 상대 기기는 A1 추정으로 잠시 반대로 보일 수 있고, 재연결 재발신
      // (`reannounceSecretConversationOwnership`)이 그 추정을 교정한다.
      //
      // ⚠️ **비친구 그룹 멤버** — 그룹에는 초대 링크·QR 로 들어온 비친구가 섞인다.
      // 서버 peer 축 게이트가 친구(양방향 follow)만 통과시키던 시절엔 그런 멤버가
      // 카드를 탭하면 이 통지가 403 으로 버려져, 카드 발신자 기기는 방장을 영영
      // 모른 채 A1 추정("먼저 보낸 쪽이 방장")으로 정반대 표시가 굳었다. 서버 게이트를
      // "친구 **또는** 같은 방 멤버" 로 완화해(`_peer_signal_relation_ok`) 그 구멍을
      // 닫았다 — 카드를 받을 수 있는 경로는 1:1(친구)과 그룹(같은 방 멤버) 뿐이라
      // **탭할 수 있었다면 통지도 허용된다.** 실패는 조용히 사라지지 않는다:
      // `announceSecretConversationOwner` 가 성공 여부를 돌려주고, 403(영구 실패 ·
      // 게이트 완화 전 서버)은 별도 `__DEV__` 경고로 구분해 남긴다.
      // 2026-10-27 부터 비친구 멤버의 카드는 `open` 이 먼저 막는다(비밀 대화는 서로 추가한
      // 친구끼리만) — 여기까지 오는 것은 친구 사이의 탭, 아니면 친구 목록을 끝내 못 받은
      // 오프라인 탭이다.
      //
      // 두 방향 모두 수신 핸들러의 계약 안에 있다 — `handleSecretConversationStartedSignal`
      // 은 `created_by` 가 **신호 발신자** 이거나 **수신자 자신** 일 때만 받아들인다:
      //   - 상대가 보낸 카드 탭 → owner=상대=수신자 → "네가 방장" (되돌림 신호).
      //   - 내가 보낸 카드 탭   → owner=나=신호 발신자 → "내가 방을 열었다" (D1 과 같은 모양).
      // 제3자 이름은 애초에 나올 수 없다(owner 는 둘 중 하나다).
      void announceSecretConversationOwner({ peerId, owner: ownerId });
      // 라우팅 — id 슬롯은 **방 id**, `peer` 슬롯은 상대다. 방 id 는 해시라 거기서
      // 상대를 되꺼낼 수 없으므로 `peer` 를 반드시 함께 넘긴다 (넘기지 않으면
      // 라우트가 스토어에서 복원한다 — `chat/[conversationId].tsx`).
      //
      // [목록, 방] 으로 연다 — 일반 방에서 카드를 누르고 뒤로가기하면 그 일반 방이 아니라
      // 대화 목록으로, 지금 보고 있는 그 비밀방을 가리키는 카드면 아무 일도 없게
      // (예전엔 같은 방이 한 겹 더 쌓였다) (2026-10-21 · `openChatRoom`).
      openChatRoom(conversationRoute(NEW_CONVERSATION_MODE.secret, roomId, peerId));
    },
    [username, openChatRoom],
  );

  /**
   * 첨부 메뉴 "비밀채팅 바로가기" — 카드 본문을 만든다.
   *
   * Step 5 (2026-08-03) · label · 만 · 담는 · 최소 카드. 서버 왕복 · MINT · 모두 · 제거.
   * 실패 · 조건 · 없음 · (peer · 없으면 · null · 반환 · 첨부 · 취소 · 처럼 · 처리).
   */
  const buildingRef = useRef(false);
  const buildCardBody = useCallback(async (): Promise<string | null> => {
    if (buildingRef.current) return null;
    buildingRef.current = true;
    try {
      if (!peer) {
        Alert.alert(
          translate("Can't Send Shortcut", '바로가기 전송 불가'),
          translate(
            'Shortcuts can only be sent in 1:1 chats.',
            '바로가기는 1:1 대화에서만 보낼 수 있어요.',
          ),
        );
        return null;
      }
      // 발신 기기에도 방장 기록 — **카드를 보낸 내가 방장**이다 (D1 과 같은 대칭).
      //
      // 왜 여기인가: 이 값을 돌려주면 `runAttachCard` 가 곧바로 전송 경로를 태우고,
      // 그 뒤로는 이 훅에 다시 제어가 오지 않는다(전송 함수는 스레드가 주입한다).
      // 전송이 실패해도 남는 건 "내가 방장인 내 방" 한 줄뿐이라 — 사용자가 그 상대와
      // 비밀채팅을 시작하려던 것 자체는 사실이고, 다시 보내도 멱등이다 — 뒤집힌
      // 방장을 방치하는 쪽보다 훨씬 싸다. 신호는 여기서 안 쏜다: 카드가 곧 초대라
      // 상대 목록에 방을 미리 세우는 건 카드의 의미와 어긋난다(탭이 수락이다).
      if (username !== '') {
        // 카드를 보낸 내가 방장이므로 방은 `H(나, 상대)` 다 — D1(개설)과 같은 값.
        // 내가 지운 방이어도 다시 초대하는 것이라 되살린다 (`revive` · 2026-10-20).
        useSecretPeerConversationsStore
          .getState()
          .revive({ roomId: secretDirectRoomId(username, peer), peer, createdBy: username });
        // 같은 방을 다시 여는 것이다 — 전에 폭파한 지시가 남아 있으면 버린다.
        void cancelPendingSecretBlast(secretDirectRoomId(username, peer)).catch(() => undefined);
      }
      // 카드 · 는 · label · 만 · 담는다 · peer · 정보는 · 봉투 · 발신자로 · 이미 · 인증.
      return secretShortcutCardBody();
    } finally {
      buildingRef.current = false;
    }
  }, [peer, username]);

  /**
   * 카드 버블 탭 — **그 대화의 상대**와의 비밀 1:1 진입 (방장은 카드 발신자).
   *
   * `peer` 를 그대로 `threadPeerUserId` 로 넘긴다: 이 훅의 인자는 네 스레드 모두
   * "이 방의 상대(그룹이면 null)" 로 이미 통일돼 있어(1:1 은 `normalPeer`/`peerUserId`,
   * 그룹은 `useSecretShortcut(null)`) 판정에 필요한 값이 곧 그 값이다. 새 파라미터를
   * 탭 콜백 시그니처에 얹지 않은 이유이기도 하다 — 버블은 발신자만 알고 방은 모른다.
   */
  const open = useCallback(
    (payload: SecretShortcutCardPayload, cardSender: string | null) => {
      const target = resolveSecretShortcutTarget({
        payload,
        me: username,
        cardSender,
        threadPeerUserId: peer,
      });
      if (target.action === SECRET_SHORTCUT_ACTION.unavailable) {
        Alert.alert(target.title, target.message);
        return;
      }
      // 비밀 대화는 서로 추가한 친구끼리만 연다 (2026-10-27). 카드는 친구가 아닌 단톡 멤버 ·
      // 한쪽 추가 방 · 옛 앱에서도 올 수 있어 누르는 쪽이 확인한다. 판정은 갈 곳의 상대 기준이다
      // (내 카드를 내가 누르면 방장은 나지만 상대는 이 방의 상대).
      const { peerUserId, ownerUserId } = target;
      const notMutual = () => {
        const { title, message } = secretShortcutNotMutualTarget();
        Alert.alert(title, message);
      };
      const mutual = cachedMutualFriend(peerUserId);
      if (mutual === true) {
        enter(peerUserId, ownerUserId);
        return;
      }
      if (mutual === false) {
        notMutual();
        return;
      }
      // 친구 목록을 아직 못 받았다 — 받아서 정한다. 끝내 못 받으면(오프라인 · 4초 안에 답이 없음)
      // 막지 않는다: 서버가 비밀 대화 규칙을 따로 지키고, 여기서 막으면 오프라인에서 이미 있는
      // 비밀방의 기록조차 못 연다.
      void loadMutualFriend(peerUserId).then((loaded) => {
        if (loaded === false) notMutual();
        else enter(peerUserId, ownerUserId);
      });
    },
    [username, peer, enter],
  );

  return { open, buildCardBody, pending: false };
}
