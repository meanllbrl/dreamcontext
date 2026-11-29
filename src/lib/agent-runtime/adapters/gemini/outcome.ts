/**
 * Gemini's one classifier (plan gemini-esitlik D5): what a turn on the Antigravity agent really
 * was. It merges what used to live in two places (`t3-bridge/to-wire.ts` and `t3-bridge/run.ts`
 * each had a quota reader, and to-wire.ts the failure regex) and adds the capacity reply.
 *
 * Measured on agent 1.4.1:
 *  - out of quota, the agent answers with a normal reply, not an error (2 Nov 2026): "Usage Limit
 *    Reached\n\nYou have reached your current quota for this period. Your limit will reset in 6
 *    days, 17 hours.";
 *  - without server capacity for one model at one effort, also a normal reply (29 Nov 2026,
 *    account `primary`): "No capacity available for model <id> on the server". The account is not
 *    blocked: the same minute another model answered, and the quota was unused;
 *  - a lost sign-in and a hard quota refusal come as T3 failures with the agent's own words.
 *
 * D5's anchor rule: a reply counts as the refusal only when the whole reply IS the refusal (short,
 * matched at its start, `isWholeRefusal`). A reply that quotes the sentence is success.
 *
 * Pure: no I/O. Imports only core and the contract.
 */
import type { Outcome } from '../../contract.js';
import { isWholeRefusal } from '../../core/outcome.js';

/** The capacity reply, as the whole reply. Group 1 = the model id the server named. */
export const GEMINI_CAPACITY_RE = /no capacity available for model\s+([A-Za-z0-9][A-Za-z0-9._:@[\]-]{0,127}?)\s+on the server\b/i;
/** The quota reply, as the whole reply (either of its two sentences may open it). */
export const GEMINI_QUOTA_RE = /usage limit reached\b|you have reached your current quota for this period\b/i;
/** The quota reply's reset ("Your limit will reset in 6 days, 17 hours."). */
const RESET_RE = /reset in ((?:\d+\s*(?:days?|hours?|minutes?|mins?)[,\s]*(?:and\s+)?)+)/i;

/** A T3 failure message (never a reply): which refusal it names. Capacity is checked first. */
export function geminiFailureKind(message: string): 'capacity' | 'limit' | 'signed-out' | null {
  if (typeof message !== 'string' || !message) return null;
  if (/\bno capacity available\b/i.test(message)) return 'capacity';
  if (/resource.?exhausted|quota|rate.?limit|too many requests|\b429\b/i.test(message)) return 'limit';
  if (/\bsign(ed)?[ -]?(in(to)?|out)\b|unauthenticated|authentication.?required|re-?authenticate|\b401\b/i.test(message)) return 'signed-out';
  return null;
}

/** When the quota reply says the account is free again (ms), or null when it names no reset. */
export function geminiQuotaResetMs(text: string, now: number = Date.now()): number | null {
  const m = RESET_RE.exec(text);
  if (!m) return null;
  const unit: Record<string, number> = { day: 86_400_000, hour: 3_600_000, min: 60_000 };
  let ms = 0;
  for (const [, n, u] of m[1]!.matchAll(/(\d+)\s*(day|hour|min)/gi)) ms += Number(n) * unit[u!.toLowerCase()]!;
  return ms > 0 ? now + ms : null;
}

/**
 * The quota reply, read as a limit with the reset it names. `null` = not that reply; `{ resetsAtMs:
 * null }` = the limit, reset unknown. Only the whole reply counts (D5).
 */
export function geminiQuotaReply(text: unknown, now: number = Date.now()): { resetsAtMs: number | null } | null {
  if (!isWholeRefusal(text, GEMINI_QUOTA_RE)) return null;
  return { resetsAtMs: geminiQuotaResetMs(String(text), now) };
}

/** The capacity reply: the model the server named (or `fallback`), or null when the reply is not that. */
export function geminiCapacityReply(text: unknown, fallback = ''): { model: string } | null {
  if (!isWholeRefusal(text, GEMINI_CAPACITY_RE)) return null;
  const named = GEMINI_CAPACITY_RE.exec(String(text).trim())?.[1] ?? '';
  return { model: named || fallback };
}

/**
 * D5 for Gemini. A clean turn (`exitCode` 0 or absent) is judged by its whole reply only. A failed
 * one (non-zero `exitCode`) by its failure words, in the reply text or stderr.
 */
export function classifyGemini(input: { text: string; exitCode?: number | null; stderr?: string; model?: string; now?: number }): Outcome {
  const text = typeof input.text === 'string' ? input.text : '';
  const capacity = geminiCapacityReply(text, input.model ?? '');
  if (capacity) return { kind: 'capacity', model: capacity.model };
  const quota = geminiQuotaReply(text, input.now);
  if (quota) return { kind: 'limit', resetsAt: quota.resetsAtMs };
  const failed = input.exitCode !== undefined && input.exitCode !== null && input.exitCode !== 0;
  if (!failed) return { kind: 'success' };
  const words = [text, input.stderr ?? ''].filter(Boolean).join('\n');
  const kind = geminiFailureKind(words);
  if (kind === 'capacity') {
    const named = /no capacity available for model\s+([A-Za-z0-9][A-Za-z0-9._:@[\]-]{0,127}?)\s+on the server\b/i.exec(words)?.[1] ?? '';
    return { kind: 'capacity', model: named || input.model || '' };
  }
  if (kind === 'limit') return { kind: 'limit', resetsAt: geminiQuotaResetMs(words, input.now) };
  if (kind === 'signed-out') return { kind: 'signed-out' };
  return { kind: 'error', text: text.trim() || (input.stderr ?? '').trim() || `Gemini exited with ${String(input.exitCode)}.` };
}
