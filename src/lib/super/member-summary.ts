import { activityOf, getChat } from '../assistant/chat-registry.js';
import { getAgent, listAgentTargets, routinesBoundTo } from '../agents/store.js';
import { readAutomationCacheShared } from '../automations/store.js';
import type { RunStatus } from '../automations/types.js';
import { memberCallState } from '../agents/team-roster.js';
import { listMemberSupers, readSuperState, superIdOfMember, type SanitizeOpts } from './store.js';
import type { SuperMemberSummary, SuperState } from './types.js';
import { isMainWork, memberTurnOrigin } from './inbox.js';
import { readReadMarks, unseenReplies, type SuperReadMarks } from './read-marks.js';
import { clipLine, firstLineOf } from './last-line.js';

/**
 * The Ekip row's facts (plan-r10 1 "Who sees a member's work", 1f; `summary=1` `members`): one
 * entry per AI Team member of the project, derived on the SERVER from that member's own Super
 * record, counting the OWNER's and routine work only. A member working only for main Super is
 * `superOnly` (listed, no count); a global member says `global`; `approval` = its one card waits.
 */

const isMain = (o: string | undefined): boolean => typeof o === 'string' && o.startsWith('main:');

function runsNow(sid: string): boolean {
  const e = getChat(sid);
  if (!e) return false;
  const a = activityOf(e);
  return a === 'working' || a === 'starting' || a === 'asking' || a === 'stale';
}

/** The member's OWN session runs a turn for the owner right now (plan r4 D7), never main's work.
 *  A session still `starting` (spawned or resumed, no frame yet) has no turn: every member the
 *  window attaches at once would otherwise flash "working" until its first frame (owner
 *  2026-11-05). The roster counts `starting` as idle for the same reason. */
export function ownerTurnRuns(sid: string): boolean {
  const e = getChat(sid);
  if (!e) return false;
  const a = activityOf(e);
  return (a === 'working' || a === 'asking' || a === 'stale') && !isMainWork(memberTurnOrigin(sid));
}

/**
 * One member's entry from its record (pure but for the registry's live status). `marks` = the
 * member's own read marks: its replies to the owner he has not seen are the unread (plan r4 D7),
 * and its own session's owner turn counts as working, beside its children's.
 */
export function summarizeMember(
  slug: string, s: SuperState | null, facts: { global: boolean; enabled: boolean; approval: boolean },
  live: (sid: string) => boolean = runsNow,
  marks: SuperReadMarks | null = null,
  ownTurn: (sid: string) => boolean = ownerTurnRuns,
): SuperMemberSummary {
  const stored = marks?.lastLine?.text ? clipLine(marks.lastLine.text) : null;
  const base: SuperMemberSummary = {
    slug, global: facts.global, enabled: facts.enabled, ownerWorking: 0, asking: false, approval: facts.approval, unread: 0, superOnly: false, lastAt: 0, pending: 0,
    ...(stored ? { lastLine: stored } : {}),
  };
  if (!s) return base;
  if (s.session) base.session = s.session;
  // What waits for the member's Super to be attached (plan-r10 1): main's requests and replies
  // the pump has not carried yet. A spawn signal for the window, never part of the owner's count.
  const pending = s.queue.filter((q) => (q.kind === 'request' || q.kind === 'reply') && q.state === 'pending').length;
  const kids = Object.entries(s.children);
  const ownerKids = kids.filter(([, c]) => !isMain(c.workOrigin));
  const ownerWorking = ownerKids.filter(([sid, c]) => c.endedAt === undefined && (c.row === 'working' || c.row === 'asking') && live(sid)).length
    + (s.session && ownTurn(s.session) ? 1 : 0);
  const childOrigin = (sid: string) => (Object.prototype.hasOwnProperty.call(s.children, sid) ? s.children[sid].workOrigin : undefined);
  // A permission is the owner's whoever's work it is (D7), unless its Super decides it first.
  const ownerPermission = (q: SuperState['queue'][number]) => q.kind === 'permission' && !q.toSuper;
  // A refused call or a stall is his whoever's job it was (uye-bildirim K2, K6): only he can allow
  // it or say it is not needed, so a job main gave counts too.
  const ownerOnly = (q: SuperState['queue'][number]) => q.kind === 'owner' && (q.wait?.kind === 'refusal' || q.wait?.kind === 'stalled');
  const askingOf = (q: SuperState['queue'][number]) => q.state !== 'done' && (ownerPermission(q) || ownerOnly(q) || (!isMain(q.workOrigin) && !isMain(childOrigin(q.sessionId))
    && (q.kind === 'permission' || q.kind === 'owner' || q.state === 'escalated' || (q.kind === 'question' && q.direct === true))));
  const asking = s.queue.some(askingOf);
  // An open owner-facing question's first line wins over the stored reply line (C8), as the
  // phone's live line does. A permission has no owner text: the reply line stays.
  const askLine = firstLineOf(s.queue.find((q) => askingOf(q) && q.ownerText)?.ownerText);
  // Unread = the member's replies he has not seen, the one rule its stage clears (`seen`). A
  // finished child is no message of its own: the member's turn that reports it is the reply. It
  // used to count by its `seenAt`, which nothing has written since the window dropped the agenda's
  // "Mark seen" (2026-10-22), so every finished job stayed unread for ever (owner 2026-11-15: a 12
  // on a member he had just read).
  const unread = unseenReplies(marks);
  const mainOpen = s.queue.some((q) => q.kind === 'request' && q.state !== 'done')
    || kids.some(([sid, c]) => isMain(c.workOrigin) && c.endedAt === undefined && live(sid));
  const times = [
    ...kids.flatMap(([, c]) => [c.startedAt, c.rowAt ?? 0, c.finishedAt ?? 0]),
    ...s.queue.map((q) => q.createdAt),
    ...(marks?.replies ?? []),
  ];
  return {
    ...base,
    ownerWorking,
    asking,
    unread,
    superOnly: mainOpen && ownerWorking === 0 && !asking,
    lastAt: times.length ? Math.max(0, ...times) : 0,
    pending,
    ...(askLine ? { lastLine: askLine } : {}),
  };
}

