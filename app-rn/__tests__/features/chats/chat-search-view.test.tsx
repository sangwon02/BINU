import { fireEvent, render } from '@testing-library/react-native';
import React from 'react';
import { StyleSheet } from 'react-native';

import type { FriendSummary } from '@/api/schemas/friends';
import {
  ChatSearchView,
  type ChatSearchViewProps,
} from '@/features/chats/components/chat-search-view';
import { chatRowKey, type ChatRow } from '@/features/chats/chats-model';
import type { ChatSearchRow } from '@/features/chats/use-chat-search';
import { redesignColors } from '@/theme/redesign';

/**
 * 채팅 검색 화면 가드 — 2026-08 목업 `채팅 검색 - 최근 검색 기록`.
 *
 * 여기서 잡으려는 것:
 *  1. 검색어를 넣기 **전**에는 최근 검색 기록이, 넣은 **뒤**에는 결과가 뜬다(스펙:
 *     "검색어가 없는 상태에서 최근 검색 기록 표시").
 *  2. 기록 행이 채팅 목록과 **같은 행**(`conversation-{id}`)이라 같은 곳으로 이어진다.
 *  3. Remove All 이 전체 삭제로 이어진다.
 *  4. 검색어 없음과 결과 0을 같은 화면으로 그리는 퇴행 — 열자마자 "찾는 게 없다" 고
 *     말하면 안 된다.
 */

function row(over: Partial<ChatRow> = {}): ChatRow {
  const base = {
    id: 'r_1',
    title: 'test3',
    preview: '마지막 메시지',
    timeLabel: 'AUG 22, 2026',
    unreadCount: 0,
    isSecret: false,
    isSecretGroup: false,
    isGroup: false,
    memberCount: null,
    lastMessageAt: '2026-08-22T08:21:00.000Z',
    peerUsername: 'test3',
    ownerUsername: null,
    isOwnedByMe: false,
    ...over,
  };
  return { ...base, rowKey: over.rowKey ?? chatRowKey(base) };
}

function entry(over: Partial<ChatSearchRow> = {}): ChatSearchRow {
  return { row: row(), unread: 0, online: false, avatarUri: null, ...over };
}

function friend(over: Partial<FriendSummary> = {}): FriendSummary {
  return {
    user_id: 'u1',
    username: 'u1',
    handle: null,
    nickname: '가람',
    profile_image_url: null,
    is_favorite: false,
    is_online: false,
    ...over,
  };
}

function baseProps(over: Partial<ChatSearchViewProps> = {}): ChatSearchViewProps {
  return {
    query: '',
    friendResults: [],
    messageResults: [],
    recent: [],
    onQueryChange: jest.fn(),
    onBack: jest.fn(),
    onOpenChat: jest.fn(),
    onOpenFriend: jest.fn(),
    ...over,
  };
}

type Rendered = Awaited<ReturnType<typeof render>>;

async function withView(
  props: ChatSearchViewProps,
  body: (view: Rendered) => void | Promise<void>,
): Promise<void> {
  const view = await render(<ChatSearchView {...props} />);
  try {
    await body(view);
  } finally {
    await view.unmount();
  }
}

describe('<ChatSearchView /> 입력줄', () => {
  it('타이핑이 onQueryChange 로 이어진다', async () => {
    const props = baseProps();
    await withView(props, async (view) => {
      await fireEvent.changeText(view.getByTestId('chat-search-input'), '계약');
      expect(props.onQueryChange).toHaveBeenCalledWith('계약');
    });
  });

  it('목업대로 뒤로가기 ‹ 가 있다 (친구 검색과 다른 점)', async () => {
    const props = baseProps();
    await withView(props, async (view) => {
      await fireEvent.press(view.getByTestId('chat-search-back'));
      expect(props.onBack).toHaveBeenCalled();
    });
  });
});

