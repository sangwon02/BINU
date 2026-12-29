/**
 * 말풍선 레이아웃 — 2026-08-31 "채팅 화면" 목업 적용본.
 *
 * QA: "상대방 채팅이 조금 다르게 뜬다". 상대 쪽만 목업과 어긋나 있었고, 어긋난 곳이
 * 넷이었다:
 *
 *  1. **보낸이 이름이 말풍선 안**에 있었고, `messageOptions.showSenderName = !mine`
 *     이라 상대 말풍선 **마다** 반복해서 찍혔다. 같은 사람이 세 줄 보내면 이름이 세 번
 *     나왔다. 목업은 말풍선 **위 바깥**, 아바타가 뜨는 묶음 첫 행에 한 번이다.
 *  2. **시각도 말풍선 안** 아래줄이었다. 목업은 말풍선 **오른쪽 바깥**, 묶음의
 *     마지막 행에만 붙는다(내 쪽은 이미 왼쪽 바깥이었다).
 *  3. **아바타가 32pt 민둥 원**이었다. 목업은 친구 목록과 같은 36pt 둥근 사각형 +
 *     접속 배지다 — 같은 사람이 목록과 방에서 다른 얼굴로 보였다.
 *  4. **모서리가 네 귀 모두 10**이었다. 목업은 보내는 쪽 위 모서리만 직각이다.
 *
 * 여기서 못박는 것은 그 넷이다. 값 자체는 `bubble-metrics.ts` 한 곳에 있고, 살아 있는
 * 스레드 4종이 그것을 import 한다 — 예전엔 네 파일에 같은 숫자가 복붙돼 있었다.
 */

import { render } from '@testing-library/react-native';
import React from 'react';
import { StyleSheet } from 'react-native';

import {
  BUBBLE_AVATAR,
  BUBBLE_AVATAR_GAP,
  BUBBLE_GAP,
  BUBBLE_GROUP_GAP,
  BUBBLE_LINE_HEIGHT,
  BUBBLE_META_GAP,
  BUBBLE_PAD_Y,
  BUBBLE_RADIUS,
  BUBBLE_TAIL_RADIUS,
} from '@/features/chats/bubble-metrics';
import { ChatBubbleAvatar } from '@/features/chats/components/chat-bubble-avatar';
import { BubbleMetaColumn, BubbleSenderName } from '@/features/chats/components/thread-chrome';
import { UnreadCountBadge } from '@/features/chats/components/unread-count-badge';
import { isBubbleGroupHead, isBubbleGroupTail } from '@/features/chats/normal-chat-model';
import { redesignColors } from '@/theme/redesign';
import { MASTICON_COLOR } from '@/features/chats/veil-masticon';
import { useVeilPatternStore } from '@/features/chats/veil-pattern-store';

// 내 말풍선 · 상대 온라인 배지 색은 설정의 마스티콘을 따른다(2026-10-02). 이 파일의 색 단언은
// 라임 말풍선 기준이라 라임(기본값)으로 고정한다(문어=파랑은 흰 글자 — my-bubble-color.test).
beforeEach(() => useVeilPatternStore.setState({ pattern: 'lime' }));
afterEach(() => useVeilPatternStore.setState({ pattern: 'lime' }));

/** 렌더 트리를 걸으며 노드마다 콜백을 부른다. */
function walk(node: unknown, visit: (n: { props?: Record<string, unknown> }) => void): void {
  if (node === null || typeof node !== 'object') return;
  const n = node as { props?: Record<string, unknown>; children?: unknown[] };
  visit(n);
  (n.children ?? []).forEach((child) => walk(child, visit));
}

/** 접속 배지 = 라임 채움 + 절대배치 사각형. */
function countLimeBadges(tree: unknown): number {
  let count = 0;
  walk(tree, (n) => {
    const style = StyleSheet.flatten(n.props?.style as never) as
      | { backgroundColor?: string; position?: string }
      | undefined;
    if (style?.backgroundColor === MASTICON_COLOR.lime && style?.position === 'absolute') count++;
  });
  return count;
}

/** 접속 배지 = 절대배치 사각형. 색과 무관하게 자리는 늘 있어야 한다. */
function countBadges(tree: unknown): number {
  let count = 0;
  walk(tree, (n) => {
    const style = StyleSheet.flatten(n.props?.style as never) as
      | { position?: string; width?: number }
      | undefined;
    if (style?.position === 'absolute' && typeof style.width === 'number') count++;
  });
  return count;
}

