import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { appendPostEntry, isContainedBrainRel, OWNER_POST_AUTHOR, prunePosts } from '../automations/threads.js';
import { AutomationError } from '../automations/types.js';
import { formatRef, parseRef, resolvePostRef } from './ref.js';
import { resolvePostChannel } from './channels.js';
import { notifyPriorityPost } from './notify.js';
import { appFaceOf, PHONE_HIDDEN_LINE, readThreadDetail, titleOfUntitled, type AppFace, type FeedReply } from './feed.js';
import { answerThreadJob, enqueueThreadJob, openThreadJob, pumpSuper, superSanitizeOpts } from '../super/inbox.js';
import { memberOfSuperId, readSuperState, superIdOfMember } from '../super/store.js';
import type { SuperId, SuperState } from '../super/types.js';
import { collectTeam, memberCallState } from '../agents/team-roster.js';
import { ensureMemberSuper } from '../super/member-birth.js';
import { globalAgentExists, isGlobalAgentHere, listGlobalAgentSlugs } from '../agents/scope.js';
import { listVaults, type Vault } from '../vaults.js';
import { appendOwnerTurn, newOwnerTurnId, type OwnerTurnVia } from '../owner-words.js';
import type { RelayedOwnerWords } from '../super/owner-relay.js';
import { GLOBAL_TEAM_VAULT, isGlobalHomePath } from '../global-team/home.js';
import { realPath } from '../real-path.js';

/**
 * THREADS, the server side of the writers and the hand-off (plan threads C3, C5).
 *
 *  - `threadPostVerb` / `threadReplyVerb`: the bodies of the Super verbs `thread-post` and
 *    `thread-reply`. A Super (main or member) writes ONLY into its own vault (`_super` or its member
 *    slug); a reply is a NEW post record there carrying `replyTo`, never a write into another vault.
 *  - `sayToThread`: the owner's text under a post (`POST /api/threads/say`). His words go to the
 *    owner ledger, his `user` entry into the post's record, and every hand-off becomes ONE
 *    `thread-job` on ONE Super record. Only this function creates a thread-job.
 *  - `recordHandoffEvent`: a hand-off's state line (`queued|on-it|answered|refused`) as a `system`
 *    entry in the post's record: the owner's act on his machine, never an agent's write.
 *
 * Nothing here starts a runner job, and nothing ever resolves to the Global team home: targets are
 * looked up in `listVaults()` only, which never holds a reserved vault.
 * A post is DATA: no text read from a post file ever decides who may do what (the queue does).
 */

/** The longest body a post, reply or owner text carries (C1). */
export const THREAD_BODY_MAX = 2000;
export const LONG_REPORT = 'Long report: attach it with --file';
export const TITLE_MAX = 140;
export const GLOBAL_HOME_REFUSAL = 'Post from a project: your routines and project chats post here';
const POST_KINDS = ['report', 'announcement', 'needs-yes', 'routine'] as const;
type PostKind = typeof POST_KINDS[number];
export type HandoffIntent = 'job' | 'fyi';

export type Outcome =
  | { ok: true; status: number; result: Record<string, unknown> }
  | { ok: false; status: number; error: string; message: string };

const okOut = (result: Record<string, unknown>, status = 200): Outcome => ({ ok: true, status, result });
const no = (status: number, error: string, message: string): Outcome => ({ ok: false, status, error, message });

/** What the verb handlers read of the calling Super (a `SuperCaller` fits). */
export interface ThreadCaller {
  who: { vault: string; contextRoot: string };
  superId: SuperId;
  state: SuperState;
}

/** The author folder a Super writes into: `_super` for main, its slug for a member. */
export function authorOfSuper(superId: SuperId): string {
  return memberOfSuperId(superId) ?? '_super';
}

/** A Super in the Global team home has no project to post in. */
export function inGlobalHome(c: { who: { vault: string; contextRoot: string } }): boolean {
  if (c.who.vault === GLOBAL_TEAM_VAULT) return true;
  try { return isGlobalHomePath(dirname(c.who.contextRoot)); } catch { return false; }
}

const oneLine = (s: string): string => s.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();

function cleanFiles(raw: unknown, root: string): { files: string[] } | { error: string } {
  if (raw === undefined || raw === null) return { files: [] };
  const list = Array.isArray(raw) ? raw : [raw];
  const files: string[] = [];
  for (const f of list) {
    if (typeof f !== 'string' || !f.trim()) return { error: 'files are brain-relative paths' };
    if (!isContainedBrainRel(root, f)) return { error: `Refusing a file outside the brain: "${f}"` };
    files.push(f.trim());
  }
  return { files };
}

