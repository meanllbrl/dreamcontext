/**
 * Whether this window holds words the owner wrote and has not sent: a composer draft or chip
 * written in this run, a message queued behind a running turn. A reload the window starts on its
 * own (the phone app's hand-over to the off page when its Mac is gone) asks first and stays put
 * when the answer is yes: those live in memory and would be lost. A reload the owner asks for
 * is his own call and never asks.
 */
const sources = new Set<() => boolean>();

/** Add one source of unsent words; the returned function removes it. */
export function registerUnsentSource(fn: () => boolean): () => void {
  sources.add(fn);
  return () => { sources.delete(fn); };
}

/** True when any source holds unsent words. A source that throws counts as holding some. */
export function hasUnsentText(): boolean {
  for (const fn of sources) {
    try { if (fn()) return true; } catch { return true; }
  }
  return false;
}
