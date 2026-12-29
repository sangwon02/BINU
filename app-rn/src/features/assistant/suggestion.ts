import type { MissingSlot } from './executor/slot-parse';

/**
 * 라임이 제안 — 분석기가 만들고 라임이 화면(말풍선 · 카드)이 보여 준다. 메시지에 칩을 달지 않는다.
 *
 * - `calendar`  합의된 약속 → ‘캘린더에 넣어 둘까요?’
 * - `conflict`  합의된 시간이 내 다른 일정과 겹침 → ‘그 시간엔 ○○ 이 있어요’
 * - `duplicate` 이미 저장한 같은 약속 → ‘이미 잡혀 있어요’ (말만 하고 접힌다)
 * - `reschedule` 저장한 약속의 시간 · 장소가 바뀜 → ‘캘린더 일정도 바꿀까요?’
 * - `travel`    나의 이동 질문 → ‘자율주행 버스로 얼마나 걸리는지 알아볼까요?’
 *
 * 값은 모두 원문에서 옮긴 글을 실행기가 검증 · 풀이한 것이다. 문구는 화면이 템플릿으로 만든다(모델 생성 없음).
 */

export type SuggestionKind = 'calendar' | 'conflict' | 'duplicate' | 'reschedule' | 'travel';
export type SuggestionStatus = 'pending' | 'shown' | 'dismissed' | 'accepted' | 'withdrawn';

export interface ConflictingEvent {
  id: string;
  title: string;
  startAt: number;
  endAt: number;
  place?: string;
}

export interface Suggestion {
  id: string;
  roomId: string;
  /** 근거 메시지(앱 메시지 id) — 라임색 테두리를 그 말풍선에 그린다. */
  messageId: string;
  kind: SuggestionKind;
  status: SuggestionStatus;
  /** `${roomId}:${약속 번호}` — 같은 약속을 두 번 제안하지 않는다. 이동 제안은 null. */
  planKey: string | null;
  createdAt: number;
  // 일정
  startAt?: number | null;
  endAt?: number | null;
  /** 날짜만 읽었을 때(시각 없음) 그날 0시 — 고치기 시트의 날짜 기본값. */
  dayAt?: number | null;
  /** 시각만 읽었을 때(날짜 없음) 그 시각의 짐작 — 고치기 시트의 처음 값(`resolveSlots` 의 `guessAt`). */
  guessAt?: number | null;
  /**
   * 시각을 만든 날짜 · 시간 슬롯의 근거 메시지(앱 메시지 id). `messageId` 는 보통 동의한 메시지라 시각은 그 앞 글에서
   * 왔다 — 제보는 이 글들을 함께 보낼 때만 시각을 싣는다. 없으면(옛 제안 · 근거를 못 찾음) 싣지 않는다.
   */
  timeSources?: string[];
  place?: string | null;
  missing?: MissingSlot[];
  meridiemGuessed?: boolean;
  conflicts?: ConflictingEvent[];
  sameEventId?: string;
  // 이동
  destination?: string;
  /** 같은 줄에 밝힌 출발지(‘항공대에서 국민대까지’) — 라임이 문구가 두 곳을 다 말한다. 없으면 목적지만. */
  origin?: string | null;
  arriveBy?: number | null;
}

export function isOpen(s: Pick<Suggestion, 'status'>): boolean {
  return s.status === 'pending' || s.status === 'shown';
}
