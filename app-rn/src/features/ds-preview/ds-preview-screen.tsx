import { useRouter } from 'expo-router';
import { useState, type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import {
  DsButton,
  DsCheckbox,
  DsIconButton,
  DsRadio,
  DsToggle,
  type DsScheme,
} from '@/components/ds';
import { UiIcon } from '@/components/icons/ui-icons';
import { LimeToggle } from '@/components/lime-toggle';
import { dsColor, dsType } from '@/theme/design-system';
import { redesignColors, redesignLayout, redesignRadius, redesignType } from '@/theme/redesign';

/**
 * ⚠️ DEV 전용 — 디자인 시스템 컴포넌트를 눈으로 확인하는 미리보기 화면.
 * 설정 화면 DEBUG 카드(`__DEV__`)에서만 들어온다. 라이트/다크 두 판을 같은 화면에 그리고,
 * 맨 아래에 "지금 앱에 있는 것 ↔ 디자인 시스템" 을 나란히 놓아 바뀌는 정도를 비교한다.
 */
export function DsPreviewScreen() {
  const router = useRouter();

  return (
    <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
      <View style={styles.header}>
        <Pressable accessibilityRole="button" onPress={() => router.back()} hitSlop={10}>
          <UiIcon name="chevronLeft" color={dsColor.neutral.n0} />
        </Pressable>
        <Text style={[dsType.ko.titleStrong18, styles.headerTitle]}>Design System Preview</Text>
      </View>
      <ScrollView contentContainerStyle={styles.content}>
        <Board scheme="light" />
        <Board scheme="dark" />
        <Compare />
      </ScrollView>
    </SafeAreaView>
  );
}

function Board({ scheme }: { scheme: DsScheme }) {
  const [toggle, setToggle] = useState(true);
  const [checkM, setCheckM] = useState(true);
  const [checkS, setCheckS] = useState(false);
  const [radio, setRadio] = useState(0);
  const dark = scheme === 'dark';
  const text = dark ? dsColor.neutral.n0 : dsColor.neutral.n800;
  const noop = () => undefined;

  return (
    <View
      style={[styles.board, { backgroundColor: dark ? dsColor.neutral.n800 : dsColor.neutral.n0 }]}
    >
      <Text style={[dsType.ko.titleStrong18, { color: text }]}>{dark ? 'Dark' : 'Light'}</Text>

      <Section title="Button · medium" color={text}>
        <View style={styles.row}>
          <DsButton
            label="Text"
            onPress={noop}
            variant="black"
            scheme={scheme}
            style={styles.flex}
          />
          <DsButton
            label="Text"
            onPress={noop}
            variant="secondary"
            scheme={scheme}
            style={styles.flex}
          />
          <DsButton
            label="Text"
            onPress={noop}
            variant="primary"
            scheme={scheme}
            style={styles.flex}
          />
        </View>
        <DsButton
          label="Disabled (임시 0.4)"
          onPress={noop}
          variant="primary"
          scheme={scheme}
          disabled
        />
      </Section>

      <Section title="Button · large" color={text}>
        <DsButton label="Text" onPress={noop} variant="black" size="large" scheme={scheme} />
        <DsButton label="Text" onPress={noop} variant="secondary" size="large" scheme={scheme} />
        <DsButton label="Text" onPress={noop} variant="primary" size="large" scheme={scheme} />
      </Section>

      <Section title="Toggle · Checkbox · Radio (눌러 보세요)" color={text}>
        <View style={styles.row}>
          <DsToggle value={toggle} onValueChange={setToggle} scheme={scheme} />
          <DsToggle value={!toggle} onValueChange={(v) => setToggle(!v)} scheme={scheme} />
          <DsCheckbox value={checkM} onValueChange={setCheckM} scheme={scheme} />
          <DsCheckbox value={!checkM} onValueChange={(v) => setCheckM(!v)} scheme={scheme} />
          <DsCheckbox value={checkS} onValueChange={setCheckS} size="small" scheme={scheme} />
          <DsRadio selected={radio === 0} onSelect={() => setRadio(0)} scheme={scheme} />
          <DsRadio selected={radio === 1} onSelect={() => setRadio(1)} scheme={scheme} />
        </View>
      </Section>

      <Section title="Icon button" color={text}>
        <View style={styles.row}>
          <DsIconButton
            renderIcon={(c) => <UiIcon name="search" color={c} />}
            onPress={noop}
            accessibilityLabel="search"
            scheme={scheme}
          />
          <DsIconButton
            renderIcon={(c) => <UiIcon name="moreHorizontal" color={c} />}
            onPress={noop}
            accessibilityLabel="more"
            scheme={scheme}
            alert
          />
        </View>
      </Section>
    </View>
  );
}

/** 지금 앱에 들어가 있는 것과 디자인 시스템 컴포넌트를 같은 검정 배경에서 비교. */
function Compare() {
  const [on, setOn] = useState(true);
  const noop = () => undefined;
  const label = { color: dsColor.neutral.n300 };

  return (
    <View style={[styles.board, { backgroundColor: dsColor.neutral.n800 }]}>
      <Text style={[dsType.ko.titleStrong18, { color: dsColor.neutral.n0 }]}>
        지금 앱 ↔ 디자인 시스템
      </Text>

      <Text style={[dsType.ko.labelMedium12, label]}>
        지금: 시작 화면 CTA (높이 56 · 둥글기 18 · 18pt)
      </Text>
      <Pressable style={styles.currentCta} onPress={noop}>
        <Text style={[redesignType.ctaLabel, { color: redesignColors.ctaText }]}>
          Get Started with BINU
        </Text>
      </Pressable>
      <Text style={[dsType.ko.labelMedium12, label]}>
        디자인 시스템: large primary (높이 54 · 각짐 · 16pt)
      </Text>
      <DsButton
        label="Get Started with BINU"
        onPress={noop}
        variant="primary"
        size="large"
        scheme="dark"
      />

      <View style={styles.row}>
        <View style={styles.compareCell}>
          <Text style={[dsType.ko.labelMedium12, label]}>지금: LimeToggle</Text>
          <LimeToggle value={on} onValueChange={setOn} />
        </View>
        <View style={styles.compareCell}>
          <Text style={[dsType.ko.labelMedium12, label]}>디자인 시스템: DsToggle</Text>
          <DsToggle value={on} onValueChange={setOn} scheme="dark" />
        </View>
      </View>
    </View>
  );
}

function Section({
  title,
  color,
  children,
}: {
  title: string;
  color: string;
  children: ReactNode;
}) {
  return (
    <View style={styles.section}>
      <Text style={[dsType.ko.labelMedium12, { color, opacity: 0.6 }]}>{title}</Text>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: dsColor.neutral.n800 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 20, height: 44 },
  headerTitle: { color: dsColor.neutral.n0 },
  content: { padding: 20, gap: 20 },
  board: {
    borderRadius: 16,
    padding: 20,
    gap: 16,
    borderWidth: 1,
    borderColor: dsColor.neutral.n600,
  },
  section: { gap: 10 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, flexWrap: 'wrap' },
  flex: { flex: 1 },
  compareCell: { gap: 8, flex: 1 },
  currentCta: {
    height: redesignLayout.ctaHeight,
    borderRadius: redesignRadius.cta,
    backgroundColor: redesignColors.ctaBackground,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
