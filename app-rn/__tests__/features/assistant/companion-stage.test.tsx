/**
 * 9단계 — 라임이 무대 흐름(프로토타입 장면 2 · 4): 제안 → “!”(근거 테두리) → 말풍선 → 카드 → 넣기 → 토스트,
 * 이동 질문 → 접힘 → 작은 “!” → 카드 → 알아보기 → ‘준비 중’.
 */
import { act, fireEvent, render, renderHook } from '@testing-library/react-native';
import React from 'react';
import { AccessibilityInfo } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { useAssistantSettingsStore } from '@/features/assistant/assistant-settings-store';
import { useAssistantStore } from '@/features/assistant/assistant-store';
import { ALERT_MS, SAY_TIMEOUT_MS } from '@/features/assistant/companion/companion-model';
import {
  CompanionScope,
  CompanionStage,
  useCompanionController,
} from '@/features/assistant/companion/companion-scope';
import { useLimeGlowStore } from '@/features/assistant/companion/use-lime-glow';
import { modelSpec, setRuntimeModels } from '@/features/assistant/engine/model-registry';
import { useLimeReportDraftStore } from '@/features/assistant/report/report-draft-store';
import type { MissedReport, ReportContext } from '@/features/assistant/report/report-model';
import type { Suggestion } from '@/features/assistant/suggestion';
import { useLanguageStore } from '@/features/i18n/language-store';
import { useScheduleStore } from '@/features/schedule/schedule-store';
import { NAVIGATE_DEBOUNCE_MS, resetNavigateGuard } from '@/lib/navigate-once';

jest.mock('expo-secure-store', () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
let mockNotificationId = 0;
jest.mock('expo-notifications', () => ({
  setNotificationChannelAsync: async () => {},
  AndroidImportance: { HIGH: 4 },
  SchedulableTriggerInputTypes: { DATE: 'date' },
  scheduleNotificationAsync: async () => `n${++mockNotificationId}`,
  cancelScheduledNotificationAsync: async () => {},
}));
jest.mock('@/features/schedule/phone-calendar', () => ({
  addToPhoneCalendar: async () => 'os1',
  updatePhoneEvent: async () => {},
  removeFromPhoneCalendar: async () => {},
}));
const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  ...jest.requireActual<typeof import('expo-router')>('expo-router'),
  router: { push: (...a: unknown[]) => mockPush(...a) },
}));
const mockOpenBus = jest.fn(async () => ({ connected: false }));
jest.mock('@/features/assistant/assistant-service', () => ({
  assistantService: {
    setSuggestionStatus: async (roomId: string, id: string, status: never) => {
      const { useAssistantStore: store } = jest.requireActual<
        typeof import('@/features/assistant/assistant-store')
      >('@/features/assistant/assistant-store');
      store.getState().setStatus(roomId, id, status);
    },
    openBusFromSuggestion: (...a: unknown[]) => mockOpenBus(...(a as [])),
    // 새 모델 제안의 문구 — 형식이 같은 옛 모델로 판정하는 중인가.
    usingOlderModel: () => false,
  },
}));

const ROOM = 'g_capdigo';
const SAT6 = new Date(2026, 11, 5, 18, 0).getTime();

/** 스레드 훅(`useLimeRoom`)이 넘기는 함수 — 목록에서 그 근거 메시지로 뽑는다. */
const mockReportContext = jest.fn<ReportContext, [string]>();
/** 같은 훅이 넘기는 함수 — 화면에 보이는 곳을 경계로 고정해 뽑는다. */
const mockMissedReport = jest.fn<MissedReport, []>();

let offerDue = false;
const mockAnswerOffer = jest.fn<void, [boolean]>();

