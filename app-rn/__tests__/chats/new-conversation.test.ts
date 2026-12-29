import {
  NEW_CONVERSATION_MODE,
  conversationRoute,
  parseMode,
} from '@/features/chats/new-conversation';

describe('parseMode', () => {
  it('recognizes secret, defaults everything else to normal', () => {
    expect(parseMode('secret')).toBe(NEW_CONVERSATION_MODE.secret);
    expect(parseMode('normal')).toBe(NEW_CONVERSATION_MODE.normal);
    expect(parseMode(undefined)).toBe(NEW_CONVERSATION_MODE.normal);
    expect(parseMode('garbage')).toBe(NEW_CONVERSATION_MODE.normal);
  });
});

// buildSecretDirectConversationBody 테스트는 P2-CD Step 5 정리(2026-08-08)로 제거
// — 빌더·훅(useCreateSecretDirectConversation)이 410 폐기 endpoint 전용 죽은 코드
// 였다. 비밀 1:1 시작은 use-start-secret-conversation.ts 가 담당한다(서버 방 없음).

describe('conversationRoute', () => {
  // Option B 이관: 비밀방은 `/gate` 대신 `/chat?secret=1` 로 진입하고
  // SecretModuleGate(모듈 phase + 방별 PIN)가 관문을 이어받는다. 옛 `created=1`
  // 은 레거시 게이트의 "생성 직후라 provisioning 생략" 신호였는데, Option B 는
  // 생성 경로와 재진입 경로가 동일해서 더는 쓰지 않는다.
  //
  // P2-CD Step 4 · normal 은 서버 방이 없으므로 route param `conversationId` 에는
  // 실제로 peerUserId 를 담아 진입한다 (여기서는 형식만 검증 · 값은 caller 결정).
  it('normal → ChatRoom, secret → secret-gated ChatRoom (created conversation id + peer)', () => {
    expect(conversationRoute('normal', 'c1')).toEqual({
      pathname: '/chat/[conversationId]',
      params: { conversationId: 'c1' },
    });
    expect(conversationRoute('secret', 'c1', 'bob')).toEqual({
      pathname: '/chat/[conversationId]',
      params: { conversationId: 'c1', peer: 'bob', secret: '1' },
    });
    expect(conversationRoute('secret', 'c1')).toEqual({
      pathname: '/chat/[conversationId]',
      params: { conversationId: 'c1', secret: '1' },
    });
  });
});
