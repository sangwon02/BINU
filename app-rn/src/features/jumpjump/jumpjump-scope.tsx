// `useIsFocused` 는 내비게이션 밖(스레드 단위 테스트)에서 던진다 — 맥락을 직접 읽어 없으면
// "보이는 중" 으로 본다. expo-router 가 공개 경로로 내보내지 않아 build 경로를 쓴다.
import { NavigationContext } from 'expo-router/build/react-navigation/core';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { AppState, StyleSheet, View, type ViewStyle } from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';

import { useMasticonColor } from '@/features/chats/my-bubble-color';
import { redesignColors } from '@/theme/redesign';

import {
  BURST_MS,
  JumpJumpGate,
  PEER_IDLE_MS,
  burstsAt,
  fleePlan,
  particlesOf,
  planJump,
  poseAt,
  type Burst,
  type JumpPlan,
  type Particle,
  type Perch,
  type PerchPart,
} from './jumpjump-model';
import { useJumpJumpSettings } from './jumpjump-settings';
import { type MasticonFrame } from './masticon-frames';
import { DENSITY, MasticonSprite, SPRITE_BOX, useMotionAllowed } from './masticon-sprite';

/**
 * 점프점프 무대 — 규칙은 `jumpjump-model.ts`, 여기는 그 규칙을 화면에 잇는다.
 *
 * - `JumpJumpScope`: 스레드 **화면 전체**를 감싼다. 어디를 만지든(머리글 · 목록 · 입력창) 캡처
 *   단계에서 보기만 하고(`return false`) 터치는 원래 주인에게 그대로 간다. 스크롤 · 목록 변화 ·
 *   입력 중인 글 · 키보드 · 앱 백그라운드 · 화면 이탈도 "사람이 있다" 신호다.
 * - `JumpJumpStage`: 목록 영역 위의 투명 오버레이(`pointerEvents="none"`). 넘치면 잘리므로
 *   위로 뛰어 사라질 때 머리글 뒤로 사라진다.
 * - `JumpPerchGroup` + `useJumpPart`: 말풍선 · 시각 표시 · 보낸이 이름 · 날짜 칩이 자기 상자를 알린다. 나오는
 *   순간 한 번만 잰다. 그룹(메시지 id)은 행을 그리는 `renderItem` 이 감싸 주고, 부품은 공용
 *   컴포넌트 안에서 `useJumpPart` 만 부른다.
 *
 * 일반 · 비밀 1:1 · 단톡 4개 스레드가 감싼다(비밀 대화는 2026-11-02 부터). 스코프 밖 화면에서는
 * `useJumpPart` 가 undefined 를 돌려줘 ref 를 아예 달지 않는다 — 공용 컴포넌트가 어디서든 안전하다.
 */

/** `measureInWindow` 가 있는 무엇이든(View · Text · Pressable 의 호스트 노드). */
export interface Measurable {
  measureInWindow(callback: (x: number, y: number, width: number, height: number) => void): void;
}

interface Registered {
  part: PerchPart;
  node: Measurable;
  /** 말풍선만 — 내 것인가(맨 아래 말풍선으로 마스티콘 색을 정한다). */
  mine?: boolean;
}

interface ScopeApi {
  registerPerch(key: string, entry: Registered | null): void;
  setStage(node: View | null): void;
  activity(): void;
  run: Run | null;
  onRunDone(): void;
}

interface Run {
  plan: JumpPlan;
  startedAt: number;
  /** 몸 색 — 설정에서 고른 마스티콘 색(내 말풍선 색과 같다). */
  color: string;
  /** 도망 중 — 다 숨으면 게이트를 건드리지 않고 그냥 걷는다(신호는 이미 받았다). */
  fleeing: boolean;
}

const JumpJumpContext = createContext<ScopeApi | null>(null);

