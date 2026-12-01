/**
 * Claude's classifier (plan gemini-esitlik D5): the limit signal the app already reads
 * (`usage-readers.ts` `parseLimitHit`: "You've hit your session limit · resets 9:40pm"), the
 * sign-in refusal, and an exit that failed. A match must BE the whole reply (`isWholeRefusal`),
 * never a reply that quotes the sentence. Claude has no capacity refusal of its own.
 */
import { parseLimitHit } from '../../../usage-readers.js';
import type { Outcome } from '../../contract.js';
import { isWholeRefusal } from '../../core/outcome.js';

/** Claude Code's limit reply, whole: today's "hit your … limit · resets …" and the older "usage limit reached|<epoch>". */
export const CLAUDE_LIMIT_RE = /\s*(?:you'?ve hit your (?:session|\d+-hour|weekly|opus|sonnet|usage) limit\b|claude (?:ai )?usage limit reached\b)/i;
/** Signed out, whole: "Invalid API key · Please run /login", "Not logged in". */
export const CLAUDE_SIGNED_OUT_RE = /\s*(?:invalid api key\b|not logged in\b|please run \/login\b|oauth token has expired\b)/i;

export function classifyClaude(input: { text: string; exitCode?: number | null; stderr?: string; model?: string }, now: number = Date.now()): Outcome {
  const text = (input.text ?? '').trim();
  if (isWholeRefusal(text, CLAUDE_LIMIT_RE)) {
    const epoch = /\|(\d{10,13})\s*$/.exec(text);
    if (epoch) {
      const n = Number(epoch[1]);
      return { kind: 'limit', resetsAt: n < 1e12 ? n * 1000 : n };
    }
    return { kind: 'limit', resetsAt: parseLimitHit(text, now).resetsAt };
  }
  if (isWholeRefusal(text, CLAUDE_SIGNED_OUT_RE)) return { kind: 'signed-out' };
  if (input.exitCode !== undefined && input.exitCode !== null && input.exitCode !== 0) {
    return { kind: 'error', text: text || (input.stderr ?? '').trim() || `Claude exited with ${input.exitCode}.` };
  }
  return { kind: 'success' };
}