/** A member's row for the phone (`live-chats`): the owner-facing facts only. `pending` is the
 *  window's spawn signal, and the phone never opens a Super chat. */
export function phoneMemberRow(m: SuperMemberSummary): Omit<SuperMemberSummary, 'pending'> {
  const { pending: _pending, ...row } = m;
  return row;
}

/** The newest run of a member's own routines that really ran (a gate that refused, a check that
 *  found nothing or a wait for approval is no run), or null. */
export function memberLastRun(contextRoot: string, slug: string): { at: number; ok: boolean } | null {
  let best: { at: number; ok: boolean } | null = null;
  for (const routine of new Set([slug, ...routinesBoundTo(contextRoot, slug)])) {
    const run = readAutomationCacheShared(contextRoot, routine)?.history?.find((e) => RAN.has(e.status));
    const at = run ? Date.parse(run.finishedAt || run.startedAt) : NaN;
    if (run && at > 0 && (!best || at > best.at)) best = { at, ok: run.status !== 'failed' && run.status !== 'timeout' };
  }
  return best;
}
const RAN: ReadonlySet<RunStatus> = new Set<RunStatus>(['ok', 'unclear', 'failed', 'timeout', 'awaiting-review']);

/** Every member of the project (project and global agents), its record read when it has one. */
export async function memberSummaries(contextRoot: string, opts: SanitizeOpts & { home?: string } = {}): Promise<SuperMemberSummary[]> {
  let targets: Array<{ slug: string; enabled: boolean }> = [];
  try { targets = listAgentTargets(contextRoot, opts.home); } catch { targets = []; }
  const withRecord = new Set(await listMemberSupers(contextRoot));
  const out: SuperMemberSummary[] = [];
  for (const t of targets) {
    let approval = false;
    let enabled = t.enabled;
    try {
      const call = memberCallState(contextRoot, t.slug, opts.home);
      if (call.state === 'missing' || call.state === 'not_owner') continue;
      approval = call.state === 'needs-approval';
      enabled = call.state !== 'off';
    } catch { /* one unreadable member costs its line */ continue; }
    let global = false;
    try { global = getAgent(contextRoot, t.slug, opts.home)?.scope === 'global'; } catch { global = false; }
    let s: SuperState | null = null;
    let marks: SuperReadMarks | null = null;
    if (withRecord.has(t.slug)) {
      try { s = await readSuperState(contextRoot, superIdOfMember(t.slug), opts); } catch { s = null; }
      try { marks = await readReadMarks(contextRoot, superIdOfMember(t.slug)); } catch { marks = null; }
    }
    out.push(summarizeMember(t.slug, s, { global, enabled, approval }, runsNow, marks));
  }
  return out;
}

/** The sessions a vault's member Supers hold (their own and their children's): never an owner's
 *  chat in a count or a list. */
export async function memberSuperSessions(contextRoot: string, opts: SanitizeOpts = {}): Promise<Set<string>> {
  const out = new Set<string>();
  await Promise.all((await listMemberSupers(contextRoot)).map(async (slug) => {
    try {
      const s = await readSuperState(contextRoot, superIdOfMember(slug), opts);
      if (s.session) out.add(s.session);
      for (const sid of Object.keys(s.children)) out.add(sid);
      for (const sid of s.formerChildren ?? []) out.add(sid);
    } catch { /* a refused record lists nothing */ }
  }));
  return out;
}
