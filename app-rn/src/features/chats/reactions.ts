import { translate } from '@/features/i18n/language-store';

/**
 * 메시지 리액션 (공감) · 공용 타입 · serialize · signal payload 헬퍼.
 *
 * UX: 사용자 한 명은 한 메시지에 최대 한 개의 이모지만 가진다 (하트 · 체크 배타).
 * 같은 이모지 재클릭 → 취소 · 다른 이모지 클릭 → 교체. null 이면 제거.
 *
 * 저장: 4개 스레드의 message DB 에 `reactions_json` (TEXT NULL) 컬럼 · JSON
 * 오브젝트 `{"user_a": "heart", "user_b": "check"}`. 리액션은 body 봉인 밖 평문
 * 저장 · K_author 봉인/재봉인 필요 없음 (누가 뭐 눌렀는지 자체가 정보이나 서버는
 * 이미 sender 를 알므로 추가 노출 없음).
 *
 * Signal wire: `type: 'reaction'` · `local_message_id`: 원 메시지 id · `payload`:
 * `{ emoji: 'heart' | 'check' | null }`. 서버는 passthrough (services/messaging.py).
 * WS 도착 후 `signal_type === 'reaction'` 분기 · 로컬 DB 반영 · 스토어 refresh.
 */

/**
 * 반응 종류 — 2026-09-29 목업 "기본 이모티콘 5종"(❤️ 😀 👀 👍 ✅). 예전엔 하트 · 체크 둘뿐.
 *
 * ⚠️ wire 값(`'heart'` 등)은 **바꾸지 마라** — 상대 기기와 저장된 `reactions_json` 이 이
 * 문자열로 주고받는다. 새 종류를 모르는 옛 앱은 `reactionsFromJson` · 신호 파서에서 조용히
 * 버린다(깨지지는 않는다).
 */
export const REACTION_EMOJI = {
  heart: 'heart',
  grin: 'grin',
  eyes: 'eyes',
  thumbsUp: 'thumbs_up',
  check: 'check',
} as const;

export type ReactionEmoji = (typeof REACTION_EMOJI)[keyof typeof REACTION_EMOJI];

/** 화면에 늘어놓는 순서(목업 그대로). 시트 · 말풍선 칩 모두 이 순서를 따른다. */
export const REACTION_ORDER: readonly ReactionEmoji[] = [
  REACTION_EMOJI.heart,
  REACTION_EMOJI.grin,
  REACTION_EMOJI.eyes,
  REACTION_EMOJI.thumbsUp,
  REACTION_EMOJI.check,
];

/** wire 문자열이 아는 반응인가 — 신호 · 저장본 파싱에서 모르는 값을 걸러 낸다. */
export function isReactionEmoji(value: unknown): value is ReactionEmoji {
  return typeof value === 'string' && (REACTION_ORDER as readonly string[]).includes(value);
}

/** 이모지 코드 → 유니코드 · UI 렌더용. */
export const REACTION_GLYPH: Record<ReactionEmoji, string> = {
  heart: '❤️',
  grin: '😀',
  eyes: '👀',
  thumbs_up: '👍',
  check: '✅',
};

/** 스크린리더 라벨. */
export const REACTION_LABEL: Record<ReactionEmoji, string> = {
  heart: 'Heart',
  grin: 'Grinning face',
  eyes: 'Eyes',
  thumbs_up: 'Thumbs up',
  check: 'Check mark',
};

const REACTION_LABEL_KO: Record<ReactionEmoji, string> = {
  heart: '하트',
  grin: '웃는 얼굴',
  eyes: '눈',
  thumbs_up: '좋아요',
  check: '체크 표시',
};

/** 표시 언어에 맞춘 스크린리더 라벨. */
export function reactionLabel(emoji: ReactionEmoji): string {
  return translate(REACTION_LABEL[emoji], REACTION_LABEL_KO[emoji]);
}

/** username(lowercase) → emoji. 사용자당 최대 1개. */
export type ReactionMap = Record<string, ReactionEmoji>;

/** 요약 · 각 이모지 개수 + 내가 누른 이모지 (있으면). */
export interface ReactionSummary {
  counts: Record<ReactionEmoji, number>;
  mine: ReactionEmoji | null;
}

export function emptyReactionMap(): ReactionMap {
  return {};
}

export function reactionsToJson(map: ReactionMap): string | null {
  const keys = Object.keys(map);
  if (keys.length === 0) return null;
  return JSON.stringify(map);
}

/** 저장된 JSON → Map. 파싱 실패/null 이면 빈 맵 · 사용자 데이터 절대 throw 안함. */
export function reactionsFromJson(raw: string | null | undefined): ReactionMap {
  if (raw === null || raw === undefined || raw === '') return {};
  try {
    const obj: unknown = JSON.parse(raw);
    if (typeof obj !== 'object' || obj === null) return {};
    const out: ReactionMap = {};
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      if (typeof k !== 'string' || k.length === 0) continue;
      if (isReactionEmoji(v)) {
        out[k.toLowerCase()] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

/** 단일 리액션 반영 (add/replace/remove) · 새 맵 리턴 (immutable). */
export function applyReaction(
  current: ReactionMap,
  reactor: string,
  emoji: ReactionEmoji | null,
): ReactionMap {
  const key = reactor.toLowerCase();
  const next: ReactionMap = { ...current };
  if (emoji === null) {
    delete next[key];
  } else {
    next[key] = emoji;
  }
  return next;
}

export function summarize(map: ReactionMap, selfId: string): ReactionSummary {
  const counts = Object.fromEntries(REACTION_ORDER.map((e) => [e, 0])) as Record<
    ReactionEmoji,
    number
  >;
  let mine: ReactionEmoji | null = null;
  const selfKey = selfId.toLowerCase();
  for (const [user, emoji] of Object.entries(map)) {
    counts[emoji] += 1;
    if (user === selfKey) mine = emoji;
  }
  return { counts, mine };
}

/** 유저가 같은 이모지 두 번 누르면 remove, 다른 이모지면 replace, 처음이면 add. */
export function nextReaction(
  current: ReactionMap,
  reactor: string,
  emoji: ReactionEmoji,
): ReactionEmoji | null {
  const cur = current[reactor.toLowerCase()];
  return cur === emoji ? null : emoji;
}
