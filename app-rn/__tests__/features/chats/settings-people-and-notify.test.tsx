/**
 * 채팅 설정 시트 — '채팅참여자' 행과 비밀 1:1 알림 안내.
 *
 * 1) **채팅참여자** — 그룹은 단톡방 정보 화면으로, 1:1 은 상대 프로필로 간다.
 *    비밀 1:1 은 방 id 가 해시라 상대를 역산할 수 없다. 상대를 모르면 `sd_<hex64>` 를
 *    friendId 로 넘기게 되는데 그러면 프로필 화면이 404 를 그린다 — 그래서 **행을
 *    아예 안 그린다**(침묵이 낫다).
 * 2) **비밀 1:1 알림 스위치** — `chat-notifications.ts` 의 `post()` 가 비밀 1:1 을
 *    확정적으로 막으므로 스위치를 켜도 꺼도 아무 일이 없었다. 거짓 UI 를 없애고
 *    사유 문구로 바꾼다. ⚠️ 비밀 **그룹**은 알림이 값을 가지므로 스위치가 남아야 한다.
 */

const mockPush = jest.fn();

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, back: jest.fn(), replace: jest.fn() }),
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
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import React, { createElement, type ReactNode } from 'react';

import { ConversationSettingsSheet } from '@/features/chats/components/conversation-settings-sheet';

function wrapper({ children }: { children: ReactNode }) {
  return createElement(QueryClientProvider, { client: new QueryClient() }, children);
}

const SG = `sg_${'a'.repeat(64)}`;
const SD = `sd_${'b'.repeat(64)}`;

beforeEach(() => mockPush.mockClear());
afterEach(() => cleanup());

describe('채팅참여자 행', () => {
  it('일반 1:1 은 상대 프로필로 간다 — 방 id 가 곧 상대다', async () => {
    const onClose = jest.fn();
    const view = await render(
      <ConversationSettingsSheet roomId="bob" isSecretRoom={false} onClose={onClose} />,
      { wrapper },
    );

    const row = await waitFor(() => view.getByTestId('settings-people-profile'));
    fireEvent.press(row);

    // 모달 위로 push 하면 새 화면이 시트 뒤에 깔린다 — 닫고 나서 이동한다.
    expect(onClose).toHaveBeenCalled();
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/friend/[friendId]',
      params: { friendId: 'bob' },
    });
  });

  it('비밀 1:1 은 넘겨받은 상대로 간다', async () => {
    const view = await render(
      <ConversationSettingsSheet roomId={SD} isSecretRoom peerUserId="alice" onClose={() => {}} />,
      { wrapper },
    );

    fireEvent.press(await waitFor(() => view.getByTestId('settings-people-profile')));
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/friend/[friendId]',
      params: { friendId: 'alice' },
    });
  });

  it('비밀 1:1 인데 상대를 모르면 행을 안 그린다 — 방 id 해시로는 404 가 된다', async () => {
    const view = await render(
      <ConversationSettingsSheet roomId={SD} isSecretRoom onClose={() => {}} />,
      { wrapper },
    );

    await waitFor(() => expect(view.queryByTestId('pin-row')).not.toBeNull());
    expect(view.queryByTestId('settings-people-profile')).toBeNull();
  });

  it('그룹은 단톡방 정보 화면으로 간다 — 기존 진입점 testID 를 유지한다', async () => {
    // ⚠️ testID `settings-group-info` 는 진입점이 지워졌다 되살아난 사고를 지키는 id 다.
    const view = await render(
      <ConversationSettingsSheet roomId={SG} isSecretRoom onClose={() => {}} />,
      { wrapper },
    );

    const row = await waitFor(() => view.getByTestId('settings-group-info'));
    fireEvent.press(row);
    expect(mockPush).toHaveBeenCalled();
    expect(view.queryByTestId('settings-people-profile')).toBeNull();
  });
});

describe('비밀 1:1 알림', () => {
  it('스위치 대신 사유를 적는다 — 켜도 꺼도 알림이 안 오던 거짓 UI 였다', async () => {
    const view = await render(
      <ConversationSettingsSheet roomId={SD} isSecretRoom peerUserId="alice" onClose={() => {}} />,
      { wrapper },
    );

    await waitFor(() => expect(view.queryByTestId('settings-no-notify-note')).not.toBeNull());
    // 줄 제목(Notifications)은 사유와 함께 남는다 — 사라져야 하는 것은 **스위치**다.
    // 남는 스위치는 Tap to View 하나뿐이다.
    expect(view.getAllByRole('switch')).toHaveLength(1);
  });

  it('비밀 그룹에서는 알림 스위치가 남는다 — 그쪽은 값을 갖는다', async () => {
    const view = await render(
      <ConversationSettingsSheet roomId={SG} isSecretRoom onClose={() => {}} />,
      { wrapper },
    );

    await waitFor(() => expect(view.queryByText('Notifications')).not.toBeNull());
    expect(view.queryByTestId('settings-no-notify-note')).toBeNull();
  });

  it('일반 1:1 에서도 알림 스위치가 남는다', async () => {
    const view = await render(
      <ConversationSettingsSheet roomId="bob" isSecretRoom={false} onClose={() => {}} />,
      { wrapper },
    );

    await waitFor(() => expect(view.queryByText('Notifications')).not.toBeNull());
    expect(view.queryByTestId('settings-no-notify-note')).toBeNull();
  });
});

describe('방 비밀번호 이름', () => {
  it("행 이름이 '방 비밀번호' 다 — 예전 '화면잠금' 은 하는 일의 절반만 가리켰다", async () => {
    const view = await render(
      <ConversationSettingsSheet roomId={SG} isSecretRoom onClose={() => {}} />,
      { wrapper },
    );

    await waitFor(() => expect(view.queryByText('Chat Password')).not.toBeNull());
    expect(view.queryByText('화면잠금')).toBeNull();
  });
});
