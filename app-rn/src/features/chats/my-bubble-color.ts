import { MASTICON_COLOR, MASTICON_IDS, type MasticonId } from '@/features/chats/veil-masticon';
import { useVeilPatternStore } from '@/features/chats/veil-pattern-store';
import { redesignColors } from '@/theme/redesign';

/**
 * 내 말풍선 색 = 설정에서 고른 마스티콘 색(2026-10-02 요청). 예전엔 라임 고정이었다.
 *
 * 말풍선 위 글자는 대부분 그대로 검정 계열(`onLime*`)이다 — 9색 중 8색은 #111 과의 대비가
 * 4.7:1 이상이다. **파랑(문어)만** 3.3:1 이라 본문이 안 읽혀서 흰 글자로 바꾼다(5.8:1).
 * 기본값은 라임이다(`veil-pattern-store`).
 */
export interface MyBubbleColors {
  /** 말풍선 배경. */
  background: string;
  /** 본문 · 제목 글자. */
  headline: string;
  /** 시각 · 보조 글자. */
  body: string;
}

const DARK_TEXT = {
  headline: redesignColors.onLimeHeadline,
  body: redesignColors.onLimeBody,
} as const;

const LIGHT_TEXT = {
  headline: '#FFFFFF',
  body: 'rgba(255,255,255,0.78)',
} as const;

/** 검정 글자 대비가 4.5:1 에 못 미치는 캐릭터. */
const LIGHT_TEXT_IDS: ReadonlySet<MasticonId> = new Set<MasticonId>(['octopus']);

// 캐릭터마다 객체 하나를 미리 만들어 둔다 — 훅이 렌더마다 같은 참조를 돌려줘야
// 말풍선 행의 memo · style 비교가 헛돌지 않는다.
const BY_ID = MASTICON_IDS.reduce(
  (all, id) => ({
    ...all,
    [id]: {
      background: MASTICON_COLOR[id],
      ...(LIGHT_TEXT_IDS.has(id) ? LIGHT_TEXT : DARK_TEXT),
    },
  }),
  {} as Record<MasticonId, MyBubbleColors>,
);

export function myBubbleColors(id: MasticonId): MyBubbleColors {
  return BY_ID[id];
}

/** 지금 고른 마스티콘 기준의 내 말풍선 색. */
export function useMyBubbleColors(): MyBubbleColors {
  return useVeilPatternStore((s) => BY_ID[s.pattern]);
}

/** 지금 고른 마스티콘 색 — 방패 · 상대 온라인 표시가 쓴다. */
export function useMasticonColor(): string {
  return useVeilPatternStore((s) => MASTICON_COLOR[s.pattern]);
}