function Harness() {
  // 방 훅처럼 답하면 내린다.
  const [due, setDue] = React.useState(offerDue);
  const answer = React.useCallback((accept: boolean) => {
    mockAnswerOffer(accept);
    setDue(false);
  }, []);
  const c = useCompanionController({
    roomId: ROOM,
    roomTitle: '캡디고 동창',
    enabled: true,
    reportContext: mockReportContext,
    missedReport: mockMissedReport,
    modelOfferDue: due,
    answerModelOffer: answer,
  });
  return (
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 390, height: 844 },
        insets: { top: 0, left: 0, right: 0, bottom: 0 },
      }}
    >
      <CompanionScope controller={c}>
        <CompanionStage />
      </CompanionScope>
    </SafeAreaProvider>
  );
}

const calendar: Suggestion = {
  id: `${ROOM}:1:calendar:${SAT6}`,
  roomId: ROOM,
  messageId: 'd',
  kind: 'calendar',
  status: 'pending',
  planKey: `${ROOM}:1`,
  createdAt: 1,
  startAt: SAT6,
  endAt: SAT6 + 3_600_000,
  place: '을지로 3가',
  missing: [],
  meridiemGuessed: false,
};

async function advance(ms: number) {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
}

async function mount() {
  const view = await render(<Harness />);
  await act(async () => {});
  await fireEvent(view.getByTestId('companion-stage'), 'layout', {
    nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 600 } },
  });
  return view;
}

beforeEach(() => {
  jest.useFakeTimers({ now: new Date(2026, 11, 1, 20, 18) });
  useLanguageStore.setState({ language: 'ko' });
  useAssistantStore.getState().clearAll();
  useAssistantSettingsStore.setState({
    visibility: 'always',
    leadMinutes: 60,
    busSuggestions: true,
    calendarSuggestions: true,
    phoneCalendar: true,
    hydrated: true,
  });
  useScheduleStore.setState({ events: [], hydrated: true });
  offerDue = false;
  mockAnswerOffer.mockClear();
  mockOpenBus.mockClear();
  mockPush.mockClear();
  resetNavigateGuard();
  mockReportContext.mockReset();
  mockReportContext.mockReturnValue({ messages: [], anchorWithheld: true });
  mockMissedReport.mockReset();
  mockMissedReport.mockReturnValue({
    messages: [],
    anchorWithheld: false,
    anchorMessageId: 'c',
    current: () => ({ messages: [], anchorWithheld: false }),
  });
  useLimeReportDraftStore.setState({ draft: null, shown: null });
});

afterEach(() => {
  jest.useRealTimers();
  useLanguageStore.setState({ language: 'en' });
});

it('항상 보이기 — 제안이 없어도 집에 서 있다, 알릴 때만이면 숨는다', async () => {
  const view = await mount();
  expect(view.getByTestId('companion-lime')).toBeTruthy();
  await act(async () => {
    useAssistantSettingsStore.setState({ visibility: 'alerts' });
  });
  expect(view.queryByTestId('companion-lime', { includeHiddenElements: true })).toBeNull();
  await view.unmount();
});

