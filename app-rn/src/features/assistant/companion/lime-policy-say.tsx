import { useEffect } from 'react';
import { StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';

import { DENSITY, SPRITE_BOX } from '@/features/jumpjump/masticon-sprite';
import { fontFamily } from '@/theme';
import { figmaNeutral } from '@/theme/redesign';

import { BANG_SIZE, MINI_BANG_SIZE } from './bang-mark';
import { POLICY_FOLD_MS } from './companion-model';

/**
 * 보안 알림 — 라임이 오른쪽 한 줄 말풍선과 그 자리 계산. 채팅을 가리지 않게 “!” · 점프 · 말풍선 · 작은 “!” 는 모두
 * 라임이 줄(목록 아래 여백 = 스레드의 8 + 라임이 키) 안에만 그린다 — 목록 위로 올라가지 않고 목록도 움직이지 않는다.
 *
 * 말풍선은 라임이 말풍선과 같은 색(#F2F2F2 · 검정 Medium)을 줄 높이에 맞춰 한 줄(13 · 줄 17)로 줄였다. 꼬리는
 * 왼쪽(라임이 쪽), 누를 것이 없어 `›` 는 없다. 넘치면 이름(굵은 글)만 말줄임하고 꼬리 말은 남긴다 — 이름이 몇
 * 글자도 못 남을 만큼 좁으면(라임이가 오른쪽으로 걸어갔을 때 · 좁은 화면) 앞말, 그다음 "외 N개" 를 뺀다.
 * 큰 글씨 설정에서도 줄 높이를 넘지 않게 글씨 배율을 줄 높이까지만 따른다.
 */

/** 무대 아래(입력창 윗변)에서 라임이 머리까지. */
export const LIME_HEAD = SPRITE_BOX.height - SPRITE_BOX.pad;
/** 스레드가 라임이 여백(`inset`)에 더하는 틈 — `paddingTop: 8 + inset`. */
export const COMPANION_LIST_GAP = 8;
/** 라임이 줄 높이 — 라임이만 서 있을 때 목록이 비워 두는 아래 여백. */
export const LIME_ROW = COMPANION_LIST_GAP + LIME_HEAD;

/** 제자리 점프 높이(dp) — 라임이 머리 · “!” 가 줄 위로 넘지 않게 줄 높이에 맞춰 줄인다. */
export const POLICY_HOP_DP = 8;
const LIME_HALF = SPRITE_BOX.width / 2;
const BANG_BOTTOM = Math.max(0, Math.min(2, LIME_ROW - BANG_SIZE.height));
const SAY_FONT = 13;
const SAY_LINE = 17;
const SAY_PAD_V = 6;
const SAY_PAD_H = 10;
const TAIL = 7;
const EDGE = 12;
/** 말풍선 높이(한 줄). */
export const POLICY_SAY_HEIGHT = SAY_LINE + SAY_PAD_V * 2;
const SAY_BOTTOM = Math.max(0, Math.min(1, LIME_ROW - POLICY_SAY_HEIGHT));
/** 글씨 배율 상한 — 큰 글씨여도 말풍선이 라임이 줄 위로 넘지 않게(채팅을 가리지 않게). 1 이면 키우지 않는다. */
export const POLICY_SAY_MAX_SCALE = Math.max(1, (LIME_ROW - SAY_BOTTOM - SAY_PAD_V * 2) / SAY_LINE);

const snap = (v: number) => Math.round(v * DENSITY) / DENSITY;

/** 이 기기에서 뛰는 높이 — 기기 픽셀에 맞춰 내린다(픽셀 그림이 번지지 않게 · 줄 위로 넘지 않게). */
export const POLICY_HOP =
  Math.floor(
    Math.max(
      0,
      Math.min(POLICY_HOP_DP, COMPANION_LIST_GAP, LIME_ROW - BANG_BOTTOM - BANG_SIZE.height),
    ) *
      DENSITY +
      1e-6,
  ) / DENSITY;

/** 말풍선 한 줄 — `em` 은 굵게(항목 · 형식 이름), 넘치면 이것만 말줄임. */
export interface LimeLine {
  lead: string;
  em: string;
  tail: string;
  /** 좁을 때의 앞말(예: "보안 파일의 「" → "「"). 없으면 `lead`. */
  shortLead?: string;
  /** 더 좁을 때의 꼬리 — "외 N개" 를 뺀 것. 없으면 `tail`. */
  shortTail?: string;
}

/** 라임이가 전할 보안 알림(스레드가 넘긴다). */
export interface LimePolicyNotice {
  /** 새 알림마다 바뀐다 — 같은 번호면 글만 바꾼다. */
  id: number;
  /** 진동과 같은 순간 — “!” 하며 한 번 뛴다. */
  loud: boolean;
  line: LimeLine;
  /** 스크린리더가 읽는 온 문장. */
  label: string;
}

export interface PolicyPlacement {
  /** “!” · 작은 “!” 왼쪽 — 라임이 머리 오른쪽. */
  bangLeft: number;
  bangBottom: number;
  miniBottom: number;
  /** 이번 기기에서 뛰는 높이. */
  hop: number;
  sayLeft: number;
  sayBottom: number;
  sayMaxWidth: number;
}

/** 라임이 x(발 가운데) · 무대 폭 → 보안 알림 자리. 모두 라임이 줄 안이다(테스트). */
export function policyPlacement(limeX: number, stageWidth: number): PolicyPlacement {
  const sayLeft = snap(limeX + LIME_HALF + 4 + TAIL);
  return {
    bangLeft: snap(limeX + LIME_HALF + 3),
    bangBottom: BANG_BOTTOM,
    miniBottom: BANG_BOTTOM + (BANG_SIZE.height - MINI_BANG_SIZE.height) / 2,
    hop: POLICY_HOP,
    sayLeft,
    sayBottom: SAY_BOTTOM,
    sayMaxWidth: Math.max(0, stageWidth - sayLeft - EDGE),
  };
}

/**
 * 글 폭 어림(글씨 크기 1 기준) — Pretendard 실측(한글 0.864 · 공백 0.244 · 「」 0.357 · · 0.264 · 숫자 0.635)보다
 * 조금 넉넉하게 잡는다. 모자라게 잡으면 꼬리가 잘린다.
 */
function textEm(s: string): number {
  let w = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0) ?? 0;
    if (ch === ' ') w += 0.25;
    else if (ch === '「' || ch === '」' || ch === '·') w += 0.4;
    else if (c >= 0xac00 && c <= 0xd7a3) w += 0.87;
    else if (c < 0x80) w += 0.7;
    else w += 1;
  }
  return w;
}

