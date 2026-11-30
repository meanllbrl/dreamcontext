/**
 * Outcome helpers shared by every adapter's classifier (plan gemini-esitlik D5). Each adapter
 * owns its own patterns; core owns what a match must look like and what each outcome means.
 */
import type { Outcome } from '../contract.js';

/** A refusal reply is short: a turn of real work that mentions one is far longer. */
export const REFUSAL_MAX_CHARS = 600;

/**
 * D5's anchor rule: true only when the reply IS the refusal. The whole reply, trimmed, is short,
 * and `pattern` matches at its very start (any `g`/`y` flag dropped, so state never leaks between
 * calls). A reply that quotes the sentence ("the server said: No capacity available …") or talks
 * about it after other words is never a refusal.
 */
export function isWholeRefusal(text: unknown, pattern: RegExp): boolean {
  if (typeof text !== 'string') return false;
  const t = text.trim();
  if (!t || t.length > REFUSAL_MAX_CHARS) return false;
  const flags = pattern.flags.replace(/[gy]/g, '');
  const anchored = new RegExp(`^(?:${pattern.source})`, flags);
  return anchored.test(t);
}

/** The ladder may answer this turn again (D6): capacity on another effort or model, a limit on another account. */
export function isRetryable(o: Outcome): boolean {
  return o.kind === 'capacity' || o.kind === 'limit';
}

/** The turn did its work. Capacity and limit are never success, whatever the transport said. */
export function outcomeOk(o: Outcome): boolean {
  return o.kind === 'success';
}

/** One short line for logs and results: what the outcome was. */
export function outcomeLabel(o: Outcome): string {
  switch (o.kind) {
    case 'success': return 'success';
    case 'limit': return o.resetsAt ? `limit (resets ${new Date(o.resetsAt).toISOString()})` : 'limit';
    case 'capacity': return `capacity (${o.model})`;
    case 'signed-out': return 'signed-out';
    case 'error': return `error: ${o.text}`;
  }
}

export const SUCCESS: Outcome = { kind: 'success' };
