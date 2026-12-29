import { useEffect } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Circle, Line, Path } from 'react-native-svg';
import { create } from 'zustand';

import { fontFamily } from '@/theme';
import { redesignColors } from '@/theme/redesign';
import { dsColor } from '@/theme/design-system';

/**
 * 토스트 종류. 아이콘과 그 색만 다르다 — 카드/글자는 두 종류가 같다.
 * `enum` 은 컨벤션상 금지라 `as const` 맵이다.
 */
export const TOAST_VARIANT = { success: 'success', error: 'error' } as const;
export type ToastVariant = (typeof TOAST_VARIANT)[keyof typeof TOAST_VARIANT];

/**
 * 뜨는 위치. 2026-08 목업의 "…edited." 확인 토스트는 **화면 위**에 뜨는데,
 * 로그인 흐름의 기존 토스트는 아래에서 뜬다. 어느 한쪽으로 통일하면 안 본 화면이
 * 같이 움직이므로 호출부가 고르게 두고 기본값은 기존 동작(`bottom`)으로 둔다.
 */
export const TOAST_PLACEMENT = { top: 'top', bottom: 'bottom' } as const;
export type ToastPlacement = (typeof TOAST_PLACEMENT)[keyof typeof TOAST_PLACEMENT];

export interface ToastOptions {
  variant?: ToastVariant;
  placement?: ToastPlacement;
}

interface ToastState {
  current: string | null;
  variant: ToastVariant;
  placement: ToastPlacement;
  show(message: string, options?: ToastOptions): void;
  dismiss(): void;
}

/** Global transient message queue — one message at a time, latest wins. */
export const useToastStore = create<ToastState>((set) => ({
  current: null,
  variant: TOAST_VARIANT.error,
  placement: TOAST_PLACEMENT.bottom,
  show: (message, options) =>
    set({
      current: message,
      // 기본값을 매번 다시 넣는 것이 중요하다. 안 그러면 성공 토스트를 한 번 띄운
      // 뒤의 에러 토스트가 이전 variant/placement 를 물려받아 라임 체크로 뜬다.
      variant: options?.variant ?? TOAST_VARIANT.error,
      placement: options?.placement ?? TOAST_PLACEMENT.bottom,
    }),
  dismiss: () => set({ current: null }),
}));

const AUTO_DISMISS_MS = 3000;

/** App-wide toast — auto-dismisses after 3s. Mount once near the app root. */
export function Toast() {
  const current = useToastStore((s) => s.current);
  const variant = useToastStore((s) => s.variant);
  const placement = useToastStore((s) => s.placement);
  const dismiss = useToastStore((s) => s.dismiss);
  const insets = useSafeAreaInsets();

  useEffect(() => {
    if (!current) return;
    const timer = setTimeout(dismiss, AUTO_DISMISS_MS);
    return () => clearTimeout(timer);
  }, [current, dismiss]);

  if (!current) return null;

  const anchor =
    placement === TOAST_PLACEMENT.top ? { top: insets.top + 12 } : { bottom: insets.bottom + 160 };

  return (
    <View testID="toast" style={[styles.overlay, anchor]} pointerEvents="none">
      <View style={styles.card}>
        {variant === TOAST_VARIANT.success ? <SuccessIcon /> : <WarningIcon />}
        <Text style={styles.text}>{current}</Text>
      </View>
    </View>
  );
}

/** 라임 원 + 검정 체크. 목업의 "Status Message edited." 토스트가 쓰는 표시다. */
function SuccessIcon({
  size = 20,
  color = redesignColors.lime,
}: {
  size?: number;
  color?: string;
}) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" testID="toast-icon-success">
      <Circle cx="12" cy="12" r="10" fill={color} />
      <Path
        d="M7.75 12.25 10.75 15.25 16.25 9.25"
        stroke="#1A1A1A"
        strokeWidth={2.2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

function WarningIcon({
  size = 20,
  color = dsColor.accent.red.a500,
}: {
  size?: number;
  color?: string;
}) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" testID="toast-icon-error">
      <Circle cx="12" cy="12" r="10" fill={color} />
      <Line x1="12" y1="7" x2="12" y2="13" stroke="#1A1A1A" strokeWidth={2} strokeLinecap="round" />
      <Circle cx="12" cy="16.5" r="1.2" fill="#1A1A1A" />
    </Svg>
  );
}

const styles = StyleSheet.create({
  overlay: { position: 'absolute', left: 24, right: 24, alignItems: 'center', zIndex: 20 },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: dsColor.neutral.n700,
    // 목업의 확인 토스트는 예전의 라운드 4 보다 둥글다. 카드 하나짜리 알림이라
    // CTA 반경(4)을 따를 이유가 없다.
    borderRadius: 6, // 디자인 시스템 toast(Figma 2094:2151)
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderWidth: 1,
    borderColor: dsColor.neutral.n600,
  },
  // ⚠️ `flex: 1` 을 주면 안 된다 — 카드가 항상 화면 폭(-48)까지 늘어나서, 목업의
  // "글자 폭 + 여백만큼만 차지하고 가운데 서는" 알약이 되지 않는다. 대신 부모의
  // left/right 가 최대 폭을 잡아 주고, 긴 문구는 그 안에서 두 줄로 접힌다.
  text: { color: '#FFFFFF', fontSize: 15, fontFamily: fontFamily.medium },
});
