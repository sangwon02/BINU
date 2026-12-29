import type { Entity } from './arcade-engines';
import { BUG, bugSpeed, type Box, type GameState } from './engines';

/**
 * 화면에 그릴 한 장 — 걸음(25fps) 사이를 화면 주사율(60 · 120Hz)로 메운다.
 *
 * 규칙은 그대로 25fps 고정 걸음이다(같은 시드면 같은 판 — 도전이 공정하다). 걸음마다 그림을 바꾸면
 * 화면이 초당 25번만 움직여 툭툭 끊겨 보였다(아이폰 실기기 · 2026-11-03). 그래서 그리기만 직전
 * 걸음과 지금 걸음 **사이**(`alpha` 0~1)의 자리로 그린다 — 한 걸음 늦게 보이는 대신 매끄럽다.
 *
 * 숫자 배열(납작)인 이유: UI 스레드(Reanimated)로 넘기는 값이라 작고 단순해야 한다. 상자 하나가
 * `x, y, w, h` 네 칸이다.
 */
export interface RenderFrame {
  /** 플레이어 자리(칸). */
  px: number;
  py: number;
  /** 장애물 · 블록 · 버그. */
  boxes: number[];
  /** 총알. */
  shots: number[];
  /** 적(오락실 3종) — 종류별로 나눠 그린다. */
  foes: number[];
  foes1: number[];
  foes2: number[];
  /** 적의 폭탄. */
  bombs: number[];
  /** 캡슐 · 결정. */
  items: number[];
  /** 폭발. */
  booms: number[];
  /** 적의 모습 0 · 1 — 번갈아 꿈틀거린다. */
  pose: number;
  /** 별 배경이 흐른 양(걸음). */
  scroll: number;
  /** 맞은 뒤 깜빡이는 중이면 true 쪽 — 플레이어를 흐리게 그린다. */
  dim: boolean;
  /** 오락실 3종의 층별 SVG 경로(`arcade-paint`). */
  paths: readonly string[];
}

export const EMPTY_FRAME: RenderFrame = {
  px: 0,
  py: 0,
  boxes: [],
  shots: [],
  foes: [],
  foes1: [],
  foes2: [],
  bombs: [],
  items: [],
  booms: [],
  pose: 0,
  scroll: 0,
  dim: false,
  paths: [],
};

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

function push(out: number[], b: Box, dx: number, dy: number) {
  out.push(b.x + dx, b.y + dy, b.w, b.h);
}

function pushAll(out: number[], flat: number[]) {
  for (const v of flat) out.push(v);
}

const blink = (hurt: number) => hurt > 0 && Math.floor(hurt / 3) % 2 === 0;

/**
 * 걸음마다 한 번만 만들면 되는 것들 — 화면마다(초당 60 · 120번) 새로 만들면 JS 스레드가 그만큼 일하고
 * 버린 것을 치우느라(GC) 가끔 크게 멈칫한다(2026-11-09). 엔진은 걸음마다 새 배열을 만들고 그 뒤로
 * 고치지 않으므로, 배열 자체를 열쇠로 기억해 두면 같은 걸음 동안은 다시 쓴다. 지난 걸음의 배열은
 * 아무도 붙잡지 않으면 함께 사라진다(`WeakMap`).
 */
const byIdCache = new WeakMap<readonly Entity[], Map<number, Entity>>();
const groupCache = new WeakMap<readonly Entity[], readonly Entity[][]>();

function byId(list: readonly Entity[]): Map<number, Entity> {
  let m = byIdCache.get(list);
  if (!m) {
    m = new Map(list.map((e) => [e.id, e]));
    byIdCache.set(list, m);
  }
  return m;
}

/** 적을 세 층(그림)으로 나눈다 — 걸음마다 한 번. */
function groups<T extends Entity>(list: readonly T[], of: (e: T) => number): readonly T[][] {
  let g = groupCache.get(list) as readonly T[][] | undefined;
  if (!g) {
    const out: T[][] = [[], [], []];
    for (const e of list) out[of(e)]?.push(e);
    g = out;
    groupCache.set(list, g);
  }
  return g;
}

