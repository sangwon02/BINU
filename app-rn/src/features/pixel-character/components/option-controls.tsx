import { memo, useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { useT } from '@/features/i18n/language-store';
import { fontFamily } from '@/theme';
import { redesignColors } from '@/theme/redesign';

import type { CatLook } from '../cat/cat-sprite';
import { BLUSH, compose, mix, SKIN, TILE, type PixelLook } from '../pixel-art';
import { BLUSH_LABELS } from '../pixel-labels';
import { lookKey } from '../pixel-paths';
import { catPhotoGrid } from '../pixel-png';

import { PixelGridView } from './pixel-grid-view';

/** 시안의 썸네일 자르기: 위에서 몇 줄 건너뛰고 몇 줄 보여줄지. */
export type ThumbCrop = { readonly top: number; readonly rows: number };

export const TILE_PADDING = 4;
const MIN_TOUCH = 44;
const SWATCH_GAP = 4;

type ThumbProps = {
  look: PixelLook & { cat?: CatLook };
  crop: ThumbCrop;
  cell: number;
  width: number;
};

function sameThumb(a: ThumbProps, b: ThumbProps): boolean {
  return (
    a.cell === b.cell &&
    a.crop === b.crop &&
    a.width === b.width &&
    lookKey(a.look) === lookKey(b.look)
  );
}

const PixelThumb = memo(function PixelThumb({ look, crop, cell, width }: ThumbProps) {
  // 그림이 같으면 `sameThumb` 이 렌더 자체를 막으므로 look 객체를 그대로 의존해도 된다.
  // 고양이는 crop 대신 프로필 사진 자리(앉은 전신)를 그린다
  const grid = useMemo(
    () => (look.cat ? catPhotoGrid(look.cat) : compose(look).slice(crop.top, crop.top + crop.rows)),
    [look, crop],
  );
  return (
    <View style={[styles.thumb, { width, backgroundColor: TILE[look.tile] }]}>
      <PixelGridView grid={grid} cell={cell} />
    </View>
  );
}, sameThumb);

type OptionTileProps = ThumbProps & {
  id: string | number;
  label: string;
  /** 추천 조합은 시안처럼 그림만 보여 준다. 읽어 주는 이름은 그대로 쓴다. */
  showLabel?: boolean;
  tileWidth: number;
  selected: boolean;
  disabled?: boolean;
  onPress: (id: string | number) => void;
  testID: string;
};

export const OptionTile = memo(
  function OptionTile(props: OptionTileProps) {
    const {
      id,
      label,
      showLabel = true,
      tileWidth,
      selected,
      disabled = false,
      onPress,
      testID,
      ...thumb
    } = props;
    return (
      <Pressable
        testID={testID}
        disabled={disabled}
        onPress={() => onPress(id)}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ selected, disabled }}
        style={[styles.tile, { width: tileWidth }, selected && styles.tileOn]}
      >
        <PixelThumb {...thumb} />
        {showLabel ? (
          <Text numberOfLines={2} style={[styles.tileLabel, selected && styles.tileLabelOn]}>
            {label}
          </Text>
        ) : null}
      </Pressable>
    );
  },
  (a, b) =>
    a.id === b.id &&
    a.label === b.label &&
    a.showLabel === b.showLabel &&
    a.tileWidth === b.tileWidth &&
    a.selected === b.selected &&
    a.disabled === b.disabled &&
    a.onPress === b.onPress &&
    a.testID === b.testID &&
    sameThumb(a, b),
);

