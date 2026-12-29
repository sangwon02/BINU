import { createHash } from 'crypto';

import { DEFAULT_CAT } from '../../cat/cat-sprite';
import {
  CHAR,
  INK,
  SCENES,
  catGait,
  sceneFrame,
  type ChibiLook,
  type ColorRun,
  type SceneId,
} from '../scene-frame';

import golden from './motion-golden.json';

// 원본 JS를 vm과 기록용 캔버스로 실행한 값이라 포팅 코드로 다시 만들지 않는다.
describe('motion mock parity', () => {
  it.each(golden.cases)('$scene swap=$swap', ({ scene, swap, times, hashes }) => {
    const look = swap ? { a: CHAR.b, b: CHAR.a } : CHAR;
    times.forEach((t, i) => {
      const frame = sceneFrame(scene as SceneId, t, look);
      expect(createHash('sha256').update(JSON.stringify(frame)).digest('hex')).toBe(hashes[i]);
      expect(
        frame.every(({ rects }) =>
          rects.every(
            ([x, y, w, h]) => x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= 390 && y + h <= 844,
          ),
        ),
      ).toBe(true);
    });
  });

  it('builds varied cheer frames within the 15 fps CPU budget', () => {
    const count = 180;
    const start = performance.now();
    for (let i = 0; i < count; i++) sceneFrame('cheer', (i % 48) / 15);
    expect((performance.now() - start) / count).toBeLessThan(1000 / 15);
  });

  it('keeps scene timing, reserved space and reduced motion stills', () => {
    expect(
      Object.fromEntries(
        Object.entries(SCENES).map(([id, { T, space, still }]) => [id, { T, space, still }]),
      ),
    ).toEqual({
      wave: { T: 3, space: 130, still: 1.5 },
      think: { T: 3, space: 120, still: 1.5 },
      callOut: { T: 3, space: 130, still: 1.2 },
      callIn: { T: 3, space: 110, still: 0.75 },
      cheer: { T: 3.2, space: 165, still: 1.6 },
      pat: { T: 3.2, space: 115, still: 1.6 },
      // 감사(2026-11-10) — 인사와 같은 몸짓 · 같은 시간.
      thanks: { T: 3, space: 130, still: 1.5 },
      // 잘자 · 뭐해? (2026-11-13)
      sleep: { T: 3, space: 130, still: 1.2 },
      what: { T: 3, space: 120, still: 1 },
      love: { T: 3, space: 130, still: 1.4 },
      fight: { T: 3, space: 140, still: 1.2 },
      miss: { T: 3.2, space: 130, still: 2.2 },
      food: { T: 3, space: 130, still: 1.6 },
      bday: { T: 3.2, space: 150, still: 1.2 },
      laugh: { T: 2.6, space: 120, still: 1 },
      ok: { T: 2.4, space: 120, still: 1 },
    });
  });
});

it('감사 장면은 인사와 같은 몸짓에 말풍선 글자만 다르다', () => {
  const thanks = sceneFrame('thanks', 1.2);
  const wave = sceneFrame('wave', 1.2);
  expect(thanks.length).toBeGreaterThan(0);
  expect(JSON.stringify(thanks)).not.toBe(JSON.stringify(wave));
  // 말풍선이 없는 순간(들어오는 중)은 같은 그림이다.
  expect(JSON.stringify(sceneFrame('thanks', 0.3))).toBe(JSON.stringify(sceneFrame('wave', 0.3)));
});

// 2026-11-13 — 새 장면도 화면 안에서만 그리고, 장면마다 실제로 그림이 바뀐다.
it.each(['sleep', 'what', 'love', 'fight', 'miss', 'food', 'bday', 'laugh', 'ok'] as const)(
  '%s 장면은 화면 안에 그리고 시간에 따라 바뀐다',
  (scene) => {
    const seen = new Set<string>();
    for (let i = 0; i <= 45; i++) {
      const t = (i / 45) * SCENES[scene].T;
      const frame = sceneFrame(scene, t);
      expect(
        frame.every(({ rects }) =>
          rects.every(
            ([x, y, w, h]) => x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= 390 && y + h <= 844,
          ),
        ),
      ).toBe(true);
      seen.add(JSON.stringify(frame));
    }
    expect(seen.size).toBeGreaterThan(10);
    // 멈춘 그림(동작 줄이기)에도 무언가 그려진다.
    expect(sceneFrame(scene, SCENES[scene].still).length).toBeGreaterThan(0);
  },
);

