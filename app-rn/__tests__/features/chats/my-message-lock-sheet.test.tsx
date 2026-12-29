/**
 * 채팅 설정 시트의 "내 메시지 잠금" 줄 (2026-11-05 상단바에서 옮겨 옴).
 *
 * 값과 토글은 스레드가 쥐고 시트는 그리기만 한다. 그래서 고정할 계약은 셋이다:
 * prop 을 넘긴 방에만 보이고, 눌러서 보기 바로 다음에 서고, 설명이 지금 상태를 말한다.
 * 이 기능에서 가장 나쁜 상태는 "켠 줄 알았는데 안 켜져 있는" 것이다.
 */

jest.mock('@/api/hooks/useSecretRoom', () => ({
  useSecretKeyMeta: () => ({ data: null }),
  useBlastSecretRoom: () => ({ mutate: jest.fn(), isPending: false }),
  useSecretRoomOwner: () => ({ data: null }),
}));

jest.mock('@/features/chats/components/secret-pin-section', () => ({
  SecretPinSection: () => null,
}));

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: jest.fn() }),
}));

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => undefined),
  deleteItemAsync: jest.fn(async () => undefined),
}));

jest.mock('@/features/chats/secret-blast', () => ({
  canBlastConversation: async () => false,
  blastSecretConversation: jest.fn(),
}));

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import React, { createElement, type ReactNode } from 'react';

import { ConversationSettingsSheet } from '@/features/chats/components/conversation-settings-sheet';
import { useLanguageStore } from '@/features/i18n/language-store';

const SECRET_DIRECT = `sd_${'a'.repeat(64)}`;
const SECRET_GROUP = `sg_${'a'.repeat(64)}`;

function wrapper({ children }: { children: ReactNode }) {
  return createElement(QueryClientProvider, { client: new QueryClient() }, children);
}

// 첫 렌더가 시트의 모듈 그래프 전체를 적재한다(settings-apply-on-toggle.test 와 같은 이유).
jest.setTimeout(30_000);

afterEach(() => {
  cleanup();
  useLanguageStore.setState({ language: 'en' });
});

