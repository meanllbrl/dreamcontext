/** The notch pill's glance over every live chat (GET /api/assistant/rollup — counts only). */
export interface Rollup {
  starting: number;
  /** A turn genuinely in flight right now. */
  working: number;
  /** The registry would have called it working, but it shows no sign of life (the server's rule). */
  stale: number;
  asking: number;
  idle: number;
  proposals: number;
}

export const EMPTY_ROLLUP: Rollup = { starting: 0, working: 0, stale: 0, asking: 0, idle: 0, proposals: 0 };

/**
 * The route's body, read through a forward-compatible cast (`pattern-forward-compatible-field`):
 * a server that does not send `stale` yet (or sends junk for any count) reads as 0, so the pill
 * is right before and after the server learns the field.
 */
export function readRollup(raw: unknown): Rollup {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof Rollup, unknown>>;
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
  return {
    starting: n(o.starting), working: n(o.working), stale: n(o.stale),
    asking: n(o.asking), idle: n(o.idle), proposals: n(o.proposals),
  };
}

/** The tab strip's bubble states the pill draws (ProjectTabs.tsx, `data-state`). */
export type BubbleState = 'asking' | 'working';
export interface PillBubble { state: BubbleState; count: number }

/**
 * The pill's right ear speaks the tab strip's language: one bubble per status, in the strip's
 * fixed draw order (asking, working), and a status with nothing in it draws NOTHING — never a
 * "0" bubble. Starting chats are working (the strip's green means "mid-turn or connecting").
 * Idle and stale chats draw no bubble: at a glance they are not news, and the left ear says
 * who/what while this ear says how many. The words (`pillLabel`) still count them.
 */
export function pillBubbles(r: Rollup): PillBubble[] {
  const bubbles: PillBubble[] = [
    { state: 'asking', count: r.asking },
    { state: 'working', count: r.working + r.starting },
  ];
  return bubbles.filter((b) => b.count > 0);
}

/**
 * THE QUIET PILL (owner, 2026-11-01: "notch'u büyütmek yerine minimal kullanıp elegant kalmak").
 * Folded with no peek, the pill draws ONE mark beside the camera housing and no words, most
 * urgent first: something waits on the owner (a prompt or a proposal) → the filled count;
 * anything at work (a chat's turn, an automation, the Assistant's own turn) → a breathing dot;
 * unread news only → a dim dot; nothing → nothing, and the notch keeps the hardware's own size.
 * The words come back only when the island is wide anyway: a peek, a hover, the open panel.
 */
export type QuietSignal =
  | { kind: 'asking'; count: number }
  | { kind: 'working' }
  | { kind: 'unread' }
  | null;

export function quietSignal(r: Rollup, x: { running: number; inbox: number; busy: boolean }): QuietSignal {
  const waits = r.asking + r.proposals;
  if (waits > 0) return { kind: 'asking', count: waits };
  if (r.working + r.starting > 0 || x.running > 0 || x.busy) return { kind: 'working' };
  if (x.inbox > 0) return { kind: 'unread' };
  return null;
}

/** One quiet ear beside the housing, logical px: room for a 16px mark and its ring. */
export const QUIET_EAR_W = 30;

/** The quiet ear's width: 0 when there is nothing to say, so the island IS the housing. */
export function quietEarWidth(s: QuietSignal): number {
  return s ? QUIET_EAR_W : 0;
}

/**
 * The compact's ear (owner chose A, 2026-11-27): the asker's face with its ring left of the
 * camera, the pink "?" (or the waiting number) right of it. Wider than the quiet ear so the
 * face reads; never changes `QUIET_EAR_W`.
 */
export const COMPACT_EAR_W = 44;

/**
 * THE ONE SELECTOR of what an ask shows (C3): a permission before a question, first of each.
 * The timed ask peek, the folded compact's face and the card a hover opens all draw this.
 */
export function askFocus<T extends { ask: { kind: 'permission' | 'question' } | null }>(chats: T[]): { kind: 'permission' | 'question'; chat: T } | null {
  const permission = chats.find((c) => c.ask?.kind === 'permission');
  if (permission) return { kind: 'permission', chat: permission };
  const question = chats.find((c) => c.ask?.kind === 'question');
  return question ? { kind: 'question', chat: question } : null;
}

/**
 * The folded notch while something waits (C3), a pure function of state, never of a timer or
 * the seen set: peek closed with an off-screen ask → the COMPACT (that ask's face, the number
 * only when 2+, else "?"); the rollup asking with no off-screen ask (proposals only, or the ask
 * is in the chat he is focused on) → today's asking ears; else today's pill. The number is the
 * rollup's `asking + proposals`, the same as today's ear (it may count the focused chat's ask).
 */
