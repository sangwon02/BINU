/**
 * 시스템 알림의 **자리**는 메시지 id 로 정해진다 — 시각으로 정하면 어긋난다.
 *
 * ⚠️ 회귀 방어 (2026-08-16 · 두 번 제보):
 * 1차 시도는 `ListHeaderComponent` 하나였다 → inverted 리스트라 header 는 항상 화면
 *    맨 아래에 고정돼, 나간 뒤 온 메시지가 알림 **위로** 쌓였다.
 * 2차 시도는 `ItemSeparatorComponent` + 시간 구간이었다 → RN 은 separator 에
 *    `{highlighted, leadingItem}` 만 넘기고 `trailingItem` 은 안 준다. 구간이
 *    (-∞, +∞] 로 열려 **모든 말풍선마다** 같은 알림이 반복해 떴다.
 * 3차 시도는 renderItem 안에서 시간 구간을 직접 계산했다 → 알림 시각은 받는 기기의
 *    `Date.now()` 이고 메시지 시각은 보낸 기기가 찍은 값이라 **출처가 다르다.**
 *    근소한 차이·동률만으로 알림이 마지막 말풍선 위로 올라갔고, 시각을 끌어올리는
 *    보정을 넣어도 재발했다.
 *
 * 그래서 시각 비교를 버리고 **"그때 마지막이던 그 말풍선 바로 아래"** 를 id 로
 * 못박는다. 시계와 무관하므로 위 실패 모드가 구조적으로 사라진다.
 */

import { render } from '@testing-library/react-native';
import React from 'react';

import { SystemNoticeStrip } from '@/features/chats/components/system-notice-strip';
import { useSystemNoticeStore } from '@/features/chats/system-notice-store';
import { useLanguageStore } from '@/features/i18n/language-store';

const ROOM = `sd_${'a'.repeat(64)}`;
/** 저장되는 문장은 한국어 그대로다. */
const TEXT = '캐롤님이 나갔습니다.';
/** 테스트 기본 언어(영어)에서 그려지는 문장. */
const SHOWN = '캐롤 left.';

function seed(sortTs: number): void {
  useSystemNoticeStore.setState({ byRoom: {} });
  useSystemNoticeStore.getState().add(ROOM, { text: TEXT, ts: 1_000, sortTs, byUserId: null });
}

describe('SystemNoticeStrip · 시각 구간', () => {
  it('자기 구간을 맡은 셀이 자기 아래에 그린다', async () => {
    seed(150);
    const view = await render(<SystemNoticeStrip roomId={ROOM} fromTs={100} toTs={200} />);
    expect(view.queryByText(SHOWN)).not.toBeNull();
  });

  it('다른 구간의 셀은 그리지 않는다 — 말풍선마다 반복되면 안 된다', async () => {
    seed(150);
    const view = await render(<SystemNoticeStrip roomId={ROOM} fromTs={200} toTs={300} />);
    expect(view.queryByText(SHOWN)).toBeNull();
  });

  it('구간 경계는 [fromTs, toTs) — 위 경계는 다음 셀 몫이다', async () => {
    seed(200);
    const view = await render(<SystemNoticeStrip roomId={ROOM} fromTs={100} toTs={200} />);
    expect(view.queryByText(SHOWN)).toBeNull();
  });

  it('어느 셀이 맡으면 맨 아래 자리는 그리지 않는다 — 두 곳에 뜨면 안 된다', async () => {
    seed(150);
    const view = await render(<SystemNoticeStrip roomId={ROOM} isBottom newestTs={200} />);
    expect(view.queryByText(SHOWN)).toBeNull();
  });

  it('가장 최신 말풍선보다 뒤의 사건은 맨 아래가 맡는다', async () => {
    seed(250);
    const view = await render(<SystemNoticeStrip roomId={ROOM} isBottom newestTs={200} />);
    expect(view.queryByText(SHOWN)).not.toBeNull();
  });

  it('메시지가 하나도 없는 방은 맨 아래가 전부 맡는다', async () => {
    seed(150);
    const view = await render(<SystemNoticeStrip roomId={ROOM} isBottom />);
    expect(view.queryByText(SHOWN)).not.toBeNull();
  });

  it('맡을 알림이 없으면 아무것도 그리지 않는다 — 빈 자리가 생기면 간격이 벌어진다', async () => {
    seed(150);
    const view = await render(<SystemNoticeStrip roomId={ROOM} fromTs={900} toTs={1000} />);
    expect(view.queryByTestId('system-notice-strip')).toBeNull();
  });

  it('한국어 화면은 저장된 문장을 그대로 그린다', async () => {
    useLanguageStore.setState({ language: 'ko' });
    seed(150);
    const view = await render(<SystemNoticeStrip roomId={ROOM} fromTs={100} toTs={200} />);
    expect(view.queryByText(TEXT)).not.toBeNull();
    expect(view.queryByText(SHOWN)).toBeNull();
  });
});
