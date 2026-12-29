import { router, useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import {
  Alert,
  BackHandler,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Svg, { Circle } from 'react-native-svg';

import { LucideIcon } from '@/components/icons/lucide-icon';
import { UiIcon } from '@/components/icons/ui-icons';
import { useKeyboardFieldScroll } from '@/features/auth/components/use-keyboard-field-scroll';
import { MASTICON_COLOR, MASTICON_IDS, type MasticonId } from '@/features/chats/veil-masticon';
import { translate, useT, type Translate } from '@/features/i18n/language-store';
import { fontFamily } from '@/theme';
import { redesignColors, redesignLayout, redesignType } from '@/theme/redesign';

import { MakerCanvas } from './components/maker-canvas';
import { OptionPager } from './components/option-pager';
import { PixelArt } from './components/pixel-art';
import {
  CONTEST_DESCRIPTION_MAX,
  CONTEST_NAME_MAX,
  ContestSubmitError,
  submitContestEntry,
} from './contest-api';
import {
  commit,
  emptyCells,
  historyOf,
  isBlank,
  MAKER_COLS,
  redo,
  undo,
  type MakerCells,
  type MakerHistory,
} from './maker-grid';
import { makerGray } from './maker-colors';
import { MAKER_PRESETS } from './maker-presets';
import { saveMasticonImage } from './save-masticon-image';

/**
 * 마스티콘 만들기 — 박람회 콘테스트 지원(2026-10-23 Figma "Customize" 7장).
 *
 * 1. Character — "Make Your Own" 으로 직접 그리거나 기본 9종 중 하나를 고른다(고르면 색만 바꾼다).
 * 2. Color — 정해 둔 9색(마스티콘 색) 중 하나.
 * 3. 완성 — 이름 · 설명을 적어 콘테스트에 지원하거나 갤러리에 그림으로 저장.
 *
 * 들어오는 길은 설정의 "Settings" 제목을 10번 누르는 것(숨은 메뉴).
 */

type Step = 'character' | 'color' | 'done';
/** 고른 캐릭터 — 직접 그리기 또는 기본 마스티콘. */
type Choice = 'own' | MasticonId;

const CHOICES: readonly Choice[] = ['own', ...MASTICON_IDS];

/** 직접 그리는 칸 색 · 기본 캐릭터 미리보기 색(Figma: 라임으로 그리고, 고른 캐릭터는 회색). */
const DRAW_COLOR = redesignColors.lime;
const PREVIEW_COLOR = '#4D4D4D';
/** 꺼진 도구 · 고르지 않은 썸네일. */
const MUTED = makerGray.n500;

/** "그리는 법" 안내 — 누를 때의 언어로 고른다. */
function howTo(t: Translate): string {
  return t(
    'Tap an empty cell to fill it, and tap a filled cell to erase it.\n\n' +
      'Drag your finger to fill or erase many cells at once, matching the first cell you touched.\n\n' +
      'Turn on Mirror to draw the other side at the same time.',
    '빈 칸을 누르면 칠해지고, 칠한 칸을 누르면 지워져요.\n\n' +
      '손가락으로 그으면 처음 누른 칸을 따라 한꺼번에 칠하거나 지워요.\n\n' +
      '좌우대칭을 켜면 반대쪽도 같이 그려져요.',
  );
}

export function MasticonMakerScreen() {
  const t = useT();
  const { width: screenWidth } = useWindowDimensions();
  // 판 양옆에 ‹ › 자리(각 72)를 두고, 칸은 정수 pt 로(칸 선이 번지지 않게).
  const cellSize = Math.max(20, Math.min(26, Math.floor((screenWidth - 144) / MAKER_COLS)));

  const [step, setStep] = useState<Step>('character');
  const [choice, setChoice] = useState<Choice>('own');
  const [tools, setTools] = useState(true);
  const [history, setHistory] = useState<MakerHistory>(() => historyOf(emptyCells()));
  const [mirror, setMirror] = useState(false);
  const [color, setColor] = useState<MasticonId>('lime');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);

  const cells: MakerCells = useMemo(
    () =>
      choice === 'own'
        ? history.present
        : (MAKER_PRESETS.find((p) => p.id === choice)?.cells ?? emptyCells()),
    [choice, history.present],
  );
  const blank = isBlank(cells);
  const hex = MASTICON_COLOR[color];

  const leave = useCallback(() => {
    if (submitted || choice !== 'own' || isBlank(history.present)) {
      router.back();
      return;
    }
    Alert.alert(
      translate('Stop making this Masticon?', '그만 만들까요?'),
      translate('The Masticon you were making will be discarded.', '만들던 마스티콘은 지워져요.'),
      [
        { text: translate('Keep Making', '계속 만들기'), style: 'cancel' },
        {
          text: translate('Discard', '그만두기'),
          style: 'destructive',
          onPress: () => router.back(),
        },
      ],
    );
  }, [submitted, choice, history.present]);

  const goBack = useCallback(() => {
    if (step === 'color') setStep('character');
    else if (step === 'done' && !submitted) setStep('color');
    else leave();
  }, [step, submitted, leave]);

  // 안드로이드 뒤로 버튼도 한 단계씩.
  useFocusEffect(
    useCallback(() => {
      const sub = BackHandler.addEventListener('hardwareBackPress', () => {
        goBack();
        return true;
      });
      return () => sub.remove();
    }, [goBack]),
  );

  // 완성 단계의 이름 · 소개 칸이 자판에 가리지 않게 한다. 두 칸은 링 그림(300) 아래에 있어서
  // 자판이 올라오면 그대로는 자판 · 아래 버튼 줄 뒤로 들어간다 — 포커스된 칸을 스크롤 영역
  // 안으로 끌어올린다(로그인 화면과 같은 훅). 훅은 조건 없이 불러야 해서 단계와 상관없이 둔다.
  const doneScrollRef = useRef<ScrollView>(null);
  const keyboard = useKeyboardFieldScroll<'name' | 'description'>(doneScrollRef);

  const pick = (next: Choice) => {
    setChoice(next);
    setTools(next === 'own');
  };
  const stepChoice = (delta: number) => {
    if (step === 'color') {
      const i = MASTICON_IDS.indexOf(color);
      const next = MASTICON_IDS[(i + delta + MASTICON_IDS.length) % MASTICON_IDS.length];
      if (next) setColor(next);
      return;
    }
    const i = CHOICES.indexOf(choice);
    const next = CHOICES[(i + delta + CHOICES.length) % CHOICES.length];
    if (next) pick(next);
  };

  const confirmClear = () => {
    Alert.alert(
      t('Clear everything?', '모두 지울까요?'),
      t('You can still bring it back with Undo.', '지운 뒤에도 되돌리기로 살릴 수 있어요.'),
      [
        { text: t('Cancel', '취소'), style: 'cancel' },
        {
          text: t('Clear', '지우기'),
          style: 'destructive',
          onPress: () => setHistory((h) => commit(h, emptyCells())),
        },
      ],
    );
  };

  const submit = async () => {
    if (submitting || submitted) return;
    setSubmitting(true);
    try {
      await submitContestEntry({
        name,
        description: description.trim(),
        cells,
        color,
        basedOn: choice === 'own' ? null : choice,
      });
      setSubmitted(true);
    } catch (error) {
      Alert.alert(
        t("Couldn't submit", '지원하지 못했어요'),
        error instanceof ContestSubmitError
          ? error.message
          : t('Please try again in a moment.', '잠시 뒤 다시 시도해 주세요.'),
      );
    } finally {
      setSubmitting(false);
    }
  };

  const save = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const ok = await saveMasticonImage(cells, hex);
      Alert.alert(
        ok
          ? t('Saved to Gallery', '갤러리에 저장했어요')
          : t('Photo access needed', '사진 권한이 필요해요'),
        ok
          ? undefined
          : t('Allow photo access in Settings.', '설정에서 사진 접근을 허용해 주세요.'),
      );
    } catch (error) {
      console.warn('[masticon-maker] save failed', error);
      Alert.alert(
        t("Couldn't save", '저장하지 못했어요'),
        t('Please try again in a moment.', '잠시 뒤 다시 시도해 주세요.'),
      );
    } finally {
      setSaving(false);
    }
  };

  const header = (
    <View style={styles.header}>
      <View style={styles.titleRow}>
        <Pressable
          onPress={goBack}
          hitSlop={12}
          accessibilityRole="button"
          accessibilityLabel={t('Back', '뒤로')}
          testID="maker-back"
        >
          <UiIcon name="chevronLeft" size={26} color={redesignColors.onDarkAccent} />
        </Pressable>
        <Text style={styles.screenTitle}>Customize</Text>
      </View>
      <Text style={styles.subtitle}>{t('Make Your Own Masticon', '나만의 마스티콘 만들기')}</Text>
    </View>
  );

  if (step === 'done') {
    return (
      <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
        <KeyboardAvoidingView
          testID="maker-done-body"
          // iOS 는 KAV(padding)가 자판만큼 줄여 준다. 안드로이드는 창이 줄지 않고 KAV 도 믿을 수
          // 없어(`useKeyboardLift` 주석) 자판 높이(하단 안전영역 제외)를 직접 바닥 패딩으로 얹는다 —
          // iOS 처럼 아래 버튼 줄이 자판 위로 올라오고 스크롤 영역이 그만큼 줄어든다.
          style={[
            styles.flex,
            Platform.OS === 'android' ? { paddingBottom: keyboard.bottomPadding } : null,
          ]}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          {header}
          <ScrollView
            ref={doneScrollRef}
            testID="maker-done-scroll"
            style={styles.flex}
            contentContainerStyle={styles.doneBody}
            keyboardShouldPersistTaps="handled"
            onLayout={keyboard.onViewportLayout}
            onScrollBeginDrag={keyboard.onScrollBeginDrag}
            onScrollEndDrag={keyboard.onScrollEndDrag}
            onMomentumScrollEnd={keyboard.onMomentumScrollEnd}
            onContentSizeChange={keyboard.onContentSizeChange}
          >
            <View style={styles.rings}>
              <Svg width={RING_BOX} height={RING_BOX} style={StyleSheet.absoluteFill}>
                {[RING_BOX / 2 - 1, RING_BOX / 2.6, RING_BOX / 3.9].map((r) => (
                  <Circle
                    key={r}
                    cx={RING_BOX / 2}
                    cy={RING_BOX / 2}
                    r={r}
                    stroke={RING_COLOR}
                    strokeWidth={1}
                    fill="none"
                  />
                ))}
              </Svg>
              <PixelArt cells={cells} color={hex} size={150} crop testID="maker-result" />
            </View>
            <Text style={styles.doneTitle}>
              {submitted
                ? t('Submitted to the Contest', '콘테스트에 지원했어요')
                : t('Your Own Masticon Created', '나만의 마스티콘을 만들었어요')}
            </Text>
            <Text style={styles.doneBodyText}>
              {submitted
                ? t(
                    "Your entry was received. If it's selected, it will be released as a BINU Masticon.",
                    '지원이 접수됐어요. 선정되면 BINU 마스티콘으로 출시돼요.',
                  )
                : t(
                    'Give it a name and enter it in the Masticon Contest.',
                    '이름을 붙여 마스티콘 콘테스트에 지원해 보세요.',
                  )}
            </Text>
            <Text style={styles.fieldLabel}>{t('Masticon Name', '마스티콘 이름')}</Text>
            <TextInput
              value={name}
              onChangeText={setName}
              editable={!submitted}
              maxLength={CONTEST_NAME_MAX}
              placeholder={t('e.g. Boogie', '예: 둠칫이')}
              placeholderTextColor={makerGray.n400}
              style={styles.input}
              returnKeyType="next"
              testID="maker-name"
              onLayout={keyboard.fieldLayout('name')}
              onFocus={keyboard.fieldFocus('name')}
              onBlur={keyboard.fieldBlur}
            />
            <Text style={styles.fieldLabel}>{t('Description (Optional)', '소개 (선택)')}</Text>
            <TextInput
              value={description}
              onChangeText={setDescription}
              editable={!submitted}
              maxLength={CONTEST_DESCRIPTION_MAX}
              placeholder={t('Tell us about this Masticon', '이 마스티콘을 소개해 주세요')}
              placeholderTextColor={makerGray.n400}
              style={[styles.input, styles.inputMulti]}
              multiline
              testID="maker-description"
              // 여러 줄을 치면 칸이 길어진다 — 바닥 좌표가 바뀔 때마다 다시 끌어올려 커서 줄이 보이게 한다.
              onLayout={keyboard.fieldLayout('description')}
              onFocus={keyboard.fieldFocus('description')}
              onBlur={keyboard.fieldBlur}
            />
          </ScrollView>
          <Footer
            primary={
              submitted
                ? { label: t('Close', '닫기'), onPress: () => router.back(), testID: 'maker-close' }
                : {
                    label: submitting
                      ? t('Submitting…', '지원하는 중…')
                      : t('Submit to the Contest', '콘테스트 지원하기'),
                    onPress: () => void submit(),
                    disabled: name.trim().length === 0 || submitting,
                    testID: 'maker-submit',
                  }
            }
            secondary={{
              label: saving ? t('Saving…', '저장하는 중…') : t('Save to Gallery', '갤러리에 저장'),
              onPress: () => void save(),
              disabled: saving,
              testID: 'maker-save',
            }}
          />
        </KeyboardAvoidingView>
      </SafeAreaView>
    );
  }

  const own = step === 'character' && choice === 'own';

  return (
    <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
      {header}
      <View style={styles.progress}>
        <View style={[styles.progressBar, styles.progressOn]} />
        <View style={[styles.progressBar, step === 'color' && styles.progressOn]} />
      </View>

      <View style={styles.stage}>
        <View style={styles.stepTitleRow}>
          <Text style={styles.stepTitle}>
            {step === 'character' ? t('Character', '캐릭터') : t('Color', '색상')}
          </Text>
          {own ? (
            <Pressable
              onPress={() => Alert.alert(t('How to Draw', '그리는 법'), howTo(t))}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel={t('How to Draw', '그리는 법')}
              style={styles.info}
              testID="maker-info"
            >
              <LucideIcon name="infoCircle" size={24} color={redesignColors.lime} />
            </Pressable>
          ) : null}
        </View>

        <View style={styles.canvasRow}>
          <Arrow dir="left" onPress={() => stepChoice(-1)} />
          <MakerCanvas
            cells={cells}
            color={step === 'color' ? hex : own ? DRAW_COLOR : PREVIEW_COLOR}
            cellSize={cellSize}
            editable={own}
            mirror={own && mirror}
            onCommit={(next) => setHistory((h) => commit(h, next))}
            testID="maker-canvas"
          />
          <Arrow dir="right" onPress={() => stepChoice(1)} />
        </View>
      </View>

      <View style={styles.picker}>
        {step === 'color' ? (
          <OptionPager
            items={MASTICON_IDS}
            perPage={5}
            selectedIndex={MASTICON_IDS.indexOf(color)}
            keyOf={(id) => id}
            testID="maker-colors"
            renderItem={(id) => (
              <Pressable
                onPress={() => setColor(id)}
                accessibilityRole="button"
                accessibilityLabel={t(`Color ${id}`, `색 ${id}`)}
                accessibilityState={{ selected: id === color }}
                testID={`maker-color-${id}`}
                style={[
                  styles.swatch,
                  { backgroundColor: MASTICON_COLOR[id] },
                  id === color && styles.swatchOn,
                ]}
              />
            )}
          />
        ) : own && tools ? (
          <View>
            <View style={styles.toolbar} testID="maker-tools">
              <MakeYourOwnChip selected onPress={() => setTools(false)} />
              <Tool
                icon="flipHorizontal"
                label={t('Mirror', '좌우대칭')}
                testID="maker-tool-좌우대칭"
                active={mirror}
                onPress={() => setMirror((m) => !m)}
              />
              <Tool
                icon="undo2"
                label={t('Undo', '되돌리기')}
                testID="maker-tool-되돌리기"
                disabled={history.past.length === 0}
                onPress={() => setHistory(undo)}
              />
              <Tool
                icon="redo2"
                label={t('Redo', '앞으로')}
                testID="maker-tool-앞으로"
                disabled={history.future.length === 0}
                onPress={() => setHistory(redo)}
              />
              <Pressable
                onPress={confirmClear}
                disabled={blank}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel={t('Clear All', '모두 지우기')}
                testID="maker-tool-모두 지우기"
                style={styles.tool}
              >
                <UiIcon name="trash" size={30} color={blank ? MUTED : makerGray.n300} />
              </Pressable>
            </View>
            <View style={styles.toolbarDots} />
          </View>
        ) : (
          <OptionPager
            items={CHOICES}
            perPage={4}
            selectedIndex={CHOICES.indexOf(choice)}
            keyOf={(c) => c}
            testID="maker-characters"
            renderItem={(c) =>
              c === 'own' ? (
                <MakeYourOwnChip selected={choice === 'own'} onPress={() => pick('own')} />
              ) : (
                <Pressable
                  onPress={() => pick(c)}
                  hitSlop={6}
                  accessibilityRole="button"
                  accessibilityLabel={t(`Preset Masticon ${c}`, `기본 마스티콘 ${c}`)}
                  accessibilityState={{ selected: c === choice }}
                  testID={`maker-preset-${c}`}
                >
                  <PixelArt
                    cells={MAKER_PRESETS.find((p) => p.id === c)?.cells ?? emptyCells()}
                    color={c === choice ? redesignColors.lime : makerGray.n400}
                    size={50}
                    crop
                  />
                </Pressable>
              )
            }
          />
        )}
      </View>

      <Footer
        primary={{
          label: t('Confirm', '확인'),
          onPress: () => setStep(step === 'character' ? 'color' : 'done'),
          disabled: blank,
          testID: 'maker-confirm',
        }}
        secondary={{ label: t('Cancel', '취소'), onPress: goBack, testID: 'maker-cancel' }}
      />
    </SafeAreaView>
  );
}