export type FoldedLook<T> =
  | { kind: 'compact'; focus: { kind: 'permission' | 'question'; chat: T }; count: string }
  | { kind: 'ears' }
  | { kind: 'pill' };

export function foldedLook<T extends { ask: { kind: 'permission' | 'question' } | null }>(
  peekOpen: boolean,
  peekAsks: T[],
  rollup: Pick<Rollup, 'asking' | 'proposals'>,
): FoldedLook<T> {
  const focus = askFocus(peekAsks);
  const waits = rollup.asking + rollup.proposals;
  if (!peekOpen && focus) return { kind: 'compact', focus, count: waits >= 2 ? beadCount(waits) : '?' };
  if (waits > 0) return { kind: 'ears' };
  return { kind: 'pill' };
}

/**
 * Does a peek of this reason tick (sound + trackpad tap)? Only one that dropped BY ITSELF: a
 * prompt, a finished hand-off, an inbox event. A hover is the owner's own doing and a progress
 * line is the Assistant thinking out loud: both stay silent.
 */
export function peekIsLoud(reason: 'hover' | 'ask' | 'finished' | 'event' | 'progress' | null): boolean {
  return reason === 'ask' || reason === 'finished' || reason === 'event';
}

/** The card's time: "şimdi" under a minute, then minutes, then hours (`t` gives the words). */
export function relTime(since: number | undefined, now: number, t: (key: string) => string): string | null {
  if (!since || !Number.isFinite(since)) return null;
  const s = Math.max(0, now - since) / 1000;
  if (s < 60) return t('notch.card.now');
  const m = Math.floor(s / 60);
  if (m < 60) return t('notch.card.min').replace('{n}', String(m));
  return t('notch.card.hour').replace('{n}', String(Math.floor(m / 60)));
}

/** A count in a 16px bead: "9+" past nine, so the bead never outgrows its ear. */
export function beadCount(n: number): string {
  return n > 9 ? '9+' : String(n);
}

/** The same counts in words, for the aria-label and the tooltip: "1 working, 4 idle, 5 stale". */
export function pillLabel(r: Rollup): string {
  const parts: string[] = [];
  const working = r.working + r.starting;
  if (r.asking > 0) parts.push(`${r.asking} asking`);
  if (working > 0) parts.push(`${working} working`);
  if (r.idle > 0) parts.push(`${r.idle} idle`);
  if (r.stale > 0) parts.push(`${r.stale} stale`);
  if (r.proposals > 0) parts.push(`${r.proposals} waiting for your approval`);
  return parts.length ? parts.join(', ') : 'no chats';
}

/** One row of the open notch's glance (GET /api/assistant/glance). */
export interface GlanceChat {
  sessionId: string;
  vault: string;
  activity: 'asking' | 'working' | 'starting' | 'stale';
  title: string;
  ask: { id: string; kind: 'permission' | 'question'; tool: string; text: string } | null;
  /** The row is the Super Agent's (the server's `super: true`, routes/assistant.ts superGlanceRows):
   *  drawn with its glyph so the owner tells it from an ordinary chat at a glance. */
  super?: true;
  /** A Super Agent's row at work: its children with a turn in flight. */
  jobs?: number;
  /** The Super itself has a turn in flight too (it may sit idle while its children run). */
  selfBusy?: true;
  /** When the row last moved (ms), for the card's "3 dk"; absent from an older server. */
  since?: number;
  /** WHO asks (server `notch-asker.ts`): set on every row with an `ask`; an older server's row
   *  or a bad one reads as a plain chat. */
  asker?: Asker;
}

/** Who asks, as the notch's question card draws it (face + short name). */
export interface Asker {
  kind: 'super' | 'member' | 'chat';
  name: string;
  slug?: string;
  hasPhoto?: boolean;
  logo?: boolean;
  logoStamp?: number;
}

const ASKER_KINDS = new Set(['super', 'member', 'chat']);
/** The plain chat: what an unresolved or older-server asker draws as. */
export const CHAT_ASKER: Asker = { kind: 'chat', name: 'Claude' };

/**
 * The row's asker, validated (C1 c): a kind outside the set, a non-string name or a member
 * without a safe slug reads as a plain chat; a bad `logoStamp` drops only the stamp.
 */
