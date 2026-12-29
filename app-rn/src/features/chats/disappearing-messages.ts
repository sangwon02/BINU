import { useCallback } from 'react';

import { postSignalRequest, usePostSignal } from '@/api/hooks/useMessages';
import { isGroupConversationId } from '@/crypto/group/group-identity';
import { useAuthStore } from '@/store/auth-store';

import { deleteEditRows } from './edit-row-cascade';
import { useNormalGroupStore } from './normal-group-store-instance';
import { useNormalSignalMessageStore } from './normal-signal-message-store-instance';
import { useSecretGroupMessageStore } from './secret-group-message-store-instance';
import { useSecretSignalMessageStore } from './secret-signal-message-store-instance';

/** 사라지는 메시지 시그널 타입. 서버는 payload 를 그대로 방 참여자에게 흘린다. */
export const DISAPPEAR_SIGNAL = 'disappear';

/**
 * 사라지는 메시지 — 보낸 뒤 N 초가 지나면 **양쪽에서 로컬 삭제**된다.
 *
 * ## 왜 시그널인가
 *
 * 서버는 본문을 저장하지 않는다(무저장 relay). 그래서 "N 초 뒤 지워라" 를 서버가
 * 대신 해 줄 수 없고, 양쪽 기기가 각자 타이머를 건다. 보내는 쪽은 보낸 시점 기준,
 * 받는 쪽은 받은 시점 기준 — 두 타이머는 독립이고 시작점이 다르다.
 *
 * ## 한계 (알고 쓴다)
 *
 * `setTimeout` 은 JS 런타임 수명까지다. 앱을 껐다 켜면 예약이 사라져 그 메시지는
 * 남는다. 타이머 영속화는 별건이고, 지금은 "앱이 살아 있는 동안" 을 보장한다.
 * (재시작을 살아남는 예약은 3초펑 경로의 `ttl-schedule.ts` 가 따로 갖고 있다.)
 *
 * ## 어느 저장소를 지우나
 *
 * 로컬 저장소가 넷으로 갈린다.
 *   - 비밀 1:1   → `useSecretSignalMessageStore`
 *   - 일반 1:1   → `useNormalSignalMessageStore`
 *   - 일반 그룹  → `useNormalGroupStore` (`normal_group_messages`)
 *   - 비밀 그룹  → `useSecretGroupMessageStore` (P2-E · 정상 그룹과 파일·Map 분리)
 *
 * 그룹 경로에서 `is_secret` 로 두 그룹 저장소 중 하나를 고르지 않는다 — 구버전
 * 발신자는 이 필드를 안 싣고 그때 기본값이 비밀(true)이라, 그걸 믿으면 일반 그룹을
 * 놓친다. 없는 행 삭제는 어느 저장소에서도 idempotent no-op 이라 그룹 저장소
 * **둘 다** 지우는 쪽이 싸다.
 *
 * 예전엔 수신측이 **비밀 저장소만** 지워서 일반 1:1 에서 아무 일도 안 일어났고
 * (`is_secret` 으로 고쳤다), 그 다음엔 1:1 저장소 **둘만** 봐서 그룹에서 지울 행을
 * 못 찾았다. 타이머는 도는데 말풍선도 DB row 도 그대로 남아, 사용자만 사라진 줄
 * 알고 있었다 — 사라지는 메시지에서 이건 그냥 버그가 아니라 프라이버시 사고다.
 */
export interface DisappearPayload {
  seconds: number;
  is_secret: boolean;
  /**
   * 그룹방 여부. 이 필드가 생기기 전 발신자는 안 싣는다 → 수신측은 undefined 를
   * "모름" 으로 보고 1:1·그룹 저장소를 **둘 다** 훑는다(아래 참고).
   */
  is_group?: boolean;
}

function warnDeleteFailure(where: string): (err: unknown) => void {
  return (err: unknown) => {
    if (typeof __DEV__ !== 'undefined' && __DEV__) {
      console.warn(`[disappear] ${where} delete failed`, err);
    }
  };
}

