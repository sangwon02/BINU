/**
 * Pure model for the E2EE 일반 채팅 thread (Phase 1 M9 · B2). React/IO free
 * so it is unit-testable without the RNTL renderer — mirrors the shape of
 * `chat-room-model.ts` but for the crypto-piped normal path (G2 의 `useNormalConversation`
 * 이 내려주는 메시지 스트림 위에서 얹혀 동작한다).
 *
 * 기존 `chat-room-model.ts` 의 `ChatMessage` 는 서버 REST/WS 필드가 그대로 노출된
 * 리치 타입이다. 여기서 다루는 `NormalMessage` 는 G1/G2 계약으로 정규화된
 * 얇은 뷰 타입 — 파이프라인이 발신 상태(pending/sent/delivered/read/failed) 를
 * 이미 계산해 주므로 UI 는 그 값만 소비한다.
 *
 * 이 모듈은 다음을 담당한다:
 *   • 메시지별 액션 옵션 계산 (`messageOptions`) — 발신자 라벨 노출 여부, 재시도
 *     가능 여부, 로컬 삭제 가능 여부.
 *   • 발신 상태 상수 (`NORMAL_MESSAGE_STATUS`) — 컴포넌트/테스트에서 문자열
 *     오탈자 없이 상태를 비교.
 *   • 시각적 시간 라벨 (`formatNormalMessageTime`) — chat-room-model 의 규칙을
 *     그대로 따라 "방금 전" / "h:mm AM/PM" 표기.
 */

import { translate } from '@/features/i18n/language-store';

import { formatClockTime } from './chat-room-model';

/**
 * 발신 상태 리터럴 union. G2 `useNormalConversation` 이 메시지마다 붙여 내려주는
 * 값과 1:1 매핑되며, 새 상태가 추가되면 여기서만 확장한다 (enum 금지 · interface
 * 규율).
 */
export type NormalMessageStatus = 'pending' | 'sent' | 'delivered' | 'read' | 'failed';

export const NORMAL_MESSAGE_STATUS: {
  readonly pending: 'pending';
  readonly sent: 'sent';
  readonly delivered: 'delivered';
  readonly read: 'read';
  readonly failed: 'failed';
} = {
  pending: 'pending',
  sent: 'sent',
  delivered: 'delivered',
  read: 'read',
  failed: 'failed',
};

/**
 * E2EE 일반 채팅 메시지의 뷰 계약. 파이프라인/스토어 계층이 이 형태로 내려주고,
 * UI 는 이 필드만 소비한다 — 서버 리치 필드(REST `MessageResponse` 등)는 여기서
 * 다시 열지 않는다. `bodyText` 는 이미 복호화된 평문이다 (E2EE 파이프라인이
 * 처리한 뒤 상태로 보관하므로 여기 UI 는 다시 복호화하지 않는다).
 */
export interface NormalMessage {
  /** 서버 message_id 또는 로컬 옵티미스틱 id (`local-…`). */
  messageId: string;
  /** 발신자 사용자 id (case-insensitive 비교로 selfId 와 매칭). */
  senderId: string;
  /** 표시용 라벨 — 없으면 senderId 로 폴백해 렌더한다. */
  senderLabel?: string | null;
  /** 이미 복호화된 평문 본문 — UI 는 그대로 표시한다. */
  bodyText: string;
  /**
   * 정렬/표시용 epoch millis. G2 파이프라인이 서버 created_at 또는 옵티미스틱
   * 로컬 시각을 여기 얹어 준다.
   */
  timestamp: number;
  /** 발신 상태 (버블 하단 아이콘·재시도 노출 조건). */
  status: NormalMessageStatus;
  /**
   * 실패 사유 — `status === 'failed'` 일 때만 채워진다. DAO 의 `error_message` 를
   * 그대로 들고 온다.
   *
   * ⚠️ 이 문자열은 말풍선 아래에 **그대로 렌더된다.** 여기에 계정 아이디·토큰·서버
   * 원문을 담지 마라(발신 경로가 사용자에게 보일 문장만 넣는다).
   */
  errorMessage?: string;
  /**
   * 작성자 키가 없어 열 수 없는 잠금 상태 — 세팅되어 있으면 UI 는 🔒 placeholder 표시.
   * 비밀 채팅(K_author 부재 · 자석 뗌 · 방 나감)과, 일반 1:1 모듈 보호(2026-11-01 · 작성자 모듈이
   * 떨어져 있어 키를 못 받음 · `normal-sealed-present`) 둘 다 쓴다.
   */
  lockedByAuthorId?: string;
  /**
   * 일반 1:1 모듈 보호 — 보호된 작성자의 글(열렸든 잠겼든 깨졌든). 인용 · 댓글 스냅샷을 비우고 검색 ·
   * 미디어 디스크 캐시에서 뺀다. 아래 `sealed*` 는 원시 값만 — 행 얕은 비교가 그대로 먹게.
   */
  protectedAuthor?: true;
  /** 봉인 종류(보통 · 수정 · 댓글) — 잠겨도 수정본 · 댓글인지 안다. */
  sealedKind?: 'msg' | 'edit' | 'comment';
  /** 수정 · 댓글의 대상 메시지 id. */
  sealedTargetId?: string;
  /** 보호 표시 봉투가 깨졌다(보낸 사람이 봉투 작성자와 다름 · 형식 이상). */
  sealedBroken?: true;
}

