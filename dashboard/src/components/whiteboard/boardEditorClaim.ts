import { useLayoutEffect, useState, useSyncExternalStore } from 'react';

/**
 * One editor per board in this window (C14, task super-sag-panel). AgentSurface stays mounted while
 * other pages show, so the Super panel and the Whiteboard page can hold the same board at once:
 * the page always edits (it is where he goes to edit), else the oldest holder; any other holder
 * shows a note with the way to the page until it is released. Another window or the phone is
 * covered by the editor's own disk watch, not by this claim. A board is named by its project AND
 * slug (`boardClaimKey`): one window holds several live projects, each with its own `control-panel`.
 */

/** The claim key of one project's board. */
export function boardClaimKey(vault: string | null, slug: string): string {
  return `${vault ?? ''}\u0000${slug}`;
}


interface Holder { id: number; page: boolean }
const holders = new Map<string, Holder[]>();
const listeners = new Set<() => void>();
let nextHolder = 1;
const changed = () => { for (const l of listeners) l(); };

/** Take a place in the board's line; the returned release gives it back. */
export function claimBoardEditor(slug: string, page = false): { id: number; release: () => void } {
  const id = nextHolder++;
  const line = holders.get(slug) ?? [];
  line.push({ id, page });
  holders.set(slug, line);
  changed();
  return {
    id,
    release: () => {
      const rest = (holders.get(slug) ?? []).filter((h) => h.id !== id);
      if (rest.length) holders.set(slug, rest); else holders.delete(slug);
      changed();
    },
  };
}

/** Who edits the board now: the page's holder first, else the oldest. Null when nobody holds it. */
export function boardEditorOwner(slug: string): number | null {
  const line = holders.get(slug);
  if (!line?.length) return null;
  return (line.find((h) => h.page) ?? line[0]).id;
}

function subscribeClaims(l: () => void): () => void {
  listeners.add(l);
  return () => { listeners.delete(l); };
}

/** This mount's claim on `slug`: true while it is the one that edits. */
export function useBoardClaim(slug: string, page: boolean): boolean {
  const [mine, setMine] = useState<number | null>(null);
  useLayoutEffect(() => {
    const c = claimBoardEditor(slug, page);
    setMine(c.id);
    return () => { c.release(); setMine(null); };
  }, [slug, page]);
  const owner = useSyncExternalStore(subscribeClaims, () => boardEditorOwner(slug), () => boardEditorOwner(slug));
  return mine !== null && owner === mine;
}
