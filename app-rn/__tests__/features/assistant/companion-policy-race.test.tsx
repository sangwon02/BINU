/**
 * 라임이 보안 알림 — 무대 컨트롤러에서 한 번에 하나만 말하는가.
 *
 * - 무대가 숨은(픽셀 움직임 · 검색) 동안 온 알림: 다시 나오면 늦게 뛰지 않고, 말풍선을 처음부터 4초 보인다.
 * - 줄 선 제안: 보안 말풍선이 말하는 동안 다음 제안을 꺼내지 않는다(보안 말풍선을 잘라 먹지 않게).
 * - 잠깐 말(입력 중 일정 겹침): 보안 말풍선과 함께 말하지 않는다 — 어느 쪽이 먼저 와도 보안 말풍선 뒤에.
 */
import { act, fireEvent, render, type RenderResult } from '@testing-library/react-native';
import React from 'react';

import { useAssistantSettingsStore } from '@/features/assistant/assistant-settings-store';
import { useAssistantStore } from '@/features/assistant/assistant-store';
import {
  ALERT_MS,
  POLICY_FOLD_MS,
  POLICY_SAY_AT_MS,
  POLICY_SAY_MS,
} from '@/features/assistant/companion/companion-model';
import {
  CompanionScope,
  CompanionStage,
  useCompanionController,
  type CompanionController,
} from '@/features/assistant/companion/companion-scope';
import type { LimePolicyNotice } from '@/features/assistant/companion/lime-policy-say';
import type { Suggestion } from '@/features/assistant/suggestion';
import { useLanguageStore } from '@/features/i18n/language-store';

jest.mock('expo-secure-store', () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => undefined,
  deleteItemAsync: async () => undefined,
}));
jest.mock('@/features/assistant/assistant-service', () => ({
  assistantService: {
    setSuggestionStatus: async (roomId: string, id: string, status: never) => {
      const { useAssistantStore: store } = jest.requireActual<
        typeof import('@/features/assistant/assistant-store')
      >('@/features/assistant/assistant-store');
      store.getState().setStatus(roomId, id, status);
    },
  },
}));

const ROOM = 'g_x';
const SAT6 = new Date(2026, 11, 5, 18, 0).getTime();
const TICK = 80;

const suggestion = (n: number): Suggestion => ({
  id: `${ROOM}:${n}:calendar:${SAT6}`,
  roomId: ROOM,
  messageId: `m${n}`,
  kind: 'calendar',
  status: 'pending',
  planKey: `${ROOM}:${n}`,
  createdAt: n,
  startAt: SAT6,
  endAt: SAT6 + 3_600_000,
  place: '을지로 3가',
  missing: [],
  meridiemGuessed: false,
});

const NOTICE: LimePolicyNotice = {
  id: 1,
  loud: true,
  line: { lead: '보안 파일의 「', em: '단속·감사·점검 일정', tail: '」에 해당해요' },
  label: '보안 파일의 「단속·감사·점검 일정」에 해당할 수 있어요.',
};
const CLASH = '그 시간엔 ‘저녁 약속’이 있어요!';

const ctl: { c: CompanionController | null; setEnabled: (v: boolean) => void } = {
  c: null,
  setEnabled: () => undefined,
};

function Harness() {
  const [enabled, setEnabled] = React.useState(true);
  ctl.setEnabled = setEnabled;
  const c = useCompanionController({ roomId: ROOM, roomTitle: 'x', enabled });
  ctl.c = c;
  return (
    <CompanionScope controller={c}>
      <CompanionStage />
    </CompanionScope>
  );
}

const controller = () => {
  if (ctl.c === null) throw new Error('controller');
  return ctl.c;
};

async function advance(ms: number) {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
}

async function layout(view: RenderResult) {
  await fireEvent(view.getByTestId('companion-stage'), 'layout', {
    nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 600 } },
  });
}

async function open(): Promise<RenderResult> {
  const view = await render(<Harness />);
  await act(async () => {});
  await layout(view);
  return view;
}

const has = (view: RenderResult, id: string) => view.queryByTestId(id) !== null;

beforeEach(() => {
  jest.useFakeTimers({ now: new Date(2026, 11, 1, 20, 18) });
  useLanguageStore.setState({ language: 'ko' });
  useAssistantStore.getState().clearAll();
  useAssistantSettingsStore.setState({ visibility: 'always', hydrated: true });
});

afterEach(() => {
  jest.useRealTimers();
});

describe('무대가 숨은 동안 온 알림', () => {
  it('다시 나오면 늦게 뛰지 않고, 말풍선을 지금부터 4초 보인다', async () => {
    const view = await open();
    try {
      await act(async () => ctl.setEnabled(false));
      expect(has(view, 'companion-stage')).toBe(false);
      // 진동은 이 순간(무대는 숨어 있다).
      await act(async () => controller().policy(NOTICE));
      await advance(3_000);
      await act(async () => ctl.setEnabled(true));
      expect(has(view, 'companion-lime-hop')).toBe(false);
      expect(has(view, 'companion-policy-bang')).toBe(false);
      await layout(view);
      await advance(TICK);
      expect(has(view, 'companion-policy-say')).toBe(true);
      // 숨기 전 시각으로 접히지 않는다 — 다시 나온 때부터 4초.
      await advance(POLICY_SAY_MS - 3 * TICK);
      expect(has(view, 'companion-policy-say')).toBe(true);
      await advance(3 * TICK + POLICY_FOLD_MS + TICK);
      expect(has(view, 'companion-policy-say')).toBe(false);
      expect(has(view, 'companion-policy-mini')).toBe(true);
    } finally {
      await view.unmount();
    }
  });

  it('이미 접힌 알림은 다시 나와도 뛰거나 말하지 않는다(작은 “!” 그대로)', async () => {
    const view = await open();
    try {
      await act(async () => controller().policy(NOTICE));
      await advance(POLICY_SAY_AT_MS + POLICY_SAY_MS + POLICY_FOLD_MS + TICK);
      expect(has(view, 'companion-policy-mini')).toBe(true);
      await act(async () => ctl.setEnabled(false));
      await advance(2_500);
      await act(async () => ctl.setEnabled(true));
      expect(has(view, 'companion-lime-hop')).toBe(false);
      await layout(view);
      await advance(TICK);
      expect(has(view, 'companion-lime-hop')).toBe(false);
      expect(has(view, 'companion-policy-say')).toBe(false);
      expect(has(view, 'companion-policy-mini')).toBe(true);
    } finally {
      await view.unmount();
    }
  });
});