/**
 * 메시지마다 사라질 시각(epoch ms) (2026-10-31) — 사라지는 메시지를 **고칠 때** 수정본에 원본이 남은
 * 시간만큼 타이머를 건다(`disappearRemainingSec`). 원본에 시각이 없으면(타이머를 켜기 전에 보낸 원본)
 * 수정본에도 걸지 않는다 — 걸면 N 초 뒤 수정본만 지워져 고치기 전 글로 돌아간다.
 *
 * 남은 시간을 거는 이유: 옛 앱은 수정본을 "고치기 전 글을 인용한 답장" 으로 보여 준다. 수정본에 사라짐
 * 신호가 없으면 원본이 사라진 뒤에도 옛 앱 화면에 고치기 전 · 고친 글이 남았다(보낸 쪽 앱이 그때 살아
 * 있어 삭제 신호를 보내 주지 않는 한). 새 앱은 원본이 사라질 때 수정본을 같이 지운다.
 *
 * 타이머를 거는 자리(보낸 쪽 `useDisappearOnSend` · 받는 쪽 사라짐 신호)에서 채우고, 그 타이머가
 * 돌면(`deleteDisappearedMessage`) · 손으로 지우면 뺀다. 항목마다 그 항목을 빼는 타이머가 있어 살아
 * 있는 타이머 수를 넘지 않는다. 타이머처럼 앱이 살아 있는 동안만 기억한다(위 '한계').
 */
const disappearDeadlines = new Map<string, number>();

/** 이 메시지가 `deadlineMs` 에 사라진다 — 타이머를 거는 자리에서 부른다. */
export function rememberDisappearDeadline(
  messageId: string,
  deadlineMs: number,
  nowMs: number = Date.now(),
): void {
  if (messageId.length === 0 || !Number.isFinite(deadlineMs)) return;
  // 이미 지난 항목은 여기서도 치운다 — 늦게 도는 타이머가 있어도 쌓이지 않게.
  for (const [id, at] of disappearDeadlines) {
    if (at <= nowMs) disappearDeadlines.delete(id);
  }
  // 같은 메시지에 타이머가 둘이면(신호 재생) 먼저 도는 쪽이 지운다 — 이른 시각을 둔다.
  const prev = disappearDeadlines.get(messageId);
  if (prev === undefined || deadlineMs < prev) disappearDeadlines.set(messageId, deadlineMs);
}

/** 사라졌거나 지운 메시지 — 기억한 시각을 뺀다. */
export function forgetDisappearDeadline(messageId: string): void {
  disappearDeadlines.delete(messageId);
}

/**
 * 이 메시지가 사라지기까지 남은 초 — 올림, 최소 1. 사라질 시각이 없거나 이미 지났으면 0 (2026-10-31).
 * 메시지를 고칠 때 수정본에 같은 만큼 타이머를 건다(위 `disappearDeadlines`).
 */
export function disappearRemainingSec(messageId: string, nowMs: number = Date.now()): number {
  const at = disappearDeadlines.get(messageId);
  if (at === undefined) return 0;
  if (at <= nowMs) {
    disappearDeadlines.delete(messageId);
    return 0;
  }
  return Math.max(1, Math.ceil((at - nowMs) / 1000));
}

/**
 * 사라짐 신호를 받은 메시지 — 라임이 제보가 이 글을 서버로 내보내지 않게 한다(`useLimeRoom`). 위 장부와 따로 둔다:
 * 장부는 수정본에 타이머를 거는 데 쓰여 작성자를 확인하지 않는 신호를 넣을 수 없지만, 여기서는 남이 보낸 신호라도 글
 * 하나가 제보에서 빠질 뿐이다. 항목마다 그 항목을 빼는 타이머가 있고, 타이머처럼 앱이 살아 있는 동안만 기억한다.
 */
const receivedDisappearing = new Set<string>();

