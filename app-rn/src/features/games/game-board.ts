import { stripTtlBodyText } from '@/features/chats/normal-ttl-body-codec';

import type { GameKind } from './engines';
import { parseGameBody } from './game-body';

/**
 * 방 안 게임 순위 — 그 방에 남아 있는 게임 메시지(도전장 · 결과)만으로 각자 폰이 센다.
 *
 * 점수는 메시지 안에 이미 있다(E2EE 로 오간 본문). 그래서 서버에 점수를 따로 두지 않는다 —
 * 서버는 지금처럼 암호문만 본다. 대신 폰에 없는 메시지(사라진 메시지 · 들어오기 전 결과)는
 * 셀 수 없다. 순위표는 "이 폰이 본 판" 기준이다.
 */

/** 순위표가 읽는 메시지 — 네 스레드의 메시지가 모두 이 모양을 가진다. */
export interface GameBoardMessage {
  senderId: string;
  /** 그룹은 잠긴(못 푼) 메시지면 null — 세지 않는다. */
  bodyText: string | null;
}

export interface BoardRow {
  /** 소문자 계정 id. */
  userId: string;
  score: number;
}

/** 도전장 하나의 순위 — 도전장 주인 점수 + 그 판에 도전한 사람들. */
export interface ChallengeBoard {
  game: GameKind;
  ownerId: string;
  /** 점수 높은 순. 같은 사람은 한 번(첫 도전)만. */
  rows: BoardRow[];
}

export interface RecordRow {
  userId: string;
  wins: number;
  losses: number;
  ties: number;
}

export interface GameBoard {
  byCid: ReadonlyMap<string, ChallengeBoard>;
  /** 게임별 최고 점수 — 사람마다 한 줄, 높은 순. */
  best: Readonly<Record<GameKind, BoardRow[]>>;
  /** 대결 전적 — 승이 많은 순. */
  records: RecordRow[];
}

const byScore = (a: BoardRow, b: BoardRow) => b.score - a.score;

/**
 * 메시지 순서는 상관없다(스레드마다 최신순 · 오래된순이 다르다). 결과가 도전장보다 먼저
 * 와도 cid 로 묶는다.
 */
export function buildGameBoard(messages: readonly GameBoardMessage[]): GameBoard {
  const challenges = new Map<string, { game: GameKind; ownerId: string; score: number }>();
  const results: { cid: string; game: GameKind; userId: string; score: number; rival: number }[] =
    [];
  for (const m of messages) {
    if (m.bodyText === null) continue;
    const g = parseGameBody(stripTtlBodyText(m.bodyText));
    if (g === null) continue;
    const userId = m.senderId.toLowerCase();
    if (g.kind === 'challenge') {
      // 같은 cid 가 둘이면(재전송 등) 처음 것.
      if (!challenges.has(g.cid)) {
        challenges.set(g.cid, { game: g.game, ownerId: userId, score: g.score });
      }
    } else {
      results.push({ cid: g.cid, game: g.game, userId, score: g.score, rival: g.rival });
    }
  }

  const byCid = new Map<string, ChallengeBoard>();
  for (const [cid, c] of challenges) {
    byCid.set(cid, {
      game: c.game,
      ownerId: c.ownerId,
      rows: [{ userId: c.ownerId, score: c.score }],
    });
  }

  const record = new Map<string, RecordRow>();
  const rec = (userId: string) => {
    let r = record.get(userId);
    if (!r) {
      r = { userId, wins: 0, losses: 0, ties: 0 };
      record.set(userId, r);
    }
    return r;
  };

  const bestMap: Record<GameKind, Map<string, number>> = {
    rush: new Map(),
    swarm: new Map(),
    tower: new Map(),
    run: new Map(),
    ship: new Map(),
    bug: new Map(),
  };
  const bump = (game: GameKind, userId: string, score: number) => {
    const prev = bestMap[game].get(userId);
    if (prev === undefined || score > prev) bestMap[game].set(userId, score);
  };
  for (const c of challenges.values()) bump(c.game, c.ownerId, c.score);

  for (const r of results) {
    const board = byCid.get(r.cid);
    // 도전장 주인이 자기 도전장에 도전한 결과는 대결이 아니다 · 한 사람의 두 번째 도전은 무시.
    if (board) {
      if (board.ownerId === r.userId || board.rows.some((row) => row.userId === r.userId)) {
        continue;
      }
      board.rows.push({ userId: r.userId, score: r.score });
    }
    bump(r.game, r.userId, r.score);
    // 도전장이 폰에 없으면(사라진 메시지 등) 상대를 모른다 — 전적은 상대가 있어야 센다.
    if (!board) continue;
    const owner = rec(board.ownerId);
    const me = rec(r.userId);
    if (r.score === r.rival) {
      owner.ties += 1;
      me.ties += 1;
    } else if (r.score > r.rival) {
      me.wins += 1;
      owner.losses += 1;
    } else {
      owner.wins += 1;
      me.losses += 1;
    }
  }

  for (const b of byCid.values()) b.rows.sort(byScore);
  const toRows = (m: Map<string, number>) =>
    [...m].map(([userId, score]) => ({ userId, score })).sort(byScore);
  return {
    byCid,
    best: {
      rush: toRows(bestMap.rush),
      swarm: toRows(bestMap.swarm),
      tower: toRows(bestMap.tower),
      run: toRows(bestMap.run),
      ship: toRows(bestMap.ship),
      bug: toRows(bestMap.bug),
    },
    records: [...record.values()].sort(
      (a, b) => b.wins - a.wins || a.losses - b.losses || b.ties - a.ties,
    ),
  };
}
