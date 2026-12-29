import type { FriendRequest } from '@/api/schemas/friends';

/**
 * 받은 줄에 다는 "이미 봤다" 표시의 규칙 (2026-10-27) — 렌더 없이 단위 테스트한다.
 * 이미 본 나를 추가한 사람(`new-follower-seen`)과 이미 띄운 Contact Request(`contact-request-seen`)가
 * 같이 쓴다.
 *
 * ⚠️ 표시는 `request_id` 가 아니라 **그 줄**에 단다. `request_id` 는 두 사람마다 고정
 * (`follow-{from}-{to}`)이라, 거절 · 나를 추가한 사람 삭제 · 상대의 추가 취소로 줄이 지워진 뒤 같은
 * 사람이 **다시** 보낸 요청도 같은 id 로 온다. id 에 단 표시는 지워진 줄보다 오래 살아 그 새 요청을
 * 삼켰다 — Contact Request 모달도 친구 탭 배지도 없이 받은 요청에만 조용히 쌓였다. 서버는 줄마다
 * Follow 행이 만들어진 시각(`created_at`)을 싣고, 행은 고쳐지지 않는다(지우고 새로 만든다). 그래서
 * id + 시각이 그 줄의 정체이고, 다시 만든 줄은 저절로 새 줄이다.
 *
 * 저장분(문자열 목록 · 최근이 앞)에는 세 가지가 섞인다.
 *   - 줄 표시 `{id}@{created_at}` — 목록에서 본 줄 그대로. 보통은 이것뿐이다.
 *   - 미리 단 표시 `before:{적은 시각 ms}:{id}` — 아직 목록에 없는 줄. 친구 삭제 직후 남는 상대 줄은
 *     서로 추가인 동안 받은 목록에서 빠져 있어 시각을 모른다. "적은 그때 이미 있던 그 id 의 줄" 을
 *     가리키고, 목록에 처음 보이면 줄 표시로 바뀐다. 그 뒤에 새로 만들어진 줄(다시 보낸 요청)은
 *     가리키지 않는다 — 목록에 한 번도 못 보고 줄이 지워졌어도 표시가 새 요청을 삼키지 않는다.
 *   - id 만 — 옛 앱이 `contact-request-seen` 에 적은 것. 그 id 의 줄을 가리키다가, 다음 목록에서
 *     줄이 있으면 줄 표시로 바뀌고 없으면 지워진다(옛 앱은 목록에 있던 줄에만 적었으니, 없으면 그
 *     줄은 이미 지워졌다).
 *
 * 받은 목록을 새로 받을 때마다(`reconcileRowMarks`) 표시를 줄에 맞춘다. 줄 표시는 목록에 없어도
 * 둔다 — 서로 추가가 돼 목록에서 빠진 줄은 다시 한쪽이 되면(다른 기기에서 친구 삭제 등) 같은 시각으로
 * 돌아오고, 다시 만든 줄은 시각이 달라 어차피 맞지 않는다. 같은 id 가 다른 시각으로 보일 때만(줄이
 * 지워지고 새로 만들어졌다) 지운다. 미리 단 표시는 목록에 보일 때까지 남는다.
 *
 * 쌓이는 양은 저장 개수 상한이 막는다 — 넘치면 **뒤부터** 빠진다. 그래서 맞출 때마다 지금 목록에 있는
 * 줄의 표시를 앞으로 모은다(2026-10-29 리뷰). 예전에는 적은 순서 그대로라, 오래전에 본 나를 추가한
 * 사람(아직 목록에 있다)의 표시가 서로 추가로 숨은 줄 · 이미 없는 줄의 표시보다 먼저 빠져 그 사람이
 * 새 사람처럼 배지 · 모달로 다시 떴다.
 */

/** 표시가 가리키는 줄 — 받은 목록의 한 줄. */
export type RequestRowRef = Pick<FriendRequest, 'request_id' | 'created_at'>;

/**
 * 받은 줄 하나의 정체 — id + Follow 행이 만들어진 시각. 시각이 없는 옛 줄도 다시 만들면 시각이
 * 생기므로 다른 값이 된다.
 */
export function requestRowKey(row: RequestRowRef): string {
  return `${row.request_id}@${row.created_at ?? ''}`;
}

const EXISTING_PREFIX = 'before:';

/**
 * 기기 시계와 서버 시계가 이만큼 어긋나도 "적은 그때 이미 있던 줄" 을 놓치지 않는다. 미리 단 표시는
 * 보통 바로 다음 목록에서 줄 표시로 바뀌므로, 이 여유가 새 요청을 삼킬 일은 그 사이 줄이 지워지고
 * 몇 분 안에 다시 온 경우뿐이다.
 */
export const EXISTING_ROW_CLOCK_SLACK_MS = 10 * 60 * 1000;

/** 미리 단 표시 — `at`(기기 시각 ms)에 이미 있던 `requestId` 의 줄. */
export function existingRowMark(requestId: string, at: number): string {
  return `${EXISTING_PREFIX}${at}:${requestId}`;
}

function parseExistingRowMark(entry: string): { id: string; at: number } | null {
  if (!entry.startsWith(EXISTING_PREFIX)) return null;
  const rest = entry.slice(EXISTING_PREFIX.length);
  const colon = rest.indexOf(':');
  if (colon <= 0) return null;
  const at = Number(rest.slice(0, colon));
  const id = rest.slice(colon + 1);
  return Number.isFinite(at) && id !== '' ? { id, at } : null;
}

/** 미리 단 표시면 그 id, 아니면 null. */
export function existingRowMarkId(entry: string): string | null {
  return parseExistingRowMark(entry)?.id ?? null;
}

