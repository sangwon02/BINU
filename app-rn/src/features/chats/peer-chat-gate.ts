import { FRIEND_RELATION, type FriendRelation } from '@/features/friends/friend-relation';
import type { Translate } from '@/features/i18n/language-store';

import { recipientPrivateText } from './in-flight-sends';

/**
 * 일반 1:1 방에서 상대와의 관계가 화면에 미치는 것 — 상단 배너와 입력창 잠금 (2026-10-27).
 * 순수 함수라 렌더 없이 단위 테스트한다.
 *
 * 관계는 앱 전역 목록으로 계산한 값(`usePeerRelation`)이다. 서버가 한쪽 추가 · 차단을 모르면
 * (`capable` 거짓 · 옛 서버) 아무것도 그리지 않는다 — 방은 예전 그대로다.
 *
 *   - 친구 아님(`none`) · 나를 추가함(`follower`) — 내가 추가하지 않은 사람. 배너
 *     "친구가 아닌 사용자예요" + 추가 / 차단.
 *       · 친구 아님 + 상대가 **비공개 계정**(`peerPrivate`, 2026-10-29) — 배너는 그대로 두고 입력창도
 *         승인 대기와 같은 문구로 잠근다. 서버(`can_send_normal` = 상대가 나를 추가함 OR 상대가 공개)가
 *         어차피 403 으로 거절해서, 예전에는 써서 보낸 뒤에야 실패 문구로 알았다.
 *       · 나를 추가함은 상대가 비공개여도 잠그지 않는다 — 상대가 나를 추가해 둬서 서버가 받아 준다.
 *       · 공개 여부를 모르면(조회 중 · 실패 · 옛 서버) 잠그지 않는다 — 막히면 실패 문구가 안내한다
 *         (`sendFailureDisplayText`).
 *   - 차단함(`blocked`) — 배너 "차단한 사용자예요" + 차단 해제, 입력창 잠금.
 *   - 승인 대기(`requested` · 비공개 계정에 보낸 요청) — 배너 없이 입력창만 잠근다. 서버가
 *     승인 전 메시지를 403 으로 거절한다.
 *       · 단 상대가 **공개로 바꿨으면**(`peerPrivate === false`, 2026-10-29) 연다. 서버는 공개 전환을
 *         대기 중인 요청을 모두 승인한 것으로 치고(`can_send_normal` 도 참) WS 로 알리지 않아서, 목록이
 *         다시 오기 전까지 관계는 승인 대기로 남는다. 모르면(`null`) 잠근 채 둔다.
 *   - 친구 · 추가함 · 받은 요청 · 나 · 아직 모름 — 아무것도 없다. 받은 요청(`incoming`)은 요청
 *     화면 · 프로필에서 수락/거절한다.
 */
export const NON_FRIEND_BANNER = {
  /** 내가 추가하지 않은 사람 — 추가 / 차단. */
  stranger: 'stranger',
  /** 내가 차단한 사람 — 차단 해제. */
  blocked: 'blocked',
} as const;
export type NonFriendBannerKind = (typeof NON_FRIEND_BANNER)[keyof typeof NON_FRIEND_BANNER];

export interface PeerChatGateInput {
  relation: FriendRelation;
  /** 서버가 한쪽 추가 · 차단을 아는가(`useSocialCapability`). */
  capable: boolean;
  /**
   * 차단 스토어(`useIsBlockedUser`)가 이 사람을 막았다고 하는가. 차단 직후 목록을 다시 받기
   * 전에도 바로 차단 화면으로 바뀌게 한다 — 그 사이 목록이 "친구 아님" 으로 먼저 오면 배너가
   * 추가 / 차단으로 한 번 되돌아갔다 오는 깜빡임이 생긴다.
   */
  blockedNow?: boolean;
  /**
   * 상대가 비공개 계정인가(`usePeerPrivacy`, 2026-10-29). 친구 아님(`none`) · 승인 대기(`requested`)
   * 일 때만 본다 — 친구 아님은 `true` 면 입력창을 잠그고(없거나 `null` 이면 잠그지 않는다), 승인
   * 대기는 `false`(공개로 바꿈)면 연다(없거나 `null` 이면 잠근 채 둔다).
   */
  peerPrivate?: boolean | null;
}

export interface PeerChatGate {
  /** 상단 배너 — null 이면 그리지 않는다. */
  banner: NonFriendBannerKind | null;
  /** 입력창을 잠그는 이유(한 줄) — null 이면 평소 입력창. */
  composerDisabledLabel: string | null;
}

const OPEN: PeerChatGate = { banner: null, composerDisabledLabel: null };

export function peerChatGate(input: PeerChatGateInput, t: Translate): PeerChatGate {
  if (!input.capable) return OPEN;
  if (input.blockedNow === true || input.relation === FRIEND_RELATION.blocked) {
    return {
      banner: NON_FRIEND_BANNER.blocked,
      composerDisabledLabel: t(
        "You can't message people you've blocked.",
        '차단한 사용자에게는 메시지를 보낼 수 없어요',
      ),
    };
  }
  switch (input.relation) {
    case FRIEND_RELATION.none:
      return {
        banner: NON_FRIEND_BANNER.stranger,
        composerDisabledLabel: input.peerPrivate === true ? recipientPrivateText(t) : null,
      };
    case FRIEND_RELATION.follower:
      return { banner: NON_FRIEND_BANNER.stranger, composerDisabledLabel: null };
    case FRIEND_RELATION.requested:
      if (input.peerPrivate === false) return OPEN;
      return { banner: null, composerDisabledLabel: recipientPrivateText(t) };
    default:
      return OPEN;
  }
}

/**
 * 상대의 공개 여부(`usePeerPrivacy`)를 물어야 하는가 — 그 값이 화면을 바꾸는 경우(서버가 한쪽
 * 추가를 알고 · 차단이 아니고 · 친구 아님 또는 승인 대기)에만 묻는다. 친구 · 추가함 방에서는 프로필을
 * 묻지 않는다. 승인 대기는 상대가 비공개라 묻는 동안 주기적으로 다시 확인한다 — 공개로 바꾸면
 * 그 주기 안에 풀린다(`PEER_PRIVACY_POLL_MS`).
 */
export function needsPeerPrivacy(input: Omit<PeerChatGateInput, 'peerPrivate'>): boolean {
  return (
    input.capable &&
    input.blockedNow !== true &&
    (input.relation === FRIEND_RELATION.none || input.relation === FRIEND_RELATION.requested)
  );
}

/**
 * 입력창 잠금을 판단할 정보가 다 왔는가. 화면은 모르면 일단 열어 두지만, 공유 사진처럼 사람이 누르지
 * 않고 방에 들어오자마자 나가는 전송은 이 값이 참이 될 때까지 기다린다 — 차단한 상대에게 관계 목록이
 * 오기 전에 나가면 안 된다.
 *
 * `capable` 이 거짓이면 끝나지 않은 것으로 본다. 옛 서버와 `/me` 를 아직 못 받은 때가 구별되지 않고,
 * 후자에서는 차단 목록도 아직 없다. 기다리는 쪽이 상한을 둔다.
 */
export function peerChatGateSettled(input: PeerChatGateInput): boolean {
  if (input.blockedNow === true) return true;
  if (!input.capable || input.relation === FRIEND_RELATION.unknown) return false;
  if (needsPeerPrivacy(input)) return (input.peerPrivate ?? null) !== null;
  return true;
}
