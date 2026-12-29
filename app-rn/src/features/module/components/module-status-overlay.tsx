import { usePathname } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  Keyboard,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  Easing,
  FadeIn,
  FadeOut,
  Keyframe,
  interpolateColor,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withTiming,
} from 'react-native-reanimated';

import { useSheetDragDismiss } from '@/components/use-sheet-drag-dismiss';
import { useSheetMotion } from '@/components/use-sheet-entrance';

import { useSafeInsets } from '@/theme/use-safe-insets';

import { resolveOverlayTransition } from '@/features/chats/chats-selectors';
import {
  PixelMarkProgress,
  type PixelMarkStage,
} from '@/features/module/components/pixel-mark-progress';
import { useT } from '@/features/i18n/language-store';
import {
  setConnectSheetBusyProbe,
  useConnectSheetStore,
  type ConnectSheetKind,
} from '@/features/module/connect-sheet-store';
import { useSecretModuleStore } from '@/features/module/option-b/secret-module-store';
import { hapticLight, hapticSuccess } from '@/lib/haptics';
import { useAuthStore } from '@/store/auth-store';
import { useModuleStore } from '@/store/module-store';
import { fontFamily } from '@/theme';
import { redesignColors } from '@/theme/redesign';
import { dsColor, dsSheet } from '@/theme/design-system';

/**
 * 보안 모듈 연결 바텀시트 — 2026-08 목업(`모듈 연결`) + 2026-10 연결 단계 표시.
 *
 * 네 가지 내용을 **한 장의 시트**에서 바꿔 가며 그린다.
 *  - `connecting` · 신뢰 모듈을 찾아 연결을 시작함 → "Connecting to module" + `Hide`
 *  - `verifying` · 앵커 대조 통과, 상호 인증 · 키 수령 중 → "Verifying security" + `Hide`
 *  - `attached` · READY → 라임 마크 + "Security module connected" + 라임 `Confirm`
 *  - `detached` · READY 였다가 떨어짐 → 스피너 + "Loading Contacts..." + 어두운 ghost `Cancel`
 *
 * 무엇을 언제 보여 줄지는 `connect-sheet-store` 가 정한다 — 단계 신호를 받는 순서대로
 * 기록하고 단계마다 최소 노출 시간을 지킨다. 진행 시트를 다시 열지 않는 규칙(2026-08-31
 * "Loading Contacts 박스가 시도때도 없이 나타남" 회귀 방어)도 거기 있다.
 *
 * ## `detached` (QA 2026-10-16 사용자 캡처 · 10-17)
 *
 * 끊기면 스피너 + "Loading Contacts..." + "Please wait while we get things ready" + `Cancel`
 * — 사용자가 준 캡처의 문구 그대로다. 다 올라온 뒤 0.5초 보이고 스스로 내려가며, 그 사이
 * 다시 붙으면 0.5초를 채운 뒤 이어서 바뀐다(`connect-sheet-store` 의 "해제 안내" 주석).
 * 연결 시도마다가 아니라 **READY 에서 떨어질 때 한 번**만 뜬다.
 *
 * ## 높이를 고정한 이유
 *
 * 내용이 바뀔 때 시트 높이가 따라 바뀌면 화면 아래가 출렁인다. 마크 · 제목(두 줄) · 본문 ·
 * 버튼 자리를 모두 고정해, 어떤 내용이든 같은 높이에서 문구만 바뀐다. 제목이 두 줄을
 * 넘으면 글자를 줄여 맞춘다.
 *
 * ## 전환 순서
 *
 * 한꺼번에 바꾸지 않고 엇갈린다 — 기존 문구가 위로 빠지고(160ms) → 새 제목이 아래에서
 * 올라오고(240ms, 150ms 뒤) → 본문이 80ms 뒤따른다. 연결됨으로 넘어갈 때는 마크가 먼저
 * 튀어 오르고, 문구가 자리 잡은 뒤(380ms) 버튼이 라임으로 바뀐다.
 *
 * ## 자동 닫힘 (`attached`)
 *
 * 연결됨 시트는 다 보인 뒤 2초가 지나면 스스로 내려간다 (2026-10-20 사용자 지시 ·
 * `ATTACHED_AUTO_CLOSE_MS`, 타이머는 `connect-sheet-store`). 그 전에 `Confirm` · 백드롭 탭 ·
 * 그랩바 드래그로 먼저 닫을 수 있다. 한때(2026-10) `Confirm` 이 생기면서 자동 닫힘을
 * 뺐는데 — 손이 버튼으로 가는 사이 시트가 사라져 아래 화면을 누를 수 있어서 — 사용자가
 * 2초 자동 닫힘을 다시 원했다. 진행 시트(connecting · verifying)는 여전히 스스로 닫히지
 * 않는다.
 *
 * ## `Hide` 가 세션을 끊지 않는 이유
 *
 * 이 시트는 특정 화면이 띄운 모달이 아니라 `(app)/_layout` 에 상주하는 전역 오버레이다.
 * 여기서 세션을 끊어도 `useSecretModuleBootstrap` 의 자동 재연결이 곧바로 다시 붙어 시트만
 * 깜빡인다. 그래서 진행 중 `Hide` 는 **안내를 치우는** 동작이고 연결은 계속된다 — 다 붙으면
 * 시트 없이 성공 햅틱만 온다. 실제 해제는 설정의 "모듈 연결 해제" 가 담당한다.
 */

