import { lstatSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { resolveAgentSession } from '../agent-session-map.js';
import { handoffBackMap } from '../handoff-chain.js';
import { listAgentSessions } from '../local-store.js';
import { superRecordPath } from '../super/store.js';
import { SUPER_EVENT_PREFIXES } from '../super/types.js';
import { isServerContinuationText } from '../usage-readers.js';
import { isSuperSubject } from './scorecard.js';
import { newTalkLookup, readTalkRows, type TalkLookup } from './talks.js';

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
  /** The Super only: the turn it answers is his words, not a turn the server injected. */
  owner?: boolean;
  /** The Super only: a message of his was folded into this turn after it, so the turn ran on. */
  cut?: boolean;
}

/** One readable line of a message: markdown marks out, at most 120 characters. */
export function lineOf(text: string): string {
  const line = text.split('\n').map((l) => l.replace(/^[#>*\-\s]+/, '').replace(/[*_`]+/g, '').trim()).find(Boolean) ?? '';
  return line.length > 120 ? `${line.slice(0, 119)}…` : line;
}

const fold = (t: string): string => t.normalize('NFKC').toLocaleLowerCase('tr').replace(/[*_`#>]/g, '').replace(/\s+/g, ' ').trim();

/** What one read of the member's talks shares: its sessions here and one transcript lookup. */
interface TalkIndex {
  ids: Set<string>;
  lookup: TalkLookup;
  /** The id a talk is keyed by (the Super's pin, whichever of its ids a caller holds). */
  canon?: (sessionId: string) => string;
  /**
   * The Super only: the conversations its pane shows, oldest first (the current one and those it
   * took over by context handoffs, `inHandoffChain`). Its replies are read across all of them and
   * keyed by the pin, so a reply on the pane's older page is as ratable as a new one.
   */
  chain?: string[];
}

/**
 * The project's Super session (plan super-yildiz C2): its pin id from the main Super record, read
 * from disk, never from what a client says. Null when the project has no Super yet.
 */
export function superPin(projectRoot: string): string | null {
  const file = superRecordPath(join(projectRoot, '_dream_context'), 'main');
  try {
    if (!lstatSync(file).isFile()) return null;
    const raw = JSON.parse(readFileSync(file, 'utf-8')) as { session?: unknown };
    return typeof raw.session === 'string' && /^[0-9A-Za-z-]{8,64}$/.test(raw.session) ? raw.session : null;
  } catch { return null; }
}

function talkIndex(projectRoot: string, member: string, home?: string): TalkIndex {
  const contextRoot = join(projectRoot, '_dream_context');
  const lookup = newTalkLookup(contextRoot, home);
  if (isSuperSubject(member)) {
    // The Super's chat is one pane: its pin id, whose transcript rotates on "New session" (the
    // session map). Inside it, a CLI holds the CURRENT Claude id: it names the same talk.
    const pin = superPin(projectRoot);
    // The pane's chain, like the chat history's `session=` pages: the current conversation (the
    // pin's transcript) and every one it took over by a handoff.
    const tipPath = pin ? lookup.find(pin) : null;
    const tip = tipPath ? basename(tipPath, '.jsonl') : pin;
    const chain: string[] = [];
    if (tip) {
      const back = handoffBackMap(contextRoot);
      const seen = new Set<string>([tip]);
      chain.push(tip);
      for (let cur = back.get(tip); cur && !seen.has(cur); cur = back.get(cur)) { seen.add(cur); chain.unshift(cur); }
    }
    const own = new Set(chain);
    const canon = (sid: string): string => (pin && sid !== pin && (own.has(sid) || resolveAgentSession(contextRoot, pin) === sid) ? pin : sid);
    return { ids: new Set(pin ? [pin] : []), lookup, canon, chain };
  }
  return { ids: new Set(listAgentSessions(projectRoot, member, home).map((s) => s.id)), lookup };
}

/** His own words, not a turn the server or the app wrote into the Super's conversation. */
function isOwnerTurn(text: string): boolean {
  const t = text.trimStart();
  return !SUPER_EVENT_PREFIXES.some((p) => t.startsWith(p)) && !isServerContinuationText(t);
}

/** The times (ms) of the messages folded into a running turn (`queued_command`) in one transcript. */
const foldCache = new Map<string, { mtimeMs: number; size: number; at: Set<number> }>();
function foldedTimes(path: string): Set<number> {
  let st: { mtimeMs: number; size: number };
  try { st = statSync(path); } catch { return new Set(); }
  const hit = foldCache.get(path);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.at;
  const at = new Set<number>();
  let raw = '';
  try { raw = readFileSync(path, 'utf-8'); } catch { return at; }
  for (const line of raw.split('\n')) {
    if (!line.includes('"queued_command"')) continue;
    try {
      const rec = JSON.parse(line) as { type?: unknown; timestamp?: unknown; attachment?: { type?: unknown } };
      if (rec.type !== 'attachment' || rec.attachment?.type !== 'queued_command' || typeof rec.timestamp !== 'string') continue;
      const ms = Date.parse(rec.timestamp);
      if (Number.isFinite(ms)) at.add(ms);
    } catch { /* a torn line is skipped */ }
  }
  if (foldCache.size > 64) foldCache.clear();
  foldCache.set(path, { mtimeMs: st.mtimeMs, size: st.size, at });
  return at;
}

/** Every reply of one talk, oldest first; [] when the talk is not the member's here. */
function repliesOf(ix: TalkIndex, sessionIdIn: string, path?: string | null): ChatReply[] {
  const sessionId = ix.canon ? ix.canon(sessionIdIn) : sessionIdIn;
  if (!/^[0-9A-Za-z-]{8,64}$/.test(sessionId) || !ix.ids.has(sessionId)) return [];
  // The Super: every conversation of its pane, oldest first, keyed by its pin.
  const files = ix.chain
    ? ix.chain.map((id) => ({ id, file: ix.lookup.find(id) }))
    : [{ id: sessionId, file: path ?? ix.lookup.find(sessionId) }];
  const out: ChatReply[] = [];
  let ask = '';
  let owner = false;
  let turn = 0;
  let segment = 0;
  for (const { id, file } of files) {
    if (!file) continue;
    const { rows } = readTalkRows(file, id, ROWS_PER_TALK);
    const folded = ix.chain ? foldedTimes(file) : null;
    for (const r of rows) {
      if (r.kind === 'user') {
        // A message folded into a running turn: the replies before it were not that turn's answer.
        if (folded?.has(Date.parse(r.at))) for (let i = segment; i < out.length; i++) out[i].cut = true;
        ask = r.text; owner = isOwnerTurn(r.text); turn++; segment = out.length;
        continue;
      }
      const ms = Date.parse(r.at);
      if (!Number.isFinite(ms) || !r.text.trim()) continue;
      out.push({
        key: `chat:${sessionId}#${ms}`, sessionId, at: new Date(ms).toISOString(), title: lineOf(ask) || lineOf(r.text) || 'Chat reply', text: r.text, turn,
        ...(ix.chain ? { owner: turn > 0 && owner } : {}),
      });
    }
  }
  return out;
}

