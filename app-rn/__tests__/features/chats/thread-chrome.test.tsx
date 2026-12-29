import { render } from '@testing-library/react-native';
import React from 'react';
import { FlatList, StyleSheet, View } from 'react-native';

import {
  BubbleMetaColumn,
  BubbleSenderName,
  bubbleMetaLabel,
  TheirBubbleStack,
  ThreadEmptyState,
} from '@/features/chats/components/thread-chrome';
import { UnreadCountBadge } from '@/features/chats/components/unread-count-badge';

/**
 * `inverted` FlatList 위아래 뒤집기 회귀 방어.
 *
 * 이 목록의 셀은 `flexDirection: 'column-reverse'` + `scaleY(-1)` 이고, 목록 자체의
 * `scaleY(-1)` 이 셀의 뒤집기를 상쇄한다. 두 자리에서 각각 한 번씩 헛디뎠다 —
 *  1. 날짜 구분선을 셀의 **첫** 자식으로 두었더니 날짜가 첫 메시지 아래로 갔다
 *     (레이아웃 순서 column-reverse 만 남아 나중 자식이 위로 간다).
 *  2. 빈 화면이 뒤집힌 채로 보였다 — 새로 만든 방에 들어가면 "Chat created" 가
 *     위아래로 반전돼 있었다. RN 은 `ListEmptyComponent` 의 뒤집기를 **취소해 주지만**,
 *     그 취소 스타일을 `cloneElement` 의 `style` **prop 으로** 넘긴다
 *     (`VirtualizedList._renderEmptyComponent`). 컴포넌트가 `style` 을 안 받고 버리면
 *     취소가 사라지고 목록의 `scaleY(-1)` 만 남는다.
 *
 * 1번은 렌더 트리로 잡기 어렵고(스레드 전체가 필요하다) 각 스레드 주석이 지키지만,
 * 2번은 여기서 스타일로 못 박는다.
 */

describe('<ThreadEmptyState />', () => {
  it('스스로 뒤집지 않는다 — 뒤집기 취소는 RN 이 준다', async () => {
    const view = await render(<ThreadEmptyState />);

    const style = StyleSheet.flatten(view.getByTestId('thread-empty').props.style);
    expect(style.transform).toBeUndefined();

    await view.unmount();
  });

  it('RN 이 넘겨 준 뒤집기 취소 스타일을 루트에 얹는다', async () => {
    const view = await render(<ThreadEmptyState style={{ transform: [{ scaleY: -1 }] }} />);

    const style = StyleSheet.flatten(view.getByTestId('thread-empty').props.style);
    expect(style.transform).toEqual([{ scaleY: -1 }]);

    await view.unmount();
  });

  it('inverted 목록의 빈 화면은 뒤집힌 채로 남지 않는다', async () => {
    const view = await render(
      <FlatList
        inverted
        data={[]}
        renderItem={() => null}
        ListEmptyComponent={<ThreadEmptyState />}
      />,
    );

    // 목록 컨테이너가 scaleY(-1) 이므로, 빈 화면 루트에도 상쇄용 scaleY(-1) 이 있어야
    // 글자가 똑바로 선다. 이 값이 사라지면 사용자에게 반전된 글씨가 보인다.
    const style = StyleSheet.flatten(view.getByTestId('thread-empty').props.style);
    expect(style.transform).toBeDefined();

    await view.unmount();
  });

  it('목업 문구를 그대로 쓴다', async () => {
    const view = await render(<ThreadEmptyState />);

    expect(view.getByText('Chat created')).toBeTruthy();
    expect(view.getByText('Send the first message to get started')).toBeTruthy();

    await view.unmount();
  });
});