interface Measured {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 상대 메시지를 끄는 중일 때 다시 볼 간격. */
const BUSY_RECHECK_MS = 200;

function measure(node: Measurable): Promise<Measured | null> {
  return new Promise((resolve) => {
    try {
      node.measureInWindow((x, y, width, height) =>
        resolve(width > 0 && height > 0 ? { x, y, width, height } : null),
      );
    } catch {
      resolve(null);
    }
  });
}

/** 이 화면이 지금 맨 앞인가 — 위에 다른 화면이 쌓이면 나오지 않는다. */
function useScreenFocused(): boolean {
  const navigation = useContext(NavigationContext);
  const [focused, setFocused] = useState(() => navigation?.isFocused() ?? true);
  useEffect(() => {
    if (!navigation) return undefined;
    const onFocus = navigation.addListener('focus', () => setFocused(true));
    const onBlur = navigation.addListener('blur', () => setFocused(false));
    return () => {
      onFocus();
      onBlur();
    };
  }, [navigation]);
  return focused;
}

interface JumpJumpOptions {
  /** false 면 아무것도 안 한다(검색 중 등 호출부가 정한다). */
  enabled: boolean;
  /**
   * 화면이 바뀌었다는 표시 — 목록(새 메시지 · 삭제 · 상태) · 입력 중인 글 · 키보드 높이를 묶은
   * 문자열. 바뀌면 "화면이 고정돼 있지 않다" 로 보고, 나와 있었다면 **바로** 숨긴다(목록이
   * 밀리면 딛고 있던 좌표가 틀어진다).
   */
  signature: string;
  /**
   * 상대가 보낸 메시지 수(댓글 · 수정 포함, 2026-11-12). 늘면(상대 메시지 도착) 숨었다가
   * `PEER_IDLE_MS` 뒤에 다시 나온다 — `signature` 도 함께 바뀌어도 이쪽이 먼저다. 목록이 비어
   * 있으면 null — 방을 열어 처음 채워질 때는 도착으로 보지 않는다. 줄면(삭제 · 사라짐) 예전처럼 4초.
   */
  peerCount?: number | null;
  /**
   * 다른 마스티콘이 나와 있나(메시지 끌어오기) — 그동안은 나오지 않고 시계를 다시 잰다. 두 마리가
   * 한 화면에 겹치지 않게. `peerWait` 이면 상대 쪽 변화로 숨은 뒤라, 끌기가 끝난 뒤 쉬는 시간은
   * 빼고 지금 끌고 있는지만 본다.
   */
  isBusy?: (now: number, peerWait: boolean) => boolean;
}

export interface JumpJumpController {
  api: ScopeApi;
  /** 목록 `onScroll` — 관성으로 흘러가는 동안에도 화면이 고정돼 있지 않다. */
  onScroll: () => void;
  /** 상대 쪽 화면 변화(작성 중 표시가 뜨고 짐) — 바로 숨고 `PEER_IDLE_MS` 뒤에 다시 나온다. */
  peerActivity: () => void;
}

/**
 * 스레드 컴포넌트가 부른다 — 상태를 스레드가 들고 있어야 목록의 `onScroll` 에 바로 잇는다
 * (스코프 컨텍스트는 스레드의 **자식**에만 닿는다).
 */
export function useJumpJumpController({
  enabled,
  signature,
  peerCount = null,
  isBusy,
}: JumpJumpOptions): JumpJumpController {
  const focused = useScreenFocused();
  const motionAllowed = useMotionAllowed();
  // 설정 › 채팅에서 끈 사람(2026-11-12)에게는 네 채팅방 모두에서 나오지 않는다.
  const userOn = useJumpJumpSettings((s) => s.enabled);
  const active = enabled && userOn && focused && motionAllowed;
  const color = useMasticonColor();
  const colorRef = useRef(color);
  useEffect(() => {
    colorRef.current = color;
  }, [color]);

  const gate = useRef<JumpJumpGate | null>(null);
  const perches = useRef(new Map<string, Registered>());
  const stage = useRef<View | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [run, setRunState] = useState<Run | null>(null);
  const runRef = useRef<Run | null>(null);
  /** 신호가 올 때마다 오른다 — 재는(비동기) 사이 신호가 왔으면 그 등장은 버린다. */
  const generation = useRef(0);
  /** 지금 기다림이 상대 쪽 변화 때문인가 — 그러면 끌기 뒤 쉬는 시간을 다시 더하지 않는다. */
  const peerWait = useRef(false);
  const setRun = useCallback((next: Run | null) => {
    runRef.current = next;
    setRunState(next);
  }, []);

  const clearTimer = () => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  };

