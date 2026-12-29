/**
 * 라임이 보안 알림 상태 — 그 자리에 멈춰 “!” · 한 번 점프 · 라임이 옆 한 줄 말풍선 · 4초 뒤 작은 “!”. 제안과 한 번에
 * 하나만 말하고, 제안을 답하거나 거두지 않는다. 자리 계산은 라임이 줄(목록 아래 여백) 안이다.
 */
import { BANG_SIZE, MINI_BANG_SIZE } from '@/features/assistant/companion/bang-mark';
import {
  ALERT_MS,
  HOME_X,
  LIST_BOTTOM_SLOP,
  LIST_HOLD_MS,
  POLICY_FOLD_MS,
  POLICY_HOP_MS,
  POLICY_SAY_AT_MS,
  POLICY_SAY_MS,
  POLICY_SCROLL_MS,
  POLICY_SQUASH_MS,
  SAY_TIMEOUT_MS,
  SLEEP_AFTER_MS,
  WALK_EVERY_MS,
  closeCompanion,
  companionPose,
  initialCompanion,
  listScrollCompanion,
  openCompanion,
  policyAlertCompanion,
  policyClearCompanion,
  policyReshowCompanion,
  policyResumeCompanion,
  policyTalking,
  stepCompanion,
  suggestCompanion,
  type CompanionState,
} from '@/features/assistant/companion/companion-model';
import {
  COMPANION_LIST_GAP,
  fitPolicyLine,
  LIME_HEAD,
  LIME_ROW,
  POLICY_HOP,
  POLICY_HOP_DP,
  POLICY_SAY_HEIGHT,
  POLICY_SAY_MAX_SCALE,
  policyPlacement,
  type LimeLine,
} from '@/features/assistant/companion/lime-policy-say';
import { SPRITE_BOX } from '@/features/jumpjump/masticon-sprite';
import { policyLimeLine } from '@/features/policy/check/policy-copy';
import type { PolicyHit } from '@/features/policy/types';

const T = 1_000_000;

function run(s: CompanionState, from: number, to: number, rand = () => 1): CompanionState {
  let cur = s;
  for (let now = from; now <= to; now += 80) cur = stepCompanion(cur, now, rand);
  return cur;
}

