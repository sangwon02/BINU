/**
 * 말풍선 줄 `memo` 비교 (2026-10-22) — 쌓인 비밀 단톡에서 수신 한 통마다 화면의 말풍선이 전부
 * 다시 그려져 멈추던 것. store 가 매번 새 사본을 넘기므로 메시지는 내용으로 본다.
 */

import { sameThreadRowProps } from '@/features/chats/thread-row-memo';

const msg = (over: Record<string, unknown> = {}) => ({
  messageId: 'a',
  senderId: 'bob',
  bodyText: 'hi',
  timestamp: 1,
  status: 'delivered',
  ...over,
});

const actions = { reply: () => undefined };

describe('sameThreadRowProps', () => {
  it('내용이 같은 새 사본이면 다시 그리지 않는다', () => {
    expect(
      sameThreadRowProps(
        { item: msg(), actions, unreadReaders: 1, albumMembers: undefined },
        { item: msg(), actions, unreadReaders: 1, albumMembers: undefined },
      ),
    ).toBe(true);
  });

  it('보이는 값이 바뀌면 다시 그린다 — 상태 · 본문 · 읽음 수 · 이웃 판정', () => {
    const base = { item: msg(), actions, unreadReaders: 1, groupTail: true };
    expect(sameThreadRowProps(base, { ...base, item: msg({ status: 'failed' }) })).toBe(false);
    expect(sameThreadRowProps(base, { ...base, item: msg({ bodyText: 'edited' }) })).toBe(false);
    expect(sameThreadRowProps(base, { ...base, unreadReaders: 0 })).toBe(false);
    expect(sameThreadRowProps(base, { ...base, groupTail: false })).toBe(false);
  });

  // 묶음(같은 사람 · 같은 분 · 2026-10-23)은 **이웃** 메시지로 정해진다 — 같은 분에 새 말풍선이
  // 붙으면 줄 자신의 메시지는 그대로인데 시각(groupTail)이 빠지고, 위 쪽을 더 읽으면 이름 ·
  // 아바타(showAvatar · groupHead)가 바뀐다. 셋 다 비교에 들어가야 낡은 줄이 남지 않는다.
  it('묶음 판정(첫 말풍선 · 마지막 말풍선 · 아바타)만 바뀌어도 다시 그린다', () => {
    const base = { item: msg(), actions, showAvatar: true, groupHead: true, groupTail: true };
    expect(sameThreadRowProps(base, { ...base, item: msg() })).toBe(true);
    expect(sameThreadRowProps(base, { ...base, item: msg(), groupTail: false })).toBe(false);
    expect(sameThreadRowProps(base, { ...base, item: msg(), groupHead: false })).toBe(false);
    expect(sameThreadRowProps(base, { ...base, item: msg(), showAvatar: false })).toBe(false);
  });

  it('시각이 바뀌면(옵티미스틱 → 서버 시각) 다시 그린다', () => {
    expect(
      sameThreadRowProps({ item: msg(), actions }, { item: msg({ timestamp: 2 }), actions }),
    ).toBe(false);
  });

  it('잠금이 풀리거나 걸리면(필드가 생기고 사라짐) 다시 그린다', () => {
    const locked = { item: msg({ bodyText: null, lockedByAuthorId: 'bob' }), actions };
    const open = { item: msg(), actions };
    expect(sameThreadRowProps(locked, open)).toBe(false);
  });

  it('사진 묶음은 구성원 내용으로 본다', () => {
    const a = { item: msg(), albumMembers: [msg({ messageId: 'p1' }), msg({ messageId: 'p2' })] };
    const b = { item: msg(), albumMembers: [msg({ messageId: 'p1' }), msg({ messageId: 'p2' })] };
    const c = { item: msg(), albumMembers: [msg({ messageId: 'p1' })] };
    expect(sameThreadRowProps(a, b)).toBe(true);
    expect(sameThreadRowProps(a, c)).toBe(false);
  });

  it('함수 prop 이 바뀌면(이름 풀이 등) 다시 그린다', () => {
    expect(
      sameThreadRowProps(
        { item: msg(), resolveName: (u: string) => u },
        { item: msg(), resolveName: (u: string) => `${u}!` },
      ),
    ).toBe(false);
  });
});
