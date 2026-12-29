import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Alert,
  BackHandler,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

import { LucideIcon } from '@/components/icons/lucide-icon';
import { UiIcon } from '@/components/icons/ui-icons';
import { LimeToggle } from '@/components/lime-toggle';
import { useToastStore } from '@/components/toast';
import { useMasticonReduceMotion } from '@/features/chats/veil-masticon';
import { translate, useT, type Translate } from '@/features/i18n/language-store';
import { useAuthStore } from '@/store/auth-store';
import { fontFamily } from '@/theme';
import { redesignColors, redesignType } from '@/theme/redesign';

import { chibiKey, chibiLookFromPack, type ChibiPack } from './chibi-pack';
import { CatPreview } from './components/cat-preview';
import { CharacterPreview } from './components/character-preview';
import { ChibiStage, OriginalStage } from './components/chibi-figure';
import { CoshowCharacterPanel, useCoshowCharacters } from './coshow-characters';
import {
  BlushChips,
  OptionTile,
  SwatchRow,
  TILE_PADDING,
  type ThumbCrop,
} from './components/option-controls';
import { CAT_FUR, CAT_IRIS, CAT_PATTERN_IDS, DEFAULT_CAT, type CatLook } from './cat/cat-sprite';
import {
  CLOTH,
  EYE_IDS,
  EYES,
  GRID_WIDTH,
  HAIR,
  HAIRC,
  IRISC,
  OUTFIT_IDS,
  PRESETS,
  SKIN,
  TILE,
  type HairId,
} from './pixel-art';
import {
  CAT_PATTERN_LABELS,
  EYE_LABELS,
  HAIR_GROUP_LABELS,
  HAIR_LABELS,
  OUTFIT_LABELS,
} from './pixel-labels';
import { lookKey, snapCell } from './pixel-paths';
import { DEFAULT_RECIPE, randomCat, randomRecipe, type PixelRecipe } from './pixel-recipe';
import { syncMyRecipe } from './peer-recipes';
import { loadCharacterRecipe, saveCharacterRecipe } from './pixel-storage';
import { useCharacterProfilePhoto } from './use-character-profile-photo';

/** 내 아바타를 꾸미고 프로필 사진과 함께 저장한다. */

type TabId = 'face' | 'hair' | 'outfit' | 'background' | 'presets' | 'coshow';

const GUTTER = 16;
const GRID_GAP = 8;
/** 고르는 영역을 조금이라도 더 남기려고 정본 CTA(54)보다 낮춘다. */
const ACTION_HEIGHT = 48;
/** 글자를 크게 해도 탭과 버튼이 고정 높이 안에 들어오는 한도. */
const MAX_FONT_SCALE = 1.3;
const HEADER_HEIGHT = 52;
const TABS_HEIGHT = 52; // 위 여백 4 + 탭 48
const FOOTER_HEIGHT = 65; // 위아래 여백 16 + 버튼 48 + 구분선 1
/** 머리 · 옷 탭에서 색 줄 아래 타일 첫 줄이 스크롤 없이 보이는 높이. */
const MIN_OPTIONS_HEIGHT = 240;
const MIN_PREVIEW_HEIGHT = 160;

/** 고정 UI를 뺀 뒤 고르는 영역부터 확보하고, 남는 만큼만 미리보기에 준다. */
export function previewHeightFor({
  screenHeight,
  topInset,
  bottomInset,
}: {
  screenHeight: number;
  topInset: number;
  bottomInset: number;
}): number {
  const chrome = topInset + bottomInset + HEADER_HEIGHT + TABS_HEIGHT + FOOTER_HEIGHT;
  const room = screenHeight - chrome - MIN_OPTIONS_HEIGHT;
  const cap = Math.round(screenHeight * (screenHeight < 700 ? 0.38 : 0.42));
  return Math.max(MIN_PREVIEW_HEIGHT, Math.min(cap, room));
}