export function readAsker(raw: unknown): Asker {
  if (!raw || typeof raw !== 'object') return CHAT_ASKER;
  const o = raw as Record<string, unknown>;
  if (!ASKER_KINDS.has(String(o.kind)) || typeof o.name !== 'string') return CHAT_ASKER;
  const name = unwrapUntrusted(o.name);
  const kind = o.kind as Asker['kind'];
  if (kind === 'member') {
    if (typeof o.slug !== 'string' || !SLUG_RE.test(o.slug)) return CHAT_ASKER;
    return { kind, name: name || o.slug, slug: o.slug, hasPhoto: o.hasPhoto === true };
  }
  const stamp = typeof o.logoStamp === 'number' && Number.isFinite(o.logoStamp) && o.logoStamp > 0 ? Math.round(o.logoStamp) : undefined;
  return {
    kind,
    name: name || (kind === 'super' ? 'Super' : 'Claude'),
    logo: o.logo === true,
    ...(stamp !== undefined ? { logoStamp: stamp } : {}),
  };
}

const GLANCE_ACTIVITIES = new Set(['asking', 'working', 'starting', 'stale']);

/**
 * The route wraps every project string in `<untrusted-project-output …>` for the assistant's
 * sake; the notch only DRAWS it (as text, never as markup), so the wrapper comes off here, and
 * the `<` the wrapper turned into `‹` reads as `<` again.
 */
export function unwrapUntrusted(s: unknown): string {
  if (typeof s !== 'string') return '';
  const m = /^<untrusted-project-output[^>]*>([\s\S]*)<\/untrusted-project-output>$/.exec(s);
  return (m ? m[1].replace(/‹/g, '<') : s).trim();
}

/** The glance body through a forward-compatible cast: a junk row is dropped, never drawn. */
export function readGlance(raw: unknown): GlanceChat[] {
  const rows = raw && typeof raw === 'object' && Array.isArray((raw as { chats?: unknown }).chats)
    ? (raw as { chats: unknown[] }).chats : [];
  const out: GlanceChat[] = [];
  for (const r of rows) {
    if (!r || typeof r !== 'object') continue;
    const o = r as Record<string, unknown>;
    if (typeof o.sessionId !== 'string' || typeof o.vault !== 'string' || !GLANCE_ACTIVITIES.has(String(o.activity))) continue;
    const a = o.ask && typeof o.ask === 'object' ? o.ask as Record<string, unknown> : null;
    const since = typeof o.since === 'string' ? Date.parse(o.since) : typeof o.since === 'number' ? o.since : NaN;
    const hasAsk = !!(a && typeof a.id === 'string');
    out.push({
      sessionId: o.sessionId,
      vault: o.vault,
      activity: o.activity as GlanceChat['activity'],
      title: unwrapUntrusted(o.title),
      ask: a && typeof a.id === 'string'
        ? { id: a.id, kind: a.kind === 'permission' ? 'permission' : 'question', tool: typeof a.tool === 'string' ? a.tool : '', text: unwrapUntrusted(a.text) }
        : null,
      ...(o.super === true ? { super: true as const } : {}),
      ...(typeof o.jobs === 'number' && Number.isFinite(o.jobs) && o.jobs > 0 ? { jobs: Math.floor(o.jobs) } : {}),
      ...(o.selfBusy === true ? { selfBusy: true as const } : {}),
      ...(Number.isFinite(since) && since > 0 ? { since } : {}),
      ...(hasAsk ? { asker: readAsker(o.asker) } : {}),
    });
  }
  return out;
}

/**
 * The notch's mood — one word the whole island wears (its tint, the pill's words):
 * `asking` when anything waits on the owner (a chat's prompt or a proposal), `working` while
 * a turn is in flight, `done` for a moment after the last turn ends, else `idle`.
 */
export type NotchMood = 'asking' | 'working' | 'done' | 'idle';
export function notchMood(r: Rollup, justFinished: boolean): NotchMood {
  if (r.asking > 0 || r.proposals > 0) return 'asking';
  if (r.working + r.starting > 0) return 'working';
  return justFinished ? 'done' : 'idle';
}

/** What a glance row says it is doing, in the owner's words. */
export function glanceStatus(c: GlanceChat): string {
  if (c.ask) return c.ask.kind === 'permission' ? 'needs permission' : 'has a question';
  if (c.activity === 'asking') return 'needs you';
  if (c.jobs) {
    const jobs = `${c.jobs} job${c.jobs === 1 ? '' : 's'}`;
    return c.selfBusy ? `working + ${jobs}` : `${jobs} running`;
  }
  if (c.activity === 'stale') return 'quiet for a while';
  if (c.activity === 'starting') return 'starting';
  return 'working';
}

/** One thing the Assistant handed to a project (GET /api/assistant/glance → `delegations`). */
export interface Handoff {
  sessionId: string;
  vault: string;
  activity: 'starting' | 'working' | 'stale' | 'asking' | 'idle' | 'gone';
  startedAt: number;
  /** Set once the project's chat closed; the notch keeps it for an hour. */
  endedAt: number | null;
  brief: string;
  lastText: string;
  ask: GlanceChat['ask'];
}

