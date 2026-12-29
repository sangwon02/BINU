import { FIELD, hit, roll, type Box, type GameInput } from './engine-core';

/**
 * 우주 오락실 게임 3종(2026-11-06) — 고정 슈터(Alien Rush) · 편대 슈터(Star Swarm) · 사다리
 * 액션(Station Climb). 옛 오락실의 **장르와 분위기**만 가져온 새 게임이다. 특정 게임의 이름 · 캐릭터 ·
 * 고유 규칙은 쓰지 않는다.
 *
 * 공정한 도전은 `engines.ts` 머리말과 같다 — 적이 나오는 때 · 자리 · 움직임은 시드와 걸음 수로만
 * 정해지고, 플레이어가 무엇을 하든 난수를 더 쓰지 않는다. Tower 는 층이 시드와 층 번호로만 정해진다.
 *
 * 움직이는 것에는 `id` 가 있다 — 그리기가 앞뒤 걸음의 같은 물체를 짝지어 사이를 메운다(`render-frame`).
 */

export interface Entity extends Box {
  id: number;
}

interface ArcadeBase {
  rng: number;
  step: number;
  score: number;
  over: boolean;
  player: Box;
  lives: number;
  /** 맞은 뒤 무적으로 남은 걸음 — 깜빡인다. */
  hurt: number;
  /** 다음 물체 번호. */
  nextId: number;
}

export const SHOOTER = {
  player: { w: 13, h: 8 },
  shot: { w: 1, h: 4 },
  bomb: { w: 2, h: 4 },
  shotSpeed: 9,
  follow: 5,
  lives: 3,
  hurtSteps: 30,
} as const;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** 손가락을 따라 좌우로 — 한 걸음에 `follow` 칸까지만(순간이동하지 않게). */
function followPointer(player: Box, input: GameInput): Box {
  if (input.pointerX === null) return player;
  const target = clamp(input.pointerX - player.w / 2, 0, FIELD.w - player.w);
  return {
    ...player,
    x: player.x + clamp(target - player.x, -SHOOTER.follow, SHOOTER.follow),
  };
}

function fire(shots: Entity[], player: Box, nextId: number, x = player.w / 2 - 0.5): Entity[] {
  return [...shots, { id: nextId, x: player.x + x, y: player.y - 4, ...SHOOTER.shot }];
}

/** 적이 한 걸음에 내려오는 가장 빠른 칸 수 — Swarm 의 내리꽂기. */
const FOE_MAX_FALL = 3.4;

/**
 * 총알 하나가 맞힌 적 하나를 지운다. 맞힌 적들을 돌려준다.
 *
 * 총알은 지나온 길까지 본다 — 총알과 내리꽂는 적이 한 걸음에 12칸 넘게 가까워져서, 끝 자리만 보면 서로
 * 뚫고 지나간다.
 */
export function resolveShots<T extends Entity>(
  shots: Entity[],
  foes: T[],
): { shots: Entity[]; foes: T[]; killed: T[] } {
  let alive = foes;
  const killed: T[] = [];
  const left: Entity[] = [];
  for (const shot of shots) {
    const path = { ...shot, h: shot.h + SHOOTER.shotSpeed + FOE_MAX_FALL };
    const foe = alive.find((f) => hit(path, f, 0));
    if (foe) {
      alive = alive.filter((f) => f !== foe);
      killed.push(foe);
    } else {
      left.push(shot);
    }
  }
  return { shots: left, foes: alive, killed };
}

function moveDown(list: Entity[], speed: number): Entity[] {
  return list.map((b) => ({ ...b, y: b.y + speed })).filter((b) => b.y < FIELD.h);
}

/** 맞힌 자리의 폭발 — 그림일 뿐 규칙에는 영향이 없다. */
export interface Boom extends Entity {
  until: number;
}

const BOOM_STEPS = 7;

function explode(booms: Boom[], killed: Entity[], step: number, nextId: number): Boom[] {
  const left = booms.filter((b) => b.until > step);
  return [
    ...left,
    ...killed.map((k, i) => ({
      id: nextId + i,
      x: k.x,
      y: k.y,
      w: k.w,
      h: k.h,
      until: step + BOOM_STEPS,
    })),
  ];
}

// ─── Alien Rush — 줄지어 내려오는 외계인 ───────────────────────────────────

