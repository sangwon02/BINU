/**
 * 채팅 미리보기 시트 · 2026-08 목업(채팅 프레스 인터랙션) 계약.
 *
 * 여기서 지키는 것은 **눈으로만 보이는 것들**이라 타입체크로는 절대 안 잡힌다:
 *  - 리디자인 라임(#D8F859) — 이 시트는 리디자인된 홈 목록 위에 겹쳐 뜬다. 레거시
 *    `palette.binuLime`(#D6FE51)이 돌아오면 한 화면에 두 라임이 동시에 보인다.
 *  - 스펙의 수치·구성: 최대 높이 600 · 상단 고정 프로필 카드 · 최신 메시지가 아래 ·
 *    액션은 Pin / Open This Chat **둘뿐**.
 *
 * ⚠️ RNTL v14 에서 `render` 는 async 다. `await` 하지 않으면 act 스코프가 겹쳐
 * 다음 render 가 빈 트리를 돌려준다.
 */

import { MASTICON_COLOR } from '@/features/chats/veil-masticon';
import { render, within } from '@testing-library/react-native';
import React from 'react';
import { StyleSheet } from 'react-native';

import { chatRowKey, type ChatRow } from '@/features/chats/chats-model';
import {
  ChatPreviewSheet,
  groupPreviewMessages,
  PREVIEW_HIDDEN_REASON,
  PREVIEW_NOTICE,
  type PreviewMessage,
  type PreviewState,
} from '@/features/chats/components/chat-preview-sheet';
import { redesignColors } from '@/theme/redesign';

/** 레거시 팔레트 라임. 리디자인 홈 위에 뜨는 시트에 이 값이 나타나면 두 라임이 섞인 것이다. */
const LEGACY_LIME = '#D6FE51';
/** 스펙 실측 — "채팅 미리보기 영역 적용된 바텀시트 최대 높이 600px". */
const SPEC_MAX_HEIGHT = 600;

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

const READY: PreviewState = {
  kind: 'ready',
  messages: [
    {
      messageId: 'm1',
      senderId: 'me',
      bodyText: '내가 보낸 메시지',
      timeLabel: '오후 5:20',
      mine: true,
    },
    {
      messageId: 'm2',
      senderId: 'peer',
      bodyText: '상대가 보낸 메시지',
      timeLabel: '오후 5:21',
      mine: false,
    },
  ],
};

function renderSheet(state: PreviewState = READY, over: { pinned?: boolean } = {}) {
  return render(
    <ChatPreviewSheet
      row={row()}
      state={state}
      pinned={over.pinned ?? false}
      peer={{ name: '테스트A', handle: 'test_a', status: '상태메시지', online: true }}
      resolveSenderName={(id) => (id === 'peer' ? '테스트A' : id)}
      onClose={() => {}}
      onOpen={() => {}}
      onTogglePin={() => {}}
    />,
  );
}

