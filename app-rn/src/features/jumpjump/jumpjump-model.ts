import type { MasticonFrame } from './masticon-frames';

/**
 * 점프점프 — 채팅방에서 한동안 아무도 화면을 안 만지면 수줍은 마스티콘이 나와 메시지를 하나씩
 * 타고 위로 올라가는 이스터에그. 사람이 오면(터치 · 새 메시지) 도망간다.
 *
 * 이 파일은 **화면과 무관한 순수 계산**만 둔다 — 언제 나오나(`JumpJumpGate`), 어디로 가나
 * (`planJump`), 지금 몇 ms 째에 어디서 어떤 그림인가(`poseAt` · `burstsAt`). 그래서 엣지 케이스를
 * jest 로 전부 확인할 수 있고, 같은 계산을 iOS 도 그대로 쓴다(전부 JS 다).
 *
 * 좌표: 오버레이(채팅 목록 영역) 기준 dp. `x`,`y` 는 마스티콘의 **발바닥 가운데**다. 위가 0.
 *
 * ## 길 — 메시지 사다리
 *
 * 내 메시지든 상대 메시지든 똑같이 다룬다. 메시지마다 **첫 착지는 시각 표시**다.
 *
 * 1. 맨 아래 메시지의 **시각 표시**에서 고개를 내민다.
 * 2. 시각에서 그 말풍선 **윗면**으로 올라간다. 말풍선이 낮으면 깡충, 높으면(여러 줄 · 사진)
 *    옆벽을 **손으로 붙잡고** 암벽등반하듯 오른다 — 몸은 똑바로 선 채 벽을 보고(발로 걷지 않는다),
 *    한 손씩 뻗어(몸이 늘어나며 그쪽으로 기운다) 짚고 → 쑥 당겨 오르고 → 매달려 숨 고르기.
 *    짚을 때마다 돌 부스러기가 떨어지고, 높은 벽에서는 한 번 미끄덩("!") 했다가 다시 붙잡고,
 *    가끔 아래를 힐끔 돌아본다. 손이 모서리에 걸리면 영차 하고 윗면으로 올라선다.
 * 2-1. 상대 메시지에 **이름**이 붙어 있으면(묶음의 첫 말풍선) 윗면에서 이름으로 한 칸 더 오른다.
 * 3. 윗면을 걸어 **바로 위 메시지의 시각 표시 밑**까지 간다 — 그 밑을 지나면 끝까지 안 가고
 *    거기서 시각으로 뛰어오른다. 시각이 말풍선 밖으로 멀리 있으면 가까운 끝까지 가서 뛴다.
 * 4. 그 시각에서 다시 2 — 위 메시지의 윗면으로. 시각이 없는 메시지(묶음 중간의 상대 말풍선)와
 *    날짜 칩은 바로 윗면으로 뛴다. 이름 위에 서 있었으면 이름 위를 걸어 다음 시각 밑으로 간다.
 * 5. 맨 위에서: 화면 위가 가까우면 위로 뛰어 사라지고, 멀면 쪼로록 줄어든다. 말풍선 머리가
 *    화면 밖이면 옆벽을 기어 화면 밖으로 사라진다.
 *
 * 깡충거림이 벼룩처럼 보이지 않게 — 뛰기 전에 웅크리고(squash), 공중에서 살짝 늘어나고,
 * 내려앉으면 납작해졌다가 잠깐 숨을 고른다.
 */

/** 마스티콘 그림 크기(dp) — 시안에서 말풍선 한 줄 높이쯤. 프레임 viewport 68×72 와 같은 비율. */
export const SPRITE = { width: 24, height: 25 } as const;

/** 이만큼 화면을 안 만지고 화면도 그대로면 나온다. */
export const IDLE_MS = 4000;

/**
 * 상대 쪽 변화(작성 중 표시가 뜨고 짐 · 상대 메시지 도착)로 숨은 뒤 다시 나오기까지 — 사람이 만진 게
 * 아니라 화면만 바뀐 것이라 짧게 잰다(2026-11-12 사용자 요청).
 */
export const PEER_IDLE_MS = 2000;

/** 나올 확률 — 지금은 늘 나온다. 이스터에그 빈도를 줄일 때 여기만 바꾼다. */
export const JUMPJUMP_PROBABILITY = 1;