/** 시안과 같은 자르기. 비교가 참조로 되니 상수로 둔다. */
const EYE_CROP: ThumbCrop = { top: 5, rows: 14 };
const HAIR_CROP: ThumbCrop = { top: 0, rows: 24 };
const OUTFIT_CROP: ThumbCrop = { top: 14, rows: 35 };

type Pickers = Record<
  | 'skin'
  | 'blush'
  | 'eye'
  | 'iris'
  | 'hair'
  | 'hairC'
  | 'outfit'
  | 'cloth'
  | 'tile'
  | 'preset'
  | 'catFur'
  | 'catPattern'
  | 'catIris',
  (value: string | number) => void
>;

/** 한 줄에 놓을 칸 수로 타일 폭과 기기 픽셀에 맞춘 칸 크기를 구한다. */
function gridLayout(contentWidth: number, columns: number) {
  const tileWidth = Math.floor((contentWidth - GRID_GAP * (columns - 1)) / columns);
  const thumbWidth = tileWidth - TILE_PADDING * 2 - 4; // 테두리 2 × 2
  return { tileWidth, thumbWidth, cell: snapCell(thumbWidth / GRID_WIDTH) };
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={styles.section}>
      <Text style={styles.sectionTitle}>{title}</Text>
      {children}
    </View>
  );
}

function TileGrid({ children }: { children: ReactNode }) {
  return <View style={styles.tileGrid}>{children}</View>;
}

function HairGroup({
  title,
  ids,
  recipe,
  layout,
  onPick,
  t,
  disabled,
}: {
  title: string;
  ids: readonly HairId[];
  recipe: PixelRecipe;
  layout: ReturnType<typeof gridLayout>;
  onPick: Pickers['hair'];
  t: Translate;
  disabled: boolean;
}) {
  return (
    <Section title={title}>
      <TileGrid>
        {ids.map((id) => (
          <OptionTile
            key={id}
            disabled={disabled}
            id={id}
            testID={`character-option-hair-${id}`}
            label={t(HAIR_LABELS[id].en, HAIR_LABELS[id].ko)}
            look={{ ...recipe, hair: id }}
            crop={HAIR_CROP}
            cell={layout.cell}
            width={layout.thumbWidth}
            tileWidth={layout.tileWidth}
            selected={recipe.hair === id}
            onPress={onPick}
          />
        ))}
      </TileGrid>
    </Section>
  );
}

