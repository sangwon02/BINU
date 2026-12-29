import { Component, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  PixelRatio,
  StyleSheet,
  useWindowDimensions,
  View,
  type LayoutChangeEvent,
} from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import Svg, { Path } from 'react-native-svg';

import { EMPTY_ROOM, useMotionStore, type MotionPlayback } from './motion-store';
import { SCENES, SCENE_FPS, SCENE_WIDTH, sceneFrame, type ColorRun } from './scene-frame';

/** 프레임은 말단에서 바꿔 무거운 채팅 목록을 다시 그리지 않는다. */
export function MotionStage({ roomId }: { roomId: string }) {
  const playing = useMotionStore((s) => s.rooms[roomId]?.playing ?? null);
  if (playing === null) return null;
  return (
    <StageBoundary
      key={playing.token}
      onFailure={() => useMotionStore.getState().finish(roomId, playing.token)}
    >
      <MotionFrames roomId={roomId} playing={playing} />
    </StageBoundary>
  );
}

function MotionFrames({ roomId, playing }: { roomId: string; playing: MotionPlayback }) {
  const { width: windowWidth } = useWindowDimensions();
  const [size, setSize] = useState({ width: windowWidth, height: 0 });
  const [t, setTime] = useState(playing.reduced ? SCENES[playing.sceneId].still : 0);
  const duration = playing.reduced ? 1500 : SCENES[playing.sceneId].T * 1000;
  const paths = useMemo(
    () =>
      framePaths(
        sceneFrame(playing.sceneId, t, playing.look),
        size.width,
        size.height,
        PixelRatio.get(),
      ),
    [playing, t, size],
  );

  useEffect(() => {
    const start = Date.now();
    const finish = () => useMotionStore.getState().finish(roomId, playing.token);
    const timeout = setTimeout(finish, duration);
    const tick = playing.reduced
      ? null
      : setInterval(() => {
          const elapsed = Date.now() - start;
          if (elapsed >= duration) {
            finish();
            return;
          }
          setTime(elapsed / 1000);
        }, 1000 / SCENE_FPS);
    return () => {
      clearTimeout(timeout);
      if (tick !== null) clearInterval(tick);
    };
  }, [roomId, playing, duration]);

  const onLayout = (event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    setSize((before) =>
      before.width === width && before.height === height ? before : { width, height },
    );
  };

  return (
    <View
      testID="pixel-motion-stage"
      pointerEvents="none"
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      onLayout={onLayout}
      style={styles.stage}
    >
      {size.height > 0 ? (
        <Svg width={size.width} height={size.height} viewBox={`0 0 ${size.width} ${size.height}`}>
          {paths.map(({ color, d }, index) => (
            <Path key={index} fill={color} d={d} />
          ))}
        </Svg>
      ) : null}
    </View>
  );
}

/** 메시지 영역 아래가 목업의 752라서 바닥 746이 입력창 바로 위에 놓인다. */
export function framePaths(
  runs: readonly ColorRun[],
  width: number,
  height: number,
  density: number,
) {
  const scale = width / SCENE_WIDTH;
  const snap = (value: number) => Math.round(value * density) / density;
  const top = height - 752 * scale;
  return runs.map(({ color, rects }) => ({
    color,
    d: rects
      .map(([x, y, w, h]) => {
        const left = snap(x * scale),
          right = snap((x + w) * scale);
        const y0 = snap(top + y * scale),
          y1 = snap(top + (y + h) * scale);
        return `M${left} ${y0}H${right}V${y1}H${left}Z`;
      })
      .join(''),
  }));
}

/** 읽던 옛 메시지는 그대로 두고 맨 아래에서만 연출 자리를 바꾼다. */
export function MotionSpacer({ roomId }: { roomId: string }) {
  const room = useMotionStore((s) => s.rooms[roomId] ?? EMPTY_ROOM);
  const { width } = useWindowDimensions();
  const height = useSharedValue(0);
  const style = useAnimatedStyle(() => ({ height: height.get() }));
  const playing = room.playing;
  useEffect(() => {
    if (!room.nearBottom) {
      cancelAnimation(height);
      return;
    }
    const space = playing?.reserveSpace ? (SCENES[playing.sceneId].space * width) / SCENE_WIDTH : 0;
    height.set(withTiming(space, { duration: 200, easing: Easing.bezier(0.25, 0.1, 0.25, 1) }));
  }, [room.nearBottom, playing, width, height]);
  return <Animated.View testID="pixel-motion-spacer" pointerEvents="none" style={style} />;
}

// SVG나 프레임 계산 오류가 대화방까지 전파되지 않게 경계를 둔다.
class StageBoundary extends Component<
  { children: ReactNode; onFailure(): void },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    this.props.onFailure();
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

const styles = StyleSheet.create({
  stage: { ...StyleSheet.absoluteFill, overflow: 'hidden' },
});
