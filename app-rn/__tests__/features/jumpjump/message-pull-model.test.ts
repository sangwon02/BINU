import { MASTICON_FRAMES } from '@/features/jumpjump/masticon-frames';
import {
  AT_BOTTOM_DP,
  COOLDOWN_MS,
  IDLE_AFTER_PULL_MS,
  PULL_MS,
  PullDirector,
  SETTLE_MS,
  pullKeyframes,
  pullPoseAt,
  pullTotalMs,
} from '@/features/jumpjump/message-pull-model';

/** 방에 들어와 목록이 채워지고 자리 잡은 뒤의 감독. */
function settled(ids: string[] = ['m2', 'm1']) {
  const d = new PullDirector();
  d.commit(ids, 0);
  return d;
}

const AFTER = SETTLE_MS + 1;

describe('PullDirector — 끌지 말지', () => {
  it('맨 아래에 딱 하나 새로 붙은 메시지가 후보다', () => {
    const d = settled();
    expect(d.candidate(['m3', 'm2', 'm1'])).toBe('m3');
  });

  it('한꺼번에 여러 개 붙으면(밀린 메시지) 후보가 없다', () => {
    const d = settled();
    expect(d.candidate(['m4', 'm3', 'm2', 'm1'])).toBeNull();
  });

  it('개수가 그대로면(보내는 중 → 보냄 으로 id 가 바뀐 것) 후보가 없다', () => {
    const d = settled(['local-1', 'm1']);
    expect(d.candidate(['srv-1', 'm1'])).toBeNull();
  });

  it('위에 옛 메시지가 더 붙어도(위로 스크롤해 더 불러옴) 후보가 아니다', () => {
    const d = settled();
    expect(d.candidate(['m2', 'm1', 'm0'])).toBeNull();
  });

  it('방에 들어와 목록이 채워지는 동안은 끌지 않는다', () => {
    const d = new PullDirector();
    d.commit(['m1'], 0);
    expect(d.claim(SETTLE_MS - 1)).toBe(false);
    expect(d.claim(SETTLE_MS)).toBe(true);
  });

  it('빈 방은 첫 메시지가 붙은 뒤부터 잰다', () => {
    const d = new PullDirector();
    d.commit([], 0);
    expect(d.claim(AFTER)).toBe(false);
  });

  it('연달아 오면 첫 메시지만 끈다 — 직전 끌기에서 3초 안이면 바로 놓는다', () => {
    const d = settled();
    expect(d.claim(AFTER)).toBe(true);
    expect(d.claim(AFTER + COOLDOWN_MS - 1)).toBe(false);
    expect(d.claim(AFTER + COOLDOWN_MS)).toBe(true);
  });

  it('위로 스크롤해 옛 메시지를 보는 중이면 끌지 않는다', () => {
    const d = settled();
    d.setAtBottom(AT_BOTTOM_DP + 1);
    expect(d.claim(AFTER)).toBe(false);
    d.setAtBottom(0);
    expect(d.claim(AFTER)).toBe(true);
  });

  it('끄는 마스티콘이 나와 있는 동안과 들어간 뒤 4초는 바쁨 — 점프점프가 나오지 않는다', () => {
    const d = settled();
    expect(d.isBusy(AFTER)).toBe(false);
    d.begin();
    expect(d.isBusy(AFTER + 60_000)).toBe(true);
    d.end(AFTER + 1000);
    expect(d.isBusy(AFTER + 1000 + IDLE_AFTER_PULL_MS - 1)).toBe(true);
    expect(d.isBusy(AFTER + 1000 + IDLE_AFTER_PULL_MS)).toBe(false);
  });

  it('꺼져 있으면(검색 중 · 동작 줄이기) 끌지 않는다', () => {
    const d = settled();
    d.setEnabled(false);
    expect(d.claim(AFTER)).toBe(false);
  });
});

