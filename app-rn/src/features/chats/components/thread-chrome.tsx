import type { ReactNode } from 'react';
import type { StyleProp, ViewProps, ViewStyle } from 'react-native';
import { StyleSheet, Text, View } from 'react-native';

import { useT } from '@/features/i18n/language-store';
import { HERO_MARK } from '@/components/list-hero';
import { useJumpPart } from '@/features/jumpjump/jumpjump-scope';
import { OnboardingPixelMark } from '@/features/onboarding/components/onboarding-pixel-mark';
import { fontFamily } from '@/theme';
import { redesignColors } from '@/theme/redesign';

import {
  BUBBLE_META_FONT_SIZE,
  BUBBLE_META_GAP,
  BUBBLE_SENDER_FONT_SIZE,
  BUBBLE_SENDER_GAP,
} from '../bubble-metrics';
import { dsColor } from '@/theme/design-system';

/**
 * 채팅방 본문의 두 부속 — 2026-08 목업(`채팅 화면`).
 *
 * - {@link ThreadDateDivider}: "본문: **날짜 구분선**과 메시지 목록" · "동일 날짜의
 *   메시지는 날짜 구분선 아래에 묶어 표시". 목업의 구분선은 좌우로 선을 긋는 형태가
 *   아니라 가운데 놓인 **어두운 알약**이다.
 * - {@link ThreadEmptyState}: 방을 막 만들었을 때의 "Chat created / Send the first
 *   message to get started". 예전 라이브 스레드에는 이 자리가 **아예 비어 있어서**,
 *   새 방에 들어가면 검은 화면만 보였다.
 *
 * 둘 다 네 스레드(일반/비밀 × 1:1/그룹)가 같이 쓴다.
 */

/** 구분선 알약 바탕 — 푸터 알약(#232323)보다 한 단계 밝다(목업 실측). */
const DIVIDER_BG = '#2C2C2C';

export function ThreadDateDivider({ label }: { label: string }) {
  // 점프점프 발판(일반방 스코프 안에서만 잰다).
  const perchRef = useJumpPart('date');
  return (
    <View style={styles.dividerRow}>
      <View ref={perchRef} style={styles.dividerPill}>
        <Text style={styles.dividerLabel}>{label}</Text>
      </View>
    </View>
  );
}

/**
 * 말풍선 **바깥**에 서는 시각·상태 열 — 2026-08 목업의 `14:23 PM`.
 *
 * 예전에는 시각·상태가 말풍선 **안** 아래줄에 있었다. 목업은 말풍선 안에 본문만
 * 남기고 시각을 바깥 바닥에 둔다 — 라임 면적이 넓을수록 이 방의 "내 말" 이 한눈에
 * 읽히기 때문이다.
 *
 * ⚠️ 2026-08-31: **상대 말풍선도 바깥으로 나왔다.** 이 자리의 예전 주석은 "상대는
 * 그대로 안쪽에 둔다 — 왼쪽에 아바타가 있어서 시각까지 빼면 한 줄에 요소가 넷이 되어
 * 본문 폭이 줄어든다" 였는데, 새 목업은 상대 시각을 말풍선 **오른쪽** 바깥에 찍는다.
 * 넷이 되는 건 맞지만 폭 문제는 말풍선을 `flexShrink` 로 줄여 해결한다
 * (`bubble-metrics.BUBBLE_MAX_WIDTH_RATIO`). 그래서 `side` 가 생겼다.
 *
 * 시각은 **묶음의 마지막 말풍선 옆에만** 붙는다 — 카톡처럼 묶음은 같은 사람 · 같은 분이다
 * (`normal-chat-model.sameBubbleGroup`). 호출부가 `isBubbleGroupTail` 일 때만 `time` 을 넘기고,
 * 나머지 말풍선은 `time={null}` 로 이 열을 그린다 — 안읽음 수와 보내는 중 · 실패 상태는 묶음과
 * 상관없이 **말풍선마다** 붙어야 해서다(2026-10-23. 예전엔 내 말풍선마다 시각이 반복됐다).
 *
 * `children` 은 방마다 다른 안읽음 배지를 그대로 받는다(1:1 은 상대가 안 읽었으면 `1`,
 * 단톡은 남은 인원 수). 배지는 시각 **옆**에 같은 줄로 선다 — 예전에는 위에 쌓여서
 * 한 줄짜리 정보가 두 줄을 먹었다. 말풍선에서 먼 쪽이 배지, 가까운 쪽이 시각이다:
 * 시각은 그 말풍선의 것이고 배지는 딸린 표시라, 시각이 말풍선에 붙어 있어야 읽힌다.
 */