  const start = useCallback(async () => {
    const g = gate.current;
    if (!g || !g.tryStart(Date.now())) return;
    const ticket = generation.current;
    const stageNode = stage.current;
    const origin = stageNode ? await measure(stageNode) : null;
    if (!origin) {
      g.cancel();
      return;
    }
    const found: Perch[] = [];
    const spriteColor = colorRef.current;
    await Promise.all(
      [...perches.current.entries()].map(async ([key, { part, node, mine }]) => {
        const m = await measure(node);
        if (!m) return;
        found.push({
          key,
          part,
          ...(mine !== undefined && { mine }),
          left: m.x - origin.x,
          right: m.x + m.width - origin.x,
          top: m.y - origin.y,
          bottom: m.y + m.height - origin.y,
        });
      }),
    );
    // 재는 사이 신호가 왔으면 그만둔다 — 사람이 막 만졌는데 나오면 안 된다.
    if (gate.current !== g || generation.current !== ticket || runRef.current !== null) return;
    const plan = planJump(found, { width: origin.width, height: origin.height });
    if (!plan) {
      g.cancel();
      return;
    }
    // 맨 아래 메시지가 상대 것이면 회색, 내 것이면 캐릭터 색 — tap to view 가림 무늬와 같은 규칙.
    const color = plan.starterMine ? spriteColor : redesignColors.onDarkMuted;
    setRun({ plan, startedAt: Date.now(), fleeing: false, color });
  }, [setRun]);

  const schedule = useCallback(() => {
    clearTimer();
    const g = gate.current;
    if (!g) return;
    const fire = () => {
      const current = gate.current;
      if (!current) return;
      if (isBusy?.(Date.now(), peerWait.current)) {
        if (peerWait.current) {
          // 상대 메시지를 아직 끄는 중 — 끝나는 대로 나오게 잠깐 뒤 다시 본다.
          timer.current = setTimeout(fire, BUSY_RECHECK_MS);
          return;
        }
        // 끄는 마스티콘이 나와 있다 — 사람이 있는 것처럼 다시 잰다.
        current.activity(Date.now());
        timer.current = setTimeout(fire, Math.max(0, current.dueAt() - Date.now()));
        return;
      }
      void start();
    };
    timer.current = setTimeout(fire, Math.max(0, g.dueAt() - Date.now()));
  }, [start, isBusy]);

  /** 사람이 왔다 — 나와 있었으면 "!" 하고 도망, 아니면 시계만 다시. */
  const activity = useCallback(() => {
    const g = gate.current;
    if (!g) return;
    generation.current += 1;
    peerWait.current = false;
    const now = Date.now();
    const current = runRef.current;
    if (g.activity(now) && current && !current.fleeing) {
      const pose = poseAt(current.plan, now - current.startedAt);
      setRun({
        ...current,
        plan: fleePlan({ x: pose.x, y: pose.y }),
        startedAt: now,
        fleeing: true,
      });
    }
    schedule();
  }, [schedule, setRun]);

  /**
   * 화면이 바뀌었다 — 좌표를 믿을 수 없으니 도망 없이 바로 걷는다. `idleMs` 를 주면(상대 쪽 변화)
   * 그만큼 뒤에 다시 나온다.
   */
  const vanish = useCallback(
    (idleMs?: number) => {
      generation.current += 1;
      peerWait.current = idleMs !== undefined;
      gate.current?.activity(Date.now(), idleMs);
      setRun(null);
      schedule();
    },
    [schedule, setRun],
  );
  const peerActivity = useCallback(() => {
    if (gate.current) vanish(PEER_IDLE_MS);
  }, [vanish]);

  // 켜지고 꺼짐 — 꺼지면(화면 이탈 · 동작 줄이기 · 검색) 타이머 · 무대를 모두 걷는다. 걷는 일은
  // 정리(cleanup)에서 한다: 켜져 있던 동안의 정리가 꺼지는 순간 돈다.
  useEffect(() => {
    if (!active) return undefined;
    gate.current = new JumpJumpGate(Date.now());
    peerWait.current = false;
    schedule();
    return () => {
      clearTimer();
      gate.current = null;
      generation.current += 1;
      setRun(null);
    };
  }, [active, schedule, setRun]);

