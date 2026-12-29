/**
 * 채팅 목록 · 빈 화면 히어로 (2026-09-15 목업 갱신).
 *
 * 픽셀 마크 → Michroma 제목("No Chats Yet") → 두 줄 안내 → 라임 [Start Conversation].
 * CTA 는 헤더의 말풍선+(새 대화, `onOpenMenu`)와 같은 곳으로 간다 — 예전엔 친구
 * 추가로 갔지만(친구 탭 빈 화면과 같은 문구였다), 목업이 "Start a new chat" 본문 +
 * "Start Conversation" 버튼으로 바뀌었다. 그래서 이 화면은 레거시 `ListStatus`(회색
 * 스피너 + 레거시 라임 #D6FE51 알약)를 더 이상 쓰지 않는다 — 리디자인 라임(#D8F859)과
 * 섞이던 마지막 자리였다.
 *
 * 여기서 지키려는 것:
 *  1. 네 상태(로딩 / 오프라인 / 서버오류 / 대화 0개)가 **각자 다른 히어로**로 갈린다.
 *     특히 "못 불러온 것" 을 "대화가 없는 것" 으로 보여 주지 않는다.
 *  2. 행이 하나라도 있으면 히어로가 목록을 덮지 않는다.
 *  3. CTA 가 실제로 배선돼 있다(새 대화로 간다 · 재시도가 돈다).
 */

import { fireEvent, render } from '@testing-library/react-native';
import React from 'react';

import { chatRowKey, type ChatRow } from '@/features/chats/chats-model';
import { CHATS_FILTER } from '@/features/chats/chats-selectors';
import {
  CHATS_EMPTY_BODY,
  CHATS_EMPTY_TITLE,
  ChatsHomeView,
  OFFLINE_EMPTY_TEXT,
} from '@/features/chats/components/chats-home-view';
import { useUnreadStore } from '@/features/notifications/unread-store';

function row(over: Partial<ChatRow> = {}): ChatRow {
  const base = {
    id: 'r_1',
    title: 'test3',
    preview: '마지막 메시지',
    timeLabel: '17:21',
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

type ViewProps = Partial<React.ComponentProps<typeof ChatsHomeView>>;
type Rendered = Awaited<ReturnType<typeof render>>;

/**
 * ⚠️ 렌더한 화면은 **그 테스트 안에서 반드시 unmount** 해야 한다. 안 하면 act()
 * 스코프가 겹쳐 그 뒤의 render 가 `null` 트리를 돌려주고, 실패 메시지는 "testID 를 못
 * 찾음" 으로만 나와 컴포넌트 버그처럼 읽힌다 — 이 파일을 쓰면서 실제로 뒤의 네 개가
 * 한꺼번에 그렇게 무너졌다. 단언이 실패해도 unmount 가 돌도록 try/finally 로 감싼다
 * (`friends-view.test.tsx` 의 `withView` 와 같은 규율. afterEach 로는 늦다).
 */
async function withView(
  props: ViewProps,
  body: (view: Rendered) => void | Promise<void>,
): Promise<void> {
  const view = await render(
    <ChatsHomeView
      moduleBonded={false}
      rows={[]}
      filter={CHATS_FILTER.all}
      filterChips={[
        { filter: CHATS_FILTER.all, label: 'All', secret: false },
        { filter: CHATS_FILTER.normal, label: 'General', secret: false },
      ]}
      onFilterChange={() => {}}
      onOpenConversation={() => {}}
      onOpenSearch={() => {}}
      onOpenMenu={() => {}}
      onOpenSettings={() => {}}
      onRetry={() => {}}
      {...props}
    />,
  );
  try {
    await body(view);
  } finally {
    await view.unmount();
  }
}

beforeEach(() => {
  useUnreadStore.setState({ counts: {} });
});

describe('채팅 목록 · 빈 화면', () => {
  it('대화가 하나도 없으면 목업의 히어로가 선다 (제목 · 두 줄 안내 · Start Conversation)', async () => {
    await withView({}, (view) => {
      expect(view.getByTestId('chats-empty-hero')).toBeTruthy();
      expect(view.getByText(CHATS_EMPTY_TITLE)).toBeTruthy();
      // 본문은 목업대로 두 줄이다 — 줄바꿈을 지우면 폭 좁은 기기에서 세 줄로 접힌다.
      expect(CHATS_EMPTY_BODY).toContain('\n');
      expect(view.getByText(CHATS_EMPTY_BODY)).toBeTruthy();
      expect(view.getByText('Start Conversation')).toBeTruthy();
    });
  });

  it('빈 화면에서도 헤더와 탭은 그대로 남는다 (목업)', async () => {
    await withView({}, (view) => {
      expect(view.getByText('Chat')).toBeTruthy();
      expect(view.getByTestId('filter-all')).toBeTruthy();
      expect(view.getByTestId('filter-normal')).toBeTruthy();
      // 안읽음이 없으니 탭 배지는 안 뜬다.
      expect(view.queryByTestId('filter-badge-all')).toBeNull();
    });
  });

  it('[Start Conversation] 은 헤더의 새 대화(onOpenMenu)와 같은 곳으로 간다', async () => {
    const onOpenMenu = jest.fn();
    await withView({ onOpenMenu }, async (view) => {
      // ⚠️ RNTL v14 는 이벤트도 async 다 — await 없이는 act 스코프가 겹쳐 **다음
      // 테스트**의 render 가 빈 트리를 받는다 (chat-row-key.test.tsx 와 같은 규율).
      await fireEvent.press(view.getByTestId('chats-empty-start'));
      expect(onOpenMenu).toHaveBeenCalledTimes(1);
    });
  });

  it('행이 하나라도 있으면 히어로가 목록을 덮지 않는다', async () => {
    await withView({ rows: [row()], loading: true, isError: true }, (view) => {
      expect(view.queryByTestId('chats-empty-hero')).toBeNull();
      expect(view.queryByTestId('chats-loading-hero')).toBeNull();
      expect(view.queryByTestId('chats-error-hero')).toBeNull();
      expect(view.getByTestId('conversation-r_1')).toBeTruthy();
    });
  });

  it('로딩 중에는 로딩 히어로 — 빈 화면 카피가 먼저 번쩍이지 않는다', async () => {
    await withView({ loading: true }, (view) => {
      expect(view.getByTestId('chats-loading-hero')).toBeTruthy();
      expect(view.queryByText(CHATS_EMPTY_TITLE)).toBeNull();
      // 로딩에는 재시도 버튼이 없다 — 아직 실패한 게 아니다.
      expect(view.queryByTestId('list-retry')).toBeNull();
    });
  });

  it('서버 오류는 오프라인과 다른 문구를 쓴다 (둘 다 재시도는 있다)', async () => {
    const onRetry = jest.fn();
    await withView({ isError: true, onRetry }, async (view) => {
      expect(view.getByTestId('chats-error-hero')).toBeTruthy();
      expect(view.queryByTestId('chats-offline-hero')).toBeNull();
      expect(view.queryByText(OFFLINE_EMPTY_TEXT.en)).toBeNull();

      await fireEvent.press(view.getByTestId('list-retry'));
      expect(onRetry).toHaveBeenCalledTimes(1);
    });
  });

  it('오프라인이면 오프라인 히어로가 에러 히어로를 이긴다', async () => {
    await withView({ offline: true, isError: true }, (view) => {
      expect(view.getByTestId('chats-offline-hero')).toBeTruthy();
      expect(view.queryByTestId('chats-error-hero')).toBeNull();
      expect(view.getByText(OFFLINE_EMPTY_TEXT.en)).toBeTruthy();
    });
  });
});