const HANDOFF_ACTIVITIES = new Set(['starting', 'working', 'stale', 'asking', 'idle', 'gone']);

export function readHandoffs(raw: unknown): Handoff[] {
  const rows = raw && typeof raw === 'object' && Array.isArray((raw as { delegations?: unknown }).delegations)
    ? (raw as { delegations: unknown[] }).delegations : [];
  const out: Handoff[] = [];
  for (const r of rows) {
    if (!r || typeof r !== 'object') continue;
    const o = r as Record<string, unknown>;
    if (typeof o.sessionId !== 'string' || typeof o.vault !== 'string' || !HANDOFF_ACTIVITIES.has(String(o.activity))) continue;
    const a = o.ask && typeof o.ask === 'object' ? o.ask as Record<string, unknown> : null;
    out.push({
      sessionId: o.sessionId,
      vault: o.vault,
      activity: o.activity as Handoff['activity'],
      startedAt: typeof o.startedAt === 'number' ? o.startedAt : 0,
      endedAt: typeof o.endedAt === 'number' ? o.endedAt : null,
      brief: unwrapUntrusted(o.brief),
      lastText: unwrapUntrusted(o.lastText),
      ask: a && typeof a.id === 'string'
        ? { id: a.id, kind: a.kind === 'permission' ? 'permission' : 'question', tool: typeof a.tool === 'string' ? a.tool : '', text: unwrapUntrusted(a.text) }
        : null,
    });
  }
  return out;
}

/** A hand-off in the owner's words: is it still going, waiting, or done? */
export type HandoffPhase = 'running' | 'waiting' | 'done' | 'closed';
export function handoffPhase(h: Pick<Handoff, 'activity'>): HandoffPhase {
  if (h.activity === 'asking') return 'waiting';
  if (h.activity === 'idle') return 'done';
  if (h.activity === 'gone') return 'closed';
  return 'running';
}

/** "12s", "4m", "2h", "3d" — how long ago, short enough for a notch row. */
export function ago(ms: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.round(s / 60)}m`;
  if (s < 86400) return `${Math.round(s / 3600)}h`;
  return `${Math.round(s / 86400)}d`;
}

/**
 * What the collapsed pill says, most urgent first. The pill is a ticker, not a nameplate:
 * it shows the assistant's name only when nothing else is worth saying.
 */
export function pillHeadline(input: {
  name: string;
  asker: string | null;
  proposals: number;
  finished: string | null;
  handoffs: Handoff[];
  /** What the Assistant itself is doing on the owner's request (`assistantActivityLine`). */
  self?: string | null;
  /** Running automations, newest first. */
  running?: RunningAutomation[];
  /** The glance rows: a project's Super Agent at work is said by name. */
  chats?: Pick<GlanceChat, 'vault' | 'super' | 'ask'>[];
}): string {
  if (input.asker) return `${input.asker} needs you`;
  if (input.proposals > 0) return input.proposals === 1 ? 'Waiting for your yes' : `${input.proposals} waiting for your yes`;
  // The owner just asked for this: what the Assistant is doing comes before anyone else's news.
  if (input.self) return input.self;
  if (input.finished) return `${input.finished} finished`;
  const running = input.handoffs.filter((h) => handoffPhase(h) === 'running');
  if (running.length === 1) return `${running[0].vault} is on it`;
  if (running.length > 1) return `${running.length} projects on it`;
  const supers = (input.chats ?? []).filter((c) => c.super && !c.ask);
  if (supers.length === 1) return `${supers[0].vault} Super is on it`;
  if (supers.length > 1) return `${supers.length} Super Agents on it`;
  const automations = input.running ?? [];
  if (automations.length === 1) return `${automations[0].title || automations[0].slug} is working`;
  if (automations.length > 1) return `${automations.length} teammates working`;
  // A bare count is the right ear's job (the green bubble); the left ear says who or what.
  return input.name;
}

// ─── The inbox (GET /api/assistant/inbox) ─────────────────────────────────────────────

/** A chat that finished a turn while its project was not on screen. */
export interface FinishedNotice {
  id: string;
  kind: 'finished';
  at: number;
  sessionId: string;
  vault: string;
  mode: string;
  title: string;
  lastText: string;
}

/** An account hit its limit; `toAccount` took over when a chat moved. */
export interface AccountNotice {
  id: string;
  kind: 'account';
  at: number;
  account: string;
  toAccount: string | null;
  window: 'session' | 'weekly' | 'unknown' | null;
  until: number | null;
  exhausted: boolean;
  vault: string | null;
  sessionId: string | null;
}

/** A dreamcontext App's notification: one row per app (src/lib/assistant/notch-inbox.ts). */
export interface AppNotice {
  id: string;
  kind: 'app';
  at: number;
  vault: string;
  slug: string;
  name: string;
  body: string;
}

export type InboxNotice = FinishedNotice | AccountNotice | AppNotice;

/** The app's raster icon (never SVG: on this origin it would run script). */
export function appIconUrl(vault: string, slug: string): string {
  return `/api/apps/${encodeURIComponent(slug)}/icon?vault=${encodeURIComponent(vault)}`;
}

/** Bring the app's window forward (or open it): the same Launch the Apps card uses. */
export async function openAppWindow(vault: string, slug: string): Promise<boolean> {
  try {
    const r = await fetch(`/api/apps/${encodeURIComponent(slug)}/launch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-dreamcontext-vault': vault },
      body: JSON.stringify({ owner: true }),
    });
    return r.ok;
  } catch {
    return false;
  }
}

