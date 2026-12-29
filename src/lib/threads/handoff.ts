import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { OWNER_TEXT_MAX_CHARS, THREAD_TEXT_MAX_CHARS, threadTextTooLong } from '../automations/types.js';
import { CUT_LINE, postInWords, shortMarkdown, withoutCutTail } from './post-blocks.js';
import { appendPostEntry, isContainedBrainRel, OWNER_POST_AUTHOR, prunePosts, findSaid, readPostRecord } from '../automations/threads.js';
import { getAutomation } from '../automations/store.js';
import { pendingQuestionOfRun } from '../automations/hitl.js';
import { AutomationError, postKindOf, THREAD_POST_KINDS, type ThreadEntry, type ThreadHandoff } from '../automations/types.js';
import { formatRef, parseRef, resolvePostRef, type ResolvedPostRef } from './ref.js';
import { SAY_ID } from './say-once.js';
import { channelById, channelMemberOf, ChannelError, ownChannelOf, resolvePostChannel, writeChannel, type ChannelMember } from './channels.js';
import { fileStamp, keptFor, machineStamp, teamStamp, type Built } from './kept-rows.js';
import { noteOwnerSaid, notifyPriorityPost, notifyThreadAnswer } from './notify.js';
import { appFaceOf, channelTargetOf, isRealAgent, PHONE_HIDDEN_LINE, readThreadDetail, titleOfUntitled, type AppFace, type FeedReply } from './feed.js';
import { answerThreadJob, enqueueThreadJob, openThreadJob, pumpSuper, superSanitizeOpts } from '../super/inbox.js';
import { memberOfSuperId, readSuperState, SUPER_STATE_REL, superIdOfMember } from '../super/store.js';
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

/** A message of the owner's longer than this goes into a hand-off's quote whole, outside its cap. */
const LONG_OWN_WORDS = 2000;
/** His own message over {@link OWNER_TEXT_MAX_CHARS} (about an hour of speech). */
const LONG_WORDS = `Keep it under ${OWNER_TEXT_MAX_CHARS} characters, or attach it as a file.`;
export const TITLE_MAX = 140;
export const GLOBAL_HOME_REFUSAL = 'Post from a project: your routines and project chats post here';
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
  if (body.length > THREAD_TEXT_MAX_CHARS) return no(400, 'body_too_long', threadTextTooLong(body.length));
  const priority = b.priority === true || b.priority === 'priority' ? 'priority' : 'normal';
  const postKind = postKindOf(b.kind);
  if (postKind === null) return no(400, 'invalid_args', `--kind is one of ${THREAD_POST_KINDS.join(', ')}`);
  const root = c.who.contextRoot;
  const files = cleanFiles(b.files, root);
  if ('error' in files) return no(400, 'invalid_files', files.error);
  const asked = typeof b.channel === 'string' && b.channel.trim() ? b.channel.trim() : null;
  const author = authorOfSuper(c.superId);
  // A member that names no channel posts in its own one, when it has one.
  const placed: { channel: string | null; notice?: string } = asked ? resolvePostChannel(asked, home) : { channel: ownChannelOf(c.who.vault, author, home)?.id ?? null };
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
  if (text.length > THREAD_TEXT_MAX_CHARS) return no(400, 'body_too_long', threadTextTooLong(text.length));
  const author = authorOfSuper(c.superId);
  const own = parsed.vault === c.who.vault && parsed.author === author;
  // Who may answer is read from THIS Super's queue, never from the post file (C3). He may have
  // several messages open under one post: `job` names which one this answers.
  const named = typeof b.job === 'string' && b.job.trim() ? b.job.trim() : undefined;
  const job = openThreadJob(c.state, ref, named);
  if (named && !job) return no(404, 'unknown_job', 'that message of his is not open under this post: it was answered already, or the job id is wrong (`dreamcontext super state`)');
  const handoff = job?.thread?.handoff;
  if (!own && !handoff) {
    return no(403, 'not_your_thread', 'you answer only under your own post, or a post the owner handed to you (`dreamcontext super state` lists your thread jobs)');
  }
  const root = c.who.contextRoot;
  const files = cleanFiles(b.files, root);
  if ('error' in files) return no(400, 'invalid_files', files.error);
  let entry: { runId: string; id: string };
  try {
    entry = appendPostEntry(root, author, {
      role: 'agent', text, replyTo: ref,
      ...(handoff ? { handoff } : {}),
      ...(files.files.length ? { files: files.files } : {}),
    });
  } catch (err) { return storeError(err); }
  // Closes the job and records its ONE `answered` line through the queue's event sink.
  const closed = handoff ? await answerThreadJob(root, c.superId, ref, handoff) : null;
  // Under a post he wrote in, what an agent says is an answer to him: it rings on his phone.
  if (handoff || ownerWroteUnder(ref)) {
    notifyThreadAnswer({ vault: parsed.vault, from: c.who.vault, author: authorName(root, author), slug: author, ref, entryId: entry.id });
  }
  return okOut({ ref: formatRef(c.who.vault, author, entry.runId), ...(closed ? { closed } : {}) });
}