describe('보안 알림 — 진동과 같은 순간', () => {
  it('걷던 자리에 멈춰 “!” 하며 한 번 뛰고, 착지하면 말한다 → 4초 뒤 작은 “!”', () => {
    let s = stepCompanion(initialCompanion(T), T + WALK_EVERY_MS, () => 1);
    const at = T + WALK_EVERY_MS + 700;
    const x = companionPose(s, at).x;
    expect(x).toBeGreaterThan(HOME_X);
    s = policyAlertCompanion(s, at, 1, true);
    expect(s.walk).toBeNull();
    expect(s.mode).toBe('idle');
    expect(s.x).toBeCloseTo(x);

    expect(companionPose(s, at).policy).toEqual({ hopAt: at, bang: true, say: null, mini: false });
    expect(companionPose(s, at + POLICY_HOP_MS).policy).toMatchObject({ hopAt: at, bang: true });
    expect(companionPose(s, at + POLICY_HOP_MS + POLICY_SQUASH_MS).policy?.hopAt).toBeNull();
    expect(companionPose(s, at + POLICY_SAY_AT_MS).policy).toEqual({
      hopAt: at,
      bang: false,
      say: { at: at + POLICY_SAY_AT_MS, folding: false },
      mini: false,
    });

    const foldAt = at + POLICY_SAY_AT_MS + POLICY_SAY_MS;
    s = run(s, at, foldAt - 80);
    expect(companionPose(s, foldAt - 1).policy?.say?.folding).toBe(false);
    expect(companionPose(s, foldAt).policy).toMatchObject({
      say: { folding: true },
      mini: false,
    });
    expect(companionPose(s, foldAt + POLICY_FOLD_MS).policy).toEqual({
      hopAt: null,
      bang: false,
      say: null,
      mini: true,
    });
    // 자리는 그대로, 제안 단계도 그대로다.
    s = run(s, foldAt, foldAt + 10_000);
    expect(s.phase).toBe('home');
    expect(companionPose(s, foldAt + 10_000).x).toBeCloseTo(x);
  });

  it('작은 “!” 는 초안을 보낼 때까지 남는다 — 그동안 걷지도 졸지도 않는다', () => {
    let s = policyAlertCompanion(initialCompanion(T), T, 1, true);
    s = run(s, T, T + SLEEP_AFTER_MS + WALK_EVERY_MS * 2);
    expect(s.mode).toBe('idle');
    expect(s.walk).toBeNull();
    expect(companionPose(s, T + SLEEP_AFTER_MS + WALK_EVERY_MS * 2).policy?.mini).toBe(true);

    const cleared = T + 200_000;
    s = policyClearCompanion(s, cleared);
    expect(s.policy).toBeNull();
    expect(companionPose(s, cleared).policy).toBeNull();
    expect(s.nextWalkAt).toBe(cleared + WALK_EVERY_MS);
    // 다시 평소처럼 — 30초 뒤에 걷는다.
    s = run(s, cleared, cleared + WALK_EVERY_MS);
    expect(s.mode).toBe('walk');
  });

  it('자고 있었으면 바로 깨서 뛴다', () => {
    let s = run(initialCompanion(T), T, T + SLEEP_AFTER_MS, () => 0);
    expect(s.mode).toBe('sleep');
    const at = T + SLEEP_AFTER_MS + 100;
    s = policyAlertCompanion(s, at, 1, true);
    expect(s.mode).toBe('idle');
    expect(companionPose(s, at).frame).toMatch(/^idle_/);
    expect(companionPose(s, at).policy?.bang).toBe(true);
  });

  it('같은 번호는 그대로 — 글만 바뀐 것이다', () => {
    const s = policyAlertCompanion(initialCompanion(T), T, 7, true);
    expect(policyAlertCompanion(s, T + 1_000, 7, true)).toBe(s);
    const next = policyAlertCompanion(s, T + 1_000, 8, false);
    expect(next.policy).toMatchObject({ id: 8, hopAt: null, sayAt: T + 1_000 });
  });

  it('조용한 알림(이 방에서 이미 진동한 것)은 뛰지 않고 바로 말한다', () => {
    const s = policyAlertCompanion(initialCompanion(T), T, 1, false);
    expect(companionPose(s, T).policy).toEqual({
      hopAt: null,
      bang: false,
      say: { at: T, folding: false },
      mini: false,
    });
    expect(companionPose(s, T + POLICY_SAY_MS + POLICY_FOLD_MS).policy?.mini).toBe(true);
  });

  it('동작 줄이기 — 뛰지 않고 바로 말하고, 접힐 때 바로 작은 “!”', () => {
    const s = policyAlertCompanion(initialCompanion(T, true), T, 1, true);
    expect(s.policy?.hopAt).toBeNull();
    expect(companionPose(s, T).policy).toEqual({
      hopAt: null,
      bang: false,
      say: { at: T, folding: false },
      mini: false,
    });
    expect(companionPose(s, T + POLICY_SAY_MS).policy).toEqual({
      hopAt: null,
      bang: false,
      say: null,
      mini: true,
    });
  });

  it('말하는 동안만 끌어오기를 쉰다 — 작은 “!” 는 쉬지 않는다', () => {
    const s = policyAlertCompanion(initialCompanion(T), T, 1, true);
    expect(policyTalking(s, T)).toBe(true);
    expect(policyTalking(s, T + POLICY_SAY_AT_MS + 100)).toBe(true);
    expect(policyTalking(s, T + POLICY_SAY_AT_MS + POLICY_SAY_MS)).toBe(false);
    expect(policyTalking(initialCompanion(T), T)).toBe(false);
  });
});

