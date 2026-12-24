import { createHash, randomBytes } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { activityOf, crewHandle, getChat, onChatChange } from '../assistant/chat-registry.js';
import { noteSuperSend } from './owner-wait.js';
import { isResuming } from './resuming.js';
import { liveTranscriptPath } from '../transcript-locate.js';
import { sendWindowCommand, tokenOfSession, windowDeadline, windowLacksChild } from '../window-control.js';
import { keyOfRef, parseSuperKey, superEntry, superOfChild, superOfSession } from './store.js';
import { readTail } from './transcript-tail.js';
import { MAX_READ_BYTES, type SuperState } from './types.js';

/**
 * The super send OUTBOX (field 2026-10-21: messages the window had queued for a busy child were
 * lost when the app was quit and reopened — the window's queue lives in memory).
 *
 * A `super send` the window answers `queued` is also written here, on this machine
 * (`~/.dreamcontext/super-outbox/<vault hash>.json`, never synced). It leaves the outbox when the
 * child's transcript shows it arrived. While the server run that queued it lives, the window owns
 * it; after a relaunch, at the child's first idle (or the super chat's own, once its window is
 * back) it is sent again through the super chat's window, which gives an idle chat a plain new
 * turn. Nothing is sent twice: a message the transcript already holds, written after it was
 * queued, is dropped instead.
 */

/**
 * `boot`: the server run that saw the window queue it. While that run lives, the WINDOW owns the
 * message (its queue drains it, the owner's Stop and delete apply to it): the outbox only watches
 * for it to arrive. Only an item from an EARLIER run (the app was quit, the window's memory is
 * gone) is sent from here (end review: two deliverers raced on the same idle edge).
 */
export interface OutboxItem { id: string; child: string; text: string; at: number; boot?: string; first?: true }

/** This server run. */
export const OUTBOX_BOOT = randomBytes(6).toString('hex');

/** At most this many waiting messages per vault (the oldest drop first). */
export const MAX_OUTBOX = 50;

const outboxDir = () => join(homedir(), '.dreamcontext', 'super-outbox');

function outboxPath(contextRoot: string): string {
  const key = createHash('sha1').update(resolve(contextRoot)).digest('hex').slice(0, 16);
  return join(outboxDir(), `${key}.json`);
}

/** The file is `{ root, items }`: the root lets a restarted server find what still waits. */
async function readOutboxFile(file: string): Promise<{ root: string | null; items: OutboxItem[] }> {
  try {
    const raw = JSON.parse(await fsp.readFile(file, 'utf-8')) as { root?: unknown; items?: unknown };
    const root = typeof raw?.root === 'string' ? raw.root : null;
    if (!Array.isArray(raw?.items)) return { root, items: [] };
    return { root, items: raw.items.filter((x): x is OutboxItem => !!x && typeof x === 'object'
      && typeof (x as OutboxItem).id === 'string' && typeof (x as OutboxItem).child === 'string'
      && typeof (x as OutboxItem).text === 'string' && typeof (x as OutboxItem).at === 'number')
      .map((x) => (x.first === true ? x : { id: x.id, child: x.child, text: x.text, at: x.at, ...(typeof x.boot === 'string' ? { boot: x.boot } : {}) })) };
  } catch {
    return { root: null, items: [] };
  }
}

export async function readOutbox(contextRoot: string): Promise<OutboxItem[]> {
  return (await readOutboxFile(outboxPath(contextRoot))).items;
}

/** One writer at a time per vault (the route and the pump can race). */
const locks = new Map<string, Promise<unknown>>();

async function updateOutbox(contextRoot: string, fn: (items: OutboxItem[]) => OutboxItem[]): Promise<OutboxItem[]> {
  const key = resolve(contextRoot);
  const run = (locks.get(key) ?? Promise.resolve()).catch(() => undefined).then(async () => {
    const next = fn(await readOutbox(contextRoot)).slice(-MAX_OUTBOX);
    const file = outboxPath(contextRoot);
    await fsp.mkdir(join(file, '..'), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify({ root: key, items: next }), { mode: 0o600 });
    await fsp.rename(tmp, file);
    return next;
  });
  locks.set(key, run);
  try { return await run; } finally { if (locks.get(key) === run) locks.delete(key); }
}