/** One unread thing an automation said: a post, a failed run's reason, a question for the owner. */
export interface AutomationPost {
  key: string;
  vault: string;
  slug: string;
  title: string;
  hasPhoto: boolean;
  runId: string;
  at: string;
  status: string;
  textFrom: string;
  text: string;
  needsYou: boolean;
  /** The run answers a message the owner wrote to it: a retry would not re-send his message. */
  asked: boolean;
  newestId: string;
}

export interface RunningAutomation {
  vault: string;
  slug: string;
  title: string;
  hasPhoto: boolean;
  since: number;
  runId: string | null;
  /** A job the Super Agent gave it: no "started" peek. */
  superJob?: true;
}

/** A task job's row waiting on the owner (M1), across projects: it opens its task. A stuck brain
 *  sync (`kind: 'brain-sync-paused'`, `task: ''`) opens its project instead. */
export interface OwnerTaskRow {
  key: string;
  vault: string;
  task: string;
  agent: string | null;
  kind: string;
  title: string;
  detail: string;
  at: string;
}

export interface Inbox {
  /** The project the owner is looking at (presence), or null: he is in another app. */
  lookingAt: string | null;
  /** The chat he is focused on in it, or null (the chat surface is closed, or none). */
  lookingAtSession: string | null;
  notices: InboxNotice[];
  posts: AutomationPost[];
  running: RunningAutomation[];
  /** Task jobs waiting on the owner (AI Team v2 C2). */
  tasks: OwnerTaskRow[];
  muted: Array<{ vault: string; slug: string }>;
}

export const EMPTY_INBOX: Inbox = { lookingAt: null, lookingAtSession: null, notices: [], posts: [], running: [], tasks: [], muted: [] };

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,99}$/;
/** A task slug (longer than an agent's; lib/task-slug.ts). */
const TASK_RE = /^[a-z0-9][a-z0-9-]{0,249}$/;

