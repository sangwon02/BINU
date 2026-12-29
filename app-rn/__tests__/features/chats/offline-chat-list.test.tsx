/**
 * 네트워크가 없을 때의 **채팅 목록** — 목록은 남고, 상태만 배너로 알린다.
 *
 * 2026-07-28 재현: 에뮬레이터 네트워크를 끄고 앱을 켜니 목록이 통째로 사라지고
 * "불러오지 못했어요 / 다시 시도" 만 남았다. 두 가지가 겹친 결과였다.
 *   1. 캐시가 비어 있었다 — write-through 가 채팅 탭 화면에만 있어서, 그 화면이 서버
 *      응답을 받은 적이 없으면 저장되는 게 없었다(`useConversations` 로 옮김).
 *   2. 저장본이 있어도 오프라인이라는 사실을 알릴 자리가 없었다.
 */

import { render } from '@testing-library/react-native';
import React from 'react';

import {
  CHATS_EMPTY_TITLE,
  ChatsHomeView,
  OFFLINE_BANNER_TEXT,
  OFFLINE_EMPTY_TEXT,
} from '@/features/chats/components/chats-home-view';
import { CHATS_FILTER } from '@/features/chats/chats-selectors';
import { chatRowKey, type ChatRow } from '@/features/chats/chats-model';

function row(over: Partial<ChatRow> = {}): ChatRow {
  const base = {
    id: 'r_1',
    title: 'test3',
    preview: '저장된 마지막 메시지',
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

function renderView(props: Partial<React.ComponentProps<typeof ChatsHomeView>> = {}) {
  return render(
    <ChatsHomeView
      moduleBonded={false}
      rows={[row()]}
      filter={CHATS_FILTER.all}
      filterChips={[{ filter: CHATS_FILTER.all, label: 'All', secret: false }]}
      onFilterChange={() => {}}
      onOpenConversation={() => {}}
      onOpenSearch={() => {}}
      onOpenMenu={() => {}}
      onOpenSettings={() => {}}
      onRetry={() => {}}
      {...props}
    />,
  );
}

describe('오프라인 채팅 목록', () => {
  it('오프라인이어도 저장된 목록은 그대로 보여 준다', async () => {
    const view = await renderView({ offline: true });

    expect(view.queryByTestId('conversation-r_1')).not.toBeNull();
    expect(view.queryByText('저장된 마지막 메시지')).not.toBeNull();
  });

  it('오프라인이면 목록 위에 배너로 알린다', async () => {
    const view = await renderView({ offline: true });

    expect(view.queryByTestId('offline-banner')).not.toBeNull();
    expect(view.queryByText(OFFLINE_BANNER_TEXT.en)).not.toBeNull();
  });

  it('연결돼 있으면 배너를 띄우지 않는다', async () => {
    const view = await renderView({ offline: false });

    expect(view.queryByTestId('offline-banner')).toBeNull();
  });

  it('저장된 목록조차 없으면 "대화가 없어요" 가 아니라 오프라인이라고 말한다', async () => {
    const view = await renderView({ offline: true, rows: [] });

    // 오프라인 히어로 — 한국어 상황 설명은 본문(Pretendard)이 맡는다.
    // 제목은 Michroma 라 ASCII 여야 해서 카피가 나뉜다.
    expect(view.queryByTestId('chats-offline-hero')).not.toBeNull();
    expect(view.queryByText(OFFLINE_EMPTY_TEXT.en)).not.toBeNull();
    // 빈 화면 카피("No Chats Yet")로 떨어지면 안 된다 — 대화가 없는 게 아니라
    // 못 불러온 것이다.
    expect(view.queryByText(CHATS_EMPTY_TITLE)).toBeNull();
    expect(view.queryByTestId('chats-empty-hero')).toBeNull();
    // 연결이 돌아오면 바로 받아올 수 있게 재시도는 남긴다 (`list-retry` 는 예전
    // ListStatus 에서 물려받은 계약이다).
    expect(view.queryByTestId('list-retry')).not.toBeNull();
  });

  it('오프라인일 땐 로딩 스피너 대신 오프라인 안내를 보여 준다', async () => {
    const view = await renderView({ offline: true, rows: [], loading: false });

    expect(view.queryByText(OFFLINE_EMPTY_TEXT.en)).not.toBeNull();
  });
});