/** Kept by the SERVER itself (an Allow for a chat that is not running, sahip-karti-yerinde build
 *  note): no window queue holds it, so this run's pump sends it at the chat's first idle. */
export const SERVER_KEPT_BOOT = 'server';

/** Keep a message the window queued for `child` until it is seen to arrive. `server`: the server
 *  kept it itself (no window holds it): this run's pump delivers it, never skips it as the
 *  window's. */
export async function addToOutbox(contextRoot: string, child: string, text: string, now = Date.now(), opts: { server?: boolean } = {}): Promise<OutboxItem> {
  const item: OutboxItem = { id: `o-${now.toString(36)}-${randomBytes(3).toString('hex')}`, child, text, at: now, boot: opts.server ? SERVER_KEPT_BOOT : OUTBOX_BOOT };
  await updateOutbox(contextRoot, (items) => [...items, item]);
  // No window will ever drain it, and a resumed chat that starts no turn has no idle edge.
  if (opts.server) { waiting.add(resolve(contextRoot)); armRetry(); }
  return item;
}

/**
 * A delegated child's FIRST prompt, kept until its transcript shows a turn (field 2026-11-13: a job
 * delegated 20 seconds before an app restart never reached its child, and the relaunch told it
 * only "continue your job", which it had never been given). This run's window delivers it as the
 * child's first turn; the pump drops it once any turn of the child's is on disk. Only after a
 * relaunch, with no turn seen, is it sent from here, with {@link FIRST_PROMPT_LEAD} before it.
 */
export async function keepFirstPrompt(contextRoot: string, child: string, text: string, now = Date.now()): Promise<OutboxItem> {
  const item: OutboxItem = { id: `o-${now.toString(36)}-${randomBytes(3).toString('hex')}`, child, text, at: now, boot: OUTBOX_BOOT, first: true };
  await updateOutbox(contextRoot, (items) => [...items.filter((i) => !(i.child === child && i.first)), item]);
  return item;
}

/** The line before a first prompt the restart kept from its child. */
export const FIRST_PROMPT_LEAD = '[dreamcontext] The app was restarted just after this job was given to you, before it reached you, so nothing of it has run yet. Here it is now:\n\n';

/**
 * At a relaunch, of these children (cut mid-job): those whose first prompt is kept and never
 * reached them (no turn of theirs on disk). Their job never began, so they get that prompt, never
 * a "continue". A kept first prompt that did arrive is dropped here.
 */
export async function firstPromptsLost(contextRoot: string, children: readonly string[], transcript: (sid: string) => string | null): Promise<Set<string>> {
  const lost = new Set<string>();
  const want = new Set(children);
  const firsts = (await readOutbox(contextRoot)).filter((i) => i.first && want.has(i.child));
  if (!firsts.length) return lost;
  const arrived = new Set<string>();
  for (const i of firsts) {
    if (await anyTurnInTranscript(transcript(i.child), i.at)) arrived.add(i.id);
    else lost.add(i.child);
  }
  if (arrived.size) await updateOutbox(contextRoot, (all) => all.filter((i) => !arrived.has(i.id)));
  return lost;
}

/** What a child that was asking when the app went down is sent once it is back and idle. */
export const REASK_TEXT = '[dreamcontext] The app was restarted while you were waiting for an answer to your question, so that question was interrupted and nobody answered it. Ask the same question again now, the same way, and wait for the answer.';

/** Kept by an earlier run on purpose: this run's pump sends it (never this run's window's). */
const RELAUNCH_BOOT = 'relaunch';

/**
 * A relaunch: every child (not ended) with a question still open in the super record was asking
 * when the app went down. `--resume` turns that question into an interrupted tool call, and
 * the queue item then closes, so it would be lost without a word (field 2026-10-21: the video
 * child's approval question). Each such child gets ONE {@link REASK_TEXT} in the outbox, sent at
 * its first idle once it is back; a second relaunch before that adds none.
 */
