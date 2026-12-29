import { norm } from './normalize';

/**
 * 일정 충돌 확인(`check_schedule_conflict`) — 실행기가 약속 시각을 풀면 이어서 부른다.
 *
 * 1차는 BINU 일정 기록만 읽는다(휴대폰 캘린더 읽기는 후속). 결과는 둘로 나뉜다:
 *   - `sameEvent` — 이미 저장한 **같은 약속**의 재언급. 경고가 아니라 ‘이미 잡혀 있어요’ 로 끝낸다.
 *   - `conflicts` — 다른 일정과 시간이 겹침. 라임이가 ‘그 시간엔 ○○ 이 있어요’ 라고 말한다.
 *
 * 같은 약속의 판단(겹침 경고를 숨기는 쪽이라 증거를 넉넉히 요구한다):
 *   - 약속 번호(`planKey`)가 같으면 같은 약속이다(시간이 바뀌었으면 분석기가 ‘변경’ 으로 다룬다).
 *   - 번호가 둘 다 있는데 다르면 다른 약속이다 — 시작 시각(1분 안)과 장소가 **둘 다** 같을 때만 같은 모임으로
 *     본다(다른 방에서 같은 모임 이야기를 다시 하는 경우).
 *   - 번호를 모르는 일정(직접 넣었거나 예전 칩으로 넣은 것)은 시작 시각이 같고, 장소를 둘 다 알면 장소가 같고,
 *     모르면 같은 방일 때.
 */

export interface ScheduledLike {
  id: string;
  title: string;
  startAt: number;
  endAt: number;
  /** 캘린더 탭에서 직접 넣은 개인 일정은 방이 없다 — 겹침에는 들고, 같은 약속으로는 안 본다. */
  conversationId?: string;
  place?: string;
  /** `${conversationId}:${약속 번호}` — 라임이가 넣은 일정만. */
  planKey?: string;
}

export interface CandidatePlan {
  startAt: number;
  endAt: number;
  conversationId: string;
  place: string | null;
  planKey: string | null;
}

export interface ConflictResult {
  sameEvent: ScheduledLike | null;
  conflicts: ScheduledLike[];
}

const SAME_START_MS = 60 * 1000;

export function checkConflict(
  events: readonly ScheduledLike[],
  plan: CandidatePlan,
): ConflictResult {
  const planPlace = plan.place === null ? '' : norm(plan.place);
  const sameEvent =
    events.find((e) => plan.planKey !== null && e.planKey === plan.planKey) ??
    events.find((e) => {
      // 방 없는 개인 일정은 대화 속 약속과 같은 일정일 수 없다 — 겹침으로만 알린다.
      if (e.conversationId === undefined) return false;
      if (Math.abs(e.startAt - plan.startAt) >= SAME_START_MS) return false;
      const eventPlace = e.place === undefined ? '' : norm(e.place);
      const placesKnown = planPlace !== '' && eventPlace !== '';
      if (e.planKey !== undefined && plan.planKey !== null) {
        return placesKnown && eventPlace === planPlace;
      }
      return placesKnown ? eventPlace === planPlace : e.conversationId === plan.conversationId;
    }) ??
    null;
  const conflicts = events
    .filter((e) => e !== sameEvent && e.startAt < plan.endAt && plan.startAt < e.endAt)
    .sort((a, b) => a.startAt - b.startAt);
  return { sameEvent, conflicts };
}
