import {
  LINE,
  P,
  blink,
  catChar,
  inT,
  lerp,
  run,
  seg,
  sprite,
  type CatAct,
  type ChibiLook,
  type ColorRun,
  type MotionRect,
  type Pose,
} from '@/features/pixel-character/motion/scene-frame';

/**
 * 콕 채팅 무대 한 프레임 (2026-11-11 목업 `drawStage`).
 *
 * 논리 좌표 390 × {@link POKE_STAGE_HEIGHT}, 바닥은 {@link POKE_STAGE_FLOOR}. 상대는 왼쪽,
 * 나는 오른쪽에 서서 서로 바라본다. 콕이 들어오면 찌른 쪽이 걸어가 두 번 찌르고 돌아온다.
 * 마지막에 글을 쓴 쪽은 잠깐 입을 움직인다. 말풍선은 여기서 그리지 않는다 — 글은 픽셀이 아닌
 * 보통 글자로 무대 위에 올린다(`poke-stage.tsx`).
 */

export const POKE_STAGE_WIDTH = 390;
export const POKE_STAGE_HEIGHT = 150;
export const POKE_STAGE_FLOOR = 132;
/** 캐릭터 한 칸 폭(22칸 × 4). 왼쪽 · 오른쪽 자리는 말풍선 위치도 정한다. */
export const POKE_CHAR_WIDTH = 88;
export const POKE_LEFT_X = 36;
export const POKE_RIGHT_X = POKE_STAGE_WIDTH - 36 - POKE_CHAR_WIDTH;

export const POKE_ANIM_SEC = 2.4;
export const POKE_TALK_SEC = 1.3;

export type StageSide = 'peer' | 'me';

export interface PokeStageInput {
  look: Readonly<Record<StageSide, ChibiLook>>;
  /** 초 단위 지금 시각(깜빡임 · 입 모양). */
  now: number;
  /** 콕 연출 — 누가 찔렀고 시작한 지 몇 초인가. 끝났으면 null. */
  poke: { by: StageSide; t: number } | null;
  /** 말하는 중인 쪽(글이 들어온 지 {@link POKE_TALK_SEC} 안). */
  talking: StageSide | null;
}

interface Painter {
  runs: ColorRun[];
  rect(color: string, r: MotionRect): void;
}

function painter(): Painter {
  const runs: ColorRun[] = [];
  return {
    runs,
    rect(color, [x, y, w, h]) {
      const right = Math.min(POKE_STAGE_WIDTH, x + w),
        bottom = Math.min(POKE_STAGE_HEIGHT, y + h);
      const left = Math.max(0, x),
        top = Math.max(0, y);
      if (right <= left || bottom <= top) return;
      let last = runs[runs.length - 1];
      if (!last || last.color !== color) {
        last = { color, rects: [] };
        runs.push(last);
      }
      last.rects.push([left, top, right - left, bottom - top]);
    },
  };
}

function drawChar(g: Painter, runs: readonly ColorRun[], x: number, base: number) {
  const dx = Math.round(x / P) * P - LINE,
    dy = Math.round((base - 18 * P) / P) * P - LINE;
  for (const r of runs)
    for (const [rx, ry, w, h] of r.rects) g.rect(r.color, [rx + dx, ry + dy, w, h]);
}

// 고양이(2026-11-15)는 걸어가 앞발을 들었다 내뻗어 찌른다. 쉴 땐 앉아 꼬리를 흔들고, 말하면 입을 연다.
const catIdle = (p: Pose): CatAct =>
  p.mouth === 'open' ? 'laugh_A' : p.eye === 'blink' ? 'sit_blink_closed' : 'sit_idle_A';

