import type { MasticonFrame } from '@/features/jumpjump/masticon-frames';

/**
 * 라임이 상태 — 화면 없이 계산한다(시간 · 난수를 받아 jest 로 본다).
 *
 * 라임이는 입력창 윗변(목록 아래 끝)에 산다. 평소엔 서 있거나(`idle`), 30초에 한 번 사람이 없을 때 몇 걸음
 * 걷거나(`walk`), 60초 동안 아무 일이 없으면 존다(`sleep`). 제안이 오면 **그 자리에 멈춰**(자고 있었으면 깨고)
 * 머리 위 “!” 를 두 번 통통 띄운 뒤(`alert`) 같은 자리에서 말한다(`say`). 말풍선을 누르면 카드(`present`), 6초 동안
 * 안 누르면 접혀 작은 “!” 만 남는다(`pending`). 개입할 때 자리를 옮기지 않는다 — 움직임은 평소의 걷기 · 졸기뿐이다.
 *
 * 사람 신호(터치 · 스크롤 · 입력 · 키보드)가 오면 걷기 · 졸기를 멈춘다. 개입은 그대로 한다.
 * 동작 줄이기 · 스크린리더: 걷기 · 졸기 · “!” 통통 없이 서 있고 바로 말한다.
 *
 * 보안 알림(`policy`)은 제안과 따로 간다 — 라임이 줄(목록 아래 여백) 안에서만 그린다. 진동과 같은 순간 그 자리에
 * 멈춰 오른쪽에 “!” 를 띄우고 한 번 뛴 뒤(`loud`), 오른쪽 한 줄 말풍선으로 말하고 4초 뒤 작은 “!” 로 접는다. 작은
 * “!” 는 초안을 보내거나 지울 때까지 남는다. 알림이 있는 동안은 걷거나 졸지 않는다. 제안을 답하거나 거두지 않는다 —
 * 말하던 제안은 접어 두고, 제안 카드가 열려 있으면 작은 “!” 만 두었다가 카드가 닫히면 말한다. 제안이 말하거나 카드를
 * 펴면 보안 말풍선이 접힌다(한 번에 하나만 말한다).
 *
 * 라임이 줄은 목록이 맨 아래일 때만 비어 있다 — 올려 보는 동안은 그 자리에 대화가 지나간다. 그래서 보안 알림은
 * 목록이 맨 아래일 때만 뛰고 말한다. 올려 보는 중에 온 알림은 작은 “!” 만 두었다가(진동은 그대로) 맨 아래로
 * 돌아오면 그때 4초 말한다. 말하던 중에 올리면 접는다. 작은 “!” 를 누르면 호출부가 맨 아래로 내리고, 다 내려간
 * 뒤 말한다.
 */

export type CompanionPhase = 'home' | 'alert' | 'say' | 'present' | 'pending';
export type HomeMode = 'idle' | 'walk' | 'sleep' | 'wake';
export type Facing = 'l' | 'r';

/** 서 있는 자리(발 가운데 x, 무대 왼쪽에서 dp). */
export const HOME_X = 30;
/** 걷는 범위 — 집 자리에서 오른쪽으로. */
export const HOME_RANGE = 120;
export const WALK_EVERY_MS = 30_000;
export const WALK_MAX_MS = 2_000;
/** 걷는 빠르기(dp/초). */
export const WALK_SPEED = 40;
/** 사람 신호 뒤 이만큼 조용해야 걷는다. */
export const QUIET_MS = 3_000;
export const SLEEP_AFTER_MS = 60_000;
export const WAKE_MS = 600;
/** “!” 두 번 통통 + 근거 말풍선 테두리. */
export const ALERT_MS = 1_200;
/** 말풍선을 이만큼 안 누르면 접는다. */
export const SAY_TIMEOUT_MS = 6_000;

