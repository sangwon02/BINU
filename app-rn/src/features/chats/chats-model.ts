import { z } from 'zod';

import { conversationSummarySchema, type ConversationSummary } from '@/api/schemas/conversations';
import { translate, type Translate } from '@/features/i18n/language-store';

import { isHiddenPreview, isSecretShortcutPreview, listPreviewText } from './list-preview-text';
import { SECRET_OWNER_ROLE, secretOwnerRole } from './secret-room-owner';

/**
 * Pure ChatsHome data shaping, ported from `ChatsHomeViewModel` /
 * `ConversationSummary` (UI). Kept React-free so it is unit-testable without
 * rendering (the RNTL + React 19 stack can't render components — see #16).
 */

export interface ChatRow {
  id: string;
  /**
   * 목록 **행** 의 고유 키 — `chatRowKey` 로 파생한 `종류:id` 복합키.
   *
   * `id`(=conversation_id) 만으로는 행이 유일하지 않다: 일반 1:1 과 비밀 1:1 은
   * 서버 방 개념이 없어 둘 다 **상대 username** 을 id 로 쓴다(`use-local-normal-
   * conversations` / `use-local-secret-conversations`). 같은 상대와 두 방이 있으면
   * FlatList 중복 키 경고(로드맵 2026-08-07 §4 `.$bobb`)가 나고, id 를 키로 쓰는
   * 고정·연속탭 가드가 두 방을 한 방으로 취급했다. 행 단위 상태(FlatList 키, 고정,
   * navigate-once)는 전부 이 키를 쓴다.
   *
   * ⚠️ 비밀번호 잠금(`room-lock-store`)은 **여기 안 탄다** — PIN 은 방 화면 게이트
   * (`RoomPinGate`/`SecretModuleGate`)가 라우트의 bare conversationId 축으로 걸고
   * 검사하므로, 목록도 같은 축(`id`)으로 읽어야 표식과 실제 잠금이 일치한다.
   */
  rowKey: string;
  title: string;
  preview: string;
  /** 미리보기가 가려진 보호 글(일반 1:1 모듈 보호) — 목록이 앞에 자물쇠 아이콘을 붙인다. */
  previewHidden?: true;
  /** 미리보기가 비밀채팅 바로가기 카드 — 문구의 🔒 이모지를 떼고 목록이 자물쇠 아이콘을 붙인다. */
  previewLock?: true;
  timeLabel: string;
  unreadCount: number;
  /** 1:1 secret room (E2EE via module ROOM_OPEN). */
  isSecret: boolean;
  /** MLS-lite secret group room (§3). Separate wire format from `isSecret`. */
  isSecretGroup: boolean;
  /** Group room (#17): shown in the NORMAL tab with a member count. */
  isGroup: boolean;
  /** Group member count for the row badge, or null for 1:1 rooms. */
  memberCount: number | null;
  /** Raw ISO 8601 of last-message-at for sorting. null when no messages yet. */
  lastMessageAt: string | null;
  /** 1:1 방의 상대 username (그룹이면 null) — 목록 아바타 이미지 조회용. */
  peerUsername: string | null;
  /**
   * 방장(생성자) username. 서버 `owner_username` 은 type='group' 행(비밀 그룹
   * sg_ 포함)에만 실려 온다 — P2-CD 이후 서버는 비밀 1:1 방 자체를 목록에
   * 반환하지 않는다(serialization.py 는 group 외 owner_username=None). 비밀 1:1
   * 은 로컬 파생이 방 기록의 `createdBy`(=실제로 그 방을 만든 쪽)를 채운다
   * (use-local-secret-conversations) — 상대가 만든 방이면 상대 username 이 온다.
   * 기록이 없어 생성자를 모르면 null.
   */
  ownerUsername: string | null;
  /**
   * 화면에 보여 줄 방장 이름 — 닉네임이 있으면 닉네임, 없으면 username.
   *
   * ⚠️ `ownerUsername` 을 그대로 그리면 안 된다 (2026-08-17). 서버가 발급하는
   * username 은 `uxe99po2s1p6x` 같은 난수라 사람이 읽을 수 없다. 목록 배지에
   * 그게 그대로 찍히고 있었다.
   *
   * 이 값은 **화면 층이 채운다** — 닉네임 출처(친구 캐시)는 이 순수 모델이 접근할
   * 수 없기 때문이다. 못 채우면 null/미지정이고, 그리는 쪽이 `ownerUsername` 으로
   * 떨어진다(모르는 사람이면 난수라도 없는 것보다 낫다).
   *
   * 선택 필드다 — 이 값을 모르는 호출부(테스트 픽스처 · 로컬 파생 요약)가 많고,
   * 없을 때의 동작이 이미 정의돼 있다(username 폴백).
   */
  ownerLabel?: string | null;
  /** 내가 이 방의 방장인가. `ownerUsername` 을 모르면 false. */
  isOwnedByMe: boolean;
  /**
   * 서버 `secret_visible` — 레거시 SECRET 행 노출 판정(ConversationsRemoteMappers.kt
   * `secretVisible ?: true`). `false` 인 비밀 행만 `filterChatRows` 가 숨기고,
   * null/미전달(로컬 파생 요약 포함)은 노출이다. 현 서버는 false 를 발행하지 않아
   * 오늘은 항상 노출 — 계약 패리티 방어선으로만 존재한다. optional 인 이유:
   * 테스트/로컬 파생처의 기존 ChatRow 리터럴을 깨지 않기 위해(미지정 = 노출).
   */
  secretVisible?: boolean | null;
}

