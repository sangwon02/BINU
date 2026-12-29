import type { MasticonFrame } from './masticon-frames';

/**
 * 메시지 끌어오기 — 새 메시지가 오면 마스티콘이 화면 밖에서 말풍선을 끌고 들어와 제자리에 놓고
 * 쏙 들어간다(시안 `mascticon_send.gif`). 내 메시지는 오른쪽 밖에서 왼쪽으로, 상대 메시지는
 * 왼쪽 밖에서 오른쪽으로.
 *
 * ## 답답하지 않게
 *
 * - **끌기는 0.5초.** 처음에 확 당기고 끝에서 천천히 멈춘다 — 글자는 처음부터 다 그려진 채
 *   들어와서 중간부터 이미 읽힌다. 시안(1.5초)보다 훨씬 빠르다.
 * - **기다리지 않는다.** 말풍선이 닿는 순간이 끝이고, 마스티콘이 들어가는 건 뒤에서 혼자 한다.
 *   입력 · 스크롤 · 다음 전송을 막지 않는다.
 * - **몰아치면 생략.** 끄는 중이거나 직전 끌기에서 `COOLDOWN_MS` 안이면 그냥 바로 나타난다 —
 *   짧게 여러 줄 보낼 때 줄마다 끌면 답답하다. 한꺼번에 여러 개가 들어와도(밀린 메시지) 생략.
 * - **안 보일 때는 안 한다.** 위로 스크롤해 옛 메시지를 보는 중 · 방에 막 들어와 목록이
 *   채워지는 중 · "동작 줄이기" · 스크린리더.
 *
 * 이 파일은 화면과 무관한 순수 계산만 둔다 — 끌지 말지(`PullDirector`), 몇 ms 째에 어떤 그림
 * (`pullPoseAt`).
 */

/** 끌어오는 시간. */
export const PULL_MS = 500;
/** 직전 끌기 시작에서 이만큼 안에 온 메시지는 끌지 않고 바로 놓는다. */
export const COOLDOWN_MS = 3000;
/** 방에 들어와 목록이 처음 채워진 뒤 이만큼은 끌지 않는다(복호화 · 동기화로 하나씩 채워진다). */
export const SETTLE_MS = 1200;
/** 끄는 마스티콘이 들어간 뒤 점프점프가 쉬는 시간. */
export const IDLE_AFTER_PULL_MS = 4000;
/** 목록 맨 아래에서 이만큼(dp) 안이면 "맨 아래를 보는 중". */
export const AT_BOTTOM_DP = 60;

/**
 * 닿은 뒤 끼익(100) → 힐끔(100) → 쏙 들어가기(12장 × 35). 오래 서 있으면 다 끝났는데도 화면에
 * 남아 거슬린다 — 닿고 0.6초면 사라진다.
 */
const BRAKE_MS = 100;
const HOLD_MS = 200;
const SINK_FRAME_MS = 35;
const STEP_MS = 80;

const SINK_R = Array.from({ length: 12 }, (_, i) => `sink_${i}` as MasticonFrame);
const SINK_L = Array.from({ length: 12 }, (_, i) => `sink_l_${i}` as MasticonFrame);

/**
 * 끌지 말지 정한다. 스레드 하나에 하나. 목록이 바뀌면 커밋 뒤(effect)에 `commit` 을 부르고,
 * 새 말풍선은 처음 그려질 때 `claim` 으로 묻는다 — 그래서 첫 프레임부터 화면 밖에서 시작한다.
 */
export class PullDirector {
  private known = new Set<string>();
  private length = 0;
  private settledAt: number | null = null;
  private lastPullAt = -Infinity;
  private atBottom = true;
  private enabled = true;
  private pulling = 0;
  private lastEndAt = -Infinity;

  /** 목록이 화면에 반영됐다(최신순 id). */
  commit(ids: readonly string[], now: number): void {
    if (this.settledAt === null && ids.length > 0) this.settledAt = now + SETTLE_MS;
    this.known = new Set(ids);
    this.length = ids.length;
  }

  /**
   * 이 목록의 맨 아래(최신) 메시지가 **딱 하나 새로 붙은 것**인가 — 그때만 끌 후보다.
   * 하나 넘게 붙었으면(밀린 메시지) 아니고, 개수가 그대로면(보내는 중 → 보냄 으로 id 가
   * 바뀐 것) 아니다.
   */
  candidate(ids: readonly string[]): string | null {
    if (ids.length !== this.length + 1) return null;
    const newest = ids[0];
    return newest !== undefined && !this.known.has(newest) ? newest : null;
  }