/** 보안 알림 — 제자리 점프 한 번(뜨기 + 내려오기). */
export const POLICY_HOP_MS = 360;
/** 착지 때 살짝 눌렸다 돌아온다. */
export const POLICY_SQUASH_MS = 120;
/** 점프 시작(= 진동)부터 말풍선까지 — 착지 직후. */
export const POLICY_SAY_AT_MS = 440;
/** 보안 말풍선이 떠 있는 시간 — 지나면 작은 “!” 로 접는다. */
export const POLICY_SAY_MS = 4_000;
/** 접힐 때 말풍선이 꼬리 쪽으로 줄며 사라지는 시간. 작은 “!” 는 그 60% 에 나온다. */
export const POLICY_FOLD_MS = 180;
/** 목록이 맨 아래에서 이만큼(dp) 안쪽이면 맨 아래로 친다 — 라임이 줄이 비어 있다. */
export const LIST_BOTTOM_SLOP = 4;
/** 작은 “!” 를 눌러 맨 아래로 내린 뒤 말풍선까지 — 목록이 다 내려간 다음에 말한다. */
export const POLICY_SCROLL_MS = 350;
/** 맨 아래로 내리는 동안 오는 목록 위치(중간 위치)는 이만큼 보지 않는다 — 맨 아래에 닿았다는 위치가 오면 다시 본다. */
export const LIST_HOLD_MS = 600;

/** 보안 알림 하나 — 시각은 모두 ms. */
export interface PolicyNote {
  /** 알림 번호(호출부가 매긴다) — 같은 번호면 같은 알림이다(글만 바뀐다). */
  id: number;
  /** “!” · 점프를 시작한 때. 조용한 알림(이 방에서 이미 진동한 것) · 동작 줄이기 · 미룬 알림은 null. */
  hopAt: number | null;
  /** 말풍선이 나오는 때. null 이면 미뤘다(제안이 말하거나 카드가 열려 있다) — 그동안 작은 “!”. */
  sayAt: number | null;
  /** 말풍선이 접히기 시작하는 때. */
  foldAt: number;
}

interface Walk {
  from: number;
  to: number;
  startedAt: number;
  duration: number;
}

export interface CompanionState {
  phase: CompanionPhase;
  mode: HomeMode;
  x: number;
  facing: Facing;
  walk: Walk | null;
  /** 지금 `mode` 가 시작된 때. */
  modeSince: number;
  /** 지금 `phase` 가 시작된 때. `alert` 는 깨는 시간만큼 늦게 센다. */
  phaseSince: number;
  lastSignal: number;
  nextWalkAt: number;
  /** 보여 주는 제안. */
  suggestionId: string | null;
  reduced: boolean;
  /** 마지막으로 깬 때 — 졸기 시계의 시작(없으면 `phaseSince`). */
  awakeSince?: number;
  /** 보안 알림 — 없으면 null. */
  policy: PolicyNote | null;
  /** 목록을 올려 보는 중(맨 아래가 아니다) — 그동안 보안 알림은 뛰지도 말하지도 않는다. */
  listAway: boolean;
  /** 맨 아래로 내리는 중 — 이때까지 오는 ‘올려 보는 중’ 위치는 보지 않는다. 아니면 0. */
  listHoldUntil: number;
}

export function initialCompanion(now: number, reduced = false): CompanionState {
  return {
    phase: 'home',
    mode: 'idle',
    x: HOME_X,
    facing: 'r',
    walk: null,
    modeSince: now,
    phaseSince: now,
    lastSignal: now,
    nextWalkAt: now + WALK_EVERY_MS,
    suggestionId: null,
    reduced,
    policy: null,
    listAway: false,
    listHoldUntil: 0,
  };
}

function walkX(w: Walk, now: number): number {
  const p = Math.min(1, Math.max(0, (now - w.startedAt) / w.duration));
  return w.from + (w.to - w.from) * p;
}

/** 걷던 중이면 그 자리에 세운다. */
function stopHere(s: CompanionState, now: number): CompanionState {
  if (!s.walk) return s;
  return { ...s, x: walkX(s.walk, now), walk: null, mode: 'idle', modeSince: now };
}

/** 시간이 흘렀다 — 걷기 끝 · 깨기 끝 · 졸기 · 걷기 시작 · 통통 끝 · 접기. */
export function stepCompanion(
  s: CompanionState,
  now: number,
  rand: () => number = Math.random,
): CompanionState {
  return settlePolicy(stepSuggestion(s, now, rand), now);
}

