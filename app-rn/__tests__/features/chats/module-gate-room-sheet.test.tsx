/**
 * 일반 채팅 모듈 보호 · 방 설정 화면의 "모듈 없으면 가리기" 스위치 (2026-11-03) — 일반 방에만 있고, 켜면 그 방만
 * 켜진다.
 */
const mockSecure = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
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
import { ReplyQuoteBlock } from '@/features/chats/components/reply-quote';
import { moduleGateOn, useModuleGateRoomStore } from '@/features/chats/module-gate-room-store';
import {
  __testing as registrationHistory,
  markModuleRegistered,
} from '@/features/module/option-b/module-registration-history';

const on = (id: string) => moduleGateOn(useModuleGateRoomStore.getState(), id);

function wrapper({ children }: { children: ReactNode }) {
  return createElement(QueryClientProvider, { client: new QueryClient() }, children);
}

beforeEach(async () => {
  mockSecure.clear();
  await useModuleGateRoomStore.getState().clearAll();
  // 스위치는 실제 모듈을 등록한 뒤부터 눌린다(잠금은 module-gate-switch-lock.test.tsx 가 본다).
  registrationHistory.reset();
  await markModuleRegistered();
});
afterEach(() => cleanup());

describe('방 설정 화면 스위치', () => {
  it('일반 방에는 있고, 켜면 그 방만 켜진다', async () => {
    const view = await render(
      <ConversationSettingsSheet roomId="bob" isSecretRoom={false} onClose={jest.fn()} />,
      { wrapper },
    );
    const toggle = await waitFor(() => view.getByLabelText('Hide without module'));
    await act(async () => {
      fireEvent.press(toggle);
    });
    await waitFor(() => expect(on('bob')).toBe(true));
    expect(on('carol')).toBe(false);
  });

  it('비밀 대화에는 없다 — 비밀 대화는 원래 모듈이 있어야 열린다', async () => {
    const view = await render(
      <ConversationSettingsSheet
        roomId={`sg_${'a'.repeat(64)}`}
        isSecretRoom
        onClose={jest.fn()}
      />,
      { wrapper },
    );
    await waitFor(() => view.getByLabelText('Tap to View'));
    expect(view.queryByLabelText('Hide without module')).toBeNull();
  });
});

describe('답장 인용 — 원래 글이 지금 가려져 있으면 인용도 가린다 (2026-11-03)', () => {
  it('남의 답장에 남은 인용 글 대신 가려진 메시지를 그린다', async () => {
    const quote = { messageId: 'm1', senderId: 'alice', snippet: '내일 3시 거기서' };
    const shown = await render(<ReplyQuoteBlock quote={quote} mine={false} authorLabel="Alice" />);
    expect(shown.getByText('내일 3시 거기서')).toBeTruthy();
    shown.unmount();
    const veiled = await render(
      <ReplyQuoteBlock quote={quote} mine={false} authorLabel="Alice" veiled />,
    );
    expect(veiled.queryByText('내일 3시 거기서')).toBeNull();
    expect(veiled.getByText('Hidden message')).toBeTruthy();
  });
});