/**
 * 버블 렌더링 옵션 — `NormalChatThread` 의 순수 로직만 담고 있어 오프-render
 * 유닛 테스트가 가능하다 (RNTL 없이 검증 가능).
 */
export interface NormalRoomMessageOptions {
  /** 상대 메시지에만 발신자 이름을 노출 (내 메시지는 위치·색으로 구분). */
  showSenderName: boolean;
  /** 모든 버블에 timestamp 를 표시할지. Phase 1 은 상수 true — 정책 훅은 후속. */
  showTimestamp: boolean;
  /** `failed` 상태에서만 재시도 액션을 노출. */
  canRetry: boolean;
  /**
   * 내가 보낸 메시지에 한해 로컬 삭제 액션 노출. Phase 1 은 로컬-only 삭제
   * (peer 브로드캐스트는 G2 pipeline 대상이 아니다).
   */
  canDelete: boolean;
}

/** 대소문자 무시 비교로 self 메시지 여부 판단 (`chat-room-model.isMine` 파리티). */
export function isMineNormal(senderId: string, selfId: string): boolean {
  if (!senderId || !selfId) return false;
  return senderId.toLowerCase() === selfId.toLowerCase();
}

/**
 * 메시지 하나에 대한 액션 옵션을 계산한다 (pure). 뷰는 이 결과만 보고 렌더
 * 분기를 결정 — 테스트가 각 flag 를 독립적으로 확인할 수 있다.
 */
export function messageOptions(message: NormalMessage, selfId: string): NormalRoomMessageOptions {
  const mine = isMineNormal(message.senderId, selfId);
  return {
    showSenderName: !mine,
    showTimestamp: true,
    canRetry: message.status === NORMAL_MESSAGE_STATUS.failed,
    canDelete: mine,
  };
}

/** 말풍선 묶음 판정이 보는 두 값 — 보낸 사람과 시각. */
export type BubbleGroupKey = Pick<NormalMessage, 'senderId' | 'timestamp'>;

/**
 * 두 말풍선이 **같은 묶음**인가 — 카톡처럼 같은 사람이 **같은 날 · 같은 분(HH:mm)** 에 이어 보낸
 * 것끼리 묶는다(2026-10-23).
 *
 * 예전 묶음은 보낸 사람만 봤다. 그래서 같은 사람이 몇 시간에 걸쳐 보낸 말풍선이 한 묶음이 되어
 * 상대 쪽은 시각이 맨 끝에 한 번만 남았고, 내 쪽은 묶음과 상관없이 말풍선마다 시각이 붙었다
 * (사용자 제보: "내 메시지 옆에 시간이 한 번만 떠야 하는데 계속 떠 있다").
 *
 * 묶음 하나에 붙는 것: 보낸이 이름 · 아바타 · 위 여백은 첫 말풍선({@link isBubbleGroupHead}),
 * 시각은 마지막 말풍선({@link isBubbleGroupTail}) — 내 것 · 상대 것 모두. 안읽음 수와 보내는 중 ·
 * 실패 표시는 묶음과 상관없이 말풍선마다 붙는다(호출부).
 */
export function sameBubbleGroup(a: BubbleGroupKey, b: BubbleGroupKey): boolean {
  if (a.senderId.toLowerCase() !== b.senderId.toLowerCase()) return false;
  return sameLocalMinute(a.timestamp, b.timestamp);
}

/**
 * 기기 시간대로 같은 날 · 같은 시 · 같은 분인가 — 말풍선 시각 라벨(`formatNormalMessageTime`)과
 * 같은 축이라, 라벨이 같은 두 말풍선만 같은 묶음이 된다.
 *
 * 60초 이상 떨어졌으면 바로 다른 분이다 — 서머타임이 끝나는 날에는 같은 "01:30" 이 한 시간
 * 간격으로 두 번 온다. 시각이 숫자가 아니면(NaN) 묶지 않는다.
 */