function stepSuggestion(s: CompanionState, now: number, rand: () => number): CompanionState {
  let next = s;
  if (next.walk && now >= next.walk.startedAt + next.walk.duration) {
    next = {
      ...next,
      x: next.walk.to,
      walk: null,
      mode: 'idle',
      modeSince: now,
      nextWalkAt: now + WALK_EVERY_MS,
    };
  }
  if (next.mode === 'wake' && now - next.modeSince >= WAKE_MS) {
    next = { ...next, mode: 'idle', modeSince: now, awakeSince: now };
  }
  switch (next.phase) {
    case 'home': {
      // 보안 알림이 있는 동안은 그 자리에 서 있는다(“!” · 말풍선이 라임이 옆에 붙어 있다).
      if (next.reduced || next.mode !== 'idle' || next.policy !== null) return next;
      // 걷기가 끝나도 시계를 다시 재지 않는다 — 사람 신호 · 개입 끝 · 깨어난 때부터.
      const quietSince = Math.max(
        next.lastSignal,
        next.phaseSince,
        next.awakeSince ?? next.phaseSince,
      );
      if (now - quietSince >= SLEEP_AFTER_MS) {
        return { ...next, mode: 'sleep', modeSince: now };
      }
      if (now >= next.nextWalkAt && now - next.lastSignal >= QUIET_MS) {
        const maxStep = (WALK_SPEED * WALK_MAX_MS) / 1000;
        const target = HOME_X + rand() * HOME_RANGE;
        const dx = Math.max(-maxStep, Math.min(maxStep, target - next.x));
        if (Math.abs(dx) < 4) return { ...next, nextWalkAt: now + WALK_EVERY_MS };
        return {
          ...next,
          mode: 'walk',
          modeSince: now,
          facing: dx < 0 ? 'l' : 'r',
          walk: {
            from: next.x,
            to: next.x + dx,
            startedAt: now,
            duration: (Math.abs(dx) / WALK_SPEED) * 1000,
          },
        };
      }
      return next;
    }
    case 'alert':
      return now - next.phaseSince >= ALERT_MS ? { ...next, phase: 'say', phaseSince: now } : next;
    case 'say':
      return now - next.phaseSince >= SAY_TIMEOUT_MS
        ? { ...next, phase: 'pending', phaseSince: now }
        : next;
    default:
      return next;
  }
}

/** 사람이 있다 — 걷기 · 졸기를 멈춘다(자고 있었으면 깬다). */
export function signalCompanion(s: CompanionState, now: number): CompanionState {
  let next = stopHere({ ...s, lastSignal: now, nextWalkAt: now + WALK_EVERY_MS }, now);
  if (next.mode === 'sleep') next = { ...next, mode: 'wake', modeSince: now };
  return next;
}

/**
 * 새 제안 — 그 자리에 멈추고(자고 있었으면 깨고) “!”. 이미 다른 제안을 말하거나 보여 주는 중이면 그대로 둔다
 * (한 번에 하나 — 끝나면 호출부가 다음 것을 넘긴다). 접혀 있던 것(`pending`)은 새 제안으로 바뀐다.
 */
export function suggestCompanion(s: CompanionState, now: number, id: string): CompanionState {
  if (s.phase === 'alert' || s.phase === 'say' || s.phase === 'present') return s;
  let next = stopHere(s, now);
  if (next.reduced) {
    return settlePolicy({ ...next, phase: 'say', phaseSince: now, suggestionId: id }, now);
  }
  let delay = 0;
  if (next.mode === 'sleep') {
    next = { ...next, mode: 'wake', modeSince: now };
    delay = WAKE_MS;
  } else if (next.mode === 'wake') {
    delay = Math.max(0, WAKE_MS - (now - next.modeSince));
  }
  return { ...next, phase: 'alert', phaseSince: now + delay, suggestionId: id };
}

/** 말풍선 · 작은 “!” · 라임이를 눌렀다 — 카드로 펼친다. */
export function openCompanion(s: CompanionState, now: number): CompanionState {
  if (s.suggestionId === null || s.phase === 'home' || s.phase === 'present') return s;
  return settlePolicy({ ...stopHere(s, now), phase: 'present', phaseSince: now }, now);
}

/** 방에 다시 들어왔다 — 전에 말했지만 아직 답하지 않은 제안은 접힌 “!” 로 둔다(다시 말하지 않는다). */
export function parkCompanion(s: CompanionState, now: number, id: string): CompanionState {
  if (s.phase !== 'home') return s;
  return settlePolicy(
    { ...stopHere(s, now), phase: 'pending', phaseSince: now, suggestionId: id },
    now,
  );
}

/** 대상이 화면 밖으로 나갔다 · 다른 이유로 접는다. */
export function foldCompanion(s: CompanionState, now: number): CompanionState {
  if (s.phase !== 'alert' && s.phase !== 'say' && s.phase !== 'present') return s;
  return settlePolicy({ ...s, phase: 'pending', phaseSince: now }, now);
}