/** 이름(굵은 글)에 남길 글자 수 — 이만큼도 안 남으면 앞말부터 줄인다. */
const EM_MIN_CHARS = 4;

/**
 * 자리에 맞춘 한 줄 — 다 쓰고, 이름이 네 글자도 안 남으면 앞말을 줄이고, 그래도 모자라면 "외 N개" 를 뺀다.
 * 꼬리 말("…에 해당해요")은 늘 남긴다. `fontScale` 은 실제로 그릴 글씨 배율.
 */
export function fitPolicyLine(line: LimeLine, maxWidth: number, fontScale = 1): LimeLine {
  const size = SAY_FONT * fontScale;
  const emMin = textEm(Array.from(line.em).slice(0, EM_MIN_CHARS).join('')) * size;
  const shortLead = line.shortLead ?? line.lead;
  const shortTail = line.shortTail ?? line.tail;
  const tries: readonly (readonly [string, string])[] = [
    [line.lead, line.tail],
    [shortLead, line.tail],
    [shortLead, shortTail],
  ];
  for (const [lead, tail] of tries) {
    if (SAY_PAD_H * 2 + (textEm(lead) + textEm(tail)) * size + emMin <= maxWidth) {
      return { lead, em: line.em, tail };
    }
  }
  return { lead: shortLead, em: line.em, tail: shortTail };
}