describe('줄 선 제안', () => {
  it('보안 말풍선이 말하는 동안 다음 제안을 꺼내지 않는다 — 말을 마치면 꺼낸다', async () => {
    const view = await open();
    try {
      await act(async () => {
        useAssistantStore.getState().add(suggestion(1));
      });
      await advance(ALERT_MS + 200);
      expect(has(view, 'lime-say')).toBe(true);
      await act(async () => {
        useAssistantStore.getState().add(suggestion(2));
      });
      await advance(100);
      await act(async () => controller().policy(NOTICE));
      await advance(POLICY_SAY_AT_MS + 100);
      expect(has(view, 'companion-policy-say')).toBe(true);
      expect(controller().api?.phase).toBe('pending');
      // 다음 제안의 “!” · 말이 보안 말풍선을 잘라 먹지 않는다.
      await advance(ALERT_MS + 200);
      expect(has(view, 'companion-policy-say')).toBe(true);
      expect(has(view, 'lime-say')).toBe(false);
      expect(controller().api?.phase).toBe('pending');
      // 보안 말풍선이 접히면 다음 제안이 나온다.
      await advance(POLICY_SAY_MS + POLICY_FOLD_MS);
      expect(has(view, 'companion-policy-say')).toBe(false);
      expect(controller().api?.phase).toBe('alert');
      expect(controller().api?.current?.id).toBe(suggestion(2).id);
      await advance(ALERT_MS + 200);
      expect(has(view, 'lime-say')).toBe(true);
    } finally {
      await view.unmount();
    }
  });
});

describe('잠깐 말(일정 겹침)', () => {
  it('보안 알림 뒤에 온 잠깐 말은 보안 말풍선이 접힌 뒤에 한다', async () => {
    const view = await open();
    try {
      await act(async () => controller().policy(NOTICE));
      await act(async () => controller().api?.notice(CLASH));
      await advance(POLICY_SAY_AT_MS + 100);
      expect(has(view, 'companion-policy-say')).toBe(true);
      expect(has(view, 'lime-say')).toBe(false);
      await advance(POLICY_SAY_MS + POLICY_FOLD_MS);
      expect(has(view, 'companion-policy-say')).toBe(false);
      expect(view.getByTestId('lime-say')).toHaveTextContent(CLASH, { exact: false });
    } finally {
      await view.unmount();
    }
  });

  it('잠깐 말이 떠 있을 때 온 보안 알림은 잠깐 말을 거두고 먼저 말한다 — 끝나면 잠깐 말을 다시 한다', async () => {
    const view = await open();
    try {
      await act(async () => controller().api?.notice(CLASH));
      expect(view.getByTestId('lime-say')).toHaveTextContent(CLASH, { exact: false });
      await advance(500);
      await act(async () => controller().policy(NOTICE));
      expect(has(view, 'lime-say')).toBe(false);
      await advance(POLICY_SAY_AT_MS + 100);
      expect(has(view, 'companion-policy-say')).toBe(true);
      expect(has(view, 'lime-say')).toBe(false);
      // 처음 띄울 때 건 지우기 시계가 다시 한 말을 지우지 않는다.
      await advance(POLICY_SAY_MS + POLICY_FOLD_MS);
      expect(has(view, 'companion-policy-say')).toBe(false);
      expect(view.getByTestId('lime-say')).toHaveTextContent(CLASH, { exact: false });
      await advance(2_000);
      expect(view.getByTestId('lime-say')).toHaveTextContent(CLASH, { exact: false });
      await advance(1_000);
      expect(has(view, 'lime-say')).toBe(false);
    } finally {
      await view.unmount();
    }
  });

  it('작은 “!” 를 눌러 다시 말할 때도 떠 있던 잠깐 말을 거둔다', async () => {
    const view = await open();
    try {
      await act(async () => controller().policy(NOTICE));
      await advance(POLICY_SAY_AT_MS + POLICY_SAY_MS + POLICY_FOLD_MS + TICK);
      expect(has(view, 'companion-policy-mini')).toBe(true);
      await act(async () => controller().api?.notice(CLASH));
      expect(view.getByTestId('lime-say')).toHaveTextContent(CLASH, { exact: false });
      await fireEvent.press(view.getByTestId('companion-policy-mini'));
      expect(has(view, 'companion-policy-say')).toBe(true);
      expect(has(view, 'lime-say')).toBe(false);
      await advance(POLICY_SAY_MS + POLICY_FOLD_MS);
      expect(view.getByTestId('lime-say')).toHaveTextContent(CLASH, { exact: false });
    } finally {
      await view.unmount();
    }
  });
});