describe('보안 알림 — 다시 보기', () => {
  it('작은 “!” 를 누르면 다시 4초(뛰지 않는다), 떠 있을 때 누르면 시간만 는다', () => {
    let s = policyAlertCompanion(initialCompanion(T), T, 1, true);
    const later = T + POLICY_SAY_AT_MS + POLICY_SAY_MS + 1_000;
    s = run(s, T, later);
    s = policyReshowCompanion(s, later);
    expect(companionPose(s, later).policy).toEqual({
      hopAt: null,
      bang: false,
      say: { at: later, folding: false },
      mini: false,
    });
    expect(companionPose(s, later + POLICY_SAY_MS + POLICY_FOLD_MS).policy?.mini).toBe(true);

    const extend = later + 2_000;
    s = policyReshowCompanion(s, extend);
    expect(s.policy).toMatchObject({ sayAt: later, foldAt: extend + POLICY_SAY_MS });
  });

  it('“!” 를 띄우는 중 · 알림이 없을 때는 그대로', () => {
    const s = policyAlertCompanion(initialCompanion(T), T, 1, true);
    expect(policyReshowCompanion(s, T + 100)).toBe(s);
    const none = initialCompanion(T);
    expect(policyReshowCompanion(none, T)).toBe(none);
  });
});

describe('보안 알림 — 숨었다 다시 나왔을 때(픽셀 움직임 · 검색)', () => {
  it('숨은 동안 말풍선 때가 지나갔으면 지금부터 4초 말한다 — 뛰지 않는다(진동은 이미 지났다)', () => {
    const hidden = T - 500;
    let s = policyAlertCompanion(initialCompanion(T - 1_000), T, 1, true);
    const back = T + 3_000;
    s = policyResumeCompanion(s, back, hidden);
    expect(companionPose(s, back).policy).toEqual({
      hopAt: null,
      bang: false,
      say: { at: back, folding: false },
      mini: false,
    });
    expect(companionPose(s, back + POLICY_SAY_MS - 80).policy?.say?.folding).toBe(false);
    expect(companionPose(s, back + POLICY_SAY_MS + POLICY_FOLD_MS).policy?.mini).toBe(true);
  });

  it('숨기 전에 이미 접힌 말 · 카드 때문에 미룬 말 · 알림이 없을 때는 그대로', () => {
    const folded = policyAlertCompanion(initialCompanion(T), T, 1, true);
    const hidden = T + POLICY_SAY_AT_MS + POLICY_SAY_MS + 500;
    expect(policyResumeCompanion(folded, hidden + 3_000, hidden)).toBe(folded);

    let card = suggestCompanion(initialCompanion(T), T, 'sug');
    card = openCompanion(card, T + 100);
    card = policyAlertCompanion(card, T + 200, 1, true);
    expect(policyResumeCompanion(card, T + 5_000, T + 150)).toBe(card);

    const none = initialCompanion(T);
    expect(policyResumeCompanion(none, T + 5_000, T)).toBe(none);
  });
});

