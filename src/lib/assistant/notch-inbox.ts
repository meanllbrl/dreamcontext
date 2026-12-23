import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { listClaudeAccounts } from '../claude-accounts.js';
import { readAccountRejections } from '../claude-limit-rejections.js';
import { getChat, onChatChange, type ChatChange, type ChatEntry } from './chat-registry.js';
import { isDelegatedSession } from './delegations.js';
import { isSuperChild, superOfSession } from '../super/store.js';
import { isHandedOverSuperSession, isMainWork, memberTurnOrigin, setOwnerWatchProbe, superTurnVerdict, takeSuperEscalation } from '../super/inbox.js';
import { memberOfSuperId } from '../super/store.js';
import { getAgent } from '../agents/store.js';
import { agentDisplayName } from '../agent-identity.js';
import { NOTIFY_SOUND_OK } from '../automations/notifier.js';
import { buildAppLink } from '../app-link.js';
import { accountSwitchBanner, notchShowsNews } from '../notch-importance.js';

/**
 * The notch's INBOX: the things that happened while the owner was looking somewhere else.
 *
 * Owner, 2026-10-04: the notch is where every chat, automation and account event reaches him,
 * and a click lands in the window it is about. Three kinds live in this server's memory:
 *
 *   finished — a chat finished a turn while the owner was NOT focused on that very chat
 *   account  — an account hit its limit, and (when a chat moved) which account took over
 *   presence — which project, and which chat in it, the owner is looking at right now
 *
 * Automation posts and running automations are NOT here: they live on disk per project and
 * are joined at read time (`src/server/assistant-inbox.ts`). The mute list for them is here,
 * because it is machine-local owner state like the rest.
 *
 * "NOT ON SCREEN" is the presence report: every project window says which project it shows
 * while it has focus (`POST /api/assistant/presence`), and which chat has the focus when the chat
 * surface is open, and withdraws it on blur. A report goes stale after PRESENCE_TTL_MS so a
 * window that died while focused cannot hide finishes forever.
 *
 * Owner, 2026-10-18: only the chat he is FOCUSED on is on his screen. A finish there is not news
 * and focusing a chat clears its finish. Every other chat, even one in the project in front, is
 * news: the notch shows it briefly (it knows he is in the app from `lookingAt`). Looking at a
 * project still clears its finishes, but only those older than SEEN_GRACE_MS, so a finish in
 * the project in front lives long enough for that brief peek.
 *
 * EVERY KEY HAS A DEATH (`pattern-every-store-key-needs-a-death`): events are capped at
 * EVENTS_CAP and die after EVENT_TTL_MS; a pending finish timer dies with its session's next
 * change. Delegated sessions are skipped: their turn ends already reach the owner as hand-offs.
 */

/** A turn that ends must stay ended this long before it is a finish (a background agent's
 *  hand-back can restart a turn seconds after its `result`). */
export const FINISH_DEBOUNCE_MS = 2_500;
/** A presence report older than this is not believed. Windows re-report every 20 s. */
export const PRESENCE_TTL_MS = 60_000;
/** Looking at a project clears its finishes only once they are this old: a newer one has not
 *  had its peek yet (the notch polls every 4 s and may be speaking another one first). */
export const SEEN_GRACE_MS = 30_000;
export const EVENTS_CAP = 40;
export const EVENT_TTL_MS = 12 * 60 * 60_000;
/** A limit and a switch for the same account this close together are one event. */
const MERGE_WINDOW_MS = 2 * 60_000;
/** Rejections recorded before this server started are not news to announce. */
const BOOT_AT = Date.now();

export interface FinishedEvent {
  id: string;
  kind: 'finished';
  at: number;
  sessionId: string;
  vault: string;
  mode: string;
  /** PROJECT text (the chat's first message): callers wrap it before it leaves the server. */
  title: string;
  /** PROJECT text (the turn's last reply). */
  lastText: string;
  /** A member Super's reply (plan r4 D6): the member's name, which titles the row and banner. */
  member?: string;
}

export interface AccountEvent {
  id: string;
  kind: 'account';
  at: number;
  /** The account that hit its limit or was left. */
  accountId: string;
  /** The account that took over, when a chat moved. */
  toAccountId: string | null;
  /** Which cap refused, when known. */
  window: 'session' | 'weekly' | 'unknown' | null;
  /** When the refused account comes back, epoch ms, when known. */
  until: number | null;
  /** No account had room left. */
  exhausted: boolean;
  /** The chat that moved, when one did. */
  vault: string | null;
  sessionId: string | null;
}

