import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Modal, Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { GestureHandlerRootView, type PanGesture } from 'react-native-gesture-handler';
import Animated from 'react-native-reanimated';

import { useSheetDragDismiss } from '@/components/use-sheet-drag-dismiss';
import { useSheetMotion } from '@/components/use-sheet-entrance';
import { useT } from '@/features/i18n/language-store';

/**
 * 바닥 시트의 **공통 껍데기** — 모든 바텀 시트가 모듈 연결 시트(`ModuleStatusOverlay`)와
 * 같은 움직임을 쓰게 한다(2026-09-29 지시): 어둠은 제자리에서 짙어지고, 시트만 아래에서
 * 260ms 로 올라와 200ms 로 내려간다(`useSheetMotion`). 그랩바를 끌어 닫는 것도 여기 있다.
 *
 * 예전엔 시트마다 RN `Modal` 의 `animationType="slide"` 를 썼다. 그건 모달 **전체**를
 * 밀어 올려서 뒤의 어둠까지 검은 판째 아래에서 올라왔고, 닫을 때도 시트마다 속도가 달랐다.
 *
 * ## 닫기는 두 갈래 모두 애니메이션을 탄다
 *
 * - 시트 안에서 닫기를 요청(백드롭 · 백 버튼 · 드래그 · 자식이 부르는 `close()`) →
 *   내려간 **뒤에** `onClose` 를 부른다. 그래서 부모가 `{open ? <Sheet/> : null}` 로
 *   조건부 렌더해도 뚝 사라지지 않는다.
 * - 부모가 `visible` 을 false 로 내림 → 내려간 뒤 모달을 치운다.
 *
 * ⚠️ 시트 안의 버튼은 부모의 `onClose` 를 직접 부르지 말고 children 에 넘어오는 `close()`
 * 를 불러라 — 직접 부르면 조건부 렌더 부모가 바로 언마운트해서 퇴장이 안 보인다.
 */
export interface BottomSheetApi {
  /**
   * 내려간 뒤 `onClose` 를 부른다. 여러 번 불려도 한 번만 돈다. `after` 를 주면 내려간 뒤
   * **onClose 보다 먼저** 부른다 — 부모의 동작이 아직 열린 상태(예: 선택된 행)를 읽어야 할 때.
   */
  close: (after?: () => void) => void;
  /** 그랩바(손가락 영역)에만 붙일 `GestureDetector` 제스처 — 아래로 끌면 닫힌다. */
  pan: PanGesture;
}

export interface BottomSheetModalProps {
  /** 부모가 여닫는 시트면 넘긴다. 조건부 렌더(열렸을 때만 마운트)면 생략 = 열림. */
  visible?: boolean;
  /** 닫기가 끝났을 때(내려간 뒤). */
  onClose: () => void;
  /**
   * 안에서 닫기를 **시작한 순간**(백드롭 · 백 버튼 · 드래그 · `close()`) 한 번 — 내려가는 200ms 동안
   * 늦게 온 결과가 닫히는 시트로 움직이면 안 되는 시트만 넘긴다(보내기 전 보안 확인 시트).
   * 부모가 `visible` 을 내린 닫기에서는 부르지 않는다.
   */
  onCloseStart?: () => void;
  /** 시트 본체. 카드 · 그랩바 · 내용은 시트마다 그린다. */
  children: (api: BottomSheetApi) => ReactNode;
  /** 시트 래퍼 스타일 — 예: `maxHeight: '80%'`(퍼센트는 이 래퍼가 가져야 풀린다). */
  sheetWrapStyle?: StyleProp<ViewStyle>;
  /** 백드롭(닫기)의 스크린리더 라벨. */
  closeLabel?: string;
  /** 백드롭 testID. */
  backdropTestID?: string;
  /** 모달 testID. */
  testID?: string;
  /**
   * iOS 전용 — 모달이 **완전히** 사라진 뒤. 닫자마자 피커 · 두 번째 모달을 띄우면 iOS 가
   * 조용히 버리므로(`useSheetActionLaunch`) 그런 시트만 넘긴다.
   */
  onDismiss?: () => void;
}

export function BottomSheetModal({
  visible = true,
  onDismiss,
  testID,
  ...rest
}: BottomSheetModalProps) {
  /**
   * 모달이 실제로 떠 있는지. `visible` 이 false 가 되어도 **닫히는 애니메이션이 끝날 때까지**
   * 붙들고 있어야 시트가 내려가는 모습이 보인다. 열 때는 바로 올린다.
   */
  const [shown, setShown] = useState(visible);
  if (visible && !shown) setShown(true);

  const onExited = useCallback(() => setShown(false), []);
  // 안드로이드 백 버튼도 같은 퇴장을 타게 — 몸통이 자기 `close` 를 여기 걸어 둔다.
  const closeRef = useRef<(() => void) | null>(null);

  return (
    <Modal
      visible={shown}
      transparent
      // 모달 자체는 움직이지 않는다 — 어둠은 제자리에서, 시트만 아래에서(위 주석).
      animationType="none"
      testID={testID}
      onRequestClose={() => closeRef.current?.()}
      onDismiss={onDismiss}
    >
      {/* 몸통은 열릴 때마다 새로 마운트된다 — 등장이 매번 처음부터 돈다. */}
      {shown ? (
        <SheetBody visible={visible} onExited={onExited} closeRef={closeRef} {...rest} />
      ) : null}
    </Modal>
  );
}