/** The route's body through a forward-compatible cast: a junk row is dropped, never drawn. */
export function readInbox(raw: unknown): Inbox {
  const o = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const arr = (k: string) => (Array.isArray(o[k]) ? o[k] as unknown[] : []);
  const rec = (v: unknown) => (v && typeof v === 'object' ? v as Record<string, unknown> : null);
  const notices: InboxNotice[] = [];
  for (const r of arr('events')) {
    const e = rec(r);
    if (!e || typeof e.id !== 'string' || num(e.at) === null) continue;
    if (e.kind === 'finished' && typeof e.sessionId === 'string' && typeof e.vault === 'string') {
      notices.push({
        id: e.id, kind: 'finished', at: num(e.at)!, sessionId: e.sessionId, vault: e.vault, mode: str(e.mode),
        title: unwrapUntrusted(e.title), lastText: unwrapUntrusted(e.lastText),
      });
    } else if (e.kind === 'app' && typeof e.vault === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(str(e.slug))) {
      notices.push({ id: e.id, kind: 'app', at: num(e.at)!, vault: e.vault, slug: str(e.slug), name: unwrapUntrusted(e.name) || str(e.slug), body: unwrapUntrusted(e.body) });
    } else if (e.kind === 'account' && typeof e.account === 'string') {
      const w = e.window === 'session' || e.window === 'weekly' || e.window === 'unknown' ? e.window : null;
      notices.push({
        id: e.id, kind: 'account', at: num(e.at)!, account: e.account, toAccount: typeof e.toAccount === 'string' ? e.toAccount : null,
        window: w, until: num(e.until), exhausted: e.exhausted === true,
        vault: typeof e.vault === 'string' ? e.vault : null, sessionId: typeof e.sessionId === 'string' ? e.sessionId : null,
      });
    }
  }
  const posts: AutomationPost[] = [];
  for (const r of arr('posts')) {
    const p = rec(r);
    if (!p || typeof p.key !== 'string' || typeof p.vault !== 'string' || !SLUG_RE.test(str(p.slug)) || typeof p.newestId !== 'string') continue;
    posts.push({
      key: p.key, vault: p.vault, slug: str(p.slug), title: unwrapUntrusted(p.title) || str(p.slug), hasPhoto: p.hasPhoto === true,
      runId: str(p.runId), at: str(p.at), status: str(p.status), textFrom: str(p.textFrom), text: unwrapUntrusted(p.text),
      needsYou: p.needsYou === true, asked: p.asked === true, newestId: p.newestId,
    });
  }
  const running: RunningAutomation[] = [];
  for (const r of arr('running')) {
    const a = rec(r);
    if (!a || typeof a.vault !== 'string' || !SLUG_RE.test(str(a.slug)) || num(a.since) === null) continue;
    running.push({
      vault: a.vault, slug: str(a.slug), title: unwrapUntrusted(a.title) || str(a.slug), hasPhoto: a.hasPhoto === true,
      since: num(a.since)!, runId: typeof a.runId === 'string' ? a.runId : null,
      ...(a.superJob === true ? { superJob: true as const } : {}),
    });
  }
  const tasks: OwnerTaskRow[] = [];
  for (const r of arr('tasks')) {
    const x = rec(r);
    // A stuck brain sync row (kind `brain-sync-paused`) names no task: it opens its project.
    const syncRow = x?.kind === 'brain-sync-paused';
    if (!x || typeof x.key !== 'string' || typeof x.vault !== 'string' || (!syncRow && !TASK_RE.test(str(x.task)))) continue;
    tasks.push({
      key: x.key, vault: x.vault, task: syncRow ? '' : str(x.task), agent: typeof x.agent === 'string' ? x.agent : null, kind: str(x.kind),
      title: unwrapUntrusted(x.title) || str(x.task), detail: unwrapUntrusted(x.detail), at: str(x.at),
    });
  }
  const muted = arr('muted').map(rec).filter((m): m is Record<string, unknown> => !!m && typeof m.vault === 'string' && SLUG_RE.test(str(m.slug)))
    .map((m) => ({ vault: m.vault as string, slug: str(m.slug) }));
  const lookingAt = typeof o.lookingAt === 'string' ? o.lookingAt : null;
  const lookingAtSession = lookingAt && typeof o.lookingAtSession === 'string' ? o.lookingAtSession : null;
  return { lookingAt, lookingAtSession, notices, posts, running, tasks, muted };
}

/** How long an unread finished chat keeps its name on the collapsed pill ("acme finished"). */
export const FINISHED_PILL_MS = 10 * 60_000;

/**
 * The project of the newest finished chat the owner has not acted on yet, if it is recent. The
 * peek folds after a while; the pill keeps saying it, so a finish missed at a glance is not lost.
 */
export function recentFinishedVault(notices: InboxNotice[], now = Date.now()): string | null {
  for (const n of notices) {
    if (n.kind === 'finished' && now - n.at <= FINISHED_PILL_MS) return n.vault;
  }
  return null;
}

/**
 * How long each kind of peek stays down by itself, then folds (never while the pointer rests
 * on it; it folds on leave). Owner, 2026-10-17: a prompt's peek used to stay until answered or
 * waved away. Folding loses nothing: a prompt still turns the pill to "asking" and stays on top
 * of "Now", a finish keeps its name on the pill (`FINISHED_PILL_MS`) and its inbox row.
 *
 * Owner, 2026-10-18: while he is IN the app (any project window in front) a prompt or a finish
 * from a chat he is not focused on is on his screen already, beside him: it gets `inApp`, a
 * glance, instead of its full time. The chat he is focused on drops no peek at all.
 */
export const PEEK_TTL_MS = {
  /** A prompt or a finish while the owner is in the app, in a chat he is not focused on. */
  inApp: 5_000,
  /** A permission blocks a running turn: the longest look. */
  permission: 60_000,
  question: 45_000,
  /** A hand-off the Assistant ran just ended (its reply is the peek). */
  handoff: 7_000,
  /** A chat finished off screen (owner, 2026-10-04: 6.5 s was too short to catch). */
  finished: 20_000,
  post: 20_000,
  /** An account hit its limit / a chat moved accounts: one line, nothing to press. */
  account: 12_000,
  /** "<automation> started" is news, not something to act on. */
  started: 4_500,
} as const;

/**
 * The TTL of a peek that folds by itself; null for one with no clock (hover, summary, progress).
 * `inApp`: the owner is in the app, so a prompt or a chat's finish is a glance (`PEEK_TTL_MS.inApp`).
 */
