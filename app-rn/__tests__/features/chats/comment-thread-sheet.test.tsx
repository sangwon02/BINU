/**
 * 메시지 댓글 화면 (2026-10-31 보강) — `comment-thread-sheet.tsx`.
 *
 * 지키는 것:
 *   - 못 보낸 내 댓글은 눌러서 다시 보낸다 — 댓글은 대화 흐름에 없어 다른 데서는 다시 보낼 수 없었다.
 *   - 내 댓글은 꾹 눌러 지운다(나에게서 · 모두에게서) · 남의 댓글은 메뉴가 안 뜬다 · 공감 줄은 없다.
 *   - 방의 '눌러서 보기' 가 켜져 있으면 원래 메시지 · 댓글을 가리고 눌러야 보인다.
 *   - iOS 조합 중인 한글을 확정한 글로 보낸다(천지인 "아야" 가 "아ㅇ" 으로 가지 않게).
 *   - 보내면 맨 아래로 따라간다.
 *   - 잠긴 입력창(`disabledLabel`)이면 입력창 대신 이유 한 줄 · 못 보낸 댓글도 다시 보내지 않는다 —
 *     원래 메시지 · 댓글 · 눌러서 보기 · 내 댓글 지우기는 그대로 (2026-10-31).
 *   - 방의 화면 잠금(`screenLocked`)이면 앱이 뒤로 갈 때 이 화면도 가린다 (2026-10-31).
 */

import { act, fireEvent, render, within } from '@testing-library/react-native';
import React from 'react';
import { Alert, AppState, FlatList, Linking, type AppStateStatus } from 'react-native';

import {
  CommentThreadSheet,
  type CommentSheetMessage,
} from '@/features/chats/components/comment-thread-sheet';
import { encodeCommentBodyText } from '@/features/chats/message-comment';
import { useLanguageStore } from '@/features/i18n/language-store';

const mockPlaySendSound = jest.fn();
jest.mock('@/features/chats/send-sound', () => ({
  playSendSound: () => mockPlaySendSound(),
}));

const mockComposition: { can: boolean; committed: string | null } = { can: false, committed: null };
jest.mock('@/features/chats/text-composition', () => ({
  canCommitTextComposition: () => mockComposition.can,
  commitTextComposition: async () => mockComposition.committed,
}));

const PARENT: CommentSheetMessage = {
  messageId: 'p1',
  senderId: 'bob',
  bodyText: '내일 7시?',
  timestamp: Date.UTC(2026, 9, 31, 1, 0, 0),
  status: 'delivered',
};

function comment(
  messageId: string,
  senderId: string,
  text: string,
  status = 'delivered',
): CommentSheetMessage {
  return {
    messageId,
    senderId,
    bodyText: encodeCommentBodyText({ messageId: 'p1', senderId: 'bob' }, '내일 7시?', text),
    timestamp: Date.UTC(2026, 9, 31, 1, 1, 0),
    status,
  };
}

function renderSheet(props: Partial<React.ComponentProps<typeof CommentThreadSheet>> = {}) {
  const handlers = {
    onSend: jest.fn(),
    onClose: jest.fn(),
    onRetry: jest.fn(),
    onDeleteSelf: jest.fn(),
    onDeleteAll: jest.fn(),
  };
  const view = render(
    <CommentThreadSheet
      parent={PARENT}
      comments={[]}
      nameOf={(id) => id}
      selfId="me"
      {...handlers}
      {...props}
    />,
  );
  return { view, handlers };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockComposition.can = false;
  mockComposition.committed = null;
  useLanguageStore.setState({ language: 'ko' });
});

