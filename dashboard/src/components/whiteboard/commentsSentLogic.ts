/**
 * "Send open comments to Claude" remembers what it already sent (the owner got the same two
 * comments twice from a button that stayed active). A comment counts as sent while its words and
 * its thread are unchanged; a new comment, an edit or a new reply makes it unsent again. Pure
 * (no React): root vitest pins it. One rule for every surface (Studio asset, screen, part, theme).
 */
import type { BoardComment } from './commentsLogic';

/** What the sender saw of a comment: its text and the last word of the owner's side of the thread
 *  (an agent's answer never makes a sent comment unsent: Claude replying is not new to send). */
export function commentSig(c: BoardComment): string {
  const mine = c.replies.filter((r) => r.by !== 'agent');
  const last = mine.length ? mine[mine.length - 1] : null;
  return `${c.text}\u0000${mine.length}\u0000${last ? `${last.id}:${last.text}` : ''}`;
}

/** The sent record of one board: comment id to the signature it was sent with. */
export type SentRecord = Readonly<Record<string, string>>;

/** The open comments not yet sent in their present state. */
export function unsentComments(open: readonly BoardComment[], sent: SentRecord): BoardComment[] {
  return open.filter((c) => sent[c.id] !== commentSig(c));
}

/** The record after these comments went out. */
export function withSent(sent: SentRecord, sentNow: readonly BoardComment[]): SentRecord {
  const next: Record<string, string> = { ...sent };
  for (const c of sentNow) next[c.id] = commentSig(c);
  return next;
}

/** Where open comments go: the Super Agent when one takes them, else a new chat (a place, not a
 *  tool id: the shown name stays Claude). One name for every surface. */
export type SendTarget = 'super' | 'chat';
export const TARGET_NAME: Readonly<Record<SendTarget, string>> = { super: 'Super Agent', chat: 'Claude' };

/** The target a send went to (kept next to the sent record, so "Sent to ..." stays true after a remount). */
const TARGET_KEY = (board: string): string => `dreamcontext.comments.sentTo.${board}`;
export function readSentTarget(board: string): SendTarget {
  try {
    // Any kept value that is not the Super was a new chat (also what an earlier build kept).
    const kept = globalThis.sessionStorage?.getItem(TARGET_KEY(board));
    return kept && kept !== 'super' ? 'chat' : 'super';
  } catch { return 'super'; }
}
export function keepSentTarget(board: string, to: SendTarget): void {
  try { globalThis.sessionStorage?.setItem(TARGET_KEY(board), to); } catch { /* private mode */ }
}

/** The send button's text: who will take it before, who took it after. */
export function sendButtonLabel(
  t: (k: string) => string,
  s: { sending: boolean; done: boolean; count: number; target: SendTarget },
): string {
  const to = TARGET_NAME[s.target];
  if (s.sending) return t('studio.sending');
  if (s.done) return t('studio.sentState').replace('{to}', to);
  return t(s.count === 1 ? 'studio.sendOne' : 'studio.sendN').replace('{n}', String(s.count)).replace('{to}', to);
}

const KEY = (board: string): string => `dreamcontext.comments.sent.${board}`;

/** The kept record (survives a remount and a reload of the tab); empty when none or unreadable. */
export function readSent(board: string): SentRecord {
  try {
    const raw = globalThis.sessionStorage?.getItem(KEY(board));
    const v = raw ? JSON.parse(raw) : null;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as SentRecord) : {};
  } catch { return {}; }
}

export function keepSent(board: string, rec: SentRecord): void {
  try { globalThis.sessionStorage?.setItem(KEY(board), JSON.stringify(rec)); } catch { /* private mode: lasts this page */ }
}

/** A held record is one board's: for another board (the panel moved flows mid-send) the kept record is read. */
export function recordFor(held: { board: string; rec: SentRecord }, board: string): SentRecord {
  return held.board === board ? held.rec : readSent(board);
}
