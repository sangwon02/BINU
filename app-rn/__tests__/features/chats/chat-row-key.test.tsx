/**
 * 행 키(rowKey) — 같은 상대의 일반 1:1 · 비밀 1:1 이 목록에서 한 방으로 뭉개지던 회귀 방어.
 *
 * P2-CD 이후 1:1 은 서버 방 개념이 없어 **둘 다 상대 username 을 conversation_id 로
 * 쓴다** (use-local-normal-conversations `conversation_id = peerUserId` ·
 * use-local-secret-conversations 는 type 만 'secret'). 그래서 bare `row.id` 를 행 키로
 * 쓰면:
 *   - FlatList React 중복 키 경고 — 로드맵 2026-08-07 §4 `.$bobb` 실측 로그.
 *   - 한쪽을 고정하면 다른 쪽 행에도 고정 표식·고정 정렬이 같이 적용.
 *   - navigate-once 연속탭 가드가 두 방을 한 방으로 취급.
 * 행 단위 상태는 전부 `chatRowKey`(`종류:id`) 축을 탄다.
 *
 * ⚠️ 비밀번호 잠금(lockedIds)은 **의도적으로 bare id 축에 남는다** — PIN 은 방 게이트
 * (RoomPinGate/SecretModuleGate)가 라우트의 bare conversationId 로 걸고 검사하므로
 * (chat/[conversationId].tsx "PIN 검사는 대화 축"), 목록만 rowKey 로 읽으면 잠긴 방의
 * 표식이 사라진다. 여기서도 그 계약을 함께 고정한다.
 */

import { fireEvent, render } from '@testing-library/react-native';
import React from 'react';

import {
  chatRowKey,
  parseConversationList,
  toConversationRow,
  type ChatRow,
} from '@/features/chats/chats-model';
import { CHATS_FILTER, sortChatRowsWithPins } from '@/features/chats/chats-selectors';
import { ChatsHomeView } from '@/features/chats/components/chats-home-view';
import { useUnreadStore } from '@/features/notifications/unread-store';

function row(over: Partial<ChatRow> = {}): ChatRow {
  const base = {
    id: 'bobb',
    title: 'bobb',
    preview: '',
    timeLabel: '',
    unreadCount: 0,
    isSecret: false,
    isSecretGroup: false,
    isGroup: false,
    memberCount: null,
    lastMessageAt: null,
    peerUsername: 'bobb',
    ownerUsername: null,
    isOwnedByMe: false,
    ...over,
  };
  return { ...base, rowKey: over.rowKey ?? chatRowKey(base) };
}

/** 같은 상대(bobb)의 일반 1:1 행과 비밀 1:1 행 — id 가 같다(실제 파이프라인과 동일). */
const NORMAL_BOB = row({});
const SECRET_BOB = row({ isSecret: true });