function SheetBody({
  visible,
  onExited,
  onClose,
  onCloseStart,
  children,
  sheetWrapStyle,
  closeLabel,
  backdropTestID,
  closeRef,
}: Omit<BottomSheetModalProps, 'visible' | 'onDismiss' | 'testID'> & {
  visible: boolean;
  onExited: () => void;
  closeRef: { current: (() => void) | null };
}) {
  const { scrimStyle, sheetStyle, onSheetLayout, animateOut } = useSheetMotion();
  // 안에서 닫기를 시작했으면(내려가는 동안) 더는 터치를 받지 않는다. 몸통은 열릴 때마다
  // 새로 마운트되므로 다음에 열면 다시 false 부터 시작한다.
  const [closing, setClosing] = useState(false);
  // `onCloseStart` 는 몸통마다 한 번 — 닫기가 여러 번 불려도(백 버튼 · 드래그 · 백드롭) 한 번만 알린다.
  const notifyCloseStart = useCallOnce(onCloseStart);
  const t = useT();

  const close = useCallback(
    (after?: () => void) => {
      notifyCloseStart();
      setClosing(true);
      animateOut(() => {
        onExited();
        after?.();
        onClose();
      });
    },
    [animateOut, onExited, onClose, notifyCloseStart],
  );
  // 백드롭 · 드래그 · 백 버튼용 — 인자 없이 부른다(이벤트 객체가 `after` 로 새지 않게).
  const closePlain = useCallback(() => close(), [close]);

  const { pan, sheetStyle: dragStyle } = useSheetDragDismiss(closePlain);

  useEffect(() => {
    closeRef.current = closePlain;
    return () => {
      if (closeRef.current === closePlain) closeRef.current = null;
    };
  }, [closePlain, closeRef]);

  // 부모가 visible 을 내린 경우 — 거꾸로 돌린 뒤 모달을 치운다(부모는 이미 닫았다고 안다).
  useEffect(() => {
    if (!visible) animateOut(onExited);
  }, [visible, animateOut, onExited]);

  return (
    /* RN `Modal` 은 별도 뷰 계층이라 앱 루트의 root view 가 닿지 않는다 — 제스처를 쓰려면
       여기서 한 번 더 감싸야 한다. */
    <GestureHandlerRootView style={styles.root}>
      {/* 내려가는 중에는 행 · 버튼 · 백드롭이 다시 눌리지 않게 한다. 안드로이드는 행 동작을
          바로 실행하므로(useSheetActionLaunch) 퇴장 중 재탭이 곧 동작 중복이었다(바로가기
          카드 두 장 전송, 연락처 피커 두 번).
          ⚠️ `pointerEvents` 는 일반 View 에 건다 — 안드로이드의 GestureHandlerRootView 는
          네이티브 컴포넌트라 이 prop 을 처리하지 않는다(unstable_forceActive 만 받는다). */}
      <View
        style={styles.root}
        pointerEvents={visible && !closing ? 'auto' : 'none'}
        // 처음부터 실제 뷰로 둔다 — 아니면 닫기가 시작되는 순간에야 네이티브 뷰가 생기면서
        // 스크림 · 시트가 그 아래로 옮겨진다(퇴장 애니메이션 중 계층 변경).
        collapsable={false}
      >
        <Animated.View style={[styles.scrim, scrimStyle]} />
        <Pressable
          style={styles.backdrop}
          onPress={closePlain}
          accessibilityRole="button"
          accessibilityLabel={closeLabel ?? t('Close', '닫기')}
          testID={backdropTestID}
        >
          {/* 바깥 = 등장·퇴장, 안쪽 = 손가락 드래그. 두 transform 이 한 View 에서 겹치면
            어느 한쪽이 덮어쓴다(`ModuleStatusOverlay` · `ActionSheet` 와 같은 구조). */}
          <Animated.View style={[sheetWrapStyle, sheetStyle]} onLayout={onSheetLayout}>
            <Animated.View style={[styles.dragLayer, dragStyle]}>
              {/* 시트 본체를 누른 것이 백드롭까지 올라가면 항목을 고르려다 닫힌다. */}
              <Pressable style={styles.shield} onPress={() => {}}>
                {children({ close, pan })}
              </Pressable>
            </Animated.View>
          </Animated.View>
        </Pressable>
      </View>
    </GestureHandlerRootView>
  );
}

/** 마운트마다 한 번만 `fn` 을 부르는 고정 함수 — `fn` 이 바뀌면 최신 것을 부른다. */
function useCallOnce(fn: (() => void) | undefined): () => void {
  const called = useRef(false);
  const latest = useRef(fn);
  useEffect(() => {
    latest.current = fn;
  });
  return useCallback(() => {
    if (called.current) return;
    called.current = true;
    latest.current?.();
  }, []);
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  // 어둠은 백드롭(누르는 면)과 **따로** 둔다 — 어둠만 서서히 짙어져야 해서 opacity 를 줄
  // 판이 필요한데, 백드롭에 주면 그 안의 시트까지 같이 투명해진다.
  scrim: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(0,0,0,0.55)' },
  backdrop: { flex: 1, justifyContent: 'flex-end' },
  // 래퍼가 maxHeight 를 가질 때 안쪽 카드가 그 안에서 줄어들 수 있게 한다.
  dragLayer: { flexShrink: 1 },
  shield: { flexShrink: 1 },
});
