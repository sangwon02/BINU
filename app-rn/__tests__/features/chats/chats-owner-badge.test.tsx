/**
 * 채팅 목록 · 방장 표시("(ME)" / "Owner · 이름", 왕관 이모지 없음) 배선 회귀 방어.
 *
 * 머지 감사(2026-08-08)에서 배지 렌더 조건이 `item.isSecret && item.ownerUsername`
 * 뿐이라 **어떤 행에서도 배지가 안 그려지는** 죽은 배선임이 확인됐다:
 *   - 비밀 1:1 행은 P2-CD 이후 로컬 파생뿐이고 `rowToConversationSummary` 가
 *     `owner_username: null` 로 채운다 (서버는 비밀 1:1 방 자체를 목록에 안 내림).
 *   - owner_username 이 실제로 내려오는 유일한 행 = 비밀 그룹(sg_, 서버
 *     type='group')인데, isSecretGroup 은 조건에 빠져 있었다.
 * 수정: 조건에 isSecretGroup 포함 + 그룹 행은 방장 이름을 라벨에 넣는다(제목이
 * 그룹명이라 중복 없음). 비밀 1:1 owner 는 로컬 방 기록의 `createdBy`(=그 방을
 * 만든 쪽)로 채운다 — 아래 통합 케이스가 merge → toConversationRow → 배지 경로를
 * 한 번에 통과시킨다.
 *
 * ⚠️ RNTL v14 에서 `render` 는 async 다 — await 필수 (chats-home-redesign 규율).
 */

import { render, within } from '@testing-library/react-native';
import React from 'react';

import { chatRowKey, toConversationRow, type ChatRow } from '@/features/chats/chats-model';
import { CHATS_FILTER } from '@/features/chats/chats-selectors';
import { ChatsHomeView } from '@/features/chats/components/chats-home-view';
import { mergeSecretConversations } from '@/features/chats/use-local-secret-conversations';
import { useUnreadStore } from '@/features/notifications/unread-store';

