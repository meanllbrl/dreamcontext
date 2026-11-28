/**
 * One board open in two places of one window (the Whiteboard page and a chat's right panel, task
 * tahta-sag-panel): both are full editors on the same file, each with its own save loop. The
 * server merges every save element by element (never a blind overwrite), and each loop's poll
 * folds the other's write in. This signal only makes that poll immediate: a loop that has just
 * written tells the other editors of the same board in this window to poll now, so an edit in
 * one view shows in the other at once instead of on the next poll tick. Another window or the
 * phone still follows on its own poll.
 *
 * No React here: the dashboard tests import it directly.
 */

/** The key of one project's board: a window holds several live projects, each with its own boards. */
export function boardWriteKey(vault: string | null, slug: string): string {
  return `${vault ?? ''}\u0000${slug}`;
}

type Listener = { id: number; onWrite: () => void };
const listeners = new Map<string, Listener[]>();
let nextId = 1;

/** Follow the board's writes made by OTHER editors in this window; the returned function stops. */
export function followBoardWrites(key: string, onWrite: () => void): { id: number; stop: () => void } {
  const id = nextId++;
  const line = listeners.get(key) ?? [];
  line.push({ id, onWrite });
  listeners.set(key, line);
  return {
    id,
    stop: () => {
      const rest = (listeners.get(key) ?? []).filter((l) => l.id !== id);
      if (rest.length) listeners.set(key, rest); else listeners.delete(key);
    },
  };
}

/** Editor `from` wrote the board: every other editor of it polls now. */
export function announceBoardWrite(key: string, from: number): void {
  for (const l of [...(listeners.get(key) ?? [])]) {
    if (l.id !== from) l.onWrite();
  }
}
