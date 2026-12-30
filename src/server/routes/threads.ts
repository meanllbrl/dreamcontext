import type { IncomingMessage, ServerResponse } from 'node:http';
import { parseJsonBody, sendJson } from '../middleware.js';
import { fromOwnerPage, ownerRefusalMessage } from './assistant.js';
import { isMacExposed, isMacOriginAllowed, isPhoneSocket, macExposedVaults } from '../phone-origin.js';
import { hasValidDeviceSession } from '../handsfree-auth.js';
import { buildThreadsFeed, readThreadDetail, threadsViewOpts, unreadSummary, type FeedFilters, type FeedPost } from '../../lib/threads/feed.js';
import { parseRef, resolvePostRef } from '../../lib/threads/ref.js';
import { agentActivity } from '../automation-job.js';
import { markPostRead, markPostsRead } from '../../lib/threads/read.js';
import { CHANNEL_OPS, writeChannel, type ChannelArgs, type ChannelOp } from '../../lib/threads/channels.js';
import { checkChannelMember, listThreadTargets, replyTargetsOf, recordHandoffEvent, sayToChannel, sayToThread, type Outcome, type SayDeps } from '../../lib/threads/handoff.js';
import { sayOnce } from '../../lib/threads/say-once.js';
import { setThreadJobEventSink } from '../../lib/super/inbox.js';
import { replyToAgent } from './automations.js';
import { stopMemberSuper } from './super.js';

/**
 * THREADS routes (plan threads C4). Vault-agnostic (`VAULT_AGNOSTIC_PREFIXES`): Threads spans every
 * registered project, so no request project gates it; the phone sees only the exposed ones.
 *
 *   GET  /api/threads            the feed (C2 filters)
 *   GET  /api/threads/unread     {count, priority, channels}
 *   GET  /api/threads/targets    the mention picker's rows
 *   GET  /api/threads/:ref       one post with its entries, replies and hand-offs
 *   POST /api/threads/read       {ref, lastId?}, or {items: [{ref, lastId}]} (posts seen in the feed)
 *   POST /api/threads/say        {ref, text, files?, mentions?} → 202 {handoffs}
 *                                {channel, text, mentions?} (no ref): his own channel message → 202 {ref, handoffs}
 *                                `sayId` (either form): the message's own id, taken once (say-once.ts)
 *   POST /api/threads/channels   {op, id?, name?, purpose?}
 *
 * GATE: every POST needs owner proof (the desktop page with the shell's key, or a signed-in phone
 * on the tunnel's own origin), else 403 `owner_page_only` and nothing is read, written or queued.
 */

type Params = Record<string, string>;

const OWNER_ONLY_MESSAGE = 'Only the owner, from the dreamcontext window or his signed-in phone, can do this.';

/** Owner proof for a write (C4 gate). */
export function threadsOwnerProof(req: IncomingMessage): boolean {
  if (isPhoneSocket(req)) return hasValidDeviceSession(req) && isMacOriginAllowed(req);
  return fromOwnerPage(req);
}

/** The phone view's options, or none on the laptop. */
export function phoneOpts(req: IncomingMessage): { phone?: { exposed: readonly string[] } } {
  return threadsViewOpts(isPhoneSocket(req) ? [...macExposedVaults()] : null);
}

function refuseOwner(req: IncomingMessage, res: ServerResponse): void {
  sendJson(res, 403, { ok: false, error: 'owner_page_only', message: ownerRefusalMessage(req, OWNER_ONLY_MESSAGE) });
}

const refuse = (res: ServerResponse, status: number, error: string, message: string) => sendJson(res, status, { ok: false, error, message });

function sendOutcome(res: ServerResponse, out: Outcome): void {
  if (out.ok) sendJson(res, out.status, { ok: true, ...out.result });
  else refuse(res, out.status, out.error, out.message);
}

function queryOf(req: IncomingMessage): URLSearchParams {
  try { return new URL(req.url ?? '/', 'http://localhost').searchParams; } catch { return new URLSearchParams(); }
}

const truthy = (v: string | null): boolean => v === '1' || v === 'true' || v === 'yes';