describe('라임이 누르기', () => {
  const picked: MissedReport = {
    messages: [{ messageId: 'c', role: 'peer', text: '내일 3시 어때?', ts: 1 }],
    anchorWithheld: false,
    anchorMessageId: 'c',
    current: () => ({ messages: [], anchorWithheld: true }),
  };

  it('제안이 없으면 제보 화면을 연다 — 말하지 않은 곳을 제보한다', async () => {
    mockMissedReport.mockReturnValue(picked);
    const view = await mount();
    await fireEvent.press(view.getByTestId('companion-lime'));

    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith('/lime-report');
    expect(mockMissedReport).toHaveBeenCalledTimes(1);
    const { draft, shown } = useLimeReportDraftStore.getState();
    expect(draft).toMatchObject({
      roomId: ROOM,
      suggestion: null,
      anchorMessageId: 'c',
      anchorWithheld: false,
    });
    expect(draft?.messages).toBe(picked.messages);
    expect(draft?.current).toBe(picked.current);
    expect(shown?.messages).toBe(picked.messages);
    await view.unmount();
  });

  it('제안이 있으면 카드를 펼친다 — 제보는 카드의 [제보] 로, 그 제안에 묶인다', async () => {
    const view = await mount();
    await act(async () => {
      useAssistantStore.getState().add(calendar);
    });
    await advance(ALERT_MS + 200);
    await advance(SAY_TIMEOUT_MS + 200);
    expect(view.queryByTestId('lime-card-calendar')).toBeNull();

    await fireEvent.press(view.getByTestId('companion-lime'));
    expect(view.getByTestId('lime-card-calendar')).toBeTruthy();
    expect(mockPush).not.toHaveBeenCalled();
    expect(mockMissedReport).not.toHaveBeenCalled();
    expect(useLimeReportDraftStore.getState().draft).toBeNull();
    await view.unmount();
  });

  it('“!” 가 남아 있으면 카드다 — 접어 둔 제안이 사라져 다음 제안만 남아도', async () => {
    const view = await mount();
    await act(async () => {
      useAssistantStore.getState().add(calendar);
    });
    await advance(ALERT_MS + SAY_TIMEOUT_MS + 400);
    await act(async () => {
      useAssistantStore.getState().add({
        ...calendar,
        id: `${ROOM}:2:calendar:${SAT6}`,
        planKey: `${ROOM}:2`,
        messageId: 'e',
        startAt: SAT6 + 86_400_000,
        endAt: SAT6 + 90_000_000,
        createdAt: 2,
      });
    });
    await advance(ALERT_MS + SAY_TIMEOUT_MS + 400);
    await act(async () => {
      useAssistantStore.getState().removeByMessage(ROOM, 'e');
    });
    expect(view.getByTestId('companion-bang-mini')).toBeTruthy();

    const lime = view.getByTestId('companion-lime');
    expect(lime.props.accessibilityLabel).toBe('라임이 제안 보기');
    await fireEvent.press(lime);
    expect(view.getByTestId('lime-card-calendar')).toBeTruthy();
    expect(mockPush).not.toHaveBeenCalled();
    await view.unmount();
  });

  it('스크린리더 — 제안이 없으면 ‘제보하기’ 버튼, 있으면 ‘제안 보기’ 버튼이다', async () => {
    const view = await mount();
    const report = view.getByRole('button', { name: '라임이에게 제보하기' });
    expect(report).toBeEnabled();
    expect(report.props.testID).toBe('companion-lime');

    await act(async () => {
      useAssistantStore.getState().add(calendar);
    });
    await advance(100);
    const lime = view.getByTestId('companion-lime');
    expect(lime).toBeEnabled();
    expect(lime.props.accessibilityLabel).toBe('라임이 제안 보기');
    expect(view.queryByRole('button', { name: '라임이에게 제보하기' })).toBeNull();
    await view.unmount();
  });

  it('영어 라벨도 있다', async () => {
    useLanguageStore.setState({ language: 'en' });
    const view = await mount();
    expect(view.getByRole('button', { name: 'Report to Lime' })).toBeTruthy();
    await view.unmount();
  });

  it('보내면 돌아와 토스트를 띄운다', async () => {
    const view = await mount();
    await fireEvent.press(view.getByTestId('companion-lime'));
    await act(async () => useLimeReportDraftStore.getState().draft?.onSent());
    expect(view.getByText('제보를 보냈어요. 고마워요!')).toBeTruthy();
    await advance(2_600);
    expect(view.queryByTestId('lime-toast')).toBeNull();
    await view.unmount();
  });

  it('두 번 눌러도 한 번만 연다 — 그 사이 목록이 움직여도 앞 초안을 둔다', async () => {
    mockMissedReport.mockImplementation(() => ({ ...picked }));
    const view = await mount();
    await fireEvent.press(view.getByTestId('companion-lime'));
    const first = useLimeReportDraftStore.getState().draft;
    mockMissedReport.mockImplementation(() => ({ ...picked, anchorMessageId: 'b' }));
    await fireEvent.press(view.getByTestId('companion-lime'));
    expect(useLimeReportDraftStore.getState().draft).toBe(first);
    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(mockMissedReport).toHaveBeenCalledTimes(1);
    await view.unmount();
  });

  it('닫히는 화면이 비워도 새로 연 초안은 남는다', async () => {
    mockMissedReport.mockImplementation(() => ({ ...picked }));
    const view = await mount();
    await fireEvent.press(view.getByTestId('companion-lime'));
    const first = useLimeReportDraftStore.getState().draft;
    await advance(NAVIGATE_DEBOUNCE_MS + 1);
    await fireEvent.press(view.getByTestId('companion-lime'));
    const second = useLimeReportDraftStore.getState().draft;
    expect(second).not.toBe(first);

    useLimeReportDraftStore.getState().clear(first as NonNullable<typeof first>);
    expect(useLimeReportDraftStore.getState().draft).toBe(second);
    await view.unmount();
  });

  it('대화를 뽑아 줄 스레드가 없으면 대화 없이 연다', async () => {
    const { result, unmount } = await renderHook(() =>
      useCompanionController({ roomId: ROOM, roomTitle: null, enabled: true }),
    );
    const report = result.current.api?.missedReport();
    expect(report).toMatchObject({ messages: [], anchorWithheld: true, anchorMessageId: null });
    expect(report?.current()).toEqual({ messages: [], anchorWithheld: true });
    await unmount();
  });
});

