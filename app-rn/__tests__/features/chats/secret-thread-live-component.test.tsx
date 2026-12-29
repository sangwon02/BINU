import { cleanup, render } from '@testing-library/react-native';
import React from 'react';

/**
 * 비밀 채팅 방 화면의 **살아있는 컴포넌트**를 못 박는 가드 (2026-08-09).
 *
 * ## 왜 이 스위트가 따로 있나
 *
 * `chat-route-dispatch.test.tsx` 는 `SECRET_CHAT_OPTION_B_ENABLED` 를 **mock 으로
 * 갈아끼우며** 양쪽 분기를 다 본다. 그래서 그 스위트는 "flag 가 꺼지면 레거시가
 * 뜬다" 는 것만 증명할 뿐, **실제 출고 빌드가 무엇을 그리는지는 증명하지 않는다.**
 *
 * 그 틈으로 실제 버그가 빠져나갔다: 비밀 1:1 방장 배지를 고친다며 레거시
 * `secret-chat-thread.tsx` 의 헤더를 수정했는데, 출고 flag 는 `true as const` 라
 * 그 컴포넌트는 렌더되지 않는다 — 프로덕션 화면은 1픽셀도 안 변했고 CI 는 전부
 * 초록이었다.
 *
 * 그래서 이 스위트는 **flag 를 절대 mock 하지 않는다.** 스레드 컴포넌트만 sentinel
 * 로 바꿔 두고, 라우트가 실제 flag 값으로 어디에 내려가는지를 본다. 비밀방 UI 를
 * 고치러 온 사람이 파일을 잘못 열면 여기가 근거를 들고 막아선다.
 *
 * ⚠️ RNTL v14 에서 `render` 는 async 다 — await 필수.
 */

// 스레드 컴포넌트만 sentinel 로. flag(`secret-chat-option-b-flag`)는 **의도적으로
// mock 하지 않는다** — 이 스위트의 존재 이유가 실제 값 검증이다.
jest.mock('@/features/chats/components/secret-chat-thread', () => ({
  SecretChatThread: (_p: { roomId: string; peer: string }) => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const React = require('react') as typeof import('react');
    const { Text } = require('react-native') as typeof import('react-native');
    return React.createElement(Text, { testID: 'sentinel-legacy-secret' }, 'LEGACY-SECRET');
  },
}));
jest.mock('@/features/module/option-b/components/secret-chat-thread-e2ee', () => ({
  SecretE2eeChatThread: (p: { peerUserId: string }) => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const React = require('react') as typeof import('react');
    const { Text } = require('react-native') as typeof import('react-native');
    return React.createElement(
      Text,
      { testID: 'sentinel-live-secret-1to1' },
      `LIVE-1TO1:${p.peerUserId}`,
    );
  },
}));
jest.mock('@/features/module/option-b/components/secret-group-thread-e2ee', () => ({
  SecretE2eeGroupThread: (_p: { conversationId: string }) => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const React = require('react') as typeof import('react');
    const { Text } = require('react-native') as typeof import('react-native');
    return React.createElement(Text, { testID: 'sentinel-live-secret-group' }, 'LIVE-GROUP');
  },
}));
// 비밀 분기와 무관한 일반 스레드들 — 무거운 하위 트리를 끌고 오지 않도록 sentinel.
jest.mock('@/features/chats/components/normal-chat-thread', () => ({
  NormalChatThread: () => null,
}));
jest.mock('@/features/chats/components/normal-chat-thread-e2ee', () => ({
  NormalE2eeChatThread: () => null,
}));
jest.mock('@/features/chats/components/normal-group-thread-e2ee', () => ({
  NormalGroupThreadE2ee: () => null,
}));
jest.mock('@/features/chats/components/room-pin-gate', () => ({
  RoomPinGate: ({ children }: { children: React.ReactNode }) => children,
}));
// 모듈 게이트는 children 통과 — PIN 판정은 별도 스위트 담당.
jest.mock('@/features/module/option-b/SecretModuleGate', () => ({
  SecretModuleGate: ({ children }: { children: React.ReactNode }) => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const React = require('react') as typeof import('react');
    return React.createElement(React.Fragment, null, children);
  },
}));