describe('bubbleMetaLabel', () => {
  it('정상 발신 상태는 감춘다 — 목업은 시각만 찍는다', () => {
    expect(bubbleMetaLabel('14:23', 'sent')).toBe('14:23');
    expect(bubbleMetaLabel('14:23', 'delivered')).toBe('14:23');
    expect(bubbleMetaLabel('14:23', 'read')).toBe('14:23');
  });

  it('아직 안 갔거나 실패한 것은 그대로 말한다 — 사용자가 할 일이 있는 상태다', () => {
    expect(bubbleMetaLabel('14:23', 'pending')).toBe('14:23 · pending');
    expect(bubbleMetaLabel('14:23', 'failed')).toBe('14:23 · failed');
  });

  // 묶음의 마지막이 아닌 말풍선(time=null) — 시각은 없지만 상태는 말풍선마다 남는다.
  it('시각이 없으면 상태만 — 조용한 상태면 아무 글자도 없다', () => {
    expect(bubbleMetaLabel(null, 'sent')).toBe('');
    expect(bubbleMetaLabel(null, 'read')).toBe('');
    expect(bubbleMetaLabel(null, 'pending')).toBe('pending');
    expect(bubbleMetaLabel(null, 'failed')).toBe('failed');
  });
});

describe('<BubbleMetaColumn /> · 묶음 끝이 아닌 말풍선', () => {
  it('시각이 없어도 안읽음 배지는 그린다', async () => {
    const view = await render(
      <BubbleMetaColumn time={null} status="sent">
        <UnreadCountBadge count={1} />
      </BubbleMetaColumn>,
    );
    expect(view.getByTestId('unread-count-1')).toBeTruthy();
    // 조용한 상태라 글자가 하나도 없다(배지 숫자 말고는).
    expect(view.queryByText(/\d+:\d\d/)).toBeNull();
    await view.unmount();
  });

  it('실패 상태는 시각 없이도 남는다', async () => {
    const view = await render(<BubbleMetaColumn time={null} status="failed" />);
    expect(view.getByText('failed')).toBeTruthy();
    await view.unmount();
  });
});

describe('<TheirBubbleStack /> · 이름이 길어도 시각이 말풍선 옆', () => {
  // 예전엔 이름과 말풍선이 한 열이고 시각이 그 열 옆이라, 이름이 말풍선보다 길면 시각이 이름
  // 끝으로 밀려 말풍선과 시각 사이가 벌어졌다("yunsoo park" · "Owner" 꼬리표).
  it('이름은 위, [말풍선][시각] 은 한 줄 — 시각과 말풍선이 같은 부모다', async () => {
    const view = await render(
      <TheirBubbleStack
        name={<BubbleSenderName label="아주아주 긴 보낸 사람 이름" owner />}
        meta={<BubbleMetaColumn time="14:23" status="sent" side="right" />}
      >
        <View testID="bubble-stub" />
      </TheirBubbleStack>,
    );

    const bubble = view.getByTestId('bubble-stub');
    const time = view.getByText('14:23');
    // 시각 글자 → 시각 열 → 줄. 말풍선 → 줄. 둘이 같은 줄에 선다.
    const line = bubble.parent;
    expect(line).not.toBeNull();
    expect(time.parent?.parent).toBe(line);
    expect(StyleSheet.flatten(line?.props.style).flexDirection).toBe('row');
    // 이름은 그 줄 **밖**(위)이다 — 줄 폭을 이름이 늘리지 못한다.
    const nameNode = view.getByText('아주아주 긴 보낸 사람 이름');
    let inside = false;
    for (let n = nameNode.parent; n; n = n.parent) if (n === line) inside = true;
    expect(inside).toBe(false);

    await view.unmount();
  });
});

describe('BubbleSenderName', () => {
  it('방장이면 이름 옆에 "Owner" 를 그리고, 이름에 왕관 이모지를 붙이지 않는다', async () => {
    const view = await render(<BubbleSenderName label="앨리스" owner />);
    expect(view.getByTestId('sender-owner-tag')).toBeTruthy();
    expect(view.getByText('Owner')).toBeTruthy();
    expect(view.getByText('앨리스')).toBeTruthy();
    expect(view.queryByText('👑 앨리스')).toBeNull();
  });

  it('방장이 아니면 이름만 그린다', async () => {
    const view = await render(<BubbleSenderName label="밥" />);
    expect(view.queryByTestId('sender-owner-tag')).toBeNull();
    expect(view.getByText('밥')).toBeTruthy();
  });
});
