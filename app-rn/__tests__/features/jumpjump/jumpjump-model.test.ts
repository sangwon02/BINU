import {
  BURST_MS,
  EXIT_JUMP_MAX,
  IDLE_MS,
  JumpJumpGate,
  MAX_STEPS,
  PEER_IDLE_MS,
  SPRITE,
  burstsAt,
  fleePlan,
  laddersOf,
  particlesOf,
  planJump,
  poseAt,
  type JumpPlan,
  type Perch,
  type PerchPart,
  type Segment,
} from '@/features/jumpjump/jumpjump-model';
import { MASTICON_FRAMES } from '@/features/jumpjump/masticon-frames';

const AREA = { width: 392, height: 600 };

function box(
  key: string,
  part: PerchPart,
  left: number,
  right: number,
  top: number,
  bottom: number,
): Perch {
  return { key, part, left, right, top, bottom };
}

/** 말풍선 + 바닥에 맞춘 시각(높이 14). 내 것이면 시각이 왼쪽, 상대면 오른쪽(간격 10). */
function message(
  id: string,
  side: 'mine' | 'theirs',
  left: number,
  right: number,
  top: number,
  height = 38,
): Perch[] {
  const bottom = top + height;
  const time =
    side === 'mine'
      ? box(`${id}:time`, 'time', left - 41, left - 10, bottom - 15, bottom - 1)
      : box(`${id}:time`, 'time', right + 10, right + 40, bottom - 15, bottom - 1);
  return [box(id, 'bubble', left, right, top, bottom), time];
}

/**
 * 실제 채팅방 한 화면 — 아래가 최신. 간격은 실제 값: 이어 보낸 말풍선 10, 보낸이가 바뀌면 24.
 *
 *              [date chip]                     y 300
 *   name                                       y 333
 *   [ m1 상대 말풍선 ] 4:20                    y 360
 *               4:21 [ m2 내 말풍선 ]          y 422
 *          4:22 [ m3 내 말풍선 (세 줄) ]       y 470 – 548
 */
const ROOM: Perch[] = [
  box('m1:date', 'date', 150, 242, 300, 324),
  ...message('m1', 'theirs', 67, 260, 360),
  box('m1:name', 'name', 67, 130, 333, 353),
  ...message('m2', 'mine', 220, 372, 422),
  ...message('m3', 'mine', 180, 372, 470, 78),
];

function ofKind<K extends Segment['kind']>(plan: JumpPlan, kind: K) {
  return plan.segments.filter((s): s is Extract<Segment, { kind: K }> => s.kind === kind);
}

/** 시간 순으로 훑는다. */
function sample(plan: JumpPlan, step = 23) {
  const out = [];
  for (let t = 0; t <= plan.total; t += step) out.push(poseAt(plan, t));
  return out;
}

describe('JumpJumpGate — 4초 정지 · 다음 신호 전까지 한 번', () => {
  it('4초 동안 아무 신호가 없으면 나온다', () => {
    const gate = new JumpJumpGate(0);
    expect(gate.tryStart(IDLE_MS - 1)).toBe(false);
    expect(gate.tryStart(IDLE_MS)).toBe(true);
  });

  it('신호가 오면 시계를 다시 잰다', () => {
    const gate = new JumpJumpGate(0);
    gate.activity(3000);
    expect(gate.tryStart(IDLE_MS)).toBe(false);
    expect(gate.tryStart(3000 + IDLE_MS)).toBe(true);
  });

  it('한 번 나왔다 들어가면 다음 신호 전까지 다시 안 나온다', () => {
    const gate = new JumpJumpGate(0);
    expect(gate.tryStart(IDLE_MS)).toBe(true);
    gate.finished();
    expect(gate.tryStart(IDLE_MS * 10)).toBe(false);
    gate.activity(IDLE_MS * 10);
    expect(gate.tryStart(IDLE_MS * 11)).toBe(true);
  });

  it('나와 있는 동안 신호가 오면 도망가라고 알린다', () => {
    const gate = new JumpJumpGate(0);
    gate.tryStart(IDLE_MS);
    expect(gate.activity(IDLE_MS + 500)).toBe(true);
    expect(gate.activity(IDLE_MS + 600)).toBe(false);
  });

  // 2026-11-12 — 상대 쪽 변화(작성 중 표시 · 상대 메시지)는 2초만 기다린다.
  it('상대 쪽 변화로 숨으면 2초 뒤에 다시 나온다', () => {
    const gate = new JumpJumpGate(0);
    expect(gate.tryStart(IDLE_MS)).toBe(true);
    expect(gate.activity(IDLE_MS + 1000, PEER_IDLE_MS)).toBe(true);
    expect(gate.tryStart(IDLE_MS + 1000 + PEER_IDLE_MS - 1)).toBe(false);
    expect(gate.tryStart(IDLE_MS + 1000 + PEER_IDLE_MS)).toBe(true);
  });

  it('방금 사람이 만졌으면 상대 쪽 변화가 그 4초를 줄이지 않는다', () => {
    const gate = new JumpJumpGate(0);
    gate.activity(10_000);
    gate.activity(11_000, PEER_IDLE_MS);
    expect(gate.dueAt()).toBe(10_000 + IDLE_MS);
    gate.activity(20_000, PEER_IDLE_MS);
    expect(gate.dueAt()).toBe(20_000 + PEER_IDLE_MS);
    // 그 뒤 사람이 만지면 다시 4초.
    gate.activity(21_000);
    expect(gate.dueAt()).toBe(21_000 + IDLE_MS);
  });

  it('확률에 지면 이번 정지 동안은 쉬고, 다음 신호 뒤 다시 굴린다', () => {
    const rolls = [0.9, 0.1];
    const gate = new JumpJumpGate(0, IDLE_MS, 0.5, () => rolls.shift() ?? 0);
    expect(gate.tryStart(IDLE_MS)).toBe(false);
    expect(gate.tryStart(IDLE_MS * 2)).toBe(false);
    gate.activity(IDLE_MS * 2);
    expect(gate.tryStart(IDLE_MS * 3)).toBe(true);
  });
});

