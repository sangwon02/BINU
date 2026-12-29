import { senderDisplayLabel } from '@/features/chats/chat-room-model';

/**
 * 말풍선 위 발신자 이름 — 계정 아이디가 새어 나오는 것을 막는다.
 *
 * ⚠️ 실기기 제보 (2026-08-20): "상대방 말풍선에 이름이 안 뜨고 이상한 영문이 뜬다".
 * 그 영문은 서버가 발급하는 난수 아이디(`uxe99po2s1p6x` 꼴)였다.
 *
 * 어디서 새는가: 서버는 메시지를 저장할 때 `from_nickname` 을 같이 적는데 그 칼럼의
 * 기본값이 **빈 문자열**이라, 값을 안 넘기고 쓰인 행은 직렬화에서
 * `from_nickname or from_user` 를 타고 계정 아이디가 실려 나온다. 클라이언트는 그걸
 * "서버가 준 표시명" 으로 믿고 그대로 찍었다.
 *
 * 왜 헤더는 멀쩡했나: 방 제목은 대화 목록 요약과 친구 캐시에서 따로 뽑고, 거기에는
 * 이미 "요약 제목이 peerUserId 와 같으면 버린다" 는 같은 방어가 들어 있었다. 그래서
 * 증상이 **말풍선에만** 나타났다.
 */

describe('senderDisplayLabel', () => {
  it('제대로 된 닉네임은 그대로 쓴다', () => {
    expect(senderDisplayLabel('나비야', 'uxe99po2s1p6x', '상대')).toBe('나비야');
  });

  it('라벨이 발신자 아이디와 같으면 버리고 폴백을 쓴다 (이번 회귀)', () => {
    expect(senderDisplayLabel('uxe99po2s1p6x', 'uxe99po2s1p6x', '나비야')).toBe('나비야');
  });

  it('앞뒤 공백만 다른 것도 아이디로 친다', () => {
    expect(senderDisplayLabel(' uxe99po2s1p6x ', 'uxe99po2s1p6x', '나비야')).toBe('나비야');
  });

  it('⚠️ 대소문자가 다르면 **닉네임으로 인정한다**', () => {
    // 아이디 `bob` 인 사람이 닉네임을 `Bob` 으로 지은 것은 멀쩡한 닉네임이다.
    // 이 함수의 첫 판이 여기를 toLowerCase() 로 비교해서 normal-chat-thread.test.tsx
    // 의 "senderLabel 을 그대로 쓴다" 계약을 깼다.
    expect(senderDisplayLabel('Bob', 'bob', '폴백')).toBe('Bob');
  });

  it('라벨이 비었거나 없으면 폴백을 쓴다', () => {
    expect(senderDisplayLabel(null, 'u1', '나비야')).toBe('나비야');
    expect(senderDisplayLabel(undefined, 'u1', '나비야')).toBe('나비야');
    expect(senderDisplayLabel('', 'u1', '나비야')).toBe('나비야');
    expect(senderDisplayLabel('   ', 'u1', '나비야')).toBe('나비야');
  });

  it('닉네임이 아이디를 포함만 해도 그건 진짜 닉네임이다', () => {
    // 과잉 방어로 멀쩡한 이름까지 버리면 안 된다 — 같을 때만 버린다.
    expect(senderDisplayLabel('uxe99po2s1p6x님', 'uxe99po2s1p6x', '폴백')).toBe('uxe99po2s1p6x님');
  });

  it('닉네임을 아이디와 **똑같이** 지은 사람은 폴백으로 떨어진다 (허용 손실)', () => {
    // 서버 누수와 구분할 방법이 없다. 폴백도 결국 같은 사람의 표시명이라 화면은 맞다.
    expect(senderDisplayLabel('bob', 'bob', 'Bob')).toBe('Bob');
  });
});