describe('pullPoseAt — 끌고 와서 쏙', () => {
  it('끄는 동안은 가는 쪽을 보고 종종걸음 — 앞으로 기울었다가 멈출수록 선다', () => {
    const early = pullPoseAt(10, true);
    expect(early.frame.startsWith('idle_l')).toBe(true);
    expect(early.tilt).toBeLessThan(-8);
    expect(Math.abs(pullPoseAt(PULL_MS - 10, true).tilt)).toBeLessThan(1);
    const steps = new Set([0, 90, 170].map((t) => pullPoseAt(t, true).frame));
    expect(steps.size).toBe(2);
  });

  it('상대 메시지는 거울 — 오른쪽을 보고 오른쪽으로 기운다', () => {
    const p = pullPoseAt(10, false);
    expect(p.frame.startsWith('idle_r')).toBe(true);
    expect(p.tilt).toBeGreaterThan(8);
  });

  it('닿으면 끼익 납작 → 끌고 온 말풍선을 돌아본다', () => {
    expect(pullPoseAt(PULL_MS + 10, true).sy).toBeLessThan(1);
    expect(pullPoseAt(PULL_MS + 150, true).frame.startsWith('idle_r')).toBe(true);
  });

  it('내 것은 왼쪽 보는 가라앉기, 상대 것은 오른쪽 보는 가라앉기로 들어가 끝난다', () => {
    const mid = pullTotalMs() - 200;
    expect(pullPoseAt(mid, true).frame.startsWith('sink_l_')).toBe(true);
    expect(pullPoseAt(mid, false).frame).toMatch(/^sink_\d+$/);
    const end = pullPoseAt(pullTotalMs(), true);
    expect(end.done).toBe(true);
    expect(MASTICON_FRAMES[end.frame]).toBe('');
  });

  it('말풍선은 0.5초에 제자리, 마스티콘은 닿고 0.7초 안에 사라진다', () => {
    expect(PULL_MS).toBeLessThanOrEqual(500);
    expect(pullTotalMs() - PULL_MS).toBeLessThanOrEqual(700);
  });

  it('쓰는 프레임은 모두 생성된 프레임에 있다', () => {
    for (let t = 0; t <= pullTotalMs(); t += 17) {
      expect(MASTICON_FRAMES).toHaveProperty(pullPoseAt(t, true).frame);
      expect(MASTICON_FRAMES).toHaveProperty(pullPoseAt(t, false).frame);
    }
  });
});

describe('pullKeyframes — 장면 이어 달리기', () => {
  it('장면 길이의 합이 끌기 전체 시간과 같다', () => {
    const total = pullKeyframes(true).reduce((sum, k) => sum + k.ms, 0);
    expect(total).toBe(pullTotalMs());
  });

  it('가라앉기 12장이 순서대로 다 들어 있다 — JS 가 멈춰도 건너뛸 장면이 없다', () => {
    const sink = pullKeyframes(true)
      .map((k) => k.frame)
      .filter((f) => f.startsWith('sink_l_'));
    expect(sink).toEqual(Array.from({ length: 12 }, (_, i) => `sink_l_${i}`));
  });

  it('JS 가 할 일은 장면 수만큼 — 끌기 하나에 30장 이하', () => {
    expect(pullKeyframes(false).length).toBeLessThanOrEqual(30);
  });
});

describe('PullDirector.isBusy — 끌기 뒤 쉬는 시간', () => {
  it('기본은 끌기가 끝난 뒤에도 IDLE_AFTER_PULL_MS 쉬고, 0 을 주면 끄는 동안만 바쁘다', () => {
    const d = settled();
    expect(d.claim(AFTER)).toBe(true);
    d.begin();
    expect(d.isBusy(AFTER + 100, 0)).toBe(true);
    d.end(AFTER + PULL_MS);
    expect(d.isBusy(AFTER + PULL_MS + 1)).toBe(true);
    expect(d.isBusy(AFTER + PULL_MS + 1, 0)).toBe(false);
    expect(d.isBusy(AFTER + PULL_MS + IDLE_AFTER_PULL_MS)).toBe(false);
  });
});