export const SwatchRow = memo(function SwatchRow({
  colors,
  selected,
  label,
  onPick,
  disabled = false,
  testIDPrefix,
}: {
  colors: readonly string[];
  selected: number;
  label: string;
  onPick: (index: string | number) => void;
  disabled?: boolean;
  testIDPrefix: string;
}) {
  return (
    <View style={styles.swatches}>
      {colors.map((color, index) => {
        const on = index === selected;
        return (
          <Pressable
            key={color}
            disabled={disabled}
            testID={`${testIDPrefix}-${index}`}
            onPress={() => onPick(index)}
            accessibilityRole="button"
            accessibilityLabel={`${label} ${index + 1}`}
            accessibilityState={{ selected: on, disabled }}
            hitSlop={SWATCH_GAP / 2}
            // 고른 표시는 바깥 테두리라, 바탕과 같은 라임 칸에서도 보인다.
            style={[styles.swatch, on && styles.swatchOn]}
          >
            <View style={[styles.swatchColor, { backgroundColor: color }]} />
          </Pressable>
        );
      })}
    </View>
  );
});

export const BlushChips = memo(function BlushChips({
  skin,
  selected,
  onPick,
  disabled = false,
}: {
  skin: number;
  selected: number;
  onPick: (index: string | number) => void;
  disabled?: boolean;
}) {
  const t = useT();
  return (
    <View style={styles.chips}>
      {BLUSH.map((blush, index) => {
        const on = index === selected;
        const name = BLUSH_LABELS[index];
        return (
          <Pressable
            key={name.en}
            disabled={disabled}
            testID={`character-blush-${index}`}
            onPress={() => onPick(index)}
            accessibilityRole="button"
            accessibilityState={{ selected: on, disabled }}
            style={[styles.chip, on && styles.chipOn]}
          >
            {blush.tint ? (
              <View
                style={[
                  styles.chipDot,
                  { backgroundColor: mix(SKIN[skin], blush.tint, Math.min(1, blush.amount * 2.2)) },
                ]}
              />
            ) : (
              <View style={[styles.chipDot, styles.chipDotNone]} />
            )}
            <Text style={[styles.chipLabel, on && styles.tileLabelOn]}>{t(name.en, name.ko)}</Text>
          </Pressable>
        );
      })}
    </View>
  );
});

const styles = StyleSheet.create({
  thumb: {
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 5,
    overflow: 'hidden',
  },
  tile: {
    minHeight: MIN_TOUCH,
    padding: TILE_PADDING,
    borderRadius: 8,
    borderWidth: 2,
    borderColor: 'transparent',
    backgroundColor: redesignColors.surface,
  },
  tileOn: { borderColor: redesignColors.lime },
  tileLabel: {
    marginTop: 4,
    minHeight: 30,
    color: redesignColors.onDarkSecondary,
    fontSize: 12,
    lineHeight: 15,
    textAlign: 'center',
    fontFamily: fontFamily.regular,
  },
  tileLabelOn: { color: redesignColors.onDarkPrimary },
  // 색은 8개까지라 한 줄에 다 넣는다. 두 줄이면 그 아래 타일이 첫 화면에서 잘린다.
  swatches: { flexDirection: 'row', gap: SWATCH_GAP },
  swatch: {
    flex: 1,
    maxWidth: MIN_TOUCH,
    height: MIN_TOUCH,
    padding: 4,
    borderRadius: 10,
    borderWidth: 2,
    borderColor: 'transparent',
  },
  swatchOn: { borderColor: redesignColors.lime },
  swatchColor: {
    flex: 1,
    borderRadius: 6,
    // 검정에 가까운 머리색이 어두운 화면에 묻히지 않게 얇은 선을 두른다.
    borderWidth: 1,
    borderColor: redesignColors.divider,
  },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    minHeight: MIN_TOUCH,
    paddingHorizontal: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 8,
    borderWidth: 2,
    borderColor: 'transparent',
    backgroundColor: redesignColors.surface,
  },
  chipOn: { borderColor: redesignColors.lime },
  chipDot: { width: 14, height: 14, borderRadius: 7 },
  chipDotNone: { borderWidth: 1.5, borderStyle: 'dashed', borderColor: redesignColors.onDarkMuted },
  chipLabel: {
    color: redesignColors.onDarkSecondary,
    fontSize: 13,
    fontFamily: fontFamily.medium,
  },
});