function row(over: Partial<ChatRow> = {}): ChatRow {
  const base: Omit<ChatRow, 'rowKey'> = {
    id: 'r_1',
    title: 'test3',
    preview: '마지막 메시지',
    timeLabel: '17:21',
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

function renderView(rows: ChatRow[]) {
  return render(
    <ChatsHomeView
      moduleBonded={false}
      rows={rows}
      filter={CHATS_FILTER.all}
      filterChips={[{ filter: CHATS_FILTER.all, label: 'All', secret: false }]}
      onFilterChange={() => {}}
      onOpenConversation={() => {}}
      onOpenSearch={() => {}}
      onOpenMenu={() => {}}
      onOpenSettings={() => {}}
      onRetry={() => {}}
    />,
  );
}

beforeEach(() => {
  useUnreadStore.setState({ counts: {} });
});

describe('채팅 목록 · 방장 배지', () => {
  it('비밀 그룹(owner 가 내려오는 유일한 행) · 상대 방장 → "Owner · 이름"', async () => {
    const view = await renderView([
      row({
        id: 'sg_1',
        title: '우리 그룹',
        isSecretGroup: true,
        memberCount: 3,
        peerUsername: null,
        ownerUsername: 'bob',
        isOwnedByMe: false,
      }),
    ]);

    expect(view.getByTestId('owner-badge-sg_1')).toBeTruthy();
    // "상대가 방장" 은 N 인 그룹에서 누구인지 특정이 안 된다 — 이름을 그대로 쓴다.
    expect(view.getByText('Owner · bob')).toBeTruthy();
    // 왕관 이모지는 쓰지 않는다.
    expect(within(view.getByTestId('owner-badge-sg_1')).queryByText(/👑/)).toBeNull();

    await view.unmount();
  });

  // 2026-08 리디자인: 내가 만든 방은 아래 줄 알약이 아니라 **제목 옆 라임 "(ME)"**
  // 다(목업). 알약은 상대가 방장인 방에만 남는다 — 한 방에 두 표식이 겹치지 않는다.
  it('비밀 그룹 · 내가 방장 → 제목 옆 (ME), 알약은 없음', async () => {
    const view = await renderView([
      row({
        id: 'sg_2',
        title: '내 그룹',
        isSecretGroup: true,
        memberCount: 2,
        peerUsername: null,
        ownerUsername: 'test1',
        isOwnedByMe: true,
      }),
    ]);

    expect(view.getByTestId('owner-me-sg_2')).toBeTruthy();
    expect(view.getByText('(ME)')).toBeTruthy();
    expect(view.queryByTestId('owner-badge-sg_2')).toBeNull();

    await view.unmount();
  });

  it('비밀 1:1 · owner 미상(null) → 배지를 그리지 않는다 (모르면 침묵)', async () => {
    // 방 기록이 없어 생성자를 알 수 없는 방(기능 배포 이전 대화 · hydrate 실패)은
    // 로컬 파생이 owner 를 null 로 남긴다 — "상대가 방장" 이라고 잘못 단정하는
    // 것보다 침묵이 낫다. secretOwnerRole 의 null 규율과 동일.
    const view = await renderView([row({ isSecret: true, ownerUsername: null })]);

    expect(view.queryByTestId('owner-badge-r_1')).toBeNull();

    await view.unmount();
  });

  it('비밀 1:1 · 내가 만든 방 → 제목 옆 (ME)', async () => {
    // 방 기록 createdBy=self → owner=나 → toConversationRow 가 isOwnedByMe=true.
    const view = await renderView([
      row({ isSecret: true, ownerUsername: 'test1', isOwnedByMe: true }),
    ]);

    expect(view.getByTestId('owner-me-r_1')).toBeTruthy();
    expect(view.getByText('(ME)')).toBeTruthy();

    await view.unmount();
  });

  it('비밀 1:1 · 상대가 만든 방 → 표식 없음 (제목이 상대 이름이고 "(ME)" 가 없다)', async () => {
    // 제목이 이미 상대 닉네임이라 "Owner · 이름" 은 중복이다. "(ME)" 가 없으면 상대 방이다.
    const view = await renderView([
      row({ isSecret: true, ownerUsername: 'test3', isOwnedByMe: false }),
    ]);

    expect(view.queryByTestId('owner-badge-r_1')).toBeNull();
    expect(view.queryByText('(ME)')).toBeNull();

    await view.unmount();
  });

  it('⛔ 통합 회귀: 상대가 만든 방은 merge → 행 → 배지 끝까지 "내가 방장" 이 안 뜬다', async () => {
    // 이 버그(2026-08-09 실기기: test2 가 test1 의 방을 자기 방으로 표시)는 merge
    // 유닛 테스트와 뷰 유닛 테스트 사이 틈으로 빠져나갔다 — 두 층을 한 번에 잇는다.
    const { asConversationSummaries } = mergeSecretConversations(
      [],
      [],
      // 한 번 드러났던 방 — 상대 방은 첫 메시지 전에는 목록에 안 뜬다 (2026-10-14).
      {
        test3: {
          createdBy: 'test3',
          createdAt: 1_700_000_100_000,
          peer: 'test3',
          revealedAt: 1_700_000_200_000,
        },
      },
      'test1',
    );
    const rows = asConversationSummaries.map((s) => toConversationRow(s, 'test1'));

    expect(rows[0].ownerUsername).toBe('test3');
    expect(rows[0].isOwnedByMe).toBe(false);

    const view = await renderView(rows);
    // 상대가 만든 방에 내 방 표시("(ME)")가 뜨면 안 된다.
    expect(view.queryByText('(ME)')).toBeNull();

    await view.unmount();
  });

  it('통합: 내가 만든 방은 같은 경로로 제목 옆 (ME) 가 뜬다', async () => {
    const { asConversationSummaries } = mergeSecretConversations(
      [],
      [],
      { test3: { createdBy: 'test1', createdAt: 1_700_000_100_000, peer: 'test3' } },
      'test1',
    );
    const rows = asConversationSummaries.map((s) => toConversationRow(s, 'test1'));

    expect(rows[0].isOwnedByMe).toBe(true);

    const view = await renderView(rows);
    expect(view.getByText('(ME)')).toBeTruthy();

    await view.unmount();
  });

  /**
   * ⚠️ 계약이 뒤집혔다 (2026-08-16). 예전엔 "배지는 비밀방 전용" 이었다.
   *
   * 단톡방 요구사항이 **오픈채팅처럼 방장이 드러나는 것**이라 일반 단톡방도
   * 포함한다. 데이터는 처음부터 있었다 — 서버는 `ctype == 'group'` 인 모든 방에
   * `owner_username` 을 채워 내려주고(`serialization.py:151`) `chats-model` 도
   * 그 값을 싣고 있었다. 화면 조건 하나 때문에 일반 단톡방에서만 안 보였다.
   */
  it('일반 그룹도 방장 배지를 그린다 — 오픈채팅처럼', async () => {
    const view = await renderView([
      row({
        id: 'g_1',
        title: '일반 그룹',
        isGroup: true,
        memberCount: 4,
        peerUsername: null,
        ownerUsername: 'bob',
        isOwnedByMe: false,
      }),
    ]);

    expect(view.queryByTestId('owner-badge-g_1')).not.toBeNull();
    // 그룹 제목은 그룹명이라 방장 이름이 중복되지 않는다 — 이름을 넣어야
    // N 인 방에서 누가 방장인지 특정된다.
    expect(view.getByText('Owner · bob')).toBeTruthy();

    await view.unmount();
  });

  it('일반 그룹에서 내가 방장이면 제목 옆 (ME) 로 뜬다', async () => {
    const view = await renderView([
      row({
        id: 'g_2',
        title: '내 단톡방',
        isGroup: true,
        memberCount: 3,
        peerUsername: null,
        ownerUsername: 'test1',
        isOwnedByMe: true,
      }),
    ]);

    expect(view.getByTestId('owner-me-g_2')).toBeTruthy();
    expect(view.getByText('(ME)')).toBeTruthy();

    await view.unmount();
  });

  it('내가 방장인 방에는 (ME) 만 뜨고 "Owner · …" 줄은 없다', async () => {
    // 알약 문구를 제목 줄로 옮기면서 두 표기가 같이 남으면 같은 사실이 두 번 보인다.
    const view = await renderView([
      row({
        id: 'g_4',
        title: '내 단톡방',
        isGroup: true,
        memberCount: 3,
        peerUsername: null,
        ownerUsername: 'test1',
        isOwnedByMe: true,
      }),
    ]);

    // 내 방에는 "(ME)" 만 — "Owner · …" 줄이 같이 뜨면 안 된다.
    expect(view.getByTestId('owner-me-g_4')).toBeTruthy();
    expect(view.queryByTestId('owner-badge-g_4')).toBeNull();

    await view.unmount();
  });

  it('방장을 모르는 방은 배지를 안 그린다 — 잘못 단정하는 것보다 침묵', async () => {
    const view = await renderView([
      row({
        id: 'g_3',
        title: '방장 미상',
        isGroup: true,
        memberCount: 2,
        peerUsername: null,
        ownerUsername: null,
        isOwnedByMe: false,
      }),
    ]);

    expect(view.queryByTestId('owner-badge-g_3')).toBeNull();

    await view.unmount();
  });
});

/**
 * 방장 배지에 **사람이 읽을 수 있는 이름**이 나와야 한다.
 *
 * ⚠️ 회귀 (2026-08-17): `ownerUsername` 을 그대로 그리고 있었다. 서버가 발급하는
 * username 은 `uxe99po2s1p6x` 같은 난수라 배지에 그 문자열이 그대로 찍혔다.
 * 닉네임은 순수 모델(`toConversationRow`)이 접근할 수 없는 친구 캐시에 있어서
 * 화면 층이 `ownerLabel` 로 채우고, 뷰는 그것을 우선한다.
 */
describe('방장 배지 · 이름 표시', () => {
  it('ownerLabel(닉네임)이 있으면 그것을 쓴다', async () => {
    const view = await renderView([
      row({
        id: 'g_label',
        title: '단톡방',
        isGroup: true,
        memberCount: 3,
        peerUsername: null,
        ownerUsername: 'uxe99po2s1p6x',
        ownerLabel: '테스트A',
        isOwnedByMe: false,
      }),
    ]);

    expect(view.getByText('Owner · 테스트A')).toBeTruthy();
    // 난수 아이디가 화면에 남아 있으면 안 된다.
    expect(view.queryByText('Owner · uxe99po2s1p6x')).toBeNull();

    await view.unmount();
  });

  it('닉네임을 모르면 username 으로 떨어진다 — 없는 것보다 낫다', async () => {
    const view = await renderView([
      row({
        id: 'g_nolabel',
        title: '단톡방',
        isGroup: true,
        memberCount: 3,
        peerUsername: null,
        ownerUsername: 'uxe99po2s1p6x',
        isOwnedByMe: false,
      }),
    ]);

    expect(view.getByText('Owner · uxe99po2s1p6x')).toBeTruthy();

    await view.unmount();
  });
});