/** 라임이 오른쪽 한 줄 말풍선 — 꼬리 쪽(왼쪽)에서 커지며 나오고, 접힐 때 꼬리 쪽으로 줄며 사라진다. */
export function PolicySay({
  line,
  label,
  limeX,
  stageWidth,
  folding,
  reduced,
}: {
  line: LimeLine;
  label: string;
  limeX: number;
  stageWidth: number;
  folding: boolean;
  reduced: boolean;
}) {
  const place = policyPlacement(limeX, stageWidth);
  const { fontScale } = useWindowDimensions();
  const shown = fitPolicyLine(
    line,
    place.sayMaxWidth,
    Math.min(fontScale > 0 ? fontScale : 1, POLICY_SAY_MAX_SCALE),
  );
  const scale = useSharedValue(reduced ? 1 : 0.6);
  const opacity = useSharedValue(reduced ? 1 : 0);
  useEffect(() => {
    if (folding) {
      scale.value = withTiming(0.6, { duration: POLICY_FOLD_MS, easing: Easing.in(Easing.cubic) });
      opacity.value = withTiming(0, { duration: POLICY_FOLD_MS });
      return;
    }
    if (reduced) return;
    scale.value = withTiming(1, { duration: 280, easing: Easing.out(Easing.back(1.6)) });
    opacity.value = withTiming(1, { duration: 160 });
  }, [folding, reduced, scale, opacity]);
  const anim = useAnimatedStyle(() => ({
    opacity: opacity.value,
    transform: [{ scale: scale.value }],
  }));

  return (
    <Animated.View
      pointerEvents="none"
      style={[
        styles.wrap,
        { left: place.sayLeft, bottom: place.sayBottom, maxWidth: place.sayMaxWidth },
        anim,
      ]}
      accessible
      accessibilityLiveRegion="polite"
      accessibilityLabel={label}
      testID="companion-policy-say"
    >
      <View style={styles.bubble} testID="companion-policy-say-bubble">
        {shown.lead ? (
          <Text
            style={[styles.text, styles.fixed]}
            numberOfLines={1}
            maxFontSizeMultiplier={POLICY_SAY_MAX_SCALE}
          >
            {shown.lead}
          </Text>
        ) : null}
        <Text
          style={[styles.text, styles.em]}
          numberOfLines={1}
          maxFontSizeMultiplier={POLICY_SAY_MAX_SCALE}
        >
          {shown.em}
        </Text>
        {shown.tail ? (
          <Text
            style={[styles.text, styles.fixed]}
            numberOfLines={1}
            maxFontSizeMultiplier={POLICY_SAY_MAX_SCALE}
          >
            {shown.tail}
          </Text>
        ) : null}
      </View>
      <View style={styles.tail} />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  // 꼬리 쪽(왼쪽 가운데)에서 커진다.
  wrap: { position: 'absolute', transformOrigin: '0px 50%' },
  bubble: {
    flexDirection: 'row',
    alignItems: 'center',
    overflow: 'hidden',
    backgroundColor: figmaNeutral.n100,
    borderRadius: 12,
    paddingVertical: SAY_PAD_V,
    paddingHorizontal: SAY_PAD_H,
  },
  text: {
    color: '#111111',
    fontSize: SAY_FONT,
    lineHeight: SAY_LINE,
    fontFamily: fontFamily.medium,
  },
  fixed: { flexShrink: 0 },
  em: { flexShrink: 1, fontFamily: fontFamily.semibold },
  // 글씨 배율로 말풍선 키가 달라져도 가운데에 붙는다.
  tail: {
    position: 'absolute',
    left: -TAIL + 1,
    top: '50%',
    marginTop: -TAIL,
    width: 0,
    height: 0,
    borderTopWidth: TAIL,
    borderBottomWidth: TAIL,
    borderRightWidth: TAIL,
    borderTopColor: 'transparent',
    borderBottomColor: 'transparent',
    borderRightColor: figmaNeutral.n100,
  },
});