/** 목록 날짜의 월 표기 — 목업이 대문자 세 글자(`AUG 22, 2026`)로 그렸다. */
const MONTH_ABBR = [
  'JAN',
  'FEB',
  'MAR',
  'APR',
  'MAY',
  'JUN',
  'JUL',
  'AUG',
  'SEP',
  'OCT',
  'NOV',
  'DEC',
] as const;

/**
 * 목록 오른쪽 위 시각 — **오늘이면 HH:MM, 그 외에는 `AUG 22, 2026`**. 둘 다
 * DEVICE-LOCAL 타임존이다.
 *
 * 서버는 last_message_at 을 UTC ISO(예: `…T05:30:00Z`)로 내려준다. 옛 구현은
 * 문자열에서 HH:MM 을 정규식으로 그대로 뽑아 **타임존 변환을 건너뛰어** 목록에
 * UTC 시각(05:30)이 그대로 떴다 — 채팅방 버블은 `formatMessageTime` 이 `new Date`
 * 로컬 변환을 하는데 목록만 어긋난 것. 여기서도 `new Date().getHours()` 로 기기
 * 로컬(한국이면 KST=UTC+9)로 변환해 방/목록 시각을 일치시킨다.
 *
 * ⚠️ 2026-08 리디자인 목업은 **모든 행을 날짜**로 그렸지만(플레이스홀더 데이터라
 * 전부 같은 날이다) 오늘 온 대화의 시각까지 날짜로 덮으면 "방금 온 것"과 "아침에
 * 온 것"이 화면에서 구분되지 않는다. 그래서 날짜 서체·대문자 표기는 목업대로 두고
 * **오늘만 시각**으로 남겼다 (2026-08-23 사용자 결정).
 *
 * `now` 는 테스트용 주입점이다 — 기본값은 호출 시점의 현재 시각이라 화면 코드는
 * 그대로 한 인자로 부른다.
 */
export function formatTimeLabel(iso: string | null, now: Date = new Date()): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) {
    const hh = date.getHours().toString().padStart(2, '0');
    const mm = date.getMinutes().toString().padStart(2, '0');
    return `${hh}:${mm}`;
  }
  // 일(day)은 두 자리로 채운다 — 목업의 `AUG 22, 2026` 은 폭이 고정된 표기라
  // 한 자리 날짜(`AUG 3`)가 섞이면 오른쪽 정렬된 열이 들쭉날쭉해진다.
  const dd = date.getDate().toString().padStart(2, '0');
  return `${MONTH_ABBR[date.getMonth()]} ${dd}, ${date.getFullYear()}`;
}

/**
 * 행 키 파생 — `종류:id`. 병합 dedup(`mergeServerAndLocalConversations` 의
 * `${type}:${conversation_id}`)과 같은 정신으로, 목록에 남는 행의 (종류, id) 조합이
 * 유일하다는 사실을 그대로 키로 옮긴 것이다. 순수 함수라 뷰 밖(정렬·가드)에서도
 * 같은 키를 재계산할 수 있다.
 */