  // 목록 · 입력 · 키보드가 바뀌면 화면이 고정돼 있지 않다. 상대 메시지 도착이면 짧게 기다린다.
  const firstSignature = useRef(true);
  const lastPeer = useRef(peerCount);
  useEffect(() => {
    const prevPeer = lastPeer.current;
    lastPeer.current = peerCount;
    if (firstSignature.current) {
      firstSignature.current = false;
      return;
    }
    if (!gate.current) return;
    if (prevPeer !== null && peerCount !== null && peerCount > prevPeer) vanish(PEER_IDLE_MS);
    else vanish();
  }, [signature, peerCount, vanish]);

  // 앱이 뒤로 가면 바로 걷고, 돌아오면 다시 4초를 잰다.
  useEffect(() => {
    const sub = AppState.addEventListener('change', () => {
      if (gate.current) vanish();
    });
    return () => sub.remove();
  }, [vanish]);

  const api = useMemo<ScopeApi>(
    () => ({
      registerPerch: (key, entry) => {
        if (entry) perches.current.set(key, entry);
        else perches.current.delete(key);
      },
      setStage: (node) => {
        stage.current = node;
      },
      activity,
      run,
      onRunDone: () => {
        if (!runRef.current?.fleeing) gate.current?.finished();
        setRun(null);
      },
    }),
    [activity, run, setRun],
  );

  return { api, onScroll: activity, peerActivity };
}

export function JumpJumpScope({
  controller,
  style,
  children,
}: {
  controller: JumpJumpController;
  style?: ViewStyle;
  children: ReactNode;
}) {
  const { api } = controller;
  return (
    <JumpJumpContext.Provider value={api}>
      <View
        style={[styles.flex, style]}
        // 캡처 단계에서 보기만 한다 — false 를 돌려줘서 터치는 원래 받을 곳으로 간다.
        onStartShouldSetResponderCapture={() => {
          api.activity();
          return false;
        }}
        onMoveShouldSetResponderCapture={() => {
          api.activity();
          return false;
        }}
      >
        {children}
      </View>
    </JumpJumpContext.Provider>
  );
}

const PerchGroupContext = createContext<string | null>(null);

/** 한 메시지 행 — 안의 부품들이 같은 그룹(메시지 id)으로 묶인다. View 를 만들지 않는다. */
export function JumpPerchGroup({ id, children }: { id: string; children: ReactNode }) {
  return <PerchGroupContext.Provider value={id}>{children}</PerchGroupContext.Provider>;
}

/**
 * 요소에 다는 ref. 스코프나 그룹 밖(다른 화면)이면 undefined — ref 를 달지 않는다.
 */
export function useJumpPart(
  part: PerchPart,
  mine?: boolean,
): ((node: Measurable | null) => void) | undefined {
  const register = useContext(JumpJumpContext)?.registerPerch;
  const group = useContext(PerchGroupContext);
  const key = group === null ? null : part === 'bubble' ? group : `${group}:${part}`;
  const ref = useCallback(
    (node: Measurable | null) => {
      if (key === null || !register) return;
      register(key, node ? { part, node, ...(mine !== undefined && { mine }) } : null);
    },
    [register, key, part, mine],
  );
  return register && key !== null ? ref : undefined;
}

/** 목록 영역 위에 깐다. 목록과 같은 부모 안, 목록 **뒤에** 둔다(위에 그려지게). */
export function JumpJumpStage() {
  const api = useContext(JumpJumpContext);
  const setStage = api?.setStage;
  const ref = useCallback((node: View | null) => setStage?.(node), [setStage]);
  if (!api) return null;
  return (
    <View ref={ref} pointerEvents="none" style={styles.stage} collapsable={false}>
      {api.run ? <Sprite key={api.run.startedAt} run={api.run} onDone={api.onRunDone} /> : null}
    </View>
  );
}