describe('채팅 미리보기 시트 · 리디자인', () => {
  it('내 말풍선은 대화방과 같은 색이다 — 설정의 마스티콘 색 (레거시 라임이 아니다)', async () => {
    const view = await renderSheet();

    const mineText = view.getByText('내가 보낸 메시지');
    const bubbleBg = StyleSheet.flatten(mineText.parent?.props.style).backgroundColor;
    expect(bubbleBg).toBe(MASTICON_COLOR.lime);
    expect(bubbleBg).not.toBe(LEGACY_LIME);
    expect(StyleSheet.flatten(mineText.props.style).color).toBe(redesignColors.onLimeHeadline);

    await view.unmount();
  });

  it('Open This Chat 도 리디자인 라임 바탕 + 어두운 글씨다', async () => {
    const view = await renderSheet();

    const open = StyleSheet.flatten(view.getByTestId('chat-preview-open').props.style);
    expect(open.backgroundColor).toBe(redesignColors.lime);
    expect(open.backgroundColor).not.toBe(LEGACY_LIME);
    expect(StyleSheet.flatten(view.getByText('Open This Chat').props.style).color).toBe(
      redesignColors.onLimeHeadline,
    );

    await view.unmount();
  });

  it('시트 바탕은 리디자인 서피스 토큰이고 하드코딩 색으로 돌아가지 않는다', async () => {
    const view = await renderSheet();

    // 2026-09-29 공용 껍데기(`BottomSheetModal`)로 옮기면서 바탕은 시트 자체가 든다 — 드래그로
    // 움직이는 층에 있어야 끌 때 바탕도 함께 내려간다.
    const sheet = StyleSheet.flatten(view.getByTestId('chat-preview-sheet').props.style);
    expect(sheet.backgroundColor).toBe(redesignColors.surface);
    // 예전 하드코딩(#161616)이 돌아오면 여기서 잡힌다.
    expect(sheet.backgroundColor).not.toBe('#161616');
    expect(sheet.flexShrink).toBe(1);

    await view.unmount();
  });

  it('시트 최대 높이는 스펙의 600 이다 — 넘치면 메시지 영역이 줄어든다', async () => {
    const view = await renderSheet();

    // 최대 높이는 껍데기의 시트 래퍼가 든다(퍼센트 · 고정값 모두 래퍼에 있어야 풀린다) —
    // 시트에서 위로 올라가며 maxHeight 를 가진 첫 조상을 찾는다.
    let node = view.getByTestId('chat-preview-sheet').parent;
    let maxHeight: unknown;
    while (node && maxHeight === undefined) {
      maxHeight = (StyleSheet.flatten(node.props.style) as { maxHeight?: unknown } | undefined)
        ?.maxHeight;
      node = node.parent;
    }
    expect(maxHeight).toBe(SPEC_MAX_HEIGHT);
    // 헤더·액션이 아니라 **메시지 영역만** 양보해야 상단 카드가 고정으로 남는다.
    const body = StyleSheet.flatten(view.getByTestId('chat-preview-body').props.style);
    expect(body.flexShrink).toBe(1);

    await view.unmount();
  });

  it('상단에 상대 프로필 카드가 고정으로 뜬다', async () => {
    const view = await renderSheet();

    // 이름은 카드 **안에서** 찾는다 — 같은 이름이 상대 메시지 묶음 라벨로도 나온다.
    const card = within(view.getByTestId('chat-preview-peer'));
    expect(card.getByText('테스트A')).toBeTruthy();
    expect(card.getByText('@test_a')).toBeTruthy();
    expect(card.getByText('상태메시지')).toBeTruthy();

    await view.unmount();
  });

  it('액션은 Pin / Open This Chat 둘뿐이다 — [나가기] 는 목록 스와이프로 옮겼다', async () => {
    const view = await renderSheet();

    expect(view.getByTestId('chat-preview-pin')).toBeTruthy();
    expect(view.getByTestId('chat-preview-open')).toBeTruthy();
    expect(view.queryByText('나가기')).toBeNull();

    await view.unmount();
  });

  it('고정된 방에서는 Pin 이 Unpin 으로 바뀐다', async () => {
    const view = await renderSheet(READY, { pinned: true });

    expect(view.getByText('Unpin')).toBeTruthy();
    expect(view.queryByText('Pin')).toBeNull();

    await view.unmount();
  });

  it('드래그 핸들이 있다 — 아래로 스와이프해 닫는 자리다', async () => {
    const view = await renderSheet();

    expect(view.getByTestId('chat-preview-handle')).toBeTruthy();

    await view.unmount();
  });

  it('가려진 방은 본문 대신 이유를 말한다', async () => {
    const view = await renderSheet({
      kind: 'hidden',
      reason: PREVIEW_HIDDEN_REASON.secret,
    });

    expect(view.getByTestId('chat-preview-hidden')).toBeTruthy();
    expect(view.queryByText('내가 보낸 메시지')).toBeNull();

    await view.unmount();
  });
});

/**
 * 목업 Edge Case 다섯 가지. 다섯이 **같은 틀**(아이콘 → 제목 → 한 줄 설명)을 쓰고,
 * 그중 비밀방만 라임이다 — 이 시트에서 라임은 "이 방은 비밀방" 이라는 뜻이다.
 */