describe('댓글 속 링크', () => {
  const URL = 'https://youtube.com/shorts/HBr0CISxBk4?si=LOW9o9dYZewLyYL7';

  it('주소를 누르면 확인 창이 뜨고, 열기를 고르면 브라우저로 간다', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
    const { view } = renderSheet({ comments: [comment('c1', 'bob', `이거 봐 ${URL}`)] });
    const { getByTestId, getByText } = await view;
    expect(getByText(/이거 봐/)).toBeTruthy();

    await act(async () => {
      fireEvent.press(getByTestId('bubble-link'));
    });
    expect(open).not.toHaveBeenCalled();
    await act(async () => {
      alert.mock.calls[0]![2]!.find((b) => b.style !== 'cancel')!.onPress!();
    });
    expect(open).toHaveBeenCalledWith(URL);
  });

  it('주소가 없는 댓글에는 링크가 없다', async () => {
    const { view } = renderSheet({ comments: [comment('c1', 'bob', '좋아')] });
    const { getByText, queryByTestId } = await view;
    expect(getByText('좋아')).toBeTruthy();
    expect(queryByTestId('bubble-link')).toBeNull();
  });

  it('못 보낸 댓글은 링크 밖을 누르면 그대로 다시 보낸다', async () => {
    const { view, handlers } = renderSheet({
      comments: [comment('c1', 'me', URL, 'failed')],
    });
    const { getByTestId } = await view;
    await act(async () => {
      fireEvent.press(getByTestId('comment-c1'));
    });
    expect(handlers.onRetry).toHaveBeenCalledWith('c1');
  });
});

describe('못 보낸 댓글 · 지우기', () => {
  it('못 보낸 내 댓글을 누르면 다시 보낸다', async () => {
    const { view, handlers } = renderSheet({ comments: [comment('c1', 'me', '좋아', 'failed')] });
    const { getByTestId, getByText } = await view;
    expect(getByText('보내지 못했어요 · 눌러서 다시 보내기')).toBeTruthy();
    await act(async () => {
      fireEvent.press(getByTestId('comment-c1'));
    });
    expect(handlers.onRetry).toHaveBeenCalledWith('c1');
  });

  it("내 댓글을 꾹 누르면 지우기 메뉴 — '모두에게서 삭제' 를 확인하면 그 댓글로 부른다", async () => {
    const mine = comment('c1', 'me', '좋아');
    const { view, handlers } = renderSheet({ comments: [mine] });
    const { getByTestId, queryByTestId } = await view;
    await act(async () => {
      fireEvent(getByTestId('comment-c1'), 'longPress');
    });
    // 댓글에는 공감 · 수정 · 댓글이 없다.
    expect(queryByTestId('comment-action-react-heart')).toBeNull();
    expect(queryByTestId('comment-action-edit')).toBeNull();
    expect(queryByTestId('comment-action-comment')).toBeNull();
    await act(async () => {
      fireEvent.press(getByTestId('comment-action-delete-all'));
    });
    expect(handlers.onDeleteAll).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.press(getByTestId('comment-action-delete-all-confirm'));
    });
    expect(handlers.onDeleteAll).toHaveBeenCalledWith(mine);
  });

  it('남의 댓글은 꾹 눌러도 메뉴가 안 뜬다', async () => {
    const { view } = renderSheet({ comments: [comment('c2', 'bob', '그래')] });
    const { getByTestId, queryByTestId } = await view;
    await act(async () => {
      fireEvent(getByTestId('comment-c2'), 'longPress');
    });
    expect(queryByTestId('comment-action-sheet')).toBeNull();
  });
});

describe("방의 '눌러서 보기'", () => {
  it('가려진 동안 원래 메시지 · 댓글 글이 안 그려지고, 누르면 보인다', async () => {
    const { view } = renderSheet({ masked: true, comments: [comment('c1', 'bob', '비밀 댓글')] });
    const { getAllByTestId, queryByText, getByText } = await view;
    expect(queryByText('내일 7시?')).toBeNull();
    expect(queryByText('비밀 댓글')).toBeNull();
    const veils = getAllByTestId('tap-to-reveal');
    expect(veils).toHaveLength(2);
    await act(async () => {
      fireEvent.press(veils[1]!);
    });
    expect(getByText('비밀 댓글')).toBeTruthy();
    expect(queryByText('내일 7시?')).toBeNull();
  });

  it('스레드에서 이미 연 원래 메시지는 열린 채로 시작한다', async () => {
    const { view } = renderSheet({ masked: true, parentRevealed: true });
    const { getByText } = await view;
    expect(getByText('내일 7시?')).toBeTruthy();
  });
});