const RING_BOX = 300;
const RING_COLOR = 'rgba(216,248,89,0.35)';

function Arrow({ dir, onPress }: { dir: 'left' | 'right'; onPress: () => void }) {
  const t = useT();
  return (
    <Pressable
      onPress={onPress}
      hitSlop={12}
      accessibilityRole="button"
      accessibilityLabel={dir === 'left' ? t('Previous', '이전') : t('Next', '다음')}
      testID={`maker-arrow-${dir}`}
      style={styles.arrow}
    >
      {dir === 'left' ? (
        <UiIcon name="chevronLeft" size={36} color={redesignColors.lime} />
      ) : (
        <LucideIcon name="chevronRight" size={36} color={redesignColors.lime} strokeWidth={1.5} />
      )}
    </Pressable>
  );
}

function MakeYourOwnChip({ selected, onPress }: { selected: boolean; onPress: () => void }) {
  const t = useT();
  return (
    <Pressable
      onPress={onPress}
      hitSlop={6}
      accessibilityRole="button"
      accessibilityLabel={t('Make Your Own', '직접 만들기')}
      accessibilityState={{ selected }}
      testID="maker-own"
      style={styles.ownChip}
    >
      <Text style={[styles.ownText, { color: selected ? redesignColors.lime : makerGray.n300 }]}>
        {t('Make\nYour Own', '직접\n만들기')}
      </Text>
    </Pressable>
  );
}

