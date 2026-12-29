import { cleanup, render } from '@testing-library/react-native';
import React, { type ReactElement } from 'react';

/**
 * 비밀 그룹 진입 · PIN 게이트 회귀 방어.
 *
 * ⚠️ (main 발 원본) 옛 `/secret-group/[conversationId]` 라우트는 `<SecretModuleGate>`
 * 를 **`roomId` 없이** 렌더하고 있었다. 게이트는
 * `gated = roomId !== undefined && roomId !== ''` 일 때만 방별 PIN 을 검사하므로
 * (SecretModuleGate.tsx), 비밀 그룹방은 PIN 검사가 통째로 빠져 있었다. PIN 설정 UI
 * 는 그룹에도 열려 있고 목록에 자물쇠도 떠서 사용자는 잠갔다고 믿는데 실제로는
 * 무검사 통과였다. 한 줄(prop 하나) 안 넘겨서 생긴 구멍이고 다시 생기기 쉬우므로,
 * "라우트가 게이트에 무엇을 넘기는지" 를 직접 못 박는다.
 *
 * ## Signal-parity 통합 이후 포팅 (2026-08-08)
 *
 * 전용 라우트 `app/(app)/secret-group/` 와 레거시 `SecretGroupChatThread` 는 폐기됐고,
 * 비밀 그룹 진입은 통합 `/chat/[conversationId]` 가 담당한다 — `secret=1` 또는
 * `sg_` id 접두(2026-08-06 감사 · id 접두가 정본)로 비밀 그룹 판정 후
 * `SecretModuleGate(roomId)` 아래에 `SecretE2eeGroupThread` 를 렌더한다. 이 스위트는
 * 같은 회귀(게이트에 roomId 누락 → PIN 무검사 통과)를 통합 라우트에 대고 못 박는다.
 * chat-route-dispatch 스위트는 게이트를 children 통과 Fragment 로 mock 해서 분기만
 * 보므로, 게이트 prop 배선은 여기가 유일한 커버리지다.
 *
 * 검증 방식은 chat-route-dispatch 스위트와 같다 — 하위 트리는 sentinel 로 mock 하고
 * 라우트가 넘긴 prop 만 본다. 특히 스레드는 반드시 mock 해야 한다: 실제
 * `SecretE2eeGroupThread` 는 useQuery 계열 훅을 들고 있어 QueryClientProvider 없이
 * 렌더하면 스위트가 통째로 죽는다(여기서 provider 를 새로 씌우지 않는 이유).
 */

// 게이트는 children 을 그대로 통과시키되, 라우트가 넘긴 roomId 를 노출한다.
// PIN 게이트가 실제로 켜지는 조건이 곧 `roomId` 가 비어 있지 않은 것이므로,
// 이 값이 단언 대상이다.
const mockGateProps: { current: { roomId?: string; onCancel?: () => void } } = { current: {} };
jest.mock('@/features/module/option-b/SecretModuleGate', () => ({
  SecretModuleGate: (p: { children: React.ReactNode; roomId?: string; onCancel?: () => void }) => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const React = require('react') as typeof import('react');
    const { View } = require('react-native') as typeof import('react-native');
    mockGateProps.current = {
      ...(p.roomId !== undefined && { roomId: p.roomId }),
      ...(p.onCancel !== undefined && { onCancel: p.onCancel }),
    };
    return React.createElement(View, { testID: 'secret-module-gate' }, p.children);
  },
}));

jest.mock('@/features/module/option-b/components/secret-group-thread-e2ee', () => ({
  SecretE2eeGroupThread: (p: { conversationId: string }) => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const React = require('react') as typeof import('react');
    const { Text } = require('react-native') as typeof import('react-native');
    return React.createElement(
      Text,
      { testID: 'sentinel-secret-option-b-group' },
      `SECRET-GROUP:${p.conversationId}`,
    );
  },
}));

// 통합 라우트가 import 하는 나머지 스레드/게이트도 sentinel 로 잘라낸다 — 이
// 스위트는 비밀 그룹 → 게이트 배선만 본다 (다른 분기는 chat-route-dispatch 담당).
jest.mock('@/features/module/option-b/components/secret-chat-thread-e2ee', () => ({
  SecretE2eeChatThread: (_p: { peerUserId: string }) => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const React = require('react') as typeof import('react');
    const { Text } = require('react-native') as typeof import('react-native');
    return React.createElement(Text, { testID: 'sentinel-secret-option-b-1to1' }, '1TO1');
  },
}));
jest.mock('@/features/chats/components/normal-chat-thread', () => ({
  NormalChatThread: (_p: { roomId: string }) => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const React = require('react') as typeof import('react');
    const { Text } = require('react-native') as typeof import('react-native');
    return React.createElement(Text, { testID: 'sentinel-normal-plain' }, 'PLAIN');
  },
}));
jest.mock('@/features/chats/components/normal-chat-thread-e2ee', () => ({
  NormalE2eeChatThread: (_p: { conversationId: string }) => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const React = require('react') as typeof import('react');
    const { Text } = require('react-native') as typeof import('react-native');
    return React.createElement(Text, { testID: 'sentinel-normal-e2ee' }, 'E2EE');
  },
}));
jest.mock('@/features/chats/components/normal-group-thread-e2ee', () => ({
  NormalGroupThreadE2ee: (_p: { conversationId: string }) => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const React = require('react') as typeof import('react');
    const { Text } = require('react-native') as typeof import('react-native');
    return React.createElement(Text, { testID: 'sentinel-normal-group-e2ee' }, 'GROUP-E2EE');
  },
}));
jest.mock('@/features/chats/components/room-pin-gate', () => ({
  RoomPinGate: ({ children }: { children: React.ReactNode }) => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const React = require('react') as typeof import('react');
    const { View } = require('react-native') as typeof import('react-native');
    return React.createElement(View, { testID: 'room-pin-gate' }, children);
  },
}));