function renderView(props: Partial<React.ComponentProps<typeof ChatsHomeView>> = {}) {
  return render(
    <ChatsHomeView
      moduleBonded={true}
      rows={[NORMAL_BOB, SECRET_BOB]}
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

beforeEach(() => {
  useUnreadStore.setState({ counts: {} });
});

describe('chatRowKey — 종류:id 복합키', () => {
  it('방 종류별 접두가 다르고 id 를 보존한다', () => {
    expect(chatRowKey({ id: 'bobb', isSecret: false, isSecretGroup: false, isGroup: false })).toBe(
      'normal:bobb',
    );
    expect(chatRowKey({ id: 'bobb', isSecret: true, isSecretGroup: false, isGroup: false })).toBe(
      'secret:bobb',
    );
    expect(chatRowKey({ id: 'g_1', isSecret: false, isSecretGroup: false, isGroup: true })).toBe(
      'group:g_1',
    );
    expect(chatRowKey({ id: 'sg_1', isSecret: false, isSecretGroup: true, isGroup: false })).toBe(
      'sg:sg_1',
    );
  });

  it('toConversationRow — 같은 conversation_id 라도 일반/비밀 행의 rowKey 는 다르다', () => {
    const [normal, secret] = parseConversationList([
      { conversation_id: 'bobb', type: 'normal' },
      { conversation_id: 'bobb', type: 'secret' },
    ]).map((s) => toConversationRow(s, 'alice'));
    expect(normal.id).toBe(secret.id); // 충돌 전제 자체가 사실인지 고정
    expect(normal.rowKey).toBe('normal:bobb');
    expect(secret.rowKey).toBe('secret:bobb');
  });
});

describe('목록 뷰 — 같은 상대의 일반/비밀 1:1 두 행', () => {
  it('두 행이 다 그려지고 React 중복 키 경고(.$bobb)가 나지 않는다', async () => {
    const errors: string[] = [];
    const spy = jest.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      errors.push(args.map(String).join(' '));
    });
    try {
      const view = await renderView();
      expect(view.getAllByTestId('conversation-bobb')).toHaveLength(2);
      // bare id 키 시절엔 여기서 "Encountered two children with the same key" 가 났다.
      expect(errors.filter((m) => m.includes('same key'))).toEqual([]);
      await view.unmount();
    } finally {
      spy.mockRestore();
    }
  });

  it('비밀방만 고정하면 고정 표식·[Unpin] 버튼이 그 행에만 붙는다', async () => {
    const view = await renderView({ pinnedIds: { 'secret:bobb': 0 } });

    // bare id 시절엔 두 행 모두 고정으로 그려졌다(오염). 이제 한 행만.
    expect(view.getAllByTestId('row-pinned-bobb')).toHaveLength(1);
    // 스와이프 버튼 문구도 행별로 독립 — 고정된 행만 'Unpin'(2026-09-29 영어 라벨).
    expect(view.getAllByText('Unpin')).toHaveLength(1);
    expect(view.getAllByText('Pin')).toHaveLength(1);

    await view.unmount();
  });

  it('bare id 로 저장된 고정은 더 이상 어느 행에도 매치되지 않는다 (축 전환)', async () => {
    const view = await renderView({ pinnedIds: { bobb: 0 } });
    expect(view.queryAllByTestId('row-pinned-bobb')).toHaveLength(0);
    await view.unmount();
  });

  it('행 탭은 행 전체를 넘긴다 — 호출부가 라우팅(id)과 가드(rowKey)를 나눠 쓸 수 있게', async () => {
    const onOpenConversation = jest.fn();
    const view = await renderView({ onOpenConversation });

    // RNTL v14 는 이벤트도 async — await 없이는 act 스코프가 겹쳐 다음 render 가
    // 빈 트리를 돌려준다 (chats-home-redesign 의 render 규율과 동일).
    const [, secretRow] = view.getAllByTestId('conversation-bobb');
    await fireEvent.press(secretRow);

    expect(onOpenConversation).toHaveBeenCalledTimes(1);
    const passed = onOpenConversation.mock.calls[0][0] as ChatRow;
    expect(passed.rowKey).toBe('secret:bobb');
    expect(passed.id).toBe('bobb');
    expect(passed.isSecret).toBe(true);

    await view.unmount();
  });

  it('비밀번호 잠금 표식은 방 게이트와 같은 bare id 축을 유지한다', async () => {
    // PIN 을 걸면 room-lock-store 에는 라우트 conversationId('bobb')가 저장된다 —
    // 목록도 같은 축으로 읽어야 표식이 실제 게이트와 일치한다(두 행 모두 게이트됨).
    const view = await renderView({ lockedIds: { bobb: true } });
    expect(view.getAllByTestId('row-locked-bobb')).toHaveLength(2);
    await view.unmount();
  });
});

describe('sortChatRowsWithPins — 고정 정렬도 rowKey 축', () => {
  it('비밀방만 고정하면 일반방은 고정 그룹에 딸려 올라가지 않는다', () => {
    const other = row({
      id: 'carol',
      peerUsername: 'carol',
      lastMessageAt: '2026-08-07T00:00:00Z',
    });
    const sorted = sortChatRowsWithPins([NORMAL_BOB, other, SECRET_BOB], { 'secret:bobb': 0 });
    expect(sorted.map((r) => r.rowKey)).toEqual(['secret:bobb', 'normal:carol', 'normal:bobb']);
  });
});