export const RUSH = {
  bug: { w: 11, h: 7 },
  item: { w: 7, h: 7 },
  playerY: 183,
  cols: 5,
  rows: 3,
  gapX: 20,
  gapY: 13,
  sway: 12,
  line: 181,
  bombSpeed: 2.6,
  itemSpeed: 1.6,
  fireEvery: 7,
  boostEvery: 4,
  boostSteps: 180,
  itemEvery: 320,
} as const;

interface RushBug extends Entity {
  col: number;
  row: number;
  wave: number;
  born: number;
  phase: number;
  descend: number;
}

export interface RushState extends ArcadeBase {
  kind: 'rush';
  wave: number;
  nextWave: number;
  nextBomb: number;
  boost: number;
  bugs: RushBug[];
  shots: Entity[];
  bombs: Entity[];
  items: Entity[];
  booms: Boom[];
}

function initRush(seed: number): RushState {
  return {
    kind: 'rush',
    rng: seed,
    step: 0,
    score: 0,
    over: false,
    player: {
      x: (FIELD.w - SHOOTER.player.w) / 2,
      y: RUSH.playerY,
      ...SHOOTER.player,
    },
    lives: SHOOTER.lives,
    hurt: 0,
    nextId: 1,
    wave: 0,
    nextWave: 8,
    nextBomb: 50,
    boost: 0,
    bugs: [],
    shots: [],
    bombs: [],
    items: [],
    booms: [],
  };
}

function rushBugAt(b: RushBug, step: number): RushBug {
  const t = step - b.born;
  const left = (FIELD.w - (RUSH.cols - 1) * RUSH.gapX - RUSH.bug.w) / 2;
  return {
    ...b,
    x: left + b.col * RUSH.gapX + Math.sin(t * 0.045 + b.phase) * RUSH.sway,
    y: -RUSH.gapY * RUSH.rows + b.row * RUSH.gapY + t * b.descend,
  };
}

function stepRush(s: RushState, input: GameInput): RushState {
  const step = s.step + 1;
  const player = followPointer(s.player, input);
  let { rng, nextId, nextWave, nextBomb, wave, score, boost, lives, hurt } = s;
  hurt = Math.max(0, hurt - 1);
  boost = Math.max(0, boost - 1);

  let shots = s.shots
    .map((b) => ({ ...b, y: b.y - SHOOTER.shotSpeed }))
    .filter((b) => b.y + b.h > 0);
  if (step % (boost > 0 ? RUSH.boostEvery : RUSH.fireEvery) === 0) {
    shots = fire(shots, player, nextId);
    nextId += 1;
  }

  let bugs = s.bugs.map((b) => rushBugAt(b, step));
  nextWave -= 1;
  if (nextWave <= 0) {
    wave += 1;
    let phase: number;
    [rng, phase] = roll(rng, 0, 628);
    const descend = Math.min(0.62, 0.3 + wave * 0.03);
    for (let row = 0; row < RUSH.rows; row += 1) {
      for (let col = 0; col < RUSH.cols; col += 1) {
        const bug: RushBug = {
          id: nextId,
          ...RUSH.bug,
          x: 0,
          y: 0,
          col,
          row,
          wave,
          born: step,
          phase: phase / 100,
          descend,
        };
        bugs.push(rushBugAt(bug, step));
        nextId += 1;
      }
    }
    nextWave = Math.max(95, 150 - wave * 5);
  }

  // 벌레가 떨어뜨리는 폭탄 — 뽑은 열에 벌레가 없으면 그 차례는 쉰다(난수는 똑같이 쓴다).
  let bombs = moveDown(s.bombs, RUSH.bombSpeed);
  nextBomb -= 1;
  if (nextBomb <= 0) {
    let col: number;
    [rng, col] = roll(rng, 0, RUSH.cols - 1);
    const lowest = bugs
      .filter((b) => b.col === col && b.y > 0)
      .reduce<RushBug | null>((best, b) => (best && best.y >= b.y ? best : b), null);
    if (lowest) {
      bombs = [
        ...bombs,
        { id: nextId, x: lowest.x + 4, y: lowest.y + RUSH.bug.h, ...SHOOTER.bomb },
      ];
      nextId += 1;
    }
    nextBomb = Math.max(14, 42 - Math.floor(step / 90));
  }

  // 연사 캡슐 — 받으면 잠깐 총알이 빨라진다.
  let items = moveDown(s.items, RUSH.itemSpeed);
  if (step % RUSH.itemEvery === 0) {
    let x: number;
    [rng, x] = roll(rng, 4, FIELD.w - RUSH.item.w - 4);
    items = [...items, { id: nextId, x, y: -RUSH.item.h, ...RUSH.item }];
    nextId += 1;
  }
  const caught = items.filter((i) => hit(player, i, 0));
  if (caught.length > 0) {
    boost = RUSH.boostSteps;
    items = items.filter((i) => !caught.includes(i));
  }

  const shot = resolveShots(shots, bugs);
  shots = shot.shots;
  bugs = shot.foes;
  for (const k of shot.killed) {
    score += 10;
    // 한 무리를 다 잡으면 보너스.
    if (!bugs.some((b) => b.wave === k.wave)) score += 50;
  }
  const booms = explode(s.booms, shot.killed, step, nextId);
  nextId += shot.killed.length;

  if (hurt === 0 && bombs.some((b) => hit(player, b, 1))) {
    lives -= 1;
    hurt = SHOOTER.hurtSteps;
    bombs = bombs.filter((b) => !hit(player, b, 1));
  }

  return {
    ...s,
    rng,
    step,
    score,
    player,
    lives,
    hurt,
    nextId,
    wave,
    nextWave,
    nextBomb,
    boost,
    bugs,
    shots,
    bombs,
    items,
    booms,
    over: lives <= 0 || bugs.some((b) => b.y + b.h >= RUSH.line),
  };
}

