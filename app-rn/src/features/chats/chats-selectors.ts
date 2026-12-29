import { translate } from '@/features/i18n/language-store';
import { MODULE_STATUS, type ModuleStatus } from '@/features/module/types';
import { unreadForRow } from '@/features/notifications/unread-store';

import type { ChatRow } from './chats-model';

/**
 * Module-context gating for ChatsHome + the slide-up overlay, ported from
 * `ChatsHomeViewModel` (isSecretInboxEntryVisible — 모듈 꺼짐 배너는 2026-11-02 삭제) and
 * `ModuleStatusOverlay` (READY↔non-READY transitions). Pure + unit-tested.
 */

export function isModuleBonded(status: ModuleStatus): boolean {
  return status === MODULE_STATUS.ready;
}

/**
 * 모듈 시트는 **두 가지뿐**이다 — 붙었다 / 떨어졌다.
 *
 * ⚠️ 2026-08 목업으로 `'connecting'`("Loading Contacts...")을 넣었다가 뺐다
 * (사용자 제보: "Loading Contacts 박스가 시도때도 없이 나타난다"). 그 시트는
 * **정지 상태(off/error) → 연결 시도** 로 넘어가는 순간마다 떴는데,
 * `useSecretModuleBootstrap` 이 끊길 때마다 자동으로 다시 붙이기 때문에 BLE 가 조금만
 * 불안정해도 사용자가 아무것도 안 했는데 화면 아래에서 시트가 계속 튀어나왔다.
 * 진행 상황은 사용자가 **기다리는 것 말고 할 게 없는** 정보라 그만한 자리값이 없다.
 *
 * 지금 남은 둘은 사용자가 **행동을 바꿔야 하는** 사건이다: 붙었으면 비밀 대화를 볼 수
 * 있고, 떨어졌으면 못 본다. 진행 중 상태를 다시 넣고 싶으면 시트가 아니라 조용한
 * 표식(헤더 점 같은)으로 넣어라.
 */
export type OverlayTransition = 'attached' | 'detached' | null;

/** Which slide-up sheet (if any) a status change should trigger. */
export function resolveOverlayTransition(
  previous: ModuleStatus | null,
  current: ModuleStatus,
): OverlayTransition {
  if (previous === null) return null;
  const wasReady = previous === MODULE_STATUS.ready;
  const isReady = current === MODULE_STATUS.ready;
  if (wasReady && !isReady) return 'detached';
  if (!wasReady && isReady) return 'attached';
  // READY 를 넘나들지 않는 모든 이동(off→discovering→authenticating …)은 시트를
  // 띄우지 않는다. 붙는 중인지 실패했는지는 이 오버레이가 말할 일이 아니다.
  return null;
}

export interface ChatsTab {
  name: 'friends' | 'chats';
  label: string;
}

/** Figma 1275:6940 bottom bar order — Friends (left) → Chats (right). */
export const CHATS_TABS: ChatsTab[] = [
  { name: 'friends', label: 'Friends' },
  { name: 'chats', label: 'Chats' },
];

/** ChatsHome filter chips (legacy ChatsFilter: ALL / NORMAL / SECRET). */
export const CHATS_FILTER = {
  all: 'all',
  normal: 'normal',
  secret: 'secret',
} as const;
export type ChatsFilter = (typeof CHATS_FILTER)[keyof typeof CHATS_FILTER];

export interface ChatsFilterChip {
  filter: ChatsFilter;
  label: string;
  /** Secret chips are only offered while the module is attached. */
  secret: boolean;
}

/**
 * 탭 라벨은 **영어**다 (2026-08 리디자인 목업: `All / General / Secret`).
 *
 * 앱의 나머지 문구는 한국어인데 이 세 개만 갈리는 것은 의도된 것이다 — 친구 탭이
 * 같은 목업 계열에서 먼저 영어로 넘어갔고(`Contacts / Favorites / Requests`),
 * 두 탭이 나란히 붙어 있어 한쪽만 한국어면 같은 디자인으로 안 읽힌다.
 * 목록 안의 안내·배너·확인창은 그대로 한국어다(읽고 판단해야 하는 문장이라서).
 */
const FILTER_CHIPS: ChatsFilterChip[] = [
  { filter: CHATS_FILTER.all, label: 'All', secret: false },
  { filter: CHATS_FILTER.normal, label: 'General', secret: false },
  { filter: CHATS_FILTER.secret, label: 'Secret', secret: true },
];

