import { createContext, useContext } from 'react';
import type { BoardDesignState } from './boardDesign';

/**
 * The board's design (C6), handed to every design card through context: a widget slot is
 * memoised on its own element, so a token edit on the theme card reaches the instances only
 * through here. The value object changes only when the design signature moves.
 */
export const BoardDesignContext = createContext<BoardDesignState | null>(null);

/** The board's design, or null outside a board that provides one (a card then resolves itself). */
export function useBoardDesign(): BoardDesignState | null {
  return useContext(BoardDesignContext);
}