/** 맨 위 발판에서 화면 위까지 이 거리 안이면 위로 뛰어 사라지고, 더 멀면 그 자리에서 줄어든다. */
export const EXIT_JUMP_MAX = 160;

/** 한 번에 오르는 메시지 수 상한 — 화면이 길어도 끝이 난다. */
export const MAX_STEPS = 12;

/** 걷는 속도(dp/ms) — 70dp/초. */
export const WALK_SPEED = 0.07;

/** 벽 타기 한 번(손 뻗기 + 당기기)에 오르는 높이(dp). */
export const CLIMB_STEP = 9;

/** 시각 → 윗면이 이보다 높으면 깡충 대신 기어오른다(한 줄 말풍선 ≈ 23, 두 줄 ≈ 43). */
export const HOP_RISE_MAX = 50;

/** 이보다 높은 곳으로는 뛰지 않는다 — 거기서 길을 끝낸다. */
const MAX_LEAP = 240;

/** 발판 종류 — 말풍선 · 그 옆 시각 표시 · 위의 보낸이 이름 · 날짜 칩. 같은 메시지는 key 앞부분(그룹)이 같다. */
export type PerchPart = 'bubble' | 'time' | 'name' | 'date';

/** 화면에 보이는 요소 하나의 상자. */
export interface Perch {
  key: string;
  part: PerchPart;
  left: number;
  right: number;
  top: number;
  bottom: number;
  /** 말풍선만 — 내 것인가. 없으면 화면 오른쪽 절반이면 내 것으로 본다. */
  mine?: boolean;
}

export interface Area {
  width: number;
  height: number;
}

interface Point {
  x: number;
  y: number;
}

type Facing = 'l' | 'r';

/** 제자리(고개 내밀기 · 두리번 · 웅크리기 · 착지 · 벽 잡기 · 줄어들기 · 놀람). */
interface StillSegment {
  kind: 'still';
  at: Point;
  frames: readonly MasticonFrame[];
  frameMs: number;
  /** 가로 · 세로 배율 — 웅크리면 [1.14, 0.8]. 발바닥 기준으로 늘고 준다. */
  squash?: readonly [number, number];
}

/** 발판 위를 걷는다 — 두 프레임을 번갈아 한 발씩. */
interface WalkSegment {
  kind: 'walk';
  y: number;
  fromX: number;
  toX: number;
  ms: number;
  facing: Facing;
}

/**
 * 자유 이동 — 벽 타기의 손 뻗기 · 당기기 · 미끄러짐. 자리와 함께 모양(배율 · 기울기)도 바뀐다.
 */
interface MoveSegment {
  kind: 'move';
  from: Point;
  to: Point;
  ms: number;
  frame: MasticonFrame;
  /** 시작 → 끝 배율 [가로, 세로]. */
  squash: readonly [readonly [number, number], readonly [number, number]];
  /** 시작 → 끝 기울기(도, 시계 방향 +). */
  tilt: readonly [number, number];
  /** 'out' 은 처음에 빠르다(손 뻗기), 'in' 은 끝에 빠르다(당기기 · 미끄러짐). */
  ease: 'in' | 'out';
}

/** 포물선 깡충. 공중에서는 살짝 늘어난다. */
interface HopSegment {
  kind: 'hop';
  from: Point;
  to: Point;
  /** 두 점 중 높은 쪽보다 이만큼 더 솟는다. */
  lift: number;
  ms: number;
  facing: Facing;
}

export type Segment = StillSegment | WalkSegment | MoveSegment | HopSegment;

/**
 * 픽셀 불꽃 — 뛸 때 흙먼지, 내려앉을 때 반짝, 화면 밖으로 뛸 때 별, 도망칠 때 펑, 벽을 짚을 때
 * 돌 부스러기.
 */
export type BurstKind = 'dust' | 'land' | 'star' | 'poof' | 'pebble';

export interface Burst {
  kind: BurstKind;
  x: number;
  y: number;
  /** 시작 시각(ms, 등장 기준). */
  at: number;
}

export const BURST_MS: Record<BurstKind, number> = {
  dust: 380,
  land: 480,
  star: 760,
  poof: 420,
  pebble: 520,
};

