import { listPreviewText } from '@/features/chats/list-preview-text';
import { resolveShots, TOWER } from '@/features/games/arcade-engines';
import { GAMES } from '@/features/games/game-names';
import {
  BUG,
  FIELD,
  initGame,
  RUN,
  stepGame,
  type GameInput,
  type GameKind,
  type GameState,
} from '@/features/games/engines';
import { buildGameBody, parseGameBody } from '@/features/games/game-body';
import { buildGameBoard } from '@/features/games/game-board';
import { soundCue } from '@/features/games/sound-cue';

const idle: GameInput = { tap: false, pointerX: null };

function run(kind: GameKind, seed: number, inputOf: (step: number) => GameInput, steps: number) {
  let s: GameState = initGame(kind, seed);
  for (let i = 0; i < steps && !s.over; i += 1) s = stepGame(s, inputOf(i));
  return s;
}

/** 장애물이 나온 자리 — 판의 "모양". 플레이어와 무관해야 한다. */
function course(s: GameState): number[] {
  if (s.kind === 'run') return s.pillars.map((p) => p.h * 1000 + p.w);
  if (s.kind === 'ship') return s.blocks.map((b) => Math.round(b.y));
  if (s.kind === 'bug') return s.bugs.map((b) => Math.round(b.x));
  if (s.kind === 'rush') return s.bugs.map((b) => Math.round(b.x));
  if (s.kind === 'swarm') return s.foes.map((f) => Math.round(f.slotX + f.diveAt));
  return s.scene.ladders.map((l) => l.x);
}

describe('engines — 같은 시드면 같은 판', () => {
  it.each(['rush', 'swarm', 'tower', 'run', 'ship', 'bug'] as const)(
    '%s: 플레이어가 무엇을 하든 장애물 순서는 같다',
    (kind) => {
      // 충돌을 피하려 판을 짧게 — 둘 다 아직 살아 있는 걸음까지만 비교한다.
      const a = run(kind, 12345, () => idle, 15);
      const b = run(kind, 12345, (i) => ({ tap: i % 7 === 0, pointerX: (i * 13) % FIELD.w }), 15);
      expect(course(a)).toEqual(course(b));
      expect(a.rng).toBe(b.rng);
    },
  );

  it('다른 시드면 다른 판', () => {
    const a = run('bug', 1, () => idle, 200);
    const b = run('bug', 2, () => idle, 200);
    expect(course(a)).not.toEqual(course(b));
  });
});

describe('engines — 규칙', () => {
  it('run: 누르면 뛰어오르고 다시 땅에 내려온다 · 점수는 거리', () => {
    let s = initGame('run', 7);
    s = stepGame(s, { tap: true, pointerX: null });
    expect(s.player.y).toBeLessThan(RUN.ground - s.player.h);
    for (let i = 0; i < 40; i += 1) s = stepGame(s, idle);
    expect(s.player.y).toBe(RUN.ground - s.player.h);
    expect(s.score).toBeGreaterThan(0);
  });

  it('ship: 아무것도 안 누르면 떨어져 끝난다', () => {
    const s = run('ship', 9, () => idle, 400);
    expect(s.over).toBe(true);
  });

  it('bug: 가만히 있으면 버그가 선까지 내려와 끝난다 · 끝나면 더 걷지 않는다', () => {
    const s = run('bug', 5, () => idle, 5000);
    expect(s.over).toBe(true);
    expect(stepGame(s, idle)).toBe(s);
    expect(s.kind === 'bug' && s.bugs.some((b) => b.y + b.h >= BUG.line)).toBe(true);
  });

  it('bug: 총알이 버그를 맞히면 점수', () => {
    // 버그 바로 아래를 따라다니면 언젠가는 맞힌다.
    let s = initGame('bug', 77);
    for (let i = 0; i < 2000 && !s.over && s.score === 0; i += 1) {
      const first = s.kind === 'bug' ? s.bugs[0] : undefined;
      const target = first ? first.x + 3 : null;
      s = stepGame(s, { tap: false, pointerX: target });
    }
    expect(s.score).toBeGreaterThan(0);
  });
});