/** C2's filters from the query string. */
export function feedFilters(q: URLSearchParams): FeedFilters {
  const out: FeedFilters = {};
  const channel = q.get('channel');
  if (channel) out.channel = channel;
  if (truthy(q.get('unread'))) out.unread = true;
  if (truthy(q.get('priority'))) out.priority = true;
  const project = q.get('project');
  if (project) out.project = project;
  const from = q.get('from');
  if (from) out.from = from;
  return out;
}

/** A ref the phone may not reach (its vault is not exposed). */
function phoneRefused(req: IncomingMessage, vault: string): boolean {
  return isPhoneSocket(req) && !isMacExposed(vault);
}

/** A thread entry id (`newThreadEntryId`, or a reconcile `~r` id). */
const ENTRY_ID_RE = /^[0-9a-z]{9}_[A-Za-z0-9_~-]+$/;

/** The newest entry id anywhere in a detail answer (its entries, replies, hand-off lines): what
 *  "read" marks. Ids are time-sortable across records (`newThreadEntryId`). */
export function newestEntryId(detail: unknown): string | null {
  let best: string | null = null;
  const seen = new Set<unknown>();
  const walk = (v: unknown, depth: number): void => {
    if (!v || typeof v !== 'object' || depth > 6 || seen.has(v)) return;
    seen.add(v);
    if (Array.isArray(v)) { for (const x of v) walk(x, depth + 1); return; }
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (k === 'id' && typeof x === 'string' && ENTRY_ID_RE.test(x)) { if (best === null || x > best) best = x; }
      else if (typeof x === 'object') walk(x, depth + 1);
    }
  };
  walk(detail, 0);
  return best;
}

export const sayDeps: SayDeps = {
  stopSuper: stopMemberSuper,
  replyToRun: (contextRoot, input) => replyToAgent(contextRoot, { ...input, via: 'dashboard' }),
};

/**
 * The feed's batch: posts he SAW on screen (not opened), each up to the newest entry the feed
 * showed him. One feed pass answers every item (the caller's view: a phone only reaches its own
 * projects), each mark is bounded by that post's newest visible entry, and the marks file is
 * written once. An item naming no post he can see is skipped, never an error for the rest.
 */
function readSeen(req: IncomingMessage, res: ServerResponse, raw: unknown[]): void {
  const wanted = new Map<string, string>();
  for (const it of raw) {
    if (!it || typeof it !== 'object') continue;
    const { ref, lastId } = it as Record<string, unknown>;
    if (typeof ref !== 'string' || !ref.trim() || typeof lastId !== 'string' || !ENTRY_ID_RE.test(lastId)) continue;
    const cur = wanted.get(ref.trim());
    if (cur === undefined || lastId > cur) wanted.set(ref.trim(), lastId);
  }
  if (wanted.size === 0) { refuse(res, 400, 'invalid_args', 'items need a ref and an entry id each'); return; }
  let posts: { ref: string; lastId: string }[];
  try { posts = buildThreadsFeed(phoneOpts(req)).posts; } catch { refuse(res, 500, 'threads_unreadable', 'Threads could not be read.'); return; }
  const byRef = new Map(posts.map((p) => [p.ref, p.lastId]));
  const marks: { ref: string; lastId: string }[] = [];
  for (const [ref, lastId] of wanted) {
    const newest = byRef.get(ref);
    if (!newest) continue;
    marks.push({ ref, lastId: lastId < newest ? lastId : newest });
  }
  markPostsRead(marks);
  sendJson(res, 200, { ok: true, read: marks.map((m) => ({ ref: m.ref, read: m.lastId })) });
}

/** A feed row as it is sent: a reply's own words once. Its record's entries repeat them, and they are
 *  whole now, so the list would carry every long answer twice. */
export function onTheWire(p: FeedPost): FeedPost {
  if (!p.replies.length) return p;
  return { ...p, replies: p.replies.map((r) => ('entries' in r ? { ...r, entries: r.entries.map((e) => (e.text === r.text ? { ...e, text: '' } : e)) } : r)) };
}

