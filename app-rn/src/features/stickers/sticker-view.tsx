import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';

import Svg, { Path } from 'react-native-svg';

import { MASTICON_COLOR } from '@/features/chats/veil-masticon';
import { crispBox, MasticonSprite } from '@/features/jumpjump/masticon-sprite';
import type { MasticonFrame } from '@/features/jumpjump/masticon-frames';
import { translate } from '@/features/i18n/language-store';
import { fontFamily } from '@/theme';
import { redesignColors } from '@/theme/redesign';

import { STICKER_ART_GRID, type StickerArt } from './sticker-art';
import { applyPose, rowsPath, type ArtPose } from './sticker-art-pose';
import {
  findSticker,
  STICKER_REPEATS,
  type StickerDef,
  type StickerKeyframe,
} from './sticker-catalog';
import type { StickerRef } from './sticker-body';
import { AvatarFigure, CatFigure, DecoLayer, MascotFigure, useAvatarLook } from './sticker-figures';

/**
 * 이모티콘 한 장. 처음 보일 때 세 바퀴(`STICKER_REPEATS`) 연달아 움직이고 멈춘다. 누르면 다시
 * 세 바퀴. 화면의 이모티콘이 전부 계속 움직이면 정신없고 무겁다.
 *
 * 장면은 앞 장면이 끝나야 다음으로 간다(끌어오기와 같은 이어 달리기) — JS 가 잠깐 멈춰도 건너뛰지
 * 않는다. 위치 · 기울기 · 배율은 UI 스레드가 이어서 바꾼다.
 */
export function StickerView({
  sticker,
  senderId,
  size = 104,
  autoplay = true,
  onPress,
  onLongPress,
  testID,
}: {
  sticker: StickerRef;
  /** 보낸 사람 — 내 아바타 이모티콘을 그 사람의 아바타로 그린다. 없으면 나(판 · 미리보기). */
  senderId?: string;
  /** 몸 폭(dp) 근처 — 픽셀이 또렷하게 떨어지는 크기로 맞춘다. */
  size?: number;
  autoplay?: boolean;
  /** 누를 때 할 일 — 기본은 "다시 움직이기". 미리보기는 여기에 "보내기" 를 준다. */
  onPress?: () => void;
  onLongPress?: () => void;
  testID?: string;
}) {
  const def = findSticker(sticker.pack, sticker.id);
  if (!def) {
    // 새 앱이 보낸, 이 앱이 모르는 이모티콘.
    return (
      <Text style={styles.unknown} testID={testID}>
        {translate('(Sticker)', '(이모티콘)')}
      </Text>
    );
  }
  return (
    <KnownSticker
      def={def}
      {...(senderId !== undefined && { senderId })}
      color={MASTICON_COLOR[sticker.tint]}
      size={size}
      autoplay={autoplay}
      {...(onPress && { onPress })}
      {...(onLongPress && { onLongPress })}
      {...(testID !== undefined && { testID })}
    />
  );
}

function KnownSticker({
  def,
  senderId,
  color,
  size,
  autoplay,
  onPress,
  onLongPress,
  testID,
}: {
  def: StickerDef;
  senderId?: string;
  color: string;
  size: number;
  autoplay: boolean;
  onPress?: () => void;
  onLongPress?: () => void;
  testID?: string;
}) {
  const box = useMemo(() => crispBox(size), [size]);
  // 그림 한 장짜리는 프레임이 없다 — 스프라이트만 장면마다 그림을 바꾼다.
  const rest: MasticonFrame | null = def.kind === 'sprite' ? def.rest : null;
  const [frame, setFrame] = useState<MasticonFrame | null>(rest);
  // 칸 그림(핑크 · 주황 · 문어)의 지금 부위 모습. 멈춰 있을 때는 원래 그림.
  const [pose, setPose] = useState<ArtPose | undefined>(undefined);
  // 마스티콘 캐릭터 · 내 아바타의 지금 장면(모습 · 자세 · 장식). 멈춰 있을 때는 null.
  const [scene, setScene] = useState<StickerKeyframe | null>(null);
  const avatarLook = useAvatarLook(senderId);
  // 마스티콘 · 아바타는 정사각 상자(위 · 옆에 장식 자리).
  const square = def.kind === 'mascot' || def.kind === 'avatar' || def.kind === 'cat';
  const [playId, setPlayId] = useState(autoplay ? 1 : 0);
  const dy = useSharedValue(0);
  const tilt = useSharedValue(0);
  const sx = useSharedValue(1);
  const sy = useSharedValue(1);

  useEffect(() => {
    if (playId === 0) return undefined;
    const frames: StickerKeyframe[] = [];
    for (let i = 0; i < STICKER_REPEATS; i += 1) frames.push(...def.keyframes);
    let timer: ReturnType<typeof setTimeout> | null = null;
    const play = (i: number) => {
      const kf = frames[i];
      if (!kf) {
        setFrame(rest);
        setPose(undefined);
        setScene(null);
        dy.set(withTiming(0, { duration: 120 }));
        tilt.set(withTiming(0, { duration: 120 }));
        sx.set(1);
        sy.set(1);
        return;
      }
      const next = frames[i + 1] ?? kf;
      const timing = { duration: kf.ms, easing: Easing.inOut(Easing.quad) };
      if (kf.frame) setFrame(kf.frame);
      setPose(kf.pose);
      setScene(kf);
      dy.set((kf.dy ?? 0) * box.height);
      dy.set(withTiming((next.dy ?? 0) * box.height, timing));
      tilt.set(kf.tilt ?? 0);
      tilt.set(withTiming(next.tilt ?? 0, timing));
      sx.set(kf.sx ?? 1);
      sy.set(kf.sy ?? 1);
      timer = setTimeout(() => play(i + 1), kf.ms);
    };
    play(0);
    return () => {
      if (timer !== null) clearTimeout(timer);
    };
  }, [playId, def, rest, box.height, dy, tilt, sx, sy]);

  // 배율은 발바닥 기준 — 줄어든 만큼 내려 발을 붙인다.
  const style = useAnimatedStyle(() => ({
    transform: [
      { translateY: dy.value + (box.height * (1 - sy.value)) / 2 },
      { rotate: `${tilt.value}deg` },
      { scaleX: sx.value },
      { scaleY: sy.value },
    ],
  }));

  const replay = useCallback(() => setPlayId((n) => n + 1), []);

  return (
    <Pressable
      onPress={onPress ?? replay}
      {...(onLongPress && { onLongPress })}
      delayLongPress={280}
      accessibilityRole="image"
      accessibilityLabel={`${translate('Sticker', '이모티콘')} ${def.label}`}
      testID={testID}
      style={{ width: square ? box.height : box.width, height: box.height }}
    >
      <Animated.View style={style}>
        {/* 이모티콘은 검정 화면 위에 그대로 선다 — 같은 색 말풍선이 없으니 외곽선이 필요 없다. */}
        {def.kind === 'art' ? (
          <ArtFigure art={def.art} pose={pose} size={box.height} />
        ) : def.kind === 'mascot' ? (
          <MascotFigure character={def.character} look={scene?.look ?? 0} size={box.height} />
        ) : def.kind === 'avatar' ? (
          <AvatarFigure look={avatarLook} scene={scene} size={box.height} />
        ) : def.kind === 'cat' ? (
          <CatFigure cat={def.cat} scene={scene} size={box.height} />
        ) : frame ? (
          <MasticonSprite frame={frame} color={color} outline={false} box={box} />
        ) : null}
      </Animated.View>
      <DecoLayer decos={scene?.decos} size={box.height} />
    </Pressable>
  );
}