describe('채팅 미리보기 시트 · Edge Case', () => {
  it('로딩은 도는 스피너 + 목업 문구다 (정지된 그림은 멈춘 것으로 읽힌다)', async () => {
    const view = await renderSheet({ kind: 'loading' });

    expect(view.getByTestId('chat-preview-spinner')).toBeTruthy();
    expect(view.getByText(PREVIEW_NOTICE.loading.title)).toBeTruthy();
    expect(view.getByText(PREVIEW_NOTICE.loading.body)).toBeTruthy();

    await view.unmount();
  });

  it('읽기 실패는 "대화 없음" 과 다른 화면이다 — 다시 시도할 이유를 준다', async () => {
    const view = await renderSheet({ kind: 'error' });

    expect(view.getByTestId('chat-preview-error')).toBeTruthy();
    expect(view.getByText(PREVIEW_NOTICE.error.title)).toBeTruthy();
    // 회귀 방어: 예전엔 실패를 empty 로 접어 "아직 대화가 없어요" 라고 말했다.
    expect(view.queryByText(PREVIEW_NOTICE.empty.title)).toBeNull();

    await view.unmount();
  });

  it('대화가 없으면 빈 상태 문구', async () => {
    const view = await renderSheet({ kind: 'empty' });

    expect(view.getByTestId('chat-preview-empty')).toBeTruthy();
    expect(view.getByText(PREVIEW_NOTICE.empty.title)).toBeTruthy();

    await view.unmount();
  });

  it('비밀번호가 걸린 방은 자물쇠 + 여는 방법을 말한다', async () => {
    const view = await renderSheet({
      kind: 'hidden',
      reason: PREVIEW_HIDDEN_REASON.locked,
    });

    expect(view.getByText(PREVIEW_NOTICE.locked.title)).toBeTruthy();
    expect(view.getByText(PREVIEW_NOTICE.locked.body)).toBeTruthy();

    await view.unmount();
  });

  it('비밀방만 라임이다 — 나머지 넷은 무채색 안내다', async () => {
    const secret = await renderSheet({
      kind: 'hidden',
      reason: PREVIEW_HIDDEN_REASON.secret,
    });
    const secretTitle = StyleSheet.flatten(
      secret.getByText(PREVIEW_NOTICE.secret.title).props.style,
    );
    expect(secretTitle.color).toBe(redesignColors.onDarkAccent);
    await secret.unmount();

    const empty = await renderSheet({ kind: 'empty' });
    const emptyTitle = StyleSheet.flatten(empty.getByText(PREVIEW_NOTICE.empty.title).props.style);
    expect(emptyTitle.color).not.toBe(redesignColors.onDarkAccent);
    await empty.unmount();
  });
});

describe('groupPreviewMessages — 연속 발신 묶기', () => {
  const msg = (over: Partial<PreviewMessage> & { messageId: string }): PreviewMessage => ({
    senderId: 'peer',
    bodyText: 'b',
    timeLabel: '오후 5:20',
    mine: false,
    ...over,
  });

  it('같은 사람이 연달아 보낸 것은 한 덩어리다', () => {
    const groups = groupPreviewMessages([
      msg({ messageId: 'a', senderId: 'me', mine: true }),
      msg({ messageId: 'b', senderId: 'me', mine: true }),
      msg({ messageId: 'c' }),
    ]);

    expect(groups.map((g) => g.messages.map((m) => m.messageId))).toEqual([['a', 'b'], ['c']]);
    expect(groups.map((g) => g.mine)).toEqual([true, false]);
  });

  it('보낸 사람이 바뀌면 덩어리도 나뉜다 — 그룹방에서 두 사람이 섞여 보이면 안 된다', () => {
    const groups = groupPreviewMessages([
      msg({ messageId: 'a', senderId: 'bob' }),
      msg({ messageId: 'b', senderId: 'carol' }),
    ]);

    expect(groups).toHaveLength(2);
    expect(groups.map((g) => g.senderId)).toEqual(['bob', 'carol']);
  });

  it('빈 목록은 빈 덩어리', () => {
    expect(groupPreviewMessages([])).toEqual([]);
  });
});
