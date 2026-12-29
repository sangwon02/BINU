/**
 * Pure conversation-start logic, ported from the legacy NewConversation /
 * FriendPicker flow + `createDirectConversationRequest`. React-free so it is
 * unit-testable without rendering (RNTL + React 19 can't render — see #16).
 *
 * P2-CD Step 4 · 정상 1:1 방 개념 폐기. 서버 `POST /conversations/direct` 은 410
 * 이고 · 정상 1:1 은 이제 서버 방 없이 peerUserId 만으로 시작한다. 이 파일에서
 * normal 케이스 (`buildLegacyDirectRoomName` · `buildDirectConversationBody` 의
 * normal branch) 는 제거했다.
 *
 * P2-CD Step 5 (2026-08-03) · secret 1:1 도 서버 방 개념 폐기 — 시작은
 * `use-start-secret-conversation.ts` (mintKAuthor + acquireMyKAuthor · 서버 방
 * 없음) 가 담당한다. 서버는 `/conversations/direct` 를 type 무관 무조건 410 Gone
 * 으로 돌려주므로, secret 전용으로 남아 있던 `buildSecretDirectConversationBody`
 * · `SecretWraps` · `SecretDirectConversationBody` · `DirectConversationOptions`
 * 와 유일 호출부였던 `useCreateSecretDirectConversation` 훅은 2026-08-08 제거.
 */

import type { Href } from 'expo-router';

export const NEW_CONVERSATION_MODE = {
  normal: 'normal',
  secret: 'secret',
  // 비밀 그룹 · P2-E · 재도입 (2026-08-05):
  //   - 정상 그룹 · 흐름 · 재사용 (rooms + 봉인 GroupState)
  //   - 다른 점 · Group ID prefix · `sg_` (`generateGroupIdentity('sg')`)
  //   - 앱 · sg_ 접두 · 감지 · K_author · 재봉인 층 · 자동 활성
  //   - 서버 · 그대로 · 봉인 · 서버 opaque · relay
  secretGroup: 'secret_group',
} as const;
export type NewConversationMode =
  (typeof NEW_CONVERSATION_MODE)[keyof typeof NEW_CONVERSATION_MODE];

/** Coerce a route param (`[mode]`) into a known mode (defaults to normal). */
export function parseMode(raw: string | undefined): NewConversationMode {
  return raw === NEW_CONVERSATION_MODE.secret
    ? NEW_CONVERSATION_MODE.secret
    : NEW_CONVERSATION_MODE.normal;
}

/**
 * Where to go after a conversation is CREATED: normal → ChatRoom, secret →
 * `/chat?secret=1` (SecretModuleGate — the legacy LockedRoomGate `/gate` screen
 * was retired in the Option B cutover and is now a redirect stub). `id` is
 * always the real created `conversation_id` (never a friendId) so the gate,
 * store keys, /chat and server calls stay consistent. For secret, `peer` (the
 * friend) is carried for context-gate display.
 */
export function conversationRoute(mode: NewConversationMode, id: string, peer?: string): Href {
  if (mode === NEW_CONVERSATION_MODE.secret) {
    // ⚠️ Option B 이관 · 옛 /gate 는 · SoftwareModuleSession.unlockConversation ·
    // (레거시 · wrapped_room_key_for_me · 언랩) · 을 · 강제 · Option B · 는 · 이
    // 방식 · 안 · 씀 (K_author · 는 · TRNG · in-module · 민팅 · + · K_seal · vault
    // · 로 · 직접 · 개폐) · "내 방 키 언랩에 실패" · 를 · 100% · 유발. Option B ·
    // 는 · /chat 으로 · 직접 · 진입 · 하면 · SecretModuleGate · 가 · phase='ready'
    // · 만 · 확인 · 후 · SecretE2eeChatThread · 렌더. Phase 3 · 롤백: 아래 · return
    // · 을 · 원 gate 라우팅 · 으로 · 복원.
    return {
      pathname: '/chat/[conversationId]',
      params: peer
        ? { conversationId: id, secret: '1', peer }
        : { conversationId: id, secret: '1' },
    };
  }
  return { pathname: '/chat/[conversationId]', params: { conversationId: id } };
}