interface SheetCopy {
  /** Michroma 제목 — 한글 글리프가 없어 언어와 무관하게 영어. */
  title: string;
  body: string;
  bodyKo: string;
  action: string;
  actionKo: string;
  /** 라임 CTA 인가(연결 완료), 어두운 ghost 인가(진행 중 · 해제). */
  primary: boolean;
}

const SHEET_COPY: Record<ConnectSheetKind, SheetCopy> = {
  connecting: {
    title: 'Connecting to module',
    body: 'Keep the module attached to your phone',
    bodyKo: '모듈을 휴대폰에 붙여 두세요',
    action: 'Hide',
    actionKo: '숨기기',
    primary: false,
  },
  verifying: {
    title: 'Verifying security',
    body: 'Mutual authentication with your module',
    bodyKo: '모듈과 서로 인증하는 중이에요',
    action: 'Hide',
    actionKo: '숨기기',
    primary: false,
  },
  attached: {
    title: 'Security module connected',
    body: 'You can now securely view your messages.',
    bodyKo: '이제 메시지를 안전하게 볼 수 있어요.',
    action: 'Confirm',
    actionKo: '확인',
    primary: true,
  },
  detached: {
    title: 'Loading Contacts...',
    body: 'Please wait while we get things ready',
    bodyKo: '준비하는 동안 잠시만 기다려 주세요',
    action: 'Cancel',
    actionKo: '취소',
    primary: false,
  },
};

export { DETACHED_AUTO_CLOSE_MS } from '@/features/module/connect-sheet-store';

function pixelStage(kind: ConnectSheetKind): PixelMarkStage {
  if (kind === 'connecting') return 'connecting';
  if (kind === 'verifying') return 'verifying';
  return 'done';
}

export function ModuleStatusOverlay() {
  const sheet = useConnectSheetStore((s) => s.sheet);
  const close = useConnectSheetStore((s) => s.close);
  const exited = useConnectSheetStore((s) => s.exited);
  const enrollmentFlowActive = useSecretModuleStore((s) => s.enrollmentFlowActive);
  const signingOut = useAuthStore((s) => s.signingOut);

  // 다른 일을 하는 중인가 (2026-11-10 사용자 지시) — 자판이 올라와 있거나 메인 탭(채팅 · 친구 ·
  // 캘린더) 밖의 화면(프로필 수정 · 설정 · 채팅방 등)에 있으면 시트 대신 진동만 살짝 준다.
  const pathname = usePathname();
  const pathnameRef = useRef(pathname);
  useEffect(() => {
    pathnameRef.current = pathname;
  }, [pathname]);
  useEffect(() => {
    setConnectSheetBusyProbe(() => isBusyForModuleSheet(pathnameRef.current));
    return () => setConnectSheetBusyProbe(null);
  }, []);

  // READY 를 넘나드는 순간 — 렌더를 거치지 않고 받는 순서대로 넘긴다. 그 사이의
  // 이동(off→discovering→…)은 null 이라 떠 있는 시트를 건드리지 않는다.
  useEffect(
    () =>
      useModuleStore.subscribe((state, prev) => {
        const edge = resolveOverlayTransition(prev.status, state.status);
        if (edge === null || useConnectSheetStore.getState().suspended) return;
        // 시트를 고르기 전에 판단한다 — 시트가 열리며 자판을 내리면 판단이 바뀐다.
        const busy = edge === 'attached' && isBusyForModuleSheet(pathnameRef.current);
        useConnectSheetStore.getState().statusEdge(edge);
        // 붙은 순간만 손으로도 알린다 — 시트를 숨겼어도 온다. 떨어짐은 시트로 충분하고,
        // 경고 진동은 과하다. 다른 일을 하는 중이면 살짝만(앱이 뒤에 있으면 생략).
        if (edge !== 'attached') return;
        if (isAppAway()) return;
        if (busy) hapticLight();
        else hapticSuccess();
      }),
    [],
  );

  // 등록 · 기기 인수 화면은 자기 진행을 보여 준다 — 전역 진행 시트를 겹치지 않는다.
  useEffect(() => {
    if (enrollmentFlowActive) useConnectSheetStore.getState().cancelProgress();
  }, [enrollmentFlowActive]);
  // 시트는 이 오버레이가 떠 있는 동안만 기록한다. 로그아웃이 시작되거나 로그인 셸이 내려가면
  // 그 뒤에 늦게 도착하는 단계 · 경계를 모두 버린다 — 다음 로그인에 옛 시트가 뜨지 않게.
  useEffect(() => {
    useConnectSheetStore.getState().setSuspended(signingOut);
    if (signingOut) return;
    return () => useConnectSheetStore.getState().setSuspended(true);
  }, [signingOut]);

  if (!sheet) return null;
  const { id } = sheet;
  return (
    <ModuleStatusSheet
      key={id}
      kind={sheet.kind}
      visible={sheet.visible}
      onClose={() => close(id)}
      onExited={() => exited(id)}
    />
  );
}

