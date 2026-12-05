/**
 * "Show these elements" asked of a board (a board chip in the chat). Taken once: by the board's
 * open fit when it was not on screen, or at once by the board already open.
 */
const pending = new Map<string, string[]>();
const listeners = new Map<string, () => void>();
const keyOf = (vault: string | null | undefined, slug: string) => `${vault ?? ''}\n${slug}`;

export function requestElementFocus(vault: string | null | undefined, slug: string, ids: readonly string[]): void {
  const key = keyOf(vault, slug);
  if (!ids.length) { pending.delete(key); return; }
  pending.set(key, [...ids]);
  listeners.get(key)?.();
}

export function takeElementFocus(vault: string | null | undefined, slug: string): string[] | null {
  const key = keyOf(vault, slug);
  const ids = pending.get(key) ?? null;
  pending.delete(key);
  return ids;
}

/** The open board hears a request made while it is on screen. */
export function onElementFocus(vault: string | null | undefined, slug: string, fn: () => void): () => void {
  const key = keyOf(vault, slug);
  listeners.set(key, fn);
  return () => { if (listeners.get(key) === fn) listeners.delete(key); };
}
