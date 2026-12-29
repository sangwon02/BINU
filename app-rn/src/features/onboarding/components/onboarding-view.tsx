import { useCallback, useRef, useState } from 'react';
import type { NativeScrollEvent, NativeSyntheticEvent } from 'react-native';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useT } from '@/features/i18n/language-store';
import { useSafeInsets } from '@/theme/use-safe-insets';

import {
  ONBOARDING_HERO_LINES,
  ONBOARDING_PAGES,
  isLastOnboardingPage,
  onboardingIndexFromOffset,
} from '../onboarding-model';
import { OnboardingHeroMark } from './onboarding-hero-mark';
import { useOnboardingLayout } from './use-onboarding-layout';

export interface OnboardingViewProps {
  onFinish: () => void;
}

/** Figma redesign (2026-08) — first-launch 3-page intro before the welcome screen. */
export function OnboardingView({ onFinish }: OnboardingViewProps) {
  const { width, styles, markWidth } = useOnboardingLayout();
  const t = useT();
  const insets = useSafeInsets();
  const [index, setIndex] = useState(0);
  const scrollRef = useRef<ScrollView>(null);

  const handleMomentumEnd = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      setIndex(onboardingIndexFromOffset(event.nativeEvent.contentOffset.x, width));
    },
    [width],
  );

  const handleCta = useCallback(() => {
    if (isLastOnboardingPage(index)) {
      onFinish();
      return;
    }
    const nextIndex = index + 1;
    scrollRef.current?.scrollTo({ x: nextIndex * width, animated: true });
    setIndex(nextIndex);
  }, [index, onFinish, width]);

  return (
    <View style={styles.root}>
      <SafeAreaView style={styles.hero} edges={['top']}>
        <OnboardingHeroMark width={markWidth} />
        <View style={styles.heroTextWrap}>
          {ONBOARDING_HERO_LINES.map((line) => (
            <Text key={line} style={styles.heroLine}>
              {line}
            </Text>
          ))}
        </View>
      </SafeAreaView>

      {/* 카드 높이를 고정하지 않고 내용에 맞춘다 — 고정 높이는 본문이 한 줄 더 감기거나
          (좁은 폭) 하단 인셋이 큰(안드로이드 3버튼 내비바) 기기에서 넘쳐 제목이 잘렸다. */}
      <View style={[styles.card, { paddingBottom: insets.bottom }]}>
        <View style={styles.footer}>
          <View style={styles.dots}>
            {ONBOARDING_PAGES.map((page, i) => {
              const active = i === index;
              return (
                // key 에 활성 여부를 넣어 바뀔 때 새로 마운트한다 — 안드로이드는 이미 떠 있는
                // 뷰에 배경색이 새로 붙으면 borderRadius 를 빼먹고 사각형으로 그렸다.
                <View
                  key={`${page.id}-${active ? 'on' : 'off'}`}
                  style={[styles.dot, active && styles.dotActive]}
                >
                  <Text style={[styles.dotText, active && styles.dotTextActive]}>{i + 1}</Text>
                </View>
              );
            })}
          </View>
          <Pressable
            testID="onboarding-cta"
            onPress={handleCta}
            accessibilityRole="button"
            hitSlop={12}
          >
            <Text style={styles.cta}>{t('Start →', '시작 →')}</Text>
          </Pressable>
        </View>

        <ScrollView
          ref={scrollRef}
          horizontal
          pagingEnabled
          showsHorizontalScrollIndicator={false}
          onMomentumScrollEnd={handleMomentumEnd}
          testID="onboarding-pager"
        >
          {ONBOARDING_PAGES.map((page) => (
            <View key={page.id} style={[styles.page, { width }]}>
              <Text
                style={styles.headline}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.8}
              >
                {t(page.headline, page.headlineKo)}
              </Text>
              <Text style={styles.body}>{t(page.body, page.bodyKo)}</Text>
            </View>
          ))}
        </ScrollView>
      </View>
    </View>
  );
}
