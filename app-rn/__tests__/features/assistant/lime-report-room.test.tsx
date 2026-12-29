/**
 * 제보에 실을 대화 — 스레드 훅이 지금 목록과 이 기기의 타이머로 뽑는다. 받은 3초펑은 저장할 때 껍질을 벗겨
 * 본문이 깨끗하다 — 본문만 봐서는 못 거른다. 목록이 바뀌면 열린 제보 화면도 다시 맞춘다. 라임이를 눌러 여는 제보는
 * 지금 화면에 보이는 곳에서 끝나고, 그 경계는 여는 순간 고정된다.
 */
import { act, renderHook } from '@testing-library/react-native';
import type { ViewToken } from 'react-native';

import type { WsSignalEvent } from '@/api/ws/events';
import { useAssistantSettingsStore } from '@/features/assistant/assistant-settings-store';
import { useLimeRoom, type LimeRoomMessage } from '@/features/assistant/companion/use-lime-room';
import { useLimeReportDraftStore } from '@/features/assistant/report/report-draft-store';
import {
  narrowContext,
  sameContext,
  type MissedReport,
  type ReportContext,
} from '@/features/assistant/report/report-model';
import type { Suggestion } from '@/features/assistant/suggestion';
import { handleMessageActionSignal } from '@/features/chats/app-message-action-handler';
import { __resetDisappearDeadlines } from '@/features/chats/disappearing-messages';
import { cancelAllTtl, rememberTtl, scheduleTtlDelete } from '@/features/chats/ttl-schedule';

