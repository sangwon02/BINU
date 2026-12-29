import {
  ALERT_MS,
  HOME_RANGE,
  HOME_X,
  QUIET_MS,
  SAY_TIMEOUT_MS,
  SLEEP_AFTER_MS,
  WAKE_MS,
  WALK_EVERY_MS,
  closeCompanion,
  companionPose,
  foldCompanion,
  initialCompanion,
  openCompanion,
  signalCompanion,
  stepCompanion,
  suggestCompanion,
  type CompanionState,
} from '@/features/assistant/companion/companion-model';
import { josa, sayText, timeText } from '@/features/assistant/companion/lime-copy';
import { placeSay } from '@/features/assistant/companion/lime-say';
import type { Suggestion } from '@/features/assistant/suggestion';
import { useLanguageStore } from '@/features/i18n/language-store';

/** 라임이 상태 — 개입할 때 자리를 옮기지 않는다, 사람이 있으면 걷거나 졸지 않는다. */

const T = 1_000_000;

/** t 까지 100ms 씩 굴린다. */
function run(s: CompanionState, from: number, to: number, rand = () => 1): CompanionState {
  let cur = s;
  for (let now = from; now <= to; now += 100) cur = stepCompanion(cur, now, rand);
  return cur;
}

describe('평소', () => {
  it('30초에 한 번 사람이 없으면 몇 걸음(2초 안) 걷고 멈춘다', () => {
    let s = initialCompanion(T);
    s = run(s, T, T + WALK_EVERY_MS - 100);
    expect(s.mode).toBe('idle');
    s = stepCompanion(s, T + WALK_EVERY_MS, () => 1);
    expect(s.mode).toBe('walk');
    expect(s.walk!.duration).toBeLessThanOrEqual(2_000);
    expect(s.walk!.to).toBeLessThanOrEqual(HOME_X + HOME_RANGE);
    s = run(s, T + WALK_EVERY_MS, T + WALK_EVERY_MS + 2_100);
    expect(s.mode).toBe('idle');
    expect(s.x).toBeGreaterThan(HOME_X);
  });

  it('사람 신호가 오면 걷던 자리에서 멈추고, 조용해질 때까지 다시 걷지 않는다', () => {
    let s = stepCompanion(initialCompanion(T), T + WALK_EVERY_MS, () => 1);
    const mid = companionPose(s, T + WALK_EVERY_MS + 500).x;
    s = signalCompanion(s, T + WALK_EVERY_MS + 500);
    expect(s.mode).toBe('idle');
    expect(s.x).toBeCloseTo(mid);
    s = run(s, T + WALK_EVERY_MS + 600, T + WALK_EVERY_MS + 500 + QUIET_MS);
    expect(s.mode).toBe('idle');
  });

  it('60초 동안 아무 일이 없으면 졸고, 사람이 오면 깬다', () => {
    let s = initialCompanion(T);
    // 걷기는 빼고 본다(목표가 지금 자리).
    s = run(s, T, T + SLEEP_AFTER_MS, () => 0);
    expect(s.mode).toBe('sleep');
    expect(companionPose(s, T + SLEEP_AFTER_MS + 500).frame).toMatch(/^sleep_/);
    s = signalCompanion(s, T + SLEEP_AFTER_MS + 1_000);
    expect(s.mode).toBe('wake');
    s = run(s, T + SLEEP_AFTER_MS + 1_000, T + SLEEP_AFTER_MS + 1_000 + WAKE_MS);
    expect(s.mode).toBe('idle');
  });
});

describe('평소 — 걷기가 졸기 시계를 다시 재지 않는다', () => {
  it('사람이 없으면 몇 번 걸어도 60초 뒤엔 존다', () => {
    let s = initialCompanion(T);
    let slept = false;
    for (let now = T; now <= T + 2 * 60_000; now += 80) {
      s = stepCompanion(s, now, () => 1);
      if (s.mode === 'sleep') slept = true;
    }
    expect(slept).toBe(true);
  });
});

