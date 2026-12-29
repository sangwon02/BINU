// 휴대폰 이모티콘을 PC 화면에 — 그림 · 움직임 데이터는 휴대폰 코드(app-rn stickers)를 그대로 쓰고,
// 그리는 것만 웹(svg + CSS transform)으로 옮겼다. 휴대폰 sticker-view.tsx 와 같은 순서로 그린다.
import { useEffect, useMemo, useState } from 'react';

import { MASTICON_COLOR, MASTICON_FRAME_PATHS } from '@/features/chats/veil-masticon';
import { MASTICON_ART } from '@/features/chats/veil-masticon-art';
import { MASTICON_FRAMES, MASTICON_VIEWPORT } from '@/features/jumpjump/masticon-frames';
import {
  chibiLookFromRecipe,
  defaultRecipeFor,
} from '@/features/pixel-character/motion/chibi-look';
import { catSprite, sprite, type ColorRun } from '@/features/pixel-character/motion/scene-frame';
import type { PixelRecipe } from '@/features/pixel-character/pixel-recipe';
import { STICKER_ART_GRID } from '@/features/stickers/sticker-art';
import { applyPose, rowsPath } from '@/features/stickers/sticker-art-pose';
import { buildStickerBody, type StickerRef } from '@/features/stickers/sticker-body';
import {
  findSticker,
  STICKER_PACKS,
  STICKER_REPEATS,
  type StickerDef,
  type StickerKeyframe,
} from '@/features/stickers/sticker-catalog';
import { decoPathsByColor } from '@/features/stickers/sticker-deco';

const SPRITE_PAD = 3; // 휴대폰 MasticonSprite 의 테두리 여백(그림 단위)
const SPRITE_VIEWBOX = `${-SPRITE_PAD} ${-SPRITE_PAD} ${MASTICON_VIEWPORT.width + SPRITE_PAD * 2} ${MASTICON_VIEWPORT.height + SPRITE_PAD * 2}`;
const SPRITE_RATIO =
  (MASTICON_VIEWPORT.width + SPRITE_PAD * 2) / (MASTICON_VIEWPORT.height + SPRITE_PAD * 2);

const runsPath = (rects: ColorRun['rects']) =>
  rects.map(([x, y, w, h]) => `M${x} ${y}h${w}v${h}h${-w}z`).join('');

function Runs({
  runs,
  viewBox,
  size,
}: {
  runs: readonly ColorRun[];
  viewBox: string;
  size: number;
}) {
  return (
    <svg width={size} height={size} viewBox={viewBox} shapeRendering="crispEdges">
      {runs.map((r, i) => (
        <path key={i} d={runsPath(r.rects)} fill={r.color} />
      ))}
    </svg>
  );
}

