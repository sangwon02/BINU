/**
 * 방 비밀번호(PIN) 잠금 행은 **4개 방 유형 전부**의 설정 시트에 있어야 한다.
 *
 * ⚠️ 회귀 방어(2026-08 머지 감사): P2-CD/P2-E 에서 서버 정책이 사라진 방들
 * (일반 1:1 · 비밀 1:1 · 비밀 그룹)을 `hasServerPolicy=false` → LocalOnlyForm
 * 분기로 넘기면서 PIN 행이 함께 사라졌다. 게이트(SecretModuleGate / RoomPinGate)는
 * 계속 PIN 을 검사하는데 설정/변경/해제 화면(`/secret-pin/[conversationId]`)에
 * 도달할 수 없는 상태 — 이전에 PIN 을 걸어둔 방은 영구히 잠긴다. PIN 은 로컬
 * (SecureStore) 전용이라 서버 정책 유무와 무관하게 행이 보여야 한다.
 */

const mockPush = jest.fn();
const mockHasPin = jest.fn(async (_id: string) => true);

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, back: jest.fn(), replace: jest.fn() }),
}));

jest.mock('@/features/chats/secret-pin-lock', () => ({
  hasPin: (id: string) => mockHasPin(id),
}));

jest.mock('@/api/hooks/useSecretRoom', () => ({
  useConversationPolicy: () => ({ data: mockPolicy, dataUpdatedAt: 1 }),
  useUpdateConversationPolicy: () => ({ mutate: jest.fn(), isPending: false, isError: false }),
  useSecretKeyMeta: () => ({ data: null }),
  useBlastSecretRoom: () => ({ mutate: jest.fn(), isPending: false }),
  useSecretRoomOwner: () => ({ data: null }),
}));

// 비밀방 파괴 섹션이 렌더 시 방장 판정을 부른다 — 크립토 스토어 없이 돌게 대체.
jest.mock('@/features/chats/secret-blast', () => ({
  canBlastConversation: async () => false,
  blastSecretConversation: jest.fn(),
}));

const mockPolicy = {
  disappearing_enabled: false,
  default_disappear_after_sec: null,
  read_receipt_enabled: true,
  tap_to_reveal_enabled: false,
  screen_lock_required: false,
  block_capture: false,
  block_download: false,
};

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import React, { createElement, type ReactNode } from 'react';

import { ConversationSettingsSheet } from '@/features/chats/components/conversation-settings-sheet';

function wrapper({ children }: { children: ReactNode }) {
  return createElement(QueryClientProvider, { client: new QueryClient() }, children);
}

beforeEach(() => {
  mockPush.mockClear();
  mockHasPin.mockClear();
});
afterEach(() => cleanup());

describe('채팅 설정 · PIN 잠금 행 · 4개 방 유형 전부', () => {
  it('일반 1:1 (hasServerPolicy=false · LocalOnlyForm) 에도 PIN 행이 있다', async () => {
    const view = await render(
      <ConversationSettingsSheet roomId="r_normal_1to1" isSecretRoom={false} onClose={() => {}} />,
      { wrapper },
    );
    await waitFor(() => expect(view.queryByTestId('pin-row')).not.toBeNull());
  });

  it('비밀 1:1 (hasServerPolicy=false) 에도 PIN 행이 있다', async () => {
    const view = await render(
      <ConversationSettingsSheet
        roomId="r_secret_1to1"
        isSecretRoom
        hasSecretKeyMeta={false}
        onClose={() => {}}
      />,
      { wrapper },
    );
    await waitFor(() => expect(view.queryByTestId('pin-row')).not.toBeNull());
  });

  it('비밀 그룹 (hasServerPolicy=false) 에도 PIN 행이 있다', async () => {
    const view = await render(
      <ConversationSettingsSheet
        roomId="sg_secret_group"
        isSecretRoom
        hasSecretKeyMeta={false}
        onClose={() => {}}
      />,
      { wrapper },
    );
    await waitFor(() => expect(view.queryByTestId('pin-row')).not.toBeNull());
  });

  it('일반 그룹 (hasServerPolicy 기본값 true · SettingsForm) 은 기존대로 PIN 행이 있다', async () => {
    const view = await render(
      <ConversationSettingsSheet roomId="g_normal_group" isSecretRoom={false} onClose={() => {}} />,
      { wrapper },
    );
    await waitFor(() => expect(view.queryByTestId('pin-row')).not.toBeNull());
  });

  it('PIN 행을 누르면 시트를 닫고 /secret-pin/[conversationId] 로 간다', async () => {
    const onClose = jest.fn();
    const view = await render(
      <ConversationSettingsSheet roomId="r_normal_1to1" isSecretRoom={false} onClose={onClose} />,
      { wrapper },
    );
    await waitFor(() => expect(view.queryByTestId('pin-row')).not.toBeNull());

    fireEvent.press(view.getByTestId('pin-row'));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/secret-pin/[conversationId]',
      params: { conversationId: 'r_normal_1to1' },
    });
  });

  it('PIN 설정 여부를 방 id 기준으로 읽어 상태를 표시한다 (설정됨)', async () => {
    const view = await render(
      <ConversationSettingsSheet roomId="r_normal_1to1" isSecretRoom={false} onClose={() => {}} />,
      { wrapper },
    );
    await waitFor(() => expect(view.queryByText('Locked')).not.toBeNull());
    expect(mockHasPin).toHaveBeenCalledWith('r_normal_1to1');
  });
});
