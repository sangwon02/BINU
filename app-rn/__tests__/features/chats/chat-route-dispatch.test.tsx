import { cleanup, render } from '@testing-library/react-native';
import React, { type ReactElement } from 'react';
import { Text } from 'react-native';

/**
 * Phase 1 M9 · B2 — chat route dispatch guard.
 *
 * `/chat/[conversationId]` 는 3-way dispatch:
 *   1. `secret=1` → SecretChatThread (feature-flag 와 무관).
 *   2. `NORMAL_E2EE_ENABLED === true` → NormalE2eeChatThread.
 *   3. 그 외 → 기존 (평문) NormalChatThread — 배치 컷오버 전 사용자 경로 유지.
 *
 * 각 스레드 컴포넌트는 sentinel 문자열만 렌더하도록 mock 하여 dispatch 자체만
 * 검증한다 — 하위 트리의 hook 배선은 별도 스레드 테스트가 담당한다.
 */

// Sentinel-mocks: 각 스레드가 어떤 문자열을 렌더했는지로 dispatch 를 확정한다.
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
jest.mock('@/features/chats/components/secret-chat-thread', () => ({
  SecretChatThread: (_p: { roomId: string; peer: string }) => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const React = require('react') as typeof import('react');
    const { Text } = require('react-native') as typeof import('react-native');
    return React.createElement(Text, { testID: 'sentinel-secret' }, 'SECRET');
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
// 방 비밀번호 게이트도 children 통과로 mock — 이 스위트는 라우트 분기만 본다.
// 게이트 자체(잠금 판정·fail-closed)는 chat-preview/room-lock 테스트가 담당한다.
jest.mock('@/features/chats/components/room-pin-gate', () => ({
  RoomPinGate: ({ children }: { children: React.ReactNode }) => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const React = require('react') as typeof import('react');
    const { View } = require('react-native') as typeof import('react-native');
    // testID 로 "이 방에 PIN 게이트가 몇 겹 씌워졌는지" 를 셀 수 있게 한다.
    return React.createElement(View, { testID: 'room-pin-gate' }, children);
  },
}));

// Option B · sentinels · SecretModuleGate 는 · children · 항상 렌더 하도록 · mock.
jest.mock('@/features/module/option-b/SecretModuleGate', () => ({
  SecretModuleGate: ({ children }: { children: React.ReactNode }) => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const React = require('react') as typeof import('react');
    return React.createElement(React.Fragment, null, children);
  },
}));
jest.mock('@/features/module/option-b/components/secret-chat-thread-e2ee', () => ({
  // peerUserId 를 그대로 노출한다 — 빈 peer 는 handleSend 가 조용히 return 해서 전송도
  // 화면 표시도 안 되는 버그로 이어지므로, 라우트가 무엇을 넘기는지 검증해야 한다.
  // Step 5 (2026-08-03) · component · 시그니처 · `{peerUserId}` · (peer 축 재배선).
  SecretE2eeChatThread: (p: { peerUserId: string }) => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const React = require('react') as typeof import('react');
    const { Text } = require('react-native') as typeof import('react-native');
    return React.createElement(
      Text,
      { testID: 'sentinel-secret-option-b' },
      `SECRET-OPTION-B:${p.peerUserId}`,
    );
  },
}));
jest.mock('@/features/module/option-b/components/secret-group-thread-e2ee', () => ({
  SecretE2eeGroupThread: (_p: { conversationId: string }) => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const React = require('react') as typeof import('react');
    const { Text } = require('react-native') as typeof import('react-native');
    return React.createElement(
      Text,
      { testID: 'sentinel-secret-option-b-group' },
      'SECRET-OPTION-B-GROUP',
    );
  },
}));

// useConversations mock — controls the resolved conversation `type` for each case.
// `participant_user_ids` 도 싣는다 — 라우트가 peer 라우트 param 이 없을 때 여기서
// 상대를 복구하기 때문 (검색·알림·배너 진입은 peer 를 안 넘긴다).
const mockConversationType = { current: 'normal' as string };
const mockParticipants: { current: string[] } = { current: [] };
jest.mock('@/api/hooks/useConversations', () => ({
  useConversations: () => ({
    data: [
      {
        // 서버 요약은 지금 열리는 방을 따라간다 — 예전에는 'r_test' 가 박혀 있어
        // 다른 방 id 를 쓰는 case 가 요약을 못 찾고 peer 가 항상 '' 이었다.
        conversation_id: mockParams.conversationId,
        type: mockConversationType.current,
        participant_user_ids: mockParticipants.current,
      },
    ],
  }),
}));