// ─── Star Swarm — 곡선으로 날아드는 편대 ───────────────────────────────────

export const SWARM = {
  foe: { w: 11, h: 6 },
  playerY: 192,
  groupSize: 5,
  /** 줄지어 들어오는 데 걸리는 걸음. */
  entrySteps: 60,
  bombSpeed: 3.2,
  fireEvery: 6,
  groupBonus: 100,
} as const;

interface SwarmFoe extends Entity {
  group: number;
  born: number;
  side: 1 | -1;
  slotX: number;
  slotY: number;
  /** 태어나고 이만큼 뒤에 내리꽂는다. */
  diveAt: number;
  diveSpeed: number;
  amp: number;
  phase: number;
}

export interface SwarmState extends ArcadeBase {
  kind: 'swarm';
  group: number;
  nextGroup: number;
  /** 편대별로 맞힌 수 — 다 맞히면 보너스(화면 밖으로 놓친 적이 있으면 못 받는다). */
  kills: Record<number, number>;
  foes: SwarmFoe[];
  shots: Entity[];
  bombs: Entity[];
  booms: Boom[];
}

function initSwarm(seed: number): SwarmState {
  return {
    kind: 'swarm',
    rng: seed,
    step: 0,
    score: 0,
    over: false,
    player: {
      x: (FIELD.w - SHOOTER.player.w) / 2,
      y: SWARM.playerY,
      ...SHOOTER.player,
    },
    lives: SHOOTER.lives,
    hurt: 0,
    nextId: 1,
    group: 0,
    nextGroup: 8,
    kills: {},
    foes: [],
    shots: [],
    bombs: [],
    booms: [],
  };
}

/** 적의 자리 — 걸음 수만의 함수다(플레이어와 무관). 화면 아래로 나가면 null. */
function swarmFoeAt(f: SwarmFoe, step: number): SwarmFoe | null {
  const t = step - f.born;
  if (t < 0) return { ...f, x: -40, y: -40 };
  if (t < SWARM.entrySteps) {
    const u = t / SWARM.entrySteps;
    const startX = f.side < 0 ? -SWARM.foe.w : FIELD.w;
    return {
      ...f,
      x: startX + (f.slotX - startX) * u + Math.sin(u * Math.PI) * 34 * -f.side,
      y: 26 + (f.slotY - 26) * u + Math.sin(u * Math.PI * 2) * 30,
    };
  }
  if (t < f.diveAt) {
    return { ...f, x: f.slotX + Math.sin(step * 0.06) * 6, y: f.slotY };
  }
  const d = t - f.diveAt;
  const y = f.slotY + d * f.diveSpeed;
  if (y > FIELD.h) return null;
  return { ...f, x: f.slotX + Math.sin(d * 0.09 + f.phase) * f.amp, y };
}