/**
 * 말풍선 옆 작은 글자 — 목업은 **시각만** 찍는다.
 *
 * 예전에는 `14:23 · sent` 처럼 발신 상태를 늘 붙였다. `sent`/`delivered`/`read` 는
 * 정상 경로라 사용자가 할 일이 없는데도 모든 말풍선에 영어 낱말이 하나씩 붙어 있었다.
 *
 * 반대로 **아직 안 갔거나(pending) 실패한(failed)** 것은 지우면 안 된다 — 그건 사용자가
 * 행동해야 하는 상태이고, 실패 말풍선에는 바로 옆에 [재시도] 가 붙는다. 그래서 조용한
 * 상태만 감춘다.
 */
const SILENT_STATUSES: ReadonlySet<string> = new Set(['sent', 'delivered', 'read']);

/**
 * 시각 · 상태 글자. `time` 이 `null`(묶음의 마지막이 아님)이면 시각 없이 상태만 — 조용한 상태면
 * 빈 문자열이라 아무것도 안 그린다.
 */
export function bubbleMetaLabel(time: string | null, status: string): string {
  const silent = SILENT_STATUSES.has(status);
  if (time === null) return silent ? '' : status;
  return silent ? time : `${time} · ${status}`;
}

export function BubbleMetaColumn({
  time,
  status,
  side = 'left',
  edited = false,
  children,
}: {
  /** 묶음의 마지막 말풍선이면 시각, 아니면 `null`(배지 · 상태만 선다). */
  time: string | null;
  status: string;
  /** 말풍선의 어느 쪽에 서는가. 내 말풍선은 왼쪽(기본), 상대 말풍선은 오른쪽. */
  side?: 'left' | 'right';
  /** 고친 메시지 — 시각 앞에 '수정됨' (2026-10-30 · 일반채팅 수정). 시각이 없는 줄에도 붙는다. */
  edited?: boolean;
  children?: ReactNode;
}) {
  // 점프점프 발판 — 글자가 있을 때만 단다. 시각이 없는 말풍선은 발판도 없다(바로 윗면으로 뛴다).
  const perchRef = useJumpPart('time');
  const t = useT();
  const label = bubbleMetaLabel(time, status);
  return (
    <View style={[styles.metaColumn, side === 'right' ? styles.metaColumnRight : null]}>
      {children}
      {edited ? <Text style={styles.metaColumnText}>{t('Edited', '수정됨')}</Text> : null}
      {label !== '' ? (
        <Text ref={perchRef} style={styles.metaColumnText}>
          {label}
        </Text>
      ) : null}
    </View>
  );
}

/**
 * 상대 말풍선 한 줄 — [보낸이 이름] 아래 [말풍선][시각 · 배지] (2026-10-23 · 카톡처럼).
 *
 * 예전엔 이름과 말풍선이 한 열이고 시각이 그 열 **옆**이었다. 이름이 말풍선보다 길면("yunsoo
 * park" · "Owner" 꼬리표) 열이 이름 폭이 되어, 열 안에서 말풍선은 짧게 줄었는데(#157 의
 * `alignItems: 'flex-start'`) 시각은 열 끝에 남아 말풍선과 시각 사이가 벌어졌다(Yoga 실측
 * 10 → 27 ~ 198pt). 시각을 말풍선과 **같은 줄**에 두면 이름 길이와 상관없이 늘
 * `BUBBLE_META_GAP` 만큼만 떨어진다.
 *
 * `children` 은 말풍선 열이다(끌어오기 `PullColumn` 일 수 있다 — 그 열만 미끄러져 들어오고 이름 ·
 * 시각은 제자리).
 */
export function TheirBubbleStack({
  name,
  meta,
  children,
}: {
  /** 묶음의 첫 말풍선이면 `BubbleSenderName`, 아니면 null. */
  name: ReactNode;
  /** 말풍선 오른쪽에 붙는 `BubbleMetaColumn side="right"`. */
  meta: ReactNode;
  children: ReactNode;
}) {
  return (
    <View style={styles.theirStack}>
      {name}
      <View style={styles.theirLine}>
        {children}
        {meta}
      </View>
    </View>
  );
}