jest.mock('@/store/auth-store', () => ({
  useAuthStore: (selector: (s: { username: string }) => unknown) => selector({ username: 'me' }),
}));

const mockParams: {
  conversationId?: string;
  secret?: string;
  peer?: string;
} = {};

// 라우트가 SecretModuleGate 의 PIN 취소를 router.back() 으로 넘기므로 useRouter 도 필요.
const mockBack = jest.fn();
jest.mock('expo-router', () => ({
  useIsFocused: () => true,
  useLocalSearchParams: () => mockParams,
  useRouter: () => ({ back: mockBack }),
}));

// Feature-flag mock — 각 case 가 값을 갈아끼운다. 상수는 `const` 이지만 module
// 수준에서 mock 하면 dispatch 가 여기 값을 그대로 읽는다.
jest.mock('@/features/chats/normal-e2ee-flag', () => ({
  NORMAL_E2EE_ENABLED: false,
}));
jest.mock('@/features/module/option-b/secret-chat-option-b-flag', () => ({
  SECRET_CHAT_OPTION_B_ENABLED: false,
}));

// Re-require the route module for each case so the flag value we set below is
// captured on that dispatch's module load.
function loadRoute(): (props: unknown) => ReactElement {
  jest.isolateModules(() => {
    // Force re-eval on next require.
  });
  const mod = jest.requireActual('@/app/(app)/chat/[conversationId]') as {
    default: (props: unknown) => ReactElement;
  };
  return mod.default;
}

function setFlag(value: boolean): void {
  jest.doMock('@/features/chats/normal-e2ee-flag', () => ({
    NORMAL_E2EE_ENABLED: value,
  }));
}

function setSecretOptionBFlag(value: boolean): void {
  jest.doMock('@/features/module/option-b/secret-chat-option-b-flag', () => ({
    SECRET_CHAT_OPTION_B_ENABLED: value,
  }));
}

beforeEach(() => {
  mockParams.conversationId = 'r_test';
  mockParams.secret = undefined;
  mockParams.peer = undefined;
  mockConversationType.current = 'normal';
  mockParticipants.current = [];
  jest.resetModules();
});

afterEach(() => {
  cleanup();
});