/**
 * 앱이 뒤로 갔다(다른 앱 · 잠금). 'unknown'(iOS 시작 직후 · 테스트)은 앞에 있는 것으로 본다 —
 * 그때 시트를 막으면 첫 연결 시트가 사라진다.
 */
function isAppAway(): boolean {
  const state = AppState.currentState;
  return state === 'background' || state === 'inactive';
}

/** 모듈 시트를 띄워도 되는 메인 탭 화면 경로. 이 밖의 화면은 "다른 일을 하는 중" 이다. */
const MAIN_TAB_PATHS: ReadonlySet<string> = new Set(['/chats', '/friends', '/calendar']);

/** 자판이 떠 있거나, 앱이 앞에 없거나, 메인 탭 밖에 있으면 시트 대신 진동만 준다. */
export function isBusyForModuleSheet(pathname: string): boolean {
  if (isAppAway()) return true;
  if (Keyboard.isVisible()) return true;
  return !MAIN_TAB_PATHS.has(pathname);
}

// ── 전환 (위 "전환 순서" 주석) ──────────────────────────────────────────────

const TEXT_OUT = new Keyframe({
  0: { opacity: 1, transform: [{ translateY: 0 }] },
  100: { opacity: 0, transform: [{ translateY: -4 }], easing: Easing.in(Easing.cubic) },
}).duration(160);
const TITLE_IN = new Keyframe({
  0: { opacity: 0, transform: [{ translateY: 6 }] },
  100: { opacity: 1, transform: [{ translateY: 0 }], easing: Easing.out(Easing.cubic) },
})
  .duration(240)
  .delay(150);
const BODY_IN = new Keyframe({
  0: { opacity: 0, transform: [{ translateY: 6 }] },
  100: { opacity: 1, transform: [{ translateY: 0 }], easing: Easing.out(Easing.cubic) },
})
  .duration(240)
  .delay(230);
/** 마크가 픽셀 ↔ 스피너로 바뀔 때만 쓴다. 진행 단계 사이에서는 같은 마크가 이어진다. */
const MARK_IN = FadeIn.duration(200).delay(120);
const MARK_OUT = FadeOut.duration(160);

/** 연결됨으로 넘어갈 때 버튼이 바뀌기 시작하는 시점 — 문구가 자리 잡은 뒤. */
const BUTTON_DELAY_MS = 380;
const LABEL_OUT_MS = 120;
const LABEL_IN_MS = 180;

/**
 * 시트 몸통. 등장·퇴장은 채팅 생성 시트(`new-conversation`)와 같은 `useSheetMotion` —
 * 아래에서 260ms 로 올라오고 200ms 로 내려간다. 뒤 화면은 같은 진행도로 44% 어두워진다
 * (2026-10 목업).
 */
