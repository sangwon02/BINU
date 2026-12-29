/**
 * 11단계 — 설정의 ‘라임이’ 구역: 보이기 · 알림 시점 · 제안 스위치 · AI 를 켠 방 끄기(떠 있던 제안 거둠).
 */
import { fireEvent, render } from '@testing-library/react-native';
import React from 'react';

import { useAssistantSettingsStore } from '@/features/assistant/assistant-settings-store';
import { useAssistantStore } from '@/features/assistant/assistant-store';
import { LimeSettingsSection } from '@/features/assistant/settings/lime-settings-section';

jest.mock('expo-secure-store', () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
jest.mock('@/api/hooks/useConversations', () => ({
  useConversationList: () => ({
    list: [
      { conversation_id: 'g_capdigo', type: 'group', title: '캡디고 동창', members: [] },
      // 친구가 아닌 사람이 먼저 보낸 1:1 — 로컬 행 제목이 내부 아이디다.
      { conversation_id: 'uxe99po2s1p6x', type: 'normal', title: 'uxe99po2s1p6x', members: [] },
    ],
  }),
}));
jest.mock('@/features/chats/chats-model', () => ({
  chatRowKey: (row: { id: string; isGroup: boolean }) =>
    `${row.isGroup ? 'group' : 'normal'}:${row.id}`,
  toConversationRow: (s: { conversation_id: string; type: string; title: string }) => ({
    id: s.conversation_id,
    title: s.title,
    isGroup: s.type === 'group',
    isSecret: false,
    isSecretGroup: false,
    peerUsername: s.type === 'group' ? null : s.conversation_id,
  }),
  withPeerDisplayTitle: jest.requireActual('@/features/chats/chats-model').withPeerDisplayTitle,
}));
jest.mock('@/features/friends/use-display-name', () => ({
  useUserDisplayName: () => (username: string) =>
    username === 'uxe99po2s1p6x' ? '민지' : username,
}));
const mockSetStatus = jest.fn(async () => undefined);
const mockPause = jest.fn(async (..._args: unknown[]) => undefined);
const mockSync = jest.fn(async (..._args: unknown[]) => false);
const mockRemove = jest.fn(async (..._args: unknown[]) => undefined);
const mockRemoveOthers = jest.fn(async (..._args: unknown[]) => undefined);
const mockHasOther = jest.fn(async (..._args: unknown[]) => false);
const mockModelState = jest.fn(
  async (..._args: unknown[]) => ({ kind: 'absent' }) as { kind: string },
);
jest.mock('@/features/assistant/assistant-service', () => ({
  assistantService: {
    engineMode: 'auto',
    refreshModelState: async () => false,
    usingOlderModel: () => false,
    // 설정을 열 때 서버에 지금 모델을 묻는다(서명된 매니페스트).
    syncCurrentModel: (...args: unknown[]) => mockSync(...args),
    setSuggestionStatus: (...a: unknown[]) => mockSetStatus(...(a as [])),
    downloadModel: jest.fn(async () => undefined),
    pauseDownload: (...args: unknown[]) => mockPause(...args),
    modelStore: {
      pause: jest.fn(),
      remove: (...args: unknown[]) => mockRemove(...args),
      removeOtherModels: (...args: unknown[]) => mockRemoveOthers(...args),
      hasOtherModel: (...args: unknown[]) => mockHasOther(...args),
      state: (...args: unknown[]) => mockModelState(...args),
    },
  },
}));

beforeEach(() => {
  useAssistantSettingsStore.setState({
    aiRooms: { 'group:g_capdigo': true },
    visibility: 'always',
    leadMinutes: 60,
    calendarSuggestions: true,
    busSuggestions: true,
    phoneCalendar: true,
    hydrated: true,
  });
  useAssistantStore.getState().clearAll();
  mockSetStatus.mockClear();
});

it('보이기 · 알림 시점 · 버스 제안을 바꾼다', async () => {
  const view = await render(<LimeSettingsSection />);
  await fireEvent.press(view.getByTestId('settings-lime-visibility-alerts'));
  expect(useAssistantSettingsStore.getState().visibility).toBe('alerts');
  await fireEvent.press(view.getByTestId('settings-lime-lead-30'));
  expect(useAssistantSettingsStore.getState().leadMinutes).toBe(30);
  await fireEvent(view.getByTestId('settings-lime-bus'), 'valueChange', false);
  expect(useAssistantSettingsStore.getState().busSuggestions).toBe(false);
  expect(view.getByText('Not downloaded — Lime uses rules')).toBeTruthy();
  await view.unmount();
});

it('AI 를 켠 방 — 이름으로 보이고, 끄면 그 방의 떠 있던 제안을 거둔다', async () => {
  useAssistantStore.getState().add({
    id: 's1',
    roomId: 'g_capdigo',
    messageId: 'd',
    kind: 'calendar',
    status: 'pending',
    planKey: 'g_capdigo:1',
    createdAt: 1,
  });
  const view = await render(<LimeSettingsSection />);
  expect(view.getByText('캡디고 동창')).toBeTruthy();
  await fireEvent.press(view.getByTestId('settings-lime-room-off-group:g_capdigo'));
  expect(useAssistantSettingsStore.getState().aiRooms).toEqual({});
  expect(mockSetStatus).toHaveBeenCalledWith('g_capdigo', 's1', 'withdrawn');
  await view.unmount();
});

it('친구가 아닌 사람의 1:1 — 내부 아이디 대신 대화 목록과 같은 이름', async () => {
  useAssistantSettingsStore.setState({ aiRooms: { 'normal:uxe99po2s1p6x': true } });
  const view = await render(<LimeSettingsSection />);
  expect(view.getByText('민지')).toBeTruthy();
  expect(view.queryByText('uxe99po2s1p6x')).toBeNull();
  await view.unmount();
});