export interface JumpPlan {
  segments: Segment[];
  bursts: Burst[];
  /** 전체 길이(ms). 불꽃이 끝날 때까지를 포함한다. */
  total: number;
  /** 마지막을 어떻게 끝내나 — 테스트 · 로그용. */
  exit: 'jump' | 'shrink' | 'climb';
  /** 내려앉은 발판 key 순서 — 테스트 · 로그용. */
  route: string[];
  /** 맨 아래(처음 나온) 메시지가 내 것인가 — 색을 정한다(내 것은 캐릭터 색, 상대 것은 회색). */
  starterMine: boolean;
}

export interface Pose {
  x: number;
  y: number;
  frame: MasticonFrame;
  /** 가로 · 세로 배율(1 이 보통). */
  sx: number;
  sy: number;
  /** 기울기(도) — 벽 타며 손을 뻗을 때만 0 이 아니다. */
  tilt: number;
  done: boolean;
}

const SINK: readonly MasticonFrame[] = [
  'sink_0',
  'sink_1',
  'sink_2',
  'sink_3',
  'sink_4',
  'sink_5',
  'sink_6',
  'sink_7',
  'sink_8',
  'sink_9',
  'sink_10',
  'sink_11',
];

/** 걷는 동안 프레임을 바꾸는 간격 — 한 발. */
const STEP_MS = 180;
const CROUCH: readonly [number, number] = [1.14, 0.8];
const LANDED: readonly [number, number] = [1.18, 0.78];
/** 이보다 위(화면 머리 쪽)의 윗변은 "화면 밖" 이다 — 거기 서면 머리가 잘린다. */
const VISIBLE_TOP = SPRITE.height * 0.6;

function segmentMs(s: Segment): number {
  if (s.kind === 'still') return s.frames.length * s.frameMs;
  return s.ms;
}

function sumMs(segments: readonly Segment[]): number {
  return segments.reduce((sum, s) => sum + segmentMs(s), 0);
}

/** 같은 메시지의 요소끼리 — key 가 `메시지id` · `메시지id:time` · `메시지id:date` 꼴이다. */
export function groupOf(key: string): string {
  return key.split(':')[0];
}

/** 사다리 한 칸 — 말풍선(또는 날짜 칩)과 그 시각 표시 · 보낸이 이름. */
interface Rung {
  key: string;
  body: Perch;
  time: Perch | null;
  name: Perch | null;
}

/** 화면에 걸친 메시지들을 아래(최신)에서 위로. */
export function laddersOf(perches: readonly Perch[], area: Area): Rung[] {
  const groups = new Map<string, { bubble?: Perch; time?: Perch; name?: Perch; date?: Perch }>();
  for (const p of perches) {
    const g = groups.get(groupOf(p.key)) ?? {};
    g[p.part] = p;
    groups.set(groupOf(p.key), g);
  }
  const rungs: Rung[] = [];
  for (const g of groups.values()) {
    if (g.bubble) {
      const time =
        g.time && g.time.top <= area.height - 2 && g.time.top >= VISIBLE_TOP ? g.time : null;
      const name = g.name && g.name.top >= VISIBLE_TOP ? g.name : null;
      rungs.push({ key: g.bubble.key, body: g.bubble, time, name });
    }
    if (g.date) rungs.push({ key: g.date.key, body: g.date, time: null, name: null });
  }
  return rungs
    .filter(
      (r) =>
        r.body.right - r.body.left >= 6 &&
        r.body.bottom > 0 &&
        r.body.right > 0 &&
        r.body.left < area.width &&
        // 들어설 곳(시각이나 윗변)이 화면 안에 있어야 한다.
        (r.time !== null || (r.body.top <= area.height - 2 && r.body.top >= VISIBLE_TOP)),
    )
    .sort((a, b) => b.body.bottom - a.body.bottom);
}

/** 상자 위에서 마스티콘 가운데가 설 수 있는 x 범위 — 끝에서 몸이 살짝 삐져나와도 된다. */
function standRange(p: Perch, area: Area): [number, number] {
  const edge = Math.min(SPRITE.width * 0.3, (p.right - p.left) / 2);
  const lo = Math.max(SPRITE.width / 2, p.left + edge);
  const hi = Math.min(area.width - SPRITE.width / 2, p.right - edge);
  return lo <= hi ? [lo, hi] : [(lo + hi) / 2, (lo + hi) / 2];
}

function clamp(x: number, [lo, hi]: [number, number]): number {
  return Math.min(hi, Math.max(lo, x));
}