/** 카드를 닫았다(넣기 · 취소 · 나중에) — 그 자리에 잠시 서 있다가 평소로. */
export function closeCompanion(s: CompanionState, now: number): CompanionState {
  return settlePolicy(
    {
      ...stopHere(s, now),
      phase: 'home',
      phaseSince: now,
      mode: s.mode === 'sleep' ? 'wake' : s.mode === 'walk' ? 'idle' : s.mode,
      modeSince: now,
      suggestionId: null,
      nextWalkAt: now + WALK_EVERY_MS,
    },
    now,
  );
}

/** 제안이 말하는 중(말풍선 · 카드) — 그동안 보안 말풍선은 쉰다. */
function suggestionTalks(s: CompanionState): boolean {
  return s.phase === 'say' || s.phase === 'present';
}

/** 보안 말풍선이 쉬어야 한다 — 제안이 말하는 중 · 목록을 올려 보는 중(라임이 줄에 대화가 지나간다). */
function policyHeld(s: CompanionState): boolean {
  return suggestionTalks(s) || s.listAway;
}

/**
 * 보안 알림과 제안이 한 번에 하나만 말하게 맞춘다 — 제안이 말하기 시작하면(목록을 올리면) 떠 있던 보안 말풍선을
 * 접고(아직 안 나왔으면 미룬다), 제안이 말을 마치면(맨 아래로 돌아오면) 미뤄 둔 말을 이제 한다.
 */
export function settlePolicy(s: CompanionState, now: number): CompanionState {
  const p = s.policy;
  if (p === null) return s;
  if (!policyHeld(s)) {
    if (p.sayAt !== null) return s;
    return { ...s, policy: { ...p, sayAt: now, foldAt: now + POLICY_SAY_MS } };
  }
  if (p.sayAt === null || now >= p.foldAt) return s;
  if (now < p.sayAt) return { ...s, policy: { ...p, sayAt: null, foldAt: now } };
  return { ...s, policy: { ...p, foldAt: now } };
}

/** 말하던 제안(“!” 통통 · 말풍선)은 답하지 않은 채 접어 둔다 — 작은 “!” 로 남는다. */
function yieldSuggestion(s: CompanionState, now: number): CompanionState {
  return s.phase === 'alert' || s.phase === 'say' ? { ...s, phase: 'pending', phaseSince: now } : s;
}

/**
 * 보안 알림 — 그 자리에 멈추고(자고 있었으면 바로 깬다) 말한다. `loud`(진동과 같은 순간)면 먼저 오른쪽에 “!” 를
 * 띄우고 한 번 뛴다. 조용한 알림 · 동작 줄이기는 뛰지 않고 바로 말한다. 말하던 제안은 접어 두고, 제안 카드가 열려
 * 있으면 작은 “!” 만 두었다가 카드가 닫힌 뒤 말한다. 같은 번호가 다시 오면 그대로 둔다(글만 바뀐다).
 */
export function policyAlertCompanion(
  s: CompanionState,
  now: number,
  id: number,
  loud: boolean,
): CompanionState {
  if (s.policy?.id === id) return s;
  // 오른쪽 말풍선 쪽을 본다.
  let next: CompanionState = { ...stopHere(s, now), facing: 'r' };
  if (next.mode === 'sleep' || next.mode === 'wake') {
    next = { ...next, mode: 'idle', modeSince: now, awakeSince: now };
  }
  next = yieldSuggestion(next, now);
  // 제안 카드가 열려 있거나 목록을 올려 보는 중이면 뛰지도 말하지도 않는다(진동 + 작은 “!” 만) — 카드가 닫히면 ·
  // 맨 아래로 돌아오면 말한다.
  if (policyHeld(next)) {
    return { ...next, policy: { id, hopAt: null, sayAt: null, foldAt: now } };
  }
  const hop = loud && !next.reduced;
  const sayAt = hop ? now + POLICY_SAY_AT_MS : now;
  return { ...next, policy: { id, hopAt: hop ? now : null, sayAt, foldAt: sayAt + POLICY_SAY_MS } };
}

