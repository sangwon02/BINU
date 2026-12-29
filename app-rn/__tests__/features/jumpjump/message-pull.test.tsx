import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { useState } from 'react';
import { Dimensions, StyleSheet, Text, View, type ViewStyle } from 'react-native';

import {
  MessagePullScope,
  PULL_SETTLE_TIMEOUT_MS,
  PULL_START_TIMEOUT_MS,
  PullColumn,
} from '@/features/jumpjump/message-pull';
import { PULL_MS, PullDirector, SETTLE_MS } from '@/features/jumpjump/message-pull-model';

/**
 * 끌려오는 말풍선 열이 **화면 밖에 남지 않는다**(2026-10-23 QA — 받은 말풍선이 이름 · 시각만 남고
 * 빈칸이었다).
 *
 * 기기에서는 끌기 값이 UI 스레드에만 있고, React 가 쥔 값은 첫 렌더의 출발점(화면 밖)에서 바뀌지
 * 않는다(Reanimated 의 `_initialPropsMap`). 그 값이 1~2초 창 안에 React 로 돌아오지 못하면 다음
 * React 커밋에서 열이 화면 밖으로 되돌아간다. 아래 mock 은 그 성질을 그대로 흉내 낸다 —
 * `useAnimatedStyle` 이 **첫 렌더 값을 계속** 돌려준다. 그래서 여기서 보는 스타일은 "React 가 쥔
 * 값" 이고, 그게 제자리(0)여야 한다.
 */

const mockTiming = { mode: 'finish' as 'finish' | 'cancel' | 'never', calls: 0 };
const mockPullMs = 500;

jest.mock('react-native-reanimated', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mock = require('react-native-reanimated/mock');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { useState: useStateMock } = require('react');
  return {
    ...mock,
    useReducedMotion: jest.fn(() => false),
    // 기기처럼 한 번 만든 값을 계속 쓴다(공식 mock 은 렌더마다 새로 만들어 출발점으로 돌아간다).
    useSharedValue: (init: unknown) => {
      const [sv] = useStateMock(() => mock.useSharedValue(init));
      return sv;
    },
    // 첫 렌더 값만 쥔다 — 기기에서 React 쪽 스타일이 그렇다.
    useAnimatedStyle: (updater: () => unknown) => {
      const [initial] = useStateMock(updater);
      return initial;
    },
    withTiming: (
      to: number,
      config: { duration?: number } | undefined,
      callback?: (finished: boolean) => void,
    ) => {
      // 열의 끌기만 센다(마스티콘 기울기도 withTiming 을 쓴다).
      if (config?.duration === mockPullMs) mockTiming.calls += 1;
      if (mockTiming.mode === 'finish') {
        callback?.(true);
        return to;
      }
      if (mockTiming.mode === 'cancel') {
        // 다른 값이 덮어 취소된 경우 — 콜백은 오지만 finished=false, 값은 출발점에 멈춰 있다.
        callback?.(false);
      }
      // 'never' — 끝났다는 소식이 안 온다(UI 스레드 밀림). 값도 출발점 그대로.
      return (current: number) => current;
    },
  };
});

const WIDTH = 400;

/** 끌어도 되는 감독 — 방에 들어와 자리 잡은 뒤. */
function readyDirector(): PullDirector {
  const d = new PullDirector();
  d.commit(['m1'], 0);
  return d;
}

function Harness({ director, mine }: { director: PullDirector; mine: boolean }) {
  // 부모가 다시 그려지는 것(읽음 표시 · 다음 메시지로 시각이 옮겨 감 등)을 흉내 낸다.
  const [tick, setTick] = useState(0);
  return (
    <MessagePullScope director={director}>
      <Text testID="rerender" onPress={() => setTick((n) => n + 1)}>
        {tick}
      </Text>
      <View>
        <PullColumn mine={mine} style={{ maxWidth: 300 }}>
          <Text>hello</Text>
        </PullColumn>
      </View>
    </MessagePullScope>
  );
}

