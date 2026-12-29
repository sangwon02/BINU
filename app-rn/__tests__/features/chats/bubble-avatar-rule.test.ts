/**
 * 카톡식 아바타 표시 규칙.
 *
 * ⚠️ 회귀 방어: 상대 메시지 **묶음의 첫 버블**에만 아바타가 붙어야 한다. 매 버블마다
 * 붙이면 연속 대화가 아바타로 도배되고, 아예 안 붙이면 단톡에서 누가 말했는지 알 수
 * 없다. 그리고 내 메시지엔 절대 안 붙는다.
 */

import { showsBubbleAvatar } from '@/features/chats/normal-chat-model';

const ME = 'alice';
// 같은 분(오후 2:05) 안의 시각 — 이 스위트는 보낸 사람 축만 본다. 분이 바뀌는 경계는
// `bubble-grouping.test.ts` 가 따로 고정한다.
const AT = new Date(2026, 9, 23, 14, 5, 10).getTime();
const msg = (senderId: string, timestamp: number = AT) => ({ senderId, timestamp });

describe('showsBubbleAvatar', () => {
  it('내 메시지에는 아바타를 붙이지 않는다', () => {
    expect(showsBubbleAvatar(msg(ME), msg('bob'), ME)).toBe(false);
  });

  it('대소문자가 달라도 내 메시지는 내 메시지다', () => {
    expect(showsBubbleAvatar(msg('ALICE'), msg('bob'), ME)).toBe(false);
  });

  it('대화 첫 메시지면 붙인다 (앞이 없다)', () => {
    expect(showsBubbleAvatar(msg('bob'), null, ME)).toBe(true);
  });

  it('발신자가 바뀌는 지점이면 붙인다', () => {
    expect(showsBubbleAvatar(msg('bob'), msg('carol'), ME)).toBe(true);
    // 내가 말한 다음 상대가 말해도 그 지점은 새 묶음이다.
    expect(showsBubbleAvatar(msg('bob'), msg(ME), ME)).toBe(true);
  });

  it('같은 사람이 연달아 보내면 두 번째부터는 안 붙인다', () => {
    expect(showsBubbleAvatar(msg('bob'), msg('bob'), ME)).toBe(false);
    expect(showsBubbleAvatar(msg('bob'), msg('BOB'), ME)).toBe(false);
  });

  it('같은 사람이라도 분이 바뀌면 새 묶음이라 다시 붙인다 (카톡처럼)', () => {
    const next = new Date(2026, 9, 23, 14, 6, 0).getTime();
    expect(showsBubbleAvatar(msg('bob', next), msg('bob', AT), ME)).toBe(true);
  });
});