describe('laddersOf — 메시지 사다리', () => {
  it('아래(최신)에서 위로, 날짜 칩도 한 칸', () => {
    expect(laddersOf(ROOM, AREA).map((r) => r.key)).toEqual(['m3', 'm2', 'm1', 'm1:date']);
  });

  it('화면 아래로 벗어난 시각은 없는 셈 친다', () => {
    const [low] = laddersOf(message('low', 'mine', 200, 372, 590), AREA);
    expect(low.time).toBeNull();
  });
});

describe('planJump — 메시지 사다리 오르기', () => {
  const plan = planJump(ROOM, AREA)!;

  it('맨 아래 메시지의 시각에서 나와, 메시지마다 시각 → 윗면 순으로 오른다(내 것 · 상대 것 같게)', () => {
    expect(plan.route).toEqual([
      'm3:time',
      'm3:wall',
      'm3',
      'm2:time',
      'm2',
      'm1:time',
      'm1',
      'm1:name',
      'm1:date',
    ]);
    const first = plan.segments[0];
    expect(first.kind === 'still' && first.at.y).toBe(533);
    expect(MASTICON_FRAMES[poseAt(plan, 0).frame]).toBe(''); // 시각 뒤에 숨어 있다가
  });

  it('높은 말풍선(세 줄)은 옆벽(내 것은 왼쪽)을 손으로 붙잡고 똑바로 선 채 암벽등반하듯 오른다', () => {
    const moves = ofKind(plan, 'move');
    expect(moves.length).toBeGreaterThan(4);
    for (const m of moves) {
      expect(m.from.x + SPRITE.width / 2).toBeGreaterThanOrEqual(180 - 3); // 손이 벽에 닿는다
      expect(m.from.x).toBeLessThan(180); // 몸은 벽 바깥
    }
    // 벽 쪽(오른쪽)을 본다 — 미끄덩("!")일 때만 빼고.
    expect(
      moves.filter((m) => m.frame !== 'wake_1').every((m) => m.frame.startsWith('idle_r')),
    ).toBe(true);
    // 전체로는 시각 윗변에서 윗면 모서리 근처까지 오른다.
    expect(moves.at(-1)!.to.y).toBeLessThan(470 + SPRITE.height);
  });

  it('손을 번갈아 뻗는다 — 뻗을 때 그 손 쪽으로 기울고, 짚을 때마다 돌 부스러기가 떨어진다', () => {
    const reaches = ofKind(plan, 'move').filter((m) => m.ease === 'out');
    expect(reaches[0].tilt[1]).toBeGreaterThan(0);
    expect(reaches[1].tilt[1]).toBeLessThan(0);
    expect(reaches[0].squash[1][1]).toBeGreaterThan(1); // 쭉 늘어난다
    // 짚을 때마다 하나 + 미끄덩할 때 둘.
    expect(plan.bursts.filter((b) => b.kind === 'pebble')).toHaveLength(reaches.length + 2);
  });

  it('높은 벽에서는 한 번 미끄덩 — 매달린 얼굴로 쭉 미끄러지고, 멈춘 뒤에 "!"', () => {
    const slide = ofKind(plan, 'move').find((m) => m.to.y > m.from.y)!;
    expect(slide.to.y - slide.from.y).toBeGreaterThanOrEqual(12); // 눈에 띄게
    expect(slide.frame).not.toBe('wake_1'); // 미끄러지는 동안은 아직 안 놀란다
    const i = plan.segments.indexOf(slide);
    const after = plan.segments[i + 1];
    expect(after.kind === 'still' && after.frames).toEqual(['wake_1']);
    expect(ofKind(plan, 'move').filter((m) => m.to.y > m.from.y)).toHaveLength(1);
  });

  it('낮은 말풍선은 시각에서 윗면으로 깡충', () => {
    const toM2 = ofKind(plan, 'hop').find((h) => h.to.y === 422)!;
    expect(toM2.from.y).toBe(445);
  });

  it('윗면은 끝까지 안 가고 위 메시지 시각 밑까지만 걸어가 거기서 뛴다', () => {
    const onM2 = ofKind(plan, 'walk').find((w) => w.y === 422)!;
    expect(onM2.toX).toBeCloseTo(277.2);
    const toTime = ofKind(plan, 'hop').find((h) => h.to.y === 383)!;
    expect(toTime.from.x).toBeCloseTo(toTime.to.x);
  });

  it('상대 말풍선은 시각이 오른쪽이라 오른쪽 끝으로 올라선다', () => {
    const toM1 = ofKind(plan, 'hop').find((h) => h.to.y === 360)!;
    expect(toM1.to.x).toBeCloseTo(252.8);
  });

  it('상대 메시지의 이름도 한 칸 — 윗면에서 이름 밑까지 걸어가 이름으로 오른다', () => {
    const onM1 = ofKind(plan, 'walk').find((w) => w.y === 360)!;
    expect(onM1.toX).toBeCloseTo(122.8);
    const toName = ofKind(plan, 'hop').find((h) => h.to.y === 333)!;
    expect(toName.from.y).toBe(360);
  });

  it('시각이 없는 칸(날짜 칩)은 바로 윗면으로 뛴다', () => {
    const last = ofKind(plan, 'hop').at(-1)!;
    expect(last.to.y).toBe(300);
  });

  it('맨 위가 화면 위에서 멀면(날짜 칩 300) 그 자리에서 줄어든다', () => {
    expect(plan.exit).toBe('shrink');
    const end = poseAt(plan, plan.total);
    expect(end.done).toBe(true);
    expect(MASTICON_FRAMES[end.frame]).toBe('');
  });

  it('위 메시지 시각이 가로로 멀면 지금 말풍선의 가까운 끝까지 가서 대각선으로 뛴다', () => {
    const far = planJump(
      [...message('up', 'theirs', 20, 90, 380), ...message('down', 'theirs', 200, 300, 442)],
      AREA,
    )!;
    // 오른쪽 끝(시각 쪽)에 올라서서 왼쪽 끝까지 걷고, 거기서 왼쪽 위 시각으로 대각선 점프.
    const onDown = ofKind(far, 'walk').find((w) => w.y === 442)!;
    expect(onDown.toX).toBeCloseTo(207.2);
    const leap = ofKind(far, 'hop').find((h) => h.to.y === 403)!;
    expect(leap.from.x).toBeCloseTo(207.2);
    expect(leap.to.x).toBeCloseTo(122.8);
  });

  it('맨 아래가 상대 말풍선이어도 그 시각에서 나온다 — 높으면 오른쪽 벽을 기어오른다', () => {
    const theirs = planJump(message('t', 'theirs', 20, 200, 400, 90), AREA)!;
    expect(theirs.route).toEqual(['t:time', 't:wall', 't']);
    const moves = ofKind(theirs, 'move');
    expect(moves.every((m) => m.from.x > 200)).toBe(true);
    expect(
      moves.filter((m) => m.frame !== 'wake_1').every((m) => m.frame.startsWith('idle_l')),
    ).toBe(true);
  });

  it('시각이 없는 메시지(묶음 중간)는 말풍선 윗면으로 바로 뛴다', () => {
    const grouped = planJump(
      [box('mid', 'bubble', 20, 200, 380, 418), ...message('tail', 'theirs', 20, 200, 428)],
      AREA,
    )!;
    expect(grouped.route).toEqual(['tail:time', 'tail', 'mid']);
  });

  it('머리가 화면 밖인 장문은 시각에서 옆벽을 타고 화면 밖으로 기어 사라진다', () => {
    const tall = planJump(message('long', 'mine', 180, 372, -200, 700), AREA)!;
    expect(tall.exit).toBe('climb');
    expect(ofKind(tall, 'move').at(-1)!.to.y).toBeLessThan(0);
  });

  it('맨 위 발판이 화면 위 가까이면 별을 터뜨리며 위로 뛰어 사라진다', () => {
    const top = planJump(
      [
        ...message('a', 'mine', 200, 372, EXIT_JUMP_MAX - 20),
        ...message('b', 'mine', 200, 372, 300),
      ],
      AREA,
    )!;
    expect(top.exit).toBe('jump');
    expect(top.bursts.some((b) => b.kind === 'star')).toBe(true);
    expect(poseAt(top, top.total).y).toBeLessThan(0);
  });

  it('색은 맨 아래 메시지를 따른다 — 내 것이면 내 색, 상대 것이면 회색', () => {
    expect(plan.starterMine).toBe(true); // 맨 아래 m3 는 내 것(오른쪽)
    const theirs = planJump(message('t', 'theirs', 20, 200, 400), AREA)!;
    expect(theirs.starterMine).toBe(false);
    // 등록할 때 알려 준 값이 화면 위치보다 우선한다.
    const told = planJump(
      [
        { ...box('x', 'bubble', 250, 372, 400, 438), mine: false },
        box('x:time', 'time', 380, 390, 423, 437),
      ],
      AREA,
    )!;
    expect(told.starterMine).toBe(false);
  });

  it('메시지가 없으면 나오지 않는다', () => {
    expect(planJump([], AREA)).toBeNull();
  });

  it('메시지가 아주 많아도 오르는 칸은 상한을 넘지 않는다', () => {
    const many = Array.from({ length: 30 }, (_, i) =>
      message(
        `m${i}`,
        i % 2 ? 'theirs' : 'mine',
        i % 2 ? 20 : 200,
        i % 2 ? 180 : 372,
        1900 - i * 62,
      ),
    ).flat();
    const route = planJump(many, { width: 392, height: 2000 })!.route;
    expect(route.filter((k) => !k.includes(':')).length).toBeLessThanOrEqual(MAX_STEPS);
  });

  it('위로 뛰는 동안은 늘 도착점보다 위로 솟는다', () => {
    let start = 0;
    for (const s of plan.segments) {
      const ms = s.kind === 'still' ? s.frames.length * s.frameMs : s.ms;
      if (s.kind === 'hop' && s.to.y < s.from.y - 4) {
        expect(poseAt(plan, start + ms / 2).y).toBeLessThan(s.to.y);
      }
      start += ms;
    }
  });

  it('발판으로 뛸 때는 먼저 웅크린다', () => {
    plan.segments.forEach((s, i) => {
      if (s.kind !== 'hop' || s.lift < 8) return;
      const before = plan.segments[i - 1];
      expect(before.kind === 'still' && before.squash?.[1]).toBeLessThan(1);
    });
  });

  it('늘 화면 가로 안에 있다', () => {
    for (const pose of sample(plan)) {
      expect(pose.x).toBeGreaterThanOrEqual(0);
      expect(pose.x).toBeLessThanOrEqual(AREA.width);
    }
  });
});

