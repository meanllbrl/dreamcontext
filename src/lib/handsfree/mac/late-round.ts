/**
 * For a ping loop: did this round come LATE? Then the process (or the Mac) stood still, and an
 * answer may be waiting unread behind it: a socket still silent gets one more round, never the
 * blame. Call it once per round.
 */
export function lateRound(everyMs: () => number): () => boolean {
  let at = Date.now();
  return () => {
    const late = Date.now() - at > everyMs() * 1.5;
    at = Date.now();
    return late;
  };
}