/** A dreamcontext App's notification (`dc.notify`, a schedule's failure). ONE row per app: the
 *  id is fixed (`app:<vault>:<slug>`), a new one replaces it, so an app can never crowd the
 *  finishes out of the capped list. `name`/`body` are PROJECT text: wrapped before they leave. */
export interface AppEvent {
  id: string;
  kind: 'app';
  at: number;
  vault: string;
  slug: string;
  name: string;
  body: string;
}

export type NotchEvent = FinishedEvent | AccountEvent | AppEvent;

/** An account event as the notch draws it: ids resolved to the names the owner knows. */
export type AccountEventView = AccountEvent & { account: string; toAccount: string | null };

// ─── Presence ───────────────────────────────────────────────────────────────────────

interface Presence { label: string; vault: string | null; sessionId: string | null; at: number }
let presence: Presence | null = null;
/** When he last turned to a chat or a project (a change of the report, never its 20 s repeat). */
const turnedTo = new Map<string, number>();
const TURNED_CAP = 500;

function noteTurnedTo(key: string, now: number): void {
  turnedTo.delete(key);
  turnedTo.set(key, now);
  while (turnedTo.size > TURNED_CAP) turnedTo.delete(turnedTo.keys().next().value as string);
}

/** When a key or the mouse was last touched (`handsfree/mac/at-mac.ts`); set by what holds notices. */
let lastInput: (() => Promise<number | null>) | null = null;
export function setLastInputProbe(fn: (() => Promise<number | null>) | null): void { lastInput = fn; }

/** The window left what it showed: he had looked at it up to his last touch. A screen that locked by
 *  itself carries an older touch, so what arrived after he walked off stays unseen. */
function noteLeft(p: Presence, vault: string | null, sessionId: string | null, now: number): void {
  if (!lastInput || now - p.at > PRESENCE_TTL_MS) return;
  const keys = [
    ...(p.vault && p.vault !== vault ? [`v:${p.vault}`] : []),
    ...(p.sessionId && p.sessionId !== sessionId ? [`s:${p.sessionId}`] : []),
  ];
  if (!keys.length) return;
  void lastInput().then((at) => {
    if (at === null) return;
    const seen = Math.min(at, now);
    for (const k of keys) if (seen > (turnedTo.get(k) ?? 0)) noteTurnedTo(k, seen);
  }).catch(() => { /* unknown: unseen */ });
}

/**
 * A window reports what it shows while focused (`vault`, and the chat that has the focus when
 * the chat surface is open), or that it lost focus (`null`).
 */
export function setPresence(label: string, vault: string | null, sessionId: string | null = null, now = Date.now()): void {
  if (vault === null) {
    // Only the window that holds the report may withdraw it: a blur in window A arriving after
    // window B gained focus must not erase B.
    if (presence && presence.label === label) { noteLeft(presence, null, null, now); presence = null; }
    return;
  }
  if (presence) noteLeft(presence, vault, sessionId, now);
  if (presence?.vault !== vault) noteTurnedTo(`v:${vault}`, now);
  if (sessionId && presence?.sessionId !== sessionId) noteTurnedTo(`s:${sessionId}`, now);
  presence = { label, vault, sessionId, at: now };
  if (sessionId) dropFinishedSession(sessionId);
  dropFinishedFor(vault, now - SEEN_GRACE_MS);
}

/** The project the owner is looking at right now, or null (another app, or nothing reported). */
export function lookingAt(now = Date.now()): string | null {
  if (!presence || now - presence.at > PRESENCE_TTL_MS) return null;
  return presence.vault;
}

/** The chat the owner is focused on right now, or null (none open, another app, stale). */
export function lookingAtSession(now = Date.now()): string | null {
  if (!presence || now - presence.at > PRESENCE_TTL_MS) return null;
  return presence.sessionId;
}
/**
 * Has he looked at this chat (with no session: at this project) since `since`? He turned to it
 * after that, or it is in front of him and a key or the mouse was touched after that. A window left
 * open on the chat while he walks away proves nothing. Read by what waits for the phone
 * (`handsfree/mac/push-notifier.ts`).
 */