/**
 * 이 줄이 `at` 에 이미 있었나. 시각이 없거나 못 읽으면 있었다고 본다 — 다시 만든 줄은 늘 시각이 있다.
 * 서버 시각은 마이크로초(소수 6자리)까지 온다. 엔진마다 3자리 넘는 소수를 못 읽을 수 있어 잘라 읽는다.
 */
function existedBy(row: RequestRowRef, at: number): boolean {
  const created = row.created_at
    ? Date.parse(row.created_at.replace(/(\.\d{3})\d+/, '$1'))
    : Number.NaN;
  return Number.isNaN(created) || created <= at + EXISTING_ROW_CLOCK_SLACK_MS;
}

/** 표시 묶음 — 렌더마다 줄을 빨리 찾게 저장분을 한 번 풀어 둔다. */
export interface RowMarks {
  /** 저장분 그대로(최근이 앞). */
  entries: readonly string[];
  /** 줄 표시 · 옛 id 표시. */
  keys: ReadonlySet<string>;
  /** 미리 단 표시 — id → 적은 시각(ms). */
  existing: ReadonlyMap<string, number>;
}

export function toRowMarks(entries: readonly string[]): RowMarks {
  const keys = new Set<string>();
  const existing = new Map<string, number>();
  for (const entry of entries) {
    const mark = parseExistingRowMark(entry);
    if (mark === null) keys.add(entry);
    else existing.set(mark.id, Math.max(mark.at, existing.get(mark.id) ?? -Infinity));
  }
  return { entries, keys, existing };
}

export const EMPTY_ROW_MARKS: RowMarks = toRowMarks([]);

/** 이 줄에 표시가 있나 — 줄 표시, 옛 id 표시, 또는 이 줄이 이미 있던 때 미리 단 표시. */
export function hasRowMark(marks: RowMarks, row: RequestRowRef): boolean {
  if (marks.keys.has(requestRowKey(row)) || marks.keys.has(row.request_id)) return true;
  const at = marks.existing.get(row.request_id);
  return at !== undefined && existedBy(row, at);
}

/**
 * 받은 목록을 새로 받은 뒤 표시를 줄에 맞춘 새 저장분 — 바뀐 게 없으면 null.
 *
 * - 목록에 있는 줄의 표시는 그대로.
 * - 미리 단 표시 · 옛 id 표시는 그 id 의 줄이 처음 보이면 그 줄 표시로 바꾼다(가리키던 줄이 맞을 때만).
 * - 미리 단 표시는 아직 목록에 없으면 둔다 — 친구 삭제 직후 목록이 다시 오기 전에 지우면 방금 지운
 *   사람이 새 요청으로 다시 뜬다. 그 뒤에 만든 줄만 보이면 가리키던 줄은 이미 없으니 지운다.
 * - 줄 표시는 목록에 없어도 둔다 — 서로 추가로 목록에서 빠졌을 뿐일 수 있다. 같은 id 가 다른 시각으로
 *   보이면 그 줄은 지워지고 새로 만들어졌으니 지운다.
 * - 옛 id 표시는 그 id 의 줄이 없으면 지운다 — 옛 앱은 목록에 있던 줄에만 적었다.
 *
 * 순서: 저장 개수를 넘으면 뒤부터 빠지므로 남겨야 할 것을 앞에 둔다.
 *   1. 지금 목록에 있는 줄의 표시(묶인 미리 단 표시 · 옛 id 표시 포함) — 빠지면 그 사람이 다시 뜬다.
 *   2. 아직 목록에 안 보인 미리 단 표시 — 방금 친구 삭제한 사람. 다음 목록에서 1 로 옮겨 간다.
 *   3. 목록에 없는 줄 표시 — 서로 추가로 숨었거나 이미 지워진 줄. 넘치면 이것부터 빠진다.
 * 묶음 안에서는 원래 순서(최근이 앞) 그대로다. 같은 목록으로 다시 맞추면 바뀌는 게 없다(null).
 */
export function reconcileRowMarks(
  entries: readonly string[],
  received: readonly RequestRowRef[],
): string[] | null {
  const rows = new Map<string, RequestRowRef>();
  const live = new Set<string>();
  for (const row of received) {
    rows.set(row.request_id, row);
    live.add(requestRowKey(row));
  }
  const kept = new Set<string>();
  // 위 주석의 세 묶음 — 목록에 있는 줄 · 아직 못 본 미리 단 표시 · 목록에 없는 줄.
  const inList: string[] = [];
  const pending: string[] = [];
  const offList: string[] = [];
  const keep = (bucket: string[], entry: string) => {
    if (kept.has(entry)) return;
    kept.add(entry);
    bucket.push(entry);
  };
  for (const entry of entries) {
    if (live.has(entry)) {
      keep(inList, entry);
      continue;
    }
    const mark = parseExistingRowMark(entry);
    if (mark !== null) {
      const row = rows.get(mark.id);
      if (row === undefined) keep(pending, entry);
      else if (existedBy(row, mark.at)) keep(inList, requestRowKey(row));
      continue;
    }
    const sep = entry.lastIndexOf('@');
    if (sep > 0) {
      if (!rows.has(entry.slice(0, sep))) keep(offList, entry);
      continue;
    }
    const row = rows.get(entry);
    if (row !== undefined) keep(inList, requestRowKey(row));
  }
  const next = [...inList, ...pending, ...offList];
  const changed = next.length !== entries.length || next.some((entry, i) => entry !== entries[i]);
  return changed ? next : null;
}