/** 한 장면의 그림. `kf` 가 null 이면 멈춰 있는 모습. */
function Figure({
  def,
  kf,
  color,
  senderId,
  recipe,
  size,
}: {
  def: StickerDef;
  kf: StickerKeyframe | null;
  color: string;
  senderId: string;
  recipe?: unknown;
  size: number;
}) {
  // 아바타 이모티콘 — 보낸 사람이 꾸민 조합, 없으면 아이디로 만든 기본 아바타(휴대폰 useAvatarLook 과 같다).
  const look = useMemo(() => {
    if (def.kind !== 'avatar') return null;
    // 서버가 준 값이지만 chibiLookFromRecipe 가 틀린 칸을 고쳐 쓴다(sanitizeRecipe).
    const own = (recipe as PixelRecipe | undefined) ?? defaultRecipeFor(senderId || 'me');
    const { cat: _cat, ...human } = chibiLookFromRecipe(own);
    return human;
  }, [def.kind, senderId, recipe]);
  if (def.kind === 'art') {
    const f = applyPose(def.art, kf?.pose);
    const fill = rowsPath(f.fill) + f.parts.map((p) => rowsPath(p.rows, p.x, p.y)).join('');
    return (
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${STICKER_ART_GRID} ${STICKER_ART_GRID}`}
        shapeRendering="crispEdges"
      >
        <path d={fill} fill={def.art.color} />
        <path d={rowsPath(f.dark)} fill="#000000" />
      </svg>
    );
  }
  if (def.kind === 'mascot') {
    const seq = MASTICON_ART[def.character].sequence;
    const n = kf?.look ?? 0;
    const frame = seq[((n % seq.length) + seq.length) % seq.length] ?? 0;
    return (
      <svg width={size} height={size} viewBox="5 3 30 30" shapeRendering="crispEdges">
        <path
          d={MASTICON_FRAME_PATHS[def.character][frame] ?? ''}
          fill={MASTICON_COLOR[def.character]}
        />
      </svg>
    );
  }
  if (def.kind === 'avatar')
    return <Runs runs={sprite(look!, kf?.avatar ?? {})} viewBox="-2 -20 96 96" size={size} />;
  if (def.kind === 'cat')
    return (
      <Runs
        runs={catSprite(def.cat, kf?.cat ?? 'sit_idle_A', false)}
        viewBox="-22 -42 136 136"
        size={size}
      />
    );
  const d = MASTICON_FRAMES[kf?.frame ?? def.rest];
  return (
    <svg
      width={size * SPRITE_RATIO}
      height={size}
      viewBox={SPRITE_VIEWBOX}
      shapeRendering="crispEdges"
    >
      {d ? <path d={d} fill={color} /> : null}
    </svg>
  );
}

function Decos({ kf, size }: { kf: StickerKeyframe | null; size: number }) {
  const paths = decoPathsByColor(kf?.decos ?? []);
  if (paths.length === 0) return null;
  return (
    <svg className="sticker-deco" width={size} height={size} viewBox="0 0 100 100" aria-hidden>
      {paths.map((p) => (
        <path key={p.color} d={p.d} fill={p.color} />
      ))}
    </svg>
  );
}

/** 마스티콘 얼굴 하나(멈춘 그림) — 작성 중 표시. 모르는 캐릭터면 라임. */
export function MasticonFace({ id, size }: { id: string; size: number }) {
  const who = (id in MASTICON_COLOR ? id : 'lime') as keyof typeof MASTICON_COLOR;
  return (
    <svg width={size} height={size} viewBox="5 3 30 30" shapeRendering="crispEdges" aria-hidden>
      <path d={MASTICON_FRAME_PATHS[who][0] ?? ''} fill={MASTICON_COLOR[who]} />
    </svg>
  );
}

const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** 채팅 말풍선 자리의 이모티콘 — 처음 보일 때 세 바퀴 돌고, 누르면 다시 돈다. */
export function StickerView({
  sticker,
  senderId,
  recipe,
  size = 104,
}: {
  sticker: StickerRef;
  senderId: string;
  /** 보낸 사람이 꾸민 아바타 조합(아바타 이모티콘일 때만 쓴다). */
  recipe?: unknown;
  size?: number;
}) {
  const def = findSticker(sticker.pack, sticker.id);
  const [play, setPlay] = useState(() => (reduceMotion() ? 0 : 1));
  const [step, setStep] = useState(-1);
  const frames = useMemo(() => {
    const out: StickerKeyframe[] = [];
    if (def) for (let i = 0; i < STICKER_REPEATS; i += 1) out.push(...def.keyframes);
    return out;
  }, [def]);
  useEffect(() => {
    if (play === 0 || frames.length === 0) return undefined;
    let i = 0;
    let timer: ReturnType<typeof setTimeout>;
    const next = () => {
      if (i >= frames.length) {
        setStep(-1);
        return;
      }
      setStep(i);
      timer = setTimeout(next, frames[i]!.ms);
      i += 1;
    };
    next();
    return () => clearTimeout(timer);
  }, [play, frames]);
  if (!def) return <div className="bubble unsupported">(이모티콘)</div>;
  const kf = step >= 0 ? (frames[step] ?? null) : null;
  // 휴대폰처럼 위치 · 기울기는 다음 장면 값까지 이어서, 배율은 그 장면 값으로 바로.
  const to = step >= 0 ? (frames[step + 1] ?? kf) : null;
  const sy = kf?.sy ?? 1;
  return (
    <button
      type="button"
      className="sticker"
      aria-label={`이모티콘 ${def.label}`}
      onClick={() => !reduceMotion() && setPlay((n) => n + 1)}
      style={{ height: size }}
    >
      <div
        style={{
          transform: `translateY(${(to?.dy ?? 0) * size}px) rotate(${to?.tilt ?? 0}deg)`,
          transition: `transform ${kf ? kf.ms : 120}ms ease-in-out`,
        }}
      >
        <div
          style={{
            transform: `translateY(${(size * (1 - sy)) / 2}px) scale(${kf?.sx ?? 1}, ${sy})`,
          }}
        >
          <Figure
            def={def}
            kf={kf}
            color={MASTICON_COLOR[sticker.tint]}
            senderId={senderId}
            recipe={recipe}
            size={size}
          />
        </div>
      </div>
      <Decos kf={kf} size={size} />
    </button>
  );
}

/** 판에 보이는 멈춘 그림 — 휴대폰 StickerThumb 의 poster 장면. */
function Thumb({ def, color, size, me }: { def: StickerDef; color: string; size: number; me: Me }) {
  const kf =
    def.kind === 'mascot' || def.kind === 'avatar' || def.kind === 'cat'
      ? (def.keyframes[def.poster] ?? null)
      : null;
  return <Figure def={def} kf={kf} color={color} senderId={me.id} recipe={me.recipe} size={size} />;
}

/** 내 아바타 팩을 내 모습으로 그리려고. */
interface Me {
  id: string;
  recipe?: unknown;
}

/** 이모티콘 판 — 고르면 바로 보낸다(보낼 본문을 돌려준다). */
export function StickerPicker({ me, onPick }: { me: Me; onPick: (body: string) => void }) {
  const [packId, setPackId] = useState(STICKER_PACKS[0]!.id);
  const pack = STICKER_PACKS.find((p) => p.id === packId) ?? STICKER_PACKS[0]!;
  const color = MASTICON_COLOR[pack.tint];
  return (
    <div className="sticker-panel" role="dialog" aria-label="이모티콘">
      <div className="sticker-tabs">
        {STICKER_PACKS.map((p) => (
          <button
            key={p.id}
            type="button"
            className={p.id === pack.id ? 'sticker-tab on' : 'sticker-tab'}
            title={p.label}
            aria-label={p.label}
            onClick={() => setPackId(p.id)}
          >
            <Thumb def={p.stickers[0]!} color={MASTICON_COLOR[p.tint]} size={26} me={me} />
          </button>
        ))}
      </div>
      <div className="sticker-grid">
        {pack.stickers.map((s) => (
          <button
            key={s.id}
            type="button"
            className="sticker-cell"
            title={s.label}
            onClick={() =>
              onPick(buildStickerBody({ pack: pack.id, id: s.id, tint: pack.tint }, s.label))
            }
          >
            <Thumb def={s} color={color} size={56} me={me} />
            <span>{s.label}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
