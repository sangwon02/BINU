/**
 * 사라지는 메시지 · 수정본 (2026-10-31).
 *
 * 수정본은 방 타이머를 따로 걸지 않는다 — 원본이 사라질 때 같이 지운다. 예전엔 수정본에도 방
 * 타이머를 걸어서, 타이머를 켜기 전에 보낸 원본을 고치면 N 초 뒤 수정본만 지워져 고치기 전 글로
 * 돌아갔다. 대신:
 *   - 받는 쪽: 사라짐 신호를 보낸 사람(= 작성자)의 수정본 줄도 지운다.
 *   - 보낸 쪽: 내 수정본 줄을 지우고 줄마다 삭제 신호를 보낸다 — 옛 앱은 그 줄을 답장으로 들고 있다.
 *   - 비밀방은 수정본 줄이 없다 — 손대지 않는다.
 *   - 사라지는 원본을 고친 수정본에는 원본이 **남은 시간**만큼 사라짐을 건다 — 보낸 쪽 앱이 그때 꺼져
 *     있어도 옛 앱 화면에서 수정본(고치기 전 글 인용)이 원본과 같이 사라지게(`disappearRemainingSec`).
 */

import { renderHook } from '@testing-library/react-native';

import {
  __resetDisappearDeadlines,
  deleteDisappearedMessage,
  disappearRemainingSec,
  forgetDisappearDeadline,
  isReceivedDisappear,
  rememberDisappearDeadline,
  rememberReceivedDisappear,
  useDisappearOnSend,
} from '@/features/chats/disappearing-messages';
import { encodeEditBodyText } from '@/features/chats/message-edit';
import { InMemoryNormalMessageDao, type NormalMessage } from '@/features/chats/normal-message-db';
import { useNormalSignalMessageStore } from '@/features/chats/normal-signal-message-store-instance';
import { useAuthStore } from '@/store/auth-store';

const mockMutate = jest.fn();
const mockPostSignalRequest = jest.fn(async (_vars: unknown) => undefined);
jest.mock('@/api/hooks/useMessages', () => ({
  usePostSignal: () => ({ mutate: mockMutate }),
  postSignalRequest: (vars: unknown) => mockPostSignalRequest(vars),
}));

function row(over: Partial<NormalMessage> & { messageId: string }): NormalMessage {
  return {
    conversationId: 'bob',
    senderId: 'me',
    recipientId: 'bob',
    bodyText: '7시',
    timestamp: 100,
    status: 'sent',
    ...over,
  };
}

const editBy = (by: string, target: string) =>
  encodeEditBodyText({ messageId: target, senderId: by }, '7시', '8시');

let dao: InMemoryNormalMessageDao;

async function ids(): Promise<string[]> {
  return (await dao.loadByConversation('bob')).map((m) => m.messageId);
}

/** fire-and-forget 삭제가 끝나도록 마이크로태스크를 넘긴다. */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}

beforeEach(async () => {
  jest.clearAllMocks();
  dao = new InMemoryNormalMessageDao();
  await dao.open();
  useNormalSignalMessageStore.setState({ dao: null, messagesByConversation: new Map() });
  useNormalSignalMessageStore.getState().bind(dao);
  await dao.insertMessage(row({ messageId: 'm1', senderId: 'bob' }));
  await dao.insertMessage(
    row({ messageId: 'e1', senderId: 'bob', bodyText: editBy('bob', 'm1'), timestamp: 200 }),
  );
  await dao.insertMessage(
    row({
      messageId: 'e-other',
      senderId: 'carol',
      bodyText: editBy('carol', 'm1'),
      timestamp: 210,
    }),
  );
});

describe('받는 쪽 — deleteDisappearedMessage', () => {
  it('작성자를 넘기면 그 사람의 수정본 줄도 지운다', async () => {
    deleteDisappearedMessage('bob', 'm1', false, false, 'bob');
    await settle();
    expect(await ids()).toEqual(['e-other']);
  });

  it('작성자를 모르면(옛 호출) 원본만 지운다', async () => {
    deleteDisappearedMessage('bob', 'm1', false, false);
    await settle();
    expect(await ids()).toEqual(['e1', 'e-other']);
  });

  it('비밀방 신호는 일반 저장소의 수정본을 건드리지 않는다', async () => {
    deleteDisappearedMessage('bob', 'm1', true, false, 'bob');
    await settle();
    expect(await ids()).toContain('e1');
  });
});