function hopMs(from: Point, to: Point): number {
  const d = Math.hypot(to.x - from.x, to.y - from.y);
  return Math.round(Math.min(950, Math.max(540, 480 + d * 1.3)));
}

/** 경로를 쌓는 붓. */
class Path {
  segments: Segment[] = [];
  bursts: Burst[] = [];
  route: string[] = [];
  here: Point;
  facing: Facing;

  constructor(at: Point, facing: Facing) {
    this.here = at;
    this.facing = facing;
  }

  still(frames: readonly MasticonFrame[], frameMs: number, squash?: readonly [number, number]) {
    const s: StillSegment = { kind: 'still', at: this.here, frames, frameMs };
    if (squash) s.squash = squash;
    this.segments.push(s);
  }

  walkTo(x: number) {
    if (Math.abs(x - this.here.x) <= 1) return;
    this.facing = x < this.here.x ? 'l' : 'r';
    this.segments.push({
      kind: 'walk',
      y: this.here.y,
      fromX: this.here.x,
      toX: x,
      ms: Math.round(Math.abs(x - this.here.x) / WALK_SPEED),
      facing: this.facing,
    });
    this.here = { x, y: this.here.y };
  }

  /** 웅크렸다가 → 뛴다(흙먼지) → 내려앉아 납작(반짝) → 숨 고르기. */
  hopTo(to: Point, key: string) {
    if (Math.abs(to.x - this.here.x) > 1) this.facing = to.x < this.here.x ? 'l' : 'r';
    const rise = this.here.y - to.y;
    this.still([`idle_${this.facing}_1`], 200, CROUCH);
    this.bursts.push({ kind: 'dust', x: this.here.x, y: this.here.y, at: sumMs(this.segments) });
    this.segments.push({
      kind: 'hop',
      from: this.here,
      to,
      lift: rise < -2 ? 8 : 14 + Math.min(36, Math.max(0, rise) * 0.3),
      ms: hopMs(this.here, to),
      facing: this.facing,
    });
    this.bursts.push({ kind: 'land', x: to.x, y: to.y, at: sumMs(this.segments) });
    this.here = to;
    this.still([`idle_${this.facing}_0`], 150, LANDED);
    this.still([`idle_${this.facing}_0`, `idle_${this.facing}_1`], 170);
    this.route.push(key);
  }

  /** 모양까지 바뀌는 이동 한 토막. */
  move(
    to: Point,
    ms: number,
    frame: MasticonFrame,
    squash: MoveSegment['squash'],
    tilt: MoveSegment['tilt'],
    ease: MoveSegment['ease'],
  ) {
    this.segments.push({ kind: 'move', from: this.here, to, ms, frame, squash, tilt, ease });
    this.here = to;
  }