export async function keepQuestionsAcrossRelaunch(
  contextRoot: string,
  state: Pick<SuperState, 'children' | 'queue'>,
  now = Date.now(),
): Promise<number> {
  const asking = new Set(state.queue
    .filter((q) => q.kind === 'question' && q.state !== 'done' && state.children[q.sessionId]?.endedAt === undefined && !!state.children[q.sessionId])
    .map((q) => q.sessionId));
  if (!asking.size) return 0;
  let added = 0;
  await updateOutbox(contextRoot, (items) => {
    const next = [...items];
    for (const child of asking) {
      if (next.some((i) => i.child === child && i.text === REASK_TEXT)) continue;
      next.push({ id: `o-${now.toString(36)}-${randomBytes(3).toString('hex')}`, child, text: REASK_TEXT, at: now, boot: RELAUNCH_BOOT });
      added += 1;
    }
    return next;
  });
  return added;
}

/** What a child that was mid-job when the app went down is sent once it is back and idle: the
 *  server's own continue turn (field 2026-11-08: eight children came back idle and waited until
 *  the Super wrote "continue" to each by hand). Tool-neutral: a Codex or Antigravity child gets
 *  the same words; Claude Code lists the background work it stopped just before it. */
export const RESUME_TEXT = '[dreamcontext] The app was restarted while you were working, so your running turn was cut off: the command or tool call in progress was stopped, and so was any background work you had started (shells, Monitors, background agents; Claude Code lists them above as task notifications that "didn\'t finish before the previous session ended"). Nobody needs to tell you to go on: continue your job from where it stopped. Check your worktree, your task log and your outputs, rerun only what was lost, then finish and report as your brief says.';

/** The words the server sends after a relaunch: any turn that reached the child since makes one
 *  moot (its own text, the owner, or the Super answered or restarted it meanwhile). */
/** A child whose process ended while its own background work ran (owner 2026-11-23: three
 *  children came back saying they still waited on work that had died with their session). */
export const BACKGROUND_CUT_TEXT = '[dreamcontext] Your session ended while your background work was still running (a shell, a Monitor or a background agent), and that work was stopped with it: it is NOT running now and no notification will come for it. Do not wait for it. Check what it had produced (its output files, your worktree, your task log), start again only what did not finish, then carry on with your job and report as your brief says.';
/** The same for a child the app parked while it waited on a heavy step: a detached step runs on
 *  without its session, so it is told to pick that up, never to start it a second time. */
export const STEP_LEFT_TEXT = '[dreamcontext] The app closed your session to free memory while a heavy step of yours (`dreamcontext builder heavy` or `builder test`) was running or waiting in line. The shell that waited for it is gone, so no notification will come. A step started with `--detach` goes on without you: follow it with `dreamcontext builder heavy --wait <its id>` and do not start it again. One you ran in the foreground stopped with your session: run it again. Then carry on with your job and report as your brief says.';
const RELAUNCH_TEXTS = new Set([REASK_TEXT, RESUME_TEXT, BACKGROUND_CUT_TEXT, STEP_LEFT_TEXT]);

/**
 * A relaunch: each of `children` was mid-job when the app went down (the caller decides which:
 * a `working` row the relaunch brings back, inbox.ts). `--resume` brings its conversation back
 * idle, and nothing would start its next turn. Each gets ONE relaunch message (`text`: the
 * {@link RESUME_TEXT} continue turn, or {@link REASK_TEXT} for a child that was asking), sent at
 * its first idle once it is back; a child already holding one (a re-ask, or one from a relaunch
 * before) gets none: an asking child is never told to go on without its answer.
 */
export async function keepWorkAcrossRelaunch(contextRoot: string, children: readonly string[], now = Date.now(), text: string = RESUME_TEXT): Promise<number> {
  if (!RELAUNCH_TEXTS.has(text)) throw new Error('a relaunch message is RESUME_TEXT, REASK_TEXT, BACKGROUND_CUT_TEXT or STEP_LEFT_TEXT');
  if (!children.length) return 0;
  let added = 0;
  await updateOutbox(contextRoot, (items) => {
    const next = [...items];
    for (const child of new Set(children)) {
      if (next.some((i) => i.child === child && RELAUNCH_TEXTS.has(i.text))) continue;
      next.push({ id: `o-${now.toString(36)}-${randomBytes(3).toString('hex')}`, child, text, at: now, boot: RELAUNCH_BOOT });
      added += 1;
    }
    return next;
  });
  // A resumed chat that starts no turn has no idle edge of its own: the retry finds it.
  waiting.add(resolve(contextRoot));
  armRetry();
  return added;
}

