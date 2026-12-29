/**
 * 키보드 이모지만 보낸 글 (2026-11-09) — 몇 개든 말풍선 없이, 글자가 섞이면 평소 말풍선.
 */
import { emojiOnlyCount, emojiOnlyTextStyle } from '@/features/chats/emoji-only';

describe('emojiOnlyCount', () => {
  it.each([
    ['😀', 1],
    ['👍🏽', 1], // 피부색은 한 개
    ['👨‍👩‍👧‍👦', 1], // ZWJ 가족도 한 개
    ['🇰🇷', 1], // 국기(지역 문자 둘)
    ['❤️', 1], // 이모지 표시 선택자
    ['1️⃣', 1], // 키캡
    ['😀😂', 2],
    [' 👍 👍 👍 ', 3], // 공백은 무시
    ['😀😀😀😀😀😀😀😀😀😀', 10], // 몇 개든 말풍선 없이
  ])('%s → %i', (text, count) => {
    expect(emojiOnlyCount(text)).toBe(count);
  });

  it.each(['', '   ', 'ㅋㅋ😂', '좋아👍', '1', ':)', 'hi'])('%j 는 이모지만이 아니다', (text) => {
    expect(emojiOnlyCount(text)).toBe(0);
  });
});

describe('emojiOnlyTextStyle', () => {
  it('하나면 크게, 여러 개면 개수와 상관없이 같은 크기', () => {
    const one = emojiOnlyTextStyle('😀');
    const two = emojiOnlyTextStyle('😀😀');
    const three = emojiOnlyTextStyle('😀😀😀');
    expect(one!.fontSize).toBeGreaterThan(two!.fontSize);
    expect(two).toEqual(three);
    expect(one!.lineHeight).toBeGreaterThan(one!.fontSize);
  });

  it('이모지만이 아니면 null — 평소 말풍선', () => {
    expect(emojiOnlyTextStyle('안녕 😀')).toBeNull();
  });
});