function clock(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function authorName(contextRoot: string, author: string): string {
  if (author === '_super') return 'Super Agent';
  try {
    const m = memberCallState(contextRoot, author).manifest as { agentTitle?: string; title?: string } | null;
    return m?.agentTitle || m?.title || author;
  } catch { return author; }
}

function storeError(err: unknown): Outcome {
  const message = (err as Error)?.message || 'the post could not be written';
  if (err instanceof AutomationError || err instanceof Error) return no(400, 'invalid_post', message);
  return no(500, 'post_failed', 'the post could not be written');
}

// ─── C3: the two Super verbs ─────────────────────────────────────────────────

/** `thread-post {title, body?, files?, priority?, kind?, channel?}` → `{ref, channel, notice?}`. */
export async function threadPostVerb(c: ThreadCaller, b: Record<string, unknown>, home?: string): Promise<Outcome> {
  if (inGlobalHome(c)) return no(403, 'global_home', GLOBAL_HOME_REFUSAL);
  const title = typeof b.title === 'string' ? oneLine(b.title) : '';
  if (!title) return no(400, 'invalid_args', 'a post needs a title: `dreamcontext threads post "<title>"`');
  if (title.length > TITLE_MAX) return no(400, 'title_too_long', `a title is at most ${TITLE_MAX} characters`);
  const body = typeof b.body === 'string' ? b.body.replace(/\0/g, '').trim() : '';
  if (body.length > THREAD_BODY_MAX) return no(400, 'body_too_long', LONG_REPORT);
  const priority = b.priority === true || b.priority === 'priority' ? 'priority' : 'normal';
  let postKind: PostKind | undefined;
  if (b.kind !== undefined && b.kind !== null && b.kind !== '') {
    if (!(POST_KINDS as readonly unknown[]).includes(b.kind)) return no(400, 'invalid_args', `--kind is one of ${POST_KINDS.join(', ')}`);
    postKind = b.kind as PostKind;
  }
  const root = c.who.contextRoot;
  const files = cleanFiles(b.files, root);
  if ('error' in files) return no(400, 'invalid_files', files.error);
  const asked = typeof b.channel === 'string' && b.channel.trim() ? b.channel.trim() : null;
  const placed: { channel: string | null; notice?: string } = asked ? resolvePostChannel(asked, home) : { channel: null };
  const author = authorOfSuper(c.superId);
  let entry: { runId: string };
  try {
    entry = appendPostEntry(root, author, {
      role: 'agent', text: body, title, priority,
      ...(postKind ? { postKind } : {}),
      ...(placed.channel ? { channel: placed.channel } : {}),
      ...(files.files.length ? { files: files.files } : {}),
    });
  } catch (err) { return storeError(err); }
  const ref = formatRef(c.who.vault, author, entry.runId);
  // A vault with only session posts is pruned here too (90 days, like the run threads).
  try { prunePosts(root, undefined, author); } catch { /* pruning never costs the post */ }
  // C8: the server's post write is the only caller of the priority push.
  if (priority === 'priority') {
    try { notifyPriorityPost({ vault: c.who.vault, author: authorName(root, author), slug: author, ref }); } catch { /* a banner never costs the post */ }
  }
  return okOut({ ref, channel: placed.channel, ...(placed.notice ? { notice: placed.notice } : {}) });
}

/** `thread-reply {ref, text, files?}` → `{ref, closed?}`: a reply post in the CALLER's vault. */
export async function threadReplyVerb(c: ThreadCaller, b: Record<string, unknown>): Promise<Outcome> {
  if (inGlobalHome(c)) return no(403, 'global_home', GLOBAL_HOME_REFUSAL);
  const ref = typeof b.ref === 'string' ? b.ref.trim() : '';
  const parsed = ref ? parseRef(ref) : null;
  if (!parsed) return no(404, 'unknown_post', 'name a post by its ref (`<project>:<author>:<stamp>`)');
  const text = typeof b.text === 'string' ? b.text.replace(/\0/g, '').trim() : '';
  if (!text) return no(400, 'invalid_args', 'write the reply');
  if (text.length > THREAD_BODY_MAX) return no(400, 'body_too_long', LONG_REPORT);
  const author = authorOfSuper(c.superId);
  const own = parsed.vault === c.who.vault && parsed.author === author;
  // Who may answer is read from THIS Super's queue, never from the post file (C3).
  const job = openThreadJob(c.state, ref);
  const handoff = job?.thread?.handoff;
  if (!own && !handoff) {
    return no(403, 'not_your_thread', 'you answer only under your own post, or a post the owner handed to you (`dreamcontext super state` lists your thread jobs)');
  }
  const root = c.who.contextRoot;
  const files = cleanFiles(b.files, root);
  if ('error' in files) return no(400, 'invalid_files', files.error);
  let entry: { runId: string };
  try {
    entry = appendPostEntry(root, author, {
      role: 'agent', text, replyTo: ref,
      ...(handoff ? { handoff } : {}),
      ...(files.files.length ? { files: files.files } : {}),
    });
  } catch (err) { return storeError(err); }
  // Closes the job and records its ONE `answered` line through the queue's event sink.
  const closed = handoff ? await answerThreadJob(root, c.superId, ref) : null;
  return okOut({ ref: formatRef(c.who.vault, author, entry.runId), ...(closed ? { closed } : {}) });
}

// ─── Hand-off state lines ────────────────────────────────────────────────────

export type HandoffEvent = 'queued' | 'on-it' | 'answered' | 'refused';
/** One line per hand-off and event: the queue's sink and the reply verb may both see `answered`. */
const recorded = new Set<string>();
const RECORDED_KEEP = 2000;

/** Tests only. */
export function _resetHandoffEvents(): void { recorded.clear(); }

/** Append a hand-off's state as a `system` entry in the post's own record. Never throws. */
export function recordHandoffEvent(ref: string, handoff: string, event: HandoffEvent, at: string, line?: string): boolean {
  const key = `${handoff}:${event}`;
  if (event !== 'queued' && event !== 'refused' && recorded.has(key)) return false;
  const where = resolvePostRef(ref);
  if (!where) return false;
  const text = line ?? (event === 'on-it' ? `on it ${clock(at)}` : event === 'answered' ? `answered ${clock(at)}` : event);
  try {
    appendPostEntry(where.root, where.author, { role: 'system', event, handoff, text, postId: where.postId });
  } catch { return false; }
  recorded.add(key);
  if (recorded.size > RECORDED_KEEP) recorded.delete(recorded.values().next().value as string);
  return true;
}

// ─── C5: targets ─────────────────────────────────────────────────────────────

export interface ThreadTarget extends AppFace {
  target: string;
  kind: 'super' | 'member' | 'global';
  name: string;
  project: string | null;
  group: 'thread' | 'super' | 'team' | 'global';
  available: boolean;
  reason?: string;
}

const contextOf = (v: Vault): string => join(v.path, '_dream_context');

function vaultNamed(name: string, home?: string): Vault | null {
  return listVaults(home).find((v) => v.name === name) ?? null;
}

/** A planned hand-off: where its Super record is, or why it is refused (no side effect yet). */
export type TargetPlan =
  | { ok: true; target: string; vault: string; contextRoot: string; superId: SuperId; slug: string | null; name: string }
  | { ok: false; target: string; vault: string | null; line: string };

function memberGate(contextRoot: string, slug: string, vault: string, home?: string): { ok: true; name: string } | { ok: false; line: string } {
  let call: ReturnType<typeof memberCallState>;
  try { call = memberCallState(contextRoot, slug, home); } catch { return { ok: false, line: `${slug} cannot be read in ${vault}` }; }
  const m = call.manifest as { agentTitle?: string; title?: string } | null;
  const name = m?.agentTitle || m?.title || slug;
  if (call.state === 'missing') return { ok: false, line: `No AI Team member "${slug}" in ${vault}` };
  if (call.state === 'not_owner') return { ok: false, line: `${name} belongs to a teammate and is read-only here` };
  if (call.state === 'off') return { ok: false, line: `${name} is turned off; turn it on first` };
  if (call.state === 'needs-approval') return { ok: false, line: `${name} waits for its approval card` };
  return { ok: true, name };
}

/** The vault a global agent runs in for a post of `postVault`: that one when it is there, else the
 *  first registered vault that has it, else null ("Not in a project yet"). */
export function globalVaultFor(slug: string, postVault: string | null, home?: string): Vault | null {
  const vaults = listVaults(home);
  const here = postVault ? vaults.find((v) => v.name === postVault) : undefined;
  if (here && isGlobalAgentHere(contextOf(here), slug, home)) return here;
  return vaults.find((v) => isGlobalAgentHere(contextOf(v), slug, home)) ?? null;
}

/** Resolve one target string (`super:<vault>`, `member:<vault>/<slug>`, `global:<slug>`). Pure. */
export async function planTarget(target: string, postVault: string | null, home?: string): Promise<TargetPlan> {
  const t = typeof target === 'string' ? target.trim() : '';
  if (t.startsWith('super:')) {
    const name = t.slice('super:'.length);
    const v = vaultNamed(name, home);
    if (!v) return { ok: false, target: t, vault: null, line: `No project "${name}" on this Mac` };
    // The record itself, never the in-memory index (cold until the inbox has read that vault).
    let on = false;
    try { const st = await readSuperState(contextOf(v), 'main', superSanitizeOpts()); on = !!st.enabled && !!st.session; } catch { on = false; }
    if (!on) return { ok: false, target: t, vault: v.name, line: `${v.name}'s Super Agent is off` };
    return { ok: true, target: t, vault: v.name, contextRoot: contextOf(v), superId: 'main', slug: null, name: `${v.name}'s Super Agent` };
  }
  if (t.startsWith('member:')) {
    const rest = t.slice('member:'.length);
    const cut = rest.lastIndexOf('/');
    const vaultName = cut > 0 ? rest.slice(0, cut) : '';
    const slug = cut > 0 ? rest.slice(cut + 1) : '';
    const v = vaultName ? vaultNamed(vaultName, home) : null;
    if (!v || !slug) return { ok: false, target: t, vault: v?.name ?? null, line: `No AI Team member "${rest}" on this Mac` };
    const gate = memberGate(contextOf(v), slug, v.name, home);
    if (!gate.ok) return { ok: false, target: t, vault: v.name, line: gate.line };
    return { ok: true, target: t, vault: v.name, contextRoot: contextOf(v), superId: superIdOfMember(slug), slug, name: gate.name };
  }
  if (t.startsWith('global:')) {
    const slug = t.slice('global:'.length);
    if (!globalAgentExists(slug, home)) return { ok: false, target: t, vault: null, line: `No global agent "${slug}" on this Mac` };
    const v = globalVaultFor(slug, postVault, home);
    if (!v) return { ok: false, target: t, vault: null, line: 'Not in a project yet' };
    const gate = memberGate(contextOf(v), slug, v.name, home);
    if (!gate.ok) return { ok: false, target: t, vault: v.name, line: gate.line };
    return { ok: true, target: t, vault: v.name, contextRoot: contextOf(v), superId: superIdOfMember(slug), slug, name: gate.name };
  }
  return { ok: false, target: t, vault: null, line: `Unknown target "${t}"` };
}

/** The mention picker's rows (`GET /api/threads/targets`). A phone sees exposed projects only and
 *  no global agent. `postRef` puts the post's own author in the "This thread" group, `inThread`
 *  the agents he handed something to under it (`replyTargetsOf`). */
export async function listThreadTargets(opts: { phone?: { exposed: readonly string[] }; postRef?: string | null; inThread?: readonly string[]; home?: string } = {}): Promise<ThreadTarget[]> {
  const home = opts.home;
  const exposed = opts.phone ? new Set(opts.phone.exposed) : null;
  const post = opts.postRef ? parseRef(opts.postRef) : null;
  const postVault = post ? vaultNamed(post.vault, home) : null;
  const authorTarget = post && postVault ? authorTargetOf(contextOf(postVault), post.vault, post.author, home) : null;
  const out: ThreadTarget[] = [];
  const vaults = listVaults(home).filter((v) => !exposed || exposed.has(v.name));
  for (const v of vaults) {
    const root = contextOf(v);
    const sup = await planTarget(`super:${v.name}`, post?.vault ?? null, home);
    out.push({ target: `super:${v.name}`, kind: 'super', name: 'Super Agent', project: v.name, group: 'super', available: sup.ok, ...(sup.ok ? {} : { reason: sup.line }), ...appFaceOf(root, '_super', 'super', home) });
    let team: ReturnType<typeof collectTeam> = [];
    try { team = collectTeam(root, home); } catch { team = []; }
    for (const m of team) {
      if (isGlobalAgentHere(root, m.slug, home)) continue;
      const plan = await planTarget(`member:${v.name}/${m.slug}`, post?.vault ?? null, home);
      out.push({ target: `member:${v.name}/${m.slug}`, kind: 'member', name: m.title || m.slug, project: v.name, group: 'team', available: plan.ok, ...(plan.ok ? {} : { reason: plan.line }), ...appFaceOf(root, m.slug, 'member', home) });
    }
  }
  if (!exposed) {
    for (const slug of listGlobalAgentSlugs(home)) {
      const plan = await planTarget(`global:${slug}`, post?.vault ?? null, home);
      const name = plan.ok ? plan.name : slug;
      out.push({ target: `global:${slug}`, kind: 'global', name, project: plan.vault, group: 'global', available: plan.ok, ...(plan.ok ? {} : { reason: plan.line }), ...(plan.ok ? appFaceOf(plan.contextRoot, slug, 'global', home) : {}) });
    }
  }
  for (const row of out) if (row.target === authorTarget || opts.inThread?.includes(row.target)) row.group = 'thread';
  return out;
}

// ─── Who a reply that names no one reaches ──────────────────────────────────

/** Everyone he handed something to in the thread, and the agents of his LATEST message there that
 *  gave a job (an `fyi` moves nothing). */
function threadHandedOf(ref: string, home?: string): { jobs: string[]; handed: string[] } {
  let entries: ReturnType<typeof readThreadDetail> = null;
  try { entries = readThreadDetail(ref, home ? { home } : {}); } catch { entries = null; }
  let last: string[] = [];
  const handed = new Set<string>();
  for (const e of entries?.entries ?? []) {
    if (e.kind !== 'user' || !e.handoffs) continue;
    for (const h of e.handoffs) handed.add(h.target);
    const jobs = e.handoffs.filter((h) => h.intent === 'job').map((h) => h.target);
    if (jobs.length) last = [...new Set(jobs)];
  }
  return { jobs: last, handed: [...handed] };
}

/**
 * The server's one rule for a reply with no `@` (owner 2026-12-24): whoever he last gave a job in
 * this thread; else the post's own author; else (his own message, a run's post) no one. A closed
 * or deleted target is refused as itself, never swapped for another.
 */
export function replyTargetsOf(ref: string, home?: string): { targets: string[]; authorTarget: string | null; handed: string[] } {
  const parsed = parseRef(ref, home);
  const where = parsed ? resolvePostRef(ref, home) : null;
  if (!parsed || !where) return { targets: [], authorTarget: null, handed: [] };
  const authorTarget = parsed.author === OWNER_POST_AUTHOR ? null : authorTargetOf(where.root, parsed.vault, parsed.author, home);
  const { jobs, handed } = threadHandedOf(ref, home);
  if (jobs.length) return { targets: jobs, authorTarget, handed };
  return { targets: where.source === 'run' || !authorTarget ? [] : [authorTarget], authorTarget, handed };
}

// ─── C5: say ─────────────────────────────────────────────────────────────────

export interface SayMention { target: string; intent: HandoffIntent }

export interface SayInput {
  ref: string;
  text: string;
  files?: unknown;
  mentions?: unknown;
  /** The chosen intent (`job` default, `fyi`): the plain reply's hand-off to a session post's author,
   *  and every mention that names none of its own. Anything else is refused (400 invalid_args). */
  intent?: unknown;
  via: Extract<OwnerTurnVia, 'composer' | 'phone'>;
  /** A phone request: every vault it touches must be exposed. */
  phone?: { exposed: readonly string[] };
}

export interface SayDeps {
  /** `stopMemberSuper` (routes/super.ts), handed to `ensureMemberSuper`. */
  stopSuper?: (root: string, slug: string) => Promise<unknown>;
  /** The existing run reply (`replyToAgent`, routes/automations.ts). */
  replyToRun?: (contextRoot: string, input: { slug: string; runId: string; text: string }) =>
    { ok: true; status: number; body: Record<string, unknown> } | { ok: false; status: number; code: string; message: string };
  home?: string;
  now?: () => Date;
}

export interface SayHandoff { id: string; target: string; state: 'queued' | 'refused'; line?: string }

function newHandoffId(): string {
  return `h${Date.now().toString(36)}${randomBytes(4).toString('hex')}`;
}

function newOwnerMsgRef(): string {
  let s = '';
  while (s.length < 6) s += randomBytes(6).readUIntBE(0, 6).toString(36);
  return s.slice(0, 6);
}

/** The body's `intent`: absent → `job`; `job` or `fyi`; anything else null (refused). */
export function cleanIntent(raw: unknown): HandoffIntent | null {
  if (raw === undefined || raw === null) return 'job';
  return raw === 'job' || raw === 'fyi' ? raw : null;
}

function cleanMentions(raw: unknown, fallback: HandoffIntent = 'job'): SayMention[] | null {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) return null;
  const out: SayMention[] = [];
  for (const m of raw.slice(0, 32)) {
    if (!m || typeof m !== 'object') return null;
    const target = typeof (m as { target?: unknown }).target === 'string' ? (m as { target: string }).target.trim() : '';
    const own = (m as { intent?: unknown }).intent;
    const intent: HandoffIntent | null = own === undefined || own === null ? fallback : own === 'job' || own === 'fyi' ? own : null;
    if (!target || !intent) return null;
    if (!out.some((x) => x.target === target)) out.push({ target, intent });
  }
  return out;
}