/** Does something the SERVER sends still wait for this child: a line of its own ("go on", "your
 *  step runs on") or a message it kept because the child was still coming up? Its turn is ahead. */
export async function serverKeptWaits(contextRoot: string, child: string): Promise<boolean> {
  return (await readOutbox(contextRoot)).some((i) => i.child === child && (i.boot === SERVER_KEPT_BOOT || RELAUNCH_TEXTS.has(i.text)));
}

/**
 * The owner took a queued message back in the window (deleted or edited its row, or held the
 * queue with Stop or pause): it must not come back after a relaunch either (end review round 2).
 *
 * Only THIS run's items (the ones the window is showing) can be taken back: an earlier run's
 * item has no row on screen, so nothing the owner did now was about it (round 3). With `texts`,
 * one item per text given (two equal rows, one deleted, leave one); without, every one of this
 * run's items for the child. Read and written under the vault's one lock.
 */
export async function dropFromOutbox(contextRoot: string, child: string, texts?: readonly string[], boot: string = OUTBOX_BOOT): Promise<number> {
  const want = new Map<string, number>();
  for (const t of texts ?? []) want.set(t.trim(), (want.get(t.trim()) ?? 0) + 1);
  let dropped = 0;
  await updateOutbox(contextRoot, (all) => all.filter((i) => {
    if (i.child !== child || i.boot !== boot) return true;
    if (texts) {
      const n = want.get(i.text.trim()) ?? 0;
      if (!n) return true;
      want.set(i.text.trim(), n - 1);
    }
    dropped += 1;
    return false;
  }));
  return dropped;
}

/** The texts of the child's own user turns written at or after `at` (bounded tail). */
async function userTextsSince(path: string | null, at: number): Promise<string[]> {
  const out: string[] = [];
  if (!path) return out;
  try {
    const tail = await readTail(path, MAX_READ_BYTES);
    const lines = tail.text.split('\n');
    if (tail.truncated) lines.shift();
    out.push(...userTextsIn(lines, at));
  } catch { /* unreadable: not seen */ }
  return out;
}

/** The user-turn texts among transcript lines, written at or after `at`. */
export function userTextsIn(lines: readonly string[], at: number): string[] {
  const out: string[] = [];
  for (const line of lines) {
    if (!line.includes('"user"')) continue;
    let obj: Record<string, unknown>;
    try { obj = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
    if (obj.type !== 'user' || obj.isSidechain === true || obj.isMeta === true) continue;
    // Claude Code's own lines (a background task the quit stopped, reported on resume): no one wrote them.
    if (obj.promptSource === 'system' || (obj.origin as { kind?: unknown } | undefined)?.kind === 'task-notification') continue;
    const ts = typeof obj.timestamp === 'string' ? Date.parse(obj.timestamp) : NaN;
    if (Number.isFinite(ts) && ts < at) continue;
    const content = (obj.message as { content?: unknown } | undefined)?.content;
    const texts = typeof content === 'string' ? [content]
      : Array.isArray(content) ? (content as Array<Record<string, unknown>>).filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text as string) : [];
    out.push(...texts.filter((t) => t.trim()));
  }
  return out;
}

/** Any turn of the child's own written at or after `at`, read from the transcript's HEAD (a first
 *  prompt is its first turn, and a long first turn can push it out of any tail). */
async function anyTurnInTranscript(path: string | null, at: number): Promise<boolean> {
  if (!path) return false;
  let text = '';
  try {
    const fh = await fsp.open(path, 'r');
    try {
      const buf = Buffer.alloc(MAX_READ_BYTES);
      const { bytesRead } = await fh.read(buf, 0, MAX_READ_BYTES, 0);
      text = buf.subarray(0, bytesRead).toString('utf-8');
    } finally { await fh.close(); }
  } catch { return false; }
  const isTurn = (t: string) => !/^\s*<(command-name|local-command-[a-z]+|task-notification)>/.test(t);
  if (userTextsIn(text.split('\n'), at).some(isTurn)) return true;
  // A head longer than the read (unlikely): the tail may still show a turn.
  return (await userTextsSince(path, at)).some(isTurn);
}

