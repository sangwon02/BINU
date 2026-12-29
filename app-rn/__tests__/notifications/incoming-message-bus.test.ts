/**
 * 수신 메시지 → 알림 버스.
 *
 * ⚠️ 회귀 방어: 일반채팅이 Signal 스택으로 컷오버되면서 수신 경로가
 * `/messages/subscribe` 로 바뀌었는데, 알림 훅은 레거시 `chatSocket`의 `'message'`
 * 이벤트만 구독하고 있었다. 아무도 새 경로를 알림에 연결하지 않아 **OS 알림과
 * 인앱 배너가 둘 다 뜨지 않았다.**
 */

import {
  onIncomingNormalMessage,
  publishIncomingNormalMessage,
} from '@/features/notifications/incoming-message-bus';

const MSG = { conversationId: 'bob', senderId: 'bob', bodyText: 'hello', isSecret: false };

describe('incoming-message-bus', () => {
  it('구독자에게 수신 메시지를 전달한다', () => {
    const seen: unknown[] = [];
    const off = onIncomingNormalMessage((m) => seen.push(m));
    publishIncomingNormalMessage(MSG);
    off();
    expect(seen).toEqual([MSG]);
  });

  it('해제하면 더는 받지 않는다', () => {
    const seen: unknown[] = [];
    const off = onIncomingNormalMessage((m) => seen.push(m));
    off();
    publishIncomingNormalMessage(MSG);
    expect(seen).toEqual([]);
  });

  it('구독자가 없어도 발행이 터지지 않는다 (파이프라인이 알림 유무를 몰라도 됨)', () => {
    expect(() => publishIncomingNormalMessage(MSG)).not.toThrow();
  });

  it('한 구독자가 던져도 다른 구독자는 계속 받는다 (알림 실패가 수신을 깨뜨리면 안 됨)', () => {
    const seen: unknown[] = [];
    const offBad = onIncomingNormalMessage(() => {
      throw new Error('boom');
    });
    const offGood = onIncomingNormalMessage((m) => seen.push(m));
    expect(() => publishIncomingNormalMessage(MSG)).not.toThrow();
    offBad();
    offGood();
    expect(seen).toEqual([MSG]);
  });
});

/**
 * 배지와 알림은 다른 것이다.
 *
 * ⚠️ 회귀 방어: 비밀채팅은 무알림(P0/P1)이 맞지만, 그걸 "버스에 발행하지 않음" 으로
 * 구현했더니 목록 **안읽음 배지까지 같이 꺼졌다**. 본문 없는 미디어 메시지도 마찬가지로
 * 알림 조건(body 유무)에 묶여 카운트가 빠졌다. 페이로드가 두 경우를 구분해 실어야
 * 구독자가 "배지는 올리고 알림은 안 띄운다" 를 결정할 수 있다.
 */
describe('IncomingNormalMessage · 배지/알림 구분', () => {
  it('비밀방 메시지도 발행된다 — isSecret 로 구분만 한다', () => {
    const seen: { conversationId: string; isSecret: boolean }[] = [];
    const off = onIncomingNormalMessage((m) => seen.push(m));

    publishIncomingNormalMessage({
      conversationId: 'r_secret',
      senderId: 'bob',
      bodyText: '',
      isSecret: true,
    });
    off();

    expect(seen).toHaveLength(1);
    expect(seen[0].conversationId).toBe('r_secret');
    expect(seen[0].isSecret).toBe(true);
  });

  it('본문이 없어도(미디어 전용) 도착 사실은 전달된다', () => {
    const seen: string[] = [];
    const off = onIncomingNormalMessage((m) => seen.push(m.bodyText));

    publishIncomingNormalMessage({
      conversationId: 'r_1',
      senderId: 'bob',
      bodyText: '',
      isSecret: false,
    });
    off();

    expect(seen).toEqual(['']);
  });
});

/**
 * ⚠️ **비밀 그룹 본문이 알림 표시줄에 새지 않도록** 하는 분리 (2026-08-17).
 *
 * `isSecret` 한 플래그가 두 가지를 겸하고 있었다:
 *   (1) 배지 버킷 키 — 비밀 1:1 은 `secret:` 접두 버킷
 *   (2) OS 알림·인앱 배너 억제
 *
 * 비밀 1:1 은 둘 다 참이라 문제가 없었다. 그런데 비밀 **그룹**은 조합이 다르다:
 * 버킷은 접두 없는 방 id 여야 하고(`unread-store` 규칙 · 방 id 는 username 과
 * 충돌할 수 없다) 알림은 막아야 한다. 겸용 플래그로는 표현할 수 없어서, 그룹
 * 도착을 발행하면서 `isSecret: true` 를 쓰면 배지가 엉뚱한 버킷으로 가고
 * `isSecret: false` 를 쓰면 **복호된 본문이 그대로 알림에 뜬다.**
 */
describe('suppressNotification · 비밀 그룹', () => {
  it('배지 버킷과 알림 억제를 따로 실을 수 있다', () => {
    const seen: {
      conversationId: string;
      isSecret: boolean;
      suppressNotification?: boolean;
    }[] = [];
    const off = onIncomingNormalMessage((m) => {
      seen.push({
        conversationId: m.conversationId,
        isSecret: m.isSecret,
        suppressNotification: m.suppressNotification,
      });
    });

    publishIncomingNormalMessage({
      conversationId: `sg_${'a'.repeat(64)}`,
      senderId: 'bob',
      bodyText: '비밀 그룹 본문',
      // 버킷은 방 id 그대로 (접두 없음) …
      isSecret: false,
      // … 알림은 막는다.
      suppressNotification: true,
    });
    off();

    expect(seen).toHaveLength(1);
    expect(seen[0].isSecret).toBe(false);
    expect(seen[0].suppressNotification).toBe(true);
  });

  it('미지정이면 undefined — 기존 호출부 계약은 그대로다', () => {
    const seen: (boolean | undefined)[] = [];
    const off = onIncomingNormalMessage((m) => seen.push(m.suppressNotification));
    publishIncomingNormalMessage(MSG);
    off();
    expect(seen[0]).toBeUndefined();
  });
});
