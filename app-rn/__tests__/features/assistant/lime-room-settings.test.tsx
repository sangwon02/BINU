/**
 * 11단계 — 방 설정의 ‘AI가 기억한 것’ · ‘라임이가 찾은 약속’.
 */
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import React from 'react';

import { AssistantService } from '@/features/assistant/assistant-service';
import { useAssistantStore } from '@/features/assistant/assistant-store';
import { InMemoryAssistantDao } from '@/features/assistant/db/assistant-db';
import type { ModelStore } from '@/features/assistant/engine/model-store';
import { RoomMemory } from '@/features/assistant/memory/room-memory';
import { LimeRoomSettings } from '@/features/assistant/settings/lime-room-settings';
import { useLanguageStore } from '@/features/i18n/language-store';

const mockService = {
  roomMemory: jest.fn(),
  roomSuggestions: jest.fn(),
  editMemory: jest.fn(),
  setSuggestionStatus: jest.fn(async () => undefined),
};
jest.mock('@/features/assistant/assistant-service', () => {
  const actual = jest.requireActual('@/features/assistant/assistant-service');
  return {
    ...actual,
    assistantService: {
      roomMemory: (...a: unknown[]) => mockService.roomMemory(...a),
      roomSuggestions: (...a: unknown[]) => mockService.roomSuggestions(...a),
      editMemory: (...a: unknown[]) => mockService.editMemory(...a),
      setSuggestionStatus: (...a: unknown[]) => mockService.setSuggestionStatus(...(a as [])),
    },
  };
});

const MEMORY = {
  plan: {
    id: 1,
    status: 'agreed' as const,
    ts: 1,
    d: { v: '토요일', m: 1 },
    h: { v: '저녁 6시', m: 1 },
    l: { v: '을지로 3가', m: 2 },
  },
  places: [{ v: '을지로 3가', m: 2, ts: 1 }],
  n_plans: 1,
};

describe('RoomMemory.drop', () => {
  it('슬롯 하나 · 장소 하나 · 전부 — 남은 슬롯이 없으면 약속째', () => {
    const m = RoomMemory.fromJSON(MEMORY);
    m.drop({ kind: 'slot', key: 'h' });
    expect(m.plan?.h).toBeUndefined();
    m.drop({ kind: 'place', v: '을지로 3가', m: 2 });
    expect(m.places).toEqual([]);
    m.drop({ kind: 'slot', key: 'd' });
    m.drop({ kind: 'slot', key: 'l' });
    expect(m.plan).toBeNull();
    const all = RoomMemory.fromJSON(MEMORY);
    all.drop({ kind: 'all' });
    expect(all.toJSON()).toEqual({ plan: null, places: [], n_plans: 1 });
  });
});

describe('AssistantService 기억 지우기', () => {
  function service(dao = new InMemoryAssistantDao()) {
    const modelStore = {
      path: 'file:///m.gguf',
      state: async () => ({ kind: 'absent' as const }),
      pause: async () => undefined,
    } as unknown as ModelStore;
    return {
      s: new AssistantService({ openDao: async () => dao, events: () => [], modelStore }),
      dao,
    };
  }

  it('닫힌 방은 저장된 기억을 고친다', async () => {
    const { s, dao } = service();
    await dao.saveRoom({ roomId: 'g1', memory: MEMORY, nextSeq: 3, watermarkTs: 1, updatedAt: 1 });
    const after = await s.editMemory('g1', { kind: 'slot', key: 'l' });
    expect(after?.plan?.l).toBeUndefined();
    expect((await dao.loadRoom('g1'))?.memory.plan?.l).toBeUndefined();
    expect(await s.roomMemory('g1')).toEqual(after);
    expect(await s.editMemory('nope', { kind: 'all' })).toBeNull();
  });

  it('열린 방은 분석기 줄에서 고친다 — 다음 저장이 되살리지 않는다', async () => {
    const { s, dao } = service();
    await dao.saveRoom({ roomId: 'g1', memory: MEMORY, nextSeq: 3, watermarkTs: 1, updatedAt: 1 });
    await s.openRoom('g1');
    await s.editMemory('g1', { kind: 'all' });
    expect((await s.roomMemory('g1'))?.plan).toBeNull();
    expect((await dao.loadRoom('g1'))?.memory.plan).toBeNull();
    await s.resetSession();
  });
});

describe('LimeRoomSettings', () => {
  beforeEach(() => {
    useLanguageStore.setState({ language: 'ko' });
    useAssistantStore.getState().clearAll();
    mockService.roomMemory.mockResolvedValue(MEMORY);
    mockService.roomSuggestions.mockResolvedValue([
      {
        id: 's1',
        roomId: 'g1',
        messageId: 'd',
        kind: 'calendar',
        status: 'dismissed',
        planKey: 'g1:1',
        createdAt: 1,
        startAt: new Date(2026, 11, 5, 18).getTime(),
        place: '을지로 3가',
      },
    ]);
    mockService.editMemory.mockImplementation(async () => ({ ...MEMORY, places: [] }));
    mockService.setSuggestionStatus.mockClear();
  });
  afterEach(() => useLanguageStore.setState({ language: 'en' }));

  it('기억한 것과 찾은 약속을 보여 주고, 지우기 · 다시 보기', async () => {
    const onClose = jest.fn();
    const view = await render(<LimeRoomSettings roomId="g1" onClose={onClose} />);
    await waitFor(() => expect(view.getByTestId('lime-room-settings')).toBeTruthy());
    expect(view.getByText('토요일')).toBeTruthy();
    expect(view.getByText('저녁 6시')).toBeTruthy();
    expect(view.getByText('12월 5일 (토) 저녁 6시 · 을지로 3가')).toBeTruthy();
    expect(view.getByText('닫음')).toBeTruthy();

    await fireEvent.press(view.getByTestId('lime-room-memory-place-2-remove'));
    expect(mockService.editMemory).toHaveBeenCalledWith('g1', {
      kind: 'place',
      v: '을지로 3가',
      m: 2,
    });

    await fireEvent.press(view.getByTestId('lime-room-suggestion-reopen-s1'));
    expect(mockService.setSuggestionStatus).toHaveBeenCalledWith('g1', 's1', 'pending');
    expect(onClose).toHaveBeenCalled();
    await view.unmount();
  });

  it('기억도 제안도 없으면 아무것도 그리지 않는다', async () => {
    mockService.roomMemory.mockResolvedValue(null);
    mockService.roomSuggestions.mockResolvedValue([]);
    const view = await render(<LimeRoomSettings roomId="g1" onClose={() => {}} />);
    await waitFor(() => expect(mockService.roomSuggestions).toHaveBeenCalled());
    expect(view.queryByTestId('lime-room-settings')).toBeNull();
    await view.unmount();
  });
});
