import { type RefObject, useContext, useEffect, useRef, useState } from 'react';
import type {
  LayoutChangeEvent,
  NativeScrollEvent,
  NativeSyntheticEvent,
  ScrollView,
} from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';

import { useKeyboardLift } from '@/features/chats/use-composer-bottom-inset';

/** 포커스된 칸 아래로 남길 여백 — 칸이 자판 윗변에 딱 붙지 않게. */
const FIELD_GAP = 24;

interface FieldRect {
  top: number;
  bottom: number;
}

/** 이 훅이 자판 때문에 스크롤한 칸과 그 위치 — 자판이 내려가면 이걸 되돌린다. */
interface AutoScroll<K extends string> {
  key: K;
  y: number;
}

/**
 * 마지막으로 안 스크롤 위치. `settled` 면 그 자리에 멈춘 값(끌기 끝 · 관성 끝 · 이 훅의 scrollTo)이고,
 * 아니면 끌기를 시작할 때 잰 값이라 손가락이 어디까지 옮겼는지는 모른다.
 */
interface ScrollOffset {
  y: number;
  settled: boolean;
}

type ScrollEvent = NativeSyntheticEvent<NativeScrollEvent>;

/**
 * 칸 묶음(과 함께 보일 것)이 높이 `viewport` 인 영역 안에 들어오는 최소 스크롤. 0 이하면 스크롤할
 * 필요가 없다. 칸을 아직 재지 않았으면 `undefined`.
 */
function revealOffset<K extends string>(
  key: K,
  viewport: number,
  fieldRects: Partial<Record<K, FieldRect>>,
  actionBottoms: Partial<Record<K, number>>,
  alsoReveal: K | undefined,
): number | undefined {
  const field = fieldRects[key];
  if (field === undefined) return undefined;
  // 칸 바닥이 보이는 최소 스크롤.
  const fieldY = field.bottom + FIELD_GAP - viewport;
  // 함께 보일 것 — 그 칸의 버튼, 화면 단위 안내(높이가 있을 때만). 더 아래 있는 쪽까지.
  const reveal = alsoReveal === undefined ? undefined : fieldRects[alsoReveal];
  const extraBottoms = [
    actionBottoms[key],
    reveal !== undefined && reveal.bottom > reveal.top ? reveal.bottom : undefined,
  ].filter((b): b is number => b !== undefined);
  if (extraBottoms.length === 0) return fieldY;
  // 더 올리되 칸 윗변(field.top)을 넘기지는 않는다 — 영역이 좁으면 칸이 우선.
  return Math.max(fieldY, Math.min(Math.max(...extraBottoms) + FIELD_GAP - viewport, field.top));
}