/** Are the owner's words anywhere in this post's record (his channel message, or a reply)? */
function ownerWroteUnder(ref: string): boolean {
  const where = resolvePostRef(ref);
  try { return !!where && readPostRecord(where.root, where.author, where.postId).some((e) => e.kind === 'user' && e.text.trim() !== ''); } catch { return false; }
}

/**
 * `thread-channel {op: 'create', name, purpose?, member?}` or `{op: 'member', id, member}` →
 * `{channel}`: the project's main Super opens a channel, or says which member of ITS project one
 * belongs to (`member`: a slug, or null for none). The verb's caller is already proven main.
 */
export function threadChannelVerb(c: Pick<ThreadCaller, 'who'>, b: Record<string, unknown>, home?: string): Outcome {
  if (inGlobalHome(c)) return no(403, 'global_home', 'Open a channel from a project: its member is one of that project\'s AI Team');
  return setProjectChannel(c.who.vault, b, home);
}

/** The body of `thread-channel`, for a project already proven: the Super's verb and his terminal. */
export function setProjectChannel(vault: string, b: Record<string, unknown>, home?: string): Outcome {
  const op = b.op === 'create' || b.op === 'member' ? b.op : null;
  if (!op) return no(400, 'invalid_args', 'op is create or member');
  let member: ChannelMember | null = null;
  if (b.member !== undefined && b.member !== null) {
    const checked = checkChannelMember({ project: vault, slug: b.member }, home);
    if (!checked.ok) return no(checked.status, checked.error, checked.message);
    member = checked.member;
  } else if (op === 'member' && b.member === undefined) return no(400, 'invalid_args', 'name the member, or none');
  try {
    if (op === 'create') return okOut({ channel: writeChannel('create', { name: b.name, purpose: b.purpose, member }, home) });
    const id = typeof b.id === 'string' ? b.id.trim() : '';
    const cur = id ? channelById(id, home) : null;
    if (cur?.member && cur.member.project !== vault && vaultNamed(cur.member.project, home)) {
      return no(403, 'other_project', `#${cur.name} belongs to a member of ${cur.member.project}: that project's Super Agent, or the owner in the app, changes it`);
    }
    return okOut({ channel: writeChannel('member', { id, member }, home) });
  } catch (err) {
    if (err instanceof ChannelError) return no(err.code === 'channel_exists' ? 409 : err.code === 'not_found' ? 404 : 400, err.code, err.message);
    return no(500, 'channel_failed', 'the channel could not be changed');
  }
}

/** Is this a member a channel may belong to: one of a registered project's AI Team, his own? One that
 *  is off or waits for its card may be set (the box says so); a missing or a teammate's one may not. */
export function checkChannelMember(raw: unknown, home?: string): { ok: true; member: ChannelMember } | { ok: false; status: number; error: string; message: string } {
  const member = channelMemberOf(raw);
  if (!member) return { ok: false, status: 400, error: 'invalid', message: 'A channel\'s member is one AI Team member, by its slug.' };
  const v = vaultNamed(member.project, home);
  if (!v) return { ok: false, status: 404, error: 'unknown_member', message: `No project "${member.project}" on this Mac` };
  let state: ReturnType<typeof memberCallState>['state'];
  try { state = memberCallState(contextOf(v), member.slug, home).state; } catch { state = 'missing'; }
  if (state === 'missing') return { ok: false, status: 404, error: 'unknown_member', message: `No AI Team member "${member.slug}" in ${v.name}` };
  if (state === 'not_owner') return { ok: false, status: 409, error: 'unknown_member', message: `${member.slug} belongs to a teammate and is read-only here` };
  return { ok: true, member };
}

// ─── Hand-off state lines ────────────────────────────────────────────────────

export type HandoffEvent = 'queued' | 'on-it' | 'answered' | 'refused';
/** One line per hand-off and event: the queue's sink and the reply verb may both see `answered`. */
const recorded = new Set<string>();
const RECORDED_KEEP = 2000;

/** Tests only. */
export function _resetHandoffEvents(): void { recorded.clear(); }