describe('새 모델 제안', () => {
  const BODY = '새 AI 모델을 받을까요? 받기 전에는 간단한 규칙으로 챙겨요.';

  beforeEach(() => {
    offerDue = true;
  });

  it('제안이 없으면 라임이 위에 뜬다 — 누르기 전에는 답하지 않는다', async () => {
    const view = await mount();
    expect(view.getByTestId('lime-model-offer')).toBeTruthy();
    expect(view.getByText(BODY)).toBeTruthy();
    expect(view.getByText('약 0.8GB')).toBeTruthy();
    expect(view.getByText('Wi-Fi 권장')).toBeTruthy();
    await advance(60_000);
    expect(view.getByTestId('lime-model-offer')).toBeTruthy();
    expect(mockAnswerOffer).not.toHaveBeenCalled();
    await view.unmount();
  });

  it('지금 모델이 매니페스트로 바뀌면 카드의 크기도 따라 바뀐다', async () => {
    const view = await mount();
    expect(view.getByText('약 0.8GB')).toBeTruthy();
    try {
      await act(async () => {
        setRuntimeModels({
          current: { ...modelSpec(), id: 'student-big', file: 'student-big.gguf', bytes: 1.9e9 },
          previous: [],
        });
      });
      expect(view.getByText('약 1.9GB')).toBeTruthy();
    } finally {
      await act(async () => setRuntimeModels({ current: null, previous: [] }));
    }
    await view.unmount();
  });

  it('[받기] — 카드를 내리고 라임이가 한마디 한다', async () => {
    const view = await mount();
    await fireEvent.press(view.getByTestId('lime-model-offer-download'));
    expect(mockAnswerOffer.mock.calls).toEqual([[true]]);
    expect(view.queryByTestId('lime-model-offer')).toBeNull();
    expect(view.getByText('모델을 받고 있어요. 진행 상황은 설정에서 볼 수 있어요.')).toBeTruthy();
    await view.unmount();
  });

  it('[나중에] — 카드를 내리고 라임이가 한마디 한다', async () => {
    const view = await mount();
    await fireEvent.press(view.getByTestId('lime-model-offer-later'));
    expect(mockAnswerOffer.mock.calls).toEqual([[false]]);
    expect(view.queryByTestId('lime-model-offer')).toBeNull();
    // 이 모델로는 다시 묻지 않으니 받는 곳을 알려 준다.
    expect(view.getByText('설정 > 라임이 (AI) > AI 모델에서 언제든 받을 수 있어요.')).toBeTruthy();
    await view.unmount();
  });

  it('제안이 먼저다 — 말하는 동안 숨고, 접히면 돌아오고, 카드를 펴면 다시 숨는다', async () => {
    const view = await mount();
    await act(async () => {
      useAssistantStore.getState().add(calendar);
    });
    await advance(100);
    expect(view.queryByTestId('lime-model-offer')).toBeNull();
    await advance(ALERT_MS + 100);
    expect(view.queryByTestId('lime-model-offer')).toBeNull();

    await advance(SAY_TIMEOUT_MS + 200);
    expect(view.getByTestId('lime-model-offer')).toBeTruthy();
    expect(view.getByTestId('companion-bang-mini')).toBeTruthy();
    expect(view.queryByTestId('lime-card-calendar')).toBeNull();

    await fireEvent.press(view.getByTestId('companion-bang-mini'));
    expect(view.getByTestId('lime-card-calendar')).toBeTruthy();
    expect(view.queryByTestId('lime-model-offer')).toBeNull();
    await view.unmount();
  });

  it('알릴 때만이어도 뜬다 — 답하면 라임이는 다시 숨는다', async () => {
    useAssistantSettingsStore.setState({ visibility: 'alerts' });
    const view = await mount();
    expect(view.getByTestId('lime-model-offer')).toBeTruthy();

    await fireEvent.press(view.getByTestId('lime-model-offer-later'));
    await advance(3_000);
    expect(view.queryByTestId('companion-stage')).toBeNull();
    await view.unmount();
  });

  it('카드가 떠 있어도 라임이를 누르면 제보 화면이다', async () => {
    const view = await mount();
    await fireEvent.press(view.getByTestId('companion-lime'));
    expect(mockPush).toHaveBeenCalledWith('/lime-report');
    expect(mockAnswerOffer).not.toHaveBeenCalled();
    await view.unmount();
  });

  it('스크린리더에 본문을 한 번만 읽어 준다', async () => {
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
    announce.mockClear();
    const view = await mount();
    await act(async () => {
      useAssistantStore.getState().add(calendar);
    });
    await advance(ALERT_MS + SAY_TIMEOUT_MS + 400);
    expect(view.getByTestId('lime-model-offer')).toBeTruthy();
    // 본문 뒤에 크기 안내가 붙는다(카드는 알약으로 보인다).
    const read = announce.mock.calls.filter(([text]) => String(text).startsWith(BODY));
    expect(read).toHaveLength(1);
    expect(String(read[0][0])).toMatch(/약 0\.8GB, 와이파이 권장\.$/);
    announce.mockRestore();
    await view.unmount();
  });

  it('목록 아래 여백이 카드만큼 늘고, 내려가면 줄어든다', async () => {
    const { result, rerender, unmount } = await renderHook(
      (props: { due: boolean }) =>
        useCompanionController({
          roomId: ROOM,
          roomTitle: null,
          enabled: true,
          modelOfferDue: props.due,
        }),
      { initialProps: { due: false } },
    );
    const base = result.current.inset;
    await act(async () => result.current.api?.setOverlayHeight(100));
    expect(result.current.inset).toBe(base);

    await rerender({ due: true });
    expect(result.current.inset).toBe(base + 108);

    await rerender({ due: false });
    expect(result.current.inset).toBe(base);
    await unmount();
  });

  it('스레드를 잇지 않으면 띄우지 않는다', async () => {
    const { result, unmount } = await renderHook(() =>
      useCompanionController({ roomId: ROOM, roomTitle: null, enabled: true }),
    );
    expect(result.current.api?.modelOffer).toBe(false);
    await unmount();
  });
});

