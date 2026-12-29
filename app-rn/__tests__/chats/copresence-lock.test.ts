import { shouldHoldSenderKey } from '@/features/chats/copresence-lock-store';
import { PEER_ACTIVITY } from '@/features/chats/peer-presence';

/**
 * 동시 접속 게이트 — 뷰어 측 판정 규칙.
 *
 * 강제의 본체는 서버다(발신자가 방에 없으면 wrap 을 안 준다). 다만 서버는 **새 조회만**
 * 막을 뿐, 뷰어 메모리에 이미 들어온 키까지 회수하지 못한다. 이 판정이 그 구멍을 닫는다.
 *
 * 기준은 "발신자가 이 설정을 켰는가"이지 뷰어의 설정이 아니다 — 내 메시지에 대한
 * 통제권은 나에게 있고, 상대가 내 방어를 끌 수 없어야 한다.
 */

describe('shouldHoldSenderKey', () => {
  describe('발신자가 요구하지 않는 방', () => {
    it.each([
      PEER_ACTIVITY.activeHere,
      PEER_ACTIVITY.activeOther,
      PEER_ACTIVITY.inactive,
      PEER_ACTIVITY.unknown,
    ])('발신자 상태가 %s 여도 기존 동작대로 키를 유지한다', (senderActivity) => {
      expect(shouldHoldSenderKey({ senderRequiresCopresence: false, senderActivity })).toBe(true);
    });
  });

  describe('발신자가 요구하는 방', () => {
    it('발신자가 이 방에 있으면(ACTIVE_HERE) 키를 유지한다', () => {
      expect(
        shouldHoldSenderKey({
          senderRequiresCopresence: true,
          senderActivity: PEER_ACTIVITY.activeHere,
        }),
      ).toBe(true);
    });

    it('발신자가 다른 방에 있으면(ACTIVE_OTHER) 잠근다 — 모듈이 붙어 있어도', () => {
      // 이 케이스가 기능의 핵심이다: 모듈 연결만으로는 열리지 않는다.
      expect(
        shouldHoldSenderKey({
          senderRequiresCopresence: true,
          senderActivity: PEER_ACTIVITY.activeOther,
        }),
      ).toBe(false);
    });

    it('발신자 모듈이 떨어졌으면(INACTIVE) 잠근다', () => {
      expect(
        shouldHoldSenderKey({
          senderRequiresCopresence: true,
          senderActivity: PEER_ACTIVITY.inactive,
        }),
      ).toBe(false);
    });

    it('아직 신호를 못 받았으면(UNKNOWN) 잠근다 — fail-closed', () => {
      // 열어두면 "신호가 늦게 오는 동안" 이 그대로 우회 창이 된다.
      expect(
        shouldHoldSenderKey({
          senderRequiresCopresence: true,
          senderActivity: PEER_ACTIVITY.unknown,
        }),
      ).toBe(false);
    });
  });
});