/** 표시 언어가 한국어일 때의 칩 이름 (2026-10-23 한글 변환). */
const FILTER_CHIP_LABEL_KO: Record<ChatsFilter, string> = {
  [CHATS_FILTER.all]: '전체',
  [CHATS_FILTER.normal]: '일반',
  [CHATS_FILTER.secret]: '비밀',
};

/**
 * The secret chip appears only when the module is bonded (legacy ChatsFilterRow).
 * 라벨은 부르는 순간의 표시 언어로 고른다 — 호출부가 언어를 의존성에 넣어야 바로 바뀐다.
 */
export function visibleFilterChips(status: ModuleStatus): ChatsFilterChip[] {
  return FILTER_CHIPS.filter((chip) => !chip.secret || isModuleBonded(status)).map((chip) => ({
    ...chip,
    label: translate(chip.label, FILTER_CHIP_LABEL_KO[chip.filter]),
  }));
}

/** 배지에 숫자로 적는 최대치. 넘으면 `99+`(목업 실측 문구). */
export const UNREAD_BADGE_MAX = 99;

/** 안읽음 배지 문구. 0 이하는 호출부가 아예 안 그린다(빈 문자열을 돌려주지 않는다). */
export function unreadBadgeLabel(count: number): string {
  return count > UNREAD_BADGE_MAX ? `${UNREAD_BADGE_MAX}+` : String(count);
}

/**
 * 행 하나의 안읽음 수 — 서버 `unread_count`(영수증 기반, 재시작/오프라인 커버)와
 * 세션 로컬 추적분의 **max**. 합산하면 같은 메시지가 이중 계산된다(행 배지와 탭
 * 배지가 같은 규칙을 써야 둘이 어긋나지 않는다).
 */
export function rowUnreadCount(row: ChatRow, localCounts: Record<string, number>): number {
  return Math.max(row.unreadCount, unreadForRow(localCounts, row));
}

/**
 * 탭(All / General / Secret) 옆 배지 숫자 — 그 탭에 **실제로 보이는 행들의** 안읽음 합.
 *
 * 왜 화면이 아니라 여기인가: 뷰가 받는 `rows` 는 이미 활성 필터로 걸러진 배열이라
 * 다른 탭의 합을 낼 수 없다. 그래서 필터 이전의 전체 행을 들고 있는 화면 층
 * (`chats.tsx`)이 이 함수를 부른다. 각 탭의 합은 그 탭을 눌렀을 때 보게 될 목록과
 * 같은 `filterChatRows` 를 통과시켜 낸다 — 모듈이 꺼져 비밀방이 숨겨진 상태에서
 * Secret 배지만 숫자를 들고 있으면 "안 보이는데 안읽음이 있다" 가 된다.
 */
export function unreadCountByFilter(
  rows: ChatRow[],
  localCounts: Record<string, number>,
  opts?: { moduleReady?: boolean },
): Record<ChatsFilter, number> {
  const sum = (filter: ChatsFilter) =>
    filterChatRows(rows, filter, opts).reduce(
      (total, row) => total + rowUnreadCount(row, localCounts),
      0,
    );
  return {
    [CHATS_FILTER.all]: sum(CHATS_FILTER.all),
    [CHATS_FILTER.normal]: sum(CHATS_FILTER.normal),
    [CHATS_FILTER.secret]: sum(CHATS_FILTER.secret),
  };
}

export function filterChatRows(
  rows: ChatRow[],
  filter: ChatsFilter,
  opts?: { moduleReady?: boolean },
): ChatRow[] {
  // 보안 모듈이 연결돼 있지 않으면 비밀방(1:1·그룹)은 목록에서 아예 숨긴다 —
  // 존재 자체를 노출하지 않는 것이 제품 규칙(모듈 없인 진입도 표시도 불가).
  // 기본값 true 라 명시적으로 false 를 준 화면(chats 홈)에서만 적용된다.
  const moduleReady = opts?.moduleReady ?? true;
  // 레거시 패리티(ConversationsRemoteMappers.kt `secretVisible ?: true` →
  // ChatsHomeViewModel isVisibleInList): 서버가 `secret_visible=false` 를 명시한
  // 비밀 행은 어떤 필터에서도 숨긴다. null/미지정은 노출(레거시 기본 true).
  // 현 서버는 false 를 발행하지 않으므로(serialization.py: normal 외엔 None)
  // 오늘은 no-op 방어선이다 — 일반 행에는 절대 적용하지 않는다(레거시도 SECRET 한정).
  const listed = rows.filter(
    (row) => !(row.isSecret || row.isSecretGroup) || row.secretVisible !== false,
  );
  const visible = moduleReady
    ? listed
    : listed.filter((row) => !row.isSecret && !row.isSecretGroup);
  if (filter === CHATS_FILTER.normal) {
    return visible.filter((row) => !row.isSecret && !row.isSecretGroup);
  }
  if (filter === CHATS_FILTER.secret) {
    return visible.filter((row) => row.isSecret || row.isSecretGroup);
  }
  return visible;
}

