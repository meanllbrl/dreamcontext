import { closeAllForTakeback } from './owed.js';
import { randomUUID } from 'node:crypto';
import { activityOf, chatTopic, getChat, pendingRequest, pendingRequestIds, superDecidesPermission } from '../assistant/chat-registry.js';
import { holdsIdentity, unfinishedOwnChild, isReservedId, peekSuperNote, phoneHeld, superEntry, superIndex } from './store.js';
import { clearFresh } from './fresh-session.js';
import { MAX_BRIEF, MAX_FORMER_CHILDREN, SESSION_ID_RE, type SuperChild, type SuperState } from './types.js';
import { isOthersJob } from '../slack/as-owner.js';
import {
  clearOwnerLease, showAgendaCard, ensureChatContainer, newQueueId, ownerCardLiveEdge, pumpSuper, reconcileRows, resolveAnswered, stopSweep, superVaultName, syncAllMemberMirrors, writeSuper,
} from './inbox.js';

/**
 * Hand over and take back (plan-r7 D17, decisions 9 and 10).
 *
 * HAND OVER (`POST /api/super/enable`, body `{adopt, titles}`): the window sends the pin ids of
 * the project's open chat tabs. Kept: chats this server has REGISTERED, in THIS vault, live;
 * dropped: the recorded super session itself, any `super`/`assistant` chat and any Assistant
 * delegation. Each kept chat becomes a child with a `chat` container and the `handover` note
 * its next owner message carries; the session is minted on the first hand-over and resumed
 * after; one `[super handover]` turn is queued so the super agent's first turn writes the briefs.
 *
 * TAKE BACK (`POST /api/super/disable`): handed over no more; every child gets the `takeback`
 * note, EXCEPT a child whose `handover` note was never delivered — read from MEMORY, the only
 * place the per-message path consumes notes — whose note is simply cleared (it never heard the
 * mode began). The queue is kept for the next hand-over, except the super agent's own open
 * `ask` (nobody will answer it); the stale sweep stops; the super session is parked by the window.
 *
 * Rows (plan r4 D15, D16): a hand-over closes the open items of children it does not keep (an
 * escalation about a chat that left never blocks the single-question rule) and reconciles the
 * kept children's rows from the registry.
 */

const MAX_ADOPT = 50;

function cleanIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const v of raw) {
    if (typeof v === 'string' && SESSION_ID_RE.test(v) && !isReservedId(v) && !out.includes(v)) out.push(v);
    if (out.length >= MAX_ADOPT) break;
  }
  return out;
}

/** The chats of `vault` the hand-over may adopt (registered, live, not another mode's). */
export function adoptableChats(ids: readonly string[], vault: string): string[] {
  return ids.filter((sid) => {
    const c = getChat(sid);
    return !!c && c.status !== 'gone' && c.vault === vault
      && c.mode !== 'super' && c.mode !== 'assistant' && c.origin !== 'assistant';
  });
}

function titleFor(sid: string, titles: Record<string, unknown>): string {
  const t = Object.prototype.hasOwnProperty.call(titles, sid) ? titles[sid] : undefined;
  if (typeof t === 'string' && t.trim()) return t.trim().replace(/\s+/g, ' ').slice(0, MAX_BRIEF);
  const c = getChat(sid);
  return (c ? chatTopic(c, MAX_BRIEF) : '') || 'chat';
}

/** A chat the hand-over did not adopt, and why: a remote screen holds it (or is opening it), it
 *  is closed, or it runs in another project. */
export interface SkippedChat { id: string; title: string; reason: 'phone_held' | 'gone' | 'other_vault' }