/** Did `text` reach the child's transcript after `at`? Reads only the bounded tail. */
export async function arrivedInTranscript(path: string | null, text: string, at: number): Promise<boolean> {
  // The message itself (a note may ride in its own block), never a longer line that only
  // contains it: a short "devam" must not read as arrived inside the owner's own message.
  return (await userTextsSince(path, at)).some((t) => t.trim() === text.trim());
}

/** Is a waiting message moot? Its own text arrived; or, for a relaunch message ({@link REASK_TEXT},
 *  {@link RESUME_TEXT}), ANY turn reached the child since it was kept: the owner or the super
 *  answered or restarted it meanwhile (review). */
async function mootInTranscript(path: string | null, item: OutboxItem): Promise<boolean> {
  // A first prompt: any turn of the child's means its job began (the brief, or a word since).
  if (item.first) return anyTurnInTranscript(path, item.at);
  const texts = await userTextsSince(path, item.at);
  // A slash command's echo (`/model` on resume) is no answer either.
  // The step note is about one thing no other turn says (his card's result, a send): only itself.
  return RELAUNCH_TEXTS.has(item.text) && item.text !== STEP_LEFT_TEXT
    ? texts.some((t) => !/^\s*<(command-name|local-command-[a-z]+|task-notification)>/.test(t))
    : texts.some((t) => t.trim() === item.text.trim());
}

/** What the pump needs; injectable for tests. */
export interface OutboxDeps {
  /** This server run (tests name one). */
  boot?: string;
  isIdle: (sid: string) => boolean;
  /** Still a live (not ended, not succeeded) child of this vault's super agent. */
  isChild: (contextRoot: string, sid: string) => boolean;
  superToken: (contextRoot: string) => string | null;
  transcript: (contextRoot: string, sid: string) => string | null;
  send: (token: string, child: string, text: string) => Promise<string | null>;
}

const defaultDeps: OutboxDeps = {
  // The index holds only children not ended (store.ts); a succeeded child is ended too.
  // One being resumed is still written as ended until it is up: its message waits with it.
  isChild: (root, sid) => superEntry(root).children.has(sid) || isResuming(sid),
  // A resumed chat sits in `starting` until its first turn: past the grace that reads idle.
  isIdle: (sid) => { const e = getChat(sid); return !!e && activityOf(e) === 'idle'; },
  superToken: (root) => {
    const s = superEntry(root).session;
    return s ? tokenOfSession(s) : null;
  },
  // A member Super's outbox is keyed by its super key; its children's transcripts are the vault's.
  transcript: (root, sid) => liveTranscriptPath(parseSuperKey(root).root, sid),
  send: async (token, child, text) => {
    // The Super's words, not the owner's: they answer no wait he owes (owner-wait.ts).
    noteSuperSend(child, text);
    // `deadline`: a window that wakes after this gave up refuses it, so the server may send it.
    const r = await sendWindowCommand(token, 'send', { tab: child, text, deadline: windowDeadline() }, { noted: true });
    const how = r.ok ? (r.result as { delivered?: unknown } | undefined)?.delivered : undefined;
    if (typeof how === 'string') return how;
    // A child the window has no tab for, or with no window there, hears it from the server, as
    // `super send` does (`serverDelivers`, answer.ts, which imports this file).
    const server = !r.ok && (r.error === 'no_window' || r.error === 'expired' || windowLacksChild(r.error));
    return server && crewHandle(child)?.sendServerTurn(text) ? 'sent' : null;
  },
};

const pumping = new Set<string>();

/**
 * Deliver what an EARLIER run left for the idle children of `contextRoot` (or only `child`). A
 * message the transcript already shows, or whose child was ended or replaced, is dropped; one
 * the window takes as a new turn (`sent`) or into a turn (`steered`) leaves; one it queues again
 * becomes this run's window's, watched until it is seen to arrive.
 */