describe('<ChatSearchView /> 최근 검색 기록', () => {
  it('검색어가 없으면 기록이 뜬다', async () => {
    await withView(baseProps({ recent: [entry()] }), (view) => {
      expect(view.getByTestId('recent-searches')).toBeTruthy();
      expect(view.getByText('Recent Searches')).toBeTruthy();
      // 목록과 **같은 행**이라 같은 testID 다.
      expect(view.getByTestId('conversation-r_1')).toBeTruthy();
    });
  });

  it('검색어를 넣으면 기록 자리를 결과가 가져간다', async () => {
    await withView(
      baseProps({
        query: '계약',
        recent: [entry()],
        messageResults: [entry({ preview: '계약서' })],
      }),
      (view) => {
        expect(view.queryByTestId('recent-searches')).toBeNull();
        expect(view.getByText('계약서')).toBeTruthy();
      },
    );
  });

  it('기록 행을 누르면 그 방으로 이어진다', async () => {
    const props = baseProps({ recent: [entry()] });
    await withView(props, async (view) => {
      await fireEvent.press(view.getByTestId('conversation-r_1'));
      expect(props.onOpenChat).toHaveBeenCalledTimes(1);
    });
  });

  it('Remove All 이 전체 삭제로 이어진다', async () => {
    const onClearRecent = jest.fn();
    const props = baseProps({ recent: [entry()], onClearRecent });
    await withView(props, async (view) => {
      await fireEvent.press(view.getByTestId('recent-searches-clear'));
      expect(onClearRecent).toHaveBeenCalledTimes(1);
    });
  });

  it('삭제 콜백이 없으면 Remove All 을 아예 안 그린다', async () => {
    await withView(baseProps({ recent: [entry()] }), (view) => {
      expect(view.queryByTestId('recent-searches-clear')).toBeNull();
    });
  });

  it('기록이 비어 있으면 안내 히어로가 그 자리를 받는다 — "결과 없음" 이 아니다', async () => {
    await withView(baseProps(), (view) => {
      expect(view.getByTestId('chat-search-idle')).toBeTruthy();
      expect(view.queryByTestId('chat-search-empty')).toBeNull();
      // 목업 문구 그대로. 두 빈 화면이 서로 다른 말을 해야 사용자가 상황을 구분한다.
      expect(view.getByText('No Recent Searches')).toBeTruthy();
      expect(view.getByText('Your recent searches will appear here')).toBeTruthy();
    });
  });
});

describe('<ChatSearchView /> 결과', () => {
  it('친구가 걸리면 친구 목록과 같은 행으로 그린다', async () => {
    const props = baseProps({ query: '가람', friendResults: [friend()] });
    await withView(props, async (view) => {
      await fireEvent.press(view.getByTestId('friend-u1'));
      expect(props.onOpenFriend).toHaveBeenCalledWith('u1');
    });
  });

  it('방 결과는 마지막 메시지가 아니라 찾은 대목을 보여준다', async () => {
    await withView(
      baseProps({
        query: '계약',
        messageResults: [entry({ preview: '계약서 초안 전달드립니다.' })],
      }),
      (view) => {
        expect(view.getByText('계약서 초안 전달드립니다.')).toBeTruthy();
        expect(view.queryByText('마지막 메시지')).toBeNull();
      },
    );
  });

  it('일치한 글자만 라임으로 칠한다 — 스펙 "일치 텍스트 Highlight"', async () => {
    await withView(
      baseProps({ query: 'ABC', messageResults: [entry({ preview: 'QWERTYABCD' })] }),
      (view) => {
        // 조각이 셋으로 갈린다: 'QWERTY' + **'ABC'** + 'D'
        const painted = view.getByText('ABC');
        expect(StyleSheet.flatten(painted.props.style).color).toBe(redesignColors.lime);
      },
    );
  });

  it('기록(검색어 없음)에는 칠하지 않는다 — 칠할 것이 없다', async () => {
    await withView(baseProps({ recent: [entry()] }), (view) => {
      expect(view.queryByText('마지막 메시지')).toBeTruthy();
    });
  });

  it('결과가 0이면 비로소 "찾는 게 없다" 고 말한다', async () => {
    await withView(baseProps({ query: '없는말' }), (view) => {
      expect(view.getByTestId('chat-search-empty')).toBeTruthy();
      expect(view.queryByTestId('chat-search-idle')).toBeNull();
      expect(view.getByText('No results')).toBeTruthy();
      expect(view.getByText('Try a different search term')).toBeTruthy();
    });
  });
});