it('합의 → “!” · 근거 테두리 → 말 → 카드 → 넣기 → 토스트', async () => {
  const view = await mount();
  await act(async () => {
    useAssistantStore.getState().add(calendar);
  });
  await advance(100);
  expect(view.getByTestId('companion-bang')).toBeTruthy();
  expect(useLimeGlowStore.getState().messageId).toBe('d');
  expect(useAssistantStore.getState().byRoom[ROOM]?.[0].status).toBe('shown');

  await advance(ALERT_MS + 100);
  expect(view.queryByTestId('companion-bang')).toBeNull();
  expect(
    view.getByText('약속 잡혔네요! 12월 5일 (토) 저녁 6시, 캘린더에 넣어 둘까요?'),
  ).toBeTruthy();

  await fireEvent.press(view.getByTestId('lime-say-bubble'));
  expect(view.getByTestId('lime-card-calendar')).toBeTruthy();
  expect(
    view.getByText(
      '캡디고 동창과의 약속이 잡혔어요. 12월 5일 (토) 저녁 6시, 캘린더에 넣어 둘까요?',
    ),
  ).toBeTruthy();

  await fireEvent.press(view.getByTestId('lime-card-primary'));
  await act(async () => {});
  const [saved] = useScheduleStore.getState().events;
  expect(saved).toMatchObject({
    title: '캡디고 동창과의 약속',
    startAt: SAT6,
    place: '을지로 3가',
    addedBy: 'lime',
    planKey: `${ROOM}:1`,
    sourceMessageId: 'd',
    osEventId: 'os1',
  });
  expect(saved.leadNotificationId).toBeDefined();
  expect(view.getByText('✓ 12월 5일에 다시 한 번 더 알려드릴게요!')).toBeTruthy();
  expect(useAssistantStore.getState().byRoom[ROOM]?.[0].status).toBe('accepted');
  expect(view.queryByTestId('lime-card-calendar')).toBeNull();

  await advance(2_600);
  expect(view.queryByTestId('lime-toast')).toBeNull();
  await view.unmount();
});