export async function enableSuper(
  contextRoot: string,
  body: Record<string, unknown>,
  isPhoneHeld: (sid: string) => boolean = phoneHeld,
): Promise<{ session: string; state: SuperState; skipped: SkippedChat[] }> {
  const vault = superVaultName(contextRoot);
  const titles = body.titles && typeof body.titles === 'object' && !Array.isArray(body.titles) ? body.titles as Record<string, unknown> : {};
  const asked = cleanIds(body.adopt);
  // C8a (plan ilk-acilis): an onboarding landing turns the Super on QUIETLY: everything below
  // happens, except the new `handover` item, so it queues no new turn until the owner writes.
  // Only the strict boolean `true` counts; anything else is a plain enable.
  const quiet = body.quiet === true;
  const candidates = adoptableChats(asked, vault);
  const skipped: SkippedChat[] = [];
  const skip = (id: string, reason: SkippedChat['reason']) => {
    if (!skipped.some((x) => x.id === id)) skipped.push({ id, title: titleFor(id, titles), reason });
  };
  for (const sid of asked) {
    if (candidates.includes(sid)) continue;
    const c = getChat(sid);
    // Another mode's chat (the super's own tab, an Assistant delegation) is left out silently.
    if (!c || c.status === 'gone') skip(sid, 'gone');
    else if (c.vault !== vault) skip(sid, 'other_vault');
  }
  const now = Date.now();
  const state = await writeSuper(contextRoot, (s) => {
    if (!s.session) s.session = randomUUID();
    const session = s.session;
    // A chat a remote screen holds or is opening is never adopted (the Mac window must hold
    // every child: only its own tab socket carries the Super's answer and send).
    const adopt = candidates.filter((sid) => sid !== session && !(isPhoneHeld(sid) && (skip(sid, 'phone_held'), true)));
    // A child kept from an earlier hand-over: still open, still running, or holding its work's
    // identity (a worktree or a branch not yet home, K9): the super agent may still merge it.
    // One it started whose job is not over stays too, even with its process down (a relaunch cut
    // it; the hand-over that follows must not turn it into history).
    const kept: Record<string, SuperChild> = {};
    for (const [sid, c] of Object.entries(s.children)) {
      const live = getChat(sid);
      if (adopt.includes(sid) || (live && live.status !== 'gone') || holdsIdentity(c) || unfinishedOwnChild(c)) kept[sid] = c;
    }
    for (const sid of adopt) {
      if (!Object.prototype.hasOwnProperty.call(kept, sid)) kept[sid] = { sessionId: sid, brief: titleFor(sid, titles), adopted: true, startedAt: now };
    }
    // A kept child a remote screen holds now is ended, not dropped: its worktree and branch stay
    // for a merge, and the phone keeps the chat.
    const phoneEnded = new Set<string>();
    for (const [sid, c] of Object.entries(kept)) {
      if (c.endedAt === undefined && !adopt.includes(sid) && isPhoneHeld(sid)) { c.endedAt = now; phoneEnded.add(sid); skip(sid, 'phone_held'); }
    }
    // A pruned child is still the Super's (a chat window never shows it): the id stays (absence
    // never deletes), so its tab does not come back as the owner's.
    const pruned = Object.keys(s.children).filter((sid) => !Object.prototype.hasOwnProperty.call(kept, sid));
    if (pruned.length) s.formerChildren = [...new Set([...(s.formerChildren ?? []), ...pruned])].slice(-MAX_FORMER_CHILDREN);
    const prunedAdopted = pruned.filter((sid) => s.children[sid].adopted);
    if (prunedAdopted.length) s.formerAdopted = [...new Set([...(s.formerAdopted ?? []), ...prunedAdopted])].slice(-MAX_FORMER_CHILDREN);
    s.children = kept;
    // Items about a child that is not kept, or that a remote screen holds, are old news.
    // A member's item mirrored for him is not about a child of this Super: it lives exactly as long
    // as the member's item (syncMemberMirrors), never swept with old news (end review r1).
    for (const q of s.queue) if (q.kind !== 'member' && q.sessionId !== session && (!Object.prototype.hasOwnProperty.call(kept, q.sessionId) || phoneEnded.has(q.sessionId))) q.state = 'done';
    s.containers = s.containers.filter((c) => c.kind !== 'chat' || !!kept[c.ref]);
    for (const sid of Object.keys(kept)) if (!phoneEnded.has(sid)) ensureChatContainer(s, sid, kept[sid].brief.slice(0, 120));
    // The agenda opens with every hand-over (a new super session): made if the record has none,
    // back from its pill or from Others; the owner's drop, size and group stay (owner 23:44).
    showAgendaCard(s);
    for (const sid of adopt) s.notes[sid] = 'handover';
    s.enabled = true;
    delete s.released;
    const awaySince = s.away.since;
    s.away = { since: null, events: 0 };
    s.queue = s.queue.filter((q) => !(q.kind === 'handover' && q.state === 'pending'));
    if (!quiet) s.queue.push({ id: newQueueId(), sessionId: session, kind: 'handover', state: 'pending', createdAt: now, ...(typeof awaySince === 'number' ? { awaySince } : {}) });
    for (const sid of adopt) queueWhatItAsks(s, sid, now);
  }, { onDemoted: (ids) => { for (const id of ids) skip(id, 'phone_held'); } });
  await reconcileRows(contextRoot);
  // Each adopted child gets its live edge now (K6): anything held for it (a card result) goes in
  // through the crew handle it has had since its spawn, never only after a restart.
  for (const sid of Object.keys(state.children)) if (state.children[sid].adopted && state.children[sid].endedAt === undefined) void ownerCardLiveEdge(sid).catch(() => undefined);
  // What a member asked him while nobody was handed over (no mirror is made then) reaches him now.
  await syncAllMemberMirrors(contextRoot).catch(() => undefined);
  void pumpSuper(contextRoot);
  // A new Super session: agent migration work waiting after an update gets its one event.
  void import('./migration-event.js').then((m) => m.checkMigrationDue(contextRoot)).catch(() => undefined);
  return { session: state.session as string, state, skipped };
}