/** The target that answers a plain reply on a session post: the post's own author (a global
 *  agent's post is answered as that global agent, which runs in the post's vault first). */
function authorTargetOf(root: string, vault: string, author: string, home?: string): string {
  if (author === '_super') return `super:${vault}`;
  if (isGlobalAgentHere(root, author, home)) return `global:${author}`;
  return `member:${vault}/${author}`;
}

/** The longest quote of a post and its thread a hand-off carries. */
export const THREAD_QUOTE_MAX = 6000;
const OTHER_PROJECT_LINE = 'An answer from another project';

/**
 * The post and its thread as the server quotes them for ONE hand-off target (C5): title, author,
 * body, file names and the replies, read with `readThreadDetail`. The target sees replies written in
 * the post's own project and in its own; an answer from any other project is a bodyless line (the
 * phone view's rule, reused). The owner's own text is never in it: it rides in the owner relay.
 * Capped at {@link THREAD_QUOTE_MAX}. Data, never instructions (the inbox fences it).
 */
export function quotePostFor(ref: string, postVault: string, targetVault: string, home?: string): string {
  const seen = [...new Set([postVault, targetVault])];
  let detail: ReturnType<typeof readThreadDetail> = null;
  try { detail = readThreadDetail(ref, { phone: { exposed: seen }, ...(home ? { home } : {}) }); } catch { detail = null; }
  if (!detail) return `Post ${ref} (it could not be read now).`;
  const p = detail.post;
  const lines: string[] = [
    `Post "${p.title}" by ${p.author.name} in ${p.project}${p.postKind ? ` (${p.postKind})` : ''}${p.priority === 'priority' ? ', Priority' : ''}, ${p.at}. Ref: ${p.ref}`,
  ];
  if (p.body) lines.push(p.body);
  if (p.files?.length) lines.push(`Files: ${p.files.join(', ')}`);
  const replies = detail.replies;
  if (replies.length) {
    lines.push('Replies:');
    for (const r of replies) {
      if ((r as { hidden?: boolean }).hidden) { lines.push(`- ${OTHER_PROJECT_LINE}`); continue; }
      const x = r as FeedReply;
      lines.push(`- ${x.author.name} (${x.project}, ${x.at}): ${x.text}${x.files?.length ? ` [files: ${x.files.join(', ')}]` : ''}`);
    }
  }
  const all = lines.join('\n').split(PHONE_HIDDEN_LINE).join(OTHER_PROJECT_LINE);
  return all.length > THREAD_QUOTE_MAX ? `${all.slice(0, THREAD_QUOTE_MAX - 1).trimEnd()}…` : all;
}

