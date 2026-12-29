/**
 * 컴포저 한 줄의 아이콘 정렬 — `+` · `⏱` · 보내기.
 *
 * 2026-08-31 QA: "시계랑 전송이랑 파일 첨부 아이콘 높이가 다 다르다".
 * 실제로 두 가지가 어긋나 있었다:
 *
 *  1. **컨테이너 높이**가 40(`+`·보내기) vs 36(`⏱`) 이었다. 바가
 *     `alignItems: 'flex-end'` 라 높이가 다르면 바닥만 맞고 아이콘 중심은
 *     (40−36)/2 = 2pt 어긋난다 — 화면에서 시계만 아래에 앉아 보였다.
 *     `composer-metrics` 에 `COMPOSER_CONTROL_HEIGHT`(36) 가 "넷이 공유하는 높이"
 *     라고 적혀 있었는데 정작 `ComposerBar` 가 안 쓰고 있었다.
 *
 *  2. **아이콘 크기**가 22 · 18 · 20 이었다. `UiIcon` 의 size 는 24 그리드 **박스**
 *     크기라, 박스를 채우는 비율이 아이콘마다 다르면 같은 size 라도 그려지는 높이가
 *     달라진다. 22 · 18 은 이미 ≈14.9pt 로 맞아 있었고 보내기(20)만 16.04pt 로 8%
 *     크게 그려지고 있었다.
 *
 * 2026-09-29 사용자 지시로 기준이 바뀌었다: 시계 · 보내기는 **둘 다 20×20 박스**, 보내기는
 * 사용자가 준 이미지 그대로의 속이 찬 화살표, 두 글리프 사이는 12.
 *
 * 2026-11-02 Figma `Message Input Bar`(2537:15667)로 다시 바뀌었다: 아이콘 넷 모두 Figma SVG
 * 20 박스(`composer-icons.tsx`), 버튼 24, 시계 ↔ 보내기 14. 여기서 못박는 것은 그 값들과,
 * 네 컨트롤이 같은 높이(`COMPOSER_CONTROL_HEIGHT`)라는 것이다.
 */

import { render } from '@testing-library/react-native';
import React from 'react';
import { StyleSheet } from 'react-native';

import { ComposerBar } from '@/features/chats/components/composer-bar';
import { DisappearTimerButton } from '@/features/chats/components/disappear-timer-button';
import { COMPOSER_CONTROL_HEIGHT, COMPOSER_ICON_SIZE } from '@/features/chats/composer-metrics';

describe('컴포저 아이콘 · 크기', () => {
  // 2026-09-29 사용자 지시: 시계 · 보내기 **둘 다 20×20**. (예전엔 `+` · `⏱` · 보내기
  // 세 아이콘의 그려지는 높이를 맞추려고 22 · 18 · 19 로 골랐다.)
  it('시계와 보내기는 20×20 이다', () => {
    expect(COMPOSER_ICON_SIZE.timer).toBe(20);
    expect(COMPOSER_ICON_SIZE.send).toBe(20);
  });

  it('소수 size 를 쓰지 않는다 — react-native-svg 가 레이아웃만 parseInt 로 깎는다', () => {
    Object.values(COMPOSER_ICON_SIZE).forEach((size) => {
      expect(Number.isInteger(size)).toBe(true);
    });
  });

  it('컴포넌트가 실제로 그 size 로 그린다', async () => {
    const view = await render(
      <ComposerBar
        testIDPrefix="t"
        value=""
        onChangeText={() => {}}
        onSend={() => {}}
        onAttachPress={() => {}}
        timer={<DisappearTimerButton value={0} onChange={() => {}} testID="t-timer" />}
      />,
    );

    // Figma SVG 그대로(`composer-icons.tsx`) — 박스 20.
    expect(view.getByTestId('composer-icon-plus').props.height).toBe(COMPOSER_ICON_SIZE.attach);
    expect(view.getByTestId('composer-icon-clock').props.height).toBe(COMPOSER_ICON_SIZE.timer);
    expect(view.getByTestId('composer-icon-send').props.height).toBe(COMPOSER_ICON_SIZE.send);

    await view.unmount();
  });
});

