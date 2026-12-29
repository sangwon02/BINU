/**
 * 채팅 목록 행 스와이프 액션 — 왼쪽으로 밀면 [Pin | Unpin]/[Leave] 가 드러난다 (카톡식).
 * 2026-09-29 목업: 영어 라벨 · 어두운 Pin · 빨간 Leave.
 *
 * ## 설계 메모
 *
 * - **방향**: 왼쪽으로만. 오른쪽 스와이프는 비워 둔다 — 나중에 다른 액션을 넣더라도
 *   지금 양쪽을 다 쓰면 오작동 여지만 커진다.
 * - **활성화 조건**: `activeOffsetX` 로 가로 이동이 확실할 때만 잡는다. 세로 스크롤
 *   중에 손가락이 기울었다고 액션이 열리면 목록을 쓰기가 괴로워진다.
 * - **열린 채 유지**: 임계값을 넘겨 손을 떼면 열린 상태로 스냅한다. 버튼을 누르거나
 *   행을 탭하면 닫힌다. 카톡과 같은 감각.
 * - **나가기는 파괴적**: 여기서는 콜백만 부르고, 확인창은 호출부가 띄운다. 이 컴포넌트가
 *   Alert 까지 들고 있으면 문구를 방 종류별로 바꿀 수가 없다.
 * - **빠르게 쓸면 탭 전환** (2026-10-17): `onFling` 이 있으면 손을 뗀 순간의 속도로
 *   가른다 — 천천히 밀면 위 액션, 빠르게 쓸면 행은 닫힌 채로 목록 탭이 넘어간다
 *   (`chat-list-swipe`). 이미 열린 행을 쓸어 닫는 건 탭 전환이 아니다.
 *
 * reanimated worklet 에서 JS 콜백을 부를 때는 `runOnJS` 가 필요하다.
 *
 * React Compiler 의 `react-hooks/immutability` 규칙은 · reanimated sharedValue.value
 * 를 · state mutation 으로 오인한다 (worklet + JS 브릿지라 실제로는 안전). 파일 전체
 * 에 disable — 이 파일은 · 처음부터 · sharedValue 만 조작한다.
 */
/* eslint-disable react-hooks/immutability */