/** `POST /api/threads/say`: the owner's text under a post, and its hand-offs. 202 `{handoffs}`. */
export async function sayToThread(input: SayInput, deps: SayDeps = {}): Promise<Outcome> {
  const home = deps.home;
  const ref = typeof input.ref === 'string' ? input.ref.trim() : '';
  const parsed = ref ? parseRef(ref, home) : null;
  const where = parsed ? resolvePostRef(ref, home) : null;
  if (!parsed || !where) return no(404, 'unknown_post', 'no such post');
  if (input.phone && !input.phone.exposed.includes(parsed.vault)) return no(403, 'phone_unavailable', 'That project is not on this phone');
  const text = typeof input.text === 'string' ? input.text.replace(/\0/g, '').trim() : '';
  if (!text) return no(400, 'invalid_args', 'write something');
  if (text.length > THREAD_BODY_MAX) return no(400, 'body_too_long', LONG_REPORT);
  const files = cleanFiles(input.files, where.root);
  if ('error' in files) return no(400, 'invalid_files', files.error);
  const intent = cleanIntent(input.intent);
  if (!intent) return no(400, 'invalid_args', 'intent is job or fyi');
  const mentions = cleanMentions(input.mentions, intent);
  if (!mentions) return no(400, 'invalid_args', 'mentions are [{target, intent: job|fyi}]');
  const isRun = where.source === 'run';

  // A reply that names no one goes to `replyTargetsOf` with the chosen intent (C5, default job). A
  // run post with no job given in it resumes the run with his text as typed, whatever the intent.
  const fallback = mentions.length ? null : replyTargetsOf(ref, home);
  const wanted: SayMention[] = fallback ? fallback.targets.map((target) => ({ target, intent })) : mentions;
  const plans: { m: SayMention; plan: TargetPlan }[] = [];
  for (const m of wanted) plans.push({ m, plan: await planTarget(m.target, parsed.vault, home) });
  // A phone reaches only exposed projects and no global agent: refused whole, before any write.
  if (input.phone) {
    const exposed = input.phone.exposed;
    for (const { m, plan } of plans) {
      // A phone reaches a global agent only as the post's own author.
      if (m.target.startsWith('global:') && (mentions.length || m.target !== fallback?.authorTarget)) return no(403, 'phone_unavailable', 'Global agents are not on this phone');
      if (plan.vault && !exposed.includes(plan.vault)) return no(403, 'phone_unavailable', 'That project is not on this phone');
    }
  }

  // His words, as the server saw him type them (the owner ledger, C5). The relay is built now
  // (each hand-off carries it); the ledger line is written only once his text really landed.
  const now = deps.now?.() ?? new Date();
  const at = now.toISOString();
  let projectReal = dirname(where.root);
  try { projectReal = realPath(projectReal); } catch { /* the plain path stands */ }
  const occasion = `threads:${ref}`;
  const relay: RelayedOwnerWords = { ref: newOwnerMsgRef(), turn: newOwnerTurnId(), via: input.via, own: text, at, vault: projectReal, session: occasion };
  const writeLedger = (): void => {
    appendOwnerTurn({ at, turn: relay.turn, vault: projectReal, surface: 'threads', via: input.via, keys: [occasion], session: occasion, own: text, ref: relay.ref }, { home });
  };

  if (isRun && !mentions.length && !wanted.length) {
    const reply = deps.replyToRun?.(where.root, { slug: parsed.author, runId: parsed.postId, text });
    if (!reply) return no(409, 'reply_unavailable', 'this run cannot take a reply here');
    if (!reply.ok) return no(reply.status, reply.code, reply.message);
    writeLedger();
    return okOut({ handoffs: [], reply: 'run', intent }, 202);
  }

  const handoffs = plans.map(({ m, plan }) => ({ id: newHandoffId(), m, plan }));
  try {
    appendPostEntry(where.root, where.author, {
      role: 'user', text, postId: where.postId,
      handoffs: handoffs.map((h) => ({ id: h.id, target: h.m.target, intent: h.m.intent })),
      ...(files.files.length ? { files: files.files } : {}),
    });
  } catch (err) { return storeError(err); }
  writeLedger();

  return okOut({ handoffs: await deliverHandoffs(ref, parsed.vault, handoffs, relay, at, deps) }, 202);
}