export interface KeyboardFieldScroll<K extends string> {
  /**
   * 자판에 가린 높이(하단 안전영역 제외). 스크롤 영역의 `marginBottom` 으로 주거나, 스크롤
   * 영역 아래에 붙은 버튼 묶음의 `marginBottom` 으로 줘서 묶음째 자판 위로 올린다 — 어느
   * 쪽이든 스크롤 영역이 그만큼 줄어든다. 자판이 닫히면 0 이라 닫힌 화면은 그대로다.
   */
  bottomPadding: number;
  /** 스크롤 영역(ScrollView)의 onLayout — 보이는 높이를 기억한다. */
  onViewportLayout: (e: LayoutChangeEvent) => void;
  /** 칸을 감싼 View 의 onLayout — 스크롤 내용 기준 위·아래 좌표를 기억한다. */
  fieldLayout: (key: K) => (e: LayoutChangeEvent) => void;
  /**
   * 그 칸에 입력한 **직후 누를 버튼**을 감싼 View 의 onLayout. 등록하면 칸에 포커스가 갈 때
   * 이 버튼까지 자판 위로 보이게 더 올린다 — 단 칸 윗변이 화면 위로 밀려나지 않는 데까지만.
   */
  actionLayout: (key: K) => (e: LayoutChangeEvent) => void;
  fieldFocus: (key: K) => () => void;
  fieldBlur: () => void;
  /**
   * 스크롤 영역의 `onScrollBeginDrag`. 사용자가 직접 끌면 이 훅이 한 스크롤은 잊는다 — 자판이
   * 내려갈 때 사용자가 옮겨 놓은 자리로 되돌리지 않고, 내용 범위를 넘는 만큼만 당긴다(훅 주석).
   * 안 물리면 직접 끈 뒤에도 되돌린다. 이벤트의 위치 · 내용 높이도 기억한다.
   */
  onScrollBeginDrag: (e?: ScrollEvent) => void;
  /**
   * 스크롤 영역의 `onScrollEndDrag` · `onMomentumScrollEnd` — 끈 뒤 멈춘 자리를 기억한다. 둘 다
   * 물려야 자판이 내려갈 때 긴 화면에서도 범위를 넘는 만큼만 정확히 당긴다. 안 물리면 끌기를 시작한
   * 자리밖에 몰라서, 닫힌 영역에 내용이 다 들어가는 화면(맨 위만 올바른 자리)에서만 당긴다.
   */
  onScrollEndDrag: (e?: ScrollEvent) => void;
  onMomentumScrollEnd: (e?: ScrollEvent) => void;
  /**
   * 스크롤 영역의 `onContentSizeChange` — 내용 높이를 기억한다. 안 물리면 끌기 이벤트에 실린
   * 내용 높이를 쓴다(끈 뒤 오류 줄이 생겨 내용이 커졌으면 조금 더 당길 수 있다).
   */
  onContentSizeChange: (width: number, height: number) => void;
}

export interface KeyboardFieldScrollOptions<K extends string> {
  /**
   * 어느 칸에 포커스가 있든 함께 자판 위로 올릴 묶음(화면 단위 안내 등). 높이가 0 이면(안내가
   * 없으면) 없는 것으로 친다. 포커스된 칸 묶음이 먼저다 — 둘이 한 영역에 다 안 들어가면 칸 묶음의
   * 윗변이 영역 위로 밀려나지 않는 데까지만 올린다.
   */
  alsoReveal?: K;
}

/**
 * 자판에 입력칸이 가리지 않게 하는 스크롤 화면용 훅.
 *
 * 이 앱은 자판이 올라와도 창이 줄어들지 않는다(iOS 는 원래 그렇고, 안드로이드도
 * edge-to-edge 라 `adjustResize` 가 먹지 않는다 — `useKeyboardLift` 주석 참고).
 * 그래서 두 플랫폼 모두 같은 길로 간다:
 *   1. 자판 높이만큼 스크롤 영역 아래에 여백(marginBottom)을 둬 영역을 줄이고 — 영역 아래에
 *      버튼 줄이 붙은 화면(가입)은 그 줄에 여백을 둬 버튼째 자판 위로 올린다
 *   2. 포커스된 칸의 바닥이 영역 안에 들어오도록 스크롤한다.
 *
 * 스크롤 내용 끝에는 FIELD_GAP 이상의 여백(또는 아래 내용)이 있어야 한다 — 모자라면 iOS 는
 * 내용 끝을 넘겨 스크롤한 채 멈춘다(scrollTo 를 내용 범위로 자르지 않는다).
 *
 * 자판이 내려가면 이 훅이 한 스크롤을 되돌린다 — 자판이 닫힌 영역 높이로 같은 계산을 다시 한
 * 자리로 간다(내용이 영역에 다 들어가는 화면이면 맨 위 0). iOS(Fabric)는 영역이 다시 커져도
 * 스크롤 위치를 내용 범위로 자르지 않아서, 그냥 두면 아래가 빈 채 제목이 잘려 있다(사용자가
 * 끌어야 돌아온다). 사용자가 자판이 떠 있는 동안 직접 끌었으면(`onScrollBeginDrag`) 그 자리로
 * 되돌리지 않는다 — 긴 화면에서 사용자가 옮겨 놓은 자리를 빼앗지 않는다. 다만 그 자리가 닫힌
 * 영역의 내용 범위(내용 높이 − 닫힌 영역 높이)를 넘으면 끝까지만 당긴다 — 짧은 화면은 맨 위 0 이
 * 유일한 자리라, 안 당기면 위와 같이 제목이 잘린 채 남는다.
 *
 * 스크롤 영역에 물릴 것: `onLayout`(onViewportLayout) · `onScrollBeginDrag` 는 꼭. 끈 뒤 당기기를
 * 긴 화면에서도 정확히 하려면 `onScrollEndDrag` · `onMomentumScrollEnd` · `onContentSizeChange` 도
 * (안 물리면 짧은 화면에서만 당긴다 — 각 항목 주석).
 *
 * 루트가 `SafeAreaView edges={['bottom']}` 이라 하단 안전영역은 이미 비워져 있다 —
 * 자판 높이(화면 바닥 기준)에서 그만큼 뺀다.
 *
 * 칸 감싼 View 에는 `onFocus`/`onBlur` 를 직접 달아도 된다 — TextInput 의 focus/blur 는
 * 버블링 이벤트라(두 플랫폼 뷰 설정 모두 `bubbled: 'onFocus'`) 안쪽 칸에서 올라온다.
 * `onFocus` 를 받지 않는 공용 입력칸(`FormField`)을 쓰는 화면이 이 길로 간다.
 */
