import { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import {
  MASTICON_COLOR,
  MASTICON_FRAME_PATHS,
  type MasticonId,
} from '@/features/chats/veil-masticon';
import { MASTICON_ART } from '@/features/chats/veil-masticon-art';
import { usePeerRecipe } from '@/features/pixel-character/peer-recipes';
import { loadCharacterRecipe } from '@/features/pixel-character/pixel-storage';
import type { CatLook } from '@/features/pixel-character/cat/cat-sprite';
import {
  chibiLookFromRecipe,
  defaultRecipeFor,
} from '@/features/pixel-character/motion/chibi-look';
import {
  catSprite,
  sprite,
  type ChibiLook,
  type ColorRun,
} from '@/features/pixel-character/motion/scene-frame';
import { useAuthStore } from '@/store/auth-store';

import type { StickerKeyframe } from './sticker-catalog';
import { decoPathsByColor, type Deco } from './sticker-deco';

/**
 * 마스티콘 캐릭터 한 장. 채팅방 마스티콘 그림(40칸 · 몸은 가운데 20칸)을 몸이 상자의 2/3 쯤 차게
 * 잘라 그리고, 남는 위 · 옆은 장식 자리다. `look` 은 그 캐릭터 GIF 순서의 몇 번째 장.
 */
export function MascotFigure({
  character,
  look,
  size,
}: {
  character: MasticonId;
  look: number;
  size: number;
}) {
  const sequence = MASTICON_ART[character].sequence;
  const frame = sequence[((look % sequence.length) + sequence.length) % sequence.length] ?? 0;
  const d = MASTICON_FRAME_PATHS[character][frame] ?? '';
  return (
    <Svg width={size} height={size} viewBox="5 3 30 30">
      <Path d={d} fill={MASTICON_COLOR[character]} />
    </Svg>
  );
}

/**
 * 보낸 사람의 아바타 모습. 보낸 사람이 없으면(판 · 보내기 전 미리보기) 나다. 내 조합은 이 폰에, 상대
 * 조합은 받아 둔 것(`peer-recipes`)에 있고 없으면 아이디로 만든 기본 아바타다 — 채팅 모션과 같다.
 * 아바타를 고양이로 둔 사람도 사람 모습(조합의 사람 부분)으로 나온다.
 */
export function useAvatarLook(senderId?: string): ChibiLook {
  const selfId = useAuthStore((s) => s.username);
  // 보낸 사람 아이디는 대소문자가 다를 수 있다(`isMineNormal`) — 나면 내 아이디로 내 조합을 찾는다.
  const mine = senderId === undefined || senderId.toLowerCase() === selfId.toLowerCase();
  const who = mine ? selfId : senderId;
  const peer = usePeerRecipe(mine ? '' : who);
  return useMemo(() => {
    const recipe = (mine ? loadCharacterRecipe(who) : peer) ?? defaultRecipeFor(who || 'me');
    // 고양이 아바타 표시(`cat`)는 빼고 사람 부분만.
    const { cat: _cat, ...human } = chibiLookFromRecipe(recipe);
    return human;
  }, [mine, who, peer]);
}

function runsPath(rects: ColorRun['rects']): string {
  let d = '';
  for (const [x, y, w, h] of rects) d += `M${x} ${y}h${w}v${h}h${-w}z`;
  return d;
}

/** 사람 · 고양이 그림을 상자 가운데에 — 위쪽은 장식 자리로 비운다. */
const HUMAN_VIEWBOX = '-2 -20 96 96';
const CAT_VIEWBOX = '-22 -42 136 136';

/** 아바타(사람) 한 장 — `avatar` 자세. */
export function AvatarFigure({
  look,
  scene,
  size,
}: {
  look: ChibiLook;
  /** 지금 장면. null 이면 가만히 선 모습. */
  scene: StickerKeyframe | null;
  size: number;
}) {
  const runs = useMemo(() => sprite(look, scene?.avatar ?? {}), [look, scene]);
  return <RunsSvg runs={runs} viewBox={HUMAN_VIEWBOX} size={size} />;
}

/** 고양이 한 장 — `cat` 프레임. */
export function CatFigure({
  cat,
  scene,
  size,
}: {
  cat: CatLook;
  scene: StickerKeyframe | null;
  size: number;
}) {
  const runs = useMemo(() => catSprite(cat, scene?.cat ?? 'sit_idle_A', false), [cat, scene]);
  return <RunsSvg runs={runs} viewBox={CAT_VIEWBOX} size={size} />;
}

function RunsSvg({
  runs,
  viewBox,
  size,
}: {
  runs: readonly ColorRun[];
  viewBox: string;
  size: number;
}) {
  return (
    <Svg width={size} height={size} viewBox={viewBox}>
      {runs.map((run, i) => (
        <Path key={i} d={runsPath(run.rects)} fill={run.color} />
      ))}
    </Svg>
  );
}

/** 장식 층 — 몸과 따로 상자 위에 겹친다(몸이 기울어도 장식은 제자리에서 움직인다). */
export function DecoLayer({ decos, size }: { decos: readonly Deco[] | undefined; size: number }) {
  const paths = useMemo(() => decoPathsByColor(decos ?? []), [decos]);
  if (paths.length === 0) return null;
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.center]}>
      <Svg width={size} height={size} viewBox="0 0 100 100">
        {paths.map((p) => (
          <Path key={p.color} d={p.d} fill={p.color} />
        ))}
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  center: { alignItems: 'center', justifyContent: 'center' },
});