/** 앞뒤 걸음의 같은 물체(`id`)를 짝지어 사이 자리를 낸다. 새로 생긴 물체는 지금 자리. */
function between(prev: readonly Entity[], cur: readonly Entity[], t: number): number[] {
  const before = prev === cur ? null : byId(prev);
  const out: number[] = [];
  if (!before) {
    for (const c of cur) out.push(c.x, c.y, c.w, c.h);
    return out;
  }
  for (const c of cur) {
    const p = before.get(c.id);
    out.push(p ? lerp(p.x, c.x, t) : c.x, p ? lerp(p.y, c.y, t) : c.y, c.w, c.h);
  }
  return out;
}

/**
 * `prev` → `cur` 사이 `alpha` 자리. 장애물 · 버그 · 총알은 걸음마다 생기고 사라져 앞뒤 짝을 맞출 수
 * 없다 — 대신 지금 자리에서 한 걸음 움직임만큼 **되돌려** 그린다(모두 일정한 빠르기로 움직인다).
 * 끝난 판은 마지막 장면 그대로.
 */
export function renderFrame(prev: GameState, cur: GameState, alpha: number): RenderFrame {
  const back = cur.over ? 0 : 1 - Math.max(0, Math.min(1, alpha));
  const t = 1 - back;
  const boxes: number[] = [];
  const shots: number[] = [];
  let foes: number[] = [];
  let foes1: number[] = [];
  let foes2: number[] = [];
  let bombs: number[] = [];
  let items: number[] = [];
  let booms: number[] = [];
  let dim = false;
  if (cur.kind === 'rush' && prev.kind === 'rush') {
    const rows = groups(cur.bugs, (b) => b.row);
    foes = between(prev.bugs, rows[0]!, t);
    foes1 = between(prev.bugs, rows[1]!, t);
    foes2 = between(prev.bugs, rows[2]!, t);
    booms = between(cur.booms, cur.booms, 1);
    bombs = between(prev.bombs, cur.bombs, t);
    items = between(prev.items, cur.items, t);
    dim = blink(cur.hurt);
    pushAll(shots, between(prev.shots, cur.shots, t));
  } else if (cur.kind === 'swarm' && prev.kind === 'swarm') {
    const flocks = groups(cur.foes, (f) => f.group % 3);
    foes = between(prev.foes, flocks[0]!, t);
    foes1 = between(prev.foes, flocks[1]!, t);
    foes2 = between(prev.foes, flocks[2]!, t);
    booms = between(cur.booms, cur.booms, 1);
    bombs = between(prev.bombs, cur.bombs, t);
    dim = blink(cur.hurt);
    pushAll(shots, between(prev.shots, cur.shots, t));
  } else if (cur.kind === 'tower' && prev.kind === 'tower') {
    // 층이 바뀐 걸음은 앞뒤 물체가 다른 것이다 — 메우지 않는다(id 가 같아도).
    const same = prev.level === cur.level;
    foes = between(same ? prev.robots : cur.robots, cur.robots, t);
    items = between(cur.stars, cur.stars, 1);
    dim = blink(cur.hurt);
  } else if (cur.kind === 'run') {
    for (const p of cur.pillars) push(boxes, p, cur.speed * back, 0);
  } else if (cur.kind === 'ship') {
    for (const b of cur.blocks) push(boxes, b, cur.speed * back, 0);
  } else if (cur.kind === 'bug') {
    const dy = bugSpeed(cur.step) * back;
    for (const b of cur.bugs) push(boxes, b, 0, -dy);
    for (const s of cur.shots) push(shots, s, 0, BUG.shotSpeed * back);
  }
  // 순간이동(다시 시작 · 다음 층)은 메우지 않는다 — 판을 가로질러 미끄러져 보인다.
  const jumped =
    Math.abs(cur.player.x - prev.player.x) + Math.abs(cur.player.y - prev.player.y) > 24;
  return {
    px: jumped ? cur.player.x : lerp(prev.player.x, cur.player.x, t),
    py: jumped ? cur.player.y : lerp(prev.player.y, cur.player.y, t),
    boxes,
    shots,
    foes,
    foes1,
    foes2,
    bombs,
    items,
    booms,
    pose: Math.floor(cur.step / 10) % 2,
    scroll: cur.step + t,
    dim,
    paths: [],
  };
}
