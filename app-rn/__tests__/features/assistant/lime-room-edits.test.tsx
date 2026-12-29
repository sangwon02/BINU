/**
 * 고친 메시지 — 라임이가 고치기 전 글로 판정한 기억 · 제안을 잊는다(그 뒤 sync 가 고친 글을 수정 시각으로
 * 다시 판정한다). 지운 메시지를 잊는 것은 그대로, 글이 같으면 다시 그려져도 잊지 않는다.
 */
import { renderHook } from '@testing-library/react-native';

import { useAssistantSettingsStore } from '@/features/assistant/assistant-settings-store';
import {
  staleMessageIds,
  threadTexts,
  useLimeRoom,
  type LimeRoomMessage,
} from '@/features/assistant/companion/use-lime-room';

jest.mock('expo-secure-store', () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
const mockForget = jest.fn(async () => undefined);
jest.mock('@/features/assistant/assistant-service', () => ({
  assistantService: {
    forgetMessage: (...a: unknown[]) => mockForget(...(a as [])),
    openRoom: () => new Promise(() => {}),
    closeRoom: async () => {},
    refreshModelState: async () => false,
    downloadModel: async () => {},
    setSuggestionStatus: async () => {},
    modelOfferDue: async () => false,
  },
}));
jest.mock('@/features/assistant/companion/companion-scope', () => ({
  useCompanionController: () => ({ api: null }),
}));

const ROOM = 'r1';
const ROW = 'normal:r1';
const NO_EDITS: ReadonlyMap<string, number> = new Map();

const msg = (messageId: string, bodyText: string, timestamp: number): LimeRoomMessage => ({
  messageId,
  senderId: 'bob',
  bodyText,
  timestamp,
});

interface Props {
  messages: LimeRoomMessage[];
  editedAt: ReadonlyMap<string, number>;
}

function setup(messages: LimeRoomMessage[]) {
  return renderHook(
    (props: Props) =>
      useLimeRoom({
        roomId: ROOM,
        rowKey: ROW,
        roomTitle: null,
        selfId: 'me',
        paused: false,
        ...props,
      }),
    { initialProps: { messages, editedAt: NO_EDITS } },
  );
}

beforeEach(() => {
  // AI 는 꺼 두었지만 켰던 적이 있는 방 — 분석기는 열지 않고 저장된 기록에서 잊는다.
  useAssistantSettingsStore.setState({
    aiRooms: {},
    aiRoomsSeen: { [ROW]: true },
    introSeen: true,
    hydrated: true,
  });
  mockForget.mockClear();
});

describe('잊을 메시지', () => {
  it('사라졌거나 글이 바뀐 글 메시지만 — 새로 붙은 것 · 글이 같은 것은 아니다', () => {
    const before = new Map([
      ['a', '내일 3시 강남역에서 보자'],
      ['b', '좋아'],
      ['c', '지울 글'],
    ]);
    const after = new Map([
      ['a', '내일 5시 강남역에서 보자'],
      ['b', '좋아'],
      ['d', '새 메시지'],
    ]);
    expect(staleMessageIds(before, after)).toEqual(['a', 'c']);
    expect(staleMessageIds(new Map(), after)).toEqual([]);
  });

  it('글이 없는 줄(사진 · 잠긴 메시지)은 세지 않는다', () => {
    expect([
      ...threadTexts([
        { id: 'a', sender: 'peer', text: '안녕', ts: 1 },
        { id: 'b', sender: 'peer', text: null, ts: 2 },
      ]),
    ]).toEqual([['a', '안녕']]);
  });
});

describe('useLimeRoom — 고친 메시지', () => {
  it('글이 바뀌면 그 메시지를 한 번 잊는다 — 같은 글로 다시 그려지거나 새 메시지가 붙으면 그대로', async () => {
    const hook = await setup([msg('m1', '내일 3시 강남역에서 보자', 10)]);
    await hook.rerender({
      messages: [msg('m1', '내일 3시 강남역에서 보자', 10)],
      editedAt: NO_EDITS,
    });
    expect(mockForget).not.toHaveBeenCalled();

    const edited = new Map([['m1', 20]]);
    await hook.rerender({
      messages: [msg('m1', '내일 5시 강남역에서 보자', 10)],
      editedAt: edited,
    });
    expect(mockForget).toHaveBeenCalledTimes(1);
    expect(mockForget).toHaveBeenCalledWith(ROOM, 'm1');

    await hook.rerender({
      messages: [msg('m2', '좋아', 30), msg('m1', '내일 5시 강남역에서 보자', 10)],
      editedAt: edited,
    });
    expect(mockForget).toHaveBeenCalledTimes(1);
    await hook.unmount();
  });

  it('AI 를 한 번도 켜지 않은 방은 기록이 없으니 건너뛴다', async () => {
    useAssistantSettingsStore.setState({ aiRoomsSeen: {} });
    const hook = await setup([msg('m1', '내일 3시', 10)]);
    await hook.rerender({
      messages: [msg('m1', '내일 5시', 10)],
      editedAt: new Map([['m1', 20]]),
    });
    expect(mockForget).not.toHaveBeenCalled();
    await hook.unmount();
  });
});
