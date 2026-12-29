/**
 * 채팅 목록 · 2026-08 리디자인 회귀 방어.
 *
 * 이 화면은 캡처 산출물의 첫 화면인데, 스플래시·온보딩·웰컴이 리디자인 라임
 * (#D8F859)으로 넘어간 뒤에도 혼자 레거시 라임(#D6FE51)과 이모지 표식을 쓰고
 * 있었다. 여기서 지키려는 것은 두 가지다.
 *
 *  1. **표식이 이모지가 아닐 것** — 🔒📌🔑 는 OS 이모지 폰트를 타서 기기마다
 *     모양·색이 다르고, 스크린리더가 이모지 이름을 그대로 읽는다. 눈으로만 보는
 *     회귀라 타입체크로는 절대 안 잡힌다.
 *  2. **라임이 한 종류일 것** — 레거시 팔레트를 다시 끌어다 쓰면 같은 화면 안에
 *     두 라임이 섞인다. 색 값을 직접 비교해서 막는다.
 *
 * ⚠️ RNTL v14 에서 `render` 는 async 다. `await` 하지 않으면 act 스코프가 겹쳐
 * 다음 render 가 빈 트리를 돌려준다.
 */

import { render } from '@testing-library/react-native';
import React from 'react';
import { processColor, StyleSheet } from 'react-native';

import { UI_ICON_PATHS, type UiIconName } from '@/components/icons/ui-icons';
import { chatRowKey, type ChatRow } from '@/features/chats/chats-model';
import { CHATS_FILTER } from '@/features/chats/chats-selectors';
import { ChatsHomeView } from '@/features/chats/components/chats-home-view';
import { useLanguageStore } from '@/features/i18n/language-store';
import { useUnreadStore } from '@/features/notifications/unread-store';
import { redesignColors } from '@/theme/redesign';

/** 레거시 팔레트 라임. 리디자인 화면에 이 값이 나타나면 두 라임이 섞인 것이다. */
const LEGACY_LIME = '#D6FE51';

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
  // rowKey 는 실제 파이프라인(toConversationRow)과 같은 파생 함수로 채운다.
  return { ...base, rowKey: over.rowKey ?? chatRowKey(base) };
}

