import { useMasticonColor } from '@/features/chats/my-bubble-color';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Keyboard,
  type LayoutChangeEvent,
  PixelRatio,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import Animated, {
  Easing,
  Extrapolation,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';

import {
  ComposerPlusIcon,
  ComposerSendIcon,
  ComposerSmileIcon,
} from '@/components/icons/composer-icons';
import { useT } from '@/features/i18n/language-store';
import { fontFamily } from '@/theme';
import { redesignColors } from '@/theme/redesign';

import { COMPOSER_BAR_PAD, COMPOSER_CONTROL_HEIGHT } from '../composer-metrics';
import { playSendSound } from '../send-sound';
import { canCommitTextComposition, commitTextComposition } from '../text-composition';
import { dsColor } from '@/theme/design-system';

/**
 * 채팅방 **푸터** — 2026-08 목업(`채팅 화면`) 적용본.
 *
 * 스펙이 정한 것:
 *   - 구성: 파일 첨부 버튼 · 메시지 입력창 · 타이머 버튼 · 전송 버튼.
 *   - 입력 전에는 placeholder 를 보이고 **전송 버튼은 비활성**이다(회색). 글자가
 *     들어오면 그때 라임이 된다 — 목업의 2·3번째 화면이 그 차이다.
 *   - 메시지가 길어지면 입력창이 늘어나고 **최대 5줄**에서 멈춰 내부 스크롤한다.
 *
 * 글을 치기 시작하면 멤버 초대 · 이모티콘 · 타이머가 접히고 입력창이 그 자리까지 넓어진다(인스타 DM ·
 * 2026-11-07 사용자 요청). `+` 와 보내기는 남고, 글을 지우거나 키보드를 내리면 다시 펼쳐진다 — 다 쓴
 * 글에 타이머 · 이모티콘을 고르는 길이다. 켜 둔 타이머는 다음 글에 붙는다는 표시라 접지 않는다.
 *
 * 목업의 푸터는 버튼들이 각자 떠 있는 줄이 아니라 **하나의 어두운 알약**이다. 예전에는
 * 스레드마다 이 줄을 각자 짜 넣었고(네 벌), 그래서 아이콘·높이·색이 한 번에 갈릴 수
 * 있었다 — `composer-metrics` 가 숫자만 공유하던 것을 컴포넌트로 합쳤다.
 *
 * ⚠️ testID 는 스레드마다 다르다(`normal-e2ee-*` · `secret-group-e2ee-*` …). 기존
 * 테스트가 그 이름을 붙들고 있으므로 {@link ComposerBarProps.testIDPrefix} 로 받는다.
 */

export interface ComposerBarProps {
  value: string;
  onChangeText: (text: string) => void;
  /**
   * 보낼 글을 **직접** 넘긴다 — 입력창 state 가 아니라 이 값을 보내야 한다. iOS 에서는 조합 중인
   * 한글을 확정한 뒤의 실제 글이라 state 보다 정확하다(`text-composition`).
   */
  onSend: (text: string) => void;
  /** 전송/암호화 진행 중 — 입력은 살려 두고 버튼만 잠근다. */
  sending?: boolean;
  onAttachPress?: () => void;
  /** 첨부 준비 중(피커·업로드) — `+` 자리에 스피너. */
  attachBusy?: boolean;
  /**
   * 첨부 버튼 오른쪽에 끼우는 추가 버튼(그룹방의 [멤버 초대]). 방마다 다르므로
   * 컴포넌트가 아니라 슬롯으로 받는다.
   */
  leading?: ReactNode;
  /** 타이머 버튼 슬롯 — 방마다 다른 상태를 물고 있어 `DisappearTimerButton` 을 직접 넣는다. */
  timer?: ReactNode;
  /** 타이머가 켜져 있다 — 글을 쳐도 접지 않는다. 안 보이면 사라지는 글로 나가는 걸 모르고 보낸다. */
  timerActive?: boolean;
  /**
   * 이모티콘 판 열기/닫기(😊). 넘기지 않으면 버튼이 없다 — 일반 채팅만 넘긴다.
   * `stickerOpen` 이면 라임으로 칠해 "열려 있음" 을 보인다.
   */
  onStickerPress?: () => void;
  stickerOpen?: boolean;
  /** 입력창을 눌러 키보드가 올라올 때 — 이모티콘 판을 닫는 데 쓴다. */
  onInputFocus?: () => void;
  /**
   * 글이 없어도 보낼 것이 있다(고른 이모티콘) — 전송 버튼을 켠다. 보내는 일은 `onSend` 가 한다.
   */
  hasPendingAttachment?: boolean;
  /** 방장 전용 모드 등으로 아예 못 쓰는 상태 — 이유를 한 줄로 말한다. */
  disabled?: boolean;
  disabledLabel?: string;
  /** 홈 인디케이터/키보드 인셋. 바 자체 여백에 **더해서** 얹는다. */
  bottomInset?: number;
  testIDPrefix: string;
  placeholder?: string;
  /**
   * 값이 새로 생기거나 바뀌면 입력창에 포커스를 준다 — 말풍선을 밀어 답장 대상을 잡은
   * 순간 바로 쓸 수 있게(2026-09-29 목업 "Swipe → Reply 영역 노출 + 입력창 Focus").
   * 답장 대상의 메시지 id 를 넘긴다. null 이면 아무것도 안 한다.
   */
  focusKey?: string | null;
  /**
   * 입력 중인 글에서 색을 바꿀 자리 — 보내기 전 일정 확인(`useComposerScheduleCheck`)이 겹치는
   * 약속의 날짜 · 시각을 빨갛게 칠한다(Figma 1939-18252). 없으면 평소 입력창이다.
   */
  highlights?: readonly { start: number; end: number }[];
  highlightColor?: string;
  /**
   * 보내기 직전에 붙잡는 곳(보안 파일 확인 · `usePolicyComposerCheck`). true 면 이번 누름은 보내지 않는다 —
   * 소리도 내지 않고 두 번 보내기 막기도 걸지 않는다. 글이 입력창에 남아 있어 다시 누르면 다시 묻는다.
   */
  interceptSend?: (text: string) => boolean;
  /** 바 바로 아래 한 줄(키보드 위) — 보안 파일 안내. 입력창이 잠기면 그리지 않는다. */
  footer?: ReactNode;
}

/**
 * 스펙의 "최대 5줄". 한 줄 높이 × 5 + 위아래 패딩이다 — 그 위로는 늘지 않고
 * 입력창 **안에서** 스크롤한다.
 *
 * 줄 높이 22 = Figma Body R 16 의 140%(22.4)를 정수로 내린 값(소수 줄높이는 안드로이드에서
 * 글자가 잘린다). 패딩은 직접 적지 않고 {@link COMPOSER_CONTROL_HEIGHT} 에서 **역산한다** —
 * 한 줄일 때 입력창 높이가 옆 버튼들과 같아야 글자와 아이콘의 눈높이가 맞는다.
 */
const INPUT_LINE_HEIGHT = 22;
const INPUT_MAX_LINES = 5;
const INPUT_VERTICAL_PAD = (COMPOSER_CONTROL_HEIGHT - INPUT_LINE_HEIGHT) / 2;
const INPUT_MAX_HEIGHT = INPUT_LINE_HEIGHT * INPUT_MAX_LINES + INPUT_VERTICAL_PAD * 2;
/** 바 안쪽 위아래 · 좌우 사이 — Figma `Message Input Bar`: 높이 44 · 버튼 24 · 사이 10. */
const BAR_VERTICAL_PAD = (44 - COMPOSER_CONTROL_HEIGHT) / 2;
const BAR_GAP = 10;
/**
 * 두 줄 이상일 때 바의 위아래 — Figma 여러 줄 상태(2580:14039)는 글 위아래가 14 다. 입력창이 1 을 가지므로
 * 바가 13 을 준다.
 *
 * ⚠️ 이 여백을 입력창 패딩으로 되돌리지 마라(2026-11-07 · 가끔 바가 길어지던 버그). 입력창 높이에 다시
 * 섞이면, 여러 줄 판정이 자기가 넓힌 여백을 보고 한 줄로 줄어든 뒤에도 안 내려온다.
 */
const BAR_MULTILINE_PAD = 14 - INPUT_VERTICAL_PAD;
/** 글이 멈춘 뒤 입력창 높이를 다시 재기까지의 시간 — 조합 · 네이티브 글이 자리 잡을 틈이다. */
const REMEASURE_DELAY_MS = 150;
/** 아이콘이 접히고 펼쳐지는 시간. */
const FOLD_DURATION_MS = 180;
/** 커서 — Figma 2580:14039 의 세로 막대(Accent Blue 500). */
const CARET = dsColor.accent.blue.a500;

/**
 * 아이콘 버튼의 **터치** 여유. Figma 버튼은 24×24 라 손가락에 작다 — 레이아웃은 그대로 두고
 * 위아래로 바 끝까지(10), 좌우로 버튼 사이 간격의 절반(5)만큼 넓힌다(24 + 10×2 = 44pt).
 */
const ICON_HIT_SLOP = { top: 10, bottom: 10, left: 5, right: 5 } as const;
/** 보내기 · 첨부는 바 끝 쪽으로 바 안쪽 여백(16)까지 더 넓힌다. */
const SEND_HIT_SLOP = { ...ICON_HIT_SLOP, right: 16 } as const;
const ATTACH_HIT_SLOP = { ...ICON_HIT_SLOP, left: 16 } as const;

export function ComposerBar({
  value,
  onChangeText,
  onSend,
  sending = false,
  onAttachPress,
  attachBusy = false,
  leading,
  timer,
  timerActive = false,
  onStickerPress,
  stickerOpen = false,
  onInputFocus,
  hasPendingAttachment = false,
  disabled = false,
  disabledLabel,
  bottomInset = 0,
  testIDPrefix,
  placeholder,
  focusKey = null,
  highlights,
  highlightColor,
  interceptSend,
  footer,
}: ComposerBarProps) {
  const t = useT();
  // 활성 아이콘(보내기 · 스티커 · 첨부 스피너)은 고른 마스티콘 색(2026-11-03).
  const accent = useMasticonColor();
  const canSend = (value.trim().length > 0 || hasPendingAttachment) && !sending && !disabled;
  const inputRef = useRef<TextInput>(null);
  // 두 줄 이상인가 — 그때만 바의 위아래 여백을 Figma 여러 줄 상태(14)로 넓힌다.
  const [multiLine, setMultiLine] = useState(false);
  // 입력창을 쓰는 중이고 화면 키보드가 떠 있는가 — 옆 버튼은 둘 다일 때만 접는다. 안드로이드는 뒤로
  // 가기로 키보드만 내리면 포커스가 남고, 외장 키보드는 포커스가 있어도 화면 키보드가 없어서 하나로는
  // 알 수 없다. 키보드가 없으면 접힌 버튼을 되찾을 길도 없다.
  const [inputFocused, setInputFocused] = useState(false);
  const [keyboardUp, setKeyboardUp] = useState(() => Keyboard.isVisible());
  useEffect(() => {
    const hide = Keyboard.addListener('keyboardDidHide', () => setKeyboardUp(false));
    const show = Keyboard.addListener('keyboardDidShow', () => setKeyboardUp(true));
    return () => {
      hide.remove();
      show.remove();
    };
  }, []);
  const handleInputFocus = useCallback(() => {
    setInputFocused(true);
    onInputFocus?.();
  }, [onInputFocus]);
  // 입력창의 실제 높이 — 글 크기 이벤트가 아니라 그려진 틀을 믿는다. iOS 의 글 크기 이벤트는 틀이 바뀔
  // 때만 오고, 늦게 와도 어느 글의 크기인지 알 수 없다.
  const inputHeightRef = useRef(0);
  // 보내서 비웠으면 한 줄로 돌아간다. iOS 는 글을 코드로 비울 때 글 크기 이벤트가 안 오거나
  // 비우기 전 크기로 올 수 있다.
  if (multiLine && value.length === 0) setMultiLine(false);

  useEffect(() => {
    if (focusKey !== null) inputRef.current?.focus();
  }, [focusKey]);

  // 같은 글을 두 번 보내지 않는다 (2026-10-22 · 활발한 단톡에서 내 화면 · 상대 화면 모두 두 줄).
  // 화면이 바쁘면 첫 누름의 결과(입력창 비우기)가 그려지기 전에 두 번째 누름이 들어와, 두 누름이
  // 같은 글로 각각 보냈다. 보낸 글이 입력창에 그대로 있는 동안 들어온 누름은 버린다 — 입력창이
  // 비워지거나 글이 바뀌면 다시 받는다.
  const sentValueRef = useRef<string | null>(null);
  // iOS 조합 확정을 기다리는 동안의 누름도 버린다.
  const committingRef = useRef(false);
  useEffect(() => {
    if (sentValueRef.current !== null && sentValueRef.current !== value) {
      sentValueRef.current = null;
    }
  }, [value]);

  // 입력창의 **지금** 글 — 보내기는 `value` 가 아니라 이 값을 읽는다(2026-10-23 QA · 보내자마자
  // 'c6' 을 치고 보내면 'c' 가 갔다). 화면이 바쁘면 마지막 글자 입력과 보내기 누름이 한 번에 들어와,
  // 마지막 글자가 그려지기 전의 `value` 로 보냈다. 입력은 여기에 바로 적고, 부모가 바꾼 값(보낸 뒤
  // 비우기 · 임시 저장 복원 · 실패 시 되돌리기)은 그려질 때 따라간다.
  const latestTextRef = useRef(value);
  // 코드로 글을 바꾸면 높이를 한 번 더 재게 한다(2026-11-06 · 장문을 보내면 빈 입력창이 넓은 채로
  // 남았다). RN 은 글이 바뀐 그 레이아웃에서 **이전 글**로 높이를 재고, 다른 변화가 없으면 다시 재지
  // 않는다 — 시뮬 실측 8줄을 비워도 바 높이 154 그대로였고, 3줄을 넣어도 안 늘어났다.
  const [remeasure, setRemeasure] = useState(0);
  useLayoutEffect(() => {
    if (latestTextRef.current !== value) setRemeasure((n) => n + 1);
    latestTextRef.current = value;
  }, [value]);
  // 글이 멈추면 입력창이 여러 줄 높이인지 보고 한 번 더 재게 한다(2026-11-07 · 가끔 바가 한 줄 길어진 채
  // 남았다). 위 효과는 코드로 바꾼 글만 잡는다. 조합 중이던 글이나 늦게 도착한 네이티브 글로 어긋난 높이는
  // 여기서 스스로 돌아온다. 한 줄일 때는 건드리지 않는다 — 타자 대부분이 그렇고, 조합에 끼어들 일도 없다.
  useEffect(() => {
    if (!isMultiLineHeight(inputHeightRef.current)) return;
    const id = setTimeout(() => setRemeasure((n) => n + 1), REMEASURE_DELAY_MS);
    return () => clearTimeout(id);
  }, [value]);
  const handleInputLayout = useCallback((event: LayoutChangeEvent) => {
    const { height } = event.nativeEvent.layout;
    inputHeightRef.current = height;
    // 비운 뒤 늦게 온 옛 높이는 믿지 않는다.
    setMultiLine(latestTextRef.current.length > 0 && isMultiLineHeight(height));
  }, []);
  const handleChangeText = useCallback(
    (text: string) => {
      latestTextRef.current = text;
      // 보낸 뒤 다시 쳤으면(같은 글이라도) 새 글이다 — 두 번 보내기 막기를 푼다.
      if (sentValueRef.current !== null && sentValueRef.current !== text) {
        sentValueRef.current = null;
      }
      onChangeText(text);
    },
    [onChangeText],
  );

  const handleSendPress = useCallback(() => {
    const current = latestTextRef.current;
    if (committingRef.current) return;
    // 같은 글 두 번 막기는 글이 있을 때만 — 글 없이 고른 이모티콘만 보낼 때(빈 글)는 매번 새 누름이다.
    // 빈 글까지 막으면 두 번째 이모티콘부터 안 나갔다.
    if (current.trim().length > 0 && sentValueRef.current === current) return;
    sentValueRef.current = current;
    // 글이 없어도 고른 이모티콘이 있으면 보낸다(2026-10-28 · 이모티콘이 보이기만 하고 안 나갔다 —
    // 위 두 번 보내기 막기와 합쳐지며 빈 글이면 `onSend` 를 아예 부르지 않게 됐다).
    // 보내는 순간 짧은 효과음 — 네 스레드(일반 · 단톡 · 비밀 1:1 · 비밀 단톡)의 글 · 이모티콘이 모두
    // 여기를 지난다. 서버 응답을 기다리지 않고, 막힌 누름(빈 글 · 두 번 누름)에는 울리지 않는다.
    // 보내기를 **먼저** 시작하고 소리는 그 뒤에 — 소리가 보내기를 늦추지 않는다.
    const deliver = (text: string) => {
      if (text.trim().length === 0 && !hasPendingAttachment) return;
      // 붙잡았으면(카드 · 확인 중) 같은 글로 다시 누를 수 있어야 한다 — 다음 누름이 보낸다.
      if (interceptSend?.(text) === true) {
        sentValueRef.current = null;
        return;
      }
      onSend(text);
      playSendSound();
    };
    if (!canCommitTextComposition()) {
      deliver(current);
      return;
    }
    // iOS — 마지막 글자가 아직 조합 중이면 state 에 안 들어와 있다(천지인 "아야" → "아ㅇ").
    // 조합을 확정한 실제 글로 보낸다.
    committingRef.current = true;
    void commitTextComposition().then((committed) => {
      committingRef.current = false;
      const text = committed ?? current;
      // 확정하며 들어온 입력(onChangeText)이 막기를 풀었을 수 있다 — 실제로 보낸 글로 다시 건다.
      sentValueRef.current = text;
      deliver(text);
    });
  }, [onSend, hasPendingAttachment, interceptSend]);

  if (disabled) {
    return (
      <View style={[styles.wrap, { paddingBottom: COMPOSER_BAR_PAD + bottomInset }]}>
        <View style={[styles.bar, styles.barDisabled]}>
          <Text testID={`${testIDPrefix}-disabled`} style={styles.disabledText}>
            {disabledLabel ?? t("Can't send messages.", '메시지를 보낼 수 없습니다.')}
          </Text>
        </View>
      </View>
    );
  }

  const typing = inputFocused && keyboardUp && value.length > 0;

  return (
    <View style={[styles.wrap, { paddingBottom: COMPOSER_BAR_PAD + bottomInset }]}>
      <View testID={`${testIDPrefix}-bar`} style={[styles.bar, multiLine && styles.barMultiLine]}>
        {onAttachPress ? (
          <Pressable
            onPress={onAttachPress}
            accessibilityRole="button"
            accessibilityLabel={t('Attach', '사진 첨부')}
            testID={`${testIDPrefix}-attach`}
            disabled={attachBusy}
            hitSlop={ATTACH_HIT_SLOP}
            style={[styles.iconButton, attachBusy && styles.iconButtonBusy]}
          >
            {attachBusy ? (
              <ActivityIndicator
                size="small"
                color={accent}
                testID={`${testIDPrefix}-attach-spinner`}
              />
            ) : (
              <ComposerPlusIcon color={ICON} />
            )}
          </Pressable>
        ) : null}

        {leading ? (
          <FoldSlot folded={typing} testID={`${testIDPrefix}-leading-slot`}>
            {leading}
          </FoldSlot>
        ) : null}

        <TextInput
          ref={inputRef}
          // 색을 칠할 때는 `value` 대신 글 조각(Text)을 자식으로 준다 — RN 입력창이 글 일부만
          // 다른 스타일로 그리는 유일한 방법이다. 칠할 게 없으면 평소처럼 `value` 로 둔다.
          {...(highlights && highlights.length > 0 ? {} : { value })}
          onChangeText={handleChangeText}
          onFocus={handleInputFocus}
          onBlur={() => setInputFocused(false)}
          placeholder={placeholder ?? t('Send Message...', '메시지 보내기...')}
          placeholderTextColor={PLACEHOLDER}
          style={[styles.input, remeasure % 2 === 1 && styles.inputRemeasure]}
          accessibilityLabel={t('Message input', '메시지 입력')}
          testID={`${testIDPrefix}-input`}
          // 스펙: 길어지면 늘어나고 5줄에서 멈춰 안에서 스크롤한다(Figma 2580:14039 의 5줄).
          multiline
          scrollEnabled
          onLayout={handleInputLayout}
          cursorColor={CARET}
          selectionColor={CARET}
        >
          {highlights && highlights.length > 0
            ? coloredSegments(value, highlights, highlightColor ?? HIGHLIGHT)
            : null}
        </TextInput>

        {onStickerPress ? (
          <FoldSlot folded={typing && !stickerOpen} testID={`${testIDPrefix}-sticker-slot`}>
            <Pressable
              onPress={onStickerPress}
              accessibilityRole="button"
              accessibilityLabel={
                stickerOpen ? t('Close stickers', '이모티콘 닫기') : t('Stickers', '이모티콘')
              }
              accessibilityState={{ expanded: stickerOpen }}
              testID={`${testIDPrefix}-sticker`}
              hitSlop={ICON_HIT_SLOP}
              style={styles.iconButton}
            >
              <ComposerSmileIcon color={stickerOpen ? accent : ICON} />
            </Pressable>
          </FoldSlot>
        ) : null}

        {timer ? (
          <FoldSlot folded={typing && !timerActive} testID={`${testIDPrefix}-timer-slot`}>
            {timer}
          </FoldSlot>
        ) : null}

        <Pressable
          onPress={handleSendPress}
          // 스펙: "입력 전 … 전송 버튼은 비활성 상태". 색만 흐리게 두면 눌리기는 해서
          // 빈 메시지 전송 시도가 계속 들어온다 — 실제로 잠근다.
          disabled={!canSend}
          accessibilityRole="button"
          accessibilityLabel={t('Send', '보내기')}
          accessibilityState={{ disabled: !canSend }}
          testID={`${testIDPrefix}-send`}
          hitSlop={SEND_HIT_SLOP}
          style={styles.sendButton}
        >
          {/* Figma `Vapor/SendIcon`: 속이 찬 화살표 · 입력 전 회색 · 입력하면 라임. */}
          <ComposerSendIcon color={canSend ? accent : ICON} />
        </Pressable>
      </View>
      {footer}
    </View>
  );
}

/**
 * 글을 치면 접히는 칸(인스타 DM). 폭이 실제로 줄어야 입력창이 넓어지므로 `transform` 이 아니라 `width` 를
 * 움직인다. 접힌 칸은 바의 `gap` 까지 같이 거둔다 — 안 그러면 없는 아이콘 자리에 10 이 남는다.
 *
 * ⚠️ 여기에 `overflow: 'hidden'` 을 주지 마라. 아이콘의 `hitSlop` 이 칸 밖으로 나가는데 잘려서 손가락
 * 자리가 44 에서 24 로 줄어든다. 줄어드는 동안 겹치지 않게 아이콘을 먼저 흐린다.
 */
function FoldSlot({
  folded,
  testID,
  children,
}: {
  folded: boolean;
  testID: string;
  children: ReactNode;
}) {
  const progress = useSharedValue(folded ? 0 : 1);
  // 칸의 원래 폭 — 타이머는 숫자가 붙으면 넓어져서 고정할 수 없다.
  const naturalWidth = useSharedValue<number>(COMPOSER_CONTROL_HEIGHT);
  useEffect(() => {
    progress.value = withTiming(folded ? 0 : 1, {
      duration: FOLD_DURATION_MS,
      easing: Easing.out(Easing.cubic),
    });
  }, [folded, progress]);
  const animatedStyle = useAnimatedStyle(() => ({
    width: naturalWidth.value * progress.value,
    marginRight: -BAR_GAP * (1 - progress.value),
    opacity: interpolate(progress.value, [0.4, 1], [0, 1], Extrapolation.CLAMP),
    transform: [{ scale: interpolate(progress.value, [0, 1], [0.7, 1]) }],
  }));
  return (
    <Animated.View
      testID={testID}
      style={[styles.fold, animatedStyle]}
      pointerEvents={folded ? 'none' : 'auto'}
      accessibilityElementsHidden={folded}
      importantForAccessibility={folded ? 'no-hide-descendants' : 'auto'}
    >
      <View
        style={styles.foldContent}
        onLayout={(event) => {
          naturalWidth.value = event.nativeEvent.layout.width;
        }}
      >
        {children}
      </View>
    </Animated.View>
  );
}

/** 입력창 높이가 두 줄 이상인가 — 한 줄과 두 줄 사이로 가른다. 글자 크기 설정만큼 줄도 커진다. */
function isMultiLineHeight(height: number): boolean {
  return height > COMPOSER_CONTROL_HEIGHT * 1.5 * PixelRatio.getFontScale();
}

/** 겹치는 약속의 날짜 · 시각 — Figma 1939-18252 의 빨강. */
const HIGHLIGHT = '#F05B62';

function coloredSegments(
  text: string,
  highlights: readonly { start: number; end: number }[],
  color: string,
) {
  const out: ReactNode[] = [];
  let cursor = 0;
  for (const [i, h] of [...highlights].sort((a, b) => a.start - b.start).entries()) {
    if (h.start < cursor || h.end > text.length) continue;
    if (h.start > cursor) out.push(<Text key={`p${i}`}>{text.slice(cursor, h.start)}</Text>);
    out.push(
      <Text key={`h${i}`} style={{ color }}>
        {text.slice(h.start, h.end)}
      </Text>,
    );
    cursor = h.end;
  }
  if (cursor < text.length) out.push(<Text key="tail">{text.slice(cursor)}</Text>);
  return out;
}

/** 바 바탕 — Figma Neutral 700. */
const BAR_BG = dsColor.neutral.n700;
/** 바 안 아이콘 · placeholder 의 회색 — Figma Neutral 400. 활성은 라임. */
const ICON = dsColor.neutral.n400;
const PLACEHOLDER = dsColor.neutral.n400;

const styles = StyleSheet.create({
  // 알약 **바깥** 여백. 배경을 검정으로 칠해 두어야 키보드가 올라올 때 알약 아래로
  // 목록이 비쳐 보이지 않는다.
  wrap: {
    paddingHorizontal: 16,
    paddingTop: COMPOSER_BAR_PAD,
    backgroundColor: redesignColors.background,
  },
  // Figma `Message Input Bar`(2537:15667): 높이 44 · 모서리 4 · 좌우 16 · 사이 10.
  // 위아래 10 = (44 − 버튼 24) / 2. 글이 길어지면 바가 위로 늘어난다.
  bar: {
    flexDirection: 'row',
    // Figma 여러 줄 상태(2580:14039): 바가 늘어나도 아이콘은 **세로 가운데**에 선다.
    alignItems: 'center',
    gap: BAR_GAP,
    borderRadius: 4,
    paddingHorizontal: 16,
    paddingVertical: BAR_VERTICAL_PAD,
    backgroundColor: BAR_BG,
  },
  barMultiLine: { paddingVertical: BAR_MULTILINE_PAD },
  barDisabled: { justifyContent: 'center', paddingVertical: 16 },
  disabledText: {
    color: PLACEHOLDER,
    fontSize: 13,
    fontFamily: fontFamily.medium,
    textAlign: 'center',
  },
  // ⚠️ 높이는 반드시 `COMPOSER_CONTROL_HEIGHT` 다. 한 줄일 때 입력창과 버튼들의 높이가
  // 다르면 바가 44 를 넘는다(예전엔 40 을 박아 둬서 시계만 2pt 어긋나 있었다). Figma 버튼 = 아이콘 20 + 안쪽 2 → 24×24.
  // 손가락 자리는 hitSlop 이 준다.
  iconButton: {
    width: COMPOSER_CONTROL_HEIGHT,
    height: COMPOSER_CONTROL_HEIGHT,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconButtonBusy: { opacity: 0.5 },
  fold: { alignSelf: 'stretch' },
  // 절대 위치라 칸이 0 까지 줄어도 아이콘은 제 폭을 지킨다 — 그 폭을 재서 칸의 원래 폭으로 쓴다.
  foldContent: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    flexDirection: 'row',
    alignItems: 'center',
  },
  sendButton: {
    width: COMPOSER_CONTROL_HEIGHT,
    height: COMPOSER_CONTROL_HEIGHT,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // Figma Body R 16 · 줄높이 140%. 글자는 Neutral 100, placeholder 는 Neutral 400.
  input: {
    flex: 1,
    color: dsColor.neutral.n100,
    fontSize: 16,
    fontFamily: fontFamily.regular,
    lineHeight: INPUT_LINE_HEIGHT,
    maxHeight: INPUT_MAX_HEIGHT,
    // 안드로이드 기본 패딩을 지우고 위아래를 직접 잡는다 — 안 그러면 한 줄일 때
    // 입력창만 아이콘보다 커진다.
    paddingVertical: INPUT_VERTICAL_PAD,
    paddingHorizontal: 0,
    // 여러 줄일 때 첫 줄이 위에서 시작해야 한다(안드로이드 기본은 가운데).
    textAlignVertical: 'top',
  },
  // 보이는 변화는 없다 — 스타일을 바꿔 높이를 다시 재게 할 뿐이다(`remeasure`).
  inputRemeasure: { minHeight: 1 },
});