/** 이 메시지에 사라짐 신호가 왔다 — 받는 쪽 타이머를 거는 자리에서 부른다. */
export function rememberReceivedDisappear(messageId: string): void {
  if (messageId.length > 0) receivedDisappearing.add(messageId);
}

export function isReceivedDisappear(messageId: string): boolean {
  return receivedDisappearing.has(messageId);
}

/** 테스트 격리용 — 프로덕션에서 호출하지 않는다. */
export function __resetDisappearDeadlines(): void {
  disappearDeadlines.clear();
  receivedDisappearing.clear();
}

/**
 * 로컬 삭제 — 방 종류에 맞는 저장소를 고른다.
 *
 * `isGroup` 을 **모르면(undefined) 그룹·1:1 저장소를 모두 시도**한다. 없는 id 를
 * 지우는 것은 어느 저장소에서도 no-op 이라 안전하고, 호출부(스레드 4종·수신
 * 핸들러)가 아직 이 인자를 안 넘기는 동안에도 그룹이 실제로 사라지게 하려는
 * 의도적 선택이다. 아는 호출부는 명시해서 쓸데없는 저장소 접근을 없애라.
 *
 * `authorId`(그 메시지 작성자)를 넘기면 일반방에서는 작성자가 그 메시지를 고친 **수정본 줄**도
 * 함께 지운다 (2026-10-31 · `edit-row-cascade.ts`). 수정본은 방 타이머를 따로 걸지 않는다 — 원본이
 * 사라질 때 같이 사라진다(예전엔 수정본에 방 타이머를 걸어, 타이머를 켜기 전에 보낸 원본을 고치면
 * N 초 뒤 수정본만 지워져 고치기 전 글로 돌아갔다). 사라지는 원본을 고친 수정본에는 원본이 남은
 * 시간만 건다(`disappearRemainingSec` · 옛 앱용).
 */
export function deleteDisappearedMessage(
  roomId: string,
  messageId: string,
  isSecret: boolean,
  isGroup?: boolean,
  authorId?: string,
): void {
  forgetDisappearDeadline(messageId);
  receivedDisappearing.delete(messageId);
  if (!isSecret && authorId !== undefined && authorId !== '') {
    void deleteEditRows(
      roomId,
      messageId,
      authorId,
      isGroup ?? isGroupConversationId(roomId),
    ).catch(warnDeleteFailure('edit-rows'));
  }
  if (isGroup !== false) {
    void useNormalGroupStore
      .getState()
      .deleteMessage(roomId, messageId)
      .catch(warnDeleteFailure('group'));
    void useSecretGroupMessageStore
      .getState()
      .deleteMessage(roomId, messageId)
      .catch(warnDeleteFailure('secret-group'));
    if (isGroup === true) return;
  }
  const store = isSecret
    ? useSecretSignalMessageStore.getState()
    : useNormalSignalMessageStore.getState();
  void store
    .deleteMessage(roomId, messageId)
    .catch(warnDeleteFailure(isSecret ? 'secret' : 'normal'));
}

/**
 * 시그널 payload 에서 초를 읽는다. 0 이하·비정상 값은 "타이머 없음" 으로 본다 —
 * 잘못된 값으로 즉시 삭제해 버리면 사용자는 메시지가 사라진 이유를 알 수 없다.
 */
export function parseDisappearSeconds(payload: { seconds?: unknown }): number {
  const raw = payload.seconds;
  return typeof raw === 'number' && raw > 0 ? raw : 0;
}

/** 시그널이 비밀방 것인지. 옛 발신자는 이 필드를 안 실으므로 기본값은 비밀방(기존 동작). */
export function parseDisappearIsSecret(payload: { is_secret?: unknown }): boolean {
  return payload.is_secret === undefined ? true : payload.is_secret === true;
}

/**
 * 시그널이 그룹방 것인지. 구버전 발신자는 이 필드를 안 실으므로 `undefined` = "모름" —
 * `false` 로 퉁치면 그룹 메시지를 1:1 저장소에서만 찾다가 못 지운다. 모를 땐 모른다고
 * 넘겨서 `deleteDisappearedMessage` 가 양쪽을 다 훑게 하는 편이 안전하다.
 */