export function lookedAtSince(where: { sessionId: string | null; vault: string }, since: number, lastInputAt: number | null, now = Date.now()): boolean {
  if ((turnedTo.get(where.sessionId ? `s:${where.sessionId}` : `v:${where.vault}`) ?? 0) > since) return true;
  const inFront = where.sessionId ? lookingAtSession(now) === where.sessionId : lookingAt(now) === where.vault;
  return inFront && lastInputAt !== null && lastInputAt > since;
}
// The Super inbox counts a member's reply he watched arrive as seen (plan r4 D7).
setOwnerWatchProbe(() => lookingAtSession());

// ─── Events ─────────────────────────────────────────────────────────────────────────

let events: NotchEvent[] = [];
const finishTimers = new Map<string, ReturnType<typeof setTimeout>>();
let unsubscribe: (() => void) | null = null;
const seenRejections = new Set<string>();

function prune(now = Date.now()): void {
  events = events.filter((e) => now - e.at <= EVENT_TTL_MS);
  if (events.length > EVENTS_CAP) events.length = EVENTS_CAP;
}

function push(e: NotchEvent): void {
  events = [e, ...events.filter((x) => x.id !== e.id)];
  prune(e.at);
}

/** Clear `vault`'s finishes recorded at or before `seenBefore` (all of them by default). */
function dropFinishedFor(vault: string, seenBefore = Infinity): void {
  events = events.filter((e) => !(e.kind === 'finished' && e.vault === vault && e.at <= seenBefore));
}

function dropFinishedSession(sessionId: string): void {
  events = events.filter((e) => !(e.kind === 'finished' && e.sessionId === sessionId));
}

function clearFinishTimer(sessionId: string): void {
  const t = finishTimers.get(sessionId);
  if (t) clearTimeout(t);
  finishTimers.delete(sessionId);
}

/**
 * Is this chat's finished turn the owner's news at all? THE one rule, read by the notch below and
 * by the phone's notifications (`handsfree/mac/push-notifier.ts` `turnIsNews`; owner 2026-12-11:
 * the phone gets only notch-level events). Never news: the Assistant's own runs, a hand-off it
 * ran (its end reaches him as the hand-off), and any Super's child (plan-r7 D16: a child's turn
 * ends reach its Super, never the owner), whichever id the registry carries for it.
 */
export function finishIsOwnerNews(e: Pick<ChatEntry, 'sessionId' | 'conversationId' | 'origin'>): boolean {
  if (e.origin === 'assistant' || isDelegatedSession(e.sessionId)) return false;
  if (isSuperChild(e.sessionId) || (!!e.conversationId && isSuperChild(e.conversationId))) return false;
  // A Super's turn rings only when it counts for him (notice.ts, plan okunmadi-sayisi C5/C6): an
  // answer to his message, an agenda line entering Done or Waiting. The verdict is the server's one.
  if (superTurnVerdict(e.sessionId) === false) return false;
  return true;
}

function onChange({ entry, from }: ChatChange): void {
  const id = entry.sessionId;
  if (entry.status === 'working' || entry.status === 'starting' || entry.status === 'asking') {
    // Someone is in it again (the owner typed, or it resumed): an older finish is old news.
    clearFinishTimer(id);
    // The Super Agent's reply stays news when the server opens its next turn at once (the
    // queue pump does): only the owner looking at it makes it old (`setPresence`), and its
    // next reply replaces it (one row per session).
    if (entry.status !== 'asking' && !isHandedOverSuperSession(id)) dropFinishedSession(id);
    return;
  }
  // A turn that escalated and then died must not swallow the next reply's ping.
  if (entry.status === 'gone') { clearFinishTimer(id); takeSuperEscalation(id); return; }
  // idle: a turn ended. Only a turn that was running is a finish (not a restored tab settling).
  if (entry.status !== 'idle' || from !== 'working') return;
  if (!finishIsOwnerNews(entry)) {
    // A silent Super turn that escalated a question: its escalation is spent with it.
    if (isHandedOverSuperSession(id)) takeSuperEscalation(id);
    return;
  }
  clearFinishTimer(id);
  if (isHandedOverSuperSession(id)) {
    // A member's Super finishing a turn of main Super's work (`main:*`, plan-r10 1) is not his news.
    if (isMainWork(memberTurnOrigin(id))) { takeSuperEscalation(id); return; }
    // A member's own reply to him (plan r4 D6): its own name, with sound, its stage on a click.
    if (entry.lastTurn?.interrupted) { takeSuperEscalation(id); return; }
    // Owner, 2026-10-21: the Super Agent's own reply is the ONE thing that reaches him, every
    // turn of it (the server-opened event turns too: the briefing makes them a sentence for
    // him), as a banner as well as a row. At once, not debounced: the queue pump may start its
    // next turn within the debounce and the reply would never be news. A turn that escalated a
    // question is not a second ping: the queue head raised the one alarm for it.
    if (takeSuperEscalation(id) || lookingAtSession() === id) return;
    const member = memberNameOf(id);
    if (member) { postMemberFinish(recordFinished(entry, Date.now(), member)); return; }
    postSuperFinish(recordFinished(entry));
    return;
  }
  const t = setTimeout(() => {
    finishTimers.delete(id);
    const now = getChat(id);
    if (!now || now.status !== 'idle' || !finishIsOwnerNews(now)) return;
    if (lookingAtSession() === id) return;
    recordFinished(now);
  }, FINISH_DEBOUNCE_MS);
  t.unref?.();
  finishTimers.set(id, t);
}