describe('보내기', () => {
  it('iOS 조합 중인 한글을 확정한 글로 보낸다', async () => {
    mockComposition.can = true;
    mockComposition.committed = '아야';
    const { view, handlers } = renderSheet();
    const { getByTestId } = await view;
    await act(async () => {
      fireEvent.changeText(getByTestId('comment-sheet-input'), '아ㅇ');
    });
    await act(async () => {
      fireEvent.press(getByTestId('comment-sheet-send'));
    });
    expect(handlers.onSend).toHaveBeenCalledWith(PARENT, '아야');
    expect(getByTestId('comment-sheet-input').props.value).toBe('');
  });

  it('같은 글을 두 번 누르면 한 번만 보낸다', async () => {
    const { view, handlers } = renderSheet();
    const { getByTestId } = await view;
    await act(async () => {
      fireEvent.changeText(getByTestId('comment-sheet-input'), '좋아');
    });
    await act(async () => {
      fireEvent.press(getByTestId('comment-sheet-send'));
      fireEvent.press(getByTestId('comment-sheet-send'));
    });
    expect(handlers.onSend).toHaveBeenCalledTimes(1);
  });

  it('보내면 맨 아래로 따라간다', async () => {
    const scrollToEnd = jest.spyOn(FlatList.prototype, 'scrollToEnd');
    try {
      const { view } = renderSheet({ comments: [comment('c1', 'bob', '하나')] });
      const { getByTestId } = await view;
      const list = getByTestId('comment-sheet-list');
      // 처음 열 때 한 번 맨 아래로.
      await act(async () => {
        fireEvent(list, 'contentSizeChange', 300, 900);
      });
      expect(scrollToEnd).toHaveBeenCalledTimes(1);
      // 위로 올려 읽는 중에는 새 댓글이 와도 따라가지 않는다.
      await act(async () => {
        fireEvent.scroll(list, {
          nativeEvent: {
            contentOffset: { y: 0 },
            contentSize: { height: 900, width: 300 },
            layoutMeasurement: { height: 400, width: 300 },
          },
        });
      });
      await act(async () => {
        fireEvent(list, 'contentSizeChange', 300, 1000);
      });
      expect(scrollToEnd).toHaveBeenCalledTimes(1);
      // 내가 보내면 따라간다.
      await act(async () => {
        fireEvent.changeText(getByTestId('comment-sheet-input'), '둘');
      });
      await act(async () => {
        fireEvent.press(getByTestId('comment-sheet-send'));
      });
      await act(async () => {
        fireEvent(list, 'contentSizeChange', 300, 1100);
      });
      expect(scrollToEnd).toHaveBeenCalledTimes(2);
    } finally {
      scrollToEnd.mockRestore();
    }
  });
});