function stepSwarm(s: SwarmState, input: GameInput): SwarmState {
  const step = s.step + 1;
  const player = followPointer(s.player, input);
  let { rng, nextId, nextGroup, group, score, lives, hurt } = s;
  hurt = Math.max(0, hurt - 1);

  let shots = s.shots
    .map((b) => ({ ...b, y: b.y - SHOOTER.shotSpeed }))
    .filter((b) => b.y + b.h > 0);
  if (step % SWARM.fireEvery === 0) {
    shots = fire(shots, player, nextId);
    nextId += 1;
  }

  let foes = s.foes.map((f) => swarmFoeAt(f, step)).filter((f): f is SwarmFoe => f !== null);

  nextGroup -= 1;
  if (nextGroup <= 0) {
    group += 1;
    let sideRoll: number;
    let dive: number;
    let amp: number;
    let phase: number;
    [rng, sideRoll] = roll(rng, 0, 1);
    [rng, dive] = roll(rng, 90, 170);
    [rng, amp] = roll(rng, 16, 34);
    [rng, phase] = roll(rng, 0, 628);
    const row = group % 3;
    for (let i = 0; i < SWARM.groupSize; i += 1) {
      foes.push({
        id: nextId,
        ...SWARM.foe,
        x: -40,
        y: -40,
        group,
        born: step + i * 8,
        side: sideRoll === 0 ? -1 : 1,
        slotX: 12 + i * 20,
        slotY: 26 + row * 14,
        diveAt: SWARM.entrySteps + dive + i * 14,
        diveSpeed: Math.min(FOE_MAX_FALL, 1.7 + step * 0.0007),
        amp,
        phase: phase / 100 + i,
      });
      nextId += 1;
    }
    nextGroup = Math.max(70, 150 - Math.floor(step / 25));
  }

  // 내리꽂는 적만 쏜다 — 걸음 수로만 정해진다.
  let bombs = moveDown(s.bombs, SWARM.bombSpeed);
  for (const f of foes) {
    const d = step - f.born - f.diveAt;
    if (d > 0 && d % 26 === 13 && f.y > 0) {
      bombs = [...bombs, { id: nextId, x: f.x + 4, y: f.y + SWARM.foe.h, ...SHOOTER.bomb }];
      nextId += 1;
    }
  }

  const shot = resolveShots(shots, foes);
  shots = shot.shots;
  foes = shot.foes;
  const kills = { ...s.kills };
  for (const k of shot.killed) {
    // 내리꽂는 적은 더 어렵다 — 점수를 두 배.
    score += step - k.born >= k.diveAt ? 20 : 10;
    kills[k.group] = (kills[k.group] ?? 0) + 1;
    if (kills[k.group] === SWARM.groupSize) score += SWARM.groupBonus;
  }
  const booms = explode(s.booms, shot.killed, step, nextId);
  nextId += shot.killed.length;

  if (hurt === 0 && (bombs.some((b) => hit(player, b, 1)) || foes.some((f) => hit(player, f, 2)))) {
    lives -= 1;
    hurt = SHOOTER.hurtSteps;
    bombs = bombs.filter((b) => !hit(player, b, 1));
  }

  return {
    ...s,
    rng,
    step,
    score,
    player,
    lives,
    hurt,
    nextId,
    group,
    nextGroup,
    kills,
    foes,
    shots,
    bombs,
    booms,
    over: lives <= 0,
  };
}

// ─── Station Climb — 우주정거장 사다리를 오르며 결정 모으기 ─────────────────

export const TOWER = {
  floors: 6,
  /** 맨 아래 층 윗면 — 그 아래는 조작 버튼 자리다. */
  bottomY: 174,
  floorGap: 30,
  floorH: 4,
  player: { w: 9, h: 11 },
  ladderW: 8,
  robot: { w: 9, h: 7 },
  star: { w: 5, h: 5 },
  stars: 6,
  walk: 2.2,
  climb: 2.4,
  gravity: 0.7,
  jump: -5.8,
  lives: 3,
  hurtSteps: 60,
  /** 로봇은 살짝 스쳐도 안 맞는다 — 사람 손은 칸 단위로 맞추지 못한다. */
  robotInset: 3,
  starScore: 20,
  levelScore: 200,
} as const;

