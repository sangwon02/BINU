/**
 * 라임이 보안 알림 — 목록을 올려 보는 동안은 라임이 줄에 대화가 지나간다(채팅을 가리지 않게).
 *
 * - 올려 보는 중에 온 알림: 뛰지도 말하지도 않고 작은 “!” 만.
 * - 맨 아래로 돌아오면(초안 그대로) 그때 4초 말한다.
 * - 작은 “!” 를 누르면 목록을 맨 아래로 내린 뒤 말한다.
 * - 맨 아래에서 온 알림은 그대로(“!” · 점프 · 말풍선).
 */
import { act, fireEvent, render, type RenderResult } from '@testing-library/react-native';
import React from 'react';

import { useAssistantSettingsStore } from '@/features/assistant/assistant-settings-store';
import { useAssistantStore } from '@/features/assistant/assistant-store';
import {
  POLICY_FOLD_MS,
  POLICY_SAY_AT_MS,
  POLICY_SAY_MS,
  POLICY_SCROLL_MS,
} from '@/features/assistant/companion/companion-model';
import {
  CompanionScope,
  CompanionStage,
  useCompanionController,
  type CompanionController,
} from '@/features/assistant/companion/companion-scope';
import type { LimePolicyNotice } from '@/features/assistant/companion/lime-policy-say';
import { useLanguageStore } from '@/features/i18n/language-store';

jest.mock('expo-secure-store', () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => undefined,
  deleteItemAsync: async () => undefined,
}));
jest.mock('@/features/assistant/assistant-service', () => ({
  assistantService: { setSuggestionStatus: async () => undefined },
}));

const ROOM = 'g_x';
const TICK = 80;

const NOTICE: LimePolicyNotice = {
  id: 1,
  loud: true,
  line: { lead: '보안 파일의 「', em: '단속·감사·점검 일정', tail: '」에 해당해요' },
  label: '보안 파일의 「단속·감사·점검 일정」에 해당할 수 있어요.',
};

const ctl: { c: CompanionController | null } = { c: null };
const scrollToLatest = jest.fn();

function Harness() {
  const c = useCompanionController({ roomId: ROOM, roomTitle: 'x', enabled: true, scrollToLatest });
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

async function open(): Promise<RenderResult> {
  const view = await render(<Harness />);
  await act(async () => {});
  await fireEvent(view.getByTestId('companion-stage'), 'layout', {
    nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 600 } },
  });
  return view;
}

async function scrollTo(offset: number) {
  await act(async () => controller().listScroll(offset));
}

const has = (view: RenderResult, id: string) => view.queryByTestId(id) !== null;

beforeEach(() => {
  jest.useFakeTimers({ now: new Date(2026, 11, 1, 20, 18) });
  useLanguageStore.setState({ language: 'ko' });
  useAssistantStore.getState().clearAll();
  useAssistantSettingsStore.setState({ visibility: 'always', hydrated: true });
  scrollToLatest.mockClear();
});

afterEach(() => {
  jest.useRealTimers();
});