describe('보안 알림 — 제안과 한 번에 하나', () => {
  it('제안이 말하는 중이면 접어 둔다 — 답하지 않고 작은 “!” 로 남긴다', () => {
    let s = suggestCompanion(initialCompanion(T), T, 'sug');
    s = run(s, T, T + ALERT_MS + 80);
    expect(s.phase).toBe('say');
    const at = T + ALERT_MS + 500;
    s = policyAlertCompanion(s, at, 1, true);
    expect(s.phase).toBe('pending');
    expect(s.suggestionId).toBe('sug');
    expect(companionPose(s, at).bang).toEqual({ lift: 0, mini: true });
    expect(companionPose(s, at).policy?.bang).toBe(true);
    expect(companionPose(s, at + POLICY_SAY_AT_MS).policy?.say).not.toBeNull();
  });

  it('제안의 “!” 통통 중이어도 접어 둔다', () => {
    let s = suggestCompanion(initialCompanion(T), T, 'sug');
    s = policyAlertCompanion(s, T + 300, 1, true);
    expect(s.phase).toBe('pending');
    s = run(s, T + 300, T + 300 + ALERT_MS + SAY_TIMEOUT_MS);
    expect(s.phase).toBe('pending');
    expect(s.suggestionId).toBe('sug');
  });

  it('제안 카드가 열려 있으면 뛰지도 말하지도 않고 작은 “!” 만 — 카드를 닫으면 그때 말한다', () => {
    let s = suggestCompanion(initialCompanion(T), T, 'sug');
    s = openCompanion(s, T + 100);
    expect(s.phase).toBe('present');
    s = policyAlertCompanion(s, T + 200, 1, true);
    expect(s.phase).toBe('present');
    expect(s.suggestionId).toBe('sug');
    expect(companionPose(s, T + 200).policy).toEqual({
      hopAt: null,
      bang: false,
      say: null,
      mini: true,
    });
    // 카드가 열린 동안은 다시 보기도 하지 않는다.
    expect(policyReshowCompanion(s, T + 5_000)).toBe(s);
    s = run(s, T + 200, T + 30_000);
    expect(companionPose(s, T + 30_000).policy?.mini).toBe(true);

    const closed = T + 30_100;
    s = closeCompanion(s, closed);
    expect(companionPose(s, closed).policy).toEqual({
      hopAt: null,
      bang: false,
      say: { at: closed, folding: false },
      mini: false,
    });
    expect(companionPose(s, closed + POLICY_SAY_MS + POLICY_FOLD_MS).policy?.mini).toBe(true);
  });

  it('보안 말풍선이 떠 있을 때 제안이 말하기 시작하면 보안 말풍선이 접힌다', () => {
    let s = policyAlertCompanion(initialCompanion(T), T, 1, false);
    s = suggestCompanion(s, T + 500, 'sug');
    expect(s.phase).toBe('alert');
    expect(companionPose(s, T + 600).policy?.say?.folding).toBe(false);
    s = run(s, T + 500, T + 500 + ALERT_MS + 80);
    expect(s.phase).toBe('say');
    const now = T + 500 + ALERT_MS + 80;
    expect(companionPose(s, now).policy?.say?.folding).toBe(true);
    expect(companionPose(s, now + POLICY_FOLD_MS).policy).toMatchObject({ say: null, mini: true });
  });

  it('제안 카드를 펴면 보안 말풍선이 접히고, 닫으면 다시 말하지 않는다(이미 말했다)', () => {
    let s = suggestCompanion(initialCompanion(T), T, 'sug');
    s = run(s, T, T + ALERT_MS + SAY_TIMEOUT_MS + 80);
    expect(s.phase).toBe('pending');
    const at = T + 20_000;
    s = policyAlertCompanion(s, at, 1, false);
    s = openCompanion(s, at + 1_000);
    expect(s.policy?.foldAt).toBe(at + 1_000);
    s = closeCompanion(s, at + 2_000);
    expect(companionPose(s, at + 2_000).policy).toMatchObject({ say: null, mini: true });
  });

  it('보안 알림 동안 온 제안은 그대로 말한다 — 제안 쪽은 바뀌지 않는다(뛰지 않는다)', () => {
    let s = policyAlertCompanion(initialCompanion(T), T, 1, true);
    s = run(s, T, T + 2_000);
    s = suggestCompanion(s, T + 2_000, 'sug');
    expect(s.phase).toBe('alert');
    expect(s.policy?.hopAt).toBe(T);
    expect(companionPose(s, T + 2_100).policy?.hopAt).toBeNull();
  });
});