  /**
   * 벽을 손으로 붙잡고 `toY`(발바닥)까지 암벽등반하듯 오른다. 몸은 벽 바깥에 똑바로 서서 벽을
   * 보고, 손이 벽에 닿게 바짝 붙는다 — 시각 위에서 벽 쪽으로 한 걸음 가서 붙잡는다.
   *
   * 한 번 = 손 뻗기(몸이 늘며 그 손 쪽으로 기울고 살짝 오른다 · 짚은 자리에서 돌 부스러기) →
   * 당기기(쑥 올라가며 납작) → 매달려 숨 고르기. 손은 번갈아 뻗는다(프레임 · 기우는 쪽이 바뀐다).
   * 벽이 높으면(여섯 번 이상) 세 번째에 한 번 미끄덩 — 쭉 미끄러지고, 멈춘 뒤 "!" 하고 다시
   * 붙잡는다. 네 번마다 아래를
   * 힐끔 돌아본다.
   */
  climb(wallX: number, side: 'left' | 'right', toY: number) {
    this.walkTo(side === 'left' ? wallX - SPRITE.width / 2 + 1 : wallX + SPRITE.width / 2 - 1);
    const f: Facing = side === 'left' ? 'r' : 'l';
    const away: Facing = f === 'r' ? 'l' : 'r';
    this.facing = f;
    this.still([`idle_${f}_0`], 220); // 벽 붙잡기
    const { x } = this.here;
    const startY = this.here.y;
    const pulls = Math.max(1, Math.ceil((startY - toY) / CLIMB_STEP));
    const step = (startY - toY) / pulls;
    const handX = x + (f === 'r' ? 1 : -1) * (SPRITE.width / 2 - 2);
    let slipped = pulls < 6;
    for (let i = 0; i < pulls; i += 1) {
      const lean = i % 2 === 0 ? 1 : -1;
      const frame: MasticonFrame = i % 2 === 0 ? `idle_${f}_1` : `idle_${f}_0`;
      const target = startY - (i + 1) * step;
      const reach = { x: x + lean * 1.5, y: this.here.y - step * 0.3 };
      this.move(
        reach,
        170,
        frame,
        [
          [1, 1],
          [0.9, 1.14],
        ],
        [0, lean * 9],
        'out',
      );
      this.bursts.push({
        kind: 'pebble',
        x: handX,
        y: reach.y - SPRITE.height,
        at: sumMs(this.segments),
      });
      if (!slipped && i === 2) {
        // 미끄덩! — 매달린 얼굴 그대로 쭉 미끄러지며(부스러기 우수수) 멈춘 **뒤에** "!" 하고 다시
        // 붙잡는다. 미끄러지는 동안부터 "!" 면, 화면이 버벅일 때 미끄러짐은 안 보이고 갑자기
        // 놀라기만 하는 것처럼 보였다. 이 칸은 다시 오른다.
        slipped = true;
        const slideFrom = sumMs(this.segments);
        this.move(
          { x, y: reach.y + 14 },
          260,
          frame,
          [
            [0.9, 1.14],
            [0.94, 1.1],
          ],
          [lean * 9, lean * 4],
          'in',
        );
        for (const at of [slideFrom + 60, slideFrom + 160]) {
          this.bursts.push({ kind: 'pebble', x: handX, y: reach.y - SPRITE.height + 6, at });
        }
        this.still(['wake_1'], 360, [1.06, 0.94]);
        this.still([`idle_${f}_0`], 180);
        i -= 1;
        continue;
      }
      this.move(
        { x, y: target },
        130,
        frame,
        [
          [0.9, 1.14],
          [1.1, 0.88],
        ],
        [lean * 9, 0],
        'in',
      );
      this.still([frame], 150, [1.03, 0.97]);
      if (i % 4 === 3 && i < pulls - 1) {
        this.still([`idle_${away}_0`, `idle_${away}_1`], 200); // 아래를 힐끔
        this.still([`idle_${f}_0`], 120);
      }
    }
    this.here = { x, y: toY };
  }
}

/**
 * 시각 표시에 서 있다 → 그 말풍선 윗면으로(낮으면 깡충, 높으면 옆벽을 기어서). 말풍선 머리가
 * 화면 밖이면 벽을 기어 화면 밖으로 사라진다 — 그때 false.
 */
function climbOnto(path: Path, rung: Rung, area: Area): boolean {
  const { body } = rung;
  const time = rung.time!;
  const leftWall = (time.left + time.right) / 2 < (body.left + body.right) / 2;
  const wallX = leftWall ? body.left : body.right;
  const [lo, hi] = standRange(body, area);
  const topX = leftWall ? lo : hi;
  const rise = path.here.y - body.top;

  if (body.top >= VISIBLE_TOP && rise <= HOP_RISE_MAX) {
    path.hopTo({ x: topX, y: body.top }, rung.key);
    path.facing = leftWall ? 'r' : 'l';
    return true;
  }

  // 영차영차 — 벽을 붙잡고 오른다. 머리가 화면 밖이면 끝까지 올라 화면 밖으로.
  const side = leftWall ? 'left' : 'right';
  if (body.top < VISIBLE_TOP) {
    path.climb(wallX, side, -SPRITE.height - 4);
    path.route.push(`${rung.key}:wall`);
    return false;
  }
  // 손이 윗면 모서리에 걸릴 때까지 → 영차 하고 윗면으로 올라선다.
  path.climb(wallX, side, body.top + SPRITE.height * 0.45);
  path.route.push(`${rung.key}:wall`);
  path.hopTo({ x: topX, y: body.top }, rung.key);
  path.facing = leftWall ? 'r' : 'l';
  return true;
}

/**
 * 윗면에 올라섰다 → 이름이 붙어 있으면(상대 메시지 묶음의 첫 말풍선) 이름 밑까지 걸어가 이름으로
 * 한 칸 더. 이제 서 있는 발판을 돌려준다.
 */