describe('채팅 설정 · 내 메시지 잠금 줄', () => {
  it('비밀 1:1 은 prop 을 넘기면 보인다', async () => {
    const view = await render(
      <ConversationSettingsSheet
        roomId={SECRET_DIRECT}
        isSecretRoom
        peerUserId="bob"
        myMessageLock={{ on: false, onToggle: jest.fn() }}
        onClose={jest.fn()}
      />,
      { wrapper },
    );
    expect(await waitFor(() => view.getByTestId('copresence-toggle'))).toBeTruthy();
    expect(view.getByText('My message lock')).toBeTruthy();
  });

  it('비밀 그룹도 prop 을 넘기면 보인다', async () => {
    const view = await render(
      <ConversationSettingsSheet
        roomId={SECRET_GROUP}
        isSecretRoom
        myMessageLock={{ on: false, onToggle: jest.fn() }}
        onClose={jest.fn()}
      />,
      { wrapper },
    );
    expect(await waitFor(() => view.getByTestId('copresence-toggle'))).toBeTruthy();
  });

  it('비밀방은 넘치는 줄이 있으면 스크롤바로 알리고, 일반방은 그대로다', async () => {
    const secret = await render(
      <ConversationSettingsSheet
        roomId={SECRET_DIRECT}
        isSecretRoom
        myMessageLock={{ on: false, onToggle: jest.fn() }}
        onClose={jest.fn()}
      />,
      { wrapper },
    );
    await waitFor(() => secret.getByTestId('copresence-toggle'));
    expect(secret.getByTestId('settings-form-scroll').props.persistentScrollbar).toBe(true);

    const normal = await render(
      <ConversationSettingsSheet roomId="bob" isSecretRoom={false} onClose={jest.fn()} />,
      { wrapper },
    );
    await waitFor(() => normal.getByLabelText('Tap to View'));
    expect(normal.getByTestId('settings-form-scroll').props.persistentScrollbar).toBe(false);
  });

  it('일반 1:1 · 일반 그룹에는 없다', async () => {
    for (const roomId of ['bob', `g_${'a'.repeat(64)}`]) {
      const view = await render(
        <ConversationSettingsSheet roomId={roomId} isSecretRoom={false} onClose={jest.fn()} />,
        { wrapper },
      );
      await waitFor(() => view.getByLabelText('Tap to View'));
      expect(view.queryByTestId('copresence-toggle')).toBeNull();
      expect(view.queryByText('My message lock')).toBeNull();
      await view.unmount();
    }
  });

  it('prop 을 안 넘기면 비밀방이어도 그리지 않는다', async () => {
    const view = await render(
      <ConversationSettingsSheet roomId={SECRET_GROUP} isSecretRoom onClose={jest.fn()} />,
      { wrapper },
    );
    await waitFor(() => view.getByLabelText('Tap to View'));
    expect(view.queryByTestId('copresence-toggle')).toBeNull();
  });

  it('누르면 onToggle 을 한 번 부른다 — 켜진 상태에서도 같다', async () => {
    for (const on of [false, true]) {
      const onToggle = jest.fn();
      const view = await render(
        <ConversationSettingsSheet
          roomId={SECRET_DIRECT}
          isSecretRoom
          peerUserId="bob"
          myMessageLock={{ on, onToggle }}
          onClose={jest.fn()}
        />,
        { wrapper },
      );
      const toggle = await waitFor(() => view.getByTestId('copresence-toggle'));
      await act(async () => {
        fireEvent.press(toggle);
      });
      expect(onToggle).toHaveBeenCalledTimes(1);
      await view.unmount();
    }
  });

  it('눌러서 보기 바로 다음에 선다', async () => {
    const view = await render(
      <ConversationSettingsSheet
        roomId={SECRET_GROUP}
        isSecretRoom
        myMessageLock={{ on: false, onToggle: jest.fn() }}
        onClose={jest.fn()}
      />,
      { wrapper },
    );
    await waitFor(() => view.getByTestId('copresence-toggle'));
    const labels = view
      .getAllByRole('switch')
      .map((s: { props: { accessibilityLabel?: string } }) => s.props.accessibilityLabel);
    expect(labels.indexOf('My message lock')).toBe(labels.indexOf('Tap to View') + 1);
  });

  it('스위치가 지금 값을 말한다 — prop 이 바뀌면 값과 설명이 함께 바뀐다', async () => {
    const sheet = (on: boolean) => (
      <ConversationSettingsSheet
        roomId={SECRET_GROUP}
        isSecretRoom
        myMessageLock={{ on, onToggle: jest.fn() }}
        onClose={jest.fn()}
      />
    );
    const view = await render(sheet(false), { wrapper });
    const toggle = await waitFor(() => view.getByTestId('copresence-toggle'));
    expect(toggle.props.accessibilityState).toEqual({ checked: false });
    expect(view.getByText(/^Off · /)).toBeTruthy();

    await view.rerender(sheet(true));
    expect(view.getByTestId('copresence-toggle').props.accessibilityState).toEqual({
      checked: true,
    });
    expect(view.getByText(/^On · /)).toBeTruthy();
    expect(view.queryByText(/^Off · /)).toBeNull();
  });

  it('한국어 설명 — 1:1 은 상대, 단톡은 멤버', async () => {
    useLanguageStore.setState({ language: 'ko' });
    const cases = [
      {
        roomId: SECRET_DIRECT,
        on: true,
        copy: '켜짐 · 내가 이 방에 있을 때만 상대가 내 메시지를 읽을 수 있어요.',
      },
      {
        roomId: SECRET_DIRECT,
        on: false,
        copy: '꺼짐 · 내가 방에 없어도 상대가 내 메시지를 읽을 수 있어요.',
      },
      {
        roomId: SECRET_GROUP,
        on: true,
        copy: '켜짐 · 내가 이 방에 있을 때만 멤버가 내 메시지를 읽을 수 있어요.',
      },
      {
        roomId: SECRET_GROUP,
        on: false,
        copy: '꺼짐 · 내가 방에 없어도 멤버가 내 메시지를 읽을 수 있어요.',
      },
    ];
    for (const { roomId, on, copy } of cases) {
      const view = await render(
        <ConversationSettingsSheet
          roomId={roomId}
          isSecretRoom
          myMessageLock={{ on, onToggle: jest.fn() }}
          onClose={jest.fn()}
        />,
        { wrapper },
      );
      await waitFor(() => view.getByText('내 메시지 잠금'));
      expect(view.getByText(copy)).toBeTruthy();
      await view.unmount();
    }
  });
});
