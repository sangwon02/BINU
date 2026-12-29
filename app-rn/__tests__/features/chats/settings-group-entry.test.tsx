/**
 * 방 설정 시트의 **단톡방 정보 진입점**.
 *
 * 이번 작업의 핵심이다. 정보/초대 화면은 main 에서도 열리지 않던 화면이었고 —
 * 유일한 진입 경로가 죽은 평문 스레드였다 — 그래서 "레거시 고아" 로 통째로
 * 삭제됐다. 화면만 되살리면 같은 일이 다음 감사에서 그대로 반복된다.
 *
 * 진입점을 **헤더가 아니라 설정 시트**에 둔 근거: `ChatRoomHeader` 는 일반 1:1 ·
 * 일반 그룹 · 비밀 그룹 세 화면 공용이라 액션 슬롯을 뚫으면 세 방의 상단바가 같이
 * 바뀐다(`normal-group-thread-e2ee.tsx:375` 주석이 같은 이유로 헤더를 피했다).
 *
 * 지켜야 할 것:
 *   1. 일반 그룹(g_)과 비밀 그룹(sg_) **양쪽**에서 보인다.
 *   2. 1:1(일반·비밀)에서는 보이지 않는다 — 그쪽엔 방 정보 화면이 없다.
 *   3. 비밀 그룹에서는 "서버가 무엇을 보는가" 를 오해 없게 말한다.
 */

const mockPush = jest.fn();

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, back: jest.fn(), replace: jest.fn() }),
}));

jest.mock('@/features/chats/secret-pin-lock', () => ({
  hasPin: async () => false,
}));

jest.mock('@/api/hooks/useSecretRoom', () => ({
  useConversationPolicy: () => ({ data: null, dataUpdatedAt: 0 }),
  useUpdateConversationPolicy: () => ({ mutate: jest.fn(), isPending: false, isError: false }),
}));

// 비밀방 파괴 섹션이 렌더 시 방장 판정을 부른다 — 크립토 스토어 없이 돌게 대체.
jest.mock('@/features/chats/secret-blast', () => ({
  canBlastConversation: async () => false,
  blastSecretConversation: jest.fn(),
}));

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import React, { createElement, type ReactNode } from 'react';

import { ConversationSettingsSheet } from '@/features/chats/components/conversation-settings-sheet';
import { groupInfoRoute } from '@/features/chats/group-routes';

function wrapper({ children }: { children: ReactNode }) {
  return createElement(QueryClientProvider, { client: new QueryClient() }, children);
}

const GROUP_ID = 'g_'.padEnd(66, 'a');
const SECRET_GROUP_ID = 'sg_'.padEnd(67, 'b');

beforeEach(() => mockPush.mockClear());
afterEach(() => cleanup());

describe('채팅 설정 · 단톡방 정보 진입점', () => {
  it('일반 그룹에서 보이고, 누르면 시트를 닫고 정보 화면으로 간다', async () => {
    const onClose = jest.fn();
    const view = await render(
      <ConversationSettingsSheet roomId={GROUP_ID} isSecretRoom={false} onClose={onClose} />,
      { wrapper },
    );
    const row = await view.findByTestId('settings-group-info');
    fireEvent.press(row);
    // 모달 위에 화면을 push 하면 새 화면이 시트 뒤에 깔린다 — 닫고 나서 이동한다.
    expect(onClose).toHaveBeenCalled();
    expect(mockPush).toHaveBeenCalledWith(groupInfoRoute(GROUP_ID));
  });

  it('비밀 그룹에서도 보인다 (서버가 멤버·공지를 아는 축은 같다)', async () => {
    const view = await render(
      <ConversationSettingsSheet
        roomId={SECRET_GROUP_ID}
        isSecretRoom
        hasSecretKeyMeta={false}
        onClose={() => {}}
      />,
      { wrapper },
    );
    await waitFor(() => expect(view.queryByTestId('settings-group-info')).not.toBeNull());
    fireEvent.press(view.getByTestId('settings-group-info'));
    expect(mockPush).toHaveBeenCalledWith(groupInfoRoute(SECRET_GROUP_ID));
  });

  it('비밀 그룹에서는 서버가 보는 범위를 한 줄로 말한다', async () => {
    const view = await render(
      <ConversationSettingsSheet
        roomId={SECRET_GROUP_ID}
        isSecretRoom
        hasSecretKeyMeta={false}
        onClose={() => {}}
      />,
      { wrapper },
    );
    const note = await view.findByTestId('settings-group-secret-note');
    const text = String(note.props.children);
    expect(text).toContain('group name');
    expect(text).toContain('notices');
  });

  it('일반 그룹에는 비밀 그룹 안내가 없다', async () => {
    const view = await render(
      <ConversationSettingsSheet roomId={GROUP_ID} isSecretRoom={false} onClose={() => {}} />,
      { wrapper },
    );
    await view.findByTestId('settings-group-info');
    expect(view.queryByTestId('settings-group-secret-note')).toBeNull();
  });

  it.each([
    ['일반 1:1', 'peer-bob', false],
    ['비밀 1:1', 'r_secret_1to1', true],
  ])('%s 에서는 진입점이 없다', async (_label, roomId, isSecret) => {
    const view = await render(
      <ConversationSettingsSheet
        roomId={roomId}
        isSecretRoom={isSecret}
        hasSecretKeyMeta={false}
        onClose={() => {}}
      />,
      { wrapper },
    );
    await waitFor(() => expect(view.queryByText('Chat Settings')).not.toBeNull());
    expect(view.queryByTestId('settings-group-info')).toBeNull();
  });
});