/**
 * 작은 “!” · 라임이를 눌렀다 — 보안 말풍선을 다시 4초. 떠 있으면 시간만 늘린다. 말하던 제안은 접어 둔다. 제안 카드가
 * 열려 있거나 아직 “!” 를 띄우는 중(맨 아래로 내리는 중)이면 그대로 둔다. 목록을 올려 보는 중이면 맨 아래로 친다 —
 * 호출부가 내리고, 다 내려간 뒤(`POLICY_SCROLL_MS`) 말한다. 내리는 동안 오는 중간 위치는 보지 않는다.
 */
export function policyReshowCompanion(s: CompanionState, now: number): CompanionState {
  const p = s.policy;
  if (p === null || s.phase === 'present' || (p.sayAt !== null && now < p.sayAt)) return s;
  if (s.listAway) {
    const next = yieldSuggestion(stopHere(s, now), now);
    const sayAt = now + POLICY_SCROLL_MS;
    return {
      ...next,
      listAway: false,
      listHoldUntil: now + LIST_HOLD_MS,
      policy: { ...p, hopAt: null, sayAt, foldAt: sayAt + POLICY_SAY_MS },
    };
  }
  if (p.sayAt !== null && now < p.foldAt && !suggestionTalks(s)) {
    return { ...s, policy: { ...p, foldAt: now + POLICY_SAY_MS } };
  }
  const next = yieldSuggestion(stopHere(s, now), now);
  return { ...next, policy: { ...p, hopAt: null, sayAt: now, foldAt: now + POLICY_SAY_MS } };
}

/**
 * 목록 위치(`contentOffset.y` — inverted 라 0 이 맨 아래)가 왔다. 올려 보기 시작하면 보안 말풍선을 접고(아직
 * 안 나왔으면 미룬다), 맨 아래로 돌아오면 미뤄 둔 말을 지금부터 4초 한다(이미 말하고 접힌 것은 그대로). 맨 아래로
 * 내리는 중(`listHoldUntil`)에는 중간 위치를 보지 않는다 — 맨 아래 위치가 오면 바로 다시 본다.
 */
export function listScrollCompanion(
  s: CompanionState,
  now: number,
  offset: number,
): CompanionState {
  const away = offset > LIST_BOTTOM_SLOP;
  if (away && now < s.listHoldUntil) return s;
  const next = !away && s.listHoldUntil !== 0 ? { ...s, listHoldUntil: 0 } : s;
  if (next.listAway === away) return next;
  return settlePolicy({ ...next, listAway: away }, now);
}

/**
 * 숨어 있던 무대가 다시 나왔다(픽셀 움직임 · 검색이 끝났다) — 숨은 동안 말풍선 때가 지나갔으면(`hiddenAt` 뒤에
 * 아직 접히지 않았던 말) 지금부터 다시 4초 말한다. 뛰지 않는다 — 진동은 이미 지났다. 숨기 전에 접힌 말 · 미뤄 둔
 * 말(제안 카드가 열려 있다)은 그대로. 목록을 올려 보는 중이면 미뤄 두었다가 맨 아래로 돌아오면 말한다.
 */
export function policyResumeCompanion(
  s: CompanionState,
  now: number,
  hiddenAt: number,
): CompanionState {
  const p = s.policy;
  if (p === null || p.sayAt === null || p.foldAt <= hiddenAt || suggestionTalks(s)) return s;
  return settlePolicy({ ...s, policy: { ...p, hopAt: null, sayAt: null, foldAt: now } }, now);
}

/** 초안을 보냈거나 지웠다 · 걸린 것이 없어졌다 — 보안 알림을 거둔다. 걷기 · 졸기 시계는 여기서 다시. */
export function policyClearCompanion(s: CompanionState, now: number): CompanionState {
  if (s.policy === null) return s;
  return { ...s, policy: null, awakeSince: now, nextWalkAt: now + WALK_EVERY_MS };
}

export interface CompanionPose {
  x: number;
  frame: MasticonFrame;
  /** 머리 위 “!” — 없으면 null. `lift` 는 통통 높이(dp), `mini` 는 접힌 작은 것. */
  bang: { lift: number; mini: boolean } | null;
  /** 근거 말풍선 테두리. */
  glow: boolean;
  /** 말풍선(`say`) · 카드(`present`). */
  bubble: 'none' | 'say' | 'card';
  /** 보안 알림(라임이 줄 안) — 없으면 null. */
  policy: PolicyPose | null;
}