/**
 * 상대 말풍선 **위 바깥**에 서는 보낸이 이름 — 목업의 `{username}`.
 *
 * ⚠️ 예전에는 이름이 말풍선 **안** 첫 줄이었고, `normal-chat-model.messageOptions` 의
 * `showSenderName: !mine` 때문에 **상대 말풍선마다** 반복해서 찍혔다 — 같은 사람이 세
 * 줄 보내면 이름이 세 번 나왔다. 목업은 아바타 오른쪽 위, 묶음당 한 번이다.
 * 호출부가 `showsBubbleAvatar` 와 **같은 판정**으로 이 컴포넌트를 그린다.
 *
 * 색도 바뀌었다: 회색(`onDarkSecondary`)이 아니라 거의 흰색이다(목업 실측 #E8E9EB).
 * 이름은 말풍선 밖으로 나오면서 배경 대비가 약해져, 회색으로 두면 시각과 구분이 안 된다.
 *
 * `owner` 면 이름 옆에 작은 회색 "Owner" 를 붙인다(단톡방 · 비밀 그룹의 방장 — 채팅 목록의
 * "Owner · 이름" 과 같은 말). 앱 문구가 영어라 영어로 쓰고, 왕관 이모지는 쓰지 않는다.
 */
export function BubbleSenderName({
  label,
  owner = false,
  maxWidth,
}: {
  label: string;
  owner?: boolean;
  /**
   * 이름 폭 상한 — 말풍선 열과 같은 값을 준다. 이름이 예전처럼 말풍선 열 안에 있을 때는 열
   * 폭이 곧 상한이었는데, 열 밖(`TheirBubbleStack`)으로 나오면서 따로 건다.
   */
  maxWidth?: number;
}) {
  // 점프점프 발판 — 상대 메시지 사다리의 한 칸(일반방 스코프 안에서만 잰다).
  const perchRef = useJumpPart('name');
  const t = useT();
  const cap = maxWidth !== undefined ? { maxWidth } : null;
  if (!owner) {
    return (
      <Text ref={perchRef} style={[styles.senderName, cap]} numberOfLines={1}>
        {label}
      </Text>
    );
  }
  return (
    <View
      ref={perchRef}
      style={[styles.senderNameRow, cap]}
      accessible
      accessibilityLabel={`${label}, ${t('Owner', '방장')}`}
    >
      <Text style={[styles.senderName, styles.senderNameInRow]} numberOfLines={1}>
        {label}
      </Text>
      <Text style={styles.ownerTag} testID="sender-owner-tag">
        {t('Owner', '방장')}
      </Text>
    </View>
  );
}

