import { useIsFocused, useLocalSearchParams, useRouter } from 'expo-router';

import { useConversations } from '@/api/hooks/useConversations';
import { NormalChatThread } from '@/features/chats/components/normal-chat-thread';
import { NormalE2eeChatThread } from '@/features/chats/components/normal-chat-thread-e2ee';
import { NormalGroupThreadE2ee } from '@/features/chats/components/normal-group-thread-e2ee';
import { SecretChatThread } from '@/features/chats/components/secret-chat-thread';
import { EpochChatThread } from '@/features/chats/epoch/epoch-chat-thread';
import { isEpochRoomId } from '@/features/chats/epoch/epoch-room-id';
import { NORMAL_E2EE_ENABLED } from '@/features/chats/normal-e2ee-flag';
import { RoomPinGate } from '@/features/chats/components/room-pin-gate';
import { CHATS_LIST_ROUTE } from '@/features/chats/entry-routes';
import { isSecretDirectRoomId } from '@/features/chats/secret-direct-room-id';
import {
  SecretModuleGate,
  type SecretModuleGateProps,
} from '@/features/module/option-b/SecretModuleGate';
import { SecretE2eeChatThread } from '@/features/module/option-b/components/secret-chat-thread-e2ee';
import { SecretE2eeGroupThread } from '@/features/module/option-b/components/secret-group-thread-e2ee';
import { SECRET_CHAT_OPTION_B_ENABLED } from '@/features/module/option-b/secret-chat-option-b-flag';
import { useAuthStore } from '@/store/auth-store';

/**
 * ChatRoom route — dispatches to the secret (E2EE), normal E2EE 1:1, normal
 * E2EE group, or legacy normal thread based on the room's `type` and the
 * `secret` param set by the entry routes (`conversationRoute` /
 * `conversationOpenRoute`). All threads are extracted into
 * components so this dispatch never breaks the rules of hooks.
 *
 * Phase 1 M9 · B2/B3 — 일반 채팅 E2EE 배치 컷오버 게이트(`NORMAL_E2EE_ENABLED`).
 * flag OFF (기본) 상태에서는 기존 평문 `NormalChatThread` 가 그대로 라우팅되고,
 * flag 를 ON 으로 뒤집으면:
 *   • `secret=1` → SecretChatThread (비밀방 · 컷오버 무관)
 *   • conversation.type === 'group' → NormalGroupThreadE2ee (Sender Keys)
 *   • otherwise → NormalE2eeChatThread (1:1 Double Ratchet)
 *
 * ## P2-CD Step 4 · 정상 1:1 방 폐기
 *
 * 서버는 그룹만 반환한다. 정상 1:1 진입 시 route param `conversationId` 는 실제
 * 상대 user_id 다 (서버 방 없음). `summary` 는 정상 1:1 에서는 없음이 정상 · 이
 * 경우 그룹 아님으로 판정되어 NormalE2eeChatThread 로 라우팅.
 *
 * ## 비밀 1:1 방장별 방 분리 (2026-08-10)
 *
 * `secret=1` 이고 그룹이 아니면 route param `conversationId` 는 **방 id**(`sd_…`)다.
 * 방 id 는 sha256 해시라 **거기서 상대를 되꺼낼 수 없다** — 그래서 `peer` param 이
 * 필수 정보가 됐고, 없으면 방 기록 스토어(`useSecretPeerConversationsStore`)에서
 * 복원한다. 알림·검색·인앱 배너처럼 `peer` 를 안 싣는 진입 경로가 그 복원을 탄다.
 *
 * ⚠️ 복원은 **스레드 컴포넌트가** 한다 — 이 라우트는 훅을 하나도 쓰지 않는
 * 순수 dispatch 로 남긴다 (라우트 분기 스위트가 `jest.resetModules()` 로 모듈을
 * 새로 읽어 들이는데, 그러면 이 파일만 다른 React 인스턴스를 잡아 훅이 죽는다).
 *
 * ## 라우팅 분기 (Step 5)
 *
 * - `secret=1` · isNormalGroup=true (server summary=group)  → SecretE2eeGroupThread (roomId)
 * - `secret=1` · 그 외                                       → SecretE2eeChatThread (peerUserId)
 * - `secret !== 1` · isNormalGroup=true                     → NormalGroupThreadE2ee
 * - `secret !== 1` · 그 외                                   → NormalE2eeChatThread
 */
/**
 * 비밀방 관문에 "이 방 화면이 지금 보이는가" 를 붙인다. 방 위에 친구 프로필 · 그룹 정보를
 * 띄워 둔 채 모듈이 떨어지면 보던 화면에서 목록으로 끌려가지 않게 한다(`isFocused` 주석).
 * 포커스 구독은 비밀방에만 둔다 — 일반방 화면이 포커스가 바뀔 때마다 다시 그려지지 않게.
 */