function renderView(props: Partial<React.ComponentProps<typeof ChatsHomeView>> = {}) {
  return render(
    <ChatsHomeView
      moduleBonded={false}
      rows={[row()]}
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
}

beforeEach(() => {
  useUnreadStore.setState({ counts: {} });
});

/** testID 노드 아래의 SVG `fill` 값을 모은다 — 속이 찬 아이콘의 색 검사용. */
function fillsUnder(node: unknown, testID: string, inside = false, out: unknown[] = []): unknown[] {
  if (Array.isArray(node)) {
    node.forEach((child) => fillsUnder(child, testID, inside, out));
    return out;
  }
  if (!node || typeof node !== 'object') return out;
  const typed = node as { props?: Record<string, unknown>; children?: unknown };
  const here = inside || typed.props?.testID === testID;
  if (here && typed.props?.fill !== undefined && typed.props.fill !== 'none') {
    out.push(typed.props.fill);
  }
  fillsUnder(typed.children, testID, here, out);
  return out;
}

describe('채팅 목록 · 리디자인', () => {
  it('비밀방 표식은 이모지가 아니라 자물쇠 아이콘이고, 라임으로 눈에 띈다', async () => {
    const view = await renderView({ rows: [row({ isSecret: true })] });

    const flag = view.getByTestId('row-secret-r_1');
    // 아이콘만 있으면 스크린리더가 아무것도 못 읽는다 — 감싼 View 가 뜻을 든다.
    expect(flag.props.accessibilityLabel).toBe('Secret chat');
    expect(view.queryByTestId('ui-icon-lock')).not.toBeNull();
    // 제목에 이모지를 다시 붙이면 여기서 잡힌다.
    expect(view.queryByText('🔒 test3')).toBeNull();
    expect(view.getByText('test3')).toBeTruthy();

    await view.unmount();
  });

  it('고정·잠금 표식도 아이콘이고, 비밀방만 색으로 튄다', async () => {
    const view = await renderView({
      rows: [row({ isSecret: true })],
      // 고정은 rowKey 축(`secret:r_1`), 잠금은 방 게이트와 같은 bare id 축(`r_1`).
      pinnedIds: { 'secret:r_1': 0 },
      lockedIds: { r_1: true },
    });

    expect(view.getByTestId('row-pinned-r_1').props.accessibilityLabel).toBe('Pinned chat');
    expect(view.getByTestId('row-locked-r_1').props.accessibilityLabel).toBe(
      'Password-protected chat',
    );
    // 세 표식이 다 라임이면 아무것도 강조가 안 된다 — 비밀방만 라임이다.
    const tree = view.toJSON();
    expect(strokeOf(tree, 'lock')).toEqual(expectedStroke(redesignColors.lime));
    // 고정=pin(선). 비밀번호(PIN) 잠금은 2026-09-29 목업부터 **속이 찬 회색 자물쇠**
    // (예전엔 key) — 비밀방의 선 자물쇠(라임)와 모양으로도 갈린다.
    // 고정은 2026-09-29 목업부터 이름 뒤의 **속이 찬** 회색 압정(lucide pin).
    expect(fillsUnder(tree, 'row-pinned-r_1')).toContainEqual({
      type: 0,
      payload: parseInt(`FF${redesignColors.onDarkMuted.slice(1)}`, 16),
    });
    // react-native-svg 는 색을 {type:0, payload: 0xAARRGGBB} 로 바꿔 둔다.
    expect(fillsUnder(tree, 'row-locked-r_1')).toContainEqual({
      type: 0,
      payload: parseInt(`FF${redesignColors.onDarkMuted.slice(1)}`, 16),
    });

    await view.unmount();
  });

  it('안읽음 배지는 라임 바탕 + 어두운 글씨 (레거시 라임이 아니다)', async () => {
    const view = await renderView({ rows: [row({ unreadCount: 3 })] });

    const badgeText = view.getByText('3');
    expect(StyleSheet.flatten(badgeText.props.style).color).toBe(redesignColors.onLimeHeadline);

    const badge = badgeText.parent;
    const badgeBg = StyleSheet.flatten(badge?.props.style).backgroundColor;
    expect(badgeBg).toBe(redesignColors.lime);
    expect(badgeBg).not.toBe(LEGACY_LIME);

    await view.unmount();
  });

  // 2026-08 목업: 탭은 알약이 아니라 **라벨 + 밑줄**이다. 선택 표시가 밑줄이라
  // 비활성 탭에도 같은 자리(투명)를 남겨 둬야 탭을 바꿀 때 줄 높이가 안 흔들린다.
  // 2026-10-18: 밑줄은 탭마다 켜지지 않고 라임 막대 하나가 선택된 탭으로 미끄러진다.
  // 탭마다 남은 투명 밑줄은 자리 지킴이라 막대와 높이가 같아야 한다.
  it('라임 밑줄은 막대 하나이고, 탭마다 같은 높이의 투명 자리가 있다', async () => {
    const view = await renderView({ filter: CHATS_FILTER.all });

    const bar = StyleSheet.flatten(view.getByTestId('filter-indicator').props.style);
    const slotAll = StyleSheet.flatten(view.getByTestId('filter-underline-all').props.style);
    const slotNormal = StyleSheet.flatten(view.getByTestId('filter-underline-normal').props.style);
    expect(bar.backgroundColor).toBe(redesignColors.lime);
    expect(slotAll.backgroundColor).toBe('transparent');
    expect(slotNormal.backgroundColor).toBe('transparent');
    expect(bar.height).toBe(slotAll.height);

    // 예전의 라임 알약(칩 배경)이 돌아오면 여기서 잡힌다.
    const tab = StyleSheet.flatten(view.getByTestId('filter-all').props.style);
    expect(tab.backgroundColor).toBeUndefined();

    await view.unmount();
  });

  it('탭 라벨 옆 배지는 그 탭의 안읽음 합이고, 0 이면 아예 안 그린다 · All 탭에는 없다', async () => {
    const view = await renderView({
      unreadByFilter: { all: 120, normal: 120, secret: 0 },
    });

    // 100 이상은 목업 문구대로 `99+`.
    expect(view.getByTestId('filter-badge-normal')).toBeTruthy();
    expect(view.getAllByText('99+').length).toBeGreaterThan(0);
    // All 탭은 안읽음이 있어도 숫자를 달지 않는다.
    expect(view.queryByTestId('filter-badge-all')).toBeNull();
    expect(view.queryByTestId('filter-badge-secret')).toBeNull();

    await view.unmount();
  });

  it('배경은 검정이고 레거시 회색 배경으로 돌아가지 않는다', async () => {
    const view = await renderView();

    const conversation = view.getByTestId('conversation-r_1');
    expect(conversation).toBeTruthy();
    const root = StyleSheet.flatten(view.getByTestId('conversation-r_1').props.style);
    // 행 자체는 배경을 칠하지 않는다 — 검정 루트가 그대로 비쳐야 한다.
    expect(root.backgroundColor).toBeUndefined();

    await view.unmount();
  });

  // 헤더는 목업에서 내 아바타+닉네임이 아니라 `Chat` 워드마크 + 아이콘 넷이 됐다.
  it('헤더는 Chat 워드마크와 네 개의 아이콘 자리를 가진다', async () => {
    const view = await renderView({ moduleBonded: true });

    expect(view.getByText('Chat')).toBeTruthy();
    expect(view.getByTestId('chats-module-shield').props.accessibilityLabel).toBe(
      'Module connected',
    );
    expect(view.getByTestId('chats-search')).toBeTruthy();
    expect(view.getByTestId('chats-menu')).toBeTruthy();
    expect(view.getByTestId('chats-settings')).toBeTruthy();

    await view.unmount();
  });

  it('한국어 모드에서는 헤더 라벨이 예전 한국어 그대로다', async () => {
    useLanguageStore.setState({ language: 'ko' });
    try {
      const view = await renderView({ moduleBonded: true });
      expect(view.getByTestId('chats-module-shield').props.accessibilityLabel).toBe('모듈 연결됨');
      expect(view.getByTestId('chats-search').props.accessibilityLabel).toBe('검색');
      expect(view.getByTestId('chats-menu').props.accessibilityLabel).toBe('새 대화');
      expect(view.getByTestId('chats-settings').props.accessibilityLabel).toBe('설정');
      await view.unmount();
    } finally {
      useLanguageStore.setState({ language: 'en' });
    }
  });

  // 2026-08-23 지시: 방패는 **연결됐을 때만** 뜬다. 회색으로 자리를 지켜 두면
  // "모듈이 있다" 로 잘못 읽히고, 이 방패가 예전 라임 [비밀채팅] 카드를 대신하는
  // 표식이라 꺼져 있을 때는 아무것도 말하지 않는 편이 맞다.
  it('모듈이 안 붙어 있으면 헤더 방패가 아예 안 그려진다', async () => {
    const view = await renderView({ moduleBonded: false });

    expect(view.queryByTestId('chats-module-shield')).toBeNull();
    // 행에 붙는 상대 모듈 방패까지 같이 사라지면 안 되므로 헤더만 본다.
    expect(view.getByTestId('chats-search')).toBeTruthy();

    await view.unmount();
  });

  // 목록 위 라임 [비밀채팅] 카드는 헤더 방패로 대체돼 사라졌다 (2026-08-23).
  // Secret 탭이 같은 목록으로 가는 길을 계속 들고 있다.
  it('라임 [비밀채팅] 진입 카드는 더 이상 없다', async () => {
    const bonded = await renderView({ moduleBonded: true });

    expect(bonded.queryByTestId('secret-entry')).toBeNull();
    expect(bonded.queryByText('비밀채팅')).toBeNull();
    expect(bonded.getByTestId('chats-module-shield')).toBeTruthy();
    expect(strokeOf(bonded.toJSON(), 'shield')).toEqual(expectedStroke(redesignColors.lime));

    await bonded.unmount();
  });

  // 방장 표식 — 내 방은 제목 옆 라임 "(ME)"(목업), 상대 방은 아래 줄 알약.
  it('내가 만든 방은 제목 옆 (ME) 로 표시되고 스크린리더는 뜻을 읽는다', async () => {
    const view = await renderView({
      rows: [row({ isSecret: true, ownerUsername: 'test1', isOwnedByMe: true })],
    });

    const mine = view.getByTestId('owner-me-r_1');
    expect(mine.props.accessibilityLabel).toBe('Created by me');
    expect(StyleSheet.flatten(mine.props.style).color).toBe(redesignColors.lime);
    // 내 방에는 아래 줄 알약을 겹쳐 그리지 않는다.
    expect(view.queryByTestId('owner-badge-r_1')).toBeNull();

    await view.unmount();
  });
});

/**
 * 호스트 트리에서 특정 아이콘의 stroke 색을 꺼낸다.
 *
 * RNTL v14 는 합성 트리를 조회할 수 없어서 `<UiIcon>` 을 타입으로 못 찾는다. 대신
 * 아이콘의 경로 문자열(`UI_ICON_PATHS`)로 RNSVGPath 노드를 특정한다. 색은 네이티브로
 * 넘어가며 `{type:0,payload:ARGB정수}` 로 처리되므로 `processColor` 를 거쳐 비교한다.
 */
function strokeOf(tree: unknown, name: UiIconName): unknown {
  const d = UI_ICON_PATHS[name][0];
  const found = collectHostNodes(tree, 'RNSVGPath').find((n) => n.props?.d === d);
  return found?.props?.stroke;
}

function expectedStroke(color: string): { type: number; payload: unknown } {
  return { type: 0, payload: processColor(color) };
}

interface JsonNode {
  type?: string;
  props?: Record<string, unknown>;
  children?: unknown;
}

function collectHostNodes(node: unknown, type: string, out: JsonNode[] = []): JsonNode[] {
  if (Array.isArray(node)) {
    node.forEach((child) => collectHostNodes(child, type, out));
    return out;
  }
  if (!node || typeof node !== 'object') return out;
  const typed = node as JsonNode;
  if (typed.type === type) out.push(typed);
  collectHostNodes(typed.children, type, out);
  return out;
}