export function CharacterMakerScreen() {
  const t = useT();
  const { width: screenWidth, height: screenHeight } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const owner = useAuthStore((s) => s.username) ?? 'unknown';
  const reduceMotion = useMasticonReduceMotion();

  const [saved, setSaved] = useState<PixelRecipe | null>(() => loadCharacterRecipe(owner));
  const [recipe, setRecipe] = useState<PixelRecipe>(() => saved ?? { ...DEFAULT_RECIPE });
  // CO-SHOW(이벤트) 캐릭터를 쓰는 중이면 고르는 탭부터 연다
  const [tab, setTab] = useState<TabId>(() => ((saved ?? undefined)?.chibi ? 'coshow' : 'face'));
  const box = useCoshowCharacters();
  const [focused, setFocused] = useState(false);
  const persist = (next: PixelRecipe) => {
    saveCharacterRecipe(owner, next);
    setSaved(next);
    // 상대 앱이 채팅 모션 · 콕 화면에 그리도록 서버에도 올린다(2026-11-11). 실패해도 저장은 그대로다.
    void syncMyRecipe(owner);
  };
  const photo = useCharacterProfilePhoto(owner, recipe, persist);
  const busyRef = useRef(photo.isBusy);
  useEffect(() => {
    busyRef.current = photo.isBusy;
  }, [photo.isBusy]);

  // CO-SHOW 캐릭터를 고르거나 내려놓은 것도 바뀐 것이다 (2026-11-12)
  const dirty =
    lookKey(recipe) !== lookKey(saved ?? DEFAULT_RECIPE) ||
    chibiKey(recipe.chibi) !== chibiKey(saved?.chibi);
  // 아직 저장한 적이 없으면 기본 모습 그대로도 저장할 수 있어야 한다.
  const canSave = saved === null || dirty;

  const leave = useCallback(() => {
    if (busyRef.current()) return;
    if (!dirty) {
      router.back();
      return;
    }
    Alert.alert(
      translate('Leave without saving?', '저장하지 않고 나갈까요?'),
      translate('Your changes will not be saved.', '바꾼 내용은 저장되지 않아요.'),
      [
        { text: translate('Keep Editing', '계속 꾸미기'), style: 'cancel' },
        {
          text: translate('Leave', '나가기'),
          style: 'destructive',
          onPress: () => router.back(),
        },
      ],
    );
  }, [dirty]);

  // 안드로이드 뒤로 버튼도 같은 확인을 거친다.
  useFocusEffect(
    useCallback(() => {
      const sub = BackHandler.addEventListener('hardwareBackPress', () => {
        leave();
        return true;
      });
      return () => sub.remove();
    }, [leave]),
  );

  // 화면을 벗어나면 미리보기 깜빡임을 멈춘다.
  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, []),
  );

  const pickers = useMemo<Pickers>(() => {
    const set = (key: keyof PixelRecipe) => (value: string | number) => {
      // 옵션을 고르면 CO-SHOW 캐릭터는 내려놓는다 — 다시 내가 꾸민 캐릭터로 그린다.
      if (!busyRef.current())
        setRecipe((r) => {
          if (r[key] === value && !r.chibi) return r;
          const { chibi: _drop, ...plain } = r;
          return { ...plain, [key]: value };
        });
    };
    // 고양이 칸 (2026-11-15) — 고르면 CO-SHOW 캐릭터는 내려놓는다.
    const setCat = (key: keyof CatLook) => (value: string | number) => {
      if (!busyRef.current())
        setRecipe((r) => {
          const { chibi: _drop, ...plain } = r;
          const cat = plain.cat ?? DEFAULT_CAT;
          if (cat[key] === value && !r.chibi) return r;
          return { ...plain, cat: { ...cat, [key]: value } };
        });
    };
    return {
      skin: set('skin'),
      blush: set('blush'),
      eye: set('eye'),
      iris: set('iris'),
      hair: set('hair'),
      hairC: set('hairC'),
      outfit: set('outfit'),
      cloth: set('cloth'),
      tile: set('tile'),
      catFur: setCat('fur'),
      catPattern: setCat('pattern'),
      catIris: setCat('iris'),
      // 시안처럼 추천 조합은 블러셔를 건드리지 않는다.
      preset: (index) => {
        if (!busyRef.current())
          setRecipe((r) => {
            const { chibi: _drop, ...plain } = r;
            return { ...plain, ...PRESETS[index as number] };
          });
      },
    };
  }, []);

  const contentWidth = screenWidth - GUTTER * 2;
  const previewHeight = previewHeightFor({
    screenHeight,
    topInset: insets.top,
    bottomInset: insets.bottom,
  });
  const hairColumns = contentWidth >= 328 ? 4 : 3;
  const hairLayout = useMemo(
    () => gridLayout(contentWidth, hairColumns),
    [contentWidth, hairColumns],
  );
  const threeAcross = useMemo(() => gridLayout(contentWidth, 3), [contentWidth]);
  const saveDisabled = photo.busy || (!canSave && !photo.on) || (photo.on && photo.blocked);

  // 이벤트 캐릭터는 칸 데이터 그대로 쓰므로 꾸밀 수 없다 — 꾸미기 탭은 잠그고 누르면 알려 준다.
  const eventLocked = Boolean(recipe.chibi);
  const lockedText = t(
    "Event avatars can't be customized.",
    '이벤트 아바타는 커스텀할 수 없습니다',
  );
  const lockedNotice = () => useToastStore.getState().show(lockedText);
  const allTabs: readonly { id: TabId; label: string }[] = [
    { id: 'coshow', label: t('My Avatars', '내 아바타') },
    { id: 'face', label: t('Face', '얼굴') },
    { id: 'hair', label: recipe.cat ? t('Pattern', '무늬') : t('Hair', '머리') },
    { id: 'outfit', label: t('Outfit', '옷') },
    { id: 'background', label: t('Background', '배경') },
    { id: 'presets', label: t('Picks', '추천') },
  ];
  // 네 발 고양이는 옷을 입지 않는다 — 옷 · 추천(옷 조합) 탭은 숨긴다
  const tabs = recipe.cat
    ? allTabs.filter(({ id }) => id !== 'outfit' && id !== 'presets')
    : allTabs;
  const originalOf = (id: string | undefined) =>
    id ? (box.items.find((c) => c.id === id)?.original ?? null) : null;
  const pickCoshow = (pack: ChibiPack | null) => {
    if (busyRef.current()) return;
    setRecipe((r) => {
      const { chibi: _drop, cat: _cat, ...plain } = r;
      return pack ? { ...plain, chibi: pack } : plain;
    });
  };
  const pickCat = () => {
    if (busyRef.current()) return;
    setRecipe((r) => {
      const { chibi: _drop, ...plain } = r;
      return { ...plain, cat: plain.cat ?? DEFAULT_CAT };
    });
  };

  let panel: ReactNode;
  const cat = recipe.cat;
  if (tab === 'face' && cat) {
    panel = (
      <>
        <Section title={t('Fur Color', '털 색')}>
          <SwatchRow
            disabled={photo.busy}
            colors={CAT_FUR.map((c) => c.fur)}
            selected={cat.fur}
            label={t('Fur Color', '털 색')}
            onPick={pickers.catFur}
            testIDPrefix="character-cat-fur"
          />
        </Section>
        {/* 블러셔는 없다 — 고양이 그림에 볼 칸이 없다 */}
        <Section title={t('Eye Color', '눈 색')}>
          <SwatchRow
            disabled={photo.busy}
            colors={CAT_IRIS}
            selected={cat.iris}
            label={t('Eye Color', '눈 색')}
            onPick={pickers.catIris}
            testIDPrefix="character-cat-iris"
          />
        </Section>
      </>
    );
  } else if (tab === 'hair' && cat) {
    panel = (
      <Section title={t('Pattern', '무늬')}>
        <TileGrid>
          {CAT_PATTERN_IDS.map((id) => (
            <OptionTile
              disabled={photo.busy}
              key={id}
              id={id}
              testID={`character-option-cat-pattern-${id}`}
              label={t(CAT_PATTERN_LABELS[id].en, CAT_PATTERN_LABELS[id].ko)}
              look={{ ...recipe, cat: { ...cat, pattern: id } }}
              crop={HAIR_CROP}
              cell={hairLayout.cell}
              width={hairLayout.thumbWidth}
              tileWidth={hairLayout.tileWidth}
              selected={cat.pattern === id}
              onPress={pickers.catPattern}
            />
          ))}
        </TileGrid>
      </Section>
    );
  } else if (tab === 'face') {
    panel = (
      <>
        <Section title={t('Skin', '피부')}>
          <SwatchRow
            disabled={photo.busy}
            colors={SKIN}
            selected={recipe.skin}
            label={t('Skin', '피부')}
            onPick={pickers.skin}
            testIDPrefix="character-skin"
          />
        </Section>
        <Section title={t('Blush', '블러셔')}>
          <BlushChips
            disabled={photo.busy}
            skin={recipe.skin}
            selected={recipe.blush}
            onPick={pickers.blush}
          />
        </Section>
        <Section title={t('Eye Shape', '눈매')}>
          <TileGrid>
            {EYE_IDS.map((id) => (
              <OptionTile
                disabled={photo.busy}
                key={id}
                id={id}
                testID={`character-option-eye-${id}`}
                label={t(EYE_LABELS[id].en, EYE_LABELS[id].ko)}
                look={{ ...recipe, eye: id }}
                crop={EYE_CROP}
                cell={threeAcross.cell}
                width={threeAcross.thumbWidth}
                tileWidth={threeAcross.tileWidth}
                selected={recipe.eye === id}
                onPress={pickers.eye}
              />
            ))}
          </TileGrid>
        </Section>
        <Section title={t('Eye Color', '눈동자 색')}>
          {EYES[recipe.eye].iris ? (
            <SwatchRow
              disabled={photo.busy}
              colors={IRISC}
              selected={recipe.iris}
              label={t('Eye Color', '눈동자 색')}
              onPick={pickers.iris}
              testIDPrefix="character-iris"
            />
          ) : (
            <Text testID="character-no-iris" style={styles.note}>
              {t("This eye shape can't be colored.", '이 눈매는 색을 고를 수 없어요')}
            </Text>
          )}
        </Section>
      </>
    );
  } else if (tab === 'hair') {
    panel = (
      <>
        {/* 머리 목록이 길어서 색을 아래에 두면 한참 내려가야 한다. */}
        <Section title={t('Hair Color', '머리색')}>
          <SwatchRow
            disabled={photo.busy}
            colors={HAIRC}
            selected={recipe.hairC}
            label={t('Hair Color', '머리색')}
            onPick={pickers.hairC}
            testIDPrefix="character-hair-color"
          />
        </Section>
        {(['feminine', 'masculine', 'unisex'] as const).map((group) => (
          <HairGroup
            key={group}
            title={t(HAIR_GROUP_LABELS[group].en, HAIR_GROUP_LABELS[group].ko)}
            ids={Object.keys(HAIR[group]) as HairId[]}
            recipe={recipe}
            layout={hairLayout}
            onPick={pickers.hair}
            t={t}
            disabled={photo.busy}
          />
        ))}
      </>
    );
  } else if (tab === 'outfit') {
    panel = (
      <>
        <Section title={t('Outfit Color', '옷 색')}>
          <SwatchRow
            disabled={photo.busy}
            colors={CLOTH}
            selected={recipe.cloth}
            label={t('Outfit Color', '옷 색')}
            onPick={pickers.cloth}
            testIDPrefix="character-cloth"
          />
        </Section>
        <Section title={t('Outfit', '옷')}>
          <TileGrid>
            {OUTFIT_IDS.map((id) => (
              <OptionTile
                disabled={photo.busy}
                key={id}
                id={id}
                testID={`character-option-outfit-${id}`}
                label={t(OUTFIT_LABELS[id].en, OUTFIT_LABELS[id].ko)}
                look={{ ...recipe, outfit: id }}
                crop={OUTFIT_CROP}
                cell={threeAcross.cell}
                width={threeAcross.thumbWidth}
                tileWidth={threeAcross.tileWidth}
                selected={recipe.outfit === id}
                onPress={pickers.outfit}
              />
            ))}
          </TileGrid>
        </Section>
      </>
    );
  } else if (tab === 'background') {
    panel = (
      <Section title={t('Background Color', '바탕색')}>
        <SwatchRow
          disabled={photo.busy}
          colors={TILE}
          selected={recipe.tile}
          label={t('Background Color', '바탕색')}
          onPick={pickers.tile}
          testIDPrefix="character-tile"
        />
      </Section>
    );
  } else if (tab === 'coshow') {
    panel = (
      <CoshowCharacterPanel
        box={box}
        recipe={recipe}
        onPick={pickCoshow}
        onPickCat={pickCat}
        disabled={photo.busy}
        tileWidth={threeAcross.tileWidth}
        t={t}
      />
    );
  } else {
    panel = (
      <Section title={t('Picks', '추천 조합')}>
        <TileGrid>
          {PRESETS.map((preset, index) => (
            <OptionTile
              disabled={photo.busy}
              key={lookKey(preset)}
              id={index}
              testID={`character-preset-${index}`}
              label={t(`Pick ${index + 1}`, `추천 조합 ${index + 1}`)}
              showLabel={false}
              look={preset}
              crop={HAIR_CROP}
              cell={hairLayout.cell}
              width={hairLayout.thumbWidth}
              tileWidth={hairLayout.tileWidth}
              selected={lookKey({ ...preset, blush: recipe.blush }) === lookKey(recipe)}
              onPress={pickers.preset}
            />
          ))}
        </TileGrid>
      </Section>
    );
  }

  return (
    <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
      <View style={styles.header}>
        <Pressable
          onPress={leave}
          disabled={photo.busy}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={t('Back', '뒤로')}
          testID="character-back"
          style={styles.backButton}
        >
          <UiIcon name="chevronLeft" size={26} color={redesignColors.onDarkAccent} />
        </Pressable>
        <Text style={styles.title}>{t('My Avatar', '내 아바타')}</Text>
        <View style={styles.photoSwitch}>
          <Text style={styles.photoLabel} maxFontSizeMultiplier={MAX_FONT_SCALE}>
            {t('Set as profile', '프로필로 설정')}
          </Text>
          <LimeToggle
            testID="character-profile-photo-switch"
            accessibilityLabel={t('Set as profile', '프로필로 설정')}
            value={photo.value}
            disabled={photo.blocked}
            hitSlop={16}
            style={styles.photoToggle}
            onValueChange={(value) => {
              if (!photo.blocked) photo.toggle(value, recipe);
            }}
          />
        </View>
      </View>

      <View style={styles.previewWrap}>
        {recipe.chibi && originalOf(recipe.chibi.id) ? (
          <OriginalStage
            grid={originalOf(recipe.chibi.id)!}
            width={contentWidth}
            height={previewHeight}
          />
        ) : recipe.chibi ? (
          <ChibiStage
            look={chibiLookFromPack(recipe.chibi)}
            tile={recipe.tile}
            width={contentWidth}
            height={previewHeight}
          />
        ) : recipe.cat ? (
          <CatPreview
            look={recipe.cat}
            tile={recipe.tile}
            width={contentWidth}
            height={previewHeight}
            animate={focused && !reduceMotion}
          />
        ) : (
          <CharacterPreview
            recipe={recipe}
            width={contentWidth}
            height={previewHeight}
            animate={focused && !reduceMotion}
          />
        )}
        {eventLocked ? null : (
          <Pressable
            testID="character-random"
            disabled={photo.busy}
            accessibilityState={{ disabled: photo.busy }}
            onPress={() => {
              if (!busyRef.current())
                // 고양이면 고양이와 바탕만 — 사람 칸은 '내가 꾸민 캐릭터'로 돌아갈 때 그대로 있어야 한다
                setRecipe(
                  recipe.cat
                    ? { ...recipe, cat: randomCat(), tile: Math.floor(Math.random() * TILE.length) }
                    : randomRecipe(),
                );
            }}
            accessibilityRole="button"
            style={styles.random}
          >
            <LucideIcon name="dices" size={18} color={redesignColors.onDarkPrimary} />
            <Text style={styles.randomText}>{t('Shuffle', '랜덤 조합')}</Text>
          </Pressable>
        )}
      </View>

      <View style={styles.tabs} accessibilityRole="tablist">
        {tabs.map(({ id, label }) => {
          const on = id === tab;
          const locked = eventLocked && id !== 'coshow';
          return (
            <Pressable
              key={id}
              testID={`character-tab-${id}`}
              disabled={photo.busy}
              onPress={() => (locked ? lockedNotice() : setTab(id))}
              accessibilityRole="tab"
              accessibilityState={{ selected: on, disabled: photo.busy }}
              accessibilityHint={locked ? lockedText : undefined}
              style={[styles.tab, on && styles.tabOn, locked && styles.tabLocked]}
            >
              <Text
                style={[styles.tabText, on && styles.tabTextOn]}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.8}
                maxFontSizeMultiplier={MAX_FONT_SCALE}
              >
                {label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {/* 탭을 바꾸면 스크롤도 맨 위부터 시작한다. */}
      <ScrollView key={tab} style={styles.options} contentContainerStyle={styles.optionsBody}>
        {panel}
      </ScrollView>

      <View style={styles.footer}>
        {photo.profileError ? (
          <Text style={styles.note}>
            {t(
              "Couldn't load your profile, so the avatar photo can't be changed yet.",
              '프로필을 불러오지 못해서 아직 아바타 사진을 바꿀 수 없어요.',
            )}
          </Text>
        ) : null}
        <Pressable
          testID="character-save"
          onPress={() => photo.save(recipe)}
          disabled={saveDisabled}
          accessibilityRole="button"
          accessibilityState={{ disabled: saveDisabled }}
          style={[styles.action, styles.actionPrimary, saveDisabled && styles.disabled]}
        >
          <Text style={styles.actionPrimaryText}>{t('Save', '저장')}</Text>
        </Pressable>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: redesignColors.background },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: GUTTER - 8,
    height: HEADER_HEIGHT,
  },
  backButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  title: {
    flexShrink: 0,
    color: redesignColors.onDarkPrimary,
    fontSize: 18,
    fontFamily: fontFamily.semibold,
  },
  photoSwitch: {
    marginLeft: 'auto',
    minHeight: 44,
    flexShrink: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  // 줄인 뒤에도 hitSlop을 포함한 터치 높이는 44pt 이상이다.
  photoToggle: { transform: [{ scale: 0.8 }] },
  photoLabel: {
    color: redesignColors.onDarkSecondary,
    fontSize: 10,
    fontFamily: fontFamily.medium,
  },
  previewWrap: { marginHorizontal: GUTTER },
  random: {
    position: 'absolute',
    right: 10,
    bottom: 10,
    minHeight: 44,
    paddingHorizontal: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: 8,
    backgroundColor: 'rgba(13,13,15,0.72)',
  },
  randomText: {
    color: redesignColors.onDarkPrimary,
    fontSize: 13,
    fontFamily: fontFamily.medium,
  },
  tabs: {
    flexDirection: 'row',
    marginTop: 4,
    paddingHorizontal: GUTTER - 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: redesignColors.divider,
  },
  tab: {
    flex: 1,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderBottomWidth: 2,
    borderBottomColor: 'transparent',
  },
  tabOn: { borderBottomColor: redesignColors.lime },
  // 이벤트 캐릭터를 쓰는 동안 꾸미기 탭은 흐리게 (누르면 안내만)
  tabLocked: { opacity: 0.35 },
  tabText: {
    color: redesignColors.onDarkSecondary,
    fontSize: 15,
    fontFamily: fontFamily.medium,
  },
  tabTextOn: { color: redesignColors.onDarkAccent, fontFamily: fontFamily.semibold },
  options: { flex: 1 },
  optionsBody: { paddingHorizontal: GUTTER, paddingTop: 12, paddingBottom: 16, gap: 16 },
  section: { gap: 8 },
  sectionTitle: {
    color: redesignColors.onDarkSecondary,
    fontSize: 13,
    fontFamily: fontFamily.medium,
  },
  tileGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: GRID_GAP },
  note: {
    color: redesignColors.onDarkSecondary,
    fontSize: 13,
    lineHeight: 18,
    fontFamily: fontFamily.regular,
  },
  footer: {
    gap: 4,
    paddingHorizontal: GUTTER,
    paddingTop: 8,
    paddingBottom: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: redesignColors.divider,
  },
  action: {
    height: ACTION_HEIGHT,
    borderRadius: 4,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  actionPrimary: { alignSelf: 'stretch', backgroundColor: redesignColors.ctaBackground },
  actionPrimaryText: { ...redesignType.ctaLabel, color: redesignColors.ctaText },
  disabled: { opacity: 0.4 },
});