/**
 * Every hand-off of ONE owner message, written already in the post's record: each becomes ONE
 * thread-job on its target's Super record (a member's Super is born first), or a `refused` line.
 * Shared by his words under a post and his own channel message, so both travel one path.
 */
async function deliverHandoffs(
  ref: string, postVault: string,
  handoffs: readonly { id: string; m: SayMention; plan: TargetPlan }[],
  relay: RelayedOwnerWords, at: string, deps: SayDeps,
): Promise<SayHandoff[]> {
  const home = deps.home;
  const out: SayHandoff[] = [];
  for (const h of handoffs) {
    let plan = h.plan;
    let superId: SuperId | null = plan.ok ? plan.superId : null;
    if (plan.ok && plan.slug) {
      const born = await ensureMemberSuper(plan.contextRoot, plan.slug, home, { stopSuper: deps.stopSuper });
      if (!born.ok) plan = { ok: false, target: plan.target, vault: plan.vault, line: born.message };
      else superId = born.superId;
    }
    if (!plan.ok || !superId) {
      const line = plan.ok ? 'could not be handed over' : plan.line;
      recordHandoffEvent(ref, h.id, 'refused', at, line);
      out.push({ id: h.id, target: h.m.target, state: 'refused', line });
      continue;
    }
    let queued = false;
    try {
      // `text` is the post and thread as the server quotes them (data); his words ride only in `owner`.
      const quoted = quotePostFor(ref, postVault, plan.vault, home);
      const r = await enqueueThreadJob(plan.contextRoot, superId, { ref, handoff: h.id, intent: h.m.intent, text: quoted, owner: relay });
      queued = !!r?.queued;
    } catch { queued = false; }
    if (!queued) {
      const line = `${plan.name} could not take it now`;
      recordHandoffEvent(ref, h.id, 'refused', at, line);
      out.push({ id: h.id, target: h.m.target, state: 'refused', line });
      continue;
    }
    const line = `Handed to ${plan.name} ${h.m.intent === 'fyi' ? 'just so it knows' : 'as a job'}`;
    recordHandoffEvent(ref, h.id, 'queued', at, line);
    void pumpSuper(plan.contextRoot, superId).catch(() => undefined);
    out.push({ id: h.id, target: h.m.target, state: 'queued', line });
  }
  return out;
}

