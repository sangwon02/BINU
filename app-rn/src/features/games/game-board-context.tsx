import { createContext, useContext, useMemo, type ReactNode } from 'react';

import { buildGameBoard, type GameBoard, type GameBoardMessage } from './game-board';

interface GameBoardValue {
  board: GameBoard;
  /** 계정 id → 화면 이름(나면 "나"). */
  nameOf: (userId: string) => string;
}

const GameBoardContext = createContext<GameBoardValue | null>(null);

/**
 * 스레드가 자기 메시지로 순위를 세서 아래(게임 카드 · 게임 화면)에 내려 준다. 행 셀은 memo 라
 * prop 으로 내리면 순위가 바뀔 때마다 모든 행이 다시 그려진다 — context 면 게임 카드만 다시 그린다.
 */
export function GameBoardProvider({
  messages,
  nameOf,
  children,
}: {
  messages: readonly GameBoardMessage[];
  nameOf: (userId: string) => string;
  children: ReactNode;
}) {
  const board = useMemo(() => buildGameBoard(messages), [messages]);
  const value = useMemo(() => ({ board, nameOf }), [board, nameOf]);
  return <GameBoardContext.Provider value={value}>{children}</GameBoardContext.Provider>;
}

/** 스레드 밖(테스트 등)에서는 null — 순위 없이 그린다. */
export function useGameBoard(): GameBoardValue | null {
  return useContext(GameBoardContext);
}