export function useKeyboardFieldScroll<K extends string>(
  scrollRef: RefObject<ScrollView | null>,
  { alsoReveal }: KeyboardFieldScrollOptions<K> = {},
): KeyboardFieldScroll<K> {
  const insets = useContext(SafeAreaInsetsContext);
  const { keyboardLift } = useKeyboardLift();
  // ref 가 아니라 state 다 — 반환 객체에 ref 가 섞이면 React Compiler 가 렌더 중 접근으로 본다.
  const [fieldRects, setFieldRects] = useState<Partial<Record<K, FieldRect>>>({});
  const [actionBottoms, setActionBottoms] = useState<Partial<Record<K, number>>>({});
  const [viewportHeight, setViewportHeight] = useState(0);
  // 자판이 닫혀 있을 때 잰 영역 높이 — 자판이 내려갈 때 되돌릴 자리를 이 높이로 계산한다.
  const [restViewportHeight, setRestViewportHeight] = useState(0);
  const [focused, setFocused] = useState<K | null>(null);
  // 효과 · 이벤트 핸들러에서만 읽고 쓴다(렌더 중 접근 없음).
  const autoScrollRef = useRef<AutoScroll<K> | null>(null);
  // 자판이 떠 있는 동안 사용자가 직접 끌었다 — 자판이 내려가면 내용 범위로만 자른다.
  const draggedRef = useRef(false);
  const offsetRef = useRef<ScrollOffset | null>(null);
  const contentHeightRef = useRef<number | null>(null);

  const bottomPadding = Math.max(0, keyboardLift - (insets?.bottom ?? 0));

  useEffect(() => {
    if (keyboardLift === 0 || focused === null || viewportHeight === 0) return;
    const y = revealOffset(focused, viewportHeight, fieldRects, actionBottoms, alsoReveal);
    if (y === undefined || y <= 0) return;
    autoScrollRef.current = { key: focused, y };
    // 끈 뒤에 훅이 다시 올렸으면 그 스크롤을 되돌린다(아래) — 끈 자리는 더는 남아 있지 않다.
    draggedRef.current = false;
    offsetRef.current = { y, settled: true };
    scrollRef.current?.scrollTo({ y, animated: true });
  }, [scrollRef, keyboardLift, focused, viewportHeight, fieldRects, actionBottoms, alsoReveal]);

  // 자판이 내려가면 이 훅이 한 스크롤을 되돌린다(위 주석). 닫힌 영역 높이로 다시 계산한 자리는
  // 올렸던 자리보다 위이고, 내용 끝 여백(위 주석)이 있으면 내용 범위 안이다 — 영역에 다 들어가면
  // 0. 닫힌 높이를 모르면 0.
  //
  // 사용자가 끌었으면 그 자리는 남기되, 닫힌 영역의 내용 범위를 넘는 만큼만 당긴다(위 훅 주석).
  // 멈춘 자리를 알면(끌기 끝 · 관성 끝) 범위 끝까지. 끌기를 시작한 자리만 알면 어느 쪽으로 끌었는지
  // 몰라서, 닫힌 영역에 내용이 다 들어가 맨 위(0)만 올바른 자리일 때만 당긴다. 내용 높이를 모르면
  // 예전처럼 둔다. 닫힌 영역 높이를 아직 모르면 기다린다 — 자판이 내려가 영역이 다시 재지면 이
  // 효과가 다시 돈다.
  useEffect(() => {
    if (keyboardLift > 0) return;
    const last = autoScrollRef.current;
    if (last !== null) {
      autoScrollRef.current = null;
      draggedRef.current = false;
      const restY =
        restViewportHeight === 0
          ? undefined
          : revealOffset(last.key, restViewportHeight, fieldRects, actionBottoms, alsoReveal);
      const y = Math.max(0, restY ?? 0);
      if (y < last.y) {
        offsetRef.current = { y, settled: true };
        scrollRef.current?.scrollTo({ y, animated: true });
      }
      return;
    }
    if (!draggedRef.current) return;
    const contentHeight = contentHeightRef.current;
    if (contentHeight === null) {
      draggedRef.current = false;
      return;
    }
    if (restViewportHeight === 0) return;
    draggedRef.current = false;
    const maxY = Math.max(0, contentHeight - restViewportHeight);
    const offset = offsetRef.current;
    const y = offset?.settled ? (offset.y > maxY ? maxY : null) : maxY === 0 ? 0 : null;
    if (y === null) return;
    offsetRef.current = { y, settled: true };
    scrollRef.current?.scrollTo({ y, animated: true });
  }, [scrollRef, keyboardLift, restViewportHeight, fieldRects, actionBottoms, alsoReveal]);

  /** 스크롤 이벤트에 실린 위치 · 내용 높이를 기억한다(이벤트 없이 불리면 위치는 모르는 것으로). */
  const rememberScroll = (e: ScrollEvent | undefined, settled: boolean) => {
    const event = e?.nativeEvent;
    offsetRef.current =
      event?.contentOffset === undefined ? null : { y: event.contentOffset.y, settled };
    if (event?.contentSize !== undefined) contentHeightRef.current = event.contentSize.height;
  };

  return {
    bottomPadding,
    onViewportLayout: (e: LayoutChangeEvent) => {
      const { height } = e.nativeEvent.layout;
      setViewportHeight(height);
      if (keyboardLift === 0) setRestViewportHeight(height);
    },
    fieldLayout: (key: K) => (e: LayoutChangeEvent) => {
      const { y, height } = e.nativeEvent.layout;
      const bottom = y + height;
      setFieldRects((prev) => {
        const rect = prev[key];
        return rect?.top === y && rect.bottom === bottom
          ? prev
          : { ...prev, [key]: { top: y, bottom } };
      });
    },
    actionLayout: (key: K) => (e: LayoutChangeEvent) => {
      const { y, height } = e.nativeEvent.layout;
      const bottom = y + height;
      setActionBottoms((prev) => (prev[key] === bottom ? prev : { ...prev, [key]: bottom }));
    },
    fieldFocus: (key: K) => () => setFocused(key),
    fieldBlur: () => setFocused(null),
    onScrollBeginDrag: (e?: ScrollEvent) => {
      autoScrollRef.current = null;
      if (keyboardLift > 0) draggedRef.current = true;
      rememberScroll(e, false);
    },
    onScrollEndDrag: (e?: ScrollEvent) => rememberScroll(e, true),
    onMomentumScrollEnd: (e?: ScrollEvent) => rememberScroll(e, true),
    onContentSizeChange: (_width: number, height: number) => {
      contentHeightRef.current = height;
    },
  };
}