const mockConversations: { current: unknown[] } = { current: [] };
jest.mock('@/api/hooks/useConversations', () => ({
  useConversations: () => ({ data: mockConversations.current }),
}));
jest.mock('@/store/auth-store', () => ({
  useAuthStore: (selector: (s: { username: string }) => unknown) => selector({ username: 'test1' }),
}));

const mockParams: { conversationId?: string; secret?: string; peer?: string } = {};
jest.mock('expo-router', () => ({
  useIsFocused: () => true,
  useLocalSearchParams: () => mockParams,
  useRouter: () => ({ back: jest.fn(), push: jest.fn() }),
}));

// flag 와 라우트는 mock 선언 이후에 로드한다 (jest.mock 호이스팅 규율).
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { SECRET_CHAT_OPTION_B_ENABLED } =
  require('@/features/module/option-b/secret-chat-option-b-flag') as {
    SECRET_CHAT_OPTION_B_ENABLED: boolean;
  };
// eslint-disable-next-line @typescript-eslint/no-var-requires
const ChatRoomScreen = (require('@/app/(app)/chat/[conversationId]') as { default: () => unknown })
  .default as () => React.ReactElement;

beforeEach(() => {
  mockParams.conversationId = 'test3';
  mockParams.secret = undefined;
  mockParams.peer = undefined;
  mockConversations.current = [];
});

afterEach(() => {
  cleanup();
});

describe('비밀 채팅 · 살아있는 방 컴포넌트 (실제 flag)', () => {
  it('출고 flag 는 Option B 가 켜져 있다 — 레거시 SecretChatThread 는 프로덕션 경로가 아니다', () => {
    // 이 값이 false 로 바뀌는 순간 아래 두 케이스의 의미도 뒤집힌다. 그때는
    // secret-chat-thread.tsx 의 "프로덕션 경로 아님" 배너부터 걷어내야 한다.
    expect(SECRET_CHAT_OPTION_B_ENABLED).toBe(true);
  });

  it('⛔ 회귀: secret=1 비밀 1:1 은 SecretE2eeChatThread 가 렌더된다 (레거시 아님)', async () => {
    // 방장 배지처럼 "방 안 헤더" 를 고치는 작업은 전부 이 컴포넌트로 가야 한다.
    // 레거시 secret-chat-thread.tsx 를 고치면 프로덕션 화면은 안 변한다.
    mockParams.secret = '1';
    mockParams.conversationId = 'test3';

    const view = await render(<ChatRoomScreen />);

    expect(view.queryByTestId('sentinel-live-secret-1to1')).not.toBeNull();
    expect(view.queryByTestId('sentinel-legacy-secret')).toBeNull();
  });

  it('secret=1 비밀 1:1 은 peer 축 id 를 그대로 넘긴다 — 목록 배지와 같은 키(createdBy 조회축)', async () => {
    // P2-CD Step 5 이후 비밀 1:1 의 대화 id ≡ peerUserId 다. 방 안에서 방장 정보를
    // 쓸 일이 생기면 목록과 **같은 키**로 secret-peer-conversations-store 를 조회할
    // 수 있어야 하므로, 라우트가 그 축을 보존하는지 여기서 함께 못 박는다.
    mockParams.secret = '1';
    mockParams.conversationId = 'test3';

    const view = await render(<ChatRoomScreen />);

    expect(view.getByTestId('sentinel-live-secret-1to1')).toHaveTextContent('LIVE-1TO1:test3');
  });

  it('sg_ 비밀 그룹도 레거시로 새지 않는다 — Option B 그룹 스레드', async () => {
    mockParams.secret = '1';
    mockParams.conversationId = 'sg_abc';

    const view = await render(<ChatRoomScreen />);

    expect(view.queryByTestId('sentinel-live-secret-group')).not.toBeNull();
    expect(view.queryByTestId('sentinel-legacy-secret')).toBeNull();
  });
});