export function parseDisappearIsGroup(payload: { is_group?: unknown }): boolean | undefined {
  return typeof payload.is_group === 'boolean' ? payload.is_group : undefined;
}

/**
 * 보내는 쪽 — 시그널 발신 + 자기 로컬 타이머.
 *
 * 스레드 네 곳이 같은 동작을 해야 해서 훅으로 모은다. 메시지를 보낸 **직후** 호출하고,
 * 서버가 준 messageId 를 넘긴다.
 *
 * `signalAxis` · P2-CD 이후 · 1:1 · peer 축 · (서버 방 없음) · 그룹 · room 축. 기본값
 * 'room' · 은 · 기존 계약 · 유지 (그룹 스레드는 · 지정 안 해도 · 동작). 정상 1:1 은
 * 'peer' · 로 · 넘겨야 · 403 · 회피.
 *
 * `isGroup` 은 **선택 인자**다 — 스레드 4종이 동시에 고쳐지고 있어서 기존 호출을
 * 깨지 않아야 했다. 안 넘기면 "모름" 으로 동작해 그룹·1:1 저장소를 모두 시도하므로
 * 그룹도 일단 사라지긴 한다. 그룹 스레드는 `true` 를 명시하는 편이 정확하다.
 */
export function useDisappearOnSend(
  conversationId: string,
  isSecret: boolean,
  signalAxis: 'peer' | 'room' = 'room',
  isGroup?: boolean,
): (messageId: string, seconds: number) => void {
  const postSignal = usePostSignal();
  return useCallback(
    (messageId: string, seconds: number) => {
      if (seconds <= 0 || messageId.length === 0) return;
      // 사라질 시각을 기억한다 — 이 메시지를 고치면 수정본에 남은 시간만 건다 (2026-10-31).
      rememberDisappearDeadline(messageId, Date.now() + seconds * 1000);
      const axisFields =
        signalAxis === 'peer' ? { peerUserId: conversationId } : { roomId: conversationId };
      postSignal.mutate({
        type: DISAPPEAR_SIGNAL,
        localMessageId: messageId,
        ...axisFields,
        // 모를 때 `is_group: false` 를 실으면 수신측이 그룹 저장소를 아예 안 보게 된다.
        // 그래서 아는 경우에만 싣는다.
        payload: {
          seconds,
          is_secret: isSecret,
          ...(isGroup !== undefined && { is_group: isGroup }),
        } satisfies DisappearPayload,
      });
      setTimeout(() => {
        deleteDisappearedMessage(conversationId, messageId, isSecret, isGroup);
        if (!isSecret) {
          // 일반방 — 내가 그 메시지를 고친 수정본 줄도 지우고, 줄마다 삭제 신호를 보낸다
          // (2026-10-31). 새 앱은 원본의 사라짐 신호로 스스로 지우지만, 옛 앱은 수정본을 답장으로
          // 보여 주고 있어 원본만 사라지면 고치기 전 · 고친 글이 그대로 남는다. 그때쯤 화면이 닫혀
          // 있을 수 있어 훅의 mutation 대신 요청 함수를 직접 쓴다.
          const me = useAuthStore.getState().username;
          void deleteEditRows(
            conversationId,
            messageId,
            me,
            isGroup ?? isGroupConversationId(conversationId),
          )
            .then((ids) => {
              for (const id of ids) {
                void postSignalRequest({
                  type: 'delete',
                  localMessageId: id,
                  ...axisFields,
                }).catch(warnDeleteFailure('edit-row signal'));
              }
            })
            .catch(warnDeleteFailure('edit-rows'));
        }
      }, seconds * 1000);
    },
    // postSignal 은 매 렌더 새 객체라 의존성에서 뺀다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [conversationId, isSecret, signalAxis, isGroup],
  );
}