export function ThreadEmptyState({
  testID,
  style,
  onLayout,
}: {
  testID?: string;
  /**
   * `inverted` FlatList 가 **직접 넘겨 주는** 뒤집기 취소 스타일
   * (`VirtualizedList._renderEmptyComponent` → `cloneElement(element, { style, onLayout })`).
   * 여기서 안 받고 버리면 리스트 컨테이너의 `scaleY: -1` 만 남아 빈 화면 글자가
   * 위아래로 반전돼 보인다 — 새로 만든 방에 들어가면 바로 보이던 그 버그다.
   * 그러니 **반드시 루트 View 로 흘려보낼 것.** 호출부는 이 prop 을 넘기지 않는다.
   */
  style?: StyleProp<ViewStyle>;
  onLayout?: ViewProps['onLayout'];
}) {
  const t = useT();
  return (
    <View style={[styles.empty, style]} onLayout={onLayout} testID={testID ?? 'thread-empty'}>
      <OnboardingPixelMark width={76} height={80} color={HERO_MARK} />
      <Text style={styles.emptyTitle}>Chat created</Text>
      <Text style={styles.emptyBody}>
        {t('Send the first message to get started', '첫 메시지를 보내 대화를 시작하세요')}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  // 말풍선 바닥에 눈이 맞아야 한다 — 행이 `alignItems: 'flex-end'` 라 이 열도 아래로 붙는다.
  metaColumn: {
    // 배지와 시각이 **같은 줄**에 선다. `children`(배지) 이 먼저라 내 말풍선 왼쪽에서는
    // `1 14:23` 순서가 되고, 시각이 말풍선에 붙는다.
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'flex-end',
    gap: 4,
    marginRight: BUBBLE_META_GAP,
    // 시각이 줄바꿈되면 말풍선이 그만큼 좁아진다 — 한 줄로 붙들어 둔다.
    flexShrink: 0,
  },
  // 상대 쪽은 말풍선 **오른쪽**이라 여백도 순서도 뒤집는다. `row-reverse` 라
  // JSX 순서는 그대로 두고 화면에서만 `14:23 1` 이 된다 — 여기서도 시각이 말풍선에 붙는다.
  metaColumnRight: {
    flexDirection: 'row-reverse',
    marginRight: 0,
    marginLeft: BUBBLE_META_GAP,
  },
  // 상대 말풍선 묶음 — 이름과 [말풍선][시각] 줄을 세로로. 둘 다 내용 폭이라(flex-start) 이름이
  // 길어도 말풍선 줄이 늘어나지 않는다. `flexShrink` 로 아바타 옆 남은 폭 안에 머문다.
  theirStack: { flexShrink: 1, alignItems: 'flex-start' },
  // 시각 열이 말풍선 **바닥**에 눈을 맞춘다 — 예전 행(`bubbleRow`)과 같은 flex-end.
  theirLine: { flexDirection: 'row', alignItems: 'flex-end' },
  metaColumnText: {
    color: redesignColors.onDarkSecondary,
    fontSize: BUBBLE_META_FONT_SIZE,
    fontFamily: fontFamily.regular,
  },
  senderName: {
    // 글자 폭만큼만 — 열 너비로 늘어나면 점프점프가 이름 오른쪽 빈 곳까지 발판으로 잰다.
    // 왼쪽 정렬이라 보이는 모양은 그대로다.
    alignSelf: 'flex-start',
    color: '#E8E9EB',
    fontSize: BUBBLE_SENDER_FONT_SIZE,
    fontFamily: fontFamily.regular,
    marginBottom: BUBBLE_SENDER_GAP,
  },
  // 이름 + "Owner" 한 줄. 이름 아래 간격은 줄이 갖고, 줄 안의 이름은 간격을 뺀다.
  senderNameRow: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    // 글자 크기가 달라(이름 15 · Owner 11) 가운데 정렬이면 작은 글자의 바닥선이 뜬다.
    alignItems: 'baseline',
    gap: 4,
    marginBottom: BUBBLE_SENDER_GAP,
  },
  // 줄 안에서는 줄의 baseline 정렬을 따른다(위 alignSelf 를 되돌린다).
  senderNameInRow: { marginBottom: 0, flexShrink: 1, alignSelf: 'auto' },
  // 이름보다 작고 흐린 보조 글자 — 채팅 목록의 "Owner · 이름" 과 같은 톤.
  ownerTag: {
    flexShrink: 0,
    color: redesignColors.onDarkMuted,
    fontSize: 11,
    fontFamily: fontFamily.semibold,
  },
  dividerRow: { alignItems: 'center', paddingVertical: 12 },
  dividerPill: {
    borderRadius: 6,
    paddingHorizontal: 14,
    paddingVertical: 7,
    backgroundColor: DIVIDER_BG,
  },
  dividerLabel: {
    color: redesignColors.onDarkPrimary,
    fontSize: 13,
    fontFamily: fontFamily.regular,
  },

  // ⚠️ 여기에 `transform: scaleY(-1)` 을 **넣지 마라.** `inverted` FlatList 가 주는
  // 취소 스타일은 {@link ThreadEmptyState} 의 `style` prop 으로 들어와 루트에 얹힌다.
  // 여기서 한 번 더 뒤집으면 두 번 뒤집혀 원래대로 돌아가 버린다.
  empty: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
    paddingHorizontal: 24,
  },
  // 히어로 제목과 같은 Michroma. 색은 목업 실측대로 마크보다 한 단계 밝다.
  emptyTitle: {
    marginTop: 8,
    color: dsColor.neutral.n400,
    fontSize: 20,
    fontFamily: fontFamily.display,
    textAlign: 'center',
  },
  emptyBody: {
    color: redesignColors.onDarkSecondary,
    fontSize: 14,
    fontFamily: fontFamily.regular,
    textAlign: 'center',
  },
});