/**
 * 방 → 로컬에서 마지막으로 주고받은 시각(ms). 모르면 null.
 *
 * 서버 `last_message_at` 만으로는 목록 순서가 안 움직인다 — E2EE 전송 경로
 * (`POST /messages/send`)는 봉투를 그대로 중계할 뿐 방의 `last_message_ts` 를
 * 갱신하지 않기 때문이다(비밀 단톡만 정렬 목적으로 따로 갱신한다). 그래서 **내가
 * 방금 보낸 메시지도, 방금 받은 메시지도** 목록 순서에 반영되지 않았다.
 * 구현은 `use-local-last-activity`.
 */
export type LocalActivityLookup = (row: ChatRow) => number | null;

/**
 * 최근 활동 순 정렬 (표준 채팅앱 UX — 최신 메시지 방이 상단).
 *
 * 기준은 **서버 값과 로컬 값 중 더 최신인 쪽**이다. 서버 `lastMessageAt` 은 ISO
 * string 이라 `Date.parse` 로 정규화한다 — `secret-group-chat-thread.tsx` 메시지
 * sort 와 같은 문자열-포맷 지옥(Python isoformat vs JS toISOString)을 피하려면
 * 반드시 거쳐야 한다. 둘 다 없는 방(메시지가 아직 없는 방)은
 * `NEGATIVE_INFINITY` 로 자연스럽게 맨 아래로 간다.
 */
export function sortChatRowsByRecent(
  rows: ChatRow[],
  localActivityAt: LocalActivityLookup = () => null,
): ChatRow[] {
  return [...rows].sort(
    (a, b) => rowActivityAt(b, localActivityAt) - rowActivityAt(a, localActivityAt),
  );
}

/** 방 하나의 정렬 기준 시각(ms). 없으면 `NEGATIVE_INFINITY` — 맨 아래로. */
export function rowActivityAt(row: ChatRow, localActivityAt: LocalActivityLookup): number {
  const server = row.lastMessageAt !== null ? Date.parse(row.lastMessageAt) : Number.NaN;
  const local = localActivityAt(row);
  const candidates = [server, local].filter((v): v is number => v !== null && Number.isFinite(v));
  return candidates.length === 0 ? Number.NEGATIVE_INFINITY : Math.max(...candidates);
}

/**
 * 고정 방을 위로 올린 정렬.
 *
 * 두 그룹으로 나뉜다:
 *   - 고정된 방 — 나중에 고정한 방이 위(`pinned` 값이 클수록 최근). 고정 그룹 안에서는
 *     새 메시지가 와도 순서가 안 바뀐다. 사용자가 직접 정한 자리라서, 메시지 때문에
 *     움직이면 "고정" 이라는 말과 어긋난다.
 *   - 나머지 — 기존대로 최근 활동 순.
 *
 * `pinned` 는 로컬 스토어(`pinned-conversations-store`)의 Record 그대로 — 키는
 * bare id 가 아니라 `ChatRow.rowKey`(`종류:id`)다. 같은 상대의 일반/비밀 1:1 이
 * id 를 공유하므로, id 로 매치하면 한쪽만 고정해도 두 행이 같이 고정 그룹으로 올라갔다.
 */
export function sortChatRowsWithPins(
  rows: ChatRow[],
  pinned: Record<string, number>,
  localActivityAt: LocalActivityLookup = () => null,
): ChatRow[] {
  const pinnedRows: ChatRow[] = [];
  const rest: ChatRow[] = [];
  for (const row of rows) {
    if (row.rowKey in pinned) pinnedRows.push(row);
    else rest.push(row);
  }
  pinnedRows.sort((a, b) => (pinned[b.rowKey] ?? 0) - (pinned[a.rowKey] ?? 0));
  return [...pinnedRows, ...sortChatRowsByRecent(rest, localActivityAt)];
}