describe('chat route dispatch', () => {
  it('renders the legacy plaintext NormalChatThread when the flag is OFF', async () => {
    setFlag(false);
    const Route = loadRoute();
    const view = await render(<Route />);
    expect(view.queryByTestId('sentinel-normal-plain')).not.toBeNull();
    expect(view.queryByTestId('sentinel-normal-e2ee')).toBeNull();
    expect(view.queryByTestId('sentinel-secret')).toBeNull();
  });

  it("renders the E2EE NormalE2eeChatThread when the flag is ON and type is 'normal'", async () => {
    setFlag(true);
    const Route = loadRoute();
    const view = await render(<Route />);
    expect(view.queryByTestId('sentinel-normal-e2ee')).not.toBeNull();
    expect(view.queryByTestId('sentinel-normal-plain')).toBeNull();
    expect(view.queryByTestId('sentinel-secret')).toBeNull();
  });

  it('routes secret=1 to SecretChatThread (untouched behavior, regardless of the flag)', async () => {
    mockParams.secret = '1';
    mockParams.peer = 'bob';
    setFlag(true);
    const Route = loadRoute();
    const view = await render(<Route />);
    expect(view.queryByTestId('sentinel-secret')).not.toBeNull();
    expect(view.queryByTestId('sentinel-normal-plain')).toBeNull();
    expect(view.queryByTestId('sentinel-normal-e2ee')).toBeNull();
  });

  it('keeps secret=1 → SecretChatThread even with the E2EE flag OFF', async () => {
    mockParams.secret = '1';
    mockParams.peer = 'bob';
    setFlag(false);
    const Route = loadRoute();
    const view = await render(<Route />);
    expect(view.queryByTestId('sentinel-secret')).not.toBeNull();
  });

  it("routes conversation type='group' to NormalGroupThreadE2ee when the flag is ON", async () => {
    mockConversationType.current = 'group';
    setFlag(true);
    const Route = loadRoute();
    const view = await render(<Route />);
    expect(view.queryByTestId('sentinel-normal-group-e2ee')).not.toBeNull();
    expect(view.queryByTestId('sentinel-normal-e2ee')).toBeNull();
    expect(view.queryByTestId('sentinel-normal-plain')).toBeNull();
  });

  it("does NOT route type='group' to the group thread when the flag is OFF (legacy behavior)", async () => {
    mockConversationType.current = 'group';
    setFlag(false);
    const Route = loadRoute();
    const view = await render(<Route />);
    expect(view.queryByTestId('sentinel-normal-group-e2ee')).toBeNull();
    expect(view.queryByTestId('sentinel-normal-plain')).not.toBeNull();
  });

  // ── Option B secret chat dispatch ──────────────────────────────
  it('routes secret=1 to SecretE2eeChatThread when Option B flag is ON', async () => {
    mockParams.secret = '1';
    mockParams.peer = 'bob';
    setSecretOptionBFlag(true);
    setFlag(false);
    const Route = loadRoute();
    const view = await render(<Route />);
    expect(view.queryByTestId('sentinel-secret-option-b')).not.toBeNull();
    expect(view.queryByTestId('sentinel-secret')).toBeNull();
  });

  it("routes secret=1 with type='group' to SecretE2eeGroupThread when Option B flag is ON", async () => {
    mockParams.secret = '1';
    mockParams.peer = 'bob';
    mockConversationType.current = 'group';
    setSecretOptionBFlag(true);
    setFlag(false);
    const Route = loadRoute();
    const view = await render(<Route />);
    expect(view.queryByTestId('sentinel-secret-option-b-group')).not.toBeNull();
    expect(view.queryByTestId('sentinel-secret-option-b')).toBeNull();
    expect(view.queryByTestId('sentinel-secret')).toBeNull();
  });
});

/**
 * ⚠️ 회귀 방어: 비밀 1:1 스레드는 peer 가 빈 문자열이면 `handleSend` 가 조용히
 * return 해서 **전송도 안 되고 화면에도 아무것도 안 뜬다.** 방에 들어오는 경로 4개
 * 중 채팅 목록만 `peer` 를 넘기고 검색·OS 알림·인앱 배너는 안 넘긴다.
 *
 * ## P2-CD Step 5 · peer 축 재배선 (2026-08-03)
 *
 * 비밀 1:1 · 서버 방 폐기 · id 슬롯 · 자체 · = · peerUserId. 따라서 · peer · 라우트
 * param · 이 · 없어도 · conversationId (=id 슬롯) 를 · 그대로 · peer · 로 · 사용.
 * 대화 참가자 · 조회 · 로 · 복원 · 하던 · 원 · 로직 · 은 · 필요 없음 (비밀 그룹 · 만
 * · P2-E · 까지 · 서버 방 · summary · 로 · peer · 복원).
 */
describe('chat route · 비밀 1:1 peer 해석 (Step 5 · peer 축)', () => {
  it('peer 라우트 param 이 있으면 그대로 쓴다', async () => {
    mockParams.secret = '1';
    mockParams.peer = 'bob';
    mockParticipants.current = [];
    setSecretOptionBFlag(true);
    const Route = loadRoute();
    const view = await render(<Route />);
    expect(view.getByTestId('sentinel-secret-option-b')).toHaveTextContent('SECRET-OPTION-B:bob');
  });

  it('peer param 이 없으면 id 슬롯 자체 (conversationId) 가 · peer · 다 (검색·알림·배너 진입)', async () => {
    mockParams.secret = '1';
    mockParams.peer = undefined;
    mockParams.conversationId = 'carol';
    mockParticipants.current = [];
    setSecretOptionBFlag(true);
    const Route = loadRoute();
    const view = await render(<Route />);
    // Step 5 · secret 1:1 · 서버 방 · 폐기 · id 슬롯 · = · peerUserId.
    expect(view.getByTestId('sentinel-secret-option-b')).toHaveTextContent('SECRET-OPTION-B:carol');
  });
});