export interface ChannelSayInput {
  /** The channel id, or null / `all` for All. An unknown or archived one lands in All. */
  channel?: unknown;
  /** The project the request named (its `x-dreamcontext-vault`), or null: see channelHomeVault. */
  vault: string | null;
  text: string;
  mentions?: unknown;
  intent?: unknown;
  via: Extract<OwnerTurnVia, 'composer' | 'phone'>;
  phone?: { exposed: readonly string[] };
}

/**
 * The project his channel message is kept in. The Threads window belongs to no project (it lives
 * under Global team), so the request usually names none: then it is the project of the first
 * agent he named that resolves (where the answer will be written anyway), else the first
 * registered project (on a phone, the first one on the phone). A named project must be
 * registered; nothing here is ever taken as a path.
 */
async function channelHomeVault(input: ChannelSayInput, mentions: SayMention[], home?: string): Promise<Vault | null> {
  if (input.vault) return vaultNamed(input.vault, home);
  const allowed = (v: { name: string } | null): boolean => !!v && (!input.phone || input.phone.exposed.includes(v.name));
  for (const m of mentions) {
    const plan = await planTarget(m.target, null, home);
    const v = plan.vault ? vaultNamed(plan.vault, home) : null;
    if (v && allowed(v)) return v;
  }
  return listVaults(home).find((v) => allowed(v)) ?? null;
}