// ─── The Super Agent's banner ───────────────────────────────────────────────────────

/** Posts a routable macOS banner (and its Notifications-window row). Set by the server at
 *  boot (desktop only: `notifyViaBundle`); null = no banners, only the notch row. `notchShows`
 *  (`notch-importance.ts`): the notch draws it too, so an open notch holds the banner back. */
export type FinishBannerPoster = (title: string, body: string, link: string | null, sound?: string, notchShows?: boolean) => void;
let finishBanner: FinishBannerPoster | null = null;

export function setSuperFinishBanner(fn: FinishBannerPoster | null): void {
  finishBanner = fn;
}

/** A banner body macOS shows whole. */
const BANNER_BODY_CHARS = 180;

function bannerParts(ev: FinishedEvent): { link: string | null; body: string } {
  let link: string | null = null;
  // The click lands on that Super's stage (AgentSurface opens it, never a second tab).
  try { link = buildAppLink({ kind: 'session', vault: ev.vault, claudeId: ev.sessionId }); } catch { link = null; }
  const flat = ev.lastText.replace(/\s+/g, ' ').trim();
  const body = flat.length > BANNER_BODY_CHARS ? `${flat.slice(0, BANNER_BODY_CHARS - 1).trimEnd()}…` : flat;
  return { link, body };
}

function postSuperFinish(ev: FinishedEvent): void {
  if (!finishBanner) return;
  const { link, body } = bannerParts(ev);
  // The project's main agent IS the project (agent-identity.ts): its name, never "Super Agent".
  try { finishBanner(agentDisplayName({ target: 'super', projectName: ev.vault }), body || 'Replied.', link, undefined, notchShowsNews({ kind: 'super-reply' })); } catch { /* the notch row still stands */ }
}

/** A member Super's reply to him: titled with the member, with sound (plan r4 D6). */
function postMemberFinish(ev: FinishedEvent): void {
  if (!finishBanner) return;
  const { link, body } = bannerParts(ev);
  try { finishBanner(`${ev.member ?? 'Member'} · ${ev.vault}`, body || 'Replied.', link, NOTIFY_SOUND_OK, notchShowsNews({ kind: 'super-reply' })); } catch { /* the notch row still stands */ }
}

/** The member a super session belongs to, by its title (slug when it has none); null for main's. */
export function memberNameOf(sessionId: string): string | null {
  const ref = superOfSession(sessionId);
  const slug = ref ? memberOfSuperId(ref.superId) : null;
  if (!ref || !slug) return null;
  try { return getAgent(ref.root, slug)?.title?.trim() || slug; } catch { return slug; }
}

/** Exported for tests: a finished turn, recorded as if its debounce had already stood. */
export function recordFinished(e: ChatEntry, now = Date.now(), member?: string): FinishedEvent {
  const ev: FinishedEvent = {
    id: `fin:${e.sessionId}`,
    kind: 'finished',
    at: now,
    sessionId: e.sessionId,
    vault: e.vault,
    mode: e.mode,
    title: e.title,
    lastText: e.lastAssistantText[e.lastAssistantText.length - 1] ?? '',
    ...(member ? { member } : {}),
  };
  push(ev);
  return ev;
}

/** Subscribe to the chat registry. Idempotent; called at server boot and on the first read. */
export function wireNotchInbox(): void {
  if (!unsubscribe) unsubscribe = onChatChange(onChange);
}

/** The newest account event for `accountId` inside the merge window, if any. */
function recentAccountEvent(accountId: string, now: number): AccountEvent | null {
  for (const e of events) {
    if (e.kind === 'account' && e.accountId === accountId && Math.abs(now - e.at) <= MERGE_WINDOW_MS) return e;
  }
  return null;
}

