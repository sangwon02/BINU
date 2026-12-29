/**
 * 설정의 ‘AI 모델’ 줄 — 저장 공간이 모자라 받지 못했으면 비워야 할 크기를 보여 준다.
 */
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import React from 'react';

import { useAssistantSettingsStore } from '@/features/assistant/assistant-settings-store';
import { setModelDownload } from '@/features/assistant/engine/model-download-store';
import {
  DEFAULT_MODEL_ID,
  modelSpec,
  setRuntimeModels,
} from '@/features/assistant/engine/model-registry';
import { LimeSettingsSection } from '@/features/assistant/settings/lime-settings-section';

jest.mock('expo-secure-store', () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
jest.mock('@/api/hooks/useConversations', () => ({
  useConversationList: () => ({ list: [] }),
}));
jest.mock('@/features/chats/chats-model', () => ({
  chatRowKey: () => '',
  toConversationRow: () => ({}),
  withPeerDisplayTitle: (row: unknown) => row,
}));
jest.mock('@/features/friends/use-display-name', () => ({
  useUserDisplayName: () => (username: string) => username,
}));
const mockPause = jest.fn(async (..._args: unknown[]) => undefined);
const mockSync = jest.fn(async (..._args: unknown[]) => false);
const mockRemove = jest.fn(async (..._args: unknown[]) => undefined);
const mockRemoveOthers = jest.fn(async (..._args: unknown[]) => undefined);
const mockHasOther = jest.fn(async (..._args: unknown[]) => false);
const mockUsingOlder = jest.fn((..._args: unknown[]) => false);
const mockModelState = jest.fn(
  async (..._args: unknown[]) => ({ kind: 'absent' }) as { kind: string },
);
jest.mock('@/features/assistant/assistant-service', () => ({
  assistantService: {
    engineMode: 'auto',
    refreshModelState: async () => false,
    usingOlderModel: (...args: unknown[]) => mockUsingOlder(...args),
    // 설정을 열 때 서버에 지금 모델을 묻는다(서명된 매니페스트).
    syncCurrentModel: (...args: unknown[]) => mockSync(...args),
    setSuggestionStatus: async () => undefined,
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
    aiRooms: {},
    visibility: 'always',
    leadMinutes: 60,
    calendarSuggestions: true,
    busSuggestions: true,
    phoneCalendar: true,
    hydrated: true,
  });
  setModelDownload({ kind: 'idle' });
  mockRemove.mockClear();
  mockRemoveOthers.mockClear();
  mockUsingOlder.mockReturnValue(false);
});

it('저장 공간이 모자라면 비워야 할 크기(0.1GB 단위 올림)를 보여 주고 받기 단추를 둔다', async () => {
  setModelDownload({ kind: 'error', message: 'not enough storage', freeUp: 340_000_000 });
  const view = await render(<LimeSettingsSection />);
  expect(view.getByText('Not enough storage — free up 0.4GB')).toBeTruthy();
  expect(view.getByTestId('settings-lime-model-download')).toBeTruthy();
  await view.unmount();
});

it('받다 만 조각이 있으면 받기와 함께 지우기를 둔다 — 남겨 둔 .part 를 버릴 수 있게', async () => {
  mockModelState.mockResolvedValueOnce({ kind: 'partial' });
  setModelDownload({ kind: 'error', message: 'network' });
  const view = await render(<LimeSettingsSection />);
  expect(await view.findByTestId('settings-lime-model-remove')).toBeTruthy();
  expect(view.getByTestId('settings-lime-model-download')).toBeTruthy();
  await view.unmount();
});

it('받지 않았고 조각도 없으면 받기만', async () => {
  const view = await render(<LimeSettingsSection />);
  expect(view.getByTestId('settings-lime-model-download')).toBeTruthy();
  expect(view.queryByTestId('settings-lime-model-remove')).toBeNull();
  await view.unmount();
});

it('받지 않았어도 앱이 쓰지 않는 옛 모델 파일이 남았으면 지우기를 둔다 — 누르면 옛 파일까지 지운다', async () => {
  mockHasOther.mockResolvedValueOnce(true);
  const view = await render(<LimeSettingsSection />);
  await fireEvent.press(await view.findByTestId('settings-lime-model-remove'));
  await waitFor(() => expect(mockRemoveOthers).toHaveBeenCalledTimes(1));
  expect(mockRemove).toHaveBeenCalledTimes(1);
  await view.unmount();
});

it('다른 실패는 그대로 ‘받기 실패’', async () => {
  setModelDownload({ kind: 'error', message: 'model download failed: 503' });
  const view = await render(<LimeSettingsSection />);
  expect(view.getByText('Download failed — Lime uses rules for now')).toBeTruthy();
  await view.unmount();
});

it('새 모델을 받기 전이라도 형식이 같은 옛 모델로 판정 중이면 ‘규칙’ 이 아니라 ‘지금 모델’ 이라고 한다', async () => {
  mockUsingOlder.mockReturnValue(true);
  const view = await render(<LimeSettingsSection />);
  expect(
    await view.findByText('New model not downloaded — Lime uses the current model'),
  ).toBeTruthy();
  expect(view.getByTestId('settings-lime-model-download')).toBeTruthy();
  await view.unmount();
});

it('옛 모델로 판정 중에 받기가 실패해도 ‘지금 모델’ 이라고 한다', async () => {
  mockUsingOlder.mockReturnValue(true);
  setModelDownload({ kind: 'error', message: 'model download failed: 503' });
  const view = await render(<LimeSettingsSection />);
  expect(
    await view.findByText('Download failed — Lime uses the current model for now'),
  ).toBeTruthy();
  await view.unmount();
});

it('열면 서버에 지금 모델을 바로 묻고, 지금 모델이 바뀌면 그 모델을 보이고 받아 둔 것을 다시 본다', async () => {
  mockSync.mockClear();
  mockModelState.mockClear();
  const view = await render(<LimeSettingsSection />);
  expect(mockSync).toHaveBeenCalledWith({ force: true });
  expect(view.getByText(`${DEFAULT_MODEL_ID} · sft · 0.8GB`)).toBeTruthy();
  const checks = mockModelState.mock.calls.length;
  try {
    await act(async () => {
      setRuntimeModels({
        current: { ...modelSpec(), id: 'student-pol2-q35-0.8b-q8_0', bytes: 1.9e9 },
        previous: [],
      });
    });
    expect(view.getByText('student-pol2-q35-0.8b-q8_0 · sft · 1.9GB')).toBeTruthy();
    expect(mockModelState.mock.calls.length).toBeGreaterThan(checks);
    // 다시 그려도 묻기는 연 때 한 번.
    expect(mockSync).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => setRuntimeModels({ current: null, previous: [] }));
  }
  await view.unmount();
});

it('받는 중이면 [멈춤] 은 받고 있는 받기를 멈춘다(pauseDownload)', async () => {
  mockPause.mockClear();
  setModelDownload({ kind: 'downloading', received: 1, total: 10 });
  const view = await render(<LimeSettingsSection />);
  await fireEvent.press(view.getByTestId('settings-lime-model-pause'));
  expect(mockPause).toHaveBeenCalledTimes(1);
  await view.unmount();
});