// Option B flag OFF 폴백 — flag OFF 분기가 살아 있는지만 확인하므로 sentinel 로 충분.
// (레거시 SecretGroupChatThread 는 폐기 · OFF 폴백은 이제 SecretChatThread 하나다.)
jest.mock('@/features/chats/components/secret-chat-thread', () => ({
  SecretChatThread: (_p: { roomId: string; peer: string }) => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const React = require('react') as typeof import('react');
    const { Text } = require('react-native') as typeof import('react-native');
    return React.createElement(Text, { testID: 'sentinel-secret-legacy' }, 'LEGACY');
  },
}));

// useConversations — 비밀 그룹 판정(`type === 'group'`) 과 peer 복원에 쓰인다.
const mockConversationType = { current: 'group' as string };
jest.mock('@/api/hooks/useConversations', () => ({
  useConversations: () => ({
    data: [
      {
        conversation_id: 'g_secret_1',
        type: mockConversationType.current,
        participant_user_ids: ['me', 'bob'],
      },
    ],
  }),
}));

jest.mock('@/store/auth-store', () => ({
  useAuthStore: (selector: (s: { username: string }) => unknown) => selector({ username: 'me' }),
}));

const mockParams: { conversationId?: string; secret?: string; peer?: string } = {};
const mockBack = jest.fn();
jest.mock('expo-router', () => ({
  useIsFocused: () => true,
  useLocalSearchParams: () => mockParams,
  useRouter: () => ({ back: mockBack }),
}));

jest.mock('@/features/chats/normal-e2ee-flag', () => ({
  NORMAL_E2EE_ENABLED: false,
}));
jest.mock('@/features/module/option-b/secret-chat-option-b-flag', () => ({
  SECRET_CHAT_OPTION_B_ENABLED: true,
}));

function loadRoute(): (props: unknown) => ReactElement {
  const mod = jest.requireActual('@/app/(app)/chat/[conversationId]') as {
    default: (props: unknown) => ReactElement;
  };
  return mod.default;
}

function setSecretOptionBFlag(value: boolean): void {
  jest.doMock('@/features/module/option-b/secret-chat-option-b-flag', () => ({
    SECRET_CHAT_OPTION_B_ENABLED: value,
  }));
}

beforeEach(() => {
  mockParams.conversationId = 'g_secret_1';
  mockParams.secret = '1';
  mockParams.peer = undefined;
  mockConversationType.current = 'group';
  mockGateProps.current = {};
  mockBack.mockClear();
  jest.resetModules();
});

afterEach(() => {
  cleanup();
});

describe('비밀 그룹 진입 (통합 /chat 라우트) · PIN 게이트', () => {
  it('SecretModuleGate 에 roomId 를 넘긴다 — 이게 PIN 검사를 켜는 유일한 스위치다', async () => {
    setSecretOptionBFlag(true);
    const Route = loadRoute();
    const view = await render(<Route />);
    expect(view.queryByTestId('secret-module-gate')).not.toBeNull();
    expect(mockGateProps.current.roomId).toBe('g_secret_1');
    // 빈 문자열도 게이트에서는 "PIN 검사 안 함" 과 같으므로 명시적으로 막는다.
    expect(mockGateProps.current.roomId).not.toBe('');
  });

  it('PIN 취소 시 뒤로가기를 준다 — onCancel 이 없으면 방 안에 갇힌다', async () => {
    setSecretOptionBFlag(true);
    const Route = loadRoute();
    await render(<Route />);
    expect(mockGateProps.current.onCancel).toBeDefined();
    mockGateProps.current.onCancel?.();
    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  it('게이트 아래에 비밀 그룹 스레드를 같은 conversationId 로 렌더한다', async () => {
    setSecretOptionBFlag(true);
    const Route = loadRoute();
    const view = await render(<Route />);
    expect(view.getByTestId('sentinel-secret-option-b-group')).toHaveTextContent(
      'SECRET-GROUP:g_secret_1',
    );
  });

  it('sg_ 접두 진입은 secret param·summary 없이도 게이트+그룹 스레드다 (id 접두가 정본)', async () => {
    // 2026-08-06 감사 회귀 방어: 생성 직후 내비게이션이 `secret=1` 없이 들어와도
    // sg_ 접두만으로 비밀 그룹 판정 — 게이트(=PIN 검사)를 건너뛰면 안 된다.
    setSecretOptionBFlag(true);
    mockParams.conversationId = 'sg_secret_9';
    mockParams.secret = undefined;
    const Route = loadRoute();
    const view = await render(<Route />);
    expect(view.queryByTestId('secret-module-gate')).not.toBeNull();
    expect(mockGateProps.current.roomId).toBe('sg_secret_9');
    expect(view.getByTestId('sentinel-secret-option-b-group')).toHaveTextContent(
      'SECRET-GROUP:sg_secret_9',
    );
    expect(view.queryByTestId('room-pin-gate')).toBeNull();
  });

  it('Option B flag 가 꺼지면 레거시 비밀 스레드로 (게이트 없음) — 기존 분기 유지', async () => {
    setSecretOptionBFlag(false);
    const Route = loadRoute();
    const view = await render(<Route />);
    expect(view.queryByTestId('sentinel-secret-legacy')).not.toBeNull();
    expect(view.queryByTestId('secret-module-gate')).toBeNull();
  });
});