function Sprite({ run, onDone }: { run: Run; onDone: () => void }) {
  const first = poseAt(run.plan, 0);
  const x = useSharedValue(first.x);
  const y = useSharedValue(first.y);
  const sx = useSharedValue(first.sx);
  const sy = useSharedValue(first.sy);
  const tilt = useSharedValue(first.tilt);
  const [frame, setFrame] = useState<MasticonFrame>(first.frame);
  const [bursts, setBursts] = useState<number[]>([]);

  useEffect(() => {
    let raf = 0;
    let shown: MasticonFrame = first.frame;
    let lit = '';
    const step = () => {
      const t = Date.now() - run.startedAt;
      const pose = poseAt(run.plan, t);
      x.value = pose.x;
      y.value = pose.y;
      sx.value = pose.sx;
      sy.value = pose.sy;
      tilt.value = pose.tilt;
      if (pose.frame !== shown) {
        shown = pose.frame;
        setFrame(pose.frame);
      }
      // 불꽃은 켜지고 꺼질 때만 다시 그린다 — 알갱이 움직임은 UI 스레드(withTiming)가 한다.
      const now = burstsAt(run.plan, t);
      const on = now.join(',');
      if (on !== lit) {
        lit = on;
        setBursts(now);
      }
      if (pose.done) onDone();
      else raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
    // 한 번의 등장(run) 동안 한 번만 돈다 — run 이 바뀌면 key 로 새로 붙는다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 배율은 발바닥 기준 — RN 은 가운데를 축으로 늘이므로, 배율만큼 가운데를 옮겨 발(몸 아래
  // 테두리 여백 위)을 발판에 붙인다. 자리는 기기 픽셀에 맞춰 반올림한다 — 반 픽셀에 걸치면 칸
  // 경계가 번져 흐릿해 보인다.
  const style = useAnimatedStyle(() => {
    const snap = (v: number) => Math.round(v * DENSITY) / DENSITY;
    return {
      transform: [
        { translateX: snap(x.value - SPRITE_BOX.width / 2) },
        {
          translateY: snap(
            y.value - (SPRITE_BOX.height / 2 - SPRITE_BOX.pad) * sy.value - SPRITE_BOX.height / 2,
          ),
        },
        { rotate: `${tilt.value}deg` },
        { scaleX: sx.value },
        { scaleY: sy.value },
      ],
    };
  });

  return (
    <>
      {bursts.map((i) => (
        <SparkBurst key={i} burst={run.plan.bursts[i]} />
      ))}
      <Animated.View style={[styles.sprite, style]} testID="jumpjump-masticon">
        {/* 회색(맨 아래가 상대 메시지)은 외곽선 없이 — 어느 말풍선과도 색이 달라 안 묻힌다. */}
        <MasticonSprite frame={frame} color={run.color} outline={run.plan.starterMine} />
      </Animated.View>
    </>
  );
}

/** 픽셀 불꽃 한 번 — 붙는 순간 0→1 로 타이머를 돌리고 알갱이가 그 값을 따라간다. */
function SparkBurst({ burst }: { burst: Burst }) {
  const progress = useSharedValue(0);
  useEffect(() => {
    progress.value = withTiming(1, { duration: BURST_MS[burst.kind], easing: Easing.linear });
  }, [burst.kind, progress]);
  // 별 · 연기는 몸 가운데쯤에서, 흙먼지 · 반짝이는 발밑에서 터진다.
  const originY = burst.kind === 'star' || burst.kind === 'poof' ? burst.y - 10 : burst.y - 1;
  return (
    <>
      {particlesOf(burst.kind).map((p, i) => (
        <Spark key={i} particle={p} x={burst.x} y={originY} progress={progress} />
      ))}
    </>
  );
}

function Spark({
  particle,
  x,
  y,
  progress,
}: {
  particle: Particle;
  x: number;
  y: number;
  progress: SharedValue<number>;
}) {
  const { dx, dy, size, gravity } = particle;
  const style = useAnimatedStyle(() => {
    // 6 단계로 끊어 움직인다 — 매끈하면 픽셀 그림 옆에서 혼자 튄다.
    const q = Math.floor(progress.value * 6) / 6;
    const out = 1 - (1 - q) * (1 - q);
    return {
      opacity: q < 0.5 ? 1 : q < 0.84 ? 0.6 : 0.25,
      transform: [
        { translateX: Math.round(x + dx * out - size / 2) },
        { translateY: Math.round(y + dy * out + gravity * q * q * 2 - size / 2) },
      ],
    };
  });
  return (
    <Animated.View
      style={[styles.spark, { width: size, height: size, backgroundColor: particle.color }, style]}
    />
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  stage: { position: 'absolute', left: 0, top: 0, right: 0, bottom: 0, overflow: 'hidden' },
  sprite: {
    position: 'absolute',
    left: 0,
    top: 0,
    width: SPRITE_BOX.width,
    height: SPRITE_BOX.height,
  },
  spark: { position: 'absolute', left: 0, top: 0 },
});