export interface TowerLevel {
  floors: Box[];
  ladders: Box[];
}

interface Robot extends Entity {
  floor: number;
  /** 걸음당 칸. */
  speed: number;
  phase: number;
}

export interface TowerState extends ArcadeBase {
  kind: 'tower';
  seed: number;
  level: number;
  levelStep: number;
  scene: TowerLevel;
  vy: number;
  climbing: boolean;
  robots: Robot[];
  stars: Entity[];
}

const floorY = (i: number) => TOWER.bottomY - i * TOWER.floorGap;

/** 층 번호와 시드로만 정해지는 난수 — 언제 층을 깼는지는 다음 층 모양에 영향을 주지 않는다. */
function levelRng(seed: number, level: number): number {
  return Math.imul(seed ^ (level * 0x9e3779b1), 0x85ebca6b) >>> 0 || 1;
}

interface LevelData {
  scene: TowerLevel;
  robots: Robot[];
  stars: Entity[];
}

function buildLevel(seed: number, level: number): LevelData {
  let rng = levelRng(seed, level);
  const floors: Box[] = [];
  for (let i = 0; i < TOWER.floors; i += 1) {
    floors.push({ x: 0, y: floorY(i), w: FIELD.w, h: TOWER.floorH });
  }
  const ladders: Box[] = [];
  for (let i = 0; i + 1 < TOWER.floors; i += 1) {
    let a: number;
    let b: number;
    [rng, a] = roll(rng, 6, 46);
    [rng, b] = roll(rng, 62, FIELD.w - TOWER.ladderW - 6);
    for (const x of [a, b]) {
      ladders.push({ x, y: floorY(i + 1), w: TOWER.ladderW, h: TOWER.floorGap });
    }
  }
  const robots: Robot[] = [];
  let id = 1;
  // 처음엔 로봇 둘, 층을 깰수록 하나씩 — 맨 아래 층에는 늘 있다(가만히 있으면 언젠가 끝나도록).
  const patrol = [0, 2, 4, 1, 3].slice(0, Math.min(1 + level, TOWER.floors - 1));
  for (const f of patrol) {
    let phase: number;
    [rng, phase] = roll(rng, 0, FIELD.w * 2);
    robots.push({
      id,
      ...TOWER.robot,
      x: 0,
      y: floorY(f) - TOWER.robot.h,
      floor: f,
      speed: Math.min(1.5, 0.5 + level * 0.08),
      phase,
    });
    id += 1;
  }
  const stars: Entity[] = [];
  for (let i = 0; i < TOWER.stars; i += 1) {
    let f: number;
    let x: number;
    [rng, f] = roll(rng, 1, TOWER.floors - 1);
    [rng, x] = roll(rng, 4, FIELD.w - TOWER.star.w - 4);
    stars.push({ id: 100 + i, ...TOWER.star, x, y: floorY(f) - TOWER.star.h - 2 });
  }
  return { scene: { floors, ladders }, robots, stars };
}

/** 로봇 자리 — 층 안에서 벽 사이를 왕복한다(걸음 수만의 함수). */
function robotAt(r: Robot, levelStep: number): Robot {
  const span = FIELD.w - r.w;
  const t = (r.phase + levelStep * r.speed) % (span * 2);
  return { ...r, x: t <= span ? t : span * 2 - t };
}

function spawnPlayer(): Box {
  return { x: 4, y: floorY(0) - TOWER.player.h, ...TOWER.player };
}

function initTower(seed: number): TowerState {
  const data = buildLevel(seed, 1);
  return {
    kind: 'tower',
    rng: seed,
    seed,
    step: 0,
    score: 0,
    over: false,
    player: spawnPlayer(),
    lives: TOWER.lives,
    // 로봇 자리는 시드로 정해져 시작 자리와 겹칠 수 있다 — 시작하자마자 목숨을 잃지 않게 지켜 준다.
    hurt: TOWER.hurtSteps,
    nextId: 1,
    level: 1,
    levelStep: 0,
    scene: data.scene,
    vy: 0,
    climbing: false,
    robots: data.robots.map((r) => robotAt(r, 0)),
    stars: data.stars,
  };
}