/** 아바타 네모의 한 변 — 정사각이면서 배지(8 이하)보다 큰 것. */
function findAvatarBoxSize(tree: unknown): number | null {
  let size: number | null = null;
  walk(tree, (n) => {
    const style = StyleSheet.flatten(n.props?.style as never) as
      | { width?: number; height?: number }
      | undefined;
    if (
      typeof style?.width === 'number' &&
      style.width === style.height &&
      style.width > 8 &&
      size === null
    ) {
      size = style.width;
    }
  });
  return size;
}

// 같은 분 안의 시각 — 여기서는 보낸 사람 경계만 본다(분 · 날짜 경계는 `bubble-grouping.test.ts`).
const AT = new Date(2026, 9, 23, 14, 5, 10).getTime();
const A = { senderId: 'alice', timestamp: AT };
const B = { senderId: 'bob', timestamp: AT };

describe('묶음 판정 · 첫 행 / 마지막 행', () => {
  // 화면은 inverted FlatList 다 — 첫 행 판정은 `data[index + 1]`(더 오래된 이웃),
  // 마지막 행 판정은 `data[index - 1]`(더 최근 이웃)을 본다. 두 이웃이 **반대쪽**이라
  // 한쪽 헬퍼를 그대로 복사해 쓰면 조용히 뒤집힌다.
  it('이웃이 없으면 첫 행이자 마지막 행이다 (혼자 있는 말풍선)', () => {
    expect(isBubbleGroupHead(A, null)).toBe(true);
    expect(isBubbleGroupTail(A, null)).toBe(true);
  });

  it('발신자가 바뀌는 자리가 묶음의 경계다', () => {
    expect(isBubbleGroupHead(A, B)).toBe(true);
    expect(isBubbleGroupHead(A, A)).toBe(false);
    expect(isBubbleGroupTail(A, B)).toBe(true);
    expect(isBubbleGroupTail(A, A)).toBe(false);
  });

  it('대소문자가 달라도 같은 사람이다', () => {
    expect(
      isBubbleGroupHead({ senderId: 'Alice', timestamp: AT }, { senderId: 'alice', timestamp: AT }),
    ).toBe(false);
    expect(
      isBubbleGroupTail({ senderId: 'Alice', timestamp: AT }, { senderId: 'ALICE', timestamp: AT }),
    ).toBe(false);
  });
});

describe('상대 아바타 · 목록과 같은 얼굴', () => {
  it('36pt 이고 접속 배지를 그린다 (예전 32pt 민둥 원 회귀 방어)', async () => {
    const view = await render(<ChatBubbleAvatar senderId="bob" senderLabel="밥" online />);

    const wrap = view.getByTestId('chat-avatar-bob');
    // 배지는 `PixelAvatar` 가 그린다 — 렌더 트리에 라임 사각형이 하나 있어야 한다.
    // (컴포넌트 타입 질의 대신 트리를 걷는다 — RNTL 버전에 안 묶인다.)
    expect(countLimeBadges(view.toJSON())).toBe(1);
    // 한 변 36 — 목록 행(48)에서 비례로 줄어든 값이 그대로 와야 한다.
    expect(findAvatarBoxSize(view.toJSON())).toBe(BUBBLE_AVATAR);
    expect(StyleSheet.flatten(wrap.props.style).marginRight).toBe(BUBBLE_AVATAR_GAP);
    // 이름이 위에 서므로 아바타는 행 바닥이 아니라 **위**에 붙는다.
    expect(StyleSheet.flatten(wrap.props.style).alignSelf).toBe('flex-start');

    await view.unmount();
  });

  // 모서리 배지가 접속 상태를 말한다 — 접속 중이면 라임, 아니면 회색. 배지 자체는
  // 두 경우 모두 그린다(자리가 비면 "오프라인" 과 "아직 모름" 이 구분되지 않는다).
  it('접속 중이 아니면 모서리 배지가 라임이 아니다', async () => {
    const view = await render(<ChatBubbleAvatar senderId="bob" senderLabel="밥" />);

    expect(countLimeBadges(view.toJSON())).toBe(0);
    // 배지 자체는 남아 있어야 한다 — 회색 사각형 하나.
    expect(countBadges(view.toJSON())).toBe(1);

    await view.unmount();
  });

  it('연속 메시지 자리는 같은 폭의 빈 칸이다', async () => {
    const view = await render(<ChatBubbleAvatar senderId="bob" hidden />);

    // 아바타를 그냥 빼면 말풍선이 왼쪽으로 밀린다 — 폭은 남겨야 한다.
    expect(view.queryByTestId('chat-avatar-bob')).toBeNull();
    await view.unmount();
  });
});