/**
 * A chat moved accounts (agent-chat.ts `decideAndAnnounce`), or found none with room left.
 * Merged into a limit event for the same account seen moments ago, so one wall is one row.
 */
export function recordAccountSwitch(input: {
  fromAccountId: string;
  toAccountId: string | null;
  vault: string | null;
  sessionId: string | null;
  exhausted?: boolean;
  until?: number | null;
}, now = Date.now()): AccountEvent {
  const prev = recentAccountEvent(input.fromAccountId, now);
  const ev: AccountEvent = {
    id: prev?.id ?? `acct:${input.fromAccountId}:${now}`,
    kind: 'account',
    at: now,
    accountId: input.fromAccountId,
    toAccountId: input.toAccountId ?? prev?.toAccountId ?? null,
    window: prev?.window ?? null,
    until: input.until ?? prev?.until ?? null,
    exhausted: !!input.exhausted,
    vault: input.vault ?? prev?.vault ?? null,
    sessionId: input.sessionId ?? prev?.sessionId ?? null,
  };
  push(ev);
  // A move the work went on through is not notch news (`notch-importance.ts`): it is a macOS
  // notification, once per wall (a merge into a row that already named its new account is not).
  if (ev.toAccountId && !prev?.toAccountId && !notchShowsNews(accountNews(ev))) postAccountSwitch(ev);
  return ev;
}

/** An account row as the classifier reads it. */
export function accountNews(e: Pick<AccountEvent, 'toAccountId' | 'exhausted'>): { kind: 'account'; switched: boolean; exhausted: boolean } {
  return { kind: 'account', switched: !!e.toAccountId, exhausted: e.exhausted };
}

function postAccountSwitch(ev: AccountEvent, home: string = homedir()): void {
  if (!finishBanner || !ev.toAccountId) return;
  let accounts: ReturnType<typeof listClaudeAccounts> = [];
  try { accounts = listClaudeAccounts(home); } catch { accounts = []; }
  const { title, body } = accountSwitchBanner(accountName(ev.accountId, accounts), accountName(ev.toAccountId, accounts), ev.vault);
  let link: string | null = null;
  if (ev.vault && ev.sessionId) { try { link = buildAppLink({ kind: 'session', vault: ev.vault, claudeId: ev.sessionId }); } catch { link = null; } }
  try { finishBanner(title, body, link, undefined, false); } catch { /* best effort */ }
}

/**
 * Turn limit refusals written to disk (by any process: a chat, an automation, a terminal) into
 * events. Only refusals observed since this server started, each once.
 */
export function syncAccountRejections(home: string = homedir(), now = Date.now()): void {
  let all: ReturnType<typeof readAccountRejections>;
  try { all = readAccountRejections(home, now); } catch { return; }
  for (const [accountId, r] of Object.entries(all)) {
    const key = `${accountId}:${r.at}`;
    if (seenRejections.has(key) || r.at < BOOT_AT) continue;
    seenRejections.add(key);
    const prev = recentAccountEvent(accountId, r.at);
    push({
      id: prev?.id ?? `acct:${accountId}:${r.at}`,
      kind: 'account',
      at: prev ? Math.max(prev.at, r.at) : r.at,
      accountId,
      toAccountId: prev?.toAccountId ?? null,
      window: r.window,
      until: r.until,
      exhausted: prev?.exhausted ?? false,
      vault: prev?.vault ?? null,
      sessionId: prev?.sessionId ?? null,
    });
  }
}

/** The name the owner knows an account by: its email, else its organisation, else its id. */
function accountName(id: string, accounts: ReturnType<typeof listClaudeAccounts>): string {
  const a = accounts.find((x) => x.id === id);
  return a?.email || a?.organizationName || id;
}

/** Is this row notch news (`notch-importance.ts`)? A finish is the owner's own chat or a Super
 *  reply (both awaited); an account row only when the work stopped; an app's notice never. */
export function notchShowsEvent(e: NotchEvent): boolean {
  if (e.kind === 'finished') return notchShowsNews({ kind: e.member || isHandedOverSuperSession(e.sessionId) ? 'super-reply' : 'chat-finished' });
  if (e.kind === 'account') return notchShowsNews(accountNews(e));
  if (e.kind === 'app') return notchShowsNews({ kind: 'app' });
  return notchShowsNews({ kind: 'other' });
}

