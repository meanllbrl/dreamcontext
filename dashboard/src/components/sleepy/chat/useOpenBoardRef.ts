import { useCallback } from 'react';
import { emitInstance, useVault } from '../../../context/VaultContext';
import { requestElementFocus } from '../../../lib/boardElementFocus';

/** A board chip's click: the board's page (this project's Shell), at the elements it names. */
export function useOpenBoardRef(): (board: string, ids: string[]) => void {
  const { vault, bus } = useVault();
  return useCallback((board: string, ids: string[]) => {
    requestElementFocus(vault, board, ids);
    emitInstance(bus, 'dreamcontext-agent-open-page', { page: 'whiteboards', id: board });
  }, [vault, bus]);
}