function Tool({
  icon,
  label,
  testID,
  active = false,
  disabled = false,
  onPress,
}: {
  icon: 'flipHorizontal' | 'undo2' | 'redo2';
  label: string;
  /** 테스트 계약 — 라벨이 언어에 따라 바뀌어도 그대로다(예전 한국어 라벨 값). */
  testID: string;
  active?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      hitSlop={6}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, selected: active }}
      testID={testID}
      style={styles.tool}
    >
      <LucideIcon
        name={icon}
        size={32}
        strokeWidth={1.5}
        color={active ? redesignColors.lime : disabled ? MUTED : makerGray.n300}
      />
    </Pressable>
  );
}

interface FooterButton {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  testID: string;
}

function Footer({ primary, secondary }: { primary: FooterButton; secondary: FooterButton }) {
  return (
    <View style={styles.footer}>
      <Pressable
        onPress={primary.onPress}
        disabled={primary.disabled}
        accessibilityRole="button"
        accessibilityState={{ disabled: primary.disabled === true }}
        testID={primary.testID}
        style={[styles.button, styles.primary, primary.disabled && styles.disabled]}
      >
        <Text style={styles.primaryText}>{primary.label}</Text>
      </Pressable>
      <Pressable
        onPress={secondary.onPress}
        disabled={secondary.disabled}
        accessibilityRole="button"
        accessibilityState={{ disabled: secondary.disabled === true }}
        testID={secondary.testID}
        style={[styles.button, styles.secondary, secondary.disabled && styles.disabled]}
      >
        <Text style={styles.secondaryText}>{secondary.label}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: redesignColors.background },
  flex: { flex: 1 },
  header: { paddingHorizontal: 18, paddingTop: 12 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  screenTitle: { ...redesignType.displayHero, fontSize: 34, color: redesignColors.onDarkAccent },
  subtitle: {
    marginLeft: 26,
    color: makerGray.n400,
    fontSize: 12,
    fontFamily: fontFamily.regular,
  },
  progress: {
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: 40,
    marginTop: 34,
  },
  progressBar: { flex: 1, height: 3, borderRadius: 2, backgroundColor: makerGray.n500 },
  progressOn: { backgroundColor: redesignColors.lime },
  stage: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  stepTitleRow: {
    alignSelf: 'stretch',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 40,
  },
  stepTitle: { color: redesignColors.onDarkPrimary, fontSize: 22, fontFamily: fontFamily.medium },
  info: { position: 'absolute', right: 40 },
  canvasRow: { flexDirection: 'row', alignItems: 'center' },
  arrow: { width: 72, alignItems: 'center' },
  picker: { paddingHorizontal: 24, paddingBottom: 16 },
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    height: 56,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: makerGray.n500,
    backgroundColor: '#1C1C1C',
    marginTop: 8,
    marginBottom: 8,
  },
  toolbarDots: { height: 21 },
  tool: { padding: 4 },
  ownChip: {
    paddingHorizontal: 4,
    paddingVertical: 2,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: makerGray.n500,
  },
  ownText: { fontSize: 12, lineHeight: 15, textAlign: 'center', fontFamily: fontFamily.regular },
  swatch: { width: 48, height: 48 },
  swatchOn: { borderWidth: 3, borderColor: redesignColors.onDarkPrimary },
  footer: {
    gap: 12,
    paddingHorizontal: 16,
    paddingTop: 16,
    paddingBottom: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: makerGray.n500,
  },
  button: { height: 52, borderRadius: 26, alignItems: 'center', justifyContent: 'center' },
  primary: { backgroundColor: redesignColors.ctaBackground },
  secondary: { borderWidth: 1, borderColor: makerGray.n400 },
  disabled: { opacity: 0.4 },
  primaryText: { color: redesignColors.ctaText, fontSize: 17, fontFamily: fontFamily.semibold },
  secondaryText: {
    color: redesignColors.onDarkPrimary,
    fontSize: 17,
    fontFamily: fontFamily.semibold,
  },
  doneBody: {
    paddingHorizontal: redesignLayout.screenPaddingX + 20,
    paddingTop: 24,
    paddingBottom: 24,
  },
  rings: {
    width: RING_BOX,
    height: RING_BOX,
    alignSelf: 'center',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 28,
  },
  doneTitle: { color: redesignColors.lime, fontSize: 18, fontFamily: fontFamily.medium },
  doneBodyText: {
    marginTop: 8,
    marginBottom: 20,
    color: makerGray.n400,
    fontSize: 12,
    fontFamily: fontFamily.regular,
  },
  fieldLabel: {
    marginTop: 4,
    marginBottom: 6,
    color: makerGray.n300,
    fontSize: 13,
    fontFamily: fontFamily.medium,
  },
  input: {
    backgroundColor: makerGray.n700,
    borderRadius: 6,
    paddingHorizontal: 14,
    paddingVertical: 12,
    marginBottom: 12,
    color: redesignColors.onDarkPrimary,
    fontSize: 15,
    fontFamily: fontFamily.regular,
  },
  inputMulti: { minHeight: 88, textAlignVertical: 'top' },
});
