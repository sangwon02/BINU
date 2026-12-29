/**
 * 리액션 (공감) · 4 스레드 공용 훅. store subscribe + signal 전송을 · 한 곳에서
 * 캡슐화 · 컴포넌트는 · toggle(emoji) 만 · 호출.
 *
 * 규율:
 *   - 낙관적 갱신: 로컬 store 먼저 · 그 다음 signal (fire-and-forget). 실패해도
 *     UI 는 되돌리지 않음 · 다음 signal 도착 시 재정합.
 *   - 같은 이모지 두 번 → 취소 · 다른 이모지 → 교체. nextReaction() 이 판단.
 *   - 상대는 signal 수신 handler 에서 · setRemoteReaction 을 호출 · 같은 store
 *     경로. 두 곳 (self · remote) 모두 · 하나의 store 로 통합.
 */

import { useCallback } from 'react';

import { usePostSignal } from '@/api/hooks/useMessages';

import { useMessageReactionsStore } from './message-reactions-store';
import { nextReaction, type ReactionEmoji, type ReactionMap } from './reactions';
import { secretDirectRoomScope } from './signal-axis';

export const REACTION_SIGNAL_TYPE = 'reaction';

/**
 * 이 메시지에 붙은 · 리액션 맵을 · 구독. store 참조가 · 매번 새 Map 이므로 ·
 * shallow-eq 로 · 재렌더 트리거 · store version 도 함께 · 강제 재렌더 축.
 */
export function useReactionsFor(messageId: string): ReactionMap {
  return useMessageReactionsStore((s) => s.byMessageId.get(messageId) ?? EMPTY_MAP);
}

const EMPTY_MAP: ReactionMap = Object.freeze({}) as ReactionMap;

interface ToggleReactionArgs {
  conversationId: string;
  messageId: string;
  reactor: string;
  /**
   * 시그널 라우팅 축 · P2-CD 이후 · 1:1 (정상/비밀) 서버 방 없음.
   *   `'peer'` · 1:1 · POST /signals · body · peer_user_id.
   *   `'room'` · 그룹 (정상/비밀 그룹) · body · room_id (= conversationId).
   * 미지정 시 · 방 축 · 기존 계약.
   */
  signalAxis?: 'peer' | 'room';
  /**
   * 라우팅 슬롯에 실을 값 — 미지정이면 `conversationId`.
   *
   * 비밀 1:1 방장별 방 분리 이후 저장 축(방 id `sd_…`)과 라우팅 축(상대 username)이
   * 갈렸다. 서버는 `sd_` 방을 모르므로 peer 축 신호에 방 id 를 실으면 라우팅이
   * 통째로 실패한다 — 그래서 두 값을 따로 받는다.
   */
  signalTargetId?: string;
}

type TogglerArgs = Omit<ToggleReactionArgs, 'messageId'>;

/**
 * 메시지 id 를 **호출할 때** 받는 토글 — 말풍선 아래 반응 칩처럼 메시지마다 훅을 새로
 * 부를 수 없는 곳(목록 렌더러)에서 쓴다. 스레드가 한 번 만들어 말풍선에 내려 준다.
 * 판정(같은 이모지 → 해제 · 다른 이모지 → 교체)과 신호 전송은 `useToggleReaction` 과 같다.
 */
export function useReactionToggler({
  conversationId,
  reactor,
  signalAxis = 'room',
  signalTargetId,
}: TogglerArgs) {
  const routingId = signalTargetId ?? conversationId;
  const postSignal = usePostSignal();
  const setLocal = useMessageReactionsStore((s) => s.setLocalReaction);
  const reactionsOfFn = useMessageReactionsStore((s) => s.reactionsOf);

  return useCallback(
    async (messageId: string, emoji: ReactionEmoji) => {
      const current = reactionsOfFn(messageId);
      const target = nextReaction(current, reactor, emoji);
      // 로컬 · 낙관적 갱신 · 실패해도 UI 그대로.
      await setLocal(conversationId, messageId, reactor, target);
      // 서버 relay · payload 에 emoji=null 이면 · 상대는 remove 로 해석. 1:1 · peer 축.
      const axisFields = signalAxis === 'peer' ? { peerUserId: routingId } : { roomId: routingId };
      postSignal.mutate({
        type: REACTION_SIGNAL_TYPE,
        localMessageId: messageId,
        ...axisFields,
        // 비밀 1:1 은 방 id 를 함께 싣는다 (2026-10-20) — 없으면 받는 쪽이 방이 아니라
        // 상대 username 을 대화 키로 저장한다(같은 상대의 두 방이 한 키에 섞인다).
        payload: {
          emoji: target,
          ...(signalAxis === 'peer' && secretDirectRoomScope(conversationId)),
        },
      });
    },
    [conversationId, routingId, reactor, postSignal, setLocal, reactionsOfFn, signalAxis],
  );
}

/**
 * 어느 이모지를 누르든 이 함수 하나(메시지 하나에 묶인 판). 현재 상태를 store 에서 읽어
 * 다음 상태 판정(같은 이모지 → 취소 · 다른 이모지 → 교체) · store + signal 갱신.
 */
export function useToggleReaction({ messageId, ...rest }: ToggleReactionArgs) {
  const toggleFor = useReactionToggler(rest);
  return useCallback((emoji: ReactionEmoji) => toggleFor(messageId, emoji), [toggleFor, messageId]);
}
