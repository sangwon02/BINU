/**
 * 일반 1:1 방의 배너 · 입력창 잠금 판정 (2026-10-27) — `peerChatGate` 순수 함수.
 *
 * 서버 규칙(`can_send_normal`)과 같은 쪽으로 잠근다: 차단한 사람 · 승인 대기(비공개 계정)만
 * 막고, 친구가 아닌 사람에게는 배너만 띄운다. 옛 서버(`capable` 거짓)면 아무것도 없다.
 */
import { FRIEND_RELATION, type FriendRelation } from '@/features/friends/friend-relation';
import {
  NON_FRIEND_BANNER,
  needsPeerPrivacy,
  peerChatGate,
  peerChatGateSettled,
} from '@/features/chats/peer-chat-gate';
import { pickLanguage } from '@/features/i18n/language-store';

const ko = (en: string, k: string) => pickLanguage('ko', en, k);
const en = (e: string, k: string) => pickLanguage('en', e, k);

const ALL = Object.values(FRIEND_RELATION) as FriendRelation[];

describe('peerChatGate', () => {
  it.each([FRIEND_RELATION.none, FRIEND_RELATION.follower])(
    '%s → 친구가 아닌 사용자 배너, 입력창은 열어 둔다',
    (relation) => {
      expect(peerChatGate({ relation, capable: true }, ko)).toEqual({
        banner: NON_FRIEND_BANNER.stranger,
        composerDisabledLabel: null,
      });
    },
  );

  it('blocked → 차단 배너 + 잠금', () => {
    expect(peerChatGate({ relation: FRIEND_RELATION.blocked, capable: true }, ko)).toEqual({
      banner: NON_FRIEND_BANNER.blocked,
      composerDisabledLabel: '차단한 사용자에게는 메시지를 보낼 수 없어요',
    });
  });

  it('requested(비공개 계정 승인 대기) → 배너 없이 잠금', () => {
    expect(peerChatGate({ relation: FRIEND_RELATION.requested, capable: true }, ko)).toEqual({
      banner: null,
      composerDisabledLabel: '상대가 수락하면 메시지를 보낼 수 있어요',
    });
  });

  it.each([
    FRIEND_RELATION.friend,
    FRIEND_RELATION.following,
    FRIEND_RELATION.incoming,
    FRIEND_RELATION.unknown,
    FRIEND_RELATION.self,
  ])('%s → 아무것도 없다', (relation) => {
    expect(peerChatGate({ relation, capable: true }, ko)).toEqual({
      banner: null,
      composerDisabledLabel: null,
    });
  });

  it('옛 서버(capable 거짓)면 어떤 관계든 아무것도 없다', () => {
    for (const relation of ALL) {
      expect(peerChatGate({ relation, capable: false, blockedNow: true }, ko)).toEqual({
        banner: null,
        composerDisabledLabel: null,
      });
    }
  });

  it('차단 스토어가 막았다고 하면 목록이 늦어도 바로 차단 화면이다', () => {
    for (const relation of [
      FRIEND_RELATION.none,
      FRIEND_RELATION.unknown,
      FRIEND_RELATION.friend,
    ]) {
      expect(peerChatGate({ relation, capable: true, blockedNow: true }, ko).banner).toBe(
        NON_FRIEND_BANNER.blocked,
      );
    }
  });

  /**
   * 2026-10-29 — 친구 아닌 상대가 비공개 계정이면 처음부터 잠근다(서버 `can_send_normal` = 상대가
   * 나를 추가함 OR 상대가 공개 — 어차피 403). 배너(추가 / 차단)는 그대로 둔다.
   */
  it('none + 비공개 계정 → 배너는 그대로, 입력창은 승인 대기와 같은 문구로 잠근다', () => {
    expect(
      peerChatGate({ relation: FRIEND_RELATION.none, capable: true, peerPrivate: true }, ko),
    ).toEqual({
      banner: NON_FRIEND_BANNER.stranger,
      composerDisabledLabel: '상대가 수락하면 메시지를 보낼 수 있어요',
    });
    expect(
      peerChatGate({ relation: FRIEND_RELATION.none, capable: true, peerPrivate: true }, ko)
        .composerDisabledLabel,
    ).toBe(
      peerChatGate({ relation: FRIEND_RELATION.requested, capable: true }, ko)
        .composerDisabledLabel,
    );
  });

  it.each([false, null, undefined])(
    'none + 공개 여부 %s(공개 · 모름) → 잠그지 않는다',
    (peerPrivate) => {
      expect(
        peerChatGate({ relation: FRIEND_RELATION.none, capable: true, peerPrivate }, ko),
      ).toEqual({ banner: NON_FRIEND_BANNER.stranger, composerDisabledLabel: null });
    },
  );

  it('follower(상대가 나를 추가함)는 상대가 비공개여도 잠그지 않는다 — 서버가 받아 준다', () => {
    expect(
      peerChatGate({ relation: FRIEND_RELATION.follower, capable: true, peerPrivate: true }, ko),
    ).toEqual({ banner: NON_FRIEND_BANNER.stranger, composerDisabledLabel: null });
  });

  it('친구 · 추가함 · 받은 요청 · 모름 · 나는 비공개여도 아무것도 없다(친구가 되면 풀린다)', () => {
    for (const relation of [
      FRIEND_RELATION.friend,
      FRIEND_RELATION.following,
      FRIEND_RELATION.incoming,
      FRIEND_RELATION.unknown,
      FRIEND_RELATION.self,
    ]) {
      expect(peerChatGate({ relation, capable: true, peerPrivate: true }, ko)).toEqual({
        banner: null,
        composerDisabledLabel: null,
      });
    }
  });

  it('차단 · 옛 서버는 비공개 여부와 무관하게 예전 판정 그대로', () => {
    expect(
      peerChatGate(
        { relation: FRIEND_RELATION.none, capable: true, blockedNow: true, peerPrivate: true },
        ko,
      ).composerDisabledLabel,
    ).toBe('차단한 사용자에게는 메시지를 보낼 수 없어요');
    expect(
      peerChatGate({ relation: FRIEND_RELATION.none, capable: false, peerPrivate: true }, ko),
    ).toEqual({ banner: null, composerDisabledLabel: null });
  });

  /**
   * 2026-10-29 — 승인 대기 중에 상대가 공개로 바꾸면 연다. 서버는 그걸 대기 중인 요청 모두 승인으로
   * 치고(`can_send_normal` 참) WS 로 알리지 않아, 목록이 다시 오기 전까지 관계는 승인 대기로 남는다.
   */
  it('requested + 상대가 공개로 바꿈(peerPrivate false) → 연다', () => {
    expect(
      peerChatGate({ relation: FRIEND_RELATION.requested, capable: true, peerPrivate: false }, ko),
    ).toEqual({ banner: null, composerDisabledLabel: null });
  });

  it.each([true, null, undefined])(
    'requested + 공개 여부 %s(비공개 · 모름) → 잠근 채 둔다',
    (peerPrivate) => {
      expect(
        peerChatGate({ relation: FRIEND_RELATION.requested, capable: true, peerPrivate }, ko),
      ).toEqual({ banner: null, composerDisabledLabel: '상대가 수락하면 메시지를 보낼 수 있어요' });
    },
  );

  it('영어 화면 문구', () => {
    expect(
      peerChatGate({ relation: FRIEND_RELATION.blocked, capable: true }, en).composerDisabledLabel,
    ).toBe("You can't message people you've blocked.");
    expect(
      peerChatGate({ relation: FRIEND_RELATION.requested, capable: true }, en)
        .composerDisabledLabel,
    ).toBe('You can message them once they accept your request.');
  });
});

