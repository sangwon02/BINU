/**
 * '모듈 없으면 가리기' 스위치 잠금 (2026-11-12) — 실제 모듈을 처음
 * 등록한 뒤부터 쓸 수 있다. 스위치는 늘 보이고, 그 전에는 눌리지 않는다. 이미 켜 둔 스위치는 끌 수 있다.
 */
const mockSecure = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK: 'AFTER_FIRST_UNLOCK',
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 'AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY',
  getItemAsync: async (k: string) => mockSecure.get(k) ?? null,
  setItemAsync: async (k: string, v: string) => {
    mockSecure.set(k, v);
  },
  deleteItemAsync: async (k: string) => {
    mockSecure.delete(k);
  },
}));
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: jest.fn() }),
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn() },
}));
jest.mock('@/features/chats/secret-pin-lock', () => ({
  hasPin: async () => false,
}));
jest.mock('@/api/hooks/useSecretRoom', () => ({
  useConversationPolicy: () => ({ data: null, dataUpdatedAt: 1 }),
  useUpdateConversationPolicy: () => ({ mutate: jest.fn(), isPending: false, isError: false }),
  useSecretKeyMeta: () => ({ data: null }),
  useBlastSecretRoom: () => ({ mutate: jest.fn(), isPending: false }),
  useSecretRoomOwner: () => ({ data: null }),
}));
jest.mock('@/features/chats/secret-blast', () => ({
  canBlastConversation: async () => false,
  blastSecretConversation: jest.fn(),
}));

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import React, { createElement, type ReactNode } from 'react';

import { ConversationSettingsSheet } from '@/features/chats/components/conversation-settings-sheet';
import { moduleGateOn, useModuleGateRoomStore } from '@/features/chats/module-gate-room-store';
import {
  __testing as history,
  markModuleRegistered,
} from '@/features/module/option-b/module-registration-history';
import { SettingsChatScreen } from '@/features/settings/settings-chat-screen';

const on = (id: string) => moduleGateOn(useModuleGateRoomStore.getState(), id);
const ANCHOR_KEY = 'binu.module.identity_pub.trusted.v1';
const LOCK_HINT = 'Available after you register a module';

function wrapper({ children }: { children: ReactNode }) {
  return createElement(QueryClientProvider, { client: new QueryClient() }, children);
}

const disabledOf = (node: { props: { accessibilityState?: { disabled?: boolean } } }) =>
  node.props.accessibilityState?.disabled === true;

beforeEach(async () => {
  mockSecure.clear();
  history.reset();
  await useModuleGateRoomStore.getState().clearAll();
});
afterEach(() => cleanup());

function renderRoomSheet() {
  return render(
    <ConversationSettingsSheet roomId="bob" isSecretRoom={false} onClose={jest.fn()} />,
    { wrapper },
  );
}

describe('방 설정 — 모듈 등록 전', () => {
  it('스위치는 보이지만 눌리지 않고, 등록 안내가 보인다', async () => {
    const view = await renderRoomSheet();
    const toggle = await waitFor(() => view.getByLabelText('Hide without module'));
    await waitFor(() => expect(disabledOf(toggle)).toBe(true));
    expect(view.getByText(new RegExp(LOCK_HINT))).toBeTruthy();
    await act(async () => {
      fireEvent.press(toggle);
    });
    expect(on('bob')).toBe(false);
  });

  it('화면이 열려 있는 동안 실제 모듈을 등록하면 바로 쓸 수 있다', async () => {
    const view = await renderRoomSheet();
    const toggle = await waitFor(() => view.getByLabelText('Hide without module'));
    await waitFor(() => expect(disabledOf(toggle)).toBe(true));
    await act(async () => {
      await markModuleRegistered();
    });
    await waitFor(() => expect(disabledOf(view.getByLabelText('Hide without module'))).toBe(false));
    await act(async () => {
      fireEvent.press(view.getByLabelText('Hide without module'));
    });
    await waitFor(() => expect(on('bob')).toBe(true));
    expect(view.queryByText(new RegExp(LOCK_HINT))).toBeNull();
  });

  it('이미 켜 둔 방은 등록 전이어도 끌 수 있고, 끄면 다시 잠긴다', async () => {
    useModuleGateRoomStore.getState().setRoom('bob', true);
    const view = await renderRoomSheet();
    const toggle = await waitFor(() => view.getByLabelText('Hide without module'));
    expect(disabledOf(toggle)).toBe(false);
    await act(async () => {
      fireEvent.press(toggle);
    });
    await waitFor(() => expect(on('bob')).toBe(false));
    await waitFor(() => expect(disabledOf(view.getByLabelText('Hide without module'))).toBe(true));
  });

  it('예전에 등록한 모듈(앵커)이 남아 있으면 등록한 것으로 친다', async () => {
    mockSecure.set(ANCHOR_KEY, 'ab'.repeat(32));
    const view = await renderRoomSheet();
    await waitFor(() => expect(disabledOf(view.getByLabelText('Hide without module'))).toBe(false));
    expect(mockSecure.get('binu.module.registration-history.v1')).toBe('1');
  });

  it('한 번 등록하면 앵커가 지워져도(모듈 초기화) 계속 쓸 수 있다', async () => {
    mockSecure.set('binu.module.registration-history.v1', '1');
    const view = await renderRoomSheet();
    await waitFor(() => expect(disabledOf(view.getByLabelText('Hide without module'))).toBe(false));
  });
});

describe('설정 › 채팅 — 전체 스위치', () => {
  it('등록 전에는 눌리지 않고, 등록하면 켤 수 있다', async () => {
    const view = await render(<SettingsChatScreen />, { wrapper });
    const toggle = await waitFor(() => view.getByTestId('settings-module-gate-all'));
    await waitFor(() => expect(disabledOf(toggle)).toBe(true));
    expect(view.getByTestId('settings-module-gate-all-desc')).toHaveTextContent(
      new RegExp(LOCK_HINT),
    );
    await act(async () => {
      fireEvent.press(toggle);
    });
    expect(useModuleGateRoomStore.getState().allOn).toBe(false);

    await act(async () => {
      await markModuleRegistered();
    });
    await waitFor(() =>
      expect(disabledOf(view.getByTestId('settings-module-gate-all'))).toBe(false),
    );
    await act(async () => {
      fireEvent.press(view.getByTestId('settings-module-gate-all'));
    });
    await waitFor(() => expect(useModuleGateRoomStore.getState().allOn).toBe(true));
  });

  it('이미 켜 둔 전체 스위치는 등록 전이어도 끌 수 있다', async () => {
    useModuleGateRoomStore.getState().setAll(true);
    const view = await render(<SettingsChatScreen />, { wrapper });
    const toggle = await waitFor(() => view.getByTestId('settings-module-gate-all'));
    expect(disabledOf(toggle)).toBe(false);
    await act(async () => {
      fireEvent.press(toggle);
    });
    await waitFor(() => expect(useModuleGateRoomStore.getState().allOn).toBe(false));
  });
});