export async function pumpOutbox(contextRoot: string, child?: string, deps: OutboxDeps = defaultDeps): Promise<{ delivered: string[]; dropped: string[] }> {
  const key = resolve(contextRoot);
  const out = { delivered: [] as string[], dropped: [] as string[] };
  if (pumping.has(key)) return out;
  pumping.add(key);
  try {
    const items = (await readOutbox(contextRoot)).filter((i) => !child || i.child === child);
    if (!items.length) return out;
    const done = new Set<string>();
    const adopted = new Set<string>();
    const boot = deps.boot ?? OUTBOX_BOOT;
    const token = deps.superToken(contextRoot);
    // One message per child per pump: a new turn makes it busy, the next idle sends the next.
    const sentTo = new Set<string>();
    for (const item of items) {
      // Its child was ended or replaced: the message is for work that has moved on.
      if (!deps.isChild(contextRoot, item.child)) { done.add(item.id); out.dropped.push(item.id); continue; }
      if (await mootInTranscript(deps.transcript(contextRoot, item.child), item)) {
        done.add(item.id); out.dropped.push(item.id);
        continue;
      }
      // This run's window still holds it in its queue: never a second deliverer.
      if (item.boot === boot) continue;
      if (!token || sentTo.has(item.child) || !deps.isIdle(item.child)) continue;
      const how = await deps.send(token, item.child, item.first ? `${FIRST_PROMPT_LEAD}${item.text}` : item.text).catch(() => null);
      if (how === 'sent' || how === 'steered') { done.add(item.id); out.delivered.push(item.id); sentTo.add(item.child); }
      // Queued again: this run's window owns it now.
      else if (how === 'queued') { adopted.add(item.id); sentTo.add(item.child); }
    }
    if (done.size || adopted.size) {
      const left = await updateOutbox(contextRoot, (all) => all
        .filter((i) => !done.has(i.id))
        .map((i) => (adopted.has(i.id) ? { ...i, boot } : i)));
      if (!left.some((i) => i.boot !== boot)) waiting.delete(key);
    }
    return out;
  } finally {
    pumping.delete(key);
  }
}

let armed: (() => void) | null = null;
/** Vaults with messages waiting: retried every {@link OUTBOX_RETRY_MS} while any remain (a
 *  chat resumed at relaunch starts no turn, so no turn end would ever come for it). */
const waiting = new Set<string>();
export const OUTBOX_RETRY_MS = 30_000;
let retryTimer: ReturnType<typeof setInterval> | null = null;

function armRetry(): void {
  if (retryTimer || !waiting.size) return;
  retryTimer = setInterval(() => {
    if (!waiting.size) { if (retryTimer) clearInterval(retryTimer); retryTimer = null; return; }
    for (const root of [...waiting]) void pumpOutbox(root).catch(() => undefined);
  }, OUTBOX_RETRY_MS);
  retryTimer.unref?.();
}

/** A restarted server: find the vaults whose messages still wait, and retry them. */
async function recoverWaiting(): Promise<void> {
  let files: string[] = [];
  try { files = (await fsp.readdir(outboxDir())).filter((f) => f.endsWith('.json')); } catch { return; }
  for (const f of files) {
    const { root, items } = await readOutboxFile(join(outboxDir(), f));
    if (root && items.some((i) => i.boot !== OUTBOX_BOOT)) waiting.add(root);
  }
  armRetry();
}

/** Pump on every turn end: a child's first idle sends its waiting message; the super chat's own
 *  idle (its window is back) pumps all of its children. Plus the retry above. Idempotent. */
export function armSuperOutbox(): void {
  if (armed) return;
  void recoverWaiting();
  armed = onChatChange(({ entry, from }) => {
    if (entry.status !== 'idle' || from === 'idle') return;
    const asChild = keyOfRef(superOfChild(entry.sessionId));
    if (asChild) { void pumpOutbox(asChild, entry.sessionId).catch(() => undefined); return; }
    const asSuper = keyOfRef(superOfSession(entry.sessionId));
    if (asSuper) void pumpOutbox(asSuper).catch(() => undefined);
  });
}

/** Tests only. */
export function _resetSuperOutbox(): void {
  armed?.();
  armed = null;
  if (retryTimer) clearInterval(retryTimer);
  retryTimer = null;
  waiting.clear();
  pumping.clear();
  locks.clear();
}
