import { useEffect, useState } from 'react';
import { PixelRatio, Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { FadeInDown, useReducedMotion } from 'react-native-reanimated';
import Svg, { Path } from 'react-native-svg';

import { useT } from '@/features/i18n/language-store';
import { SCENE_FPS, type ChibiLook } from '@/features/pixel-character/motion/scene-frame';
import { dsColor, dsType } from '@/theme/design-system';

import {
  POKE_ANIM_SEC,
  POKE_CHAR_WIDTH,
  POKE_LEFT_X,
  POKE_RIGHT_X,
  POKE_STAGE_FLOOR,
  POKE_STAGE_HEIGHT,
  POKE_STAGE_WIDTH,
  POKE_TALK_SEC,
  pokeStageFrame,
  stagePaths,
  type StageSide,
} from '../poke-stage-frame';
import type { PokeChatMessage, StageCue } from '../poke-store';

/** 쪽마다 머리 위에 쌓는 글 수(목업). */
const PER_SIDE = 3;
/** 머리 꼭대기(논리 y) — 말풍선 묶음의 바닥이 여기서 조금 위다. */
const HEAD_TOP = POKE_STAGE_FLOOR - 18 * 4;

/**
 * 콕 채팅 무대 (2026-11-11 목업) — 두 캐릭터 + 머리 위 말풍선.
 *
 * 캐릭터는 기존 픽셀 모션 그림(`sprite`)으로 그리지만 **말풍선은 픽셀이 아닌 보통 글자**다
 * (사용자 요청 2026-11-11 — 목업은 글자를 픽셀로 깎아 그렸다). 내 글은 라임, 상대 글은 흰색.
 * 새 글일수록 진하고 오래된 글은 흐리다. 무대를 누르면 상대를 다시 콕 찌른다.
 */
export function PokeStage(props: {
  width: number;
  selfId: string;
  look: Readonly<Record<StageSide, ChibiLook>>;
  messages: readonly PokeChatMessage[];
  lastPoke: StageCue | null;
  lastSpeak: StageCue | null;
  onPokePeer: () => void;
  peerName: string;
}) {
  const t = useT();
  const reduced = useReducedMotion();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    // 깜빡임 · 입 모양 · 콕 연출 모두 같은 박자. 모션을 줄이면 1초에 한 번(깜빡임만).
    const timer = setInterval(() => setNow(Date.now()), reduced ? 1000 : 1000 / SCENE_FPS);
    return () => clearInterval(timer);
  }, [reduced]);

  const sideOf = (userId: string): StageSide => (userId === props.selfId ? 'me' : 'peer');
  const pokeT = props.lastPoke ? (now - props.lastPoke.startedAt) / 1000 : Infinity;
  const speakT = props.lastSpeak ? (now - props.lastSpeak.startedAt) / 1000 : Infinity;
  const poke =
    !reduced && props.lastPoke && pokeT < POKE_ANIM_SEC
      ? { by: sideOf(props.lastPoke.by), t: Math.max(0, pokeT) }
      : null;
  const talking =
    !reduced && props.lastSpeak && speakT < POKE_TALK_SEC ? sideOf(props.lastSpeak.by) : null;

  const scale = props.width / POKE_STAGE_WIDTH;
  const height = POKE_STAGE_HEIGHT * scale;
  const frameNow = reduced ? 0 : now / 1000;
  const look = props.look;
  const paths = stagePaths(
    pokeStageFrame({ look, now: frameNow, poke, talking }),
    props.width,
    PixelRatio.get(),
  );

  const ordered = props.messages;
  const ageOf = (id: string) => ordered.length - 1 - ordered.findIndex((m) => m.id === id);
  const column = (side: StageSide) =>
    ordered.filter((m) => sideOf(m.fromUserId) === side).slice(-PER_SIDE);

  const bubbleBottom = height - HEAD_TOP * scale + 6;
  const tailOffset = (POKE_CHAR_WIDTH / 2) * scale;

  return (
    <View style={styles.wrap}>
      {(['peer', 'me'] as const).map((side) => {
        const items = column(side);
        if (items.length === 0) return null;
        const charLeft = (side === 'peer' ? POKE_LEFT_X : POKE_RIGHT_X) * scale;
        return (
          <View
            key={side}
            pointerEvents="none"
            style={[
              styles.talk,
              { bottom: bubbleBottom },
              side === 'peer'
                ? { left: 14, alignItems: 'flex-start' }
                : { right: 14, alignItems: 'flex-end' },
            ]}
          >
            {items.map((m, i) => {
              const age = ageOf(m.id);
              const last = i === items.length - 1;
              const text =
                m.kind === 'poke'
                  ? t('Poke!', '콕!')
                  : (m.text ?? t("Can't open this message", '열 수 없는 메시지'));
              return (
                <Animated.View
                  key={m.id}
                  entering={reduced ? undefined : FadeInDown.duration(240)}
                  style={{ opacity: age === 0 ? 1 : age <= 2 ? 0.62 : 0.38 }}
                >
                  <View
                    style={[styles.bubble, side === 'me' ? styles.bubbleMine : styles.bubblePeer]}
                    accessibilityLabel={text}
                  >
                    <Text
                      style={[
                        styles.bubbleText,
                        m.text === null && m.kind === 'text' && styles.bubbleMuted,
                      ]}
                    >
                      {text}
                    </Text>
                  </View>
                  {last ? (
                    <View
                      style={[
                        styles.tail,
                        side === 'me' ? styles.bubbleMine : styles.bubblePeer,
                        side === 'peer'
                          ? { marginLeft: Math.max(8, charLeft + tailOffset - 14 - 4) }
                          : {
                              alignSelf: 'flex-end',
                              marginRight: Math.max(
                                8,
                                props.width - (charLeft + tailOffset) - 14 - 4,
                              ),
                            },
                      ]}
                    />
                  ) : null}
                </Animated.View>
              );
            })}
          </View>
        );
      })}
      <Pressable
        testID="poke-stage"
        accessibilityRole="button"
        accessibilityLabel={t(
          `Poke ${props.peerName} again`,
          `${props.peerName}님 캐릭터 콕 찌르기`,
        )}
        onPress={props.onPokePeer}
        style={[styles.stage, { height }]}
      >
        <Svg width={props.width} height={height} viewBox={`0 0 ${props.width} ${height}`}>
          {paths.map(({ color, d }, index) => (
            <Path key={index} fill={color} d={d} />
          ))}
        </Svg>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, width: '100%', justifyContent: 'flex-end', overflow: 'hidden' },
  talk: { position: 'absolute', maxWidth: '46%', gap: 6 },
  bubble: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 10 },
  bubblePeer: { backgroundColor: dsColor.neutral.n0 },
  bubbleMine: { backgroundColor: dsColor.primary.p300 },
  bubbleText: { ...dsType.ko.bodyStrong14, color: dsColor.neutral.n800 },
  bubbleMuted: { color: dsColor.neutral.n400 },
  tail: { width: 8, height: 6, marginTop: -1 },
  stage: { width: '100%' },
});