// 고양이 (2026-11-15) — 손으로 찍은 고양이 프레임으로 같은 장면을 연기한다.
describe('고양이 장면', () => {
  const CAT = { ...CHAR.a, cat: DEFAULT_CAT };
  const TUX = { ...CHAR.b, cat: { fur: 3, pattern: 'tuxedo', iris: 1 } as const };
  const inside = (frame: ColorRun[]) =>
    frame.every(({ rects }) =>
      rects.every(
        ([x, y, w, h]) => x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= 390 && y + h <= 844,
      ),
    );

  it.each(['wave', 'sleep', 'love'] as const)('%s — 사람과 다른 그림을 그린다', (scene) => {
    for (const t of [0.3, 1, 1.8, 2.4]) {
      const cats = sceneFrame(scene, t, { a: CAT, b: TUX });
      expect(JSON.stringify(cats)).not.toBe(JSON.stringify(sceneFrame(scene, t)));
      expect(inside(cats)).toBe(true);
    }
  });

  it.each(Object.keys(SCENES) as SceneId[])(
    '%s — 사람 · 고양이를 섞어도 화면 안에 그리고 시간에 따라 바뀐다',
    (scene) => {
      for (const look of [
        { a: CAT, b: TUX },
        { a: CAT, b: CHAR.b },
        { a: CHAR.a, b: TUX },
      ]) {
        const seen = new Set<string>();
        for (let i = 0; i <= 30; i++) {
          const frame = sceneFrame(scene, (i / 30) * SCENES[scene].T, look);
          expect(inside(frame)).toBe(true);
          seen.add(JSON.stringify(frame));
        }
        expect(seen.size).toBeGreaterThan(8);
      }
    },
  );

  it('인사 말풍선 — 고양이는 NYA!, 사람은 그대로 HI!', () => {
    // 말풍선 몸통(높이 20)의 폭 = 글자 폭 + 14 → HI! 48, NYA! 60
    const widths = (a: ChibiLook = CAT) =>
      sceneFrame('wave', 1.2, { a, b: CHAR.b })
        .filter(({ color }) => color === '#ffffff')
        .flatMap(({ rects }) => rects.filter(([, , , h]) => h === 20).map(([, , w]) => w))
        .sort((p, q) => p - q);
    expect(widths()).toEqual([48, 60]);
    expect(widths(CHAR.a)).toEqual([48, 48]);
  });

  it('오른쪽(b) 고양이는 왼쪽 고양이를 좌우로 뒤집은 모습이다', () => {
    // 0.85초: 둘 다 같은 앞발 프레임 · 같은 꼬리이고, 두 자리가 화면 가운데를 두고 마주 본다.
    // 뒤집지 않았다면 둘 다 꼬리가 왼쪽이라 전체 실루엣이 좌우 대칭이 아니다.
    const cells = new Set<string>();
    let lo = Infinity,
      hi = -Infinity;
    for (const { color, rects } of sceneFrame('wave', 0.85, { a: CAT, b: CAT })) {
      if (color === '#ffffff' || color === INK) continue; // 말풍선
      for (const [x, y, w, h] of rects)
        for (let i = x; i < x + w; i += 2)
          for (let j = y; j < y + h; j += 2) {
            cells.add(`${i},${j}`);
            lo = Math.min(lo, i);
            hi = Math.max(hi, i);
          }
    }
    const mirrored = new Set(
      [...cells].map((k) => {
        const [x, y] = k.split(',').map(Number);
        return `${lo + hi - x},${y}`;
      }),
    );
    expect(cells.size).toBeGreaterThan(500);
    expect(mirrored).toEqual(cells);
  });

  it('걸음 — 뛰는 다리일 때만, 빠르면 달리기 두 장(사람 박자), 느리면 간 거리로 걷기 네 장', () => {
    expect(catGait('stand', 384, 0)).toBeNull();
    expect(catGait('w1', 0, 0)).toBeNull();
    expect(catGait('w1', 384, 0)).toBe('run_A');
    expect(catGait('w2', -384, 0)).toBe('run_B');
    expect([0, 10, 20, 30, 40].map((x) => catGait('w1', 100, x))).toEqual([
      'walk_1',
      'walk_2',
      'walk_3',
      'walk_4',
      'walk_1',
    ]);
    // 왼쪽으로 가도 같은 순서 (뒤집힌 고양이가 뒷걸음치지 않게)
    expect([0, -10, -20, -30].map((x) => catGait('w2', -100, x))).toEqual([
      'walk_1',
      'walk_2',
      'walk_3',
      'walk_4',
    ]);
  });

  it('builds cat cheer frames within the 15 fps CPU budget', () => {
    const count = 180;
    const start = performance.now();
    for (let i = 0; i < count; i++) sceneFrame('cheer', (i % 48) / 15, { a: CAT, b: TUX });
    expect((performance.now() - start) / count).toBeLessThan(1000 / 15);
  });
});