/**
 * A child that is ALREADY asking gets the item the status-change path would have made (M3): a
 * permission is at the owner's queue head at once, a question goes pending under D7. The same
 * child + request is never queued twice (that path checks the same way). First, what the child
 * is no longer asking goes: while it was no child the registry path ignored it, so an item
 * answered in its own tab would still lead the strip (w5 Minor 5).
 */
function queueWhatItAsks(s: SuperState, sid: string, now: number): void {
  const chat = getChat(sid);
  const ids = chat?.status === 'asking' ? pendingRequestIds(chat) : [];
  resolveAnswered(s, sid, ids);
  for (const id of ids) {
    const pq = pendingRequest(chat, id);
    if (!pq || s.queue.some((q) => q.sessionId === sid && q.requestId === id && q.state !== 'done')) continue;
    s.queue.push({
      id: newQueueId(), sessionId: sid, kind: pq.isPermission ? 'permission' : 'question',
      requestId: id, state: 'pending', createdAt: now,
      // A Bypass child's residual permission: its new Super decides it first (inbox.ts).
      ...(pq.isPermission && superDecidesPermission(chat, pq) ? { toSuper: true as const } : {}),
    });
  }
}

/**
 * `super adopt` (on the owner's word): ONE open chat of the vault becomes a child mid-hand-over,
 * the way the hand-over adopts each of his chats: recorded `adopted`, its card, the `handover`
 * note its next owner message carries, and the queue item for what it already asks. A recorded
 * child that was ended and runs again (the owner reopened it) is a child again, and his.
 * Returns its card id (null: no room).
 * The caller has checked {@link adoptableChats} and that it is not the super session.
 */
/** A child this Super started that a hand-over or the history trim pruned (`formerChildren`),
 *  never one of the owner's adopted chats (`formerAdopted`): still its own to take back. */