/**
 * ⚠️ 회귀 (2026-08-22 에뮬·서버 로그 실측): 비밀 **1:1** 방은 id 접두가 정본이다.
 *
 * `secret=1` 은 호출자가 서버 summary 의 type 에서 도출해 붙인다. 그게 빠지면
 * 이 라우트는 **일반 1:1 스레드**를 띄우는데, 그 스레드는
 * `peerUserId = conversationId` 를 전제한다(정상 1:1 은 id 가 곱 peer). 그래서
 * 방 id 가 상대 id 로 둘갑 변해 `GET /prekeys/sd_...` 가 404 로 떨어졌고,
 * **받는 건 되는데 보내지만 안 되는** 단방향 불통이 됐다.
 *
 * 바로 위 `sg_` 판정이 2026-08-06 에 같은 사고로 들어왔으면서 `sd_` 를
 * 빼먹은 것이 원인이다.
 */
describe('chat route · sd_ 방은 secret param 이 없어도 비밀로 열린다', () => {
  const SD_ROOM = 'sd_c4fa3cef349bbe7ad46ea7db20c5407aa3b2bcd6844fd875c4631e9c55f39d5b';

  it('secret param 이 없어도 SecretE2eeChatThread 로 간다', async () => {
    mockParams.conversationId = SD_ROOM;
    mockParams.secret = undefined;
    mockParams.peer = undefined;
    mockConversationType.current = 'normal';
    mockParticipants.current = ['me', 'bob'];
    setSecretOptionBFlag(true);
    setFlag(true);
    const Route = loadRoute();
    const view = await render(<Route />);
    // 회귀 지점: 여기가 sentinel-normal-e2ee 면 방 id 가 peer 로 쓰여 404 로 간다.
    expect(view.queryByTestId('sentinel-normal-e2ee')).toBeNull();
    expect(view.queryByTestId('sentinel-secret-option-b')).not.toBeNull();
  });

  it('peer 는 방 id 가 아니라 서버 요약의 참가자에서 나온다', async () => {
    mockParams.conversationId = SD_ROOM;
    mockParams.secret = undefined;
    mockParams.peer = undefined;
    mockConversationType.current = 'normal';
    mockParticipants.current = ['me', 'bob'];
    setSecretOptionBFlag(true);
    setFlag(true);
    const Route = loadRoute();
    const view = await render(<Route />);
    expect(view.getByTestId('sentinel-secret-option-b')).toHaveTextContent('SECRET-OPTION-B:bob');
  });
});

// Prevent the unused import from tripping lint on `Text` above (used in mocks
// via require to sidestep module-load ordering).
void Text;

/**
 * PIN 게이트는 방마다 **하나**여야 한다.
 *
 * ⚠️ 회귀 방어: 비밀방은 `SecretModuleGate` 가 모듈 준비 후 이미 PIN 을 묻는다.
 * 그 위에 RoomPinGate 를 또 씌우면 같은 비밀번호를 **두 번** 입력해야 방에 들어가진다
 * (실제로 그렇게 만들었다가 걸렸다).
 */
describe('PIN 게이트 중복', () => {
  it('일반방은 RoomPinGate 로 한 겹만 감싼다', async () => {
    setFlag(true);
    const Route = loadRoute();
    const view = await render(<Route />);
    expect(view.queryAllByTestId('room-pin-gate')).toHaveLength(1);
  });

  it('비밀방에는 RoomPinGate 를 씌우지 않는다 — SecretModuleGate 가 PIN 을 묻는다', async () => {
    mockParams.secret = '1';
    mockParams.peer = 'bob';
    setSecretOptionBFlag(true);
    setFlag(false);
    const Route = loadRoute();
    const view = await render(<Route />);
    expect(view.queryAllByTestId('room-pin-gate')).toHaveLength(0);
    expect(view.queryByTestId('sentinel-secret-option-b')).not.toBeNull();
  });
});