it('이동 질문 → 6초 뒤 접혀 작은 “!” → 카드 → 알아보기 → ‘준비 중’', async () => {
  const view = await mount();
  await act(async () => {
    useAssistantStore.getState().add({
      ...calendar,
      id: `${ROOM}:travel:을지로3가:1`,
      kind: 'travel',
      planKey: null,
      messageId: 'e',
      destination: '을지로 3가',
      arriveBy: SAT6,
    });
  });
  await advance(ALERT_MS + 200);
  expect(view.getByText('을지로 3가까지 자율주행 버스로 얼마나 걸리는지 알아볼까요?')).toBeTruthy();
  await advance(SAY_TIMEOUT_MS + 200);
  expect(view.queryByTestId('lime-say')).toBeNull();
  await fireEvent.press(view.getByTestId('companion-bang-mini'));
  expect(view.getByTestId('lime-card-travel')).toBeTruthy();
  await fireEvent.press(view.getByTestId('lime-card-primary'));
  await act(async () => {});
  expect(mockOpenBus).toHaveBeenCalledWith(expect.objectContaining({ destination: '을지로 3가' }));
  expect(view.getByText('버스 연결은 준비 중이에요!')).toBeTruthy();
  expect(useAssistantStore.getState().byRoom[ROOM]?.[0].status).toBe('accepted');
  await view.unmount();
});