describe('needsPeerPrivacy — 상대 공개 여부를 물어야 하는가', () => {
  it('친구 아님(none) · 승인 대기(requested)이고 새 서버 · 차단 아님일 때만 묻는다', () => {
    expect(needsPeerPrivacy({ relation: FRIEND_RELATION.none, capable: true })).toBe(true);
    expect(
      needsPeerPrivacy({ relation: FRIEND_RELATION.none, capable: true, blockedNow: false }),
    ).toBe(true);
    // 승인 대기 — 상대가 공개로 바꾸면 풀어야 해서 묻는다(잠근 동안 주기적으로 다시 묻는다).
    expect(needsPeerPrivacy({ relation: FRIEND_RELATION.requested, capable: true })).toBe(true);
  });

  it('그 밖에는 묻지 않는다 — 친구 방에서 프로필을 두드리지 않는다', () => {
    const asked: FriendRelation[] = [FRIEND_RELATION.none, FRIEND_RELATION.requested];
    for (const relation of ALL.filter((r) => !asked.includes(r))) {
      expect(needsPeerPrivacy({ relation, capable: true })).toBe(false);
    }
    for (const relation of asked) {
      expect(needsPeerPrivacy({ relation, capable: false })).toBe(false);
      expect(needsPeerPrivacy({ relation, capable: true, blockedNow: true })).toBe(false);
    }
  });
});

describe('peerChatGateSettled', () => {
  it('관계 목록이 오기 전에는 판단하지 않는다', () => {
    expect(peerChatGateSettled({ relation: FRIEND_RELATION.unknown, capable: true })).toBe(false);
    expect(peerChatGateSettled({ relation: FRIEND_RELATION.unknown, capable: false })).toBe(false);
  });

  it('차단이 확실하면 목록을 기다리지 않는다', () => {
    expect(
      peerChatGateSettled({ relation: FRIEND_RELATION.unknown, capable: true, blockedNow: true }),
    ).toBe(true);
  });

  it.each([FRIEND_RELATION.none, FRIEND_RELATION.requested])(
    '%s → 상대의 공개 여부를 알아야 판단이 끝난다',
    (relation) => {
      expect(peerChatGateSettled({ relation, capable: true, peerPrivate: null })).toBe(false);
      expect(peerChatGateSettled({ relation, capable: true })).toBe(false);
      expect(peerChatGateSettled({ relation, capable: true, peerPrivate: true })).toBe(true);
      expect(peerChatGateSettled({ relation, capable: true, peerPrivate: false })).toBe(true);
    },
  );

  it.each([FRIEND_RELATION.friend, FRIEND_RELATION.following, FRIEND_RELATION.blocked])(
    '%s → 공개 여부와 상관없이 끝났다',
    (relation) => {
      expect(peerChatGateSettled({ relation, capable: true })).toBe(true);
    },
  );

  it('서버가 차단을 아는지 모르면 끝나지 않았다', () => {
    expect(peerChatGateSettled({ relation: FRIEND_RELATION.none, capable: false })).toBe(false);
    expect(peerChatGateSettled({ relation: FRIEND_RELATION.friend, capable: false })).toBe(false);
  });
});