/** Every reply of one talk of the member, oldest first; [] when the talk is not the member's here. */
export function talkReplies(projectRoot: string, member: string, sessionId: string, home?: string): ChatReply[] {
  return repliesOf(talkIndex(projectRoot, member, home), sessionId);
}

/** The answer of each of his turns: the LAST reply before his next message, not the words in between. */
function turnAnswers(replies: ChatReply[]): ChatReply[] {
  return replies.filter((r, i) => replies[i + 1]?.turn !== r.turn);
}

/**
 * The answers he can mean: for the Super, only the answer to one of HIS turns (never its reply to
 * an injected `[super events]` turn, which his phone never shows) and never a line of a turn that
 * ran on after a message of his was folded into it; for a member, each turn's answer.
 */
function answersOf(member: string, replies: ChatReply[]): ChatReply[] {
  const answers = turnAnswers(replies);
  return isSuperSubject(member) ? answers.filter((r) => r.owner && !r.cut) : answers;
}

/**
 * The reply a rating names: by its exact key time; or (the chat's own Rate button, which knows the
 * text it shows, not its transcript time) the newest reply whose text starts like `text`; or, with
 * neither, the answer he is rating: the newest turn's answer that ended BEFORE `before` (the time
 * he said the rating). A member that writes "recording it" before its tool call in the same turn
 * never rates its own filler line that way.
 */
export function findChatReply(projectRoot: string, member: string, q: { sessionId: string; ms?: number; text?: string; before?: number }, home?: string): ChatReply | null {
  const all = talkReplies(projectRoot, member, q.sessionId, home);
  if (q.ms !== undefined) return all.find((r) => Date.parse(r.at) === q.ms) ?? null;
  const want = fold(q.text ?? '').slice(0, 120);
  if (!want) {
    const done = q.before === undefined ? all : all.filter((r) => Date.parse(r.at) < q.before!);
    // His rating message starts a turn of its own, so every reply before it is a finished answer.
    const answers = answersOf(member, done);
    return answers[answers.length - 1] ?? null;
  }
  for (let i = all.length - 1; i >= 0; i--) {
    const have = fold(all[i].text);
    if (have.startsWith(want) || (have.length >= 20 && want.startsWith(have))) return all[i];
  }
  return null;
}

/**
 * The member's recent chat replies a rating can name, newest first: the answer of each of his
 * turns, from talks whose transcript changed in the last `days` days. Its cost follows that window,
 * not the member's lifetime: one session listing, one lookup, and an older transcript is never parsed.
 */
export function recentChatReplies(projectRoot: string, member: string, opts: { days?: number; now?: Date; home?: string } = {}): ChatReply[] {
  const since = (opts.now ?? new Date()).getTime() - (opts.days ?? 14) * 86_400_000;
  const ix = talkIndex(projectRoot, member, opts.home);
  const out: ChatReply[] = [];
  for (const id of ix.ids) {
    const path = ix.lookup.find(id);
    if (!path) continue;
    let mtime = 0;
    try { mtime = statSync(path).mtimeMs; } catch { continue; }
    if (mtime < since) continue;
    for (const r of answersOf(member, repliesOf(ix, id, path))) if (Date.parse(r.at) >= since) out.push(r);
  }
  return out.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}
