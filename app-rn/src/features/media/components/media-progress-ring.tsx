/**
 * 미디어 진행률 원형 링 — 카톡식 "말풍선 안에서 도는 링".
 *
 * 보내는 쪽 `암호화 중 → 올리는 중`, 받는 쪽 `받는 중 → 푸는 중` 네 단계를 하나의
 * 컴포넌트로 그린다. 값은 {@link MediaProgressEntry} 하나뿐이고, 그 값을 어디서
 * 가져오는지는 이 컴포넌트가 모른다(스토어 구독은 호출부가 한다) — 그래야 스레드
 * 말풍선·전체화면 뷰어·입력창 위 카드가 같은 링을 쓸 수 있다.
 *
 * ## 왜 SVG 인가
 *
 * `react-native-svg` 는 이미 직접 의존성이고(`toast.tsx` 가 `Circle` 을 쓴다) jest
 * `transformIgnorePatterns` 화이트리스트에도 들어 있다 — 새 의존성이 아니다.
 * `strokeDasharray`/`strokeDashoffset` 로 진짜 호(arc)를 그릴 수 있어서
 * View + border 로 반원 두 개를 겹치는 흉내보다 정확하고, 무엇보다 **불확정 링**
 * (호 하나를 돌리는 것)이 자연스럽게 나온다.
 *
 * ## 불확정(indeterminate) 링을 두는 이유
 *
 * 인라인 미디어의 봉인(`mediaSeal`)과 복호(`mediaOpen`)는 청크 루프가 없는 단일
 * AES-GCM 호출이라 중간 지점이 물리적으로 없다. 거기에 타이머로 0→90% 를 그려 넣는
 * 것은 지어낸 진행률이므로 하지 않는다 — `ratio === null` 이면 퍼센트를 아예 감추고
 * 도는 호 + 단계 라벨만 보여 준다(§ media-progress-store "정직성 규율").
 */