describe('보안 알림 — 목록을 올려 볼 때(라임이 줄에 대화가 지나간다)', () => {
  const MINI_ONLY = { hopAt: null, bang: false, say: null, mini: true };
  const away = (s: CompanionState, now: number) => listScrollCompanion(s, now, 300);
  const bottom = (s: CompanionState, now: number) => listScrollCompanion(s, now, 0);

  it('맨 아래에서 몇 dp 안은 맨 아래로 친다 — 그보다 올리면 올려 보는 중', () => {
    const s = initialCompanion(T);
    expect(listScrollCompanion(s, T, LIST_BOTTOM_SLOP)).toBe(s);
    expect(listScrollCompanion(s, T, -20).listAway).toBe(false);
    expect(listScrollCompanion(s, T, LIST_BOTTOM_SLOP + 1).listAway).toBe(true);
  });

  it('올려 보는 중에 온 알림은 뛰지도 말하지도 않고 작은 “!” 만 — 말풍선은 맨 아래로 돌아올 때까지 미룬다', () => {
    let s = away(initialCompanion(T), T);
    s = policyAlertCompanion(s, T + 100, 1, true);
    expect(companionPose(s, T + 100).policy).toEqual(MINI_ONLY);
    expect(policyTalking(s, T + 100)).toBe(false);
    s = run(s, T + 100, T + 10_000);
    expect(companionPose(s, T + 10_000).policy).toEqual(MINI_ONLY);
    // 더 올려도 그대로다.
    expect(listScrollCompanion(s, T + 10_000, 900)).toBe(s);
  });

  it('맨 아래로 돌아오면 그때 뛰지 않고 4초 말한다 → 작은 “!”', () => {
    let s = policyAlertCompanion(away(initialCompanion(T), T), T + 100, 1, true);
    const back = T + 5_000;
    s = bottom(s, back);
    expect(companionPose(s, back).policy).toEqual({
      hopAt: null,
      bang: false,
      say: { at: back, folding: false },
      mini: false,
    });
    expect(policyTalking(s, back)).toBe(true);
    s = run(s, back, back + POLICY_SAY_MS - 80);
    expect(companionPose(s, back + POLICY_SAY_MS - 80).policy?.say?.folding).toBe(false);
    expect(companionPose(s, back + POLICY_SAY_MS + POLICY_FOLD_MS).policy).toEqual(MINI_ONLY);
  });

  it('말하던 중에 올리면 바로 접고, 돌아와도 다시 말하지 않는다(이미 말했다)', () => {
    let s = policyAlertCompanion(initialCompanion(T), T, 1, true);
    const up = T + POLICY_SAY_AT_MS + 1_000;
    expect(companionPose(s, up).policy?.say?.folding).toBe(false);
    s = away(s, up);
    expect(companionPose(s, up).policy?.say?.folding).toBe(true);
    expect(companionPose(s, up + POLICY_FOLD_MS).policy).toEqual(MINI_ONLY);
    s = bottom(s, up + 2_000);
    expect(companionPose(s, up + 2_000).policy).toEqual(MINI_ONLY);
  });

  it('뛰는 중(말풍선 전)에 올리면 말풍선을 미뤘다가 돌아오면 말한다', () => {
    let s = policyAlertCompanion(initialCompanion(T), T, 1, true);
    s = away(s, T + 200);
    expect(companionPose(s, T + POLICY_SAY_AT_MS + 100).policy).toMatchObject({
      bang: false,
      say: null,
      mini: true,
    });
    const back = T + 3_000;
    s = bottom(s, back);
    expect(companionPose(s, back).policy?.say).toEqual({ at: back, folding: false });
  });

  it('올려 보는 중 작은 “!” 를 누르면 맨 아래로 치고, 내린 뒤(조금 뒤) 말한다 — 그사이 작은 “!” 는 그대로', () => {
    let s = policyAlertCompanion(away(initialCompanion(T), T), T + 100, 1, true);
    const tap = T + 2_000;
    s = policyReshowCompanion(s, tap);
    expect(s.listAway).toBe(false);
    expect(companionPose(s, tap).policy).toEqual(MINI_ONLY);
    expect(policyTalking(s, tap)).toBe(true);
    // 내리는 동안 다시 눌러도 그대로.
    expect(policyReshowCompanion(s, tap + 100)).toBe(s);
    // 내리는 중간 위치는 보지 않는다.
    s = listScrollCompanion(s, tap + 200, 400);
    expect(s.listAway).toBe(false);
    const sayAt = tap + POLICY_SCROLL_MS;
    expect(companionPose(s, sayAt).policy).toEqual({
      hopAt: null,
      bang: false,
      say: { at: sayAt, folding: false },
      mini: false,
    });
    expect(companionPose(s, sayAt + POLICY_SAY_MS + POLICY_FOLD_MS).policy).toEqual(MINI_ONLY);
  });

  it('맨 아래에 닿았다는 위치가 오면(또는 잠깐 뒤) 다시 사람이 올리는 것을 본다', () => {
    const tap = T + 2_000;
    const tapped = policyReshowCompanion(
      policyAlertCompanion(away(initialCompanion(T), T), T + 100, 1, true),
      tap,
    );
    // 맨 아래에 닿았다 — 바로 다음 올림부터 본다.
    let s = bottom(tapped, tap + 300);
    expect(s.listHoldUntil).toBe(0);
    s = away(s, tap + 320);
    expect(s.listAway).toBe(true);
    expect(companionPose(s, tap + POLICY_SCROLL_MS + 100).policy).toEqual(MINI_ONLY);
    // 닿았다는 위치가 오지 않아도 잠깐 뒤에는 본다.
    expect(away(tapped, tap + LIST_HOLD_MS).listAway).toBe(true);
  });

  it('숨었다 다시 나올 때 올려 보는 중이면 말하지 않고 미뤘다가 맨 아래에서 말한다', () => {
    let s = policyAlertCompanion(initialCompanion(T - 1_000), T, 1, true);
    s = away(s, T + 100);
    const back = T + 3_000;
    s = policyResumeCompanion(s, back, T + 50);
    expect(companionPose(s, back).policy).toEqual(MINI_ONLY);
  });

  it('제안 쪽은 바뀌지 않는다 — 올려 보는 중에도 “!” 통통 · 말 · 카드 그대로', () => {
    let s = away(initialCompanion(T), T);
    s = suggestCompanion(s, T + 100, 'sug');
    expect(s.phase).toBe('alert');
    s = run(s, T + 100, T + 100 + ALERT_MS + 80);
    expect(s.phase).toBe('say');
    s = openCompanion(s, T + 2_000);
    expect(s.phase).toBe('present');
    // 카드가 열린 채 맨 아래로 돌아와도 미룬 말은 카드가 닫힌 뒤에.
    s = policyAlertCompanion(s, T + 2_100, 1, true);
    s = bottom(s, T + 2_200);
    expect(companionPose(s, T + 2_200).policy).toEqual(MINI_ONLY);
    s = closeCompanion(s, T + 3_000);
    expect(companionPose(s, T + 3_000).policy?.say).toEqual({ at: T + 3_000, folding: false });
  });
});

