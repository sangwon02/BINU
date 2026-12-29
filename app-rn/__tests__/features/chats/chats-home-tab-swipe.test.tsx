/**
 * 채팅 목록 탭 넘기기 — 목록을 빠르게 좌우로 쓸면 All → General → Secret 로 넘어간다.
 *
 * 행은 같은 왼쪽 밀기로 Pin/Leave 를 열기 때문에 속도로 가른다: 천천히 밀면 행 액션,
 * 빠르게 쓸면 탭. 행 위든(행 제스처) 행이 없는 곳이든(목록 제스처) 똑같이 넘어가야 한다.
 */

import { render } from '@testing-library/react-native';
import React from 'react';
import { State } from 'react-native-gesture-handler';
import { fireGestureHandler, getByGestureTestId } from 'react-native-gesture-handler/jest-utils';

import { chatRowKey, type ChatRow } from '@/features/chats/chats-model';
import { CHATS_FILTER, type ChatsFilter } from '@/features/chats/chats-selectors';
import { ChatsHomeView } from '@/features/chats/components/chats-home-view';
import { useUnreadStore } from '@/features/notifications/unread-store';

function row(over: Partial<ChatRow> = {}): ChatRow {
  const base = {
    id: 'r_1',
    title: 'test3',
    preview: '마지막 메시지',
    timeLabel: '오후 5:21',
    unreadCount: 0,
    isSecret: false,
    isSecretGroup: false,
    isGroup: false,
    memberCount: null,
    lastMessageAt: '2026-07-28T08:21:00.000Z',
    peerUsername: 'test3',
    ownerUsername: null,
    isOwnedByMe: false,
    ...over,
  };
  return { ...base, rowKey: over.rowKey ?? chatRowKey(base) };
}

const ROW = row();

function renderView(filter: ChatsFilter, onFilterChange: (filter: ChatsFilter) => void) {
  return render(
    <ChatsHomeView
      moduleBonded
      rows={[ROW]}
      filter={filter}
      filterChips={[
        { filter: CHATS_FILTER.all, label: 'All', secret: false },
        { filter: CHATS_FILTER.normal, label: 'General', secret: false },
        { filter: CHATS_FILTER.secret, label: 'Secret', secret: true },
      ]}
      onFilterChange={onFilterChange}
      onOpenConversation={() => {}}
      onOpenSearch={() => {}}
      onOpenMenu={() => {}}
      onOpenSettings={() => {}}
      onRetry={() => {}}
    />,
  );
}

/** 손가락을 dx 만큼 옆으로 움직이고 떼는 순간 vx(px/s) 로 뗀다 (음수 = 왼쪽). */
function swipe(gestureTestId: string, dx: number, vx: number) {
  fireGestureHandler(getByGestureTestId(gestureTestId), [
    { state: State.BEGAN, translationX: 0, velocityX: 0, velocityY: 0 },
    { state: State.ACTIVE, translationX: dx / 2, velocityX: vx, velocityY: 0 },
    { translationX: dx, velocityX: vx, velocityY: 0 },
    { state: State.END, translationX: dx, velocityX: vx, velocityY: 0 },
  ]);
}

const LIST = 'chat-list-tab-swipe';
const ON_ROW = `chat-row-swipe-${ROW.rowKey}`;

beforeEach(() => {
  useUnreadStore.setState({ counts: {} });
});

describe('ChatsHomeView · 빠르게 쓸어 탭 넘기기', () => {
  it('왼쪽으로 빠르게 쓸면 다음 탭 (All → General)', async () => {
    const onFilterChange = jest.fn();
    await renderView(CHATS_FILTER.all, onFilterChange);

    swipe(LIST, -120, -1500);

    expect(onFilterChange).toHaveBeenCalledTimes(1);
    expect(onFilterChange).toHaveBeenCalledWith(CHATS_FILTER.normal);
  });

  it('오른쪽으로 빠르게 쓸면 이전 탭 (Secret → General)', async () => {
    const onFilterChange = jest.fn();
    await renderView(CHATS_FILTER.secret, onFilterChange);

    swipe(LIST, 120, 1500);

    expect(onFilterChange).toHaveBeenCalledWith(CHATS_FILTER.normal);
  });

  it('첫 탭에서 오른쪽으로 쓸어도 넘어가지 않는다', async () => {
    const onFilterChange = jest.fn();
    await renderView(CHATS_FILTER.all, onFilterChange);

    swipe(LIST, 120, 1500);

    expect(onFilterChange).not.toHaveBeenCalled();
  });

  it('천천히 밀면 탭이 바뀌지 않는다', async () => {
    const onFilterChange = jest.fn();
    await renderView(CHATS_FILTER.all, onFilterChange);

    swipe(LIST, -120, -300);

    expect(onFilterChange).not.toHaveBeenCalled();
  });

  it('행 위에서 빠르게 쓸어도 탭이 넘어간다', async () => {
    const onFilterChange = jest.fn();
    await renderView(CHATS_FILTER.all, onFilterChange);

    swipe(ON_ROW, -120, -1500);

    expect(onFilterChange).toHaveBeenCalledTimes(1);
    expect(onFilterChange).toHaveBeenCalledWith(CHATS_FILTER.normal);
  });

  it('행 위에서 천천히 밀면 탭은 그대로다 (Pin/Leave 몫)', async () => {
    const onFilterChange = jest.fn();
    await renderView(CHATS_FILTER.all, onFilterChange);

    swipe(ON_ROW, -120, -300);

    expect(onFilterChange).not.toHaveBeenCalled();
  });

  it('열어 둔 행을 쓸어 닫을 때는 탭이 바뀌지 않는다', async () => {
    const onFilterChange = jest.fn();
    await renderView(CHATS_FILTER.normal, onFilterChange);

    swipe(ON_ROW, -120, -300); // 천천히 밀어 Pin/Leave 를 연다.
    swipe(ON_ROW, 120, 1500); // 빠르게 쓸어 닫는다.

    expect(onFilterChange).not.toHaveBeenCalled();
  });
});
