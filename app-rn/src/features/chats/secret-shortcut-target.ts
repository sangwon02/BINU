import { translate } from '@/features/i18n/language-store';

import type { SecretShortcutCardPayload } from './chat-card';

/**
 * 비밀채팅 "바로가기" 카드가 **누구와의 대화를 여는지** 정하는 순수 로직.
 *
 * ## P2-CD Step 5 · peer 축 재배선 (2026-08-03)
 *
 * 원 · 로직은 · roomId · 를 · 카드에 · 실어 · "어느 방을 열지" · 를 결정했다. 새 로직
 * 은 · **봉투가 인증한 발신자** (= 카드를 보낸 사람) 를 · 그대로 · peer 로 삼는다.
 * 방 개념 · 폐기 · 로 · "탭 = peer 축 대화 진입" · 이 유일한 · 동작이다.
 *
 * ## 왜 발신자 하나로는 부족한가 (2026-08-09 보정)
 *
 * "발신자 = 대화의 상대" 는 **상대가 보낸 카드**에서만 참이다. 내가 보낸 카드를
 * 내가 탭하면 발신자가 나라서 갈 곳이 사라진다. 그래서 갈 곳(peer)은 "그 대화의
 * 상대", 방장(owner)은 "카드를 보낸 사람" 으로 축을 분리했다 —
 * `resolveSecretShortcutTarget` 주석 참조. 발신자는 봉투 · (Signal) · 로 · 인증
 * 됐고 · 위조 · 불가. 카드 · 본문 · label · 은 · 표시용 · 데이터.
 *
 * ## 구버전 카드 (`room=` 줄) · 대응
 *
 * `chat-card.parseBubblePayload` · 가 · 이미 · `room=` · 필드 · 를 · 무시. 새/구 ·
 * 두 · 카드 · 모두 · 여기서는 · `SecretShortcutCardPayload` · (label만) · 로 · 도착.
 *
 * ## React/IO 없이 순수하게 둔다
 *
 * RNTL + React 19 로는 컴포넌트를 못 띄운다 (#16). 유닛 테스트에서 · 렌더 없이 · 판정
 * · 가능하도록 · pure function 로 · 유지.
 */

export const SECRET_SHORTCUT_ACTION = {
  /** peer 축 · 상대와의 · 비밀 1:1 · 대화 · 진입. */
  open: 'OPEN',
  /** 갈 수 있는 곳이 없다 — 이유를 사용자에게 보여 준다. */
  unavailable: 'UNAVAILABLE',
} as const;
export type SecretShortcutAction =
  (typeof SECRET_SHORTCUT_ACTION)[keyof typeof SECRET_SHORTCUT_ACTION];

export type SecretShortcutTarget =
  | {
      action: typeof SECRET_SHORTCUT_ACTION.open;
      /** 갈 곳 — **그 대화의 상대**와의 비밀 1:1. */
      peerUserId: string;
      /** 방장 — **카드를 보낸 사람**. peerUserId 와 다를 수 있다 (아래 참조). */
      ownerUserId: string;
    }
  | { action: typeof SECRET_SHORTCUT_ACTION.unavailable; title: string; message: string };

export interface ResolveSecretShortcutParams {
  payload: SecretShortcutCardPayload;
  /** 로그인 사용자. */
  me: string;
  /**
   * 이 카드를 보낸 사람 = **방장**. 메시지 봉투가 인증한 발신자여야 한다 (카드
   * 본문에 적힌 값을 쓰면 안 된다 — 본문은 보내는 쪽이 원하는 대로 쓸 수 있다).
   */
  cardSender: string | null;
  /**
   * **이 카드가 놓인 대화의 상대** — 1:1 스레드면 그 방의 상대, 그룹 스레드면 null.
   *
   * 내가 보낸 카드를 내가 탭할 때 갈 곳을 정하는 유일한 축이다(카드 본문에는 대상이
   * 안 실린다). 상대가 보낸 카드에서는 쓰이지 않는다 — 그때는 발신자가 곧 상대다.
   */
  threadPeerUserId: string | null;
}

/**
 * 카드 탭 → 무엇을 할지 · **peer(갈 곳)와 owner(방장)를 분리**한다.
 *
 * ## 왜 두 값이 갈라지나 (2026-08-09 · 내가 보낸 카드가 막히던 결함)
 *
 * 원래는 "카드 발신자 = 갈 곳 = 방장" 한 값이었다. 상대가 보낸 카드만 생각하면
 * 맞는 말이지만, **내가 보낸 카드를 내가 탭하는** 흐름에서 무너진다 — 발신자가
 * 나 자신이라 peer 가 나 자신이 되고 "자기 자신과의 비밀채팅은 열 수 없어요" 로
 * 막혔다. 실제로 사용자가 원하는 건 그 카드가 놓인 **대화의 상대**와의 비밀 1:1 다.
 *
 * 그래서 축을 둘로 나눈다:
 *   - **갈 곳(peer)** = 그 대화의 상대. 상대가 보낸 카드면 그 발신자가 곧 상대고,
 *     내가 보낸 카드면 이 스레드의 상대(`threadPeerUserId`)다.
 *   - **방장(owner)** = 카드를 보낸 사람. 카드는 "내 비밀방으로 와" 라는 초대이므로
 *     초대장을 쓴 쪽이 방장이다 (`use-secret-shortcut` 의 소유권 규율).
 *
 * 상대가 보낸 카드에서는 두 값이 같아 기존 동작 그대로다. 내가 보낸 카드에서만
 * 갈라진다(peer=상대, owner=나) — 그래서 호출부가 owner 를 peer 로부터 추론하면
 * 안 되고, 여기서 값으로 실어 준다.
 */