function ModuleStatusSheet({
  kind,
  visible,
  onClose,
  onExited,
}: {
  kind: ConnectSheetKind;
  visible: boolean;
  onClose: () => void;
  onExited: () => void;
}) {
  // 이 시트는 백드롭 맨 아래(flex-end)에 붙어 화면 내 내비바 위에 그대로 얹힌다.
  // 고정 paddingBottom 만으로는 버튼 내비 기기에서 확인 버튼이 가려진다(노트8).
  const insets = useSafeInsets();
  // 큰 글씨 설정에서도 높이는 내용과 무관하게 한 값으로 고정된다 — 기기 설정만 따른다.
  const { fontScale } = useWindowDimensions();
  const textScale = Math.min(fontScale, MAX_FONT_SCALE);
  // 그랩바를 아래로 끌면 닫힌다 — 다른 시트와 같은 임계값(훅).
  const { pan, sheetStyle: dragStyle } = useSheetDragDismiss(onClose);
  const { scrimStyle, sheetStyle, onSheetLayout, animateOut } = useSheetMotion();
  const reduceMotion = useReducedMotion();

  // 올라올 때 키보드를 내린다(2026-11-02 · 채팅 입력 중에 시트가 자동으로 올라오면 키보드와
  // 겹쳤다). 이 시트는 RN `Modal` 이 아니라 앱 화면 위에 얹힌 층이라 키보드가 그 **위**에
  // 그려진다. 시트가 떠 있는 동안은 백드롭이 화면을 덮어 어차피 입력할 수 없으므로 키보드만
  // 내리면 된다 — 쓰던 글은 입력창에 그대로 남는다.
  useEffect(() => {
    Keyboard.dismiss();
  }, []);

  // 닫기(버튼 · 백드롭 · 드래그 전부 onClose → visible=false)는 거꾸로 돌린 뒤 치운다.
  useEffect(() => {
    if (!visible) animateOut(onExited);
  }, [visible, animateOut, onExited]);

  // 처음 열린 내용은 시트와 함께 올라온다 — 등장 애니메이션은 내용이 **바뀐 뒤부터** 건다.
  const [openedAs] = useState(kind);
  const [changed, setChanged] = useState(false);
  if (!changed && kind !== openedAs) setChanged(true);
  const enter = changed && !reduceMotion;
  const leave = !reduceMotion;

  // 버튼 바탕 — 연결됨이면 라임, 아니면 어두운 ghost.
  const t = useT();
  const sheetCopy = SHEET_COPY[kind];
  const copy = {
    title: sheetCopy.title,
    body: t(sheetCopy.body, sheetCopy.bodyKo),
    action: t(sheetCopy.action, sheetCopy.actionKo),
    primary: sheetCopy.primary,
  };
  const primary = useSharedValue(copy.primary ? 1 : 0);
  useEffect(() => {
    const to = copy.primary ? 1 : 0;
    primary.set(
      reduceMotion
        ? to
        : withDelay(
            copy.primary ? BUTTON_DELAY_MS : 0,
            withTiming(to, { duration: 260, easing: Easing.inOut(Easing.cubic) }),
          ),
    );
  }, [copy.primary, reduceMotion, primary]);
  const actionBgStyle = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(
      primary.get(),
      [0, 1],
      [GHOST_BG, redesignColors.ctaBackground],
    ),
  }));

  // 버튼 라벨 — 앞 라벨이 다 빠진 **뒤에** 새 라벨로 바꿔 끼운다. 퇴장 · 등장 애니메이션을
  // 따로 걸면 앞 라벨의 퇴장 설정이 그 라벨의 마지막 렌더 값으로 굳어서, 연결됨이 아닌 곳
  // (해제 안내)으로 갈 때도 늦게 빠지며 새 라벨과 겹쳤다(Codex 리뷰).
  const [label, setLabel] = useState({ text: copy.action, primary: copy.primary });
  const labelOpacity = useSharedValue(1);
  const labelStale = label.text !== copy.action || label.primary !== copy.primary;
  useEffect(() => {
    if (!labelStale) {
      // 바꾸러 가던 중에 원래 내용으로 돌아왔다 — 흐려지던 라벨을 되살린다.
      labelOpacity.set(withTiming(1, { duration: LABEL_IN_MS }));
      return;
    }
    // 연결됨으로 갈 때만 문구가 자리 잡기를 기다린다.
    const fadeAt = copy.primary && !reduceMotion ? BUTTON_DELAY_MS : 0;
    const swapAt = reduceMotion ? 0 : fadeAt + LABEL_OUT_MS + 20;
    if (!reduceMotion) {
      labelOpacity.set(withDelay(fadeAt, withTiming(0, { duration: LABEL_OUT_MS })));
    }
    const id = setTimeout(() => {
      setLabel({ text: copy.action, primary: copy.primary });
      labelOpacity.set(reduceMotion ? 1 : withTiming(1, { duration: LABEL_IN_MS }));
    }, swapAt);
    return () => clearTimeout(id);
  }, [labelStale, copy.action, copy.primary, reduceMotion, labelOpacity]);
  const labelStyle = useAnimatedStyle(() => ({ opacity: labelOpacity.get() }));

  const markFamily = kind === 'detached' ? 'spinner' : 'pixel';

  // 바깥(시트 위쪽)을 누르면 닫힌다.
  //
  // ⚠️ 탭을 받으려면 화면을 덮어야 해서, 예전 `pointerEvents="box-none"` 처럼
  // 아래 화면으로 탭이 통과하지는 않는다. 대신 아무 데나 한 번 누르면 시트가
  // 사라지므로 삼켜지는 탭은 그 한 번뿐이다 — 시트가 떠 있는 줄 모르고 두 번
  // 헛손질하는 일은 없다.
  return (
    <Pressable
      style={styles.backdrop}
      testID="module-status-backdrop"
      accessibilityRole="button"
      accessibilityLabel={t('Close', '닫기')}
      onPress={onClose}
    >
      <Animated.View pointerEvents="none" style={[styles.scrim, scrimStyle]} />
      {/* 바깥 = 등장·퇴장, 안쪽 = 손가락 드래그. 두 transform 이 한 View 에서 겹치면
          어느 한쪽이 덮어쓴다(`action-sheet` 와 같은 구조). */}
      <Animated.View style={sheetStyle} onLayout={onSheetLayout}>
        <Animated.View style={dragStyle}>
          {/* 시트 본체를 누른 것이 백드롭까지 올라가면 문구를 읽다가 닫힌다. */}
          <Pressable
            testID="module-status-sheet"
            onPress={() => {}}
            style={[styles.sheet, { paddingBottom: SHEET_PADDING_BOTTOM + insets.bottom }]}
          >
            <GestureDetector gesture={pan}>
              <View
                style={styles.handleArea}
                collapsable={false}
                testID="module-status-sheet-handle"
              >
                <View style={styles.handle} />
              </View>
            </GestureDetector>

            <View style={styles.markSlot} testID={`module-status-mark-${kind}`}>
              <Animated.View
                key={markFamily}
                entering={enter ? MARK_IN : undefined}
                exiting={leave ? MARK_OUT : undefined}
                style={styles.layer}
              >
                {markFamily === 'pixel' ? (
                  <PixelMarkProgress
                    stage={pixelStage(kind)}
                    width={MARK_WIDTH}
                    height={MARK_HEIGHT}
                    color={redesignColors.lime}
                  />
                ) : (
                  // QA 캡처의 회색 바퀴살 스피너 (8월에 지운 진행 시트와 같은 모양).
                  <View style={styles.spinnerScale}>
                    <ActivityIndicator size="large" color={SPINNER} />
                  </View>
                )}
              </Animated.View>
            </View>

            <View
              style={[styles.titleSlot, { height: TITLE_LINE_HEIGHT * 2 * textScale }]}
              testID="module-status-title-slot"
            >
              <Animated.View
                key={kind}
                entering={enter ? TITLE_IN : undefined}
                exiting={leave ? TEXT_OUT : undefined}
                style={styles.layer}
              >
                <Text
                  style={[styles.title, copy.primary && styles.titleLime]}
                  numberOfLines={2}
                  adjustsFontSizeToFit
                  maxFontSizeMultiplier={MAX_FONT_SCALE}
                >
                  {copy.title}
                </Text>
              </Animated.View>
            </View>

            <View
              style={[
                styles.bodySlot,
                { height: BODY_LINE_HEIGHT * (textScale > 1.15 ? 2 : 1) * textScale },
              ]}
              testID="module-status-body-slot"
            >
              <Animated.View
                key={kind}
                entering={enter ? BODY_IN : undefined}
                exiting={leave ? TEXT_OUT : undefined}
                style={styles.layer}
              >
                <Text
                  style={[styles.body, copy.primary && styles.bodyLime]}
                  numberOfLines={2}
                  maxFontSizeMultiplier={MAX_FONT_SCALE}
                >
                  {copy.body}
                </Text>
              </Animated.View>
            </View>

            <Pressable
              testID="module-status-sheet-action"
              accessibilityRole="button"
              accessibilityLabel={copy.action}
              onPress={onClose}
              style={styles.action}
            >
              <Animated.View style={[styles.actionBg, actionBgStyle]} />
              <Animated.View style={[styles.layer, labelStyle]}>
                <Text
                  style={[styles.actionLabel, label.primary && styles.actionLabelPrimary]}
                  maxFontSizeMultiplier={MAX_FONT_SCALE}
                >
                  {label.text}
                </Text>
              </Animated.View>
            </Pressable>
          </Pressable>
        </Animated.View>
      </Animated.View>
    </Pressable>
  );
}