describe('game-body', () => {
  it('도전장 · 결과를 만들고 그대로 읽는다', () => {
    const c = buildGameBody(
      { kind: 'challenge', game: 'run', cid: 'abc123def456', seed: 4294967295, score: 103 },
      'Run 103점',
    );
    expect(parseGameBody(c)).toEqual({
      kind: 'challenge',
      game: 'run',
      cid: 'abc123def456',
      seed: 4294967295,
      score: 103,
    });
    const r = buildGameBody(
      { kind: 'result', game: 'bug', cid: 'abc123def456', seed: 1, score: 5, rival: 7 },
      'x',
    );
    expect(parseGameBody(r)).toMatchObject({ kind: 'result', score: 5, rival: 7 });
  });

  it('깨진 값은 게임이 아니다', () => {
    expect(
      parseGameBody('[[BINU_GAME]]\nkind=challenge\ngame=chess\ncid=abc123\nseed=1\nscore=1'),
    ).toBeNull();
    expect(
      parseGameBody('[[BINU_GAME]]\nkind=result\ngame=run\ncid=abc123\nseed=1\nscore=1'),
    ).toBeNull();
    expect(
      parseGameBody('[[BINU_GAME]]\nkind=challenge\ngame=run\ncid=<x>\nseed=1\nscore=1'),
    ).toBeNull();
    expect(parseGameBody('그냥 글')).toBeNull();
  });

  it('이름표의 줄바꿈 · "=" 는 걸러 다른 키로 읽히지 않는다', () => {
    const c = buildGameBody(
      { kind: 'challenge', game: 'ship', cid: 'abc123def456', seed: 1, score: 2 },
      '점수\nscore=99999',
    );
    expect(parseGameBody(c)?.score).toBe(2);
  });

  it('목록 · 알림 미리보기는 본문 대신 문장', () => {
    const c = buildGameBody(
      { kind: 'challenge', game: 'run', cid: 'abc123def456', seed: 1, score: 3 },
      'Run 3',
    );
    expect(listPreviewText(c)).toBe('Sent a game challenge');
  });
});

describe('game-board — 방 순위', () => {
  const challenge = (cid: string, score: number) =>
    buildGameBody({ kind: 'challenge', game: 'run', cid, seed: 1, score }, 'x');
  const result = (cid: string, score: number, rival: number) =>
    buildGameBody({ kind: 'result', game: 'run', cid, seed: 1, score, rival }, 'x');

  it('도전장마다 주인 + 도전한 사람 순위 · 전적 · 게임별 최고 점수', () => {
    const board = buildGameBoard([
      { senderId: 'Amy', bodyText: challenge('aaaaaaaaaaaa', 100) },
      { senderId: 'bob', bodyText: result('aaaaaaaaaaaa', 120, 100) },
      { senderId: 'cat', bodyText: result('aaaaaaaaaaaa', 80, 100) },
      // 같은 사람의 두 번째 결과 · 주인의 자기 결과는 세지 않는다.
      { senderId: 'bob', bodyText: result('aaaaaaaaaaaa', 999, 100) },
      { senderId: 'amy', bodyText: result('aaaaaaaaaaaa', 500, 100) },
      { senderId: 'cat', bodyText: null },
      { senderId: 'cat', bodyText: '그냥 글' },
    ]);
    expect(board.byCid.get('aaaaaaaaaaaa')?.rows).toEqual([
      { userId: 'bob', score: 120 },
      { userId: 'amy', score: 100 },
      { userId: 'cat', score: 80 },
    ]);
    expect(board.records).toEqual([
      { userId: 'bob', wins: 1, losses: 0, ties: 0 },
      { userId: 'amy', wins: 1, losses: 1, ties: 0 },
      { userId: 'cat', wins: 0, losses: 1, ties: 0 },
    ]);
    expect(board.best.run.map((r) => r.userId)).toEqual(['bob', 'amy', 'cat']);
    expect(board.best.ship).toEqual([]);
  });

  it('도전장이 없는 결과는 최고 점수에만 · 전적은 상대를 몰라 세지 않는다', () => {
    const board = buildGameBoard([{ senderId: 'bob', bodyText: result('bbbbbbbbbbbb', 50, 10) }]);
    expect(board.best.run).toEqual([{ userId: 'bob', score: 50 }]);
    expect(board.records).toEqual([]);
  });
});

describe('sound-cue — 언제 어떤 소리', () => {
  it('run: 땅에서 뛰면 뿅 · 점수(거리)는 소리 없음 · 끝나면 끝', () => {
    const s0 = initGame('run', 7);
    const s1 = stepGame(s0, { tap: true, pointerX: null });
    expect(soundCue(s0, s1)).toBe('jump');
    expect(soundCue(s1, stepGame(s1, idle))).toBeNull();
    expect(soundCue({ ...s0, score: 99 }, { ...s0, score: 100 })).toBeNull();
    expect(soundCue(s0, { ...s0, over: true })).toBe('over');
  });

  it('ship: 누를 때마다 퐁 · bug: 쏠 때마다 뿅 · 맞히면 퍽', () => {
    const s0 = initGame('ship', 7);
    const s1 = stepGame(s0, { tap: true, pointerX: null });
    expect(soundCue(s0, s1)).toBe('flap');
    expect(soundCue(s1, stepGame(s1, { tap: true, pointerX: null }))).toBe('flap');
    expect(soundCue(s1, stepGame(s1, idle))).toBeNull();
    const b0 = initGame('bug', 7);
    expect(soundCue(b0, { ...b0, score: 1 })).toBe('pop');
    expect(soundCue(b0, { ...b0, step: BUG.fireEvery })).toBe('shot');
    expect(soundCue(b0, { ...b0, step: BUG.fireEvery + 1 })).toBeNull();
    // 맞힌 걸음에 총알도 나가면 맞힌 소리가 이긴다.
    expect(soundCue(b0, { ...b0, step: BUG.fireEvery, score: 1 })).toBe('pop');
  });
});