describe('poseAt · 불꽃 · 도망', () => {
  const plan = planJump(ROOM, AREA)!;

  it('쓰는 프레임 이름은 모두 생성된 프레임에 있다', () => {
    for (const pose of sample(plan, 37)) expect(MASTICON_FRAMES).toHaveProperty(pose.frame);
  });

  it('손 뻗는 동안은 기울고 늘어나며, 매달려 쉴 때는 바로 선다', () => {
    const reach = ofKind(plan, 'move').find((m) => m.ease === 'out')!;
    let start = 0;
    for (const s of plan.segments) {
      if (s === reach) break;
      start += s.kind === 'still' ? s.frames.length * s.frameMs : s.ms;
    }
    const mid = poseAt(plan, start + reach.ms * 0.9);
    expect(Math.abs(mid.tilt)).toBeGreaterThan(5);
    expect(mid.sy).toBeGreaterThan(1.05);
    const hang = poseAt(plan, start + reach.ms + 130 + 50);
    expect(hang.tilt).toBe(0);
  });

  it('불꽃은 제 시간 동안만 타오른다', () => {
    const b = plan.bursts[0];
    expect(burstsAt(plan, b.at)).toContain(0);
    expect(burstsAt(plan, b.at + BURST_MS[b.kind])).not.toContain(0);
  });

  it('알갱이 모양은 늘 같다(무작위 아님) · 라임은 안 쓴다', () => {
    expect(particlesOf('land')).toEqual(particlesOf('land'));
    expect(particlesOf('star')).toHaveLength(8);
    const all = (['dust', 'land', 'star', 'poof'] as const).flatMap((k) => particlesOf(k));
    expect(all.some((p) => p.color.toUpperCase() === '#D9FA5A')).toBe(false);
  });

  it('도망은 "!" 로 시작해 펑 하고 0.5초 안에 빈 그림으로 끝난다', () => {
    const flee = fleePlan({ x: 100, y: 200 });
    expect(poseAt(flee, 0).frame).toBe('wake_1');
    expect(flee.bursts.map((b) => b.kind)).toEqual(['poof']);
    expect(flee.total).toBeLessThan(560);
    expect(MASTICON_FRAMES[poseAt(flee, flee.total).frame]).toBe('');
  });
});