describe('보안 알림 자리 — 라임이 줄 안', () => {
  it('줄 높이는 스레드 틈 8 + 라임이 키', () => {
    expect(COMPANION_LIST_GAP).toBe(8);
    expect(LIME_ROW).toBeCloseTo(8 + SPRITE_BOX.height - SPRITE_BOX.pad);
    expect(LIME_HEAD).toBeCloseTo(SPRITE_BOX.height - SPRITE_BOX.pad);
  });

  it('“!” · 점프 · 말풍선 · 작은 “!” 가 줄 위로 넘지 않는다', () => {
    const p = policyPlacement(HOME_X, 390);
    expect(POLICY_HOP).toBeGreaterThan(0);
    expect(POLICY_HOP).toBeLessThanOrEqual(POLICY_HOP_DP);
    expect(p.hop).toBe(POLICY_HOP);
    // 뛰어도 라임이 머리 · “!” 가 줄 안.
    expect(LIME_HEAD + POLICY_HOP).toBeLessThanOrEqual(LIME_ROW + 1e-9);
    expect(p.bangBottom + POLICY_HOP + BANG_SIZE.height).toBeLessThanOrEqual(LIME_ROW + 1e-9);
    expect(p.miniBottom + MINI_BANG_SIZE.height).toBeLessThanOrEqual(LIME_ROW);
    // 말풍선 한 줄(13 · 줄 17 + 위아래 6) = 29.
    expect(POLICY_SAY_HEIGHT).toBe(29);
    expect(p.sayBottom).toBeGreaterThanOrEqual(0);
    expect(p.sayBottom + POLICY_SAY_HEIGHT).toBeLessThanOrEqual(LIME_ROW);
  });

  it('라임이 오른쪽에 두고, 넓이는 무대 오른쪽 12 까지', () => {
    const right = HOME_X + SPRITE_BOX.width / 2;
    const p = policyPlacement(HOME_X, 390);
    expect(p.bangLeft).toBeGreaterThan(right);
    expect(p.sayLeft).toBeGreaterThan(right);
    expect(p.sayMaxWidth).toBeCloseTo(390 - p.sayLeft - 12);
    // 걸어간 자리에서도 라임이를 따라간다.
    const far = policyPlacement(150, 390);
    expect(far.sayLeft - p.sayLeft).toBeCloseTo(120, 0);
    expect(far.sayMaxWidth).toBeCloseTo(390 - far.sayLeft - 12);
  });

  it('큰 글씨여도 말풍선이 줄 위로 넘지 않게 글씨 배율을 줄 높이까지만 따른다', () => {
    const p = policyPlacement(HOME_X, 390);
    expect(POLICY_SAY_MAX_SCALE).toBeGreaterThanOrEqual(1);
    // 위아래 6 + 줄 17 × 배율 — 라임이 줄 안.
    expect(p.sayBottom + 12 + 17 * POLICY_SAY_MAX_SCALE).toBeLessThanOrEqual(LIME_ROW + 1e-9);
  });
});