function ontoName(path: Path, rung: Rung, current: Perch, area: Area): Perch {
  const { name } = rung;
  if (!name || name.top >= path.here.y - 2) return current;
  const range = standRange(name, area);
  path.walkTo(clamp(clamp(path.here.x, range), standRange(current, area)));
  path.hopTo({ x: clamp(path.here.x, range), y: name.top }, name.key);
  return name;
}

/**
 * 경로를 짠다(위 "길" 참고). 설 자리가 하나도 없으면 null — 나오지 않는다.
 */
export function planJump(perches: readonly Perch[], area: Area): JumpPlan | null {
  const rungs = laddersOf(perches, area);
  if (rungs.length === 0) return null;

  const first = rungs[0];
  const startOn = first.time ?? first.body;
  const startX = (startOn.left + startOn.right) / 2;
  const path = new Path({ x: clamp(startX, standRange(startOn, area)), y: startOn.top }, 'l');
  path.facing = path.here.x > area.width / 2 ? 'l' : 'r';
  path.route.push(startOn.key);

  // 시각(또는 말풍선) 뒤에서 수줍게 올라온다(줄어들기를 거꾸로) → 두리번.
  path.still([...SINK].reverse(), 90);
  path.still(['idle_l_0', 'idle_r_0', 'idle_l_0', `idle_${path.facing}_1`], 320);

  let current: Perch = first.body;
  let exit: JumpPlan['exit'] | null = null;
  if (first.time && !climbOnto(path, first, area)) exit = 'climb';
  if (exit === null) current = ontoName(path, first, current, area);

  for (let i = 1; exit === null && i < rungs.length && i < MAX_STEPS; i += 1) {
    const rung = rungs[i];
    // 바로 위 메시지의 시각이 지금 선 곳보다 위에 있어야 그리 뛴다. 아니면 말풍선 윗면으로.
    const target = rung.time && rung.time.top < path.here.y - 4 ? rung.time : rung.body;
    if (target.top >= path.here.y - 4 || path.here.y - target.top > MAX_LEAP) break;
    if (target === rung.body && rung.body.top < VISIBLE_TOP) break;

    // 지금 말풍선 위를 걸어 목표 바로 밑까지 — 밖으로 멀면 가까운 끝까지.
    const targetRange = standRange(target, area);
    path.walkTo(clamp(clamp(path.here.x, targetRange), standRange(current, area)));
    path.hopTo({ x: clamp(path.here.x, targetRange), y: target.top }, target.key);

    if (target === rung.time && !climbOnto(path, rung, area)) {
      exit = 'climb';
      break;
    }
    current = ontoName(path, rung, rung.body, area);
  }

  if (exit === null) {
    if (path.here.y <= EXIT_JUMP_MAX) {
      // 화면 위로 뛰어 사라진다 — 오버레이가 목록 영역에서 잘리므로 머리글 뒤로 사라진다.
      exit = 'jump';
      path.still(['idle_l_0', 'idle_r_0'], 260);
      path.still([`idle_${path.facing}_1`], 320, CROUCH);
      path.bursts.push({ kind: 'star', x: path.here.x, y: path.here.y, at: sumMs(path.segments) });
      path.segments.push({
        kind: 'hop',
        from: path.here,
        to: { x: path.here.x, y: -SPRITE.height - 16 },
        lift: 10,
        ms: 560,
        facing: path.facing,
      });
    } else {
      exit = 'shrink';
      path.still(['idle_l_0', 'idle_r_0'], 260);
      path.still(SINK, 80);
    }
  }

  const starterMine = first.body.mine ?? (first.body.left + first.body.right) / 2 > area.width / 2;
  return finish(path.segments, path.bursts, exit, path.route, starterMine);
}

function finish(
  segments: Segment[],
  bursts: Burst[],
  exit: JumpPlan['exit'],
  route: string[],
  starterMine = true,
): JumpPlan {
  const moved = sumMs(segments);
  const sparks = bursts.reduce((end, b) => Math.max(end, b.at + BURST_MS[b.kind]), 0);
  return { segments, bursts, total: Math.max(moved, sparks), exit, route, starterMine };
}

/** 사람이 왔다 — "!" 하고 놀라서 펑 하고 쏙 숨는다(약 0.3초). */
export function fleePlan(at: Point): JumpPlan {
  const segments: Segment[] = [
    { kind: 'still', at, frames: ['wake_1'], frameMs: 120 },
    { kind: 'still', at, frames: SINK.slice(4), frameMs: 28 },
  ];
  return finish(segments, [{ kind: 'poof', x: at.x, y: at.y, at: 120 }], 'shrink', []);
}

