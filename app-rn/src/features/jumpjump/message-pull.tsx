import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  Dimensions,
  StyleSheet,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import Animated, {
  Easing,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';

import { useMasticonColor } from '@/features/chats/my-bubble-color';
import { redesignColors } from '@/theme/redesign';

import { DENSITY, MasticonSprite, SPRITE_BOX, useMotionAllowed } from './masticon-sprite';
import { PULL_MS, PullDirector, pullKeyframes } from './message-pull-model';
import type { MasticonFrame } from './masticon-frames';

/**
 * 메시지 끌어오기 — 화면 쪽. 규칙은 `message-pull-model.ts`.
 *
 * - 스레드가 `useMessagePullDirector` 로 감독을 하나 들고, 목록 id 를 커밋마다 알려 주고, 목록
 *   스크롤 위치를 넘긴다. `MessagePullScope` 로 아래에 내려 준다.
 * - `renderItem` 은 맨 아래 칸에만 `pullable` 을 준다(`director.candidate`).
 * - 말풍선은 `useMessagePullClaim` 으로 처음 그려질 때 한 번 묻고, 끌게 되면 열을 `PullColumn`
 *   으로 그린다 — **말풍선 열만** 화면 밖에서 미끄러져 들어오고 옆의 시각 표시는 제자리.
 *   마스티콘은 그 열의 앞쪽 끝에 붙어 같이 움직인다.
 *
 * 일반 · 비밀 1:1 · 단톡 4개 스레드가 감싼다(비밀 대화는 2026-11-02 부터). 스코프 밖에서는 아무것도 안 한다.
 */

const PullContext = createContext<PullDirector | null>(null);

export function MessagePullScope({
  director,
  children,
}: {
  director: PullDirector;
  children: ReactNode;
}) {
  return <PullContext.Provider value={director}>{children}</PullContext.Provider>;
}

/**
 * 스레드가 부른다. `ids` 는 최신순 메시지 id(목록 그대로). 돌려주는 `onScroll` 은 목록의
 * `onScroll` 에 이어 준다(맨 아래를 보는 중인지).
 */
export function useMessagePullDirector({
  enabled,
  ids,
}: {
  enabled: boolean;
  ids: readonly string[];
}) {
  const [director] = useState(() => new PullDirector());
  const motionAllowed = useMotionAllowed();

  useEffect(() => {
    director.setEnabled(enabled && motionAllowed);
  }, [director, enabled, motionAllowed]);

  // 커밋 뒤에 알린다 — 다음 렌더의 `candidate` 가 "방금 하나 붙었나" 를 이 기준으로 본다.
  useEffect(() => {
    director.commit(ids, Date.now());
  }, [director, ids]);

  const onScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      // inverted 목록이라 offset 0 이 맨 아래다.
      director.setAtBottom(e.nativeEvent.contentOffset.y);
    },
    [director],
  );

  return { director, onScroll };
}

/** 마스티콘과 말풍선 사이 틈(dp). */
const GAP = 6;
/** 말풍선 바닥에서 마스티콘 발까지(dp) — 옆 시각 표시 한 줄 위에 선다(시안). */
const FEET_ABOVE_BOTTOM = 15;

/**
 * 말풍선이 처음 그려질 때 한 번 묻는다 — 이 말풍선을 끌어올까. 가벼운 판단만 하고(컨텍스트 ·
 * 상태 하나), 애니메이션 훅은 끄게 된 말풍선의 `PullColumn` 에만 붙는다 — 화면의 말풍선마다
 * Reanimated 스타일을 만들면 그만큼 무겁다.
 */
export function useMessagePullClaim(pullable: boolean): boolean {
  const director = useContext(PullContext);
  // 처음 그려질 때 한 번만 — 다시 그려져도(읽음 표시 등) 다시 끌지 않는다.
  const [active] = useState(() => pullable && director !== null && director.claim(Date.now()));
  return active;
}