/** Pretendard 실측 advance(em, fontTools) — 앞말 · 꼬리는 Medium, 이름은 SemiBold. 한글은 둘 다 0.8643. */
const MEDIUM: Readonly<Record<string, number>> = {
  ' ': 0.2441,
  '「': 0.3574,
  '」': 0.3574,
  '·': 0.2637,
};
const SEMIBOLD: Readonly<Record<string, number>> = {
  ' ': 0.2373,
  '「': 0.374,
  '」': 0.374,
  '·': 0.2725,
};

function realWidth(text: string, table: Readonly<Record<string, number>>): number {
  let em = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0) ?? 0;
    if (c >= 0xac00 && c <= 0xd7a3) em += 0.8643;
    else if (ch >= '0' && ch <= '9') em += 0.6455;
    else if (table[ch] !== undefined) em += table[ch];
    else throw new Error(`no width for ${ch}`);
  }
  return em * 13;
}

/** 꼬리까지 다 보이고 이름이 네 글자는 남는가(실측 폭, 글씨 배율 1). */
function tailFits(line: LimeLine, maxWidth: number): boolean {
  const em4 = Array.from(line.em).slice(0, 4).join('');
  return 20 + realWidth(line.lead + line.tail, MEDIUM) + realWidth(em4, SEMIBOLD) <= maxWidth;
}