describe('보낸 쪽 — useDisappearOnSend', () => {
  beforeEach(async () => {
    useAuthStore.setState({ username: 'me' });
    await dao.insertMessage(row({ messageId: 'mine', senderId: 'me', timestamp: 300 }));
    await dao.insertMessage(
      row({
        messageId: 'mine-edit',
        senderId: 'me',
        bodyText: editBy('me', 'mine'),
        timestamp: 400,
      }),
    );
  });

  it('타이머가 끝나면 내 수정본 줄을 지우고 줄마다 삭제 신호를 보낸다(옛 앱용)', async () => {
    jest.useFakeTimers();
    try {
      const { result } = await renderHook(() => useDisappearOnSend('bob', false, 'peer', false));
      // 콜백은 화면 상태를 건드리지 않는다 — act 없이 부르고 타이머를 민다.
      result.current('mine', 5);
      // 원본에만 사라짐 신호를 건다.
      expect(mockMutate).toHaveBeenCalledTimes(1);
      expect(mockMutate.mock.calls[0]?.[0]).toMatchObject({
        type: 'disappear',
        localMessageId: 'mine',
        peerUserId: 'bob',
      });
      jest.advanceTimersByTime(5000);
    } finally {
      jest.useRealTimers();
    }
    await settle();
    expect(await ids()).not.toContain('mine-edit');
    expect(mockPostSignalRequest).toHaveBeenCalledWith({
      type: 'delete',
      localMessageId: 'mine-edit',
      peerUserId: 'bob',
    });
  });
});

describe('수정본에는 원본이 남은 시간만 — 사라질 시각 장부 (2026-10-31)', () => {
  beforeEach(() => {
    __resetDisappearDeadlines();
  });

  it('원본에 타이머를 걸면 시각을 기억하고, 수정본에 남은 초만큼 사라짐 신호를 보낸다', async () => {
    jest.useFakeTimers();
    try {
      const { result } = await renderHook(() => useDisappearOnSend('bob', false, 'peer', false));
      result.current('mine', 30);
      // 10.4 초 뒤에 고친다 — 남은 19.6 초는 올려 20 초(원본보다 먼저 사라지지 않게).
      jest.advanceTimersByTime(10_400);
      const remaining = disappearRemainingSec('mine');
      expect(remaining).toBe(20);
      result.current('mine-edit', remaining);
      expect(mockMutate).toHaveBeenCalledTimes(2);
      expect(mockMutate.mock.calls[1]?.[0]).toEqual({
        type: 'disappear',
        localMessageId: 'mine-edit',
        peerUserId: 'bob',
        payload: { seconds: 20, is_secret: false, is_group: false },
      });
      // 원본이 사라지면(타이머가 돌면) 장부에서도 빠진다.
      jest.advanceTimersByTime(19_600);
      expect(disappearRemainingSec('mine')).toBe(0);
    } finally {
      jest.useRealTimers();
    }
    await settle();
  });

  it('타이머를 건 적 없는 원본(켜기 전에 보낸 것)은 0 — 수정본에 타이머를 걸지 않는다', () => {
    expect(disappearRemainingSec('never-timed')).toBe(0);
  });

  it('남은 시간은 올림 · 최소 1초, 시각이 지나면 0', () => {
    rememberDisappearDeadline('m', 10_500, 10_000);
    expect(disappearRemainingSec('m', 10_000)).toBe(1);
    expect(disappearRemainingSec('m', 10_499)).toBe(1);
    expect(disappearRemainingSec('m', 10_500)).toBe(0);
  });

  it('같은 메시지에 두 번 걸리면 먼저 도는 시각을 둔다 · 지운 메시지는 뺀다', () => {
    rememberDisappearDeadline('m', 30_000, 0);
    rememberDisappearDeadline('m', 50_000, 0);
    expect(disappearRemainingSec('m', 0)).toBe(30);
    forgetDisappearDeadline('m');
    expect(disappearRemainingSec('m', 0)).toBe(0);
  });

  it('지난 항목은 새로 기억할 때 치운다 — 늦게 도는 타이머가 있어도 쌓이지 않는다', () => {
    rememberDisappearDeadline('old', 1_000, 0);
    rememberDisappearDeadline('new', 9_000, 2_000);
    // 'old' 는 2초 시점에 이미 지나 치워졌다 — 0초 시점으로 물어도 없다.
    expect(disappearRemainingSec('old', 0)).toBe(0);
    expect(disappearRemainingSec('new', 2_000)).toBe(7);
  });

  it('받는 쪽 — 제보에서 빼는 표시도 그 메시지가 사라지면 뺀다', () => {
    rememberReceivedDisappear('m1');
    expect(isReceivedDisappear('m1')).toBe(true);
    deleteDisappearedMessage('bob', 'm1', false, false, 'bob');
    expect(isReceivedDisappear('m1')).toBe(false);
  });

  it('받는 쪽 — 사라진 메시지를 지우면(deleteDisappearedMessage) 장부에서도 뺀다', async () => {
    rememberDisappearDeadline('m1', Date.now() + 60_000);
    expect(disappearRemainingSec('m1')).toBeGreaterThan(0);
    deleteDisappearedMessage('bob', 'm1', false, false, 'bob');
    expect(disappearRemainingSec('m1')).toBe(0);
    await settle();
  });
});