jest.mock('@/api/ws/socket-client', () => ({
  chatSocket: { onType: jest.fn(() => jest.fn()) },
}));
jest.mock('expo-secure-store', () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
jest.mock('@/features/assistant/assistant-service', () => ({
  assistantService: {
    forgetMessage: async () => {},
    openRoom: () => new Promise(() => {}),
    closeRoom: async () => {},
    refreshModelState: async () => false,
    downloadModel: async () => {},
    setSuggestionStatus: async () => {},
    modelOfferDue: async () => false,
  },
}));
let mockOptions: {
  reportContext: (anchorMessageId: string) => ReportContext;
  missedReport: () => MissedReport;
};
jest.mock('@/features/assistant/companion/companion-scope', () => ({
  useCompanionController: (options: typeof mockOptions) => {
    mockOptions = options;
    return { api: null };
  },
}));

const ROOM = 'r1';
const NO_EDITS: ReadonlyMap<string, number> = new Map();

const msg = (messageId: string, bodyText: string, senderId = 'bob'): LimeRoomMessage => ({
  messageId,
  senderId,
  bodyText,
  timestamp: Number(messageId.slice(1)),
});

/** 상대가 보낸 사라짐 신호 — 앱 전역 처리기를 그대로 지난다. 타이머는 돌리지 않는다. */
async function receiveDisappearSignal(messageId: string) {
  const timer = jest.spyOn(global, 'setTimeout').mockImplementationOnce((() => 0) as never);
  await handleMessageActionSignal({
    type: 'signal',
    signal_type: 'disappear',
    conversation_id: ROOM,
    local_message_id: messageId,
    sender: 'bob',
    seconds: 30,
    is_secret: false,
  } as unknown as WsSignalEvent);
  timer.mockRestore();
}

function setup(messages: LimeRoomMessage[]) {
  return renderHook(
    (props: { messages: LimeRoomMessage[] }) =>
      useLimeRoom({
        roomId: ROOM,
        rowKey: 'normal:r1',
        roomTitle: null,
        selfId: 'me',
        paused: false,
        editedAt: NO_EDITS,
        ...props,
      }),
    { initialProps: { messages } },
  );
}

beforeEach(() => {
  useAssistantSettingsStore.setState({
    aiRooms: {},
    aiRoomsSeen: {},
    introSeen: true,
    hydrated: true,
  });
});

afterEach(() => {
  cancelAllTtl();
  __resetDisappearDeadlines();
  useLimeReportDraftStore.setState({ draft: null, shown: null });
});

it('받은 3초펑 · 보낸 3초펑 · 사라짐 신호 · 보호 글을 빼고 뽑는다', async () => {
  rememberTtl(ROOM, 'm4', 3);
  scheduleTtlDelete(ROOM, 'm3', 60);
  await receiveDisappearSignal('m2');
  const hook = await setup([
    msg('m6', '남는 글', 'me'),
    { ...msg('m5', '보호된 글'), protectedAuthor: true },
    msg('m4', '받은 3초펑'),
    msg('m3', '보낸 3초펑', 'me'),
    msg('m2', '사라짐 신호'),
    msg('m1', '내일 3시 어때?'),
  ]);
  expect(mockOptions.reportContext('m6')).toEqual({
    messages: [
      { messageId: 'm1', role: 'peer', text: '내일 3시 어때?', ts: 1 },
      { messageId: 'm6', role: 'me', text: '남는 글', ts: 6 },
    ],
    anchorWithheld: false,
  });
  expect(mockOptions.reportContext('m2').anchorWithheld).toBe(true);
  expect(mockOptions.reportContext('m4').anchorWithheld).toBe(true);
  expect(mockOptions.reportContext('m5').anchorWithheld).toBe(true);
  await hook.unmount();
});

it('열린 제보 화면 — 목록에서 지워지거나 보호로 바뀐 글이 빠지고, 새 글은 들어오지 않는다', async () => {
  const first = msg('m1', '내일 3시 어때?');
  const second = msg('m2', '좋아', 'me');
  const hook = await setup([second, first]);
  const current = () => mockOptions.reportContext('m2');
  useLimeReportDraftStore.getState().open({
    roomId: ROOM,
    suggestion: { messageId: 'm2' } as Suggestion,
    anchorMessageId: 'm2',
    ...current(),
    current,
    onSent: () => {},
  });
  const shown = () => useLimeReportDraftStore.getState().shown?.messages.map((m) => m.text);
  expect(shown()).toEqual(['내일 3시 어때?', '좋아']);

  await act(async () => {
    await hook.rerender({ messages: [msg('m3', '새 글'), second, first] });
  });
  expect(shown()).toEqual(['내일 3시 어때?', '좋아']);

  await act(async () => {
    await hook.rerender({ messages: [second, { ...first, protectedAuthor: true }] });
  });
  expect(shown()).toEqual(['좋아']);

  await act(async () => {
    await hook.rerender({ messages: [first] });
  });
  expect(useLimeReportDraftStore.getState().shown).toEqual({ messages: [], anchorWithheld: true });
  await hook.unmount();
});

it('누를 때의 목록으로 뽑는다 — 다른 방의 타이머는 보지 않는다', async () => {
  rememberTtl('other-room', 'm2', 3);
  const hook = await setup([msg('m1', '첫 글')]);
  await act(async () => {
    await hook.rerender({ messages: [msg('m2', '새 글'), msg('m1', '첫 글')] });
  });
  expect(mockOptions.reportContext('m2').messages.map((m) => m.text)).toEqual(['첫 글', '새 글']);
  await hook.unmount();
});

describe('라임이를 눌러 여는 제보', () => {
  /** m<n> … m1 — 최신이 앞(스레드 목록 모양). */
  const thread = (n: number): LimeRoomMessage[] =>
    Array.from({ length: n }, (_, i) => msg(`m${n - i}`, `글 ${n - i}`));

  /** 스레드 `FlatList` 가 넘기는 보이는 줄 — 목록의 행 그대로다. */
  async function scrollTo(hook: Awaited<ReturnType<typeof setup>>, ...ids: string[]) {
    const viewableItems = ids.map((messageId) => ({ item: { messageId } })) as ViewToken[];
    await act(async () => hook.result.current.onViewableItemsChanged({ viewableItems }));
  }

  /** 라임이를 누른 것 — 초안을 그대로 스토어에 둔다. */
  function openMissed() {
    const draft = {
      roomId: ROOM,
      suggestion: null,
      ...mockOptions.missedReport(),
      onSent: () => {},
    };
    useLimeReportDraftStore.getState().open(draft);
    return draft;
  }

  const shownTexts = () => useLimeReportDraftStore.getState().shown?.messages.map((m) => m.text);

  it('올라가 있으면 화면에 보이는 가장 새 메시지에서 끝난다 — 그 아래 글은 싣지 않는다', async () => {
    const hook = await setup(thread(20));
    await scrollTo(hook, 'm14', 'm13', 'm12');
    const draft = openMissed();
    expect(draft.anchorMessageId).toBe('m14');
    expect(draft.messages.map((m) => m.messageId)).toEqual(
      Array.from({ length: 10 }, (_, i) => `m${i + 5}`),
    );
    await hook.unmount();
  });

  it('보이는 것이 없으면 가장 새 메시지에서 끝난다 — 보내는 중인 글은 건너뛴다', async () => {
    const hook = await setup([msg('local-9', '보내는 중', 'me'), ...thread(3)]);
    expect(openMissed().anchorMessageId).toBe('m3');
    await scrollTo(hook, 'local-9');
    expect(openMissed().anchorMessageId).toBe('m3');
    await scrollTo(hook, 'local-9', 'm2');
    expect(openMissed().anchorMessageId).toBe('m2');
    await hook.unmount();
  });

  it('메시지가 없는 방이면 경계도 대화도 없다', async () => {
    const hook = await setup([]);
    expect(openMissed()).toMatchObject({
      anchorMessageId: null,
      messages: [],
      anchorWithheld: true,
    });
    await hook.unmount();
  });

  it('경계는 여는 순간 고정된다 — 새 글이 오고 스크롤돼도 목록이 밀리지 않고 ‘목록을 고쳤다’ 가 뜨지 않는다', async () => {
    const list = thread(5);
    const hook = await setup(list);
    await scrollTo(hook, 'm5', 'm4');
    const draft = openMissed();
    const before = draft.messages;

    // 새 글이 보호 글이어도 고정한 경계의 판정은 그대로여야 한다.
    await act(async () => {
      await hook.rerender({
        messages: [{ ...msg('m6', '새 글'), protectedAuthor: true }, ...list],
      });
    });
    await scrollTo(hook, 'm6', 'm5');

    const { shown } = useLimeReportDraftStore.getState();
    expect(shown).toBe(draft);
    expect(shown?.messages).toBe(before);
    expect(sameContext(narrowContext(draft, draft.current()), draft)).toBe(true);
    await hook.unmount();
  });

  it('경계 메시지를 지우면 그 줄만 빠지고 판정을 뺀다', async () => {
    const list = thread(3);
    const hook = await setup(list);
    await scrollTo(hook, 'm3');
    openMissed();
    await act(async () => {
      await hook.rerender({ messages: list.slice(1) });
    });
    expect(shownTexts()).toEqual(['글 1', '글 2']);
    expect(useLimeReportDraftStore.getState().shown?.anchorWithheld).toBe(true);
    await hook.unmount();
  });

  it('창 안의 줄을 지워도 창 밖의 줄을 끌어오지 않는다', async () => {
    const list = thread(12);
    const hook = await setup(list);
    await scrollTo(hook, 'm12');
    const draft = openMissed();
    expect(draft.messages).toHaveLength(10);
    await act(async () => {
      await hook.rerender({ messages: list.filter((m) => m.messageId !== 'm7') });
    });
    expect(shownTexts()).toEqual(
      draft.messages.map((m) => m.text).filter((text) => text !== '글 7'),
    );
    expect(useLimeReportDraftStore.getState().shown?.anchorWithheld).toBe(false);
    await hook.unmount();
  });

  it('고친 글 · 보호로 바뀐 글은 빠진다', async () => {
    const list = thread(4);
    const hook = await setup(list);
    await scrollTo(hook, 'm4');
    openMissed();
    await act(async () => {
      await hook.rerender({
        messages: [
          list[0],
          { ...list[1], bodyText: '고친 글' },
          { ...list[2], protectedAuthor: true },
          list[3],
        ],
      });
    });
    expect(shownTexts()).toEqual(['글 1', '글 4']);
    await hook.unmount();
  });

  it('받은 3초펑 · 보낸 3초펑 · 사라짐 신호 · 보호 글을 빼고 뽑는다', async () => {
    rememberTtl(ROOM, 'm4', 3);
    scheduleTtlDelete(ROOM, 'm3', 60);
    await receiveDisappearSignal('m2');
    const hook = await setup([
      msg('m7', '화면 아래 글', 'me'),
      msg('m6', '남는 글', 'me'),
      { ...msg('m5', '보호된 글'), protectedAuthor: true },
      msg('m4', '받은 3초펑'),
      msg('m3', '보낸 3초펑', 'me'),
      msg('m2', '사라짐 신호'),
      msg('m1', '내일 3시 어때?'),
    ]);
    await scrollTo(hook, 'm6');
    const draft = openMissed();
    expect(draft.messages.map((m) => m.text)).toEqual(['내일 3시 어때?', '남는 글']);
    expect(draft.anchorWithheld).toBe(false);
    expect(draft.current().messages.map((m) => m.text)).toEqual([
      '내일 3시 어때?',
      '남는 글',
      '화면 아래 글',
    ]);
    await hook.unmount();
  });

  it('경계가 사라지는 글이면 판정만 뺀다 — 나머지 줄은 그대로다', async () => {
    await receiveDisappearSignal('m3');
    const hook = await setup([
      msg('m3', '사라짐 신호'),
      msg('m2', '좋아', 'me'),
      msg('m1', '내일?'),
    ]);
    await scrollTo(hook, 'm3');
    const draft = openMissed();
    expect(draft.anchorMessageId).toBe('m3');
    expect(draft.anchorWithheld).toBe(true);
    expect(draft.messages.map((m) => m.text)).toEqual(['내일?', '좋아']);
    expect(draft.current().anchorWithheld).toBe(true);
    await hook.unmount();
  });
});
