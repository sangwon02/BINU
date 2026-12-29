/**
 * ⏱ 펑 메시지 타이머 버튼.
 *
 * ⚠️ 회귀 방어 1 (2026-08 리디자인 감사): 공용 타이머 버튼만 높이 40 + 옛 라임
 * (#C6E96B)으로 남아 있었다. 컴포저 한 줄의 컨트롤(+ · 입력창 · ⏱ · 보내기)은 전부
 * `COMPOSER_CONTROL_HEIGHT`(36)를 공유해야 하고, 활성색은 리디자인 라임
 * `redesignColors.lime`(#D8F859) 하나만 써야 한다 — 라임 보내기 버튼 바로 옆이라
 * 옛 라임이 섞이면 색이 튄다.
 *
 * ⚠️ 회귀 방어 2 (2026-09-29 목업 · 팝오버 → 순환): 누를 때마다 3 → 10 → 30 → 60 →
 * 끔(OFF). 켜져 있으면 라임 숫자 + 라임 시계, 알약 배경 · 테두리는 없다.
 * 이 버튼은 **네 방이 함께 쓴다** — 여기서 한 번만 고정한다.
 */

import { act, fireEvent, render } from '@testing-library/react-native';
import React from 'react';
import { StyleSheet } from 'react-native';

import { DisappearTimerButton } from '@/features/chats/components/disappear-timer-button';
import { COMPOSER_CONTROL_HEIGHT } from '@/features/chats/composer-metrics';
import { nextDisappearPreset } from '@/features/chats/disappear-presets';
// 2026-11-03: 채팅방 강조색 = 고른 마스티콘 색(기본 라임 #E0EC63, 내 말풍선과 같은 색).
import { MASTICON_COLOR } from '@/features/chats/veil-masticon';

const LEGACY_LIME = '#C6E96B';

/** 이 스위트의 `render` 는 비동기라 press 의 상태 갱신도 명시적으로 flush 해야 한다. */
async function press(node: Parameters<typeof fireEvent.press>[0]) {
  await act(async () => {
    fireEvent.press(node);
  });
}

describe('⏱ 타이머 버튼 · 리디자인', () => {
  it('버튼 높이는 컴포저 공용 컨트롤 높이(36)와 같다 — 꺼짐/켜짐 모두', async () => {
    for (const value of [0, 3] as const) {
      const view = await render(
        <DisappearTimerButton value={value} onChange={() => {}} testID="timer" />,
      );
      expect(StyleSheet.flatten(view.getByTestId('timer').props.style).height).toBe(
        COMPOSER_CONTROL_HEIGHT,
      );
      await view.unmount();
    }
  });

  it('켜졌을 때는 라임 숫자가 시계 왼쪽에 적힌다 — 색으로만 알리지 않는다', async () => {
    const view = await render(
      <DisappearTimerButton value={30} onChange={() => {}} testID="timer" />,
    );
    const value = view.getByTestId('timer-value');
    expect(value.props.children).toBe('30');
    expect(StyleSheet.flatten(value.props.style).color).toBe(MASTICON_COLOR.lime);
    expect(StyleSheet.flatten(value.props.style).color).not.toBe(LEGACY_LIME);
    // 알약 배경 · 테두리 없음(목업).
    const button = StyleSheet.flatten(view.getByTestId('timer').props.style);
    expect(button.backgroundColor).toBeUndefined();
    expect(button.borderWidth).toBeUndefined();

    await view.unmount();
  });

  it('꺼져 있으면 숫자가 없다', async () => {
    const view = await render(
      <DisappearTimerButton value={0} onChange={() => {}} testID="timer" />,
    );
    expect(view.queryByTestId('timer-value')).toBeNull();
    await view.unmount();
  });
});

describe('⏱ 타이머 버튼 · 순환', () => {
  it('3 → 10 → 30 → 60 → 끔 → 3 순으로 돈다', () => {
    expect(nextDisappearPreset(0)).toBe(3);
    expect(nextDisappearPreset(3)).toBe(10);
    expect(nextDisappearPreset(10)).toBe(30);
    expect(nextDisappearPreset(30)).toBe(60);
    expect(nextDisappearPreset(60)).toBe(0);
  });

  it('누르면 팝오버 없이 바로 다음 값으로 onChange 된다', async () => {
    const onChange = jest.fn();
    const view = await render(
      <DisappearTimerButton value={10} onChange={onChange} testID="timer" />,
    );
    await press(view.getByTestId('timer'));
    expect(onChange).toHaveBeenCalledWith(30);
    expect(view.queryByTestId('timer-backdrop')).toBeNull();

    await view.unmount();
  });
});
