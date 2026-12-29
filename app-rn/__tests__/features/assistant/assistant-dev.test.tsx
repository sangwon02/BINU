/**
 * 11단계 — 라임이 개발자 화면: 판정 기록(엔진 · 시간 · 토큰 · 입력 · 출력 · 폐기)과 탭 전환.
 */
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import React from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { useAssistantSettingsStore } from '@/features/assistant/assistant-settings-store';
import { InMemoryAssistantDao } from '@/features/assistant/db/assistant-db';
import { AssistantDevScreen } from '@/features/assistant/dev/assistant-dev-screen';

jest.mock('expo-router', () => ({ router: { back: jest.fn() } }));
const mockDao = new InMemoryAssistantDao();
jest.mock('@/features/assistant/assistant-service', () => ({
  assistantService: {
    engineMode: 'auto',
    currentEngine: () => ({ id: 'rules-fallback' }),
    dao: async () => mockDao,
    roomMemory: async () => ({
      plan: null,
      places: [{ v: '을지로 3가', m: 2, ts: 1 }],
      n_plans: 1,
    }),
  },
}));

const metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 0, left: 0, right: 0, bottom: 0 },
};

it('판정 기록을 보여 주고, 기억 탭은 AI 를 켠 방의 기억을 보여 준다', async () => {
  await mockDao.appendLog({
    kind: 'judge',
    roomId: 'g_capdigo',
    createdAt: new Date(2026, 11, 1, 20, 18, 5).getTime(),
    data: {
      engine: 'llama:qwen3.5-0.8b-q8_0',
      route: 'sched.propose',
      input: '[task] judge',
      raw: '{"i":1}',
      reject: 'format:t',
      confidence: 0.91,
      timing: {
        prefillMs: 120,
        decodeMs: 340,
        promptTokens: 410,
        cachedTokens: 380,
        generatedTokens: 22,
      },
    },
  });
  useAssistantSettingsStore.setState({ aiRooms: { 'group:g_capdigo': true }, hydrated: true });

  const view = await render(
    <SafeAreaProvider initialMetrics={metrics}>
      <AssistantDevScreen />
    </SafeAreaProvider>,
  );
  await waitFor(() => expect(view.getByText(/prefill 120ms/)).toBeTruthy());
  expect(view.getByText('llama:qwen3.5-0.8b-q8_0 · sched.propose · p(i)=0.91')).toBeTruthy();
  expect(view.getByText('폐기: format:t')).toBeTruthy();
  expect(view.getByText('{"i":1}')).toBeTruthy();

  await fireEvent.press(view.getByTestId('assistant-dev-tab-memory'));
  await waitFor(() => expect(view.getByText('g_capdigo')).toBeTruthy());
  expect(view.getByText(/을지로 3가/)).toBeTruthy();
  await view.unmount();
});

it('출시 빌드 기록(입력 · 출력 없음)은 원문을 남기지 않았다고 보여 준다', async () => {
  await mockDao.wipeAll();
  await mockDao.appendLog({
    kind: 'judge',
    roomId: 'g_capdigo',
    createdAt: new Date(2026, 11, 1, 20, 19, 0).getTime(),
    data: {
      messageId: 'm5',
      engine: 'llama:qwen3.5-0.8b-q8_0',
      route: 'sched.confirm',
      reject: null,
      confidence: null,
      timing: null,
    },
  });

  const view = await render(
    <SafeAreaProvider initialMetrics={metrics}>
      <AssistantDevScreen />
    </SafeAreaProvider>,
  );
  await waitFor(() =>
    expect(view.getAllByText('(출시 빌드 — 원문을 남기지 않는다)')).toHaveLength(2),
  );
  expect(view.queryByText('(규칙 · 대본 — 원문 없음)')).toBeNull();
  await view.unmount();
});
