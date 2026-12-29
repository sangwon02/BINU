import { render } from '@testing-library/react-native';
import React from 'react';

import LegacyGateRedirect from '@/app/(app)/gate/[conversationId]';

/**
 * Legacy `/gate/[conversationId]` 라우트 — Redirect 스텁 회귀 방어.
 *
 * ⚠️ Option B 컷오버 이후 비밀방 진입 정본은 `/chat/[id]?secret=1` +
 * SecretModuleGate 단일 체인이다. 옛 LockedRoomGateScreen 은
 * `SoftwareModuleSession.unlockConversation`(레거시 wrapped_room_key 언랩)을
 * 강제해서 Option B 에서는 100% "내 방 키를 가져오지 못했습니다" 실패 화면에
 * 갇혔다. 앱 내부 배선은 전부 /chat 직행이지만 expo-router 파일 라우트라 옛
 * 딥링크/캐시된 알림으로는 여전히 도달할 수 있으므로, 이 라우트는 화면 없이
 * 정본 라우트로 즉시 Redirect 해야 한다. 이 스위트는 그 계약을 고정한다.
 */

const mockParams: { conversationId?: string; peer?: string } = {};

jest.mock('expo-router', () => ({
  useLocalSearchParams: () => mockParams,
  Redirect: ({ href }: { href: unknown }) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const React = require('react') as typeof import('react');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { Text } = require('react-native') as typeof import('react-native');
    return React.createElement(Text, { testID: 'redirect-href' }, JSON.stringify(href));
  },
}));

async function renderedHref(): Promise<unknown> {
  const view = await render(<LegacyGateRedirect />);
  const raw = view.getByTestId('redirect-href').props.children as string;
  return JSON.parse(raw) as unknown;
}

beforeEach(() => {
  mockParams.conversationId = undefined;
  mockParams.peer = undefined;
});

describe('legacy /gate/[conversationId] redirect stub', () => {
  it('redirects to the canonical /chat?secret=1 route, carrying peer', async () => {
    mockParams.conversationId = 'r_secret';
    mockParams.peer = 'bob';
    expect(await renderedHref()).toEqual({
      pathname: '/chat/[conversationId]',
      params: { conversationId: 'r_secret', secret: '1', peer: 'bob' },
    });
  });

  it('omits peer when the deep link did not carry one (id slot doubles as peer downstream)', async () => {
    mockParams.conversationId = 'r_secret';
    expect(await renderedHref()).toEqual({
      pathname: '/chat/[conversationId]',
      params: { conversationId: 'r_secret', secret: '1' },
    });
  });

  it('always marks the target secret=1 — without it /chat mounts the plaintext thread and skips the gate', async () => {
    mockParams.conversationId = 'r_secret';
    const href = (await renderedHref()) as { params: Record<string, string> };
    expect(href.params.secret).toBe('1');
  });

  it('falls back to the chats list when the id is missing', async () => {
    expect(await renderedHref()).toBe('/chats');
  });
});