describe('컴포저 컨트롤 · 높이', () => {
  // 바가 `alignItems: 'flex-end'` 라 컨테이너 높이가 다르면 아이콘 중심이 어긋난다.
  it('`+` · 보내기 · `⏱` 버튼이 모두 COMPOSER_CONTROL_HEIGHT 다', async () => {
    const view = await render(
      <ComposerBar
        testIDPrefix="t"
        value=""
        onChangeText={() => {}}
        onSend={() => {}}
        onAttachPress={() => {}}
        timer={<DisappearTimerButton value={0} onChange={() => {}} testID="t-timer" />}
      />,
    );

    for (const testID of ['t-attach', 't-send', 't-timer']) {
      expect(StyleSheet.flatten(view.getByTestId(testID).props.style).height).toBe(
        COMPOSER_CONTROL_HEIGHT,
      );
    }

    await view.unmount();
  });

  // 한 줄일 때 입력창도 같은 높이여야 글자와 아이콘의 눈높이가 맞는다.
  it('입력창의 한 줄 높이도 같다 (패딩×2 + 줄높이)', async () => {
    const view = await render(
      <ComposerBar testIDPrefix="t" value="" onChangeText={() => {}} onSend={() => {}} />,
    );

    const input = StyleSheet.flatten(view.getByTestId('t-input').props.style);
    expect(input.paddingVertical * 2 + input.lineHeight).toBe(COMPOSER_CONTROL_HEIGHT);

    await view.unmount();
  });

  // 버튼이 24 로 작아져도 손가락이 닿는 범위까지 줄면 안 된다.
  it('아이콘 버튼은 hitSlop 으로 터치 범위를 되돌려 준다', async () => {
    const view = await render(
      <ComposerBar
        testIDPrefix="t"
        value=""
        onChangeText={() => {}}
        onSend={() => {}}
        onAttachPress={() => {}}
      />,
    );

    for (const testID of ['t-attach', 't-send']) {
      const slop = view.getByTestId(testID).props.hitSlop;
      expect(slop.top + slop.bottom + COMPOSER_CONTROL_HEIGHT).toBeGreaterThanOrEqual(44);
    }

    await view.unmount();
  });
});

describe('컴포저 · 시계 ↔ 보내기 간격', () => {
  // 2026-11-02 Figma 2537:15667: 시계 안쪽 2 + 바 gap 10 + 보내기 안쪽 2 = 14 (예전 지시값 12
  // 를 대체). 간격 = 타이머 버튼 오른쪽 안쪽 여백 + 타이머 바깥 여백 + 입력줄 gap + 보내기
  // 버튼의 왼쪽 여유((폭 − 아이콘)/2).
  it('두 글리프 사이가 14 다', async () => {
    const view = await render(
      <ComposerBar
        testIDPrefix="g"
        value=""
        onChangeText={() => {}}
        onSend={() => {}}
        timer={<DisappearTimerButton value={0} onChange={() => {}} testID="g-timer" />}
      />,
    );
    const timer = StyleSheet.flatten(view.getByTestId('g-timer').props.style) as {
      paddingHorizontal?: number;
      paddingRight?: number;
      marginRight?: number;
    };
    const send = StyleSheet.flatten(view.getByTestId('g-send').props.style) as { width: number };
    // 입력줄(알약) = 보내기 버튼을 품은 첫 조상 중 gap 이 있는 행.
    let node = view.getByTestId('g-send').parent;
    let barGap: number | undefined;
    while (node && barGap === undefined) {
      barGap = (StyleSheet.flatten(node.props.style) as { gap?: number } | undefined)?.gap;
      node = node.parent;
    }

    const timerRight = timer.paddingRight ?? timer.paddingHorizontal ?? 0;
    const gap =
      timerRight +
      (timer.marginRight ?? 0) +
      (barGap ?? 0) +
      (send.width - COMPOSER_ICON_SIZE.send) / 2;
    expect(gap).toBe(14);

    await view.unmount();
  });
});