/** 열(`PullColumn` 의 Animated.View) — 말풍선 글자의 부모. */
function column() {
  let node = screen.getByText('hello').parent;
  while (node && node.props.onLayout === undefined) node = node.parent;
  if (!node) throw new Error('column not found');
  return node;
}

function translateX(): number | undefined {
  const flat = StyleSheet.flatten(column().props.style) as ViewStyle;
  const t = flat.transform as { translateX?: number }[] | undefined;
  return t?.find((x) => x.translateX !== undefined)?.translateX;
}

async function layout(x = 20, width = 120) {
  await fireEvent(column(), 'layout', { nativeEvent: { layout: { x, y: 0, width, height: 40 } } });
}

async function advance(ms: number) {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
}

beforeEach(() => {
  jest.useFakeTimers();
  mockTiming.mode = 'finish';
  mockTiming.calls = 0;
  jest.spyOn(Dimensions, 'get').mockReturnValue({
    width: WIDTH,
    height: 800,
    scale: 2,
    fontScale: 1,
  });
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('PullColumn — 열은 늘 제자리로 돌아온다', () => {
  it('mock 의 끌기 시간이 실제와 같다', () => {
    expect(mockPullMs).toBe(PULL_MS);
  });

  it('처음엔 화면 밖(상대 것은 왼쪽 밖)에서 출발한다 — 효과는 그대로', async () => {
    mockTiming.mode = 'never';
    await render(<Harness director={readyDirector()} mine={false} />);
    expect(translateX()).toBe(-WIDTH);
  });

  it('끌기가 끝나면 React 쪽 값도 0 이다 — 다시 그려져도 화면 밖으로 안 돌아간다', async () => {
    await render(<Harness director={readyDirector()} mine={false} />);
    await layout();
    expect(mockTiming.calls).toBe(1);
    expect(translateX()).toBe(0);
    // 다음 메시지가 와서 행이 다시 그려진 상황.
    await fireEvent.press(screen.getByTestId('rerender'));
    expect(translateX()).toBe(0);
  });

  it('끌기가 취소돼도(finished=false) 제자리', async () => {
    mockTiming.mode = 'cancel';
    await render(<Harness director={readyDirector()} mine />);
    await layout();
    expect(translateX()).toBe(0);
  });

  it('끝났다는 소식이 안 와도 안전 시간이 지나면 제자리', async () => {
    mockTiming.mode = 'never';
    await render(<Harness director={readyDirector()} mine={false} />);
    await layout();
    expect(translateX()).toBe(-WIDTH);
    await advance(PULL_SETTLE_TIMEOUT_MS - 1);
    expect(translateX()).toBe(-WIDTH);
    await advance(1);
    expect(translateX()).toBe(0);
  });

  it('자리가 안 잡혀(onLayout 이 안 와) 시작도 못 하면 제자리에 놓고, 늦게 온 onLayout 으로 다시 끌지 않는다', async () => {
    mockTiming.mode = 'never';
    const director = readyDirector();
    await render(<Harness director={director} mine />);
    expect(director.isBusy(SETTLE_MS)).toBe(true);
    await advance(PULL_START_TIMEOUT_MS);
    expect(translateX()).toBe(0);
    await layout();
    expect(mockTiming.calls).toBe(0);
    expect(translateX()).toBe(0);
    // 마스티콘이 나오지 않았으니 감독의 "끄는 중" 도 풀린다(점프점프가 영영 막히지 않게).
    expect(director.isBusy(Number.MAX_SAFE_INTEGER)).toBe(false);
  });

  it('onLayout 이 두 번 와도 한 번만 끈다', async () => {
    mockTiming.mode = 'never';
    await render(<Harness director={readyDirector()} mine={false} />);
    await layout();
    await layout(24, 120);
    expect(mockTiming.calls).toBe(1);
  });
});