/** `t` ms 째의 위치 · 그림. 끝을 넘기면 `done`(불꽃까지 다 꺼진 뒤). */
export function poseAt(plan: JumpPlan, t: number): Pose {
  let start = 0;
  for (const s of plan.segments) {
    const ms = segmentMs(s);
    if (t < start + ms) return { ...segmentPose(s, t - start), done: false };
    start += ms;
  }
  const last = plan.segments[plan.segments.length - 1];
  return { ...segmentPose(last, segmentMs(last)), sx: 1, sy: 1, tilt: 0, done: t >= plan.total };
}

function segmentPose(s: Segment, local: number): Omit<Pose, 'done'> {
  if (s.kind === 'still') {
    const i = Math.min(s.frames.length - 1, Math.floor(local / s.frameMs));
    const [sx, sy] = s.squash ?? [1, 1];
    return { x: s.at.x, y: s.at.y, frame: s.frames[i], sx, sy, tilt: 0 };
  }
  if (s.kind === 'walk') {
    const k = Math.min(1, local / s.ms);
    const step = Math.floor(local / STEP_MS) % 2;
    const frame: MasticonFrame = step === 0 ? `idle_${s.facing}_0` : `idle_${s.facing}_1`;
    // 한 발 디딜 때마다 1dp 통통.
    return { x: s.fromX + (s.toX - s.fromX) * k, y: s.y - step, frame, sx: 1, sy: 1, tilt: 0 };
  }
  if (s.kind === 'move') {
    const raw = Math.min(1, local / s.ms);
    const k = s.ease === 'out' ? 1 - (1 - raw) * (1 - raw) : raw * raw;
    const lerp = (a: number, b: number) => a + (b - a) * k;
    return {
      x: lerp(s.from.x, s.to.x),
      y: lerp(s.from.y, s.to.y),
      frame: s.frame,
      sx: lerp(s.squash[0][0], s.squash[1][0]),
      sy: lerp(s.squash[0][1], s.squash[1][1]),
      tilt: lerp(s.tilt[0], s.tilt[1]),
    };
  }
  const k = Math.min(1, local / s.ms);
  // 2차 베지어. 가운데(k=0.5) 높이가 (시작 + 2×조절점 + 끝)/4 라서, 가운데가 원하는 꼭대기
  // (`apex` — 두 점 중 높은 쪽보다 `lift` 위)에 오도록 조절점을 거꾸로 구한다. 꼭대기를
  // 그대로 조절점에 쓰면 아래에서 위 말풍선으로 뛸 때 말풍선 모서리를 뚫고 지나간다.
  const apex = Math.min(s.from.y, s.to.y) - s.lift;
  const control = (4 * apex - s.from.y - s.to.y) / 2;
  const y = (1 - k) * (1 - k) * s.from.y + 2 * (1 - k) * k * control + k * k * s.to.y;
  const x = s.from.x + (s.to.x - s.from.x) * k;
  // 빠를 때(뜰 때 · 떨어질 때) 세로로 늘고, 꼭대기에서는 원래 모양.
  const stretch = Math.abs(2 * k - 1);
  return {
    x,
    y,
    frame: `idle_${s.facing}_0`,
    sx: 1 - 0.07 * stretch,
    sy: 1 + 0.1 * stretch,
    tilt: 0,
  };
}

/** `t` ms 째에 타오르는 불꽃(인덱스) — 화면은 이 집합이 바뀔 때만 다시 그린다. */
export function burstsAt(plan: JumpPlan, t: number): number[] {
  const out: number[] = [];
  plan.bursts.forEach((b, i) => {
    if (t >= b.at && t < b.at + BURST_MS[b.kind]) out.push(i);
  });
  return out;
}

export interface Particle {
  /** 터진 자리 기준 끝 위치(dp). */
  dx: number;
  dy: number;
  size: number;
  color: string;
  /** 위로 떴다가 떨어지는 정도 — 0 이면 직선. */
  gravity: number;
}

const SPARK_COLORS = ['#FFFFFF', '#FFE45C', '#7FE7FF'];

/**
 * 불꽃 하나의 알갱이들 — 규칙적으로 흩어진다(무작위가 아니라 늘 같은 모양 — 테스트 · 픽셀감).
 * 라임은 쓰지 않는다 — 라임 말풍선 위에서 사라진다.
 */
