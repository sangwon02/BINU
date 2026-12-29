import { ARCADE_PAINTS, toArcadePaint } from '@/features/games/arcade-paint';
import { SPRITE } from '@/features/games/components/sprites';
import { initGame, RUN, stepGame } from '@/features/games/engines';
import { createGameSounds, type GameSoundId } from '@/features/games/game-sound';
import { renderFrame } from '@/features/games/render-frame';

describe('render-frame — 걸음 사이를 메운다', () => {
  it('플레이어는 직전 걸음과 지금 걸음 사이 · 장애물은 한 걸음 움직임만큼 되돌린다', () => {
    let prev = initGame('run', 3);
    for (let i = 0; i < 120 && prev.kind === 'run' && prev.pillars.length === 0; i += 1) {
      prev = stepGame(prev, { tap: false, pointerX: null });
    }
    const cur = stepGame(prev, { tap: true, pointerX: null });
    if (cur.kind !== 'run') throw new Error('run');
    const half = renderFrame(prev, cur, 0.5);
    expect(half.py).toBeCloseTo((prev.player.y + cur.player.y) / 2);
    expect(half.boxes[0]).toBeCloseTo(cur.pillars[0]!.x + cur.speed * 0.5);
    const now = renderFrame(prev, cur, 1);
    expect(now.py).toBe(cur.player.y);
    expect(now.boxes[0]).toBe(cur.pillars[0]!.x);
    expect(now.boxes).toHaveLength(cur.pillars.length * 4);
    expect(cur.player.y).toBeLessThan(RUN.ground);
  });

  it('끝난 판은 마지막 장면 그대로', () => {
    const s = { ...initGame('ship', 1), over: true };
    expect(renderFrame(s, s, 0)).toEqual(renderFrame(s, s, 1));
  });
});

describe('game-sound — 열 때 만들고 닫을 때 놓는다', () => {
  function fakeAudio() {
    const players: { id: number; play: jest.Mock; seekTo: jest.Mock; release: jest.Mock }[] = [];
    const setAudioModeAsync = jest.fn(async () => undefined);
    const audio = {
      setAudioModeAsync,
      createAudioPlayer: (source: number) => {
        const p = {
          id: source,
          volume: 1,
          isLoaded: true,
          currentTime: 0,
          seekTo: jest.fn(async () => undefined),
          play: jest.fn(),
          addListener: () => ({ remove: () => undefined }),
          remove: jest.fn(),
          release: jest.fn(),
        };
        players.push(p);
        return p;
      },
    };
    return { audio, players, setAudioModeAsync };
  }

  it('세션은 한 번 · 소리마다 플레이어 하나를 다시 쓴다 · 닫으면 전부 푼다', () => {
    const { audio, players, setAudioModeAsync } = fakeAudio();
    const ids: GameSoundId[] = [];
    const sounds = createGameSounds({
      loadAudio: () => audio,
      source: (id) => {
        ids.push(id);
        return ids.length;
      },
    });
    sounds.play('shot'); // 열기 전 — 아무것도 안 한다.
    sounds.open();
    sounds.open();
    expect(setAudioModeAsync).toHaveBeenCalledTimes(1);
    const count = players.length;
    sounds.play('shot');
    sounds.play('shot');
    expect(players.length).toBe(count);
    const shot = players[ids.indexOf('shot')]!;
    expect(shot.play).toHaveBeenCalledTimes(2);
    sounds.close();
    expect(players.every((p) => p.release.mock.calls.length === 1)).toBe(true);
    sounds.play('shot');
    expect(shot.play).toHaveBeenCalledTimes(2);
  });

  it('오디오 모듈이 없으면 조용히 지나간다', () => {
    const sounds = createGameSounds({
      loadAudio: () => {
        throw new Error('no native module');
      },
      source: () => 1,
    });
    expect(() => {
      sounds.open();
      sounds.play('jump');
      sounds.close();
    }).not.toThrow();
  });
});

describe('arcade-paint — 색마다 경로 하나', () => {
  it('적이 아무리 많아도 층 수는 그대로고 모두 경로에 담긴다', () => {
    let s = initGame('rush', 3);
    for (let i = 0; i < 700 && !s.over; i += 1) s = stepGame(s, { tap: false, pointerX: null });
    if (s.kind !== 'rush') throw new Error('rush');
    const out = toArcadePaint('rush', renderFrame(s, s, 1));
    expect(out.paths).toHaveLength(ARCADE_PAINTS.rush.length);
    const first = out.paths[2] ?? '';
    const bugs = s.bugs.filter((b) => b.row === 2).length;
    expect(bugs).toBeGreaterThan(0);
    // 외계인 한 마리가 여러 칸 묶음이라, 경로의 묶음 수는 마리 수의 배수다.
    expect((first.match(/M/g) ?? []).length % bugs).toBe(0);
  });

  it('미리 만든 상대 경로가 그림의 칸을 빠짐없이 같은 자리에 칠한다', () => {
    const r1 = (v: number) => Math.round(v * 10) / 10;
    /** 이 경로는 칸 묶음 `h n v1 h -n z` 만 칠한다 — 묶음마다 시작 자리와 길이로 칸을 편다. */
    function cells(d: string): string[] {
      const out: string[] = [];
      let x = 0;
      let y = 0;
      for (const [, op, args] of d.matchAll(/([Mm])([^Mm]*)/g)) {
        const [head = '', ...rest] = (args ?? '').split('h');
        const [a, b] = head.trim().split(/\s+/).map(Number);
        x = op === 'M' ? a! : x + a!;
        y = op === 'M' ? b! : y + b!;
        const n = Number(rest[0]?.split('v')[0]);
        for (let i = 0; i < n; i += 1) out.push(`${r1(x + i)},${r1(y)}`);
      }
      return out.sort();
    }
    const base = renderFrame(initGame('swarm', 1), initGame('swarm', 1), 1);
    for (const pose of [0, 1] as const) {
      const frame = { ...base, foes: [10.3, 20.6, 11, 6], foes1: [], foes2: [], pose };
      const d = toArcadePaint('swarm', frame).paths[0] ?? '';
      const want: string[] = [];
      SPRITE.raiderA[pose].forEach((row, ry) => {
        for (let rx = 0; rx < row.length; rx += 1) {
          if (row[rx] === '#') want.push(`${r1(10.3 + rx)},${r1(20.6 + ry)}`);
        }
      });
      expect(ARCADE_PAINTS.swarm[0]!.list).toBe('foes');
      expect(cells(d)).toEqual(want.sort());
      // 물체 하나에 절대 자리는 한 번뿐이다.
      expect(d.match(/M/g)).toHaveLength(1);
    }
  });

  it('스레드를 건너는 값은 경로뿐이다', () => {
    const s = initGame('swarm', 3);
    const out = toArcadePaint('swarm', renderFrame(s, s, 1));
    expect(out.foes).toEqual([]);
    expect(out.shots).toEqual([]);
  });
});