export function peekTtlMs(item: { kind: string; notice?: { kind: string } }, inApp = false): number | null {
  switch (item.kind) {
    case 'permission': return inApp ? PEEK_TTL_MS.inApp : PEEK_TTL_MS.permission;
    case 'question': return inApp ? PEEK_TTL_MS.inApp : PEEK_TTL_MS.question;
    case 'finished': return PEEK_TTL_MS.handoff;
    case 'notice':
      if (item.notice?.kind === 'account') return PEEK_TTL_MS.account;
      return inApp ? PEEK_TTL_MS.inApp : PEEK_TTL_MS.finished;
    case 'post': return PEEK_TTL_MS.post;
    case 'started': return PEEK_TTL_MS.started;
    default: return null;
  }
}

/**
 * The prompts worth a peek: every one but the prompt in the chat the owner is FOCUSED on, which
 * is on his screen already. Owner, 2026-10-17 hid every prompt in the project in front ("aynı
 * penceredeyken de bildirim düşüyor"); 2026-10-18 narrowed it to the focused chat: "sadece ben
 * dreamcontext'teysem ve [o session]'da soru soruluyorsa gösterme". A prompt in another chat of
 * the same project still peeks, briefly (`PEEK_TTL_MS.inApp`). `lookingAtSession` is the
 * presence report (`GET /api/assistant/inbox`).
 */
export function offScreenAsks<T extends { sessionId: string; ask: unknown }>(chats: T[], lookingAtSession: string | null): T[] {
  return chats.filter((c) => !!c.ask && c.sessionId !== lookingAtSession);
}

/**
 * The owner's spoken (or typed) answer to a waiting permission: the notch's Y / N in words. Only
 * the WHOLE message, and only words that cannot be a reply to the Assistant itself: "yes",
 * "evet", "tamam" stay the Assistant's, because a project asking for permission elsewhere must
 * not swallow a "yes" meant for the conversation. "elov" is how the dictation wrote "allow" for
 * the owner (2026-10-22). Null = not an answer, the message goes to the Assistant as before.
 */