function FocusAwareSecretModuleGate(props: Omit<SecretModuleGateProps, 'isFocused'>) {
  const isFocused = useIsFocused();
  return <SecretModuleGate {...props} isFocused={isFocused} />;
}

/**
 * 일반 1:1 스레드에 "이 방 화면이 지금 보이는가" 를 붙인다 (2026-11-01 · 모듈 보호). 방 위에 다른 화면을
 * 띄워 둔 동안 잠긴 메시지의 작성자 키를 요청하지 않게 — 백그라운드 30초 지우기와 같은 까닭. 포커스가
 * 바뀔 때만 다시 그려진다(말풍선 행은 따로 기억된다).
 */
function FocusAwareNormalE2eeChatThread(props: { conversationId: string; peer?: string }) {
  const isFocused = useIsFocused();
  return <NormalE2eeChatThread {...props} focused={isFocused} />;
}

/** 일반 단톡 스레드에도 "이 방 화면이 지금 보이는가" 를 붙인다 (2026-11-02 · 모듈 보호 · 1:1 과 같음). */
function FocusAwareNormalGroupThread(props: { conversationId: string }) {
  const isFocused = useIsFocused();
  return <NormalGroupThreadE2ee {...props} focused={isFocused} />;
}

export default function ChatRoomScreen() {
  const { conversationId, secret, peer } = useLocalSearchParams<{
    conversationId: string;
    secret?: string;
    peer?: string;
  }>();
  const roomId = conversationId ?? '';
  const router = useRouter();
  const username = useAuthStore((s) => s.username);
  const conversations = useConversations();
  const summary = conversations.data?.find((c) => c.conversation_id === roomId);
  const conversationType = (summary?.type ?? '').toLowerCase();
  const isNormalGroup = conversationType === 'group';
  // 비밀 그룹 판정 · **id 접두가 정본** (2026-08-06 감사 교훈 · 화면 상태·route
  // param 은 진입 경로마다 빠뜨릴 수 있다). 생성 직후 내비게이션이 `secret=1`
  // 없이 들어와 일반 그룹 화면으로 빠졌고, 그 화면은 K_author 봉인층 없이 v1
  // 으로 발신 → 수신측이 (올바르게) 거부해 비밀 그룹이 통째로 불통이었다.
  const isSecretGroupId = roomId.startsWith('sg_');
  /**
   * ⚠️ 비밀 **1:1** 도 같은 규율이다 — id 접두가 정본.
   *
   * 위 `sg_` 판정은 2026-08-06 에 같은 사고를 겪고 들어왔는데, 그때 `sd_`
   * 를 같이 넣지 않았다. 그래서 `secret=1` 없이 들어오는 경로(검색 · OS
   * 알림 · 인앱 배너 — 서버 summary 의 type 에 의존한다)로 비밀 1:1 방을 열면
   * **일반 1:1 스레드**로 빠졌다. 그 스레드는 `peerUserId = conversationId` 를
   * 전제하므로(정상 1:1 은 id 가 곧 peer) 방 id 를 상대 id 로 쓰게 되고,
   * `GET /prekeys/sd_...` 가 404 로 떨어져 **받는 건 되는데 보내지만 안 된다.**
   * (2026-08-22 에뮬 방 sd_c4fa3cef... 서버 로그에 404 2회 실측)
   */
  const isSecretDirectId = isSecretDirectRoomId(roomId);

  // Step 5 (2026-08-03) · 비밀 1:1 · 서버 방 · 폐기 · id 슬롯 자체가 · peerUserId. 진입
  // 경로 4개 중 3개 (검색 · OS 알림 · 인앱 배너) · 는 · route · peer · param · 을 · 안 넘긴다
  // — 채팅 목록만 넘김. secret 1:1 · 은 · id 슬롯 이 · peer 이므로 · peer param 이 없어도
  // conversationId · 로 · 복원. 정상 1:1 · 도 · Step 4 · 이후 · id=peer · 동일. secret group
  // · 은 · P2-E · 까지 · 서버 방 · summary · 로 · peer 복원 (그룹 · 다중 · 상대 · 있으므로
  // · 대표 peer · 목적은 · 스레드 UI · display · 힌트 · 용도).
  const peerFromSummary =
    summary?.participant_user_ids?.find((id) => id !== username && id !== '') ?? '';
  const resolvedPeer =
    peer !== undefined && peer !== ''
      ? peer
      : isSecretDirectRoomId(roomId)
        ? // 비밀 1:1 방 id 는 해시라 여기서 상대를 못 만든다 — 스레드가 방 기록에서
          // 복원한다 (파일 상단 주석 · `SecretE2eeChatThread` 의 peer 복원).
          peerFromSummary
        : secret === '1' && !isNormalGroup
          ? roomId // 옛 peer 축 id (하위 호환) — id 슬롯 자체가 peerUserId 였다.
          : peerFromSummary;

  if (isEpochRoomId(roomId)) {
    return (
      <SecretModuleGate onCancel={() => router.back()}>
        <EpochChatThread key={roomId} roomId={roomId} peerUserId={peer ?? ''} />
      </SecretModuleGate>
    );
  }

  if (secret === '1' || isSecretGroupId || isSecretDirectId) {
    if (SECRET_CHAT_OPTION_B_ENABLED) {
      const kind = isNormalGroup || isSecretGroupId ? 'group' : '1to1';
      console.log(
        '[chat-route] secret-option-b →',
        roomId,
        'kind:',
        kind,
        'peer:',
        resolvedPeer,
        'peerSource:',
        peer !== undefined && peer !== ''
          ? 'route'
          : secret === '1' && !isNormalGroup
            ? 'route-id-as-peer'
            : 'summary',
      );
      return (
        <FocusAwareSecretModuleGate
          // Step 5 · 비밀 1:1 · id 슬롯 = peer · SecretModuleGate · PIN 검사 · 는 · 원 · 서버
          // 방 id · 축이 · 아니라 · 대화 · 축 · 이므로 · id 를 · 그대로 · 넘겨도 · 안전.
          // 비밀 그룹은 · 여전히 · 서버 방 id 를 · 그대로 · 사용 (P2-E · 까지).
          roomId={roomId}
          onCancel={() => router.back()}
          // 방 안에서 모듈이 떨어지면 대화 목록으로 돌아간다 — 분리 안내 시트는 전역
          // 오버레이가 띄운다. `dismissTo` 인 이유는 `entry-routes` 주석(어느 탭에서
          // 들어왔든 목록에 도착). 로그아웃 정리 중에는 곧 로그인 화면으로 가므로 건드리지 않는다.
          onModuleLost={() => {
            if (useAuthStore.getState().signingOut) return;
            router.dismissTo(CHATS_LIST_ROUTE);
          }}
        >
          {isNormalGroup || isSecretGroupId ? (
            <SecretE2eeGroupThread conversationId={roomId} />
          ) : (
            // Step 5 · 비밀 1:1 · component · 은 · peerUserId · 만 · 소비 (component · 시그니처
            // · 갱신). conversationId · 는 · route · 라우팅 · 용 · 이지만 · peer 와 · 동일.
            <SecretE2eeChatThread roomId={roomId} peerUserId={resolvedPeer} />
          )}
        </FocusAwareSecretModuleGate>
      );
    }
    console.log('[chat-route] secret-legacy →', roomId);
    return <SecretChatThread roomId={roomId} peer={resolvedPeer} />;
  }
  // 일반방 비밀번호 게이트.
  //
  // ⚠️ 비밀방에는 씌우지 않는다 — `SecretModuleGate` 가 모듈 준비 후 **이미 PIN 을
  // 묻는다**. 위에 하나 더 얹으면 같은 비밀번호를 두 번 입력해야 들어가진다
  // (실제로 그렇게 만들었다가 걸렸다). 비밀방의 잠금은 그 게이트가 담당한다.
  if (NORMAL_E2EE_ENABLED) {
    if (isNormalGroup) {
      console.log('[chat-route] normal-group-e2ee →', roomId);
      return (
        <RoomPinGate conversationId={roomId}>
          <FocusAwareNormalGroupThread conversationId={roomId} />
        </RoomPinGate>
      );
    }
    console.log('[chat-route] normal-1to1-e2ee →', roomId, 'type:', conversationType);
    return (
      <RoomPinGate conversationId={roomId}>
        {/* ⚠️ `peer` 를 반드시 같이 넘긴다. 일반 1:1 스레드는 상대 id 가 곧 메시지
            저장 키인데, 예전엔 이 prop 이 없어서 스레드가 대화 목록에서만 상대를
            찾았다. 상대가 방금 만든 방으로 알림·검색을 타고 바로 들어오면 목록에
            그 방이 아직 없어 peer 가 '' 이 되고, **도착해서 저장까지 끝난 메시지가
            화면에 하나도 안 뜬다**(전송도 조용히 no-op). 비밀 스레드는 이미 같은
            이유로 이 prop 을 받고 있었다. */}
        <FocusAwareNormalE2eeChatThread conversationId={roomId} peer={resolvedPeer} />
      </RoomPinGate>
    );
  }
  console.log('[chat-route] legacy-plaintext →', roomId, 'FLAG_OFF');
  return (
    <RoomPinGate conversationId={roomId}>
      <NormalChatThread roomId={roomId} />
    </RoomPinGate>
  );
}
