/**
 * 말풍선 묶음 — 카톡처럼 **같은 사람 · 같은 날 · 같은 분(HH:mm)** 에 이어 보낸 것끼리 묶는다
 * (2026-10-23).
 *
 * 사용자 제보: "내 메시지 옆에 시간이 한 번만 떠야 하는데 계속 떠 있다". 예전 묶음은 보낸 사람만
 * 봐서, 같은 사람이 몇 시간에 걸쳐 보낸 말풍선이 한 묶음이 되었고(상대 시각이 맨 끝에 한 번만),
 * 내 말풍선은 묶음과 상관없이 시각이 매번 붙었다.
 *
 * 묶음 하나에 붙는 것: 이름 · 아바타 · 위 여백은 첫 말풍선, 시각은 마지막 말풍선. 화면은
 * inverted FlatList 라 표시 배열(최신순)에서 더 오래된 이웃은 `data[i + 1]`, 더 최근 이웃은
 * `data[i - 1]` 이다 — 아래 "화면 축" 스위트가 그 방향까지 같이 못 박는다.
 *
 * 시각은 전부 **기기 시간대**로 만든다(`new Date(y, m, d, h, min, s)`) — 라벨
 * (`formatNormalMessageTime`)과 같은 축이라야 "라벨이 같은 두 말풍선만 같은 묶음" 이 된다.
 */

import {
  isBubbleGroupHead,
  isBubbleGroupTail,
  sameBubbleGroup,
  sameLocalMinute,
  showsBubbleAvatar,
} from '@/features/chats/normal-chat-model';

const at = (d: number, h: number, min: number, s = 0) => new Date(2026, 9, d, h, min, s).getTime();
const msg = (senderId: string, timestamp: number) => ({ senderId, timestamp });

describe('sameLocalMinute', () => {
  it('같은 분 안이면 초가 달라도 같다', () => {
    expect(sameLocalMinute(at(23, 14, 5, 0), at(23, 14, 5, 59))).toBe(true);
  });

  it('분이 바뀌는 경계 — 1초 차이라도 다른 분이다', () => {
    expect(sameLocalMinute(at(23, 14, 5, 59), at(23, 14, 6, 0))).toBe(false);
  });

  it('날짜가 바뀌는 경계 — 자정을 넘으면 다른 분이다', () => {
    expect(sameLocalMinute(at(23, 23, 59, 50), at(24, 0, 0, 5))).toBe(false);
  });

  it('하루 뒤 같은 HH:mm 은 다른 분이다', () => {
    expect(sameLocalMinute(at(22, 14, 5, 10), at(23, 14, 5, 10))).toBe(false);
  });

  it('시각이 숫자가 아니면 묶지 않는다', () => {
    expect(sameLocalMinute(Number.NaN, at(23, 14, 5))).toBe(false);
    expect(sameLocalMinute(Number.NaN, Number.NaN)).toBe(false);
  });
});

describe('sameBubbleGroup', () => {
  it('같은 사람 · 같은 분이면 한 묶음이다 (대소문자 무시)', () => {
    expect(sameBubbleGroup(msg('bob', at(23, 14, 5, 1)), msg('BOB', at(23, 14, 5, 40)))).toBe(true);
  });

  it('보낸 사람이 바뀌면 같은 분이라도 새 묶음이다', () => {
    expect(sameBubbleGroup(msg('bob', at(23, 14, 5, 1)), msg('alice', at(23, 14, 5, 2)))).toBe(
      false,
    );
  });

  it('같은 사람이라도 분이 바뀌면 새 묶음이다', () => {
    expect(sameBubbleGroup(msg('bob', at(23, 14, 5, 59)), msg('bob', at(23, 14, 6, 0)))).toBe(
      false,
    );
  });

  it('같은 사람이라도 날짜가 바뀌면 새 묶음이다', () => {
    expect(sameBubbleGroup(msg('bob', at(23, 23, 59, 59)), msg('bob', at(24, 0, 0, 0)))).toBe(
      false,
    );
  });
});

describe('화면 축 — inverted 목록에서 첫 말풍선 · 마지막 말풍선', () => {
  // 오래된 순:
  //   a1 a2 (alice 14:05) | b1 (bob 14:05) | b2 b3 (bob 14:06) | b4 (bob 다음 날 14:06)
  const oldestFirst = [
    { id: 'a1', ...msg('alice', at(23, 14, 5, 1)) },
    { id: 'a2', ...msg('alice', at(23, 14, 5, 30)) },
    { id: 'b1', ...msg('bob', at(23, 14, 5, 40)) },
    { id: 'b2', ...msg('bob', at(23, 14, 6, 2)) },
    { id: 'b3', ...msg('bob', at(23, 14, 6, 10)) },
    { id: 'b4', ...msg('bob', at(24, 14, 6, 10)) },
  ];
  // 화면에 넘기는 배열은 최신순이다(index 0 = 맨 아래 = 가장 최신).
  const data = [...oldestFirst].reverse();
  const heads = data.filter((m, i) => isBubbleGroupHead(m, data[i + 1])).map((m) => m.id);
  const tails = data.filter((m, i) => isBubbleGroupTail(m, data[i - 1])).map((m) => m.id);

  it('시각은 묶음의 마지막(가장 최근) 말풍선에만 붙는다', () => {
    expect(tails.sort()).toEqual(['a2', 'b1', 'b3', 'b4']);
  });

  it('이름 · 아바타 · 위 여백은 묶음의 첫(가장 오래된) 말풍선에만 붙는다', () => {
    expect(heads.sort()).toEqual(['a1', 'b1', 'b2', 'b4']);
  });

  it('아바타는 상대 묶음의 첫 말풍선에만 — 내 묶음에는 없다', () => {
    const avatars = data
      .filter((m, i) => showsBubbleAvatar(m, data[i + 1], 'alice'))
      .map((m) => m.id);
    expect(avatars.sort()).toEqual(['b1', 'b2', 'b4']);
  });

  it('혼자 있는 말풍선은 첫 말풍선이자 마지막 말풍선이다', () => {
    const only = msg('bob', at(23, 14, 5));
    expect(isBubbleGroupHead(only, undefined)).toBe(true);
    expect(isBubbleGroupTail(only, undefined)).toBe(true);
  });
});