import { useEffect, type ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';

import { useT } from '@/features/i18n/language-store';
import { tabFlingDirection, type TabFlingDirection } from '@/features/chats/chat-list-swipe';
import { fontFamily } from '@/theme';
import { redesignColors } from '@/theme/redesign';
import { dsColor } from '@/theme/design-system';

/**
 * 목록 accordion · 한 번에 · 한 행만 · 스와이프 상태 유지. 새 행이 열리면 · 이전 행
 * close 를 호출해 · 되돌린다. Module-level singleton · 목록 크기와 무관하게 O(1).
 */
let activeCloseFn: (() => void) | null = null;
function requestOpen(closeFn: () => void): void {
  if (activeCloseFn !== null && activeCloseFn !== closeFn) {
    activeCloseFn();
  }
  activeCloseFn = closeFn;
}
function unregister(closeFn: () => void): void {
  if (activeCloseFn === closeFn) activeCloseFn = null;
}

/**
 * 열려 있는 행이 있으면 닫는다 — 목록의 빈 영역을 탭하거나 스크롤을 시작할 때
 * (2026-09-29 목업 "목록의 빈 영역을 탭하면 열린 액션 버튼 닫힘").
 */
export function closeOpenSwipeRow(): void {
  const close = activeCloseFn;
  activeCloseFn = null;
  close?.();
}

/** 버튼 두 개가 드러나는 폭. */
const ACTION_WIDTH = 152;
/** 이 거리를 넘겨 손을 떼면 열린 채로 스냅. */
const OPEN_THRESHOLD = 56;
/** 세로 스크롤과 구분하기 위한 가로 활성화 임계값. */
const ACTIVE_OFFSET_X = 12;

export interface SwipeableChatRowProps {
  children: ReactNode;
  pinned: boolean;
  onTogglePin: () => void;
  onLeave: () => void;
  /** 행 위에서 빠르게 쓸었을 때 — 목록 탭 넘기기. 없으면 예전처럼 행 액션만 있다. */
  onFling?: (direction: TabFlingDirection) => void;
  /** 테스트에서 이 행의 스와이프를 집어 들 이름(`getByGestureTestId`). */
  gestureTestId?: string;
}

export function SwipeableChatRow({
  children,
  pinned,
  onTogglePin,
  onLeave,
  onFling,
  gestureTestId,
}: SwipeableChatRowProps) {
  const t = useT();
  const translateX = useSharedValue(0);
  const startX = useSharedValue(0);
  // worklet 안에서는 JS 함수를 직접 부르지 못한다 — 켜짐 여부는 값으로, 호출은 runOnJS 로.
  const flingEnabled = onFling !== undefined;
  const emitFling = (direction: TabFlingDirection) => onFling?.(direction);
  // Plain arrow · React Compiler 의 immutability 규칙은 · useCallback/useMemo 로
  // 감싸면 sharedValue mutation 을 error 로 잡지만 · plain arrow 는 gesture callback
  // 과 같은 취급이라 통과. singleton 참조는 · 매 렌더 새 close 지만 · 실제 open 순간
  // 의 close 로 등록되므로 · 동작에는 문제 없다 (unregister 는 언마운트 시 최초
  // 렌더의 close 참조가 남을 수 있지만 · 이 컴포넌트는 목록에서 mount 후 재렌더는
  // props 변화 정도라 · 실용상 stale 참조 리스크 없다).
  const close = () => {
    translateX.value = withTiming(0, { duration: 140 });
  };

  useEffect(() => {
    // 언마운트 시 · singleton 에서 · 자신 등록 해제 (stale 참조 방지).
    return () => unregister(close);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pan = Gesture.Pan()
    .activeOffsetX([-ACTIVE_OFFSET_X, ACTIVE_OFFSET_X])
    .failOffsetY([-12, 12])
    .onBegin(() => {
      startX.value = translateX.value;
    })
    .onUpdate((event) => {
      // 왼쪽(-)으로만. 오른쪽으로 당겨도 0 을 넘지 않게 잡아 둔다.
      const next = startX.value + event.translationX;
      translateX.value = Math.min(0, Math.max(-ACTION_WIDTH, next));
    })
    .onEnd((event) => {
      const fling =
        flingEnabled && startX.value === 0
          ? tabFlingDirection(event.translationX, event.velocityX, event.velocityY)
          : null;
      if (fling !== null) {
        translateX.value = withSpring(0, { damping: 20, stiffness: 220 });
        runOnJS(unregister)(close);
        runOnJS(emitFling)(fling);
        return;
      }
      const shouldOpen = translateX.value < -OPEN_THRESHOLD;
      translateX.value = withSpring(shouldOpen ? -ACTION_WIDTH : 0, {
        damping: 20,
        stiffness: 220,
      });
      if (shouldOpen) runOnJS(requestOpen)(close);
      else runOnJS(unregister)(close);
    });
  if (gestureTestId !== undefined) pan.withTestId(gestureTestId);

  const rowStyle = useAnimatedStyle(() => ({ transform: [{ translateX: translateX.value }] }));

  const tapToClose = Gesture.Tap().onEnd((_event, success) => {
    // 열려 있을 때 행을 탭하면 먼저 닫는다 — 열린 상태에서 방이 열려 버리면
    // 돌아왔을 때 액션이 열린 채 남아 혼란스럽다.
    if (success && translateX.value !== 0) runOnJS(close)();
  });

  return (
    <View style={styles.container}>
      <View style={styles.actions} pointerEvents="box-none">
        <ActionButton
          label={pinned ? t('Unpin', '고정 해제') : t('Pin', '고정')}
          testID="chat-row-pin"
          style={styles.pinButton}
          textStyle={styles.pinLabel}
          onPress={() => {
            close();
            onTogglePin();
          }}
        />
        <ActionButton
          label={t('Leave', '나가기')}
          testID="chat-row-leave"
          style={styles.leaveButton}
          textStyle={styles.leaveLabel}
          onPress={() => {
            close();
            onLeave();
          }}
        />
      </View>
      <GestureDetector gesture={Gesture.Simultaneous(pan, tapToClose)}>
        <Animated.View style={[styles.row, rowStyle]}>{children}</Animated.View>
      </GestureDetector>
    </View>
  );
}

function ActionButton({
  label,
  testID,
  style,
  textStyle,
  onPress,
}: {
  label: string;
  testID: string;
  style: object;
  textStyle: object;
  onPress: () => void;
}) {
  const tap = Gesture.Tap().onEnd((_event, success) => {
    if (success) runOnJS(onPress)();
  });
  return (
    <GestureDetector gesture={tap}>
      <View
        style={[styles.action, style]}
        accessibilityRole="button"
        accessibilityLabel={label}
        testID={testID}
      >
        <Text style={[styles.actionLabel, textStyle]}>{label}</Text>
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  container: { position: 'relative' },
  // ⚠️ 이 배경은 **반드시 불투명**하고 목록 배경과 같은 색이어야 한다. 밑에 깔린
  // 액션 버튼을 가리는 뚜껑이라서, 투명하면 밀지 않아도 [고정]/[나가기] 가 비쳐
  // 보인다. 예전엔 #111111 이었는데 목록 배경이 검정(#000000)이라 행마다 미묘하게
  // 밝은 띠가 보였다 — 리디자인 배경 토큰으로 맞춘다.
  row: { backgroundColor: redesignColors.background },
  actions: {
    position: 'absolute',
    right: 0,
    top: 0,
    bottom: 0,
    width: ACTION_WIDTH,
    flexDirection: 'row',
  },
  action: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  actionLabel: { fontSize: 15, fontFamily: fontFamily.semibold },
  pinButton: { backgroundColor: redesignColors.surface },
  pinLabel: { color: redesignColors.onDarkPrimary },
  // 나가기만 빨강을 유지한다. 파괴적 동작이라 라임(강조)으로 칠하면 "좋은 것" 처럼
  // 읽히고, 고정 버튼과 색이 같아지면 손가락이 미끄러졌을 때 되돌릴 수가 없다.
  // 목업 실측 빨강 — 채팅 설정 시트의 Leave Chat 글자와 같은 값.
  leaveButton: { backgroundColor: dsColor.accent.red.a500 },
  leaveLabel: { color: redesignColors.onDarkPrimary },
});