export function sameLocalMinute(a: number, b: number): boolean {
  if (!(Math.abs(a - b) < 60_000)) return false;
  const da = new Date(a);
  const db = new Date(b);
  return (
    da.getFullYear() === db.getFullYear() &&
    da.getMonth() === db.getMonth() &&
    da.getDate() === db.getDate() &&
    da.getHours() === db.getHours() &&
    da.getMinutes() === db.getMinutes()
  );
}

/**
 * 카톡식 아바타 표시 규칙 — 상대 메시지의 **묶음 첫 버블**에만 아바타를 그린다.
 *
 * `olderNeighbor` 는 시간상 바로 앞(더 오래된) 메시지. 화면은 inverted FlatList 라
 * 표시 배열에서는 `data[index + 1]` 이 그 자리다.
 *
 * 내 메시지엔 아바타를 안 붙인다(카톡 동일). 묶음의 두 번째 이후 버블도 안 붙이되,
 * 호출부는 같은 폭의 빈 자리를 남겨야 버블이 들쭉날쭉해지지 않는다.
 */
export function showsBubbleAvatar(
  message: BubbleGroupKey,
  olderNeighbor: BubbleGroupKey | null | undefined,
  selfId: string,
): boolean {
  if (isMineNormal(message.senderId, selfId)) return false;
  return isBubbleGroupHead(message, olderNeighbor);
}

/**
 * 묶음의 **첫** 버블인가 — 보낸 사람이나 분이 바뀌는 자리({@link sameBubbleGroup}).
 *
 * {@link showsBubbleAvatar} 가 이미 이 판정을 하고 있었지만 "내 메시지는 무조건
 * false" 가 섞여 있어서 아바타 말고는 쓸 수 없었다. 2026-08-31 목업이 묶음 단위로
 * 정하는 것이 셋으로 늘면서(아바타 · 보낸이 이름 · 묶음 사이 여백) 판정만 떼어냈다.
 *
 * 내 메시지에도 참이다 — 묶음 사이 여백은 양쪽에 똑같이 필요하다.
 */
export function isBubbleGroupHead(
  message: BubbleGroupKey,
  olderNeighbor: BubbleGroupKey | null | undefined,
): boolean {
  if (!olderNeighbor) return true;
  return !sameBubbleGroup(message, olderNeighbor);
}

/**
 * 묶음의 **마지막** 버블인가 — 시각을 붙일 자리다(내 것 · 상대 것 모두).
 *
 * 카톡처럼 시각은 묶음마다 한 번, 마지막 말풍선 옆에만 찍는다(상대는 오른쪽, 나는
 * 왼쪽). 예전에는 모든 말풍선에 시각이 붙어서, 같은 사람이 세 줄 보내면 같은 시각이
 * 세 번 반복됐다.
 *
 * `newerNeighbor` 는 시간상 바로 뒤(더 최근) 메시지. 화면이 inverted FlatList 라
 * 표시 배열에서는 `data[index - 1]` 이 그 자리다 — {@link showsBubbleAvatar} 가 쓰는
 * `data[index + 1]` 과 **반대쪽**이니 헷갈리지 마라.
 */
export function isBubbleGroupTail(
  message: BubbleGroupKey,
  newerNeighbor: BubbleGroupKey | null | undefined,
): boolean {
  if (!newerNeighbor) return true;
  return !sameBubbleGroup(message, newerNeighbor);
}

/**
 * 버블 시각 라벨 — `chat-room-model.formatMessageTime` 파리티. `null` 은
 * 옵티미스틱(전송 확정 전) 을 뜻해 "방금 전" 을 반환한다.
 */
export function formatNormalMessageTime(timestamp: number | null | undefined): string {
  if (timestamp == null) return translate('Just now', '방금 전');
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '';
  return formatClockTime(date.getHours(), date.getMinutes());
}

/**
 * 목록 정렬 (오름차순, 오래된 것 → 최근). timestamp tie-break 은 messageId
 * 사전순 — reversed FlatList 렌더링과 결합해 최신이 위로 붙는다.
 */
export function sortNormalMessages(messages: NormalMessage[]): NormalMessage[] {
  return [...messages].sort((a, b) => {
    if (a.timestamp !== b.timestamp) return a.timestamp - b.timestamp;
    if (a.messageId === b.messageId) return 0;
    return a.messageId < b.messageId ? -1 : 1;
  });
}
