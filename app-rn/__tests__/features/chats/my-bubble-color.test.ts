/**
 * 내 말풍선 색 = 고른 마스티콘 색(2026-10-02). 글자는 배경과 대비가 서야 한다 —
 * 파랑(문어)만 흰 글자, 나머지는 검정 계열.
 */

import { myBubbleColors } from '@/features/chats/my-bubble-color';
import { MASTICON_COLOR, MASTICON_IDS } from '@/features/chats/veil-masticon';
import { PEER_ACTIVITY, peerActivityDotColor } from '@/features/chats/peer-presence';
import { redesignColors } from '@/theme/redesign';

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe('내 말풍선 색', () => {
  it('배경은 캐릭터 색이고, 본문 글자 대비는 4.5:1 이상이다', () => {
    for (const id of MASTICON_IDS) {
      const colors = myBubbleColors(id);
      expect(colors.background).toBe(MASTICON_COLOR[id]);
      expect(contrast(colors.background, colors.headline)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('기본값은 라임이다 — 고른 적이 없으면 앱 강조색과 같은 말풍선 · 가림 무늬 (2026-10-14)', () => {
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- 새 스토어 인스턴스의 초기값을 본다
      const { useVeilPatternStore } = require('@/features/chats/veil-pattern-store') as {
        useVeilPatternStore: { getState(): { pattern: string } };
      };
      expect(useVeilPatternStore.getState().pattern).toBe('lime');
    });
  });

  it('파랑(문어)만 흰 글자다', () => {
    expect(myBubbleColors('octopus').headline).toBe('#FFFFFF');
    expect(myBubbleColors('lime').headline).toBe(redesignColors.onLimeHeadline);
  });

  it('상대 온라인 점은 넘긴 색을 쓴다', () => {
    expect(peerActivityDotColor(PEER_ACTIVITY.activeHere, MASTICON_COLOR.red)).toBe(
      MASTICON_COLOR.red,
    );
  });
});