/** The handlers on an already parsed body: the routes below and the tests call these. */
export const THREADS_HANDLERS = {
  async feed(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const feed = buildThreadsFeed({ ...phoneOpts(req), filters: feedFilters(queryOf(req)) });
      sendJson(res, 200, { ...feed, posts: feed.posts.map(onTheWire) });
    } catch { refuse(res, 500, 'threads_unreadable', 'Threads could not be read.'); }
  },
  async unread(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      sendJson(res, 200, unreadSummary(phoneOpts(req)));
    } catch { refuse(res, 500, 'threads_unreadable', 'Threads could not be read.'); }
  },
  async targets(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const ref = queryOf(req).get('ref');
    const p = phoneOpts(req);
    let reply: ReturnType<typeof replyTargetsOf> | null = null;
    try { reply = ref ? replyTargetsOf(ref) : null; } catch { reply = null; }
    const targets = await listThreadTargets({ ...(p.phone ? { phone: p.phone } : {}), postRef: ref, inThread: reply?.handed, near: queryOf(req).get('project') });
    // Who a reply with no `@` reaches, by name, so the box can say it before he sends.
    const rows = (reply?.targets ?? []).map((x) => targets.find((row) => row.target === x));
    const replyTo = rows[0] && rows.every(Boolean) ? { target: rows[0].target, name: rows.map((r) => r?.name).join(', '), author: rows.length === 1 && rows[0].target === reply?.authorTarget } : null;
    sendJson(res, 200, { targets, replyTo });
  },
  async detail(req: IncomingMessage, res: ServerResponse, ref: string): Promise<void> {
    const parsed = parseRef(ref);
    if (!parsed) { refuse(res, 404, 'unknown_post', 'no such post'); return; }
    if (phoneRefused(req, parsed.vault)) { refuse(res, 403, 'phone_unavailable', 'That project is not on this phone'); return; }
    let detail: unknown = null;
    try { detail = readThreadDetail(ref, phoneOpts(req)); } catch { detail = null; }
    if (!detail) { refuse(res, 404, 'unknown_post', 'no such post'); return; }
    // His words to a run itself (no member behind its routine): the ones that wait behind its turn.
    const where = resolvePostRef(ref);
    const waiting = where?.source === 'run' ? agentActivity(where.root, where.author)?.queued.filter((q) => q.runId === where.postId).map((q) => q.entryId) ?? [] : [];
    sendJson(res, 200, waiting.length ? { ...detail, waiting } : detail);
  },
  async read(req: IncomingMessage, res: ServerResponse, body: Record<string, unknown>): Promise<void> {
    if (!threadsOwnerProof(req)) { refuseOwner(req, res); return; }
    if (Array.isArray(body.items)) { readSeen(req, res, body.items); return; }
    const ref = typeof body.ref === 'string' ? body.ref.trim() : '';
    const parsed = ref ? parseRef(ref) : null;
    if (!parsed) { refuse(res, 404, 'unknown_post', 'no such post'); return; }
    if (phoneRefused(req, parsed.vault)) { refuse(res, 403, 'phone_unavailable', 'That project is not on this phone'); return; }
    let detail: unknown = null;
    try { detail = readThreadDetail(ref, phoneOpts(req)); } catch { detail = null; }
    if (!detail) { refuse(res, 404, 'unknown_post', 'no such post'); return; }
    // The client's `lastId` (the newest entry it SHOWED) bounds the mark: an answer that landed
    // between its detail fetch and this read stays unread. Never past the newest on disk.
    const newest = newestEntryId(detail);
    let last = newest;
    if (body.lastId !== undefined && body.lastId !== null) {
      if (typeof body.lastId !== 'string' || !ENTRY_ID_RE.test(body.lastId)) { refuse(res, 400, 'invalid_args', 'lastId is an entry id'); return; }
      if (newest === null || body.lastId < newest) last = body.lastId;
      if (newest === null) last = null;
    }
    if (last) markPostRead(ref, last);
    sendJson(res, 200, { ok: true, ref, read: last });
  },
  async say(req: IncomingMessage, res: ServerResponse, body: Record<string, unknown>, deps: SayDeps = sayDeps): Promise<void> {
    if (!threadsOwnerProof(req)) { refuseOwner(req, res); return; }
    const p = phoneOpts(req);
    // No post named, a channel named: his own message in that channel (the same gate, the same
    // hand-off path). It is kept in the project the request is for.
    if ((body.ref === undefined || body.ref === null) && body.channel !== undefined) {
      const header = req.headers['x-dreamcontext-vault'];
      const out = await sayOnce(body.sayId, () => sayToChannel({
        channel: body.channel,
        vault: typeof header === 'string' && header ? header : null,
        text: typeof body.text === 'string' ? body.text : '',
        mentions: body.mentions,
        intent: body.intent,
        sayId: body.sayId,
        via: p.phone ? 'phone' : 'composer',
        ...(p.phone ? { phone: p.phone } : {}),
      }, deps), deps.home);
      sendOutcome(res, out);
      return;
    }
    const out = await sayOnce(body.sayId, () => sayToThread({
      ref: typeof body.ref === 'string' ? body.ref : '',
      text: typeof body.text === 'string' ? body.text : '',
      files: body.files,
      mentions: body.mentions,
      intent: body.intent,
      sayId: body.sayId,
      via: p.phone ? 'phone' : 'composer',
      ...(p.phone ? { phone: p.phone } : {}),
    }, deps), deps.home);
    sendOutcome(res, out);
  },
  async channels(req: IncomingMessage, res: ServerResponse, body: Record<string, unknown>): Promise<void> {
    if (!threadsOwnerProof(req)) { refuseOwner(req, res); return; }
    const op = typeof body.op === 'string' ? body.op : '';
    if (!(CHANNEL_OPS as readonly string[]).includes(op)) {
      refuse(res, 400, 'invalid', `op is one of ${CHANNEL_OPS.join(', ')}`);
      return;
    }
    const args: Record<string, unknown> = {};
    for (const k of ['id', 'name', 'purpose'] as const) if (body[k] !== undefined) args[k] = body[k];
    if ((op === 'create' || op === 'member') && body.member !== undefined && body.member !== null) {
      const checked = checkChannelMember(body.member);
      if (!checked.ok) { refuse(res, checked.status, checked.error, checked.message); return; }
      if (phoneRefused(req, checked.member.project)) { refuse(res, 403, 'phone_unavailable', 'That project is not on this phone'); return; }
      args.member = checked.member;
    }
    try {
      const { member, ...channel } = writeChannel(op as ChannelOp, args as ChannelArgs);
      // A phone never learns a member of a project it does not carry (the list says `away`).
      sendJson(res, 200, { ok: true, channel: { ...channel, ...(member && !phoneRefused(req, member.project) ? { member } : {}) } });
    } catch (err) {
      const code = (err as { code?: string })?.code;
      const message = (err as Error)?.message || 'The channel could not be changed.';
      if (code === 'channel_exists') refuse(res, 409, 'channel_exists', message);
      else if (code === 'not_found') refuse(res, 404, 'not_found', message);
      else if (code === 'invalid') refuse(res, 400, 'invalid', message);
      else refuse(res, 500, 'channel_failed', 'The channel could not be changed.');
    }
  },
};

