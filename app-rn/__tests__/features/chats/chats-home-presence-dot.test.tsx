/**
 * 채팅 목록 · 온라인 점(presence dot) 배선 고정.
 *
 * `onlineConversationIds` 는 리디자인 때 스타일(`presenceDot`)만 들어오고 호출부가
 * 값을 넘기지 않아 어떤 실행 경로에서도 렌더되지 않는 죽은 prop 이었다 — 이제
 * chats.tsx 가 친구 목록 `is_online` 을 `onlineConversationIds`(순수 함수)로
 * 투영해 넘긴다. 이 테스트는 뷰 쪽 절반을 고정한다: 집합에 행 id 가 있으면 아바타
 * 위에 점이 그려지고, 없으면(또는 prop 자체가 없으면) 그려지지 않는다.
 *
 * 점에는 testID 가 없으므로 스타일 시그니처(라임 배경 + 14×14 절대배치)로 찾는다 —
 * 이 시그니처가 바뀌면 테스트도 같이 갱신해야 하지만, 그 변화 자체가 리뷰 대상이다.
 *
 * 2026-08 리디자인: 행 아바타가 친구 탭과 같은 `PixelAvatar` 로 합쳐지면서 표식이
 * **둥근 점 13×13 → 사각 배지 8×8** 이 됐고, 미접속일 때도 회색 사각형이 남는다.
 * 그래서 "점이 없다" 는 이제 **라임 배지가 없다**는 뜻이다(사각형 자체는 늘 있다).
 *
 * ⚠️ RNTL v14 에서 `render` 는 async 다 (`chats-home-redesign.test.tsx` 주석 참조).
 */

import { render } from '@testing-library/react-native';
import React from 'react';
import { StyleSheet } from 'react-native';

import { chatRowKey, type ChatRow } from '@/features/chats/chats-model';
import { CHATS_FILTER } from '@/features/chats/chats-selectors';
import { ChatsHomeView } from '@/features/chats/components/chats-home-view';
import { useUnreadStore } from '@/features/notifications/unread-store';
import { redesignColors } from '@/theme/redesign';

function row(over: Partial<ChatRow> = {}): ChatRow {
  const base = {
    id: 'alice',
    title: 'Alice',
    preview: '마지막 메시지',
    timeLabel: '17:21',
    unreadCount: 0,
    isSecret: false,
    isSecretGroup: false,
    isGroup: false,
    memberCount: null,
    lastMessageAt: '2026-08-08T08:21:00.000Z',
    peerUsername: 'alice',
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

beforeEach(() => {
  useUnreadStore.setState({ counts: {} });
});

describe('채팅 목록 · 온라인 점', () => {
  it('집합에 든 행의 아바타에만 점이 그려진다', async () => {
    const view = await renderView({
      rows: [row(), row({ id: 'bob', title: 'Bob', peerUsername: 'bob' })],
      onlineConversationIds: new Set(['alice']),
    });

    // 두 행 중 alice 행에만 — 점이 행 단위로 붙는지는 개수로 확인한다.
    expect(countPresenceDots(view.toJSON())).toBe(1);

    await view.unmount();
  });

  it('집합이 비어 있거나 prop 이 없으면 점이 없다', async () => {
    const withEmpty = await renderView({ onlineConversationIds: new Set() });
    expect(countPresenceDots(withEmpty.toJSON())).toBe(0);
    await withEmpty.unmount();

    const withoutProp = await renderView();
    expect(countPresenceDots(withoutProp.toJSON())).toBe(0);
    await withoutProp.unmount();
  });

  it('단톡방(일반·비밀) 행에는 회색 배지도 없다 — 1:1 행만 배지를 단다', async () => {
    const view = await renderView({
      rows: [
        row(),
        row({ id: 'g_team', title: 'Team', isGroup: true, peerUsername: null, memberCount: 3 }),
        row({
          id: 'sg_team',
          title: 'Secret Team',
          isSecretGroup: true,
          peerUsername: null,
          memberCount: 3,
        }),
      ],
      // 그룹 id 가 집합에 들어와도(축 충돌) 그룹 행에는 그리지 않는다.
      onlineConversationIds: new Set(['alice', 'g_team', 'sg_team']),
    });

    expect(countBadges(view.toJSON())).toBe(1);
    expect(countPresenceDots(view.toJSON())).toBe(1);

    await view.unmount();
  });
});

interface JsonNode {
  type?: string;
  props?: Record<string, unknown>;
  children?: unknown;
}

/**
 * 접속 표식의 스타일 시그니처: 라임 배경 · 절대배치 · 바깥 14×14(배지 8 + 양쪽 홈 3).
 * 2026-09-25 목업부터 배지 둘레에 바탕색 홈(borderWidth)이 파여서 상자가 커졌다.
 */
function isPresenceDot(node: JsonNode): boolean {
  return isBadge(node) && badgeStyle(node)?.backgroundColor === redesignColors.lime;
}

/** 색과 상관없는 배지 상자(온라인 라임 · 오프라인 회색 모두). */
function isBadge(node: JsonNode): boolean {
  const style = badgeStyle(node);
  return (
    style != null &&
    style.position === 'absolute' &&
    style.width === 14 &&
    style.height === 14 &&
    style.borderWidth === 3
  );
}

function badgeStyle(node: JsonNode): Record<string, unknown> | null | undefined {
  if (node.type !== 'View') return null;
  // style 이 없는 View 에서 flatten 은 undefined 를 돌려준다 — null/undefined 모두 걸러야 한다.
  const style = StyleSheet.flatten(node.props?.style as never) as
    | Record<string, unknown>
    | null
    | undefined;
  return style;
}

function countPresenceDots(node: unknown): number {
  return countMatching(node, isPresenceDot);
}

function countBadges(node: unknown): number {
  return countMatching(node, isBadge);
}

function countMatching(node: unknown, match: (node: JsonNode) => boolean): number {
  if (Array.isArray(node)) {
    return node.reduce((sum: number, c) => sum + countMatching(c, match), 0);
  }
  if (!node || typeof node !== 'object') return 0;
  const typed = node as JsonNode;
  return (match(typed) ? 1 : 0) + countMatching(typed.children, match);
}