/** 이동할 수 없을 때의 알림 제목 — 부르는 순간의 표시 언어로. */
function unavailableTitle(): string {
  return translate("Can't Open Secret Chat", '비밀채팅 이동 불가');
}

export function resolveSecretShortcutTarget(
  params: ResolveSecretShortcutParams,
): SecretShortcutTarget {
  const { cardSender, me, threadPeerUserId } = params;

  if (cardSender === null || cardSender === '') {
    return {
      action: SECRET_SHORTCUT_ACTION.unavailable,
      title: unavailableTitle(),
      message: translate(
        "Can't tell which chat this shortcut points to. Please send the shortcut again.",
        '이 바로가기가 가리키는 대화를 알 수 없어요. 바로가기를 다시 보내 주세요.',
      ),
    };
  }

  // 상대가 보낸 카드 — 발신자가 곧 이 대화의 상대이자 방장 (기존 계약).
  // 그룹에서 받은 카드도 같은 규칙이다: 발신자 한 명이 특정되므로 갈 곳이 정해진다.
  if (cardSender.toLowerCase() !== me.toLowerCase()) {
    return {
      action: SECRET_SHORTCUT_ACTION.open,
      peerUserId: cardSender,
      ownerUserId: cardSender,
    };
  }

  // 여기부터는 **내가 보낸 카드를 내가 탭한** 경우 — 갈 곳은 이 스레드의 상대다.
  if (threadPeerUserId === null || threadPeerUserId === '') {
    // 단톡방에 뿌린 내 카드. 상대가 여럿이라 어느 비밀 1:1 로 갈지 고를 수 없다
    // (카드에는 대상이 안 실린다 — 누가 탭할지 모르는 초대장이다). "자기 자신과의
    // 비밀채팅" 은 이 상황의 설명이 아니다: 막히는 이유는 상대가 없어서가 아니라
    // 상대가 **한 명으로 좁혀지지 않아서**다.
    return {
      action: SECRET_SHORTCUT_ACTION.unavailable,
      title: unavailableTitle(),
      message: translate(
        "A shortcut sent to a group chat has several recipients, so it can't pick which secret chat to open. " +
          'Choose a person and open it as a 1:1 chat.',
        '단톡방에 보낸 바로가기는 상대가 여러 명이라 어느 비밀채팅으로 갈지 정할 수 없어요. ' +
          '대화 상대를 골라 1:1 로 열어 주세요.',
      ),
    };
  }

  if (threadPeerUserId.toLowerCase() === me.toLowerCase()) {
    // 이상 상태 — 1:1 스레드의 상대가 나 자신으로 계산됐다(참가자 목록 오염 등).
    // 그대로 열면 나와 나의 비밀방이 생기므로 막는다. 여기서는 문구가 사실이다.
    return {
      action: SECRET_SHORTCUT_ACTION.unavailable,
      title: unavailableTitle(),
      message: translate(
        "You can't open a secret chat with yourself.",
        '자기 자신과의 비밀채팅은 열 수 없어요.',
      ),
    };
  }

  // 갈 곳은 상대, 방장은 나 — 내가 쓴 초대장이므로 내 방이다.
  return {
    action: SECRET_SHORTCUT_ACTION.open,
    peerUserId: threadPeerUserId,
    ownerUserId: me,
  };
}

/**
 * 갈 곳의 상대가 서로 추가한 친구가 아니다 (2026-10-27) — 비밀 대화는 친구끼리만 연다.
 *
 * 판정(친구 목록 확인)은 IO 라 여기서 하지 않고 `use-secret-shortcut` 이 `secret-mutual-gate`
 * 로 한다. 여기는 그때 보여 줄 알림만 만든다 — 다른 막힘과 같은 제목 · 같은 모양.
 */
export function secretShortcutNotMutualTarget(): Extract<
  SecretShortcutTarget,
  { action: typeof SECRET_SHORTCUT_ACTION.unavailable }
> {
  return {
    action: SECRET_SHORTCUT_ACTION.unavailable,
    title: unavailableTitle(),
    message: translate(
      'You can only have a secret chat when you have both added each other.',
      '서로 친구일 때만 비밀 대화를 할 수 있어요',
    ),
  };
}