export function chatRowKey(
  row: Pick<ChatRow, 'id' | 'isSecret' | 'isSecretGroup' | 'isGroup'>,
): string {
  const kind = row.isSecret
    ? 'secret'
    : row.isSecretGroup
      ? 'sg'
      : row.isGroup
        ? 'group'
        : 'normal';
  return `${kind}:${row.id}`;
}

/**
 * 이 행에 **상대 모듈 표식**을 그릴지, 그린다면 어느 상대를 지켜볼지.
 *
 * 반환값은 `peer-module-presence` 의 `authorId` 축 — 서버가 `revoke_kauthor` /
 * `restore_kauthor` 의 `author_id` 에 싣는 값이자 JWT `sub` 이고, 이 앱에서는 곧
 * username 이다(서버 `serialize_friend_summary` 가 `user_id = username` 으로 내려주므로
 * 친구 프로필의 `friendId` 와도 같은 값이다). 1:1 행은 `peerUsername` 이 그 값이고,
 * 로컬 파생 행은 `conversation_id` 자체가 peerUserId 라 폴백으로 쓴다.
 *
 * ## 왜 비밀 1:1 만인가
 *
 * - **일반 채팅**: 모듈이 관여하지 않는다. 표식을 달면 "이 대화도 모듈이 필요하다" 는
 *   거짓 신호가 되고, 상대가 자석을 떼면 멀쩡히 되는 일반 대화가 잠긴 것처럼 보인다.
 * - **그룹 · 비밀 그룹**: 상대가 N 명이라 "상대 모듈" 이라는 단수가 성립하지 않는다.
 *   한 명분 점을 그리면 누구 것인지 알 수 없고, 전원 합산은 이 스토어(peer 축 1:1)에
 *   있는 정보가 아니다.
 *
 * null 이면 표식 없음. 순수 함수라 뷰 밖에서도 같은 판정을 재계산할 수 있다.
 */
export function peerModuleRowAuthorId(
  row: Pick<ChatRow, 'id' | 'isSecret' | 'isSecretGroup' | 'isGroup' | 'peerUsername'>,
): string | null {
  if (!row.isSecret || row.isSecretGroup || row.isGroup) return null;
  const authorId = row.peerUsername ?? row.id;
  return authorId === '' ? null : authorId;
}

/**
 * @param t 표시 언어 — 비밀방 미리보기 문구에만 쓴다. 화면은 `useT()` 의 `t` 를 넘겨 언어가
 *   바뀌면 행을 다시 만든다(안 넘기면 부르는 순간의 언어).
 */