/** 목업 실측값 — 시트 안에서만 쓰는 색이라 공용 토큰으로 올리지 않았다. */
/** 목업의 시트 아래 여백. 기기 안전영역(내비바)은 여기에 더해서 쓴다. */
const SHEET_PADDING_BOTTOM = 36;
/** 브랜드 마크 크기 (`OnboardingPixelMark` 와 같은 62×65). */
const MARK_WIDTH = 62;
const MARK_HEIGHT = 65;
const TITLE_LINE_HEIGHT = 30;
const BODY_LINE_HEIGHT = 18;
/** 고정 자리에 들어가야 하므로 글씨 확대를 이 배율에서 멈춘다. */
const MAX_FONT_SCALE = 1.3;

/** 진행 · 떨어짐 제목은 연결됨(라임)보다 한 단계 죽은 흰색이다. */
const TITLE_MUTED = dsColor.neutral.n300;
/** ghost 버튼 바탕 — 시트(#232321)보다 한 단계 밝다. */
const GHOST_BG = dsColor.neutral.n600;
/** 뒤 화면을 어둡게 하는 정도 (목업 실측 ≈ 44%). */
const SCRIM = 'rgba(0, 0, 0, 0.44)';
/** 떨어짐 스피너 — QA 캡처의 회색. */
const SPINNER = dsColor.neutral.n400;