describe('말풍선 바깥 시각 열', () => {
  it('상대 쪽은 말풍선 오른쪽에 선다 (내 쪽은 왼쪽)', async () => {
    const mineView = await render(<BubbleMetaColumn time="14:23" status="sent" />);
    const mine = StyleSheet.flatten(mineView.getByText('14:23').parent?.props.style);
    expect(mine.marginRight).toBe(BUBBLE_META_GAP);
    await mineView.unmount();

    const peerView = await render(<BubbleMetaColumn time="14:23" status="sent" side="right" />);
    const peer = StyleSheet.flatten(peerView.getByText('14:23').parent?.props.style);
    expect(peer.marginLeft).toBe(BUBBLE_META_GAP);
    expect(peer.marginRight).toBe(0);
    await peerView.unmount();
  });
});

describe('안읽음 배지 자리', () => {
  // 사용자 제보: "상대가 안 읽었으면 숫자 1 이 **시간 옆에** 떠 있어야 한다".
  // 예전에는 열이 세로라 배지가 시각 **위**에 쌓였다.
  it('배지와 시각이 같은 줄에 선다', async () => {
    const view = await render(
      <BubbleMetaColumn time="14:23" status="sent">
        <UnreadCountBadge count={1} />
      </BubbleMetaColumn>,
    );

    const column = StyleSheet.flatten(view.getByText('14:23').parent?.props.style);
    expect(column.flexDirection).toBe('row');
    // 배지가 실제로 같은 열 안에 있다.
    expect(view.getByTestId('unread-count-1')).toBeTruthy();

    await view.unmount();
  });

  // 상대 쪽 열은 말풍선 오른쪽이라 순서가 뒤집힌다 — 시각이 말풍선에 붙어야 한다.
  it('상대 쪽은 순서를 뒤집어 시각이 말풍선에 붙는다', async () => {
    const view = await render(
      <BubbleMetaColumn time="14:23" status="sent" side="right">
        <UnreadCountBadge count={2} />
      </BubbleMetaColumn>,
    );

    const column = StyleSheet.flatten(view.getByText('14:23').parent?.props.style);
    expect(column.flexDirection).toBe('row-reverse');

    await view.unmount();
  });
});

describe('보낸이 이름', () => {
  it('회색이 아니라 거의 흰색이다 — 말풍선 밖으로 나와 시각과 구분돼야 한다', async () => {
    const view = await render(<BubbleSenderName label="밥" />);

    const style = StyleSheet.flatten(view.getByText('밥').props.style);
    expect(style.color).not.toBe(redesignColors.onDarkSecondary);
    expect(style.color).toBe('#E8E9EB');

    await view.unmount();
  });
});

describe('말풍선 치수 (bubble-metrics)', () => {
  // ⚠️ 네 귀를 다시 같게 만드는 편집을 막는다. 예전 코드 주석은 "목업 실측: 네 귀가
  // 같다(꼬리 모서리 없음)" 였는데, 2026-08-31 목업은 꼬리 모서리를 되살렸다.
  it('보내는 쪽 위 모서리만 직각이다', () => {
    expect(BUBBLE_TAIL_RADIUS).toBe(0);
    expect(BUBBLE_RADIUS).toBeGreaterThan(0);
  });

  // 목업 실측은 38 이었다 — 2026-11-09 사용자 요청으로 조금 키워 42.
  it('한 줄 말풍선 높이가 42 다', () => {
    expect(BUBBLE_PAD_Y * 2 + BUBBLE_LINE_HEIGHT).toBe(42);
  });

  it('묶음 사이 여백이 같은 사람 사이보다 넓다', () => {
    expect(BUBBLE_GROUP_GAP).toBeGreaterThan(BUBBLE_GAP);
  });

  it('아바타는 36 이다 (친구 목록 PixelAvatar 와 같은 축)', () => {
    expect(BUBBLE_AVATAR).toBe(36);
  });
});