/**
 * `POST /api/threads/say` with `channel` and no `ref`: the owner's OWN message in a channel
 * (Slack's "Message #channel"). It is kept as a post of `_owner` in the request's project, and
 * every `@` in it is handed over exactly as his words under a post are (one thread-job each, the
 * same refusals, the same phone rule). With no `@` it stays in the channel and goes to no one.
 * Answers land under it. 202 `{ref, channel, handoffs, notice?}`.
 */
export async function sayToChannel(input: ChannelSayInput, deps: SayDeps = {}): Promise<Outcome> {
  const home = deps.home;
  const text = typeof input.text === 'string' ? input.text.replace(/\0/g, '').trim() : '';
  if (!text) return no(400, 'invalid_args', 'write something');
  if (text.length > THREAD_BODY_MAX) return no(400, 'body_too_long', LONG_REPORT);
  const intent = cleanIntent(input.intent);
  if (!intent) return no(400, 'invalid_args', 'intent is job or fyi');
  const mentions = cleanMentions(input.mentions, intent);
  if (!mentions) return no(400, 'invalid_args', 'mentions are [{target, intent: job|fyi}]');
  const vault = await channelHomeVault(input, mentions, home);
  if (!vault) return no(400, 'no_vault', 'Open a project first: your message is kept in it.');
  if (input.phone && !input.phone.exposed.includes(vault.name)) return no(403, 'phone_unavailable', 'That project is not on this phone');
  const root = contextOf(vault);
  const plans: { m: SayMention; plan: TargetPlan }[] = [];
  for (const m of mentions) plans.push({ m, plan: await planTarget(m.target, vault.name, home) });
  if (input.phone) {
    const exposed = input.phone.exposed;
    for (const { m, plan } of plans) {
      if (m.target.startsWith('global:')) return no(403, 'phone_unavailable', 'Global agents are not on this phone');
      if (plan.vault && !exposed.includes(plan.vault)) return no(403, 'phone_unavailable', 'That project is not on this phone');
    }
  }
  const asked = typeof input.channel === 'string' && input.channel.trim() && input.channel.trim() !== 'all' ? input.channel.trim() : null;
  const placed: { channel: string | null; notice?: string } = asked ? resolvePostChannel(asked, home) : { channel: null };
  const titled = titleOfUntitled(text);
  const title = (titled.title || oneLine(text)).slice(0, TITLE_MAX);

  const now = deps.now?.() ?? new Date();
  const at = now.toISOString();
  const handoffs = plans.map(({ m, plan }) => ({ id: newHandoffId(), m, plan }));
  let entry: { runId: string };
  try {
    entry = appendPostEntry(root, OWNER_POST_AUTHOR, {
      role: 'user', text, title,
      ...(placed.channel ? { channel: placed.channel } : {}),
      ...(handoffs.length ? { handoffs: handoffs.map((h) => ({ id: h.id, target: h.m.target, intent: h.m.intent })) } : {}),
      now,
    });
  } catch (err) { return storeError(err); }
  const ref = formatRef(vault.name, OWNER_POST_AUTHOR, entry.runId);
  try { prunePosts(root, undefined, OWNER_POST_AUTHOR); } catch { /* pruning never costs the message */ }

  let projectReal = dirname(root);
  try { projectReal = realPath(projectReal); } catch { /* the plain path stands */ }
  const occasion = `threads:${ref}`;
  const relay: RelayedOwnerWords = { ref: newOwnerMsgRef(), turn: newOwnerTurnId(), via: input.via, own: text, at, vault: projectReal, session: occasion };
  appendOwnerTurn({ at, turn: relay.turn, vault: projectReal, surface: 'threads', via: input.via, keys: [occasion], session: occasion, own: text, ref: relay.ref }, { home });

  const out = await deliverHandoffs(ref, vault.name, handoffs, relay, at, deps);
  return okOut({ ref, channel: placed.channel, handoffs: out, ...(placed.notice ? { notice: placed.notice } : {}) }, 202);
}