async function bodyOf(req: IncomingMessage): Promise<Record<string, unknown>> {
  return (await parseJsonBody(req)) ?? {};
}

export async function handleThreadsFeed(req: IncomingMessage, res: ServerResponse): Promise<void> { await THREADS_HANDLERS.feed(req, res); }
export async function handleThreadsUnread(req: IncomingMessage, res: ServerResponse): Promise<void> { await THREADS_HANDLERS.unread(req, res); }
export async function handleThreadsTargets(req: IncomingMessage, res: ServerResponse): Promise<void> { await THREADS_HANDLERS.targets(req, res); }
export async function handleThreadsDetail(req: IncomingMessage, res: ServerResponse, params: Params): Promise<void> { await THREADS_HANDLERS.detail(req, res, params.ref ?? ''); }
// The gate runs before the body is read: a refused POST reads, writes and queues nothing.
export async function handleThreadsRead(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!threadsOwnerProof(req)) { refuseOwner(req, res); return; }
  await THREADS_HANDLERS.read(req, res, await bodyOf(req));
}
export async function handleThreadsSay(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!threadsOwnerProof(req)) { refuseOwner(req, res); return; }
  await THREADS_HANDLERS.say(req, res, await bodyOf(req));
}
export async function handleThreadsChannels(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!threadsOwnerProof(req)) { refuseOwner(req, res); return; }
  await THREADS_HANDLERS.channels(req, res, await bodyOf(req));
}

let sinksArmed = false;
/** Once per process: the queue's on-it / answered events become `system` lines in the post. */
export function armThreadsSinks(): void {
  if (sinksArmed) return;
  sinksArmed = true;
  setThreadJobEventSink((ev) => { recordHandoffEvent(ev.ref, ev.handoff, ev.event, ev.at, ev.line); });
}
