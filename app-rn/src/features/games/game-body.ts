import { isGameKind, type GameKind } from './engines';

/**
 * 게임 메시지 본문 — 이모티콘 · 카드와 같은 규칙의 **글 메시지**다. 첫 줄이 태그, 아래가 `key=value`.
 * 그래서 다른 글처럼 E2EE 로 봉인되고, 서버는 게임을 하는지도 모른다.
 *
 *   [[BINU_GAME]]
 *   kind=challenge        (도전장 · 처음 한 사람) | result (도전한 결과)
 *   game=rush             (rush · swarm · tower · 옛 run · ship · bug)
 *   cid=7f3a9c1e20b4      (도전 번호 — 결과가 어느 도전장의 것인지)
 *   seed=123456789        (판 — 도전자도 같은 판을 한다)
 *   score=103
 *   rival=103             (result 만 — 도전장의 점수. 결과 카드가 혼자서 승패를 그린다)
 *   label=Run 103점        (태그를 모르는 옛 앱이 원문을 보일 때 읽히라고)
 */

export const GAME_TAG = '[[BINU_GAME]]';

export const GAME_MSG = {
  challenge: 'challenge',
  result: 'result',
} as const;
export type GameMsgKind = (typeof GAME_MSG)[keyof typeof GAME_MSG];

export interface GameChallenge {
  kind: 'challenge';
  game: GameKind;
  cid: string;
  seed: number;
  score: number;
}

export interface GameResult {
  kind: 'result';
  game: GameKind;
  cid: string;
  seed: number;
  score: number;
  /** 도전장 점수. */
  rival: number;
}

export type GameMessage = GameChallenge | GameResult;

const MAX_SCORE = 99_999;

function int(v: string | undefined, max: number): number | null {
  if (v === undefined || !/^\d{1,10}$/.test(v)) return null;
  const n = Number(v);
  return n <= max ? n : null;
}

export function isGameBody(body: string): boolean {
  return body.replace(/^\s+/, '').startsWith(GAME_TAG);
}

/** 게임 메시지면 무엇인지, 아니면(또는 깨졌으면) null. */
export function parseGameBody(body: string): GameMessage | null {
  const trimmed = body.replace(/^\s+/, '');
  if (!trimmed.startsWith(GAME_TAG)) return null;
  const map: Record<string, string> = {};
  for (const line of trimmed.slice(GAME_TAG.length).split('\n')) {
    const at = line.indexOf('=');
    if (at <= 0) continue;
    map[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  const game = map.game;
  const cid = map.cid ?? '';
  const seed = int(map.seed, 0xffffffff);
  const score = int(map.score, MAX_SCORE);
  if (!isGameKind(game) || !/^[a-z0-9]{6,32}$/.test(cid) || seed === null || score === null) {
    return null;
  }
  if (map.kind === GAME_MSG.challenge) return { kind: 'challenge', game, cid, seed, score };
  if (map.kind === GAME_MSG.result) {
    const rival = int(map.rival, MAX_SCORE);
    if (rival === null) return null;
    return { kind: 'result', game, cid, seed, score, rival };
  }
  return null;
}

export function buildGameBody(msg: GameMessage, label: string): string {
  const safeLabel = label.replace(/[\n=]/g, ' ').trim();
  const lines = [
    GAME_TAG,
    `kind=${msg.kind}`,
    `game=${msg.game}`,
    `cid=${msg.cid}`,
    `seed=${msg.seed >>> 0}`,
    `score=${Math.max(0, Math.min(MAX_SCORE, Math.floor(msg.score)))}`,
  ];
  if (msg.kind === 'result') lines.push(`rival=${Math.max(0, Math.floor(msg.rival))}`);
  lines.push(`label=${safeLabel}`);
  return lines.join('\n');
}

/** 새 도전 번호 — 12자리 16진수. */
export function newChallengeId(): string {
  let s = '';
  for (let i = 0; i < 12; i += 1) s += Math.floor(Math.random() * 16).toString(16);
  return s;
}
