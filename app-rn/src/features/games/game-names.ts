import type { GameKind } from './engines';

/** 고르기 목록 순서 · 설명. Run · Ship · Bug 는 옛 도전장에만 나온다(`engines` 의 `GAME_KIND`). */
export const GAMES: readonly { kind: GameKind; descEn: string; descKo: string }[] = [
  { kind: 'rush', descEn: 'Stop the alien invasion', descKo: '줄지어 내려오는 외계인 막기' },
  { kind: 'swarm', descEn: 'Shoot down diving raiders', descKo: '날아드는 외계 편대 격추하기' },
  {
    kind: 'tower',
    descEn: 'Climb the station, grab crystals',
    descKo: '우주정거장을 오르며 결정 모으기',
  },
];

const NAMES: Record<GameKind, string> = {
  rush: 'Alien Rush',
  swarm: 'Star Swarm',
  tower: 'Station Climb',
  run: 'Run',
  ship: 'Ship',
  bug: 'Bug',
};

export function gameName(kind: GameKind): string {
  return NAMES[kind];
}