function stepTower(s: TowerState, input: GameInput): TowerState {
  const pad = input.pad ?? { dx: 0, dy: 0 };
  const step = s.step + 1;
  const levelStep = s.levelStep + 1;
  let { score, lives, hurt, climbing, vy } = s;
  hurt = Math.max(0, hurt - 1);
  const p = s.player;
  let x = p.x;
  let y = p.y;
  const feet = () => y + p.h;

  const onFloor = !climbing && s.scene.floors.some((f) => Math.abs(feet() - f.y) < 0.5);
  const cx = () => x + p.w / 2;
  const onLadder = (l: Box) => cx() >= l.x - 1 && cx() <= l.x + l.w + 1;

  if (!climbing && pad.dy !== 0 && (onFloor || vy === 0)) {
    // 위: 지금 서 있는 층에서 올라가는 사다리 · 아래: 발밑 사다리.
    const footY = (l: Box) => (pad.dy < 0 ? l.y + l.h : l.y);
    const ladder = s.scene.ladders.find((l) => onLadder(l) && Math.abs(feet() - footY(l)) < 1.5);
    if (ladder) {
      climbing = true;
      vy = 0;
      x = ladder.x + (ladder.w - p.w) / 2;
    }
  }

  if (climbing) {
    y += pad.dy * TOWER.climb;
    const ladder = s.scene.ladders.find(
      (l) => onLadder(l) && feet() >= l.y - 2 && feet() <= l.y + l.h + 2,
    );
    if (!ladder) {
      climbing = false;
    } else if (feet() <= ladder.y) {
      y = ladder.y - p.h;
      climbing = false;
    } else if (feet() >= ladder.y + ladder.h) {
      y = ladder.y + ladder.h - p.h;
      climbing = false;
    }
  } else {
    x = clamp(x + pad.dx * TOWER.walk, 0, FIELD.w - p.w);
    if (input.tap && onFloor) vy = TOWER.jump;
    const before = feet();
    vy += TOWER.gravity;
    y += vy;
    // 떨어지다 층 윗면을 지나면 그 층에 선다.
    const landed = s.scene.floors.find((f) => vy >= 0 && before <= f.y + 0.5 && feet() >= f.y);
    if (landed) {
      y = landed.y - p.h;
      vy = 0;
    }
  }

  let player = { ...p, x, y };
  let stars = s.stars.filter((st) => !hit(player, st, 0));
  score += (s.stars.length - stars.length) * TOWER.starScore;
  let robots = s.robots.map((r) => robotAt(r, levelStep));
  let level = s.level;
  let scene = s.scene;
  let lvlStep = levelStep;

  if (stars.length === 0) {
    level += 1;
    score += TOWER.levelScore;
    const data = buildLevel(s.seed, level);
    scene = data.scene;
    stars = data.stars;
    lvlStep = 0;
    robots = data.robots.map((r) => robotAt(r, 0));
    player = spawnPlayer();
    climbing = false;
    vy = 0;
    hurt = TOWER.hurtSteps;
  } else if (hurt === 0 && robots.some((r) => hit(player, r, TOWER.robotInset))) {
    // 맞아도 그 자리에서 잠깐 무적 — 맨 아래로 돌려보내면 오른 층이 다 날아가 너무 가혹했다.
    lives -= 1;
    hurt = TOWER.hurtSteps;
  }

  return {
    ...s,
    step,
    score,
    lives,
    hurt,
    player,
    level,
    levelStep: lvlStep,
    scene,
    vy,
    climbing,
    robots,
    stars,
    over: lives <= 0,
  };
}

// ─── 공통 ───────────────────────────────────────────────────────────────

export type ArcadeState = RushState | SwarmState | TowerState;
export type ArcadeKind = ArcadeState['kind'];

export function initArcade(kind: ArcadeKind, seed: number): ArcadeState {
  if (kind === 'rush') return initRush(seed);
  if (kind === 'swarm') return initSwarm(seed);
  return initTower(seed);
}

export function stepArcade(s: ArcadeState, input: GameInput): ArcadeState {
  if (s.kind === 'rush') return stepRush(s, input);
  if (s.kind === 'swarm') return stepSwarm(s, input);
  return stepTower(s, input);
}
