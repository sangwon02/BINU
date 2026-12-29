/**
 * 비밀채팅 바로가기 카드 · peer(갈 곳) / owner(방장) 두 축.
 *
 * ## 계약 (2026-08-09 보정)
 *
 * 카드는 · label · 만 · 담는다. 탭하면 **그 대화의 상대**와의 비밀 1:1 로 가고,
 * **방장**은 카드를 보낸 사람이다. 상대가 보낸 카드에서는 두 값이 같지만, 내가 보낸
 * 카드를 내가 탭하면 갈라진다(peer=이 스레드의 상대, owner=나).
 *
 * ## 회귀 방어
 *
 * - 내가 보낸 1:1 카드 탭 · → · 그 상대 방 · owner=나. **이게 막혀 있던 결함**이다:
 *   옛 로직은 peer 를 카드 발신자로 잡아 peer 가 나 자신이 되고 "자기 자신과의
 *   비밀채팅은 열 수 없어요" 로 튕겼다.
 * - 내가 그룹에 뿌린 카드 탭 · → · unavailable. 문구는 "상대가 여럿" 이어야 한다 —
 *   "자기 자신과의 비밀채팅" 은 이 상황의 설명이 아니다.
 * - 상대가 보낸 카드 · → · 그 발신자 방 · owner=발신자 (1:1 · 그룹 동일).
 * - 발신자 · 미상 · 이면 · 열지 않는다 (갈 곳도 방장도 알 수 없다).
 * - 스레드 상대가 나 자신인 이상 상태는 열지 않는다.
 */

import type { SecretShortcutCardPayload } from '@/features/chats/chat-card';
import {
  resolveSecretShortcutTarget,
  SECRET_SHORTCUT_ACTION,
} from '@/features/chats/secret-shortcut-target';
import { useLanguageStore } from '@/features/i18n/language-store';

const card = (): SecretShortcutCardPayload => ({
  kind: 'secret_shortcut',
  label: '🔒 비밀채팅으로 이동',
});

describe('resolveSecretShortcutTarget · 상대가 보낸 카드 (peer=owner=발신자)', () => {
  it('1:1 에서 받은 카드 · 그 발신자 방 · 방장도 발신자', () => {
    const target = resolveSecretShortcutTarget({
      payload: card(),
      me: 'bob',
      cardSender: 'alice',
      threadPeerUserId: 'alice',
    });
    expect(target).toEqual({
      action: SECRET_SHORTCUT_ACTION.open,
      peerUserId: 'alice',
      ownerUserId: 'alice',
    });
  });

  it('그룹에서 받은 카드도 그 발신자 방 · 방장도 발신자 (스레드 상대 없음)', () => {
    const target = resolveSecretShortcutTarget({
      payload: card(),
      me: 'bob',
      cardSender: 'carol',
      threadPeerUserId: null,
    });
    expect(target).toEqual({
      action: SECRET_SHORTCUT_ACTION.open,
      peerUserId: 'carol',
      ownerUserId: 'carol',
    });
  });
});

describe('resolveSecretShortcutTarget · 내가 보낸 카드 (peer=스레드 상대 · owner=나)', () => {
  it('1:1 에서 내가 보낸 카드 · 그 상대 방으로 간다 · 방장은 나', () => {
    // 옛 로직은 여기서 peer=나 가 되어 "자기 자신과의 비밀채팅" 으로 튕겼다.
    const target = resolveSecretShortcutTarget({
      payload: card(),
      me: 'bob',
      cardSender: 'bob',
      threadPeerUserId: 'alice',
    });
    expect(target).toEqual({
      action: SECRET_SHORTCUT_ACTION.open,
      peerUserId: 'alice',
      ownerUserId: 'bob',
    });
  });

  it('대소문자가 달라도 내 카드로 알아본다', () => {
    const target = resolveSecretShortcutTarget({
      payload: card(),
      me: 'Bob',
      cardSender: 'BOB',
      threadPeerUserId: 'alice',
    });
    expect(target).toEqual({
      action: SECRET_SHORTCUT_ACTION.open,
      peerUserId: 'alice',
      // 방장은 내 계정 표기 그대로 — 👑 비교가 이 값을 쓴다.
      ownerUserId: 'Bob',
    });
  });

  it('그룹에 뿌린 내 카드는 갈 곳이 안 정해진다 · 문구는 "상대가 여러 명"', () => {
    const target = resolveSecretShortcutTarget({
      payload: card(),
      me: 'bob',
      cardSender: 'bob',
      threadPeerUserId: null,
    });
    expect(target.action).toBe(SECRET_SHORTCUT_ACTION.unavailable);
    if (target.action !== SECRET_SHORTCUT_ACTION.unavailable) throw new Error('unreachable');
    expect(target.message).toContain('several recipients');
    // 틀린 설명이 회귀로 돌아오지 않게 못을 박는다 — 막히는 이유는 상대가 없어서가
    // 아니라 상대가 한 명으로 안 좁혀져서다.
    expect(target.message).not.toContain('yourself');
  });

  it('스레드 상대가 나 자신인 이상 상태는 열지 않는다', () => {
    const target = resolveSecretShortcutTarget({
      payload: card(),
      me: 'bob',
      cardSender: 'bob',
      threadPeerUserId: 'BOB',
    });
    expect(target.action).toBe(SECRET_SHORTCUT_ACTION.unavailable);
    if (target.action !== SECRET_SHORTCUT_ACTION.unavailable) throw new Error('unreachable');
    // 여기서는 이 문구가 사실이다.
    expect(target.message).toContain('yourself');
  });

  it('한국어 모드 문구는 예전 그대로다', () => {
    useLanguageStore.setState({ language: 'ko' });
    try {
      const target = resolveSecretShortcutTarget({
        payload: card(),
        me: 'bob',
        cardSender: 'bob',
        threadPeerUserId: 'BOB',
      });
      if (target.action !== SECRET_SHORTCUT_ACTION.unavailable) throw new Error('unreachable');
      expect(target.title).toBe('비밀채팅 이동 불가');
      expect(target.message).toBe('자기 자신과의 비밀채팅은 열 수 없어요.');
    } finally {
      useLanguageStore.setState({ language: 'en' });
    }
  });

  it('스레드 상대가 빈 문자열이면 그룹과 같게 취급', () => {
    const target = resolveSecretShortcutTarget({
      payload: card(),
      me: 'bob',
      cardSender: 'bob',
      threadPeerUserId: '',
    });
    expect(target.action).toBe(SECRET_SHORTCUT_ACTION.unavailable);
  });
});

describe('resolveSecretShortcutTarget · 발신자 미상', () => {
  it('null · 이면 · 열지 않는다', () => {
    const target = resolveSecretShortcutTarget({
      payload: card(),
      me: 'bob',
      cardSender: null,
      threadPeerUserId: 'alice',
    });
    expect(target.action).toBe(SECRET_SHORTCUT_ACTION.unavailable);
  });

  it('빈 문자열 · 이면 · 열지 않는다 (스레드 상대를 알아도 방장을 모른다)', () => {
    const target = resolveSecretShortcutTarget({
      payload: card(),
      me: 'bob',
      cardSender: '',
      threadPeerUserId: 'alice',
    });
    expect(target.action).toBe(SECRET_SHORTCUT_ACTION.unavailable);
  });
});
