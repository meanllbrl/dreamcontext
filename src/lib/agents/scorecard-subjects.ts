import { join } from 'node:path';
import { listAgentSessions } from '../local-store.js';
import { newTalkLookup, readTalkRows } from './talks.js';

/**
 * The member's chat replies as things the owner rates (plan serbest-puan): one reply is
 * `chat:<sessionId>#<ms>`, its Claude session (a talk this Mac recorded for the member) and the
 * reply's transcript time. Read from the transcript, never from what a client says: a key names
 * only a reply that is really there.
 */

/** Rows read per talk: a long chat's early replies are read, not cut. */
const ROWS_PER_TALK = 5_000;

export interface ChatReply {
  /** `chat:<sessionId>#<ms>` (no project prefix: the caller's scope adds it). */
  key: string;
  sessionId: string;
  at: string;
  /** What the reply was about: the owner's message it answered, else its own first line. */
  title: string;
  text: string;
  /** Which of his turns it answers (the count of his messages before it). */
  turn: number;
}

/** One readable line of a message: markdown marks out, at most 120 characters. */
export function lineOf(text: string): string {
  const line = text.split('\n').map((l) => l.replace(/^[#>*\-\s]+/, '').replace(/[*_`]+/g, '').trim()).find(Boolean) ?? '';
  return line.length > 120 ? `${line.slice(0, 119)}…` : line;
}

const fold = (t: string): string => t.normalize('NFKC').toLocaleLowerCase('tr').replace(/[*_`#>]/g, '').replace(/\s+/g, ' ').trim();

/** Every reply of one talk of the member, oldest first; [] when the talk is not the member's here. */
export function talkReplies(projectRoot: string, member: string, sessionId: string, home?: string): ChatReply[] {
  if (!/^[0-9A-Za-z-]{8,64}$/.test(sessionId)) return [];
  if (!listAgentSessions(projectRoot, member, home).some((s) => s.id === sessionId)) return [];
  const path = newTalkLookup(join(projectRoot, '_dream_context'), home).find(sessionId);
  if (!path) return [];
  const { rows } = readTalkRows(path, sessionId, ROWS_PER_TALK);
  const out: ChatReply[] = [];
  let ask = '';
  let turn = 0;
  for (const r of rows) {
    if (r.kind === 'user') { ask = r.text; turn++; continue; }
    const ms = Date.parse(r.at);
    if (!Number.isFinite(ms) || !r.text.trim()) continue;
    out.push({ key: `chat:${sessionId}#${ms}`, sessionId, at: new Date(ms).toISOString(), title: lineOf(ask) || lineOf(r.text) || 'Chat reply', text: r.text, turn });
  }
  return out;
}

/**
 * The reply a rating names: by its exact key time, or (the chat's own Rate button, which knows the
 * text it shows, not its transcript time) the newest reply whose text starts like `text`.
 */
export function findChatReply(projectRoot: string, member: string, q: { sessionId: string; ms?: number; text?: string }, home?: string): ChatReply | null {
  const all = talkReplies(projectRoot, member, q.sessionId, home);
  if (q.ms !== undefined) return all.find((r) => Date.parse(r.at) === q.ms) ?? null;
  const want = fold(q.text ?? '').slice(0, 120);
  if (!want) return all[all.length - 1] ?? null;
  for (let i = all.length - 1; i >= 0; i--) {
    const have = fold(all[i].text);
    if (have.startsWith(want) || (have.length >= 20 && want.startsWith(have))) return all[i];
  }
  return null;
}

/**
 * The member's recent chat replies a rating can name, newest first: the LAST reply of each of his
 * turns (the answer, not the words in between), from talks active in the last `days` days.
 */
export function recentChatReplies(projectRoot: string, member: string, opts: { days?: number; now?: Date; home?: string } = {}): ChatReply[] {
  const since = (opts.now ?? new Date()).getTime() - (opts.days ?? 14) * 86_400_000;
  const out: ChatReply[] = [];
  for (const s of listAgentSessions(projectRoot, member, opts.home)) {
    const replies = talkReplies(projectRoot, member, s.id, opts.home);
    // The last reply before each next turn of his: a turn's answer.
    for (let i = 0; i < replies.length; i++) {
      const next = replies[i + 1];
      const last = !next || next.turn !== replies[i].turn;
      if (last && Date.parse(replies[i].at) >= since) out.push(replies[i]);
    }
  }
  return out.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}