/** Every live event the notch shows, newest first, account ids resolved to names. */
export function listNotchEvents(home: string = homedir(), now = Date.now()): Array<FinishedEvent | AccountEventView | AppEvent> {
  prune(now);
  let accounts: ReturnType<typeof listClaudeAccounts> = [];
  try { accounts = listClaudeAccounts(home); } catch { accounts = []; }
  return events.filter(notchShowsEvent).map((e) => (e.kind === 'account'
    ? { ...e, account: accountName(e.accountId, accounts), toAccount: e.toAccountId ? accountName(e.toAccountId, accounts) : null }
    : e));
}

/** The owner waved one away, or clicked it (and was taken there). */
export function dismissNotchEvent(id: string): boolean {
  const before = events.length;
  events = events.filter((e) => e.id !== id);
  return events.length < before;
}

// ─── App notifications ──────────────────────────────────────────────────────────────

/** Record (or replace) an app's notch row. Muted apps record nothing. */
export function recordAppEvent(
  input: { vault: string; projectRoot: string; slug: string; name: string; body: string },
  home: string = homedir(),
  now = Date.now(),
): AppEvent | null {
  if (isAppMuted(input.projectRoot, input.slug, readMutedApps(home))) return null;
  const e: AppEvent = { id: `app:${input.vault}:${input.slug}`, kind: 'app', at: now, vault: input.vault, slug: input.slug, name: input.name.slice(0, 60), body: input.body.slice(0, 500) };
  push(e);
  return e;
}

/** `~/.dreamcontext/notch-muted-apps.json` — `{ "<project root>": ["<app slug>", …] }`. Apps are
 *  not automations (`app:<slug>` would not pass the automation slug check), so their own file. */
export function notchMutedAppsPath(home: string = homedir()): string {
  return join(home, '.dreamcontext', 'notch-muted-apps.json');
}

export function readMutedApps(home: string = homedir()): Record<string, string[]> {
  try {
    const v = JSON.parse(readFileSync(notchMutedAppsPath(home), 'utf-8')) as Record<string, unknown>;
    const out: Record<string, string[]> = {};
    for (const [k, list] of Object.entries(v ?? {})) if (Array.isArray(list)) out[k] = list.filter((x): x is string => typeof x === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(x));
    return out;
  } catch {
    return {};
  }
}

export function isAppMuted(projectRoot: string, slug: string, muted = readMutedApps()): boolean {
  return (muted[projectRoot] ?? []).includes(slug);
}

export function setAppMuted(projectRoot: string, slug: string, mute: boolean, home: string = homedir()): void {
  const all = readMutedApps(home);
  const list = new Set(all[projectRoot] ?? []);
  if (mute) list.add(slug); else list.delete(slug);
  if (list.size) all[projectRoot] = [...list]; else delete all[projectRoot];
  mkdirSync(join(home, '.dreamcontext'), { recursive: true });
  writeFileSync(notchMutedAppsPath(home), JSON.stringify(all, null, 2) + '\n');
  if (mute) events = events.filter((e) => !(e.kind === 'app' && e.slug === slug));
}

// ─── Muted automations ──────────────────────────────────────────────────────────────

// Path and reader live in `lib/notch-state.ts`: the automation runner and the thread announcer
// read them too, without pulling this server-side module in.
export { notchMutedPath, readMutedAutomations } from '../notch-state.js';
import { notchMutedPath, readMutedAutomations } from '../notch-state.js';

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,99}$/;

export function isAutomationMuted(projectRoot: string, slug: string, muted = readMutedAutomations()): boolean {
  return (muted[projectRoot] ?? []).includes(slug);
}

/** Mute or unmute one automation's notch notifications. Atomic temp + rename, mode 0600. */
export function setAutomationMuted(projectRoot: string, slug: string, mute: boolean, home: string = homedir()): void {
  if (!SLUG_RE.test(slug)) return;
  const all = readMutedAutomations(home);
  const list = new Set(all[projectRoot] ?? []);
  if (mute) list.add(slug); else list.delete(slug);
  if (list.size) all[projectRoot] = [...list].sort(); else delete all[projectRoot];
  const p = notchMutedPath(home);
  mkdirSync(dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(all, null, 2)}\n`, { encoding: 'utf-8', mode: 0o600 });
  renameSync(tmp, p);
}

/** Test-only reset. */
export function _resetNotchInbox(): void {
  for (const t of finishTimers.values()) clearTimeout(t);
  finishTimers.clear();
  events = [];
  presence = null;
  seenRejections.clear();
  unsubscribe?.();
  unsubscribe = null;
  finishBanner = null;
}