describe('개입', () => {
  it('걷던 중이면 그 자리에 멈춰 “!” → 말 → 6초 뒤 접힘, 자리는 그대로', () => {
    let s = stepCompanion(initialCompanion(T), T + WALK_EVERY_MS, () => 1);
    const at = T + WALK_EVERY_MS + 700;
    const x = companionPose(s, at).x;
    s = suggestCompanion(s, at, 'sug1');
    expect(s.phase).toBe('alert');
    expect(s.walk).toBeNull();
    expect(s.x).toBeCloseTo(x);
    const alertPose = companionPose(s, at + 150);
    expect(alertPose.bang).toEqual({ lift: expect.any(Number), mini: false });
    expect(alertPose.bang!.lift).toBeGreaterThan(0);
    expect(alertPose.glow).toBe(true);

    s = run(s, at, at + ALERT_MS);
    expect(s.phase).toBe('say');
    expect(companionPose(s, at + ALERT_MS).bubble).toBe('say');
    expect(s.x).toBeCloseTo(x);

    s = run(s, at + ALERT_MS, at + ALERT_MS + SAY_TIMEOUT_MS + 100);
    expect(s.phase).toBe('pending');
    expect(companionPose(s, at + ALERT_MS + SAY_TIMEOUT_MS + 200).bang).toEqual({
      lift: 0,
      mini: true,
    });
    expect(s.x).toBeCloseTo(x);
  });

  it('자고 있었으면 깨고 나서 “!” — 깨는 시간만큼 늦게 센다', () => {
    let s = run(initialCompanion(T), T, T + SLEEP_AFTER_MS, () => 0);
    const at = T + SLEEP_AFTER_MS + 100;
    s = suggestCompanion(s, at, 'sug1');
    expect(s.mode).toBe('wake');
    expect(companionPose(s, at + 100).bang).toBeNull();
    s = run(s, at, at + WAKE_MS + ALERT_MS - 200);
    expect(s.phase).toBe('alert');
    s = run(s, at + WAKE_MS + ALERT_MS - 100, at + WAKE_MS + ALERT_MS + 100);
    expect(s.phase).toBe('say');
  });

  it('한 번에 하나 — 말하는 중에 온 제안은 무시(호출부가 나중에 넘긴다), 접힌 뒤에는 새 제안으로', () => {
    let s = suggestCompanion(initialCompanion(T), T, 'a');
    expect(suggestCompanion(s, T + 10, 'b')).toBe(s);
    s = foldCompanion(s, T + 20);
    expect(s.phase).toBe('pending');
    expect(suggestCompanion(s, T + 30, 'b').suggestionId).toBe('b');
  });

  it('말풍선 · 접힌 “!” 를 누르면 카드, 닫으면 평소로(바로 걷지 않는다)', () => {
    let s = suggestCompanion(initialCompanion(T), T, 'a');
    s = openCompanion(s, T + 500);
    expect(s.phase).toBe('present');
    expect(companionPose(s, T + 600)).toMatchObject({ bubble: 'card', glow: true, bang: null });
    s = closeCompanion(s, T + 1_000);
    expect(s).toMatchObject({
      phase: 'home',
      suggestionId: null,
      nextWalkAt: T + 1_000 + WALK_EVERY_MS,
    });
    expect(openCompanion(s, T + 1_100)).toBe(s);
  });

  it('사람 신호는 개입을 멈추지 않는다', () => {
    let s = suggestCompanion(initialCompanion(T), T, 'a');
    s = signalCompanion(s, T + 100);
    expect(s.phase).toBe('alert');
  });

  it('동작 줄이기 — 걷기 · 졸기 · 통통 없이 바로 말한다', () => {
    let s = initialCompanion(T, true);
    s = run(s, T, T + SLEEP_AFTER_MS + WALK_EVERY_MS);
    expect(s.mode).toBe('idle');
    s = suggestCompanion(s, T + 100_000, 'a');
    expect(s.phase).toBe('say');
    expect(companionPose(s, T + 100_100).frame).toBe('idle_r_0');
  });
});

describe('말풍선 자리', () => {
  it('라임이 x 를 가리키되 무대 안에 둔다', () => {
    expect(placeSay(30, 390, 240)).toEqual({ left: 12, tailX: 18 });
    expect(placeSay(150, 390, 240)).toEqual({ left: 124, tailX: 26 });
    const right = placeSay(380, 390, 240);
    expect(right.left).toBe(138);
    expect(right.tailX).toBe(226);
  });
});

describe('라임이 말', () => {
  beforeEach(() => useLanguageStore.setState({ language: 'ko' }));
  afterEach(() => useLanguageStore.setState({ language: 'en' }));

  const base: Suggestion = {
    id: 's',
    roomId: 'g_capdigo',
    messageId: 'd',
    kind: 'calendar',
    status: 'pending',
    planKey: 'g_capdigo:1',
    createdAt: 0,
    startAt: new Date(2026, 11, 5, 18, 0).getTime(),
    endAt: new Date(2026, 11, 5, 19, 0).getTime(),
    place: '을지로 3가',
    missing: [],
  };

  it('조사는 받침으로', () => {
    expect(josa('엄마', '이랑/랑')).toBe('엄마랑');
    expect(josa('지훈', '이랑/랑')).toBe('지훈이랑');
    expect(josa('6시', '으로/로')).toBe('6시로');
    expect(josa('30분', '으로/로')).toBe('30분으로');
    expect(josa('서울', '으로/로')).toBe('서울로');
    expect(josa('모임', '이/가')).toBe('모임이');
  });

  it('때를 말로', () => {
    expect(timeText(new Date(2026, 11, 5, 18, 0).getTime())).toBe('저녁 6시');
    expect(timeText(new Date(2026, 11, 5, 14, 30).getTime())).toBe('오후 2시 30분');
    expect(timeText(new Date(2026, 11, 5, 9, 0).getTime())).toBe('오전 9시');
  });

  it('종류마다 한 줄', () => {
    expect(sayText(base, null)).toBe(
      '약속 잡혔네요! 12월 5일 (토) 저녁 6시, 캘린더에 넣어 둘까요?',
    );
    expect(
      sayText(
        {
          ...base,
          kind: 'conflict',
          conflicts: [{ id: 'e', title: '캡디고 동창 모임', startAt: 0, endAt: 0 }],
        },
        '엄마',
      ),
    ).toBe('앗, 그 시간엔 ‘캡디고 동창 모임’이 있어요! 엄마랑 약속도 넣어 둘까요?');
    expect(sayText({ ...base, kind: 'duplicate' }, null)).toBe(
      '12월 5일 (토) 저녁 6시 약속이 이미 잡혀 있어요!',
    );
    expect(sayText({ ...base, kind: 'travel', destination: '을지로 3가' }, null)).toBe(
      '을지로 3가까지 자율주행 버스로 얼마나 걸리는지 알아볼까요?',
    );
    // 출발지를 밝힌 이동 질문(규칙 0.3.5)은 두 곳을 다 말한다
    expect(
      sayText({ ...base, kind: 'travel', destination: '국민대', origin: '항공대' }, null),
    ).toBe('항공대에서 국민대까지 자율주행 버스로 얼마나 걸리는지 알아볼까요?');
    expect(sayText({ ...base, startAt: null, missing: ['time'] }, null)).toBe(
      '약속 잡혔네요! 캘린더에 넣어 둘까요?',
    );
  });
});