/** 자리가 잡히지 않으면(onLayout 이 안 오면) 이만큼 뒤 끌지 않고 그냥 제자리에 놓는다. */
export const PULL_START_TIMEOUT_MS = 1000;
/** 끌기를 시작하고 이만큼 지나도 끝났다는 소식이 없으면(취소 · UI 스레드 밀림) 제자리에 놓는다. */
export const PULL_SETTLE_TIMEOUT_MS = PULL_MS + 1000;
/** 제자리 — 끌기가 끝나면 React 도 이 값을 쥔다. */
const AT_REST: ViewStyle = { transform: [{ translateX: 0 }] };

/**
 * 끌려오는 말풍선 열 — 화면 밖에 두었다가, 자리가 잡히는 순간(onLayout) 끌어온다. 마스티콘은
 * 열 안에 붙어 같이 움직인다. 옆의 시각 표시는 열 밖이라 제자리.
 *
 * ⚠️ **열이 화면 밖에 남으면 안 된다**(받은 말풍선이 이름 · 시각만 남고 빈칸 · 2026-10-23 QA).
 * 끌기 값은 UI 스레드에만 있고, React 가 쥔 값은 첫 렌더의 출발점(화면 밖)이다. Reanimated
 * 4.3 은 멈춘 값을 1~2초 창 안에서만 React 로 돌려주고 그 뒤엔 버린다 — 그때 JS 가 바쁘면(무거운
 * 단톡 · 복호화) 못 돌려받고, 다음 React 커밋에서 열이 출발점(화면 밖)으로 되돌아갔다. 그래서
 * 끌기가 끝나면 — 끝났든 · 취소됐든 · 시작도 못 했든 · 시간이 넘었든 — **React 쪽에도 제자리(0)
 * 를 직접 쥐여 준다**(`AT_REST`).
 */
export function PullColumn({
  mine,
  style,
  edgeInset = 0,
  children,
}: {
  mine: boolean;
  style: StyleProp<ViewStyle>;
  /**
   * 열의 부모 상자가 화면 앞쪽 끝(상대는 왼쪽)에서 떨어진 거리. `onLayout` 의 x 는 부모 기준이라,
   * 열이 행보다 한 겹 안쪽 상자에 있으면(상대 말풍선 — 이름 아래 [말풍선][시각] 줄 · 2026-10-23)
   * 그만큼 더해야 화면 밖 바로 그 자리에서 출발한다. 행 바로 아래 열이면 0.
   */
  edgeInset?: number;
  children: ReactNode;
}) {
  const director = useContext(PullContext);
  const screen = Dimensions.get('window').width;
  const tx = useSharedValue(mine ? screen : -screen);
  // 이벤트 · 타이머가 엇갈려 와도 한 번만 시작하고, 놓은 뒤에는 다시 끌지 않는다.
  const startedRef = useRef(false);
  const restedRef = useRef(false);
  const [started, setStarted] = useState(false);
  const [rested, setRested] = useState(false);
  const [finished, setFinished] = useState(false);
  const color = useMasticonColor();

  // 제자리에 놓는다 — 몇 번 불려도 같다. 도는 애니메이션이 있으면 끊고 UI 스레드 값도 0 으로.
  const rest = useCallback(() => {
    restedRef.current = true;
    tx.set(0);
    setRested(true);
  }, [tx]);

  const onLayout = useCallback(
    (e: LayoutChangeEvent) => {
      if (startedRef.current || restedRef.current) return;
      startedRef.current = true;
      const { x, width } = e.nativeEvent.layout;
      // 마스티콘이 막 화면 밖에 있는 자리에서 시작한다 — 너무 멀면 보이기도 전에 빠른 구간이 끝난다.
      const lead = SPRITE_BOX.width + GAP;
      tx.set(mine ? screen - x + lead : -(edgeInset + x + width + lead));
      tx.set(
        withTiming(0, { duration: PULL_MS, easing: Easing.out(Easing.cubic) }, () => {
          'worklet';
          // 끝났든 취소됐든 제자리로 — React 쪽 값까지 맞춘다.
          runOnJS(rest)();
        }),
      );
      setStarted(true);
    },
    [mine, screen, tx, edgeInset, rest],
  );

  // 안전장치 — 끝났다는 소식이 안 와도(시작 못 함 · 취소 · 밀림) 정해진 시간 뒤엔 제자리다.
  useEffect(() => {
    if (rested) return undefined;
    const timer = setTimeout(
      () => {
        // 시작도 못 했으면 마스티콘도 없다 — 감독의 "바쁨" 을 풀어 점프점프가 다시 나오게 한다.
        if (!startedRef.current) setFinished(true);
        rest();
      },
      started ? PULL_SETTLE_TIMEOUT_MS : PULL_START_TIMEOUT_MS,
    );
    return () => clearTimeout(timer);
  }, [started, rested, rest]);

  // 마스티콘이 남아 있는 동안은 점프점프가 나오지 않는다(감독이 "바쁨" 으로 센다).
  useEffect(() => {
    if (!director || finished) return undefined;
    director.begin();
    return () => director.end(Date.now());
  }, [director, finished]);

  const animated = useAnimatedStyle<ViewStyle>(() => ({ transform: [{ translateX: tx.value }] }));
  const onDone = useCallback(() => setFinished(true), []);

  return (
    <Animated.View style={[style, animated, rested ? AT_REST : null]} onLayout={onLayout}>
      {started && !finished ? (
        <PullSprite mine={mine} color={mine ? color : redesignColors.onDarkMuted} onDone={onDone} />
      ) : null}
      {children}
    </Animated.View>
  );
}

