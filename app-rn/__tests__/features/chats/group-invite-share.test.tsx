/**
 * 초대 링크·QR 화면 (`/group/[conversationId]/invite`) — 생성 · 폐기 · 살아 있는
 * 토큰 목록.
 *
 * 이 화면이 없던 동안 초대는 **반쪽**이었다: 받는 쪽(`/join/[token]` +
 * `useJoinByInvite`)은 계속 동작했는데 링크를 **만들** UI 가 없었다. 그래서 이
 * 스위트는 "생성 → 링크가 보인다 → 폐기할 수 있다" 한 줄이 끊기지 않는지를 본다.
 */

const mockBack = jest.fn();
let mockParams: { conversationId: string } = { conversationId: 'g_room' };

jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: () => mockBack() },
  useLocalSearchParams: () => mockParams,
}));

// QR 은 react-native-svg 를 타는 네이티브 표면이라 표면만 갈아 끼운다 —
// 이 스위트의 관심사는 "무슨 값이 QR 로 들어가는가" 다 (safety-number 스위트와 같은 조립).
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

const mockCreate = jest.fn();
const mockRevoke = jest.fn();
const mockCreateState = { isPending: false, isError: false };
const mockInvites: { data: unknown[] } = { data: [] };
const mockInvitesEnabled: boolean[] = [];

jest.mock('@/api/hooks/useGroups', () => ({
  useCreateInvite: () => ({ mutate: mockCreate, ...mockCreateState }),
  useRevokeInvite: () => ({ mutate: mockRevoke, isPending: false }),
  useGroupInvites: (_roomId: string, enabled: boolean) => {
    mockInvitesEnabled.push(enabled);
    return mockInvites;
  },
}));

import { act, cleanup, fireEvent, render } from '@testing-library/react-native';
import React, { type ReactElement } from 'react';

const InviteShareRoute =
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  (require('@/app/(app)/group/[conversationId]/invite') as { default: () => ReactElement }).default;

function token(over: Record<string, unknown> = {}) {
  return {
    token: 'tok-1',
    room_id: 'g_room',
    created_by: 'alice',
    created_at: null,
    expires_at: null,
    revoked: false,
    deeplink: 'binu://join/tok-1',
    ...over,
  };
}

beforeEach(() => {
  mockParams = { conversationId: 'g_room' };
  mockCreate.mockClear();
  mockRevoke.mockClear();
  mockBack.mockClear();
  mockCreateState.isPending = false;
  mockCreateState.isError = false;
  mockInvites.data = [];
  mockInvitesEnabled.length = 0;
});

afterEach(() => cleanup());

describe('초대 링크 · 생성', () => {
  it('기본 유효기간은 7일이고 그 값으로 생성한다', async () => {
    const view = await render(<InviteShareRoute />);
    expect(view.getByTestId('ttl-2').props.accessibilityState.selected).toBe(true);
    await act(async () => {
      fireEvent.press(view.getByTestId('invite-create'));
    });
    expect(mockCreate.mock.calls[0]?.[0]).toEqual({ expiresInSeconds: 604800 });
  });

  it('무제한을 고르면 null 을 보낸다 (0 이나 미전달이 아니다)', async () => {
    const view = await render(<InviteShareRoute />);
    await act(async () => {
      fireEvent.press(view.getByTestId('ttl-3'));
    });
    await act(async () => {
      fireEvent.press(view.getByTestId('invite-create'));
    });
    expect(mockCreate.mock.calls[0]?.[0]).toEqual({ expiresInSeconds: null });
  });

  it('생성 성공하면 딥링크와 QR 을 같은 값으로 그린다', async () => {
    mockCreate.mockImplementation((_vars: unknown, opts: { onSuccess: (t: unknown) => void }) =>
      opts.onSuccess(token()),
    );
    const view = await render(<InviteShareRoute />);
    await act(async () => {
      fireEvent.press(view.getByTestId('invite-create'));
    });
    expect(view.getByTestId('invite-link').props.children).toBe('binu://join/tok-1');
    // QR 과 복사되는 링크가 갈라지면 스캔한 사람과 링크를 받은 사람이 다른 방에 간다.
    expect(view.getByTestId('invite-qr').props.children).toBe('binu://join/tok-1');
    expect(view.getByText('Expires: Never')).toBeTruthy();
  });

  it('생성 실패는 권한까지 짚어서 알린다', async () => {
    mockCreateState.isError = true;
    const view = await render(<InviteShareRoute />);
    expect(String(view.getByTestId('invite-create-error').props.children)).toContain(
      'Only the owner and admins',
    );
  });

  // 그룹이 아닌 방 id 로는 초대 API 가 성립하지 않는다 — 조회도 생성도 막는다.
  it('그룹이 아닌 방 id 면 조회를 끄고 생성 버튼을 잠근다', async () => {
    mockParams = { conversationId: 'peer-bob' };
    const view = await render(<InviteShareRoute />);
    expect(mockInvitesEnabled.every((e) => e === false)).toBe(true);
    expect(view.getByTestId('invite-create').props.accessibilityState.disabled).toBe(true);
  });
});

describe('초대 링크 · 폐기', () => {
  it('방금 만든 링크를 폐기하면 카드가 접힌다', async () => {
    mockCreate.mockImplementation((_vars: unknown, opts: { onSuccess: (t: unknown) => void }) =>
      opts.onSuccess(token()),
    );
    mockRevoke.mockImplementation((_vars: unknown, opts: { onSuccess: () => void }) =>
      opts.onSuccess(),
    );
    const view = await render(<InviteShareRoute />);
    await act(async () => {
      fireEvent.press(view.getByTestId('invite-create'));
    });
    await act(async () => {
      fireEvent.press(view.getByTestId('invite-revoke'));
    });
    expect(mockRevoke.mock.calls[0]?.[0]).toEqual({ token: 'tok-1' });
    expect(view.queryByTestId('invite-link')).toBeNull();
    expect(view.queryByTestId('invite-create')).not.toBeNull();
  });

  /**
   * 원본은 방금 만든 토큰 하나만 화면에 들고 있었다. 화면을 나갔다 오면 살아 있는
   * 초대 링크가 몇 개인지 알 수도, 폐기할 수도 없었다 — 무제한 링크를 하나 만들어
   * 두면 영영 회수 못 하는 상태였다.
   */
  it('이미 발급된 살아 있는 링크를 목록으로 보여 주고 폐기할 수 있다', async () => {
    mockInvites.data = [
      token({ token: 'tok-live', deeplink: 'binu://join/tok-live' }),
      token({ token: 'tok-dead', deeplink: 'binu://join/tok-dead', revoked: true }),
    ];
    const view = await render(<InviteShareRoute />);
    expect(view.queryByTestId('invite-live-list')).not.toBeNull();
    expect(view.getByText('binu://join/tok-live')).toBeTruthy();
    // 이미 폐기된 토큰은 목록에서 뺀다.
    expect(view.queryByText('binu://join/tok-dead')).toBeNull();

    await act(async () => {
      fireEvent.press(view.getByTestId('invite-revoke-tok-live'));
    });
    expect(mockRevoke.mock.calls[0]?.[0]).toEqual({ token: 'tok-live' });
  });

  it('살아 있는 링크가 없으면 목록 자체를 그리지 않는다', async () => {
    const view = await render(<InviteShareRoute />);
    expect(view.queryByTestId('invite-live-list')).toBeNull();
  });
});