it('[취소] 는 닫고 다시 띄우지 않는다 · 이미 잡힌 약속은 말만 하고 닫는다', async () => {
  const view = await mount();
  await act(async () => {
    useAssistantStore.getState().add(calendar);
  });
  await advance(ALERT_MS + 200);
  await fireEvent.press(view.getByTestId('lime-say-bubble'));
  await fireEvent.press(view.getByTestId('lime-card-secondary'));
  expect(useAssistantStore.getState().byRoom[ROOM]?.[0].status).toBe('dismissed');
  await advance(5_000);
  expect(view.queryByTestId('companion-bang')).toBeNull();
  expect(view.queryByTestId('lime-say')).toBeNull();

  await act(async () => {
    useAssistantStore
      .getState()
      .add({ ...calendar, id: 'dup', kind: 'duplicate', planKey: `${ROOM}:2`, createdAt: 2 });
  });
  await advance(ALERT_MS + 200);
  expect(view.getByText('12월 5일 (토) 저녁 6시 약속이 이미 잡혀 있어요!')).toBeTruthy();
  await advance(SAY_TIMEOUT_MS + 200);
  expect(view.queryByTestId('companion-bang-mini')).toBeNull();
  expect(useAssistantStore.getState().byRoom[ROOM]?.find((s) => s.id === 'dup')?.status).toBe(
    'dismissed',
  );
  await view.unmount();
});

it('[제보] 는 제안을 닫지 않고 제보 화면을 연다 — 보내면 토스트 뒤 카드가 그대로 있다', async () => {
  const view = await mount();
  await act(async () => {
    useAssistantStore.getState().add(calendar);
  });
  await advance(ALERT_MS + 200);
  await fireEvent.press(view.getByTestId('lime-say-bubble'));
  await fireEvent.press(view.getByTestId('lime-card-report'));

  expect(mockPush).toHaveBeenCalledWith('/lime-report');
  const draft = useLimeReportDraftStore.getState().draft;
  expect(draft?.suggestion?.id).toBe(calendar.id);
  expect(useAssistantStore.getState().byRoom[ROOM]?.[0].status).toBe('shown');
  expect(view.getByTestId('lime-card-calendar')).toBeTruthy();

  await act(async () => draft?.onSent());
  expect(view.getByText('제보를 보냈어요. 고마워요!')).toBeTruthy();
  await advance(2_600);
  expect(view.queryByTestId('lime-toast')).toBeNull();
  expect(view.getByTestId('lime-card-calendar')).toBeTruthy();
  expect(useAssistantStore.getState().byRoom[ROOM]?.[0].status).toBe('shown');
  await view.unmount();
});

it('[제보] 는 그 제안의 근거 메시지로 뽑은 대화를 초안에 싣고, 다시 뽑을 수 있게 둔다', async () => {
  const picked: ReportContext = {
    messages: [{ messageId: 'd', role: 'peer', text: '좋아 그때 봐', ts: 1 }],
    anchorWithheld: false,
  };
  mockReportContext.mockReturnValue(picked);
  const view = await mount();
  await act(async () => {
    useAssistantStore.getState().add(calendar);
  });
  await advance(ALERT_MS + 200);
  await fireEvent.press(view.getByTestId('lime-say-bubble'));
  await fireEvent.press(view.getByTestId('lime-card-report'));

  expect(mockReportContext).toHaveBeenCalledWith(calendar.messageId);
  const state = useLimeReportDraftStore.getState();
  expect(state.draft?.messages).toBe(picked.messages);
  expect(state.draft?.anchorWithheld).toBe(false);
  expect(state.shown?.messages).toBe(picked.messages);

  const withheld: ReportContext = { messages: [], anchorWithheld: true };
  mockReportContext.mockClear();
  mockReportContext.mockReturnValue(withheld);
  expect(state.draft?.current()).toBe(withheld);
  expect(mockReportContext).toHaveBeenCalledWith(calendar.messageId);
  await view.unmount();
});

it('대화를 뽑아 줄 스레드가 없으면 싣지 않는 글로 본다', async () => {
  const { result, unmount } = await renderHook(() =>
    useCompanionController({ roomId: ROOM, roomTitle: null, enabled: true }),
  );
  expect(result.current.api?.reportContext('d')).toEqual({ messages: [], anchorWithheld: true });
  await unmount();
});