  setAtBottom(offsetFromBottom: number): void {
    this.atBottom = offsetFromBottom <= AT_BOTTOM_DP;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  /** 끄는 마스티콘이 나왔다 / 들어갔다(또는 말풍선이 사라졌다). */
  begin(): void {
    this.pulling += 1;
  }

  end(now: number): void {
    this.pulling = Math.max(0, this.pulling - 1);
    this.lastEndAt = now;
  }

  /**
   * 끄는 마스티콘이 나와 있거나 막 들어갔나 — 점프점프는 이때 나오지 않는다(두 마리가 한 화면에
   * 겹치지 않게). 들어간 뒤에도 `restMs`(기본 `IDLE_AFTER_PULL_MS`) 는 쉰다. 상대 메시지로 숨은
   * 점프점프는 0 을 줘 끌기가 끝나는 대로 나올 수 있다(그 2초는 점프점프가 따로 잰다).
   */
  isBusy(now: number, restMs: number = IDLE_AFTER_PULL_MS): boolean {
    return this.pulling > 0 || now - this.lastEndAt < restMs;
  }

  /** 지금 끌어도 되나 — 되면 끌기 시작으로 적는다. */
  claim(now: number): boolean {
    if (!this.enabled || !this.atBottom) return false;
    if (this.settledAt === null || now < this.settledAt) return false;
    if (now - this.lastPullAt < COOLDOWN_MS) return false;
    this.lastPullAt = now;
    return true;
  }
}

export interface PullPose {
  frame: MasticonFrame;
  /** 기울기(도) — 끄는 쪽으로 몸을 기울인다. */
  tilt: number;
  sx: number;
  sy: number;
  done: boolean;
}

/**
 * 한 장면 — `ms` 동안 이 그림으로 있는다. 기울기 · 배율은 다음 장면 값까지 그동안 이어서 바뀐다
 * (UI 스레드에서). 화면은 장면이 바뀔 때만 JS 를 쓴다 — 끌기 하나에 20장 남짓.
 *
 * 장면은 **앞 장면이 끝나야** 다음으로 간다(벽시계가 아니다). 메시지를 보내고 받는 순간 JS 가
 * 암호화 · 저장으로 1초쯤 멈추곤 하는데, 벽시계로 재면 멈춤이 풀린 순간 이미 "끝" 이라 가라앉기를
 * 건너뛰고 그냥 사라졌다. 이어 달리기라 멈추면 그 장면에서 잠깐 더 서 있을 뿐 건너뛰지 않는다.
 */
export interface PullKeyframe {
  frame: MasticonFrame;
  ms: number;
  tilt: number;
  sx: number;
  sy: number;
}

/** 끌어오기 장면들. `mine` 이면 왼쪽으로 끈다 — 상대 것은 거울. */
export function pullKeyframes(mine: boolean): PullKeyframe[] {
  const dir = mine ? 'l' : 'r';
  const back = mine ? 'r' : 'l';
  const lean = mine ? -1 : 1;
  const out: PullKeyframe[] = [];
  // 종종걸음 — 몸을 앞으로 기울이고 끈다. 멈출수록 몸이 선다.
  for (let t = 0, n = 0; t < PULL_MS; t += STEP_MS, n += 1) {
    out.push({
      frame: n % 2 === 0 ? `idle_${dir}_0` : `idle_${dir}_1`,
      ms: Math.min(STEP_MS, PULL_MS - t),
      tilt: lean * 12 * (1 - t / PULL_MS),
      sx: 1,
      sy: 1,
    });
  }
  // 끼익 — 멈추며 납작. → 끌고 온 말풍선을 힐끔.
  out.push({ frame: `idle_${dir}_0`, ms: BRAKE_MS, tilt: 0, sx: 1.14, sy: 0.86 });
  out.push({ frame: `idle_${back}_0`, ms: HOLD_MS - BRAKE_MS, tilt: 0, sx: 1, sy: 1 });
  // 쏙.
  for (const frame of mine ? SINK_L : SINK_R) {
    out.push({ frame, ms: SINK_FRAME_MS, tilt: 0, sx: 1, sy: 1 });
  }
  return out;
}

/** 끌어오기가 끝나는 시각(ms) — 마스티콘이 다 들어간 뒤(JS 가 멈추지 않았을 때). */
export function pullTotalMs(): number {
  return PULL_MS + HOLD_MS + 12 * SINK_FRAME_MS;
}

/** `t` ms 째의 마스티콘 — 장면들을 시간으로 읽은 것(테스트 · 확인용). */
export function pullPoseAt(t: number, mine: boolean): PullPose {
  const frames = pullKeyframes(mine);
  let start = 0;
  for (let i = 0; i < frames.length; i += 1) {
    const kf = frames[i];
    if (t < start + kf.ms) {
      const next = frames[i + 1] ?? kf;
      const k = (t - start) / kf.ms;
      return {
        frame: kf.frame,
        tilt: kf.tilt + (next.tilt - kf.tilt) * k,
        sx: kf.sx,
        sy: kf.sy,
        done: false,
      };
    }
    start += kf.ms;
  }
  const last = frames[frames.length - 1];
  return { frame: last.frame, tilt: 0, sx: 1, sy: 1, done: true };
}