const styles = StyleSheet.create({
  // 터치를 받는 전체 덮개. 색은 아래 scrim 이 시트와 같은 진행도로 입힌다.
  backdrop: { ...StyleSheet.absoluteFill, justifyContent: 'flex-end' },
  scrim: { ...StyleSheet.absoluteFill, backgroundColor: SCRIM },
  // 바깥 모양은 Figma `Bottom Sheet`(2419:6975) — 4 + 그랩 면적 위 8 = 손잡이까지 12.
  sheet: {
    backgroundColor: dsSheet.background,
    borderTopLeftRadius: dsSheet.topRadius,
    borderTopRightRadius: dsSheet.topRadius,
    paddingTop: 4,
    // 실제 하단 여백 = 이 값 + 안전영역 inset (위 주석 참고).
    paddingBottom: SHEET_PADDING_BOTTOM,
    paddingHorizontal: 20,
    alignItems: 'center',
  },
  // 그랩바를 감싸는 손가락 면적 — 바 자체(4pt)만으로는 잡기 어렵다.
  handleArea: { alignSelf: 'stretch', alignItems: 'center', paddingVertical: 8 },
  handle: dsSheet.handle,

  // 바뀌는 내용은 고정 자리 안에 겹쳐 그린다 — 나가는 것과 들어오는 것이 잠깐 같이 있다.
  layer: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
  markSlot: { alignSelf: 'stretch', height: MARK_HEIGHT, marginTop: 30 },
  spinnerScale: { transform: [{ scale: 1.7 }] },
  titleSlot: { alignSelf: 'stretch', marginTop: 20 },
  bodySlot: { alignSelf: 'stretch', marginTop: 16 },

  title: {
    color: TITLE_MUTED,
    fontSize: 24,
    lineHeight: TITLE_LINE_HEIGHT,
    fontFamily: fontFamily.display,
    textAlign: 'center',
  },
  titleLime: { color: redesignColors.lime },
  body: {
    color: redesignColors.onDarkSecondary,
    fontSize: 13,
    lineHeight: BODY_LINE_HEIGHT,
    fontFamily: fontFamily.regular,
    textAlign: 'center',
  },
  bodyLime: { color: redesignColors.lime },

  action: {
    marginTop: 30,
    alignSelf: 'stretch',
    height: 44,
    borderRadius: 8,
    overflow: 'hidden',
  },
  actionBg: { ...StyleSheet.absoluteFill, backgroundColor: GHOST_BG },
  actionLabel: { color: redesignColors.onDarkPrimary, fontSize: 13, fontFamily: fontFamily.medium },
  actionLabelPrimary: { color: redesignColors.ctaText, fontFamily: fontFamily.semibold },
});