describe('목록을 올려 보는 중에 온 보안 알림', () => {
  it('뛰지도 말하지도 않고 작은 “!” 만 — 기다려도 말풍선은 나오지 않는다', async () => {
    const view = await open();
    try {
      await scrollTo(320);
      await act(async () => controller().policy(NOTICE));
      expect(has(view, 'companion-lime-hop')).toBe(false);
      expect(has(view, 'companion-policy-bang')).toBe(false);
      expect(has(view, 'companion-policy-say')).toBe(false);
      expect(has(view, 'companion-policy-mini')).toBe(true);
      expect(controller().api?.policyTalking).toBe(false);
      await advance(POLICY_SAY_AT_MS + POLICY_SAY_MS + TICK);
      expect(has(view, 'companion-policy-say')).toBe(false);
      expect(has(view, 'companion-policy-mini')).toBe(true);
    } finally {
      await view.unmount();
    }
  });

  it('맨 아래로 돌아오면(초안 그대로) 그때 뛰지 않고 4초 말한다', async () => {
    const view = await open();
    try {
      await scrollTo(320);
      await act(async () => controller().policy(NOTICE));
      await advance(3_000);
      await scrollTo(120);
      expect(has(view, 'companion-policy-say')).toBe(false);
      // 맨 아래 — 시계를 기다리지 않고 바로 그린다.
      await scrollTo(0);
      expect(has(view, 'companion-policy-say')).toBe(true);
      expect(has(view, 'companion-lime-hop')).toBe(false);
      expect(has(view, 'companion-policy-mini')).toBe(false);
      await advance(POLICY_SAY_MS - 3 * TICK);
      expect(has(view, 'companion-policy-say')).toBe(true);
      await advance(3 * TICK + POLICY_FOLD_MS + TICK);
      expect(has(view, 'companion-policy-say')).toBe(false);
      expect(has(view, 'companion-policy-mini')).toBe(true);
      // 한 번 말했으면 다시 올렸다 내려도 말하지 않는다.
      await scrollTo(320);
      await scrollTo(0);
      await advance(TICK);
      expect(has(view, 'companion-policy-say')).toBe(false);
    } finally {
      await view.unmount();
    }
  });

  it('작은 “!” 를 누르면 목록을 맨 아래로 내린 뒤 말한다 — 내리는 중간 위치에는 접지 않는다', async () => {
    const view = await open();
    try {
      await scrollTo(320);
      await act(async () => controller().policy(NOTICE));
      await advance(1_000);
      await fireEvent.press(view.getByTestId('companion-policy-mini'));
      expect(scrollToLatest).toHaveBeenCalledTimes(1);
      // 아직 내리는 중 — 작은 “!” 그대로.
      expect(has(view, 'companion-policy-say')).toBe(false);
      expect(has(view, 'companion-policy-mini')).toBe(true);
      await scrollTo(150);
      await advance(POLICY_SCROLL_MS + TICK);
      expect(has(view, 'companion-policy-say')).toBe(true);
      expect(has(view, 'companion-lime-hop')).toBe(false);
      await scrollTo(0);
      expect(has(view, 'companion-policy-say')).toBe(true);
      // 다 내려간 뒤 다시 올리면 접는다.
      await scrollTo(320);
      await advance(POLICY_FOLD_MS + TICK);
      expect(has(view, 'companion-policy-say')).toBe(false);
      expect(has(view, 'companion-policy-mini')).toBe(true);
    } finally {
      await view.unmount();
    }
  });

  it('라임이를 눌러도 같다 — 맨 아래로 내린 뒤 말한다', async () => {
    const view = await open();
    try {
      await scrollTo(320);
      await act(async () => controller().policy(NOTICE));
      await fireEvent.press(view.getByTestId('companion-lime'));
      expect(scrollToLatest).toHaveBeenCalledTimes(1);
      await advance(POLICY_SCROLL_MS + TICK);
      expect(has(view, 'companion-policy-say')).toBe(true);
    } finally {
      await view.unmount();
    }
  });
});

describe('맨 아래에서 온 보안 알림', () => {
  it('그대로 “!” 하며 뛰고 말한다 — 작은 “!” 를 눌러도 목록을 내리지 않는다', async () => {
    const view = await open();
    try {
      await scrollTo(2);
      await act(async () => controller().policy(NOTICE));
      expect(has(view, 'companion-lime-hop')).toBe(true);
      expect(has(view, 'companion-policy-bang')).toBe(true);
      await advance(POLICY_SAY_AT_MS + TICK);
      expect(has(view, 'companion-policy-say')).toBe(true);
      await advance(POLICY_SAY_MS + POLICY_FOLD_MS + TICK);
      expect(has(view, 'companion-policy-mini')).toBe(true);
      await fireEvent.press(view.getByTestId('companion-policy-mini'));
      expect(scrollToLatest).not.toHaveBeenCalled();
      expect(has(view, 'companion-policy-say')).toBe(true);
    } finally {
      await view.unmount();
    }
  });

  it('말하던 중에 올리면 바로 접는다', async () => {
    const view = await open();
    try {
      await act(async () => controller().policy(NOTICE));
      await advance(POLICY_SAY_AT_MS + TICK);
      expect(has(view, 'companion-policy-say')).toBe(true);
      await scrollTo(320);
      await advance(POLICY_FOLD_MS + TICK);
      expect(has(view, 'companion-policy-say')).toBe(false);
      expect(has(view, 'companion-policy-mini')).toBe(true);
    } finally {
      await view.unmount();
    }
  });
});