it('시각을 짐작했으면 바로 넣지 않고 시트를 연다', async () => {
  const view = await mount();
  await act(async () => {
    useAssistantStore.getState().add({ ...calendar, meridiemGuessed: true });
  });
  await advance(ALERT_MS + 200);
  await fireEvent.press(view.getByTestId('lime-say-bubble'));
  await fireEvent.press(view.getByTestId('lime-card-primary'));
  expect(useScheduleStore.getState().events).toHaveLength(0);
  expect(view.getByText('AM/PM 을 확인해 주세요')).toBeTruthy();
  await view.unmount();
});

it('하나가 접히면 줄 선 다음 제안을 꺼낸다', async () => {
  const view = await mount();
  await act(async () => {
    useAssistantStore.getState().add(calendar);
    useAssistantStore.getState().add({
      ...calendar,
      id: 'travel-1',
      kind: 'travel',
      planKey: null,
      messageId: 'e',
      destination: '을지로 3가',
      createdAt: 2,
    });
  });
  await advance(ALERT_MS + 200);
  expect(
    view.getByText('약속 잡혔네요! 12월 5일 (토) 저녁 6시, 캘린더에 넣어 둘까요?'),
  ).toBeTruthy();
  await advance(SAY_TIMEOUT_MS + 200);
  await advance(ALERT_MS + 200);
  expect(view.getByText('을지로 3가까지 자율주행 버스로 얼마나 걸리는지 알아볼까요?')).toBeTruthy();
  await view.unmount();
});

it('시각을 짐작한 일정 옮기기는 바로 옮기지 않고 시트를 연다', async () => {
  useScheduleStore.setState({
    events: [
      {
        id: 'ev1',
        title: '동창회',
        startAt: SAT6 - 3_600_000,
        endAt: SAT6,
        conversationId: ROOM,
        createdAt: 0,
        addedBy: 'lime',
      },
    ],
    hydrated: true,
  });
  const view = await mount();
  await act(async () => {
    useAssistantStore
      .getState()
      .add({ ...calendar, kind: 'reschedule', sameEventId: 'ev1', meridiemGuessed: true });
  });
  await advance(ALERT_MS + 200);
  await fireEvent.press(view.getByTestId('lime-say-bubble'));
  await fireEvent.press(view.getByTestId('lime-card-primary'));
  expect(useScheduleStore.getState().events[0].startAt).toBe(SAT6 - 3_600_000);
  expect(view.getByText('AM/PM 을 확인해 주세요')).toBeTruthy();
  // 시트 제목은 저장해 둔 일정 제목 그대로.
  expect(view.getByText('동창회')).toBeTruthy();
  await view.unmount();
});

it('일정 옮기기 시트에서 장소를 비우면 저장된 장소도 지운다', async () => {
  useScheduleStore.setState({
    events: [
      {
        id: 'ev1',
        title: '동창회',
        startAt: SAT6 - 3_600_000,
        endAt: SAT6,
        conversationId: ROOM,
        createdAt: 0,
        place: '송정역',
        addedBy: 'lime',
      },
    ],
    hydrated: true,
  });
  const view = await mount();
  await act(async () => {
    useAssistantStore
      .getState()
      .add({ ...calendar, kind: 'reschedule', sameEventId: 'ev1', meridiemGuessed: true });
  });
  await advance(ALERT_MS + 200);
  await fireEvent.press(view.getByTestId('lime-say-bubble'));
  await fireEvent.press(view.getByTestId('lime-card-primary'));
  await fireEvent.press(view.getByTestId('schedule-sheet-place'));
  await fireEvent.changeText(view.getByTestId('schedule-sheet-place-input'), '');
  await fireEvent.press(view.getByTestId('schedule-sheet-add'));
  await act(async () => {});
  const [ev] = useScheduleStore.getState().events;
  expect(ev.id).toBe('ev1');
  expect(ev.place).toBeUndefined();
  expect(ev.title).toBe('동창회');
  await view.unmount();
});