import { useMasticonColor, useMyBubbleColors } from '@/features/chats/my-bubble-color';
import { useEffect, useState } from 'react';
import { Animated, Easing, Pressable, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';

import { type Translate, translate, useT } from '@/features/i18n/language-store';
import {
  MEDIA_PROGRESS_PHASE,
  type MediaProgressEntry,
  type MediaProgressPhase,
} from '@/features/media/media-progress-store';
import { redesignColors } from '@/theme/redesign';

/** 단계 라벨 — 사용자가 보는 문구는 여기 한 군데서만 정한다. 언어는 쓰는 순간에 고른다. */
const PHASE_LABEL_TEXT: Record<MediaProgressPhase, { en: string; ko: string }> = {
  [MEDIA_PROGRESS_PHASE.encrypting]: { en: 'Encrypting', ko: '암호화 중' },
  [MEDIA_PROGRESS_PHASE.uploading]: { en: 'Uploading', ko: '올리는 중' },
  [MEDIA_PROGRESS_PHASE.downloading]: { en: 'Downloading', ko: '받는 중' },
  [MEDIA_PROGRESS_PHASE.decrypting]: { en: 'Decrypting', ko: '푸는 중' },
};

export function mediaProgressPhaseLabel(
  phase: MediaProgressPhase,
  t: Translate = translate,
): string {
  const text = PHASE_LABEL_TEXT[phase];
  return t(text.en, text.ko);
}

/**
 * 예전 호출부 호환용 표 — 값을 읽는 순간의 언어로 고른다(getter). 새 코드는
 * {@link mediaProgressPhaseLabel} 에 `useT()` 를 넘겨 쓴다.
 */
export const MEDIA_PROGRESS_PHASE_LABEL: Readonly<Record<MediaProgressPhase, string>> = {
  get [MEDIA_PROGRESS_PHASE.encrypting]() {
    return mediaProgressPhaseLabel(MEDIA_PROGRESS_PHASE.encrypting);
  },
  get [MEDIA_PROGRESS_PHASE.uploading]() {
    return mediaProgressPhaseLabel(MEDIA_PROGRESS_PHASE.uploading);
  },
  get [MEDIA_PROGRESS_PHASE.downloading]() {
    return mediaProgressPhaseLabel(MEDIA_PROGRESS_PHASE.downloading);
  },
  get [MEDIA_PROGRESS_PHASE.decrypting]() {
    return mediaProgressPhaseLabel(MEDIA_PROGRESS_PHASE.decrypting);
  },
};

/** 불확정 링이 그리는 호의 길이(둘레 대비). 1/4 바퀴가 가장 읽힌다. */
const INDETERMINATE_ARC = 0.25;
const SPIN_DURATION_MS = 1100;

/** 링 위/아래 톤. 내 말풍선은 라임(#D8F859) 이라 어두운 잉크가 필요하다. */
export const MEDIA_PROGRESS_TONE = {
  onDark: 'onDark',
  onLime: 'onLime',
} as const;
export type MediaProgressTone = (typeof MEDIA_PROGRESS_TONE)[keyof typeof MEDIA_PROGRESS_TONE];

interface ToneColors {
  arc: string;
  track: string;
  text: string;
  subText: string;
}

const TONE_COLORS: Record<MediaProgressTone, ToneColors> = {
  // 어두운 서피스(사진 위 스크림·상대 말풍선·전체화면 뷰어) — 리디자인 라임.
  [MEDIA_PROGRESS_TONE.onDark]: {
    arc: redesignColors.lime,
    track: 'rgba(255,255,255,0.28)',
    text: redesignColors.onDarkPrimary,
    subText: redesignColors.onDarkSecondary,
  },
  // 라임 말풍선 위 — 라임 링을 그리면 배경에 묻는다. 어두운 잉크로 뒤집는다.
  [MEDIA_PROGRESS_TONE.onLime]: {
    arc: redesignColors.onLimeHeadline,
    track: 'rgba(0,0,0,0.18)',
    text: redesignColors.onLimeHeadline,
    subText: redesignColors.onLimeBody,
  },
};

/**
 * 스크린리더/테스트가 읽는 한 줄. 순수 함수로 빼 둔다 — 렌더 검증이 제한적인
 * 저장소라 문구 규칙은 React 밖에서 단위 테스트한다(`media-preview-model` 과 같은 관습).
 */
export function mediaProgressLabel(entry: MediaProgressEntry, t: Translate = translate): string {
  const phase = mediaProgressPhaseLabel(entry.phase, t);
  if (entry.failure !== undefined) {
    return t(`${phase} failed · ${entry.failure}`, `${phase} 실패 · ${entry.failure}`);
  }
  if (entry.ratio === null) return phase;
  const percent = Math.round(entry.ratio * 100);
  return t(`${phase} ${percent} percent`, `${phase} ${percent}퍼센트`);
}

/** 링 옆 보조 문구 — `12MB / 48MB`. 바이트를 모르면 빈 문자열. */
export function mediaProgressByteLabel(entry: MediaProgressEntry): string {
  const { bytesDone, bytesTotal } = entry;
  if (bytesDone === undefined || bytesTotal === undefined || bytesTotal <= 0) return '';
  return `${formatMb(bytesDone)} / ${formatMb(bytesTotal)}`;
}

function formatMb(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)}KB`;
  const mb = bytes / (1024 * 1024);
  return `${mb >= 10 ? Math.round(mb) : mb.toFixed(1)}MB`;
}

export interface MediaProgressRingProps {
  progress: MediaProgressEntry;
  /** 링 지름(px). 기본 56 — 사진 말풍선 기준. 문서/음성 카드는 36 을 쓴다. */
  size?: number;
  strokeWidth?: number;
  tone?: MediaProgressTone;
  /**
   * 취소. **엔트리가 `cancellable` 일 때만** ✕ 가 뜬다 — 실제로 끊을 수 없는 단계에
   * 취소 버튼을 그려 놓고 아무 일도 안 하는 것이 가장 나쁘다.
   */
  onCancel?: () => void;
  /** 실패 상태에서 [다시] 를 눌렀을 때. 없으면 실패 문구만 보여 준다. */
  onRetry?: () => void;
  /** 단계 라벨 줄을 감춘다(아주 작은 자리). 접근성 라벨에는 그대로 남는다. */
  hideLabel?: boolean;
  testID?: string;
}

export function MediaProgressRing({
  progress,
  size = 56,
  strokeWidth = 4,
  tone = MEDIA_PROGRESS_TONE.onDark,
  onCancel,
  onRetry,
  hideLabel = false,
  testID = 'media-progress-ring',
}: MediaProgressRingProps) {
  const t = useT();
  // 고른 마스티콘 색(2026-11-03): 어두운 위의 호 = 마스티콘 색, 내 말풍선 위 = 그 말풍선의 글자색
  // (파랑 문어만 흰 글자 — `my-bubble-color`).
  const accent = useMasticonColor();
  const myColors = useMyBubbleColors();
  const colors: ToneColors =
    tone === MEDIA_PROGRESS_TONE.onDark
      ? { ...TONE_COLORS[tone], arc: accent }
      : {
          ...TONE_COLORS[tone],
          arc: myColors.headline,
          text: myColors.headline,
          subText: myColors.body,
        };
  const failed = progress.failure !== undefined;
  const indeterminate = !failed && progress.ratio === null;
  const percent = progress.ratio === null ? null : Math.round(progress.ratio * 100);
  const canCancel = !failed && progress.cancellable === true && onCancel !== undefined;

  const radius = Math.max(1, (size - strokeWidth) / 2);
  const circumference = 2 * Math.PI * radius;
  const center = size / 2;
  // 12시에서 시작하도록 -90° 회전. 원 하나는 트랙, 하나는 진행 호.
  const dashOffset = indeterminate
    ? circumference * (1 - INDETERMINATE_ARC)
    : circumference * (1 - (progress.ratio ?? 0));

  const spin = useSpin(indeterminate);

  const phaseLabel = mediaProgressPhaseLabel(progress.phase, t);
  const labelText = failed
    ? t(`${phaseLabel} failed`, `${phaseLabel} 실패`)
    : percent !== null && canCancel
      ? `${phaseLabel} ${percent}%`
      : phaseLabel;
  const byteText = mediaProgressByteLabel(progress);

  return (
    <View
      style={styles.wrap}
      testID={testID}
      accessibilityRole="progressbar"
      accessibilityLabel={mediaProgressLabel(progress, t)}
    >
      {/* 원 위에 **보이지 않는 같은 글씨 줄**을 하나 더 둔다 — 원 + 아래 글씨를 한 덩어리로 가운데
          두면 원이 글씨 높이의 절반만큼 위로 올라가 보였다(2026-10-23 제보). 위아래 높이가 같아져서
          원이 늘 정중앙에 온다. 글씨를 절대 위치로 띄우면 부모 밖이라 "다시 시도" 가 눌리지 않는다. */}
      {hideLabel ? null : (
        <ProgressLabel
          mirror
          text={labelText}
          failure={progress.failure}
          byteText={byteText}
          colors={colors}
          testID={testID}
          {...(failed && onRetry !== undefined && { onRetry })}
        />
      )}
      <View style={{ width: size, height: size }}>
        <Animated.View
          style={[
            StyleSheet.absoluteFill,
            indeterminate ? { transform: [{ rotate: spin }] } : null,
          ]}
        >
          <Svg width={size} height={size}>
            <Circle
              cx={center}
              cy={center}
              r={radius}
              stroke={colors.track}
              strokeWidth={strokeWidth}
              fill="none"
            />
            <Circle
              testID={`${testID}-arc`}
              cx={center}
              cy={center}
              r={radius}
              stroke={failed ? colors.subText : colors.arc}
              strokeWidth={strokeWidth}
              strokeLinecap="round"
              fill="none"
              strokeDasharray={`${circumference} ${circumference}`}
              strokeDashoffset={dashOffset}
              rotation={-90}
              originX={center}
              originY={center}
            />
          </Svg>
        </Animated.View>
        <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
          <View style={styles.center} pointerEvents="box-none">
            {failed ? (
              <Text style={[styles.glyph, { color: colors.text }]}>!</Text>
            ) : canCancel ? (
              <Pressable
                onPress={onCancel}
                accessibilityRole="button"
                accessibilityLabel={t('Cancel transfer', '전송 취소')}
                testID={`${testID}-cancel`}
                hitSlop={10}
              >
                <Text style={[styles.glyph, { color: colors.text }]}>✕</Text>
              </Pressable>
            ) : percent !== null ? (
              <Text
                testID={`${testID}-percent`}
                style={[
                  styles.percent,
                  { color: colors.text, fontSize: Math.max(10, size * 0.26) },
                ]}
              >
                {percent}%
              </Text>
            ) : null}
          </View>
        </View>
      </View>
      {hideLabel ? null : (
        <ProgressLabel
          text={labelText}
          failure={progress.failure}
          byteText={byteText}
          colors={colors}
          testID={testID}
          {...(failed && onRetry !== undefined && { onRetry })}
        />
      )}
    </View>
  );
}

/** 원 아래 글씨 줄. `mirror` 는 원 위에 두는 투명한 자리 — 높이만 맞추고 보이지도 눌리지도 않는다. */
function ProgressLabel({
  mirror = false,
  text,
  failure,
  byteText,
  colors,
  testID,
  onRetry,
}: {
  mirror?: boolean;
  text: string;
  failure: string | undefined;
  byteText: string;
  colors: ToneColors;
  testID: string;
  onRetry?: () => void;
}) {
  const t = useT();
  const id = (suffix: string) => (mirror ? undefined : `${testID}-${suffix}`);
  return (
    <View
      style={[styles.labelBlock, mirror ? styles.labelMirror : styles.labelBelow]}
      pointerEvents={mirror ? 'none' : 'auto'}
      accessibilityElementsHidden={mirror}
      importantForAccessibility={mirror ? 'no-hide-descendants' : 'auto'}
    >
      <Text testID={id('label')} style={[styles.label, { color: colors.text }]}>
        {text}
      </Text>
      {failure !== undefined ? (
        <Text style={[styles.sub, { color: colors.subText }]} numberOfLines={2}>
          {failure}
        </Text>
      ) : byteText.length > 0 ? (
        <Text style={[styles.sub, { color: colors.subText }]}>{byteText}</Text>
      ) : null}
      {onRetry !== undefined ? (
        <Pressable
          onPress={onRetry}
          disabled={mirror}
          accessibilityRole="button"
          accessibilityLabel={t('Try Again', '다시 시도')}
          testID={id('retry')}
          hitSlop={8}
          style={styles.retry}
        >
          <Text style={[styles.retryLabel, { color: colors.text }]}>
            {t('Try Again', '다시 시도')}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/**
 * 사진·동영상 말풍선 위에 얹는 형태 — 미리보기를 **덮지 않고** 어둡게 깔고 가운데
 * 링만 띄운다(기존 `StateOverlay` 와 같은 자세).
 */
export function MediaProgressRingOverlay({
  progress,
  onCancel,
  onRetry,
  size = 56,
  hideLabel = false,
  testID = 'media-progress-ring',
}: {
  progress: MediaProgressEntry;
  onCancel?: () => void;
  onRetry?: () => void;
  size?: number;
  hideLabel?: boolean;
  testID?: string;
}) {
  // 취소 ✕ 를 눌러야 하므로 pointerEvents 를 막지 않는다(취소가 없으면 아래 말풍선
  // 탭이 그대로 통과하도록 box-none).
  return (
    <View style={styles.overlay} pointerEvents="box-none">
      <MediaProgressRing
        progress={progress}
        size={size}
        hideLabel={hideLabel}
        {...(onCancel !== undefined && { onCancel })}
        {...(onRetry !== undefined && { onRetry })}
        testID={testID}
      />
    </View>
  );
}

/**
 * 불확정일 때만 도는 회전값. `useNativeDriver` 로 JS 스레드를 쓰지 않는다 —
 * 봉인/복호가 JS 를 붙잡고 있는 바로 그 구간에 도는 링이라, JS 드라이버면 정확히
 * 필요한 순간에 멈춰 버린다.
 */
function useSpin(active: boolean): Animated.AnimatedInterpolation<string> {
  // ref 가 아니라 lazy state 로 들고 있는다 — 렌더 중에 `ref.current` 를 읽으면
  // `react-hooks/refs` 규칙에 걸린다(그리고 실제로도 렌더-읽기는 안전하지 않다).
  const [value] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (!active) return undefined;
    value.setValue(0);
    const loop = Animated.loop(
      Animated.timing(value, {
        toValue: 1,
        duration: SPIN_DURATION_MS,
        easing: Easing.linear,
        useNativeDriver: true,
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [active, value]);
  return value.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });
}

const styles = StyleSheet.create({
  wrap: { alignItems: 'center', justifyContent: 'center' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  percent: { fontWeight: '700' },
  glyph: { fontSize: 16, fontWeight: '700' },
  labelBlock: { alignItems: 'center' },
  labelBelow: { marginTop: 8 },
  labelMirror: { marginBottom: 8, opacity: 0 },
  label: { fontSize: 12, fontWeight: '600' },
  sub: { fontSize: 11, marginTop: 2, textAlign: 'center' },
  retry: { marginTop: 6, paddingHorizontal: 10, paddingVertical: 4 },
  retryLabel: { fontSize: 12, fontWeight: '700', textDecorationLine: 'underline' },
  overlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.35)',
  },
});