describe('잠긴 입력창 (2026-10-31)', () => {
  const LABEL = '차단한 사용자에게는 메시지를 보낼 수 없어요';

  it('입력창 · 보내기 대신 이유 한 줄 — 원래 메시지와 댓글은 그대로 보인다', async () => {
    const { view } = renderSheet({
      disabledLabel: LABEL,
      comments: [comment('c1', 'bob', '그래')],
    });
    const { getByTestId, queryByTestId } = await view;
    expect(getByTestId('comment-sheet-disabled').props.children).toBe(LABEL);
    expect(queryByTestId('comment-sheet-input')).toBeNull();
    expect(queryByTestId('comment-sheet-send')).toBeNull();
    expect(within(getByTestId('comment-sheet-parent')).getByText('내일 7시?')).toBeTruthy();
    expect(within(getByTestId('comment-c1')).getByText('그래')).toBeTruthy();
  });

  it('못 보낸 내 댓글은 눌러도 다시 보내지 않는다 — 꾹 눌러 지우기는 그대로', async () => {
    const failed = comment('c1', 'me', '좋아', 'failed');
    const { view, handlers } = renderSheet({ disabledLabel: LABEL, comments: [failed] });
    const { getByTestId, getByText, queryByText } = await view;
    expect(getByText('보내지 못했어요')).toBeTruthy();
    expect(queryByText('보내지 못했어요 · 눌러서 다시 보내기')).toBeNull();
    await act(async () => {
      fireEvent.press(getByTestId('comment-c1'));
    });
    expect(handlers.onRetry).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent(getByTestId('comment-c1'), 'longPress');
    });
    await act(async () => {
      fireEvent.press(getByTestId('comment-action-delete-self'));
    });
    await act(async () => {
      fireEvent.press(getByTestId('comment-action-delete-self-confirm'));
    });
    expect(handlers.onDeleteSelf).toHaveBeenCalledWith(failed);
  });

  it("방의 '눌러서 보기' 도 그대로 — 가려진 댓글은 눌러야 보인다", async () => {
    const { view } = renderSheet({
      disabledLabel: LABEL,
      masked: true,
      comments: [comment('c1', 'bob', '비밀 댓글')],
    });
    const { getAllByTestId, getByText, queryByText } = await view;
    expect(queryByText('비밀 댓글')).toBeNull();
    await act(async () => {
      fireEvent.press(getAllByTestId('tap-to-reveal')[1]!);
    });
    expect(getByText('비밀 댓글')).toBeTruthy();
  });
});

describe('방의 화면 잠금 (2026-10-31)', () => {
  // 가림막은 앱 상태가 바뀔 때 덮는다 — 구독을 잡아 두고 앱이 뒤로 간 것처럼 부른다.
  let appStateHandlers: ((state: AppStateStatus) => void)[] = [];
  let restoreAppState = (): void => undefined;
  beforeEach(() => {
    appStateHandlers = [];
    const listen = jest.spyOn(AppState, 'addEventListener');
    // RN 의 jest 목은 이미 jest.fn 이라 spyOn 이 그 함수를 그대로 돌려준다 — mockRestore 하면 기본 구현
    // (`{ remove }` 를 돌려준다)까지 지워져 뒤 테스트가 깨진다. 원래 구현을 다시 꽂아 되돌린다.
    const original = listen.getMockImplementation();
    restoreAppState = () => {
      listen.mockImplementation(original);
    };
    listen.mockImplementation((_type, handler) => {
      appStateHandlers.push(handler as (state: AppStateStatus) => void);
      return {
        remove: () => {
          appStateHandlers = appStateHandlers.filter((h) => h !== handler);
        },
      };
    });
  });
  afterEach(() => {
    restoreAppState();
  });

  async function goBackground() {
    await act(async () => {
      for (const handler of [...appStateHandlers]) handler('background');
    });
  }

  it('잠긴 방이면 앱이 뒤로 갈 때 댓글 화면 안에 가림막이 서고, 누르면 다시 보인다', async () => {
    const { view } = renderSheet({ screenLocked: true, comments: [comment('c1', 'bob', '비밀')] });
    const { getByTestId, queryByTestId } = await view;
    expect(queryByTestId('screen-lock-cover')).toBeNull();
    await goBackground();
    expect(within(getByTestId('comment-sheet')).getByTestId('screen-lock-cover')).toBeTruthy();
    await act(async () => {
      fireEvent.press(getByTestId('screen-lock-cover'));
    });
    expect(queryByTestId('screen-lock-cover')).toBeNull();
    expect(within(getByTestId('comment-c1')).getByText('비밀')).toBeTruthy();
  });

  it('잠그지 않은 방이면 앱이 뒤로 가도 가리지 않는다', async () => {
    const { view } = renderSheet({ comments: [comment('c1', 'bob', '그래')] });
    const { queryByTestId } = await view;
    await goBackground();
    expect(queryByTestId('screen-lock-cover')).toBeNull();
  });
});