const ALLOW_WORDS = new Set(['allow', 'allow it', 'approve', 'approve it', 'elov', 'izin ver', 'izin veriyorum', 'onayla', 'onaylıyorum', 'onayliyorum']);
const DENY_WORDS = new Set(['deny', 'deny it', 'reject', 'reject it', 'reddet', 'izin verme', 'onaylama']);
export function permissionWord(text: string): 'allow' | 'deny' | null {
  const said = text.replace(/İ/g, 'i').toLowerCase().replace(/[.,!?;:"'“”‘’…]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (ALLOW_WORDS.has(said)) return 'allow';
  if (DENY_WORDS.has(said)) return 'deny';
  return null;
}

/**
 * The key a notice is announced under. A chat's finish keeps one id for its whole life
 * (`fin:<session>`: the server replaces it each turn), so a key of the id alone announced only
 * its FIRST finish and listed every later one silently (owner, 2026-10-18: "hiçbir yerde
 * gözükmüyor"). Each turn's finish is its own news: its time is in the key.
 */
export function noticeKey(n: Pick<InboxNotice, 'id' | 'kind' | 'at'>): string {
  return n.kind === 'finished' ? `${n.id}@${n.at}` : n.id;
}

/** An announcement that waits for the peek to be free holds this many; the oldest drop first. */
export const PEEK_QUEUE_CAP = 3;

/**
 * Add new arrivals to the announcement queue: deduped by id, newest kept when over the cap.
 * Arrivals that land while the peek is busy (a waiting prompt, a progress line, the notch open,
 * another announcement) wait here instead of being listed silently.
 */
export function enqueuePeeks<T extends { id: string }>(queue: T[], fresh: T[], cap = PEEK_QUEUE_CAP): T[] {
  const ids = new Set(queue.map((q) => q.id));
  const next = [...queue, ...fresh.filter((f) => !ids.has(f.id))];
  return next.length > cap ? next.slice(next.length - cap) : next;
}

/** A running automation's identity across polls: a new `since` is a new turn. */
export const runKey = (r: Pick<RunningAutomation, 'vault' | 'slug' | 'since'>) => `${r.vault}::${r.slug}::${r.since}`;

/** "12:40" — a clock time in the owner's locale. */
export function clock(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** An account notice in one line: who hit what, and who took over. */
export function accountLine(n: AccountNotice): string {
  const cap = n.window === 'weekly' ? 'weekly limit' : n.window === 'session' ? '5-hour limit' : 'limit';
  const back = n.until ? ` · back at ${clock(n.until)}` : '';
  if (n.toAccount) return `${n.account} hit its ${cap} → switched to ${n.toAccount}${back}`;
  if (n.exhausted) return `Every account is at its limit${back}`;
  return `${n.account} hit its ${cap}${back}`;
}

/** The photo URL of an automation (the project's own route; a 404 draws the initial). */
export function automationPhotoUrl(vault: string, slug: string): string {
  return `/api/automations/${encodeURIComponent(slug)}/photo?vault=${encodeURIComponent(vault)}`;
}

// ─── What the Assistant is doing (the collapsed pill while it works) ──────────────────

/** The bits of a transcript item `assistantActivityLine` reads. */
export type ActivityItem =
  | { kind: 'tool'; name: string; input: unknown; status: string }
  | { kind: 'text'; text: string }
  | { kind: 'thinking' }
  | { kind: 'user' }
  | { kind: string };

const VERB_LINE: Array<[RegExp, (m: RegExpExecArray) => string]> = [
  [/dreamcontext\s+assistant\s+chat\s+(?:'([^']+)'|"([^"]+)"|(\S+))/, (m) => `Asking ${m[1] ?? m[2] ?? m[3]}…`],
  [/dreamcontext\s+assistant\s+(?:send|answer)\b/, () => 'Writing to a project…'],
  [/dreamcontext\s+assistant\s+watch\b/, () => 'Waiting for an answer…'],
  [/dreamcontext\s+assistant\s+broadcast\b/, () => 'Writing to every project…'],
  [/dreamcontext\s+assistant\s+look\b/, () => 'Looking at your screen…'],
  [/dreamcontext\s+assistant\s+(?:open|focus|tile)\b/, () => 'Arranging windows…'],
  [/dreamcontext\s+assistant\s+(?:sessions|projects)\b/, () => 'Checking your projects…'],
  [/dreamcontext\s+(?:memory\s+)?recall\b/, () => 'Remembering…'],
];

/** The first sentence of a line, clipped for a pill. */
function firstSentence(t: string, max = 48): string {
  const flat = t.replace(/\s+/g, ' ').trim();
  const m = /^(.+?[.!?…])(\s|$)/.exec(flat);
  const s = m ? m[1] : flat;
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

/**
 * One line for the pill while the Assistant works on the owner's request: its newest progress
 * sentence, else what its running tool is doing in the owner's words, else "Thinking…". Only
 * this turn counts (items after the last `user`).
 */
export function assistantActivityLine(items: ActivityItem[], progress: string | null): string {
  let from = 0;
  for (let i = items.length - 1; i >= 0; i--) { if (items[i].kind === 'user') { from = i + 1; break; } }
  const turn = items.slice(from);
  for (let i = turn.length - 1; i >= 0; i--) {
    const it = turn[i];
    if (it.kind === 'tool' && 'status' in it && it.status === 'running') {
      const input = (it as { input: unknown }).input;
      const cmd = input && typeof input === 'object' && typeof (input as { command?: unknown }).command === 'string'
        ? (input as { command: string }).command : '';
      for (const [re, line] of VERB_LINE) {
        const m = re.exec(cmd);
        if (m) return line(m);
      }
      break;
    }
    if (it.kind === 'text') break;
  }
  if (progress && progress.trim()) return firstSentence(progress);
  return 'Thinking…';
}

/**
 * After this long without a turn, the Assistant's next conversation starts FRESH (owner,
 * 2026-10-14). One conversation resumed forever grew every turn's context to a median 61k and
 * a p90 145k tokens, and a turn after a long gap paid all of it uncached. What the Assistant
 * must remember lives in its brain, not in the transcript; the old conversation stays in the
 * Conversations menu and can be picked back up.
 */
export const FRESH_AFTER_IDLE_MS = 2 * 60 * 60 * 1000;

/** Has the conversation been idle long enough to start a new one? Unknown activity: no. */
export function startsFresh(lastActiveAt: number | null | undefined, now: number): boolean {
  return typeof lastActiveAt === 'number' && Number.isFinite(lastActiveAt) && now - lastActiveAt >= FRESH_AFTER_IDLE_MS;
}

/**
 * The notch polls the glance every 3 s and the inbox every 4 s. Each answer used to land in
 * state as fresh objects, so every tick re-rendered the notch even when nothing had changed.
 * The gate remembers each poll's RAW answer text: an identical answer is skipped before it is
 * parsed into state. `forget` makes the next answer land whatever it is (a local edit — a row
 * the owner just answered — must be put right by the server's next word, as before).
 */
export interface RawGate {
  /** True when `text` differs from the last answer recorded under `key` (and records it). */
  changed(key: string, text: string): boolean;
  forget(key: string): void;
}

export function createRawGate(): RawGate {
  const last = new Map<string, string>();
  return {
    changed(key, text) {
      if (last.get(key) === text) return false;
      last.set(key, text);
      return true;
    },
    forget(key) { last.delete(key); },
  };
}