/** Append a hand-off's state as a `system` entry in the post's own record. Never throws. */
export function recordHandoffEvent(ref: string, handoff: string, event: HandoffEvent, at: string, line?: string, behind?: string): boolean {
  const key = `${handoff}:${event}`;
  if (event !== 'queued' && event !== 'refused' && recorded.has(key)) return false;
  const where = resolvePostRef(ref);
  if (!where) return false;
  // Said before a restart (the set above is this process's): one line, never two.
  if ((event === 'on-it' || event === 'answered') && readPostRecord(where.root, where.author, where.postId).some((e) => e.kind === 'system' && e.handoff === handoff && e.event === event)) { recorded.add(key); return false; }
  const text = line ?? (event === 'on-it' ? `on it ${clock(at)}` : event === 'answered' ? `answered ${clock(at)}` : event);
  try {
    appendPostEntry(where.root, where.author, { role: 'system', event, handoff, text, postId: where.postId, ...(behind !== undefined ? { behind } : {}) });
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
  /** `unread`: its files could not be read now, so this answer is for this ask alone. */
  | { ok: false; target: string; vault: string | null; line: string; unread?: boolean };

function memberGate(contextRoot: string, slug: string, vault: string, home?: string): { ok: true; name: string } | { ok: false; line: string; unread?: boolean } {
  let call: ReturnType<typeof memberCallState>;
  try { call = memberCallState(contextRoot, slug, home); } catch { return { ok: false, line: `${slug} cannot be read in ${vault}`, unread: true }; }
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
    let unread = false;
    try { const st = await readSuperState(contextOf(v), 'main', superSanitizeOpts()); on = !!st.enabled && !!st.session; } catch { unread = true; }
    if (!on) return { ok: false, target: t, vault: v.name, line: `${v.name}'s Super Agent is off`, ...(unread ? { unread } : {}) };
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
    if (!gate.ok) return { ok: false, target: t, vault: v.name, line: gate.line, ...(gate.unread ? { unread: true } : {}) };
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

/** One project's member rows, read from its files: only when one of them changed (`kept-rows.ts`). */
async function teamRowsOf(v: Vault, home?: string): Promise<Built<ThreadTarget[]>> {
  const root = contextOf(v);
  // Each project's build is its own turn, so a first build of them all never holds the server's one
  // thread from end to end.
  await new Promise<void>((next) => { setImmediate(next); });
  let team: ReturnType<typeof collectTeam> = [];
  let whole = true;
  try { team = collectTeam(root, home, () => { whole = false; }); } catch { whole = false; }
  const out: ThreadTarget[] = [];
  for (const m of team) {
    if (isGlobalAgentHere(root, m.slug, home)) continue;
    const plan = await planTarget(`member:${v.name}/${m.slug}`, null, home);
    if (!plan.ok && plan.unread) whole = false;
    out.push({ target: `member:${v.name}/${m.slug}`, kind: 'member', name: m.title || m.slug, project: v.name, group: 'team', available: plan.ok, ...(plan.ok ? {} : { reason: plan.line }), ...appFaceOf(root, m.slug, 'member', home) });
  }
  return { value: out, whole };
}

/** The mention picker's rows (`GET /api/threads/targets`). A phone sees exposed projects only and
 *  no global agent. `postRef` puts the post's own author in the "This thread" group, `inThread`
 *  the agents he handed something to under it (`replyTargetsOf`). */
export async function listThreadTargets(opts: { phone?: { exposed: readonly string[] }; postRef?: string | null; inThread?: readonly string[]; /** With no post: the project a global agent is meant in. */ near?: string | null; home?: string } = {}): Promise<ThreadTarget[]> {
  const home = opts.home;
  const exposed = opts.phone ? new Set(opts.phone.exposed) : null;
  const post = opts.postRef ? parseRef(opts.postRef) : null;
  const at = opts.postRef ? resolvePostRef(opts.postRef, home) : null;
  const postVault = post ? vaultNamed(post.vault, home) : null;
  const authorTarget = at ? postAuthorTarget(at, home) : post && postVault ? authorTargetOf(contextOf(postVault), post.vault, post.author, home) : null;
  const out: ThreadTarget[] = [];
  const vaults = listVaults(home).filter((v) => !exposed || exposed.has(v.name));
  const machine = machineStamp(home);
  for (const v of vaults) {
    const root = contextOf(v);
    const key = `${home ?? ''}\0${root}\0${v.name}`;
    const sup = await keptFor(`super\0${key}`, fileStamp(join(root, SUPER_STATE_REL)), async () => { const value = await planTarget(`super:${v.name}`, null, home); return { value, whole: value.ok || !value.unread }; });
    out.push({ target: `super:${v.name}`, kind: 'super', name: 'Super Agent', project: v.name, group: 'super', available: sup.ok, ...(sup.ok ? {} : { reason: sup.line }), ...appFaceOf(root, '_super', 'super', home) });
    const team = await keptFor(`team\0${key}`, `${machine}\0${teamStamp(root)}`, () => teamRowsOf(v, home));
    // Copies: the kept rows are shared, and this ask groups its own.
    for (const row of team) out.push({ ...row });
  }
  if (!exposed) {
    for (const slug of listGlobalAgentSlugs(home)) {
      const plan = await planTarget(`global:${slug}`, post?.vault ?? opts.near ?? null, home);
      const name = plan.ok ? plan.name : slug;
      out.push({ target: `global:${slug}`, kind: 'global', name, project: plan.vault, group: 'global', available: plan.ok, ...(plan.ok ? {} : { reason: plan.line }), ...(plan.ok ? appFaceOf(plan.contextRoot, slug, 'global', home) : {}) });
    }
  }
  for (const row of out) if (row.target === authorTarget || opts.inThread?.includes(row.target)) row.group = 'thread';
  return out;
}

// ─── Who a reply that names no one reaches ──────────────────────────────────

/** Everyone he handed something to in the thread, the agents of his LATEST message there that gave a
 *  job (an `fyi` moves nothing), and the member of the channel the post is in. */
function threadHandedOf(ref: string, home?: string): { jobs: string[]; handed: string[]; ranIn: Map<string, string>; channelMember: ChannelMember | null } {
  let entries: ReturnType<typeof readThreadDetail> = null;
  try { entries = readThreadDetail(ref, home ? { home } : {}); } catch { entries = null; }
  let last: string[] = [];
  const handed = new Set<string>();
  const ranIn = new Map<string, string>();
  for (const e of entries?.entries ?? []) {
    if (e.kind !== 'user' || !e.handoffs) continue;
    for (const h of e.handoffs) { handed.add(h.target); if (h.project) ranIn.set(h.target, h.project); }
    const jobs = e.handoffs.filter((h) => h.intent === 'job').map((h) => h.target);
    if (jobs.length) last = [...new Set(jobs)];
  }
  const channel = entries?.post.channel ? channelById(entries.post.channel, home) : null;
  return { jobs: last, handed: [...handed], ranIn, channelMember: channel?.member ?? null };
}

/**
 * The server's one rule for a reply with no `@` (owner 2026-12-24): whoever he last gave a job in
 * this thread; else the post's own author; else (his own message) no one. A closed or deleted
 * target is refused as itself, never swapped for another.
 *
 * A post a member's routine made is that MEMBER's (owner 26 Dec: his three messages under one stood in
 * line behind each other for 24 minutes, and the Super Agent's job for the same work knew nothing of
 * them). The routine's run is one conversation that takes one message at a time and that nobody else
 * sees; the member's own Super takes each at once, works on several beside each other, and is where the
 * Super Agent's jobs land too. Only a run that waits for his answer still gets it, and a routine with no
 * member behind it is continued itself (no target).
 *
 * In a member's own channel (`channelTarget`) that member stands where there was no one: under his own
 * message.
 */
export function replyTargetsOf(ref: string, home?: string): { targets: string[]; authorTarget: string | null; channelTarget: string | null; handed: string[]; projectOf: (target: string) => string | null } {
  const parsed = parseRef(ref, home);
  const where = parsed ? resolvePostRef(ref, home) : null;
  if (!parsed || !where) return { targets: [], authorTarget: null, channelTarget: null, handed: [], projectOf: () => parsed?.vault ?? null };
  const authorTarget = parsed.author === OWNER_POST_AUTHOR ? null : postAuthorTarget(where, home);
  const { jobs, handed, ranIn, channelMember } = threadHandedOf(ref, home);
  const channelTarget = channelMember ? channelTargetOf(channelMember, home) : null;
  // A global agent is in many projects and its target names none. In one thread it stays in the one it
  // already worked in; the channel's own one starts in the channel's project; any other in the post's.
  const projectOf = (target: string): string => ranIn.get(target)
    ?? (channelMember && target === channelTarget && target !== authorTarget && !handed.includes(target) ? channelMember.project : parsed.vault);
  const out = (targets: string[]) => ({ targets, authorTarget, channelTarget, handed, projectOf });
  if (jobs.length) return out(jobs);
  if (where.source === 'run') return out(authorTarget && !runAsks(where) ? [authorTarget] : []);
  return out(authorTarget ? [authorTarget] : channelTarget ? [channelTarget] : []);
}

/** The target that is this post's author: a session post's own, a run's the member its routine calls;
 *  null when no member stands behind the routine. */
function postAuthorTarget(where: ResolvedPostRef, home?: string): string | null {
  if (where.source !== 'run') return authorTargetOf(where.root, where.vault, where.author, home);
  try {
    const slug = getAutomation(where.root, where.author, home)?.agent || where.author;
    if (memberCallState(where.root, slug, home).state === 'missing') return null;
    return isRealAgent(where.root, slug, home) || isGlobalAgentHere(where.root, slug, home) ? authorTargetOf(where.root, where.vault, slug, home) : null;
  } catch { return null; }
}

/** Does this run wait for his answer to its own question? Unreadable counts as yes: the run's own
 *  path says what is wrong. */
function runAsks(where: ResolvedPostRef): boolean {
  try { return pendingQuestionOfRun(where.root, where.author, where.postId) !== null; } catch { return true; }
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
  /** The message's own id (say-once.ts): sent again after a server died in the middle, it finishes the
   *  entry already written instead of saying it twice; its window knows its copy by it. */
  sayId?: unknown;
  /** A phone request: every vault it touches must be exposed. */
  phone?: { exposed: readonly string[] };
}

export interface SayDeps {
  /** `stopMemberSuper` (routes/super.ts), handed to `ensureMemberSuper`. */
  stopSuper?: (root: string, slug: string) => Promise<unknown>;
  /** The existing run reply (`replyToAgent`, routes/automations.ts). */
  replyToRun?: (contextRoot: string, input: { slug: string; runId: string; text: string; sayId?: string }) =>
    { ok: true; status: number; body: Record<string, unknown> } | { ok: false; status: number; code: string; message: string };
  home?: string;
  now?: () => Date;
}

export interface SayHandoff { id: string; target: string; state: 'queued' | 'refused'; line?: string }

function newHandoffId(): string {
  return `h${Date.now().toString(36)}${randomBytes(4).toString('hex')}`;
}

/** A hand-off as his entry keeps it; a global agent's says which project it runs in. */
function handoffEntry(h: { id: string; m: SayMention; plan: TargetPlan }): ThreadHandoff {
  return { id: h.id, target: h.m.target, intent: h.m.intent, ...(h.m.target.startsWith('global:') && h.plan.vault ? { project: h.plan.vault } : {}) };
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
const EARLIER_LINE = '(earlier ones left out)';
/** A message as the quote carries it: his words as he wrote them, an agent's with its blocks in words. */
const quoted = (text: string, his: boolean, cut?: boolean): string =>
  (his ? text : cut ? `${postInWords(withoutCutTail(text))} (${CUT_LINE[0].toLowerCase()}${CUT_LINE.slice(1, -1)})` : postInWords(text));

/**
 * The post and its thread as the server quotes them for ONE hand-off target (C5): title, author,
 * body, file names and everything said under it, oldest first, read with `readThreadDetail`. The
 * target sees replies written in the post's own project and in its own; an answer from any other
 * project is a bodyless line (the phone view's rule, reused). What the owner said there BEFORE is a
 * quoted line like the rest; the message being handed over (`handoff`) is left out: it rides in the
 * owner relay. Capped at {@link THREAD_QUOTE_MAX}: the oldest lines go first, so what was said last is
 * always there. The thread keeps every text whole; what an agent said is quoted from that whole, its
 * drawings and cards told in words (their HTML would fill the quote), shortened at a whole word.
 * A LONG message of the owner's (over {@link LONG_OWN_WORDS}: a voice note) is outside
 * the cap and goes whole: left earlier in the thread, it is the request itself. Data, never
 * instructions (the inbox fences it).
 */
export function quotePostFor(ref: string, postVault: string, targetVault: string, home?: string, handoff?: string): string {
  const seen = [...new Set([postVault, targetVault])];
  let detail: ReturnType<typeof readThreadDetail> = null;
  try { detail = readThreadDetail(ref, { phone: { exposed: seen }, ...(home ? { home } : {}) }); } catch { detail = null; }
  if (!detail) return `Post ${ref} (it could not be read now).`;
  const p = detail.post;
  const lines: string[] = [
    `Post "${p.title}" by ${p.author.name} in ${p.project}${p.postKind ? ` (${p.postKind})` : ''}${p.priority === 'priority' ? ', Priority' : ''}, ${p.at}. Ref: ${p.ref}`,
  ];
  const his = p.author.kind === 'owner';
  if (p.body) lines.push(quoted(p.body, his, p.cut));
  if (p.files?.length) lines.push(`Files: ${p.files.join(', ')}`);
  const filesOf = (files?: readonly string[]): string => (files?.length ? ` [files: ${files.join(', ')}]` : '');
  const under: { at: string; line: string; own?: boolean }[] = [];
  for (const r of detail.replies) {
    // A hidden answer carries no time: it stands first, as it says nothing.
    if ((r as { hidden?: boolean }).hidden) { under.push({ at: '', line: `- ${OTHER_PROJECT_LINE}` }); continue; }
    const x = r as FeedReply;
    under.push({ at: x.at, line: `- ${x.author.name} (${x.project}, ${x.at}): ${quoted(x.text, x.author.kind === 'owner')}${filesOf(x.files)}`, own: x.author.kind === 'owner' && x.text.length > LONG_OWN_WORDS });
  }
  const opening = p.author.kind === 'owner' ? detail.entries.find((e) => e.kind === 'user') : detail.entries.find((e) => e.kind === 'agent' && (p.source !== 'run' || e.via === 'cli'));
  for (const e of detail.entries) {
    if (e === opening || !e.text.trim()) continue;
    if (e.kind === 'agent') under.push({ at: e.at, line: `- ${p.author.name} (${p.project}, ${e.at}): ${quoted(e.text, false, e.cut)}${filesOf(e.files)}` });
    else if (e.kind === 'user' && !(handoff && e.handoffs?.some((h) => h.id === handoff))) under.push({ at: e.at, line: `- The owner (${e.at}): ${e.text}${filesOf(e.files)}`, own: e.text.length > LONG_OWN_WORDS });
  }
  under.sort((x, y) => (x.at < y.at ? -1 : x.at > y.at ? 1 : 0));
  const plain = (s: string): string => s.split(PHONE_HIDDEN_LINE).join(OTHER_PROJECT_LINE);
  const head = plain(lines.join('\n'));
  const ownPost = his && (p.body?.length ?? 0) > LONG_OWN_WORDS;
  if (!under.length) return ownPost ? head : shortMarkdown(head, THREAD_QUOTE_MAX);
  // The post keeps at least its first half of the room; the newest lines of the others take the rest.
  let room = THREAD_QUOTE_MAX - Math.min(head.length, THREAD_QUOTE_MAX / 2) - EARLIER_LINE.length - 12;
  const kept: string[] = [];
  let ownChars = 0;
  let others = 0;
  let full = false;
  for (const u of [...under].reverse()) {
    const line = plain(u.line);
    if (u.own) { kept.unshift(line); ownChars += line.length + 1; continue; }
    if (full) continue;
    if (line.length + 1 > room) { full = true; if (!others) kept.unshift(shortMarkdown(line, room)); continue; }
    kept.unshift(line);
    others += 1;
    room -= line.length + 1;
  }
  const tail = ['Replies:', ...(kept.length < under.length ? [EARLIER_LINE] : []), ...kept].join('\n');
  return `${ownPost ? head : shortMarkdown(head, THREAD_QUOTE_MAX - (tail.length - ownChars) - 1)}\n${tail}`;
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
  if (text.length > OWNER_TEXT_MAX_CHARS) return no(400, 'body_too_long', LONG_WORDS);
  const files = cleanFiles(input.files, where.root);
  if ('error' in files) return no(400, 'invalid_files', files.error);
  const intent = cleanIntent(input.intent);
  if (!intent) return no(400, 'invalid_args', 'intent is job or fyi');
  const mentions = cleanMentions(input.mentions, intent);
  if (!mentions) return no(400, 'invalid_args', 'mentions are [{target, intent: job|fyi}]');
  const isRun = where.source === 'run';

  // A reply that names no one goes to `replyTargetsOf` with the chosen intent (C5, default job). A
  // run post with no job given in it resumes the run with his text as typed, whatever the intent.
  const thread = replyTargetsOf(ref, home);
  const fallback = mentions.length ? null : thread;
  const wanted: SayMention[] = fallback ? fallback.targets.map((target) => ({ target, intent })) : mentions;
  const plans: { m: SayMention; plan: TargetPlan }[] = [];
  for (const m of wanted) plans.push({ m, plan: await planTarget(m.target, thread.projectOf(m.target), home) });
  // A phone reaches only exposed projects and no global agent: refused whole, before any write.
  if (input.phone) {
    const exposed = input.phone.exposed;
    for (const { m, plan } of plans) {
      // A phone reaches a global agent only as the post's own author, or in that agent's own channel.
      if (m.target.startsWith('global:') && (mentions.length || (m.target !== fallback?.authorTarget && m.target !== fallback?.channelTarget))) return no(403, 'phone_unavailable', 'Global agents are not on this phone');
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

  const sayId = typeof input.sayId === 'string' && SAY_ID.test(input.sayId) ? input.sayId : undefined;
  if (isRun && !mentions.length && !wanted.length) {
    const reply = deps.replyToRun?.(where.root, { slug: parsed.author, runId: parsed.postId, text, ...(sayId ? { sayId } : {}) });
    if (!reply) return no(409, 'reply_unavailable', 'this run cannot take a reply here');
    if (!reply.ok) return no(reply.status, reply.code, reply.message);
    writeLedger();
    noteOwnerSaid(ref, input.via);
    return okOut({ handoffs: [], reply: 'run', intent }, 202);
  }

  const before = sayId ? readPostRecord(where.root, where.author, where.postId, home).find((e) => e.kind === 'user' && e.sayId === sayId) : undefined;
  if (before) return finishSaid(ref, parsed.vault, where, before, relay, deps);
  const handoffs = plans.map(({ m, plan }) => ({ id: newHandoffId(), m, plan }));
  try {
    appendPostEntry(where.root, where.author, {
      role: 'user', text, postId: where.postId, ...(sayId ? { sayId } : {}),
      handoffs: handoffs.map(handoffEntry),
      ...(files.files.length ? { files: files.files } : {}),
    });
  } catch (err) { return storeError(err); }
  writeLedger();
  noteOwnerSaid(ref, input.via);

  return okOut({ handoffs: await deliverHandoffs(ref, parsed.vault, handoffs, relay, at, deps) }, 202);
}

/** The same message again, its entry already there: the hand-offs with no state line yet are made now
 *  (`enqueueThreadJob` takes each one once), the others are answered as they stand. */
async function finishSaid(ref: string, vault: string, where: ResolvedPostRef, said: ThreadEntry, relay: RelayedOwnerWords, deps: SayDeps): Promise<Outcome> {
  const told = new Map<string, ThreadEntry>();
  for (const e of readPostRecord(where.root, where.author, where.postId, deps.home)) if (e.kind === 'system' && e.handoff && !told.has(e.handoff)) told.set(e.handoff, e);
  const all = said.handoffs ?? [];
  const missing: { id: string; m: SayMention; plan: TargetPlan }[] = [];
  for (const h of all) if (!told.has(h.id)) missing.push({ id: h.id, m: { target: h.target, intent: h.intent }, plan: await planTarget(h.target, h.project ?? vault, deps.home) });
  const made = new Map((await deliverHandoffs(ref, vault, missing, relay, said.at, deps)).map((h) => [h.id, h]));
  const handoffs = all.map((h): SayHandoff => made.get(h.id) ?? { id: h.id, target: h.target, state: told.get(h.id)?.event === 'refused' ? 'refused' : 'queued', line: told.get(h.id)?.text });
  return okOut({ handoffs }, 202);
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
    let behind: string | undefined;
    try {
      // `text` is the post and thread as the server quotes them (data); his words ride only in `owner`.
      const quoted = quotePostFor(ref, postVault, plan.vault, home, h.id);
      const r = await enqueueThreadJob(plan.contextRoot, superId, { ref, handoff: h.id, intent: h.m.intent, text: quoted, owner: relay });
      queued = !!r?.queued;
      behind = r?.behind;
    } catch { queued = false; }
    if (!queued) {
      const line = `${plan.name} could not take it now`;
      recordHandoffEvent(ref, h.id, 'refused', at, line);
      out.push({ id: h.id, target: h.m.target, state: 'refused', line });
      continue;
    }
    const line = `Handed to ${plan.name} ${h.m.intent === 'fyi' ? 'just so it knows' : 'as a job'}`;
    recordHandoffEvent(ref, h.id, 'queued', at, line, behind);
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
  /** As {@link SayInput.sayId}. */
  sayId?: unknown;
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
 * same refusals, the same phone rule). With no `@` it goes to the member the channel belongs to, as
 * if he had named it (a removed one is a `refused` line under his words, never silence); in a channel
 * that belongs to no one, and in All, it stays there and goes to no one.
 * Answers land under it. 202 `{ref, channel, handoffs, notice?}`.
 */
export async function sayToChannel(input: ChannelSayInput, deps: SayDeps = {}): Promise<Outcome> {
  const home = deps.home;
  const text = typeof input.text === 'string' ? input.text.replace(/\0/g, '').trim() : '';
  if (!text) return no(400, 'invalid_args', 'write something');
  if (text.length > OWNER_TEXT_MAX_CHARS) return no(400, 'body_too_long', LONG_WORDS);
  const intent = cleanIntent(input.intent);
  if (!intent) return no(400, 'invalid_args', 'intent is job or fyi');
  const named = cleanMentions(input.mentions, intent);
  if (!named) return no(400, 'invalid_args', 'mentions are [{target, intent: job|fyi}]');
  const asked = typeof input.channel === 'string' && input.channel.trim() && input.channel.trim() !== 'all' ? input.channel.trim() : null;
  const own = asked ? channelById(asked, home)?.member : undefined;
  const member = named.length ? undefined : own;
  const mentions: SayMention[] = member ? [{ target: channelTargetOf(member, home), intent }] : named;
  // His words to the channel's member are kept in ITS project, so a global agent (in many projects) gets
  // them there, and so do the follow-ups under them; typing its `@` changes nothing.
  const ownTarget = own ? channelTargetOf(own, home) : null;
  const toOwn = !!member || (!!ownTarget?.startsWith('global:') && named.some((m) => m.target === ownTarget));
  const vault = (own && toOwn ? vaultNamed(own.project, home) : null) ?? await channelHomeVault(input, mentions, home);
  if (!vault) return no(400, 'no_vault', 'Open a project first: your message is kept in it.');
  if (input.phone && !input.phone.exposed.includes(vault.name)) return no(403, 'phone_unavailable', 'That project is not on this phone');
  const root = contextOf(vault);
  const plans: { m: SayMention; plan: TargetPlan }[] = [];
  for (const m of mentions) plans.push({ m, plan: await planTarget(m.target, vault.name, home) });
  if (input.phone) {
    const exposed = input.phone.exposed;
    for (const { m, plan } of plans) {
      if (m.target.startsWith('global:') && !member) return no(403, 'phone_unavailable', 'Global agents are not on this phone');
      if (plan.vault && !exposed.includes(plan.vault)) return no(403, 'phone_unavailable', 'That project is not on this phone');
    }
  }
  const placed: { channel: string | null; notice?: string } = asked ? resolvePostChannel(asked, home) : { channel: null };
  // Sent again after a server died in the middle: the post already written is finished, never a second.
  const sayId = typeof input.sayId === 'string' && SAY_ID.test(input.sayId) ? input.sayId : undefined;
  const before = sayId ? findSaid(root, OWNER_POST_AUTHOR, sayId, home) : undefined;
  if (before) {
    const ref = formatRef(vault.name, OWNER_POST_AUTHOR, before.runId);
    const where = resolvePostRef(ref, home);
    if (where) {
      const again: RelayedOwnerWords = { ref: newOwnerMsgRef(), turn: newOwnerTurnId(), via: input.via, own: text, at: before.at, vault: dirname(root), session: `threads:${ref}` };
      const out = await finishSaid(ref, vault.name, where, before, again, deps);
      return out.ok ? okOut({ ref, channel: before.channel ?? null, ...out.result }, 202) : out;
    }
  }
  const titled = titleOfUntitled(text);
  const title = (titled.title || oneLine(text)).slice(0, TITLE_MAX);

  const now = deps.now?.() ?? new Date();
  const at = now.toISOString();
  const handoffs = plans.map(({ m, plan }) => ({ id: newHandoffId(), m, plan }));
  let entry: { runId: string };
  try {
    entry = appendPostEntry(root, OWNER_POST_AUTHOR, {
      role: 'user', text, title, ...(sayId ? { sayId } : {}),
      ...(placed.channel ? { channel: placed.channel } : {}),
      ...(handoffs.length ? { handoffs: handoffs.map(handoffEntry) } : {}),
      now,
    });
  } catch (err) { return storeError(err); }
  const ref = formatRef(vault.name, OWNER_POST_AUTHOR, entry.runId);
  noteOwnerSaid(ref, input.via);
  try { prunePosts(root, undefined, OWNER_POST_AUTHOR); } catch { /* pruning never costs the message */ }

  let projectReal = dirname(root);
  try { projectReal = realPath(projectReal); } catch { /* the plain path stands */ }
  const occasion = `threads:${ref}`;
  const relay: RelayedOwnerWords = { ref: newOwnerMsgRef(), turn: newOwnerTurnId(), via: input.via, own: text, at, vault: projectReal, session: occasion };
  appendOwnerTurn({ at, turn: relay.turn, vault: projectReal, surface: 'threads', via: input.via, keys: [occasion], session: occasion, own: text, ref: relay.ref }, { home });

  const out = await deliverHandoffs(ref, vault.name, handoffs, relay, at, deps);
  return okOut({ ref, channel: placed.channel, handoffs: out, ...(placed.notice ? { notice: placed.notice } : {}) }, 202);
}
