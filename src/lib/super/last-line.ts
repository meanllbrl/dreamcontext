/**
 * The one line a list shows under a chat or a member (the phone's live stack, the Team list):
 * whitespace collapsed, clipped to {@link LAST_LINE_MAX} with `…`. One helper so both lists cut
 * the same way.
 */
export const LAST_LINE_MAX = 140;

/** `t` on one line, clipped; null when nothing is left. */
export function clipLine(t: string): string | null {
  const one = t.replace(/\s+/g, ' ').trim();
  if (!one) return null;
  return one.length > LAST_LINE_MAX ? `${one.slice(0, LAST_LINE_MAX - 1)}…` : one;
}

/** A code fence's own line (```` ``` ````, ```` ```ts ````, `~~~`): a marker, never words. */
const FENCE_RE = /^(?:```|~~~)/;

/** A reply's non-empty lines, split into prose and the lines inside code fences (fence lines
 *  dropped). A reply that ended in a code block showed a bare ``` under its chat (owner
 *  2026-12-17, telefon-eski-sayfa). */
function splitLines(text: string): { prose: string[]; code: string[] } {
  const prose: string[] = [];
  const code: string[] = [];
  let inFence = false;
  for (const raw of text.split('\n')) {
    const l = raw.trim();
    if (FENCE_RE.test(l)) { inFence = !inFence; continue; }
    if (l) (inFence ? code : prose).push(l);
  }
  return { prose, code };
}

/** The LAST prose line of a reply, clipped (a reply ends with what it concluded); a reply that is
 *  only code gives its first code line. */
export function lastLineOf(text: string | undefined | null): string | null {
  if (!text) return null;
  const { prose, code } = splitLines(text);
  return clipLine(prose[prose.length - 1] ?? code[0] ?? '');
}

/** The FIRST prose line of a question, clipped (a question leads with what it asks). */
export function firstLineOf(text: string | undefined | null): string | null {
  if (!text) return null;
  const { prose, code } = splitLines(text);
  return clipLine(prose[0] ?? code[0] ?? '');
}