export function toConversationRow(
  summary: ConversationSummary,
  currentUserId?: string,
  t: Translate = translate,
): ChatRow {
  const others = summary.participant_user_ids.filter((id) => id !== currentUserId);
  const title = summary.title?.trim() || others.join(', ') || summary.conversation_id;
  const type = summary.type.toLowerCase();
  // 비밀 그룹 판정 · **id 접두가 정본** (2026-08-06 실기기). 서버는 비밀 그룹도
  // 정상 그룹과 같은 `POST /conversations/group` 으로 만들어 type='group' 으로
  // 내려준다 — type 만 보면 비밀 그룹이 목록의 비밀 카테고리에서 통째로 사라진다
  // (방을 만든 본인도 자기 방을 못 찾았다). 접두는 데이터 자체에 박혀 있어
  // 서버 스키마·화면 상태와 무관하다 (라우트·수신 라우팅과 같은 기준).
  const isSecretGroup = type === 'secret_group' || summary.conversation_id.startsWith('sg_');
  const isGroup = type === 'group' && !isSecretGroup;
  const isSecretRoom = type === 'secret' || isSecretGroup;
  const shortcut = !isSecretRoom && isSecretShortcutPreview(summary.last_message_preview);
  return {
    id: summary.conversation_id,
    rowKey: chatRowKey({
      id: summary.conversation_id,
      isSecret: type === 'secret',
      isSecretGroup,
      isGroup,
    }),
    title,
    // 비밀방 프리뷰는 서버가 "[Encrypted message]" 류 암호문 자리표시자를
    // 내려보낸다 — 목록에서는 사람이 읽는 안내 문구로 교체한다.
    // 일반방 미리보기는 저장 원문이라 봉투(타이머 · 답장 · 미디어 · 카드)가 실려 있다 —
    // 말풍선과 같은 디코더로 벗겨 사람이 읽는 한 줄로 만든다(`listPreviewText`).
    preview: isSecretRoom
      ? t('This is a secured message room.', '보안화된 메세지 방입니다.')
      : shortcut
        ? listPreviewText(summary.last_message_preview).replace(/^🔒\s*/u, '')
        : listPreviewText(summary.last_message_preview),
    ...(!isSecretRoom &&
      isHiddenPreview(summary.last_message_preview) && { previewHidden: true as const }),
    ...(shortcut && { previewLock: true as const }),
    timeLabel: formatTimeLabel(summary.last_message_at ?? null),
    unreadCount: summary.unread_count,
    isSecret: type === 'secret',
    isSecretGroup,
    isGroup,
    memberCount:
      isGroup || isSecretGroup
        ? (summary.member_count ?? summary.participant_user_ids.length)
        : null,
    lastMessageAt: summary.last_message_at ?? null,
    peerUsername: isGroup || isSecretGroup ? null : (others[0] ?? null),
    ownerUsername: summary.owner_username ?? null,
    // 닉네임은 화면 층이 채운다 (필드 주석 참고). 여기서는 자리만 만든다.
    ownerLabel: null,
    // 비밀 1:1 은 같은 상대와도 방이 여러 개라 "내가 만든 방"인지가 목록에서
    // 유일한 구분점이 된다 — 대소문자 무시 비교는 secretOwnerRole 과 동일 규율.
    isOwnedByMe: secretOwnerRole(summary.owner_username, currentUserId) === SECRET_OWNER_ROLE.mine,
    secretVisible: summary.secret_visible ?? null,
  };
}

/**
 * 1:1 행의 제목이 상대 username 그대로면 표시명으로 바꾼다 (2026-10-27).
 *
 * 로컬 1:1 행은 친구(+ 한쪽으로 추가한 사람)면 닉네임 제목을 받지만, 모르는 사람이 먼저 보낸
 * 방은 제목이 내부 아이디("u" + 12자)다(`use-local-normal-conversations` 의 둘째 루프). 이 순수
 * 모델은 친구 캐시 · 앱 공용 저장소에 접근할 수 없어 화면 층이 리졸버(`useUserDisplayName`)를
 * 넘긴다 — `ownerLabel` 과 같은 분담이다.
 *
 * 그룹 · 비밀 그룹은 손대지 않는다(제목이 방 이름이다). 제목이 이미 username 과 다르면(서버 ·
 * 친구 목록이 채운 닉네임) 그대로 둔다. 리졸버도 못 찾으면(같은 값) 행을 그대로 돌려준다 —
 * 같은 참조라 메모한 목록이 쓸데없이 다시 그려지지 않는다.
 */
export function withPeerDisplayTitle(
  row: ChatRow,
  resolveName: (username: string) => string,
): ChatRow {
  if (row.isGroup || row.isSecretGroup) return row;
  const peer = row.peerUsername;
  if (peer === null || peer === '' || row.title !== peer) return row;
  const name = resolveName(peer);
  return name !== '' && name !== peer ? { ...row, title: name } : row;
}

/**
 * Parse a `GET /conversations` array with PER-ITEM safeParse so one malformed
 * row never throws the whole list away (Reviewer-1 guidance).
 */
export function parseConversationList(raw: unknown): ConversationSummary[] {
  if (!Array.isArray(raw)) return [];
  const out: ConversationSummary[] = [];
  for (const item of raw) {
    const result = conversationSummarySchema.safeParse(item);
    if (result.success) out.push(result.data);
  }
  return out;
}

export const messageRequestSchema = z.object({
  id: z.string(),
  title: z.string(),
  preview: z.string().default(''),
});
export type MessageRequest = z.infer<typeof messageRequestSchema>;

/** Per-item safeParse so an unknown pending-item kind is skipped, not fatal. */
export function parseMessageRequests(raw: unknown): MessageRequest[] {
  if (!Array.isArray(raw)) return [];
  const out: MessageRequest[] = [];
  for (const item of raw) {
    const result = messageRequestSchema.safeParse(item);
    if (result.success) out.push(result.data);
  }
  return out;
}
