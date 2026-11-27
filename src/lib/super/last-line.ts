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

/** The LAST non-empty line of a reply, clipped (a reply ends with what it concluded). */
export function lastLineOf(text: string | undefined | null): string | null {
  if (!text) return null;
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  return clipLine(lines[lines.length - 1] ?? '');
}

/** The FIRST non-empty line of a question, clipped (a question leads with what it asks). */
export function firstLineOf(text: string | undefined | null): string | null {
  if (!text) return null;
  return clipLine(text.split('\n').find((l) => l.trim()) ?? '');
}