/**
 * 끄는 마스티콘 — 말풍선 열의 앞쪽 끝 바깥(내 것은 왼쪽, 상대 것은 오른쪽)에 붙어 열과 같이
 * 움직인다. 색: 내 것은 캐릭터 색, 상대 것은 회색 — tap to view 가림 무늬와 같은 규칙.
 */
function PullSprite({ mine, color, onDone }: { mine: boolean; color: string; onDone: () => void }) {
  const [frames] = useState(() => pullKeyframes(mine));
  const [frame, setFrame] = useState<MasticonFrame>(frames[0].frame);
  const tilt = useSharedValue(frames[0].tilt);
  const sx = useSharedValue(frames[0].sx);
  const sy = useSharedValue(frames[0].sy);

  // 장면 이어 달리기 — 장면마다 그림만 바꾸고(JS), 기울기는 다음 장면 값까지 UI 스레드가
  // 이어서 바꾼다. 앞 장면이 끝나야 다음으로 가서, JS 가 멈춰도 건너뛰지 않는다.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const play = (i: number) => {
      const kf = frames[i];
      if (!kf) {
        onDone();
        return;
      }
      const next = frames[i + 1] ?? kf;
      setFrame(kf.frame);
      tilt.set(kf.tilt);
      tilt.set(withTiming(next.tilt, { duration: kf.ms, easing: Easing.linear }));
      sx.set(kf.sx);
      sy.set(kf.sy);
      timer = setTimeout(() => play(i + 1), kf.ms);
    };
    play(0);
    return () => {
      if (timer !== null) clearTimeout(timer);
    };
  }, [frames, onDone, tilt, sx, sy]);

  // 배율 · 기울기는 발바닥 기준 — 가운데 축으로 늘이므로 줄어든 만큼 내려 발을 붙인다.
  const style = useAnimatedStyle(() => {
    const drop = (SPRITE_BOX.height * (1 - sy.value)) / 2;
    return {
      transform: [
        { translateY: Math.round(drop * DENSITY) / DENSITY },
        { rotate: `${tilt.value}deg` },
        { scaleX: sx.value },
        { scaleY: sy.value },
      ],
    };
  });

  return (
    <Animated.View
      pointerEvents="none"
      style={[styles.sprite, mine ? styles.spriteMine : styles.spriteTheirs, style]}
      testID="message-pull-masticon"
    >
      {/* 회색(상대 메시지)은 외곽선 없이 — 점프점프와 같은 규칙. */}
      <MasticonSprite frame={frame} color={color} outline={mine} />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  sprite: {
    position: 'absolute',
    width: SPRITE_BOX.width,
    height: SPRITE_BOX.height,
    bottom: FEET_ABOVE_BOTTOM - SPRITE_BOX.pad,
  },
  spriteMine: { left: -(SPRITE_BOX.width + GAP) },
  spriteTheirs: { right: -(SPRITE_BOX.width + GAP) },
});
