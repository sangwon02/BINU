/**
 * 방 안 메시지 검색.
 *
 * ⚠️ 검색 대상은 **화면에 보이는 글자**뿐이다. 저장 본문에는 타이머(TTL) 껍질과 답장
 * sentinel 이 붙고, 미디어 본문은 통째로 JSON 이다. 그대로 뒤지면 두 가지가 깨진다:
 *   1. 사용자가 친 적 없는 문자열이 결과로 걸린다.
 *   2. 미디어 봉투의 `file_key` 같은 내부 값이 검색어에 걸려 존재가 드러난다.
 * 그래서 매칭 전에 껍질을 벗기고 미디어를 제외한다 — 여기서 고정한다.
 */

import { fireEvent, render } from '@testing-library/react-native';
import React from 'react';

import { ChatRoomSearchBar } from '@/features/chats/components/chat-room-search-bar';
import {
  findMatches,
  searchableText,
  stepCursor,
  type SearchableMessage,
} from '@/features/chats/chat-room-search-model';
import { encodeReplyBodyText } from '@/features/chats/normal-reply-body-codec';
import { encodeTtlBodyText } from '@/features/chats/normal-ttl-body-codec';

function msg(messageId: string, bodyText: string | null, extra?: Partial<SearchableMessage>) {
  return { messageId, bodyText, ...extra };
}

describe('searchableText', () => {
  it('평범한 본문은 그대로', () => {
    expect(searchableText(msg('m1', '내일 회의 몇 시?'))).toBe('내일 회의 몇 시?');
  });

  it('타이머 껍질을 벗긴다', () => {
    const wrapped = encodeTtlBodyText(5, '3초 뒤 사라질 말');
    expect(searchableText(msg('m1', wrapped))).toBe('3초 뒤 사라질 말');
  });

  it('답장 sentinel 을 벗기고 사용자 텍스트만 남긴다', () => {
    const wrapped = encodeReplyBodyText(
      { messageId: 'm0', senderId: 'bob', snippet: '앞 메시지' },
      '그거 맞아',
    );
    expect(searchableText(msg('m1', wrapped))).toBe('그거 맞아');
  });

  it('본문이 없는 행(미디어 전용)은 검색 대상이 아니다', () => {
    expect(searchableText(msg('m1', null))).toBe('');
  });

  it('잠긴 행은 검색 대상이 아니다', () => {
    // 있는 척하면 "검색은 되는데 열면 자물쇠" 가 된다.
    expect(searchableText(msg('m1', '비밀', { lockedByAuthorId: 'alice' }))).toBe('');
  });
});

describe('findMatches', () => {
  const MESSAGES = [
    msg('m1', '회의 자료 보냈어'),
    msg('m2', '고마워'),
    msg('m3', '회의 몇 시야?'),
    msg('m4', null),
  ];

  it('빈 질의는 아무것도 안 찾는다', () => {
    expect(findMatches(MESSAGES, '')).toEqual([]);
    expect(findMatches(MESSAGES, '   ')).toEqual([]);
  });

  it('부분 일치를 · 준 배열 순서 그대로 돌려준다', () => {
    // 순서를 임의로 바꾸면 index 가 FlatList 와 어긋나 엉뚱한 곳으로 스크롤한다.
    expect(findMatches(MESSAGES, '회의')).toEqual([
      { messageId: 'm1', index: 0 },
      { messageId: 'm3', index: 2 },
    ]);
  });

  it('대소문자를 가리지 않는다', () => {
    const messages = [msg('m1', 'Deploy 끝났어')];
    expect(findMatches(messages, 'deploy')).toHaveLength(1);
    expect(findMatches(messages, 'DEPLOY')).toHaveLength(1);
  });
});

describe('stepCursor', () => {
  it('끝에서 한 바퀴 돈다', () => {
    // 끝에서 멈추면 결과가 하나일 때 버튼이 죽은 것처럼 보인다.
    expect(stepCursor(2, 3, 1)).toBe(0);
    expect(stepCursor(0, 3, -1)).toBe(2);
  });

  it('결과가 없으면 0 에 머문다', () => {
    expect(stepCursor(0, 0, 1)).toBe(0);
  });
});

describe('ChatRoomSearchBar', () => {
  function renderBar(over?: Partial<React.ComponentProps<typeof ChatRoomSearchBar>>) {
    return render(
      <ChatRoomSearchBar
        query=""
        onChangeQuery={() => {}}
        total={0}
        cursor={0}
        onPrev={() => {}}
        onNext={() => {}}
        onClose={() => {}}
        testID="search"
        {...over}
      />,
    );
  }

  it('질의가 없으면 카운터를 안 그린다', async () => {
    const view = await renderBar();
    expect(view.queryByTestId('search-count')).toBeNull();
    await view.unmount();
  });

  it('몇 개 중 몇 번째인지 보여 준다', async () => {
    const view = await renderBar({ query: '회의', total: 5, cursor: 1 });
    expect(view.getByTestId('search-count').props.children).toBe('2/5');
    await view.unmount();
  });

  it('결과가 없으면 그렇게 말한다 — 조용히 비워 두지 않는다', async () => {
    const view = await renderBar({ query: '없는말', total: 0 });
    expect(view.getByTestId('search-count').props.children).toBe('No results');
    await view.unmount();
  });

  it('결과가 없으면 이동 버튼은 비활성이다', async () => {
    // 눌리는데 아무 일도 안 일어나면 고장으로 읽힌다.
    const onPrev = jest.fn();
    const view = await renderBar({ query: '없는말', total: 0, onPrev });
    fireEvent.press(view.getByTestId('search-prev'));
    expect(onPrev).not.toHaveBeenCalled();
    await view.unmount();
  });

  it('결과가 있으면 이동 버튼이 동작한다', async () => {
    const onPrev = jest.fn();
    const onNext = jest.fn();
    const view = await renderBar({ query: '회의', total: 3, cursor: 0, onPrev, onNext });
    fireEvent.press(view.getByTestId('search-prev'));
    fireEvent.press(view.getByTestId('search-next'));
    expect(onPrev).toHaveBeenCalledTimes(1);
    expect(onNext).toHaveBeenCalledTimes(1);
    await view.unmount();
  });
});
