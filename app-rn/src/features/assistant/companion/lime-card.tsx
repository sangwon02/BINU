import { useEffect } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';

import { useT } from '@/features/i18n/language-store';
import { MasticonSprite } from '@/features/jumpjump/masticon-sprite';
import { fontFamily } from '@/theme';
import { figmaNeutral, redesignColors } from '@/theme/redesign';

import type { Suggestion } from '../suggestion';
import { cardButtons, cardText, dayText, MODEL_OFFER, timeText } from './lime-copy';

/**
 * 라임이 카드 — 말풍선을 누르면 펼쳐진다(2026-10-29 시안). 라임이 머리 위에 전체 폭으로 뜬다.
 * 바탕 #151515 · 테두리 #2C2C2A · 둥글기 18, 머리에 “라임이”(라임색 + 픽셀 아이콘), 주 버튼 라임 · 보조 #262625.
 * 나타날 때 아래에서 살짝 올라온다(200ms). [제보] 는 모든 카드에 좁고 조용하게 둔다 — 제안을 닫지 않는다.
 * 새 모델 제안(`LimeModelOffer`)도 같은 모양이다.
 */

/** 나타날 때 아래에서 살짝 올라온다. */
function useCardRise() {
  const lift = useSharedValue(10);
  const opacity = useSharedValue(0);
  useEffect(() => {
    lift.value = withTiming(0, { duration: 200 });
    opacity.value = withTiming(1, { duration: 200 });
  }, [lift, opacity]);
  return useAnimatedStyle(() => ({
    opacity: opacity.value,
    transform: [{ translateY: lift.value }],
  }));
}

function LimeName() {
  const t = useT();
  return (
    <View style={styles.name}>
      <View style={styles.icon}>
        <MasticonSprite frame="idle_r_0" color={redesignColors.lime} outline={false} />
      </View>
      <Text style={styles.nameText}>{t('Lime', '라임이')}</Text>
    </View>
  );
}

export function LimeCard({
  suggestion,
  title,
  busy = false,
  onPrimary,
  onSecondary,
  onReport,
  onEdit,
}: {
  suggestion: Suggestion;
  /** 일정 제목(카드 본문 · 겹침 줄). */
  title: string;
  busy?: boolean;
  onPrimary: () => void;
  onSecondary: () => void;
  /** 제보 화면을 연다. */
  onReport: () => void;
  /** 일정 카드의 ‘고치기’ — 시트를 연다. */
  onEdit?: () => void;
}) {
  const t = useT();
  const s = suggestion;
  const [primary, secondary] = cardButtons(s.kind);
  const anim = useCardRise();

  const pills: string[] = [];
  if (s.kind === 'travel') {
    if (s.destination) pills.push(s.destination);
    if (s.arriveBy != null) {
      pills.push(t(`Arrive by ${timeText(s.arriveBy)}`, `${timeText(s.arriveBy)}까지 도착`));
    }
  } else {
    if (s.startAt != null) pills.push(dayText(s.startAt), timeText(s.startAt));
    else pills.push(t('Pick a time', '시간 정하기'));
    if (s.place) pills.push(s.place);
  }

  return (
    <Animated.View style={[styles.card, anim]} testID={`lime-card-${s.kind}`}>
      <View style={styles.head}>
        <LimeName />
        {onEdit ? (
          <Pressable
            onPress={onEdit}
            hitSlop={8}
            accessibilityRole="button"
            disabled={busy}
            testID="lime-card-edit"
          >
            <Text style={styles.edit}>{t('Edit', '고치기')}</Text>
          </Pressable>
        ) : null}
      </View>

      <Text style={styles.body} lineBreakStrategyIOS="hangul-word">
        {cardText(s, title)}
      </Text>

      <View style={styles.pills}>
        {pills.map((p) => (
          <Pressable
            key={p}
            onPress={onEdit}
            disabled={!onEdit || busy}
            style={styles.pill}
            accessibilityRole={onEdit ? 'button' : 'text'}
          >
            <Text style={styles.pillText} numberOfLines={1}>
              {p}
            </Text>
          </Pressable>
        ))}
      </View>

      {s.kind === 'conflict' && s.conflicts?.length ? (
        <View style={styles.clashes}>
          {s.conflicts.slice(0, 2).map((c) => (
            <View key={c.id} style={styles.clash} testID={`lime-card-clash-${c.id}`}>
              <Text style={styles.clashTime}>{timeText(c.startAt)}</Text>
              <Text style={styles.clashTitle} numberOfLines={1}>
                {c.title}
                {c.place ? ` · ${c.place}` : ''}
              </Text>
            </View>
          ))}
        </View>
      ) : null}

      <View style={styles.buttons}>
        <Pressable
          onPress={onReport}
          disabled={busy}
          accessibilityRole="button"
          accessibilityState={{ disabled: busy }}
          style={[styles.report, busy && styles.busy]}
          testID="lime-card-report"
        >
          <Text style={styles.reportText}>{t('Report', '제보')}</Text>
        </Pressable>
        <Pressable
          onPress={onSecondary}
          disabled={busy}
          accessibilityRole="button"
          style={[styles.button, styles.secondary]}
          testID="lime-card-secondary"
        >
          <Text style={styles.secondaryText}>{secondary}</Text>
        </Pressable>
        <Pressable
          onPress={onPrimary}
          disabled={busy}
          accessibilityRole="button"
          accessibilityState={{ disabled: busy }}
          style={[styles.button, styles.primary, busy && styles.busy]}
          testID="lime-card-primary"
        >
          <Text style={styles.primaryText}>{primary}</Text>
        </Pressable>
      </View>
    </Animated.View>
  );
}

