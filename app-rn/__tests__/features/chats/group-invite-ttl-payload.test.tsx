/**
 * 초대 링크 TTL 프리셋 → **와이어 payload** 고정.
 *
 * 자매 스위트 `group-invite-share.test.tsx` 는 `useCreateInvite` 를 통째로 목킹해서
 * 화면이 훅에 넘기는 인자(`expiresInSeconds`)까지만 본다. 그래서 훅 → zod →
 * `JSON.stringify` 구간이 무주공산이었다. 여기서는 훅과 스키마를 **진짜로** 태우고
 * `apiClient.request` 만 목킹해, HTTP 로 나가는 body 를 프리셋별로 못박는다.
 *
 * WHY 이게 필요한가 — 서버 계약(`CreateInvitePayload`,
 * `server/binu_server/schemas/conversations.py:73`)에서
 * `expires_in_seconds: int | None = Field(default=604800, ge=60)` 은
 *   • 명시적 `null`  → 무기한 (`expires_at: null`)
 *   • **키 생략**     → 기본값 7일
 * 로 뜻이 갈린다. 즉 '무제한' 프리셋에서 키가 빠지면 서버는 422 를 내지 않고 조용히
 * 7일짜리 토큰을 준다 — 화면에는 '무제한' 이라고 적힌 채로. 아무도 못 잡는 거짓말이
 * 되므로, `null` 이 키와 함께 실제로 직렬화되는지까지 확인한다.
 * (서버 쪽 대응 테스트: `server/tests/integration/test_group_conversations.py`
 *  `test_create_invite_ttl_presets` · `test_join_with_unlimited_invite`.)
 */

const mockRequest = jest.fn();

jest.mock('@/api/client', () => ({
  apiClient: { request: (...args: unknown[]) => mockRequest(...args) },
}));

jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn() },
  useLocalSearchParams: () => ({ conversationId: 'g_room' }),
}));

jest.mock('react-native-qrcode-svg', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactLocal = require('react') as typeof import('react');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Text } = require('react-native') as typeof import('react-native');
  return {
    __esModule: true,
    default: ({ value }: { value: string }) =>
      ReactLocal.createElement(Text, { testID: 'invite-qr' }, value),
  };
});

jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(async () => true) }));

import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render } from '@testing-library/react-native';
import React, { type ReactElement } from 'react';

import { createTestQueryClient } from '../../api/hooks/test-query-client';

const InviteShareRoute =
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  (require('@/app/(app)/group/[conversationId]/invite') as { default: () => ReactElement }).default;

const CREATED_TOKEN = {
  token: 'tok-1',
  room_id: 'g_room',
  created_by: 'alice',
  created_at: '2026-08-09T00:00:00Z',
  expires_at: null,
  revoked: false,
  deeplink: 'binu://join/tok-1',
};

beforeEach(() => {
  mockRequest.mockReset();
  // GET(목록)은 빈 배열, POST(생성)는 토큰 하나 — 화면이 두 엔드포인트를 함께 탄다.
  mockRequest.mockImplementation((_path: string, opts?: { method?: string }) =>
    opts?.method === 'POST' ? Promise.resolve(CREATED_TOKEN) : Promise.resolve([]),
  );
});

afterEach(() => cleanup());

async function pressPresetAndCreate(ttlTestId: string) {
  const client = createTestQueryClient();
  const view = await render(
    <QueryClientProvider client={client}>
      <InviteShareRoute />
    </QueryClientProvider>,
  );
  await act(async () => {
    fireEvent.press(view.getByTestId(ttlTestId));
  });
  await act(async () => {
    fireEvent.press(view.getByTestId('invite-create'));
  });
  const post = mockRequest.mock.calls.find(
    (c: unknown[]) => (c[1] as { method?: string } | undefined)?.method === 'POST',
  );
  return { view, path: post?.[0] as string, body: (post?.[1] as { body: unknown }).body };
}

describe('초대 TTL 프리셋 · 와이어 payload', () => {
  it.each([
    ['ttl-0', '1 hour', 3600],
    ['ttl-1', '1 day', 86400],
    ['ttl-2', '7 days', 604800],
  ])('%s(%s) 은 정수 초를 보낸다', async (testId, _label, seconds) => {
    const { path, body } = await pressPresetAndCreate(testId as string);
    expect(path).toBe('/conversations/g_room/invites');
    expect(body).toEqual({ expires_in_seconds: seconds });
  });

  /**
   * 서버는 `null`(무기한)과 키 생략(7일 기본값)을 다르게 해석한다. zod 스키마가
   * `.nullish()` 에서 `.optional()` 로 바뀌기만 해도 키가 사라지는데, 서버는 422 대신
   * 조용히 7일 토큰을 준다 — 그래서 직렬화된 JSON 문자열까지 확인한다.
   */
  it('ttl-3(무제한) 은 키를 유지한 채 null 을 보낸다', async () => {
    const { body } = await pressPresetAndCreate('ttl-3');
    expect(body).toEqual({ expires_in_seconds: null });
    expect(Object.hasOwn(body as object, 'expires_in_seconds')).toBe(true);
    expect(JSON.stringify(body)).toBe('{"expires_in_seconds":null}');
  });

  // 화면 문구가 계약과 어긋나면 안 된다: 서버가 expires_at:null 을 주면 'Never'(무제한).
  it('무기한 토큰의 만료 표기는 Never 다', async () => {
    const { view } = await pressPresetAndCreate('ttl-3');
    expect(view.getByText('Expires: Never')).toBeTruthy();
  });
});