export interface PolicyPose {
  /** 뛰는 중이면 뛰기 시작한 때(움직임의 열쇠), 아니면 null. */
  hopAt: number | null;
  /** 머리 오른쪽 “!” — 뛰기 시작부터 말풍선 전까지. */
  bang: boolean;
  /** 한 줄 말풍선 — `at` 은 나온 때(다시 보일 때마다 새로), `folding` 은 접히며 사라지는 중. */
  say: { at: number; folding: boolean } | null;
  /** 접힌 작은 “!”. */
  mini: boolean;
}

export function policyPose(p: PolicyNote, now: number, reduced: boolean): PolicyPose {
  const hopping =
    p.hopAt !== null && now >= p.hopAt && now < p.hopAt + POLICY_HOP_MS + POLICY_SQUASH_MS;
  const bang = p.hopAt !== null && p.sayAt !== null && now >= p.hopAt && now < p.sayAt;
  // 동작 줄이기면 접힐 때 줄어드는 동안 없이 바로 작은 “!”.
  const fold = reduced ? 0 : POLICY_FOLD_MS;
  const say =
    p.sayAt !== null && now >= p.sayAt && now < p.foldAt + fold
      ? { at: p.sayAt, folding: now >= p.foldAt }
      : null;
  // 맨 아래로 내리는 동안(말풍선 전, “!” 없이)은 작은 “!” 를 그대로 둔다.
  const waiting = p.sayAt !== null && now < p.sayAt && !bang;
  const mini = waiting || p.sayAt === null || now >= p.foldAt + fold * 0.6;
  return { hopAt: hopping ? p.hopAt : null, bang, say, mini };
}

function cycle<T>(frames: readonly T[], t: number, every: number): T {
  return frames[Math.floor(Math.max(0, t) / every) % frames.length];
}

const SLEEP_FRAMES = [
  'sleep_0',
  'sleep_1',
  'sleep_2',
  'sleep_3',
  'sleep_4',
  'sleep_5',
] as const satisfies readonly MasticonFrame[];
const WAKE_FRAMES = [
  'wake_0',
  'wake_1',
  'wake_2',
  'wake_3',
] as const satisfies readonly MasticonFrame[];

export function companionPose(s: CompanionState, now: number): CompanionPose {
  const x = s.walk ? walkX(s.walk, now) : s.x;
  const t = now - s.modeSince;
  let frame: MasticonFrame;
  if (s.reduced) frame = 'idle_r_0';
  else if (s.mode === 'walk')
    frame =
      s.facing === 'l'
        ? cycle(['idle_l_0', 'idle_l_1'], t, 160)
        : cycle(['idle_r_0', 'idle_r_1'], t, 160);
  else if (s.mode === 'sleep') frame = cycle(SLEEP_FRAMES, t, 450);
  else if (s.mode === 'wake') frame = WAKE_FRAMES[Math.min(3, Math.floor((t / WAKE_MS) * 4))];
  else
    frame =
      s.facing === 'l'
        ? cycle(['idle_l_0', 'idle_l_1'], t, 700)
        : cycle(['idle_r_0', 'idle_r_1'], t, 700);

  let bang: CompanionPose['bang'] = null;
  let glow = false;
  if (s.phase === 'alert' && now >= s.phaseSince) {
    const a = now - s.phaseSince;
    // 두 번 통통(각 300ms), 나머지는 떠 있기.
    const lift = s.reduced || a >= 600 ? 0 : Math.abs(Math.sin((Math.PI * a) / 300)) * 6;
    bang = { lift, mini: false };
    glow = true;
  } else if (s.phase === 'pending') {
    bang = { lift: 0, mini: true };
  } else if (s.phase === 'present') {
    glow = true;
  }
  const bubble = s.phase === 'say' ? 'say' : s.phase === 'present' ? 'card' : 'none';
  const policy = s.policy === null ? null : policyPose(s.policy, now, s.reduced);
  return { x, frame, bang, glow, bubble, policy };
}

/** 보안 알림이 말하는 중(“!” · 말풍선 · 내린 뒤 말하려는 참) — 그동안 메시지 끌어오기를 쉰다. */
export function policyTalking(s: CompanionState, now: number): boolean {
  if (s.policy === null) return false;
  const sayAt = s.policy.sayAt;
  const p = policyPose(s.policy, now, s.reduced);
  return p.bang || (sayAt !== null && now < sayAt) || (p.say !== null && !p.say.folding);
}