export function pokeStageFrame(input: PokeStageInput): ColorRun[] {
  const g = painter();
  // 바닥 줄 — 목업의 어두운 띠와 그 위 2px 선.
  g.rect('#141413', [0, POKE_STAGE_FLOOR, POKE_STAGE_WIDTH, POKE_STAGE_HEIGHT - POKE_STAGE_FLOOR]);
  g.rect('#2A2A28', [0, POKE_STAGE_FLOOR, POKE_STAGE_WIDTH, 2]);

  const s = input.now;
  const flap = Math.floor(s * 6) % 2 ? 'open' : 'smile';
  const mouth = (side: StageSide) => (input.talking === side ? flap : 'none');
  const FL = POKE_STAGE_FLOOR;
  const draw = (side: StageSide, pose: Pose, x: number, act = catIdle(pose), v = 0) => {
    const look = input.look[side];
    const runs = look.cat
      ? catChar(look.cat, pose, act, x, v, side === 'peer' ? 'left' : 'right', s)
      : sprite(look, pose);
    drawChar(g, runs, x, FL);
  };

  const poke = input.poke;
  if (!poke || poke.t >= POKE_ANIM_SEC) {
    draw('peer', { look: 1, eye: blink(s), mouth: mouth('peer') }, POKE_LEFT_X);
    draw('me', { look: -1, eye: blink(s, 0.7), mouth: mouth('me') }, POKE_RIGHT_X);
    return g.runs;
  }

  // 찌른 쪽이 걸어가(0–0.55s) 두 번 찌르고(0.6–1.7s) 돌아온다(1.75–2.3s).
  const t = poke.t;
  const at = (u: number) => seg(u, 0, 0.55) - seg(u, 1.75, 2.3),
    k = at(t),
    moving = t < 0.55 || t > 1.75,
    on = inT(t, 0.6, 1.7),
    jab = on && Math.floor((t - 0.6) * 6) % 2 === 0;
  const legs = moving ? run(t) : 'stand';
  // 찌르는 고양이: 내뻗기 ↔ 앞발 들기, 찔린 고양이: 눈이 동그래진다
  const poker: CatAct = jab ? 'pat_A' : on ? 'wave_raise2' : 'sit_idle_A';
  const DT = 1 / 30;
  if (poke.by === 'peer') {
    const [from, to] = [POKE_LEFT_X, POKE_RIGHT_X - 78];
    const meP: Pose = { look: -1, eye: on ? 'wow' : blink(s), mouth: on ? 'open' : 'none' };
    draw('me', meP, POKE_RIGHT_X + (jab ? 4 : 0), on ? 'what_B' : catIdle(meP));
    draw(
      'peer',
      {
        a2: jab ? 'poke' : 'down',
        legs,
        look: 1,
        eye: on ? 'happy' : 'open',
        mouth: on ? 'smile' : 'none',
      },
      lerp(from, to, k),
      poker,
      ((to - from) * (at(t + DT) - k)) / DT,
    );
  } else {
    const [from, to] = [POKE_RIGHT_X, POKE_LEFT_X + 78];
    const peerP: Pose = { look: 1, eye: on ? 'wow' : blink(s), mouth: on ? 'open' : 'none' };
    draw('peer', peerP, POKE_LEFT_X - (jab ? 4 : 0), on ? 'what_B' : catIdle(peerP));
    draw(
      'me',
      {
        a1: jab ? 'poke' : 'down',
        legs,
        look: -1,
        eye: on ? 'happy' : 'open',
        mouth: on ? 'smile' : 'none',
      },
      lerp(from, to, k),
      poker,
      ((to - from) * (at(t + DT) - k)) / DT,
    );
  }
  return g.runs;
}

/** 논리 좌표 → 화면 폭에 맞춘 SVG path. 픽셀 경계는 기기 픽셀에 맞춘다. */
export function stagePaths(runs: readonly ColorRun[], width: number, density: number) {
  const scale = width / POKE_STAGE_WIDTH;
  const snap = (v: number) => Math.round(v * density) / density;
  return runs.map(({ color, rects }) => ({
    color,
    d: rects
      .map(([x, y, w, h]) => {
        const l = snap(x * scale),
          r = snap((x + w) * scale),
          t = snap(y * scale),
          b = snap((y + h) * scale);
        return `M${l} ${t}H${r}V${b}H${l}Z`;
      })
      .join(''),
  }));
}
