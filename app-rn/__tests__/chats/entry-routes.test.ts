import {
  NEW_CONVERSATION_ROUTE,
  conversationOpenRoute,
  friendNormalChatRoute,
} from '@/features/chats/entry-routes';

describe('conversation entry routes', () => {
  it('chats "새 대화" opens the NewConversation modal', () => {
    expect(NEW_CONVERSATION_ROUTE).toBe('/new-conversation');
  });

  it('FriendProfile normal action opens the created chat room', () => {
    expect(friendNormalChatRoute('c_42')).toEqual({
      pathname: '/chat/[conversationId]',
      params: { conversationId: 'c_42' },
    });
  });

  // Secret entry no longer has a pure route helper: it must create the room
  // (key + ECIES wraps) first, then navigate with the real conversation_id
  // (see useStartSecretConversation + conversationRoute('secret', …)).
});

describe('conversationOpenRoute (re-enter an existing conversation from list/search)', () => {
  // Option B 이관: 비밀방 진입이 `/gate`(LockedRoomGate) 에서 `/chat?secret=1` 로
  // 바뀌었다. 옛 게이트는 `unlockConversation`(레거시 wrapped_room_key 언랩)을
  // 강제하는데 Option B 는 K_author 기반이라 그 경로가 100% 실패한다.
  // ⚠️ 라우트는 바뀌었어도 **잠금은 사라지면 안 된다** — 옛 게이트가 들고 있던
  // 두 관문 중 모듈 언랩은 SecretModuleGate 가, 방별 PIN 은 같은 게이트의
  // roomId prop 이 이어받는다. PIN 강제 자체는 SecretModuleGate.test.tsx 가 지킨다.
  it('routes a secret room to the secret-gated chat screen (re-entry, no created=1)', () => {
    expect(conversationOpenRoute('c_secret', true)).toEqual({
      pathname: '/chat/[conversationId]',
      params: { conversationId: 'c_secret', secret: '1' },
    });
  });

  it('opens a normal room directly', () => {
    expect(conversationOpenRoute('c_normal', false)).toEqual({
      pathname: '/chat/[conversationId]',
      params: { conversationId: 'c_normal' },
    });
  });

  it('always marks a secret room with secret=1 so the route mounts the gate, never the plaintext thread', () => {
    // `secret` 이 빠지면 /chat 라우터가 일반 스레드를 마운트한다 — 복호화도 안 되고
    // 게이트(모듈+PIN)도 통째로 우회된다. 이 파라미터가 유일한 분기 근거다.
    const secretRoute = conversationOpenRoute('c_secret', true) as {
      params: Record<string, string>;
    };
    expect(secretRoute.params.secret).toBe('1');
  });

  it('sd_ · sg_ 방은 호출자가 isSecret=false 를 넘겨도 secret=1 로 열린다', () => {
    // ⚠️ 회귀 (2026-08-22 실측): 호출자들은 isSecret 을 **서버 summary 의 type** 에서
    // 도출한다. 그 type 이 비밀임을 항상 말해 준다는 보장이 없어서, 비밀 1:1 방이
    // secret 없이 열렸고 → 일반 1:1 스레드(peerUserId = conversationId) 가 떴고 →
    // `GET /prekeys/sd_...` 404 → 받는 건 되는데 보내지만 안 됐다.
    //
    // 진입 경로가 네 개(목록 · 검색 · OS 알림 · 인앱 배너)라 각자 고치면 또 빠진다 —
    // 모두가 지나가는 이 헬퍼가 막는다.
    const sd = conversationOpenRoute(
      'sd_c4fa3cef349bbe7ad46ea7db20c5407aa3b2bcd6844fd875c4631e9c55f39d5b',
      false,
    ) as {
      params: Record<string, string>;
    };
    expect(sd.params.secret).toBe('1');

    const sg = conversationOpenRoute(
      'sg_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      false,
    ) as {
      params: Record<string, string>;
    };
    expect(sg.params.secret).toBe('1');
  });

  it('P2-E 이관 이후 · isSecretGroup 파라미터는 무시되고 정상 그룹과 동일하게 열린다', () => {
    // legacy `/secret-group/[id]` 라우트는 P2-E 착수 시 삭제됐다. `isSecretGroup=true`
    // 를 넘겨도 정상 그룹과 동일한 `/chat/[id]` 로 열린다 (P2-E 로 K_author 재봉인
    // 층이 배선되면 그때 sg_ 접두어 감지 후 별도 gate 로 재분기).
    expect(conversationOpenRoute('c_sg', false, true)).toEqual({
      pathname: '/chat/[conversationId]',
      params: { conversationId: 'c_sg' },
    });
  });
});