describe('오락실 3종 — 규칙', () => {
  const still: GameInput = { tap: false, pointerX: null };

  it('rush: 벌레를 맞히면 점수 · 내버려 두면 끝난다', () => {
    let s = initGame('rush', 21);
    for (let i = 0; i < 400 && !s.over && s.score === 0; i += 1) {
      const first = s.kind === 'rush' ? s.bugs[0] : undefined;
      s = stepGame(s, { tap: false, pointerX: first ? first.x + 4 : null });
    }
    expect(s.score).toBeGreaterThan(0);
    expect(run('rush', 21, () => still, 5000).over).toBe(true);
  });

  it('swarm: 곡선으로 들어와 내리꽂고 · 맞으면 목숨이 준다 · 끝난다', () => {
    const s = run('swarm', 8, () => still, 6000);
    expect(s.over).toBe(true);
    expect(s.kind === 'swarm' && s.lives).toBe(0);
  });

  it('tower: 시드와 층 번호가 같으면 같은 층 · 사다리를 오른다 · 가만히 있으면 로봇에 끝난다', () => {
    const a = initGame('tower', 5);
    const b = initGame('tower', 5);
    expect(a.kind === 'tower' && b.kind === 'tower' && a.scene).toEqual(
      b.kind === 'tower' && b.scene,
    );
    let s = initGame('tower', 5);
    if (s.kind !== 'tower') throw new Error('tower');
    const ladder = s.scene.ladders[0]!;
    const startY = s.player.y;
    // 로봇에 맞지 않게 사다리까지 옮겨 놓고 오른다.
    s = { ...s, player: { ...s.player, x: ladder.x - 1 }, hurt: 200 };
    for (let i = 0; i < 40; i += 1) s = stepGame(s, { ...still, pad: { dx: 0, dy: -1 } });
    expect(s.player.y).toBeLessThan(startY - TOWER.floorGap + 1);
    expect(run('tower', 5, () => still, 8000).over).toBe(true);
  });

  it('tower: 별을 다 먹으면 다음 층 · 사운드는 별일 때만 띠링', () => {
    let s = initGame('tower', 5);
    if (s.kind !== 'tower') throw new Error('tower');
    const star = s.stars[0]!;
    s = { ...s, stars: [star], player: { ...s.player, x: star.x, y: star.y }, hurt: 10 };
    const next = stepGame(s, still);
    expect(next.kind === 'tower' && next.level).toBe(2);
    expect(soundCue(s, next)).toBe('clear');
  });

  it('옛 도전장(run · ship · bug)도 그대로 읽힌다', () => {
    expect(
      parseGameBody('[[BINU_GAME]]\nkind=challenge\ngame=run\ncid=abc123\nseed=1\nscore=1'),
    ).toMatchObject({ game: 'run' });
  });

  it('새 게임 도전장도 읽힌다', () => {
    const c = buildGameBody(
      { kind: 'challenge', game: 'tower', cid: 'abc123def456', seed: 1, score: 2 },
      'x',
    );
    expect(parseGameBody(c)).toMatchObject({ game: 'tower', score: 2 });
    expect(GAMES.map((g) => g.kind)).toEqual(['rush', 'swarm', 'tower']);
  });
});

describe('오락실 3종 · 리뷰 반영', () => {
  it('총알과 내리꽂는 적이 한 걸음에 스쳐 지나가도 맞는다', () => {
    const shot = { id: 1, x: 10, y: 90, w: 1, h: 4 };
    const foe = { id: 2, x: 6, y: 95, w: 9, h: 7 };
    expect(resolveShots([shot], [foe]).killed).toEqual([foe]);
  });

  it('총알 아래로 멀리 있는 적은 맞지 않는다', () => {
    const shot = { id: 1, x: 10, y: 50, w: 1, h: 4 };
    const foe = { id: 2, x: 6, y: 95, w: 9, h: 7 };
    expect(resolveShots([shot], [foe]).killed).toEqual([]);
  });

  it('Tower 는 어떤 시드에서도 시작하자마자 목숨을 잃지 않는다', () => {
    for (let seed = 1; seed <= 1000; seed += 1) {
      const s = stepGame(initGame('tower', seed), idle);
      expect(s.kind === 'tower' && s.lives).toBe(TOWER.lives);
    }
  });
});