export function ownFormerChild(s: Pick<SuperState, 'children' | 'formerChildren' | 'formerAdopted'>, sid: string): boolean {
  return !Object.prototype.hasOwnProperty.call(s.children, sid) && (s.formerChildren ?? []).includes(sid) && !(s.formerAdopted ?? []).includes(sid);
}

/** An own former child back in the record, still its own: a running one (its chat is open) as a
 *  running child with its card, a stopped one as an ended child so `super resume` reopens it. */
export function reclaimFormerChild(s: SuperState, sid: string, running: boolean, now: number = Date.now()): boolean {
  if (!ownFormerChild(s, sid)) return false;
  if (running) { adoptChat(s, sid, '', now, true); return true; }
  s.children[sid] = { sessionId: sid, brief: titleFor(sid, {}), adopted: false, startedAt: now, endedAt: now, ...(isOthersJob(sid) ? { others: true as const } : {}) };
  s.formerChildren = (s.formerChildren ?? []).filter((id) => id !== sid);
  return true;
}

export function adoptChat(s: SuperState, sid: string, brief: string, now: number = Date.now(), own = false): string | null {
  const have = Object.prototype.hasOwnProperty.call(s.children, sid) ? s.children[sid] : undefined;
  // An ended child running again was reopened by the owner: his, like any chat adopted here.
  if (have) { delete have.endedAt; have.adopted = !own; }
  else s.children[sid] = { sessionId: sid, brief: brief || titleFor(sid, {}), adopted: !own, startedAt: now, ...(isOthersJob(sid) ? { others: true as const } : {}) };
  // A former child of the Super's own taken back is a child again, no longer history.
  if (own && s.formerChildren) s.formerChildren = s.formerChildren.filter((id) => id !== sid);
  const card = ensureChatContainer(s, sid, s.children[sid].brief.slice(0, 120));
  s.notes[sid] = 'handover';
  queueWhatItAsks(s, sid, now);
  return card;
}

/** The children a process still holds as the Super Agent goes off: the ones that become the
 *  owner's chats. An ended child stays history; a dead one has nothing to come back to. */
export function releasedAtOff(s: Pick<SuperState, 'children'>, alive: (sid: string) => boolean): string[] {
  return Object.keys(s.children).filter((sid) => s.children[sid].endedAt === undefined && alive(sid));
}

const chatAlive = (sid: string): boolean => {
  const e = getChat(sid);
  return !!e && activityOf(e) !== 'gone';
};

export async function disableSuper(contextRoot: string): Promise<SuperState> {
  clearOwnerLease(contextRoot);
  stopSweep(contextRoot);
  // A "New session" turn already running when the owner takes the screen back must not rotate
  // the pane afterwards through the fallback (fresh-session.ts): nobody wants a fresh super now.
  const recorded = superEntry(contextRoot).session;
  if (recorded) clearFresh(recorded);
  return writeSuper(contextRoot, (s) => {
    // Read once, at the moment it goes off: a second take-back must not forget a parked chat.
    if (s.enabled) s.released = releasedAtOff(s, chatAlive);
    s.enabled = false;
    // The super's own question and a "New session" not yet delivered go with the hand-over: the
    // next hand-over must not rotate a session nobody asked to rotate.
    for (const q of s.queue) if (q.kind === 'ask' || (q.kind === 'fresh' && q.state === 'pending') || (q.kind === 'owed' && q.state === 'pending')) q.state = 'done';
    // He is in the chat himself: nothing is owed him any more (owed.ts).
    closeAllForTakeback(s, Date.now());
    // His hand marks were for the Super he handed the screen to; it is off now (owner-marks.ts).
    delete s.ownerMarks;
    for (const sid of Object.keys(s.children)) {
      // In memory, never from disk: a note being delivered right now is already gone from
      // memory, and its persist deletes only the value it delivered (store.ts clearSuperNote).
      if (peekSuperNote(sid) === 'handover') delete s.notes[sid];
      else s.notes[sid] = 'takeback';
    }
  });
}
