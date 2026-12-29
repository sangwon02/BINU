/**
 * 하단 알약 탭 바 · 2026-08 리디자인 회귀 방어.
 *
 * 예전 아이콘은 이모지('💬' '👥') 였다. 안드로이드에서는 컬러 이모지가 그대로
 * 나와서 검정+라임 화면에 혼자 알록달록했고, 색을 못 바꾸니 활성/비활성 구분이
 * 오직 뒤에 깔린 검정 오버레이뿐이었다. 배지도 iOS 시스템 빨강(#FF3B30)이라 이
 * 화면에서 유일하게 팔레트 밖 색이었다.
 *
 * ⚠️ `PillTabBar` 는 `useFriendRequests`(TanStack Query)를 읽는다. 이 레포의 테스트
 * 스위트는 `QueryClientProvider` 를 일부러 안 씌우므로 mock 하지 않으면 렌더 단계에서
 * 죽는다 — 타입체크로는 안 잡힌다.
 */

import { render } from '@testing-library/react-native';
import React from 'react';
import { processColor, StyleSheet } from 'react-native';

import { PillTabBar } from '@/features/chats/components/pill-tab-bar';
import { useUnreadStore } from '@/features/notifications/unread-store';
import { redesignColors } from '@/theme/redesign';

const mockRequests: { current: { id: string }[] } = { current: [] };

// jest.mock 은 babel 플러그인이 import 위로 끌어올리므로, 위의 정적 import 보다
// 먼저 적용된다 — require 로 늦게 불러올 필요가 없다.
jest.mock('@/api/hooks/useFriends', () => ({
  useFriendRequests: () => ({ data: mockRequests.current }),
}));

const ROUTES = [
  { key: 'friends-1', name: 'friends' },
  { key: 'chats-1', name: 'chats' },
];

function renderBar(activeIndex: number) {
  return render(
    <PillTabBar
      state={{ index: activeIndex, routes: ROUTES }}
      navigation={{
        emit: () => ({ defaultPrevented: false }),
        navigate: () => {},
      }}
    />,
  );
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

beforeEach(() => {
  mockRequests.current = [];
  useUnreadStore.setState({ counts: {} });
});

describe('알약 탭 바 · 리디자인', () => {
  it('탭 아이콘은 이모지가 아니라 SVG 다', async () => {
    const view = await renderBar(1);

    expect(collectHostNodes(view.toJSON(), 'RNSVGPath').length).toBeGreaterThanOrEqual(2);
    expect(view.queryByText('💬')).toBeNull();
    expect(view.queryByText('👥')).toBeNull();

    await view.unmount();
  });

  it('활성 탭만 라임, 비활성은 무채색 — 색으로도 어디에 있는지 알 수 있다', async () => {
    const view = await renderBar(1); // chats 활성
    const strokes = collectHostNodes(view.toJSON(), 'RNSVGPath').map((n) => n.props?.stroke);

    expect(strokes).toContainEqual({ type: 0, payload: processColor(redesignColors.lime) });
    expect(strokes).toContainEqual({
      type: 0,
      payload: processColor(redesignColors.onDarkSecondary),
    });

    await view.unmount();
  });

  it('안읽음 배지는 라임 바탕 + 어두운 글씨 (목록 행 배지와 같은 규칙)', async () => {
    useUnreadStore.setState({ counts: { r_1: 4 } });
    const view = await renderBar(1);

    const badge = view.getByTestId('tab-badge-chats');
    expect(StyleSheet.flatten(badge.props.style).backgroundColor).toBe(redesignColors.lime);
    const label = view.getByText('4');
    expect(StyleSheet.flatten(label.props.style).color).toBe(redesignColors.onLimeHeadline);

    await view.unmount();
  });

  it('캘린더 탭(세 번째) — 라벨이 있고 배지가 없다', async () => {
    useUnreadStore.setState({ counts: { r_1: 4 } });
    mockRequests.current = [{ id: 'q1' }];
    const view = await render(
      <PillTabBar
        state={{ index: 2, routes: [...ROUTES, { key: 'calendar-1', name: 'calendar' }] }}
        navigation={{ emit: () => ({ defaultPrevented: false }), navigate: () => {} }}
      />,
    );

    expect(view.getByTestId('tab-calendar')).toBeTruthy();
    expect(view.getByLabelText('Calendar')).toBeTruthy();
    expect(view.queryByTestId('tab-badge-calendar')).toBeNull();
    expect(view.getByTestId('tab-badge-chats')).toBeTruthy();

    await view.unmount();
  });

  // 탭 셋에 좌우 24 그대로면 영어(390pt 아이폰 ~402) · 배지 · 큰 글씨에서 바가 화면 밖으로 나갔다.
  it('탭 셋 — 좌우를 14 로 줄이고, 넘치면 화면 안에서 라벨이 줄어든다', async () => {
    const view = await render(
      <PillTabBar
        state={{ index: 2, routes: [...ROUTES, { key: 'calendar-1', name: 'calendar' }] }}
        navigation={{ emit: () => ({ defaultPrevented: false }), navigate: () => {} }}
      />,
    );

    const bar = StyleSheet.flatten(view.getByTestId('tab-bar').props.style);
    expect(bar.maxWidth).toBe('100%');
    const tab = StyleSheet.flatten(view.getByTestId('tab-calendar').props.style);
    expect(tab).toMatchObject({ paddingHorizontal: 14, flexShrink: 1, minWidth: 0 });
    const label = view.getByText('Calendar');
    expect(StyleSheet.flatten(label.props.style).flexShrink).toBe(1);
    expect(label.props.numberOfLines).toBe(1);
    expect(label.props.maxFontSizeMultiplier).toBeLessThanOrEqual(1.3);

    await view.unmount();
  });

  it('탭 둘이면 Figma 좌우 24 그대로', async () => {
    const view = await renderBar(1);

    expect(StyleSheet.flatten(view.getByTestId('tab-chats').props.style).paddingHorizontal).toBe(
      24,
    );

    await view.unmount();
  });

  it('99 를 넘으면 99+ 로 줄여 알약 폭을 지킨다', async () => {
    useUnreadStore.setState({ counts: { r_1: 120 } });
    const view = await renderBar(1);

    expect(view.getByText('99+')).toBeTruthy();

    await view.unmount();
  });

  // 2026-11-03 Figma 3630:27086: 아이콘 옆에 라벨(Contact · Chat), 활성 라벨만 라임.
  it('탭마다 라벨이 있고, 활성 탭 라벨만 라임이다', async () => {
    const view = await renderBar(0); // friends(Contact) 활성

    expect(StyleSheet.flatten(view.getByText('Contact').props.style).color).toBe(
      redesignColors.lime,
    );
    expect(StyleSheet.flatten(view.getByText('Chat').props.style).color).not.toBe(
      redesignColors.lime,
    );

    await view.unmount();
  });
});