export function particlesOf(kind: BurstKind): Particle[] {
  switch (kind) {
    case 'dust':
      // 발밑 양옆으로 흙먼지 셋 — 회색, 낮게.
      return [-1, 1, -0.5].map((d, i) => ({
        dx: d * (10 + i * 3),
        dy: -2 - i,
        size: 3,
        color: '#8A8F98',
        gravity: 0,
      }));
    case 'land':
      // 발밑에서 부채꼴로 튀는 반짝이 여섯.
      return [-1, -0.6, -0.25, 0.25, 0.6, 1].map((d, i) => ({
        dx: d * 18,
        dy: -6 - (1 - Math.abs(d)) * 8,
        size: i % 3 === 1 ? 2 : 3,
        color: SPARK_COLORS[i % SPARK_COLORS.length],
        gravity: 6,
      }));
    case 'star':
      // 사방으로 별 여덟 — 화면 밖으로 뛸 때.
      return Array.from({ length: 8 }, (_, i) => {
        const a = (i / 8) * Math.PI * 2;
        return {
          dx: Math.cos(a) * 26,
          dy: Math.sin(a) * 20 - 8,
          size: i % 2 === 0 ? 4 : 3,
          color: SPARK_COLORS[i % SPARK_COLORS.length],
          gravity: 4,
        };
      });
    case 'pebble':
      // 짚은 손끝에서 부스러기 둘 — 툭 떨어진다.
      return [-1, 1].map((d, i) => ({
        dx: d * (2 + i),
        dy: 6,
        size: 2,
        color: '#9AA0A8',
        gravity: 9,
      }));
    case 'poof':
      // 숨는 자리에서 펑 — 연기 다섯.
      return [-1, -0.5, 0, 0.5, 1].map((d, i) => ({
        dx: d * 14,
        dy: -10 - (i % 2) * 6,
        size: 4,
        color: '#C9CDD3',
        gravity: 0,
      }));
  }
}

/**
 * 언제 나오나. "사람이 있다" 는 신호(터치 · 스크롤 · 새 메시지 · 화면 변화)가 오면 시계를 다시
 * 잰다. 한 번 나왔다 들어가면 **다음 신호가 올 때까지** 다시 나오지 않는다.
 */
export class JumpJumpGate {
  /** 사람이 마지막으로 있었던 때 — 상대 쪽 변화가 이 사람의 4초를 줄이지 않게 따로 둔다. */
  private userAt: number;
  private nextAt: number;
  private armed = true;
  private playing = false;

  constructor(
    now: number,
    private readonly idleMs: number = IDLE_MS,
    private readonly probability: number = JUMPJUMP_PROBABILITY,
    private readonly random: () => number = Math.random,
  ) {
    this.userAt = now;
    this.nextAt = now + idleMs;
  }

  /**
   * 사람이 있다(또는 화면이 바뀌었다). 나와 있었다면 true — 호출부가 도망가게 한다. `idleMs` 를 짧게
   * 주면(상대 쪽 변화) 그만큼만 기다리되, 방금 사람이 만져 남은 기다림은 줄이지 않는다.
   */
  activity(now: number, idleMs: number = this.idleMs): boolean {
    if (idleMs >= this.idleMs) this.userAt = now;
    this.nextAt = Math.max(now + idleMs, this.userAt + this.idleMs);
    this.armed = true;
    const wasPlaying = this.playing;
    this.playing = false;
    return wasPlaying;
  }

  /** 다음에 확인할 시각 — 타이머를 여기에 맞춘다. */
  dueAt(): number {
    return this.nextAt;
  }

  /** 지금 나와도 되나. 되면 "나왔음" 으로 바뀐다(확률에 지면 이번 정지 동안은 쉰다). */
  tryStart(now: number): boolean {
    if (this.playing || !this.armed || now < this.dueAt()) return false;
    this.armed = false;
    if (this.random() >= this.probability) return false;
    this.playing = true;
    return true;
  }

  /** 끝까지 다 돌았다(위로 사라졌거나 줄어들었다). 다음 신호 전까지 다시 안 나온다. */
  finished(): void {
    this.playing = false;
  }

  /** 펼칠 자리가 없었다 등으로 바로 접었다. */
  cancel(): void {
    this.playing = false;
  }
}