describe('보안 말풍선 — 라임이가 오른쪽으로 걸어갔을 때 · 좁은 화면', () => {
  const ko = (_en: string, k: string) => k;
  const card = (n: number): PolicyHit => ({
    key: `card:my-0${n}`,
    kind: 'card',
    label: n === 1 ? '단속·감사·점검 일정' : `항목 ${n}`,
    origin: 'my',
  });
  const term: PolicyHit = {
    key: 'term:now',
    kind: 'term',
    label: '바로 경고',
    origin: 'my',
    section: 'now',
  };
  const rrn: PolicyHit = {
    key: 'format:rrn',
    kind: 'format',
    label: '주민등록번호',
    origin: 'base',
  };
  const line = (hits: PolicyHit[]): LimeLine => {
    const l = policyLimeLine(hits, ko);
    if (l === null) throw new Error('line');
    return l;
  };
  const join = (l: LimeLine) => l.lead + l.em + l.tail;

  it('집 자리 · 390 에서는 목업 그대로 다 쓴다', () => {
    const { sayMaxWidth } = policyPlacement(HOME_X, 390);
    for (const hits of [[card(1)], [card(1), card(2), card(3)], [term, card(2)], [rrn, card(2)]]) {
      const l = line(hits);
      expect(fitPolicyLine(l, sayMaxWidth)).toEqual({ lead: l.lead, em: l.em, tail: l.tail });
    }
  });

  it.each([360, 375, 390])('x=150 · 무대 %d — 앞말을 떼고 꼬리는 남긴다', (stage) => {
    const { sayMaxWidth } = policyPlacement(150, stage);
    const fitted = fitPolicyLine(line([card(1), card(2), card(3)]), sayMaxWidth);
    expect(join(fitted)).toBe('「단속·감사·점검 일정」 외 2개에 해당해요');
    expect(tailFits(fitted, sayMaxWidth)).toBe(true);
    const t = fitPolicyLine(line([term, card(2)]), sayMaxWidth);
    expect(join(t)).toBe('용어 외 1개가 들어 있어요');
    expect(tailFits(t, sayMaxWidth)).toBe(true);
  });

  it('더 좁으면 "외 N개" 까지 뗀다 — 그래도 꼬리 말은 남는다', () => {
    const { sayMaxWidth } = policyPlacement(150, 330);
    const fitted = fitPolicyLine(line([card(1), card(2), card(3)]), sayMaxWidth);
    expect(join(fitted)).toBe('「단속·감사·점검 일정」에 해당해요');
    expect(tailFits(fitted, sayMaxWidth)).toBe(true);
  });

  it('고른 줄은 늘 꼬리까지 들어간다(어림이 실측보다 넉넉하다) — 어느 줄도 맞지 않을 때만 가장 짧은 줄', () => {
    for (const stage of [320, 360, 375, 390, 411]) {
      for (const x of [HOME_X, 60, 90, 120, 150]) {
        const { sayMaxWidth } = policyPlacement(x, stage);
        for (const hits of [
          [card(1)],
          [card(1), card(2), card(3)],
          [term],
          [term, card(2)],
          [rrn],
          [rrn, card(2)],
        ]) {
          const l = line(hits);
          const fitted = fitPolicyLine(l, sayMaxWidth);
          const shortest = {
            lead: l.shortLead ?? l.lead,
            em: l.em,
            tail: l.shortTail ?? l.tail,
          };
          if (!tailFits(fitted, sayMaxWidth)) expect(fitted).toEqual(shortest);
        }
      }
    }
  });

  it('큰 글씨(배율)면 글이 넓어진 만큼 더 일찍 줄인다', () => {
    const { sayMaxWidth } = policyPlacement(90, 390);
    const l = line([card(1), card(2), card(3)]);
    expect(join(fitPolicyLine(l, sayMaxWidth, 1))).toBe(
      '보안 파일의 「단속·감사·점검 일정」 외 2개에 해당해요',
    );
    expect(join(fitPolicyLine(l, sayMaxWidth, 1.3))).toBe(
      '「단속·감사·점검 일정」 외 2개에 해당해요',
    );
  });
});