/** 판(고르는 곳)에 놓는 작은 이모티콘 — 멈춘 그림 + 이름. */
export function StickerThumb({
  def,
  color,
  size,
  hideLabel = false,
}: {
  def: StickerDef;
  color: string;
  size: number;
  /** 캐릭터 탭처럼 그림만. */
  hideLabel?: boolean;
}) {
  const box = useMemo(() => crispBox(size), [size]);
  // 마스티콘 · 아바타는 움직임마다 달라 보이게 대표 장면(`poster`)을 장식과 함께 보여 준다.
  const poster =
    def.kind === 'mascot' || def.kind === 'avatar' || def.kind === 'cat'
      ? def.keyframes[def.poster]
      : null;
  return (
    <View style={styles.thumb}>
      {def.kind === 'art' ? (
        <ArtFigure art={def.art} pose={undefined} size={box.height} />
      ) : def.kind === 'mascot' ? (
        <View style={{ width: box.height, height: box.height }}>
          <MascotFigure character={def.character} look={poster?.look ?? 0} size={box.height} />
          {/* 탭 아이콘(이름 없이 작게)은 캐릭터만 — 장식이 붙으면 탭마다 다른 표시처럼 보인다. */}
          {hideLabel ? null : <DecoLayer decos={poster?.decos} size={box.height} />}
        </View>
      ) : def.kind === 'avatar' ? (
        <View style={{ width: box.height, height: box.height }}>
          <AvatarThumb scene={poster ?? null} size={box.height} />
          {hideLabel ? null : <DecoLayer decos={poster?.decos} size={box.height} />}
        </View>
      ) : def.kind === 'cat' ? (
        <View style={{ width: box.height, height: box.height }}>
          <CatFigure cat={def.cat} scene={poster ?? null} size={box.height} />
          {hideLabel ? null : <DecoLayer decos={poster?.decos} size={box.height} />}
        </View>
      ) : (
        <MasticonSprite frame={def.rest} color={color} outline={false} box={box} />
      )}
      {hideLabel ? null : <Text style={styles.thumbLabel}>{def.label}</Text>}
    </View>
  );
}

/** 판의 내 아바타 — 늘 나. */
function AvatarThumb({ scene, size }: { scene: StickerKeyframe | null; size: number }) {
  const look = useAvatarLook();
  return <AvatarFigure look={look} scene={scene} size={size} />;
}

/**
 * 칸 그림 한 장면 — 배경 없이(누끼) 캐릭터 색 칸 · 몸 안 검은 칸 · 장식을 SVG 로. 장면이 바뀔 때만
 * 다시 계산한다(80×80 칸 · 장면은 몇 개뿐).
 */
function ArtFigure({
  art,
  pose,
  size,
}: {
  art: StickerArt;
  pose: ArtPose | undefined;
  size: number;
}) {
  const paths = useMemo(() => {
    const f = applyPose(art, pose);
    return {
      fill: rowsPath(f.fill) + f.parts.map((p) => rowsPath(p.rows, p.x, p.y)).join(''),
      dark: rowsPath(f.dark),
    };
  }, [art, pose]);
  return (
    <Svg width={size} height={size} viewBox={`0 0 ${STICKER_ART_GRID} ${STICKER_ART_GRID}`}>
      <Path d={paths.fill} fill={art.color} />
      <Path d={paths.dark} fill="#000000" />
    </Svg>
  );
}

const styles = StyleSheet.create({
  unknown: {
    color: redesignColors.onDarkSecondary,
    fontSize: 14,
    fontFamily: fontFamily.regular,
    paddingVertical: 8,
  },
  thumb: { alignItems: 'center', gap: 4 },
  thumbLabel: {
    color: redesignColors.onDarkSecondary,
    fontSize: 11,
    fontFamily: fontFamily.regular,
  },
});