/**
 * 새 모델 제안 — 앱이 쓰는 모델이 바뀌어 옛 파일만 남은 사람에게 묻는다(`assistantService.modelOfferDue`). 망 종류를
 * 알 수 없어 저절로 받지 않는다.
 */
export function LimeModelOffer({
  bytes,
  usingOld = false,
  onDownload,
  onLater,
}: {
  bytes: number;
  /** 형식이 같은 옛 모델로 판정하는 중 — 받는 동안에도 그 모델로 챙긴다고 말한다. */
  usingOld?: boolean;
  onDownload: () => void;
  onLater: () => void;
}) {
  const t = useT();
  const anim = useCardRise();
  const gb = (bytes / 1e9).toFixed(1);
  const pills = [t(`About ${gb} GB`, `약 ${gb}GB`), t('Wi-Fi recommended', 'Wi-Fi 권장')];

  return (
    <Animated.View style={[styles.card, anim]} testID="lime-model-offer">
      <View style={styles.head}>
        <LimeName />
      </View>
      <Text style={styles.body} lineBreakStrategyIOS="hangul-word">
        {MODEL_OFFER(usingOld)}
      </Text>
      <View style={styles.pills}>
        {pills.map((p) => (
          <View key={p} style={styles.pill}>
            <Text style={styles.pillText} numberOfLines={1}>
              {p}
            </Text>
          </View>
        ))}
      </View>
      <View style={styles.buttons}>
        <Pressable
          onPress={onLater}
          accessibilityRole="button"
          style={[styles.button, styles.secondary]}
          testID="lime-model-offer-later"
        >
          <Text style={styles.secondaryText}>{t('Later', '나중에')}</Text>
        </Pressable>
        <Pressable
          onPress={onDownload}
          accessibilityRole="button"
          style={[styles.button, styles.primary]}
          testID="lime-model-offer-download"
        >
          <Text style={styles.primaryText}>{t('Download', '받기')}</Text>
        </Pressable>
      </View>
    </Animated.View>
  );
}

/** 저장 뒤 잠깐 — 카드 자리에서 2.5초. */
export function LimeToast({ text }: { text: string }) {
  const opacity = useSharedValue(0);
  useEffect(() => {
    opacity.value = withTiming(1, { duration: 180 });
  }, [opacity]);
  const anim = useAnimatedStyle(() => ({ opacity: opacity.value }));
  return (
    <Animated.View
      style={[styles.toast, anim]}
      testID="lime-toast"
      accessibilityLiveRegion="polite"
    >
      <Text style={styles.toastText}>{text}</Text>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: '#151515',
    borderWidth: 1,
    borderColor: '#2C2C2A',
    borderRadius: 18,
    padding: 16,
    gap: 12,
  },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  name: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  icon: { transform: [{ scale: 0.62 }], marginVertical: -6, marginHorizontal: -5 },
  nameText: { color: redesignColors.lime, fontSize: 13, fontFamily: fontFamily.bold },
  edit: { color: figmaNeutral.n300, fontSize: 13, fontFamily: fontFamily.medium },
  body: {
    color: redesignColors.onDarkPrimary,
    fontSize: 15,
    lineHeight: 15 * 1.45,
    fontFamily: fontFamily.medium,
  },
  pills: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  pill: {
    backgroundColor: '#232321',
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  pillText: { color: figmaNeutral.n200, fontSize: 13, fontFamily: fontFamily.medium },
  clashes: { gap: 6 },
  clash: {
    flexDirection: 'row',
    gap: 10,
    borderRadius: 10,
    backgroundColor: '#2A1D1D',
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  clashTime: { color: '#F0A8A8', fontSize: 13, fontFamily: fontFamily.bold },
  clashTitle: { flex: 1, color: figmaNeutral.n200, fontSize: 13, fontFamily: fontFamily.medium },
  buttons: { flexDirection: 'row', gap: 8 },
  button: {
    flex: 1,
    height: 44,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  report: {
    height: 44,
    paddingHorizontal: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#2C2C2A',
    alignItems: 'center',
    justifyContent: 'center',
  },
  reportText: { color: figmaNeutral.n300, fontSize: 14, fontFamily: fontFamily.medium },
  secondary: { backgroundColor: '#262625' },
  secondaryText: { color: figmaNeutral.n200, fontSize: 15, fontFamily: fontFamily.semibold },
  primary: { backgroundColor: redesignColors.lime },
  busy: { opacity: 0.6 },
  primaryText: { color: redesignColors.onLimeHeadline, fontSize: 15, fontFamily: fontFamily.bold },
  toast: {
    alignSelf: 'center',
    backgroundColor: '#151515',
    borderWidth: 1,
    borderColor: '#2C2C2A',
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  toastText: { color: redesignColors.lime, fontSize: 14, fontFamily: fontFamily.semibold },
});
