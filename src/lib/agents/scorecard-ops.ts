import { randomBytes } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { vaultNameForContextRoot } from '../app-link.js';
import { readThreadRun } from '../automations/threads.js';
import { listInsights, readCache } from '../lab/store.js';
import { bindingSeriesOf } from '../lab/sync.js';
import type { SeriesPoint } from '../lab/types.js';
import { conversationKeysFromEnv, findQuoteTurn, OWNER_WORDS_MAX_AGE_DAYS, quoteCovers, readOwnerTurns, sameConversation } from '../owner-words.js';
import { rateAskAnchor } from '../automations/super-quiet.js';
import { isDeliveryNoteEntries, listAgentHistory, recentRunFacts, requestFacts, superJobSession, type HistorySession, type ListHistoryOptions } from './history.js';
import { amendmentRisks } from './amendments.js';
import {
  NO_WRITE, SCORECARD_LIMITS, ScorecardRefused, TERMINAL_RUN_STATUSES, activeCriteria, askState, foldNote, isLiveRunning, isProjectKey, isWatchSlug,
  isSuperSubject, newId, projectKeyOfRun, readScorecard, safeLabel, settleWatch, subjectOfKey, resolveScorecard, runKeyFor, sessionKeyOf, splitSessionKey, watchKey, withScorecard,
  type Check, type Correction, type Incident, type Goal, type Lesson, type MemberCard, type ProjectRef, type RatedBy, type Rating, type ScorecardScope, type Watch,
} from './scorecard.js';
import { insightFreshness, type Freshness } from '../lab/freshness.js';
import { projectKey } from '../local-store.js';
import { findChatReply, type ChatReply } from './scorecard-subjects.js';

/**
 * What the owner (and the Super, with his words) does to a member's scorecard (plan uye-karnesi
 * C4, C5): rate a run, set his "what good looks like" lines, flip a check's verdict, undo or adopt
 * a lesson, link a goal. Each is one locked write (`withScorecard`); the model work it starts (a
 * lesson draft, a check) is the caller's to spawn, from what these return.
 */

const contextRootOf = (projectRoot: string): string => join(projectRoot, '_dream_context');

// ─── Runs ──────────────────────────────────────────────────────────────────────

/** A system line task delivery writes (`fanOutDelivered`): a run id with no `started` and nothing but system entries. */
export function isDeliveryNote(contextRoot: string, s: Pick<HistorySession, 'source' | 'key'>): boolean {
  const parts = splitSessionKey(s.key);
  if (!parts) return true;
  let entries;
  try { entries = readThreadRun(contextRoot, s.source, parts.runId); } catch { return false; }
  return isDeliveryNoteEntries(entries);
}

/** D2 restated by W3 C9: a run whose live status is terminal, or that has a first terminal entry in
 *  its thread (`request`: a reply turn in flight, an agent review pending), never a delivery note. */
export function isRateableSession(contextRoot: string, s: HistorySession): boolean {
  const ended = (!!s.status && TERMINAL_RUN_STATUSES.has(s.status)) || !!s.request;
  return s.kind === 'run' && ended && !isDeliveryNote(contextRoot, s);
}

/**
 * A run's name in the scorecard: a job in the member's own thread (a task it was given, a job he
 * typed) is named by its ask, never by the member's name, which every such run shares. "Assigned: "
 * is the task line's own prefix (`assignTask`). A routine's run keeps its routine's title.
 */
export function rateTitle(member: string, s: Pick<HistorySession, 'source' | 'title' | 'rows'>): string {
  if (s.source !== member) return s.title;
  const ask = s.rows.find((r) => r.kind === 'user' && r.via !== 'app')?.text ?? '';
  const line = ask.split('\n').map((l) => l.trim()).find(Boolean) ?? '';
  return line.replace(/^Assigned:\s*/, '').slice(0, 200) || s.title;
}

const named = (member: string, s: HistorySession): HistorySession => ({ ...s, title: rateTitle(member, s) });

export interface RunsPage {
  /** Rateable sessions of the page, newest first. */
  runs: HistorySession[];
  nextBefore: string | null;
}

/** One page of the member's runs (`runsOnly`: no talks, no job the main Super gave it), rateable ones only. */
export function rateableRuns(projectRoot: string, member: string, opts: { before?: string | null; maxSessions?: number; home?: string; live?: Pick<ListHistoryOptions, 'isRunActive' | 'isRunHeld' | 'isLive' | 'isHeld'> } = {}): RunsPage {
  // The Super has no runs of its own (plan super-yildiz D2): its replies and General are what he rates.
  if (isSuperSubject(member)) return { runs: [], nextBefore: null };
  const contextRoot = contextRootOf(projectRoot);
  const page = listAgentHistory(contextRoot, member, {
    ...(opts.live ?? {}),
    audience: 'owner', runsOnly: true, before: opts.before ?? null, maxSessions: opts.maxSessions ?? 20,
    maxRows: Number.MAX_SAFE_INTEGER, home: opts.home,
  });
  return { runs: page.sessions.filter((s) => isRateableSession(contextRoot, s)).map((s) => named(member, s)), nextBefore: page.nextBefore };
}

/** The run of this member whose history key is `sessionKey`, or null (paged, newest first). Past
 *  D2's history, a job the main Super handed it (W3 E9), read from that one run's thread. */
export function findRun(projectRoot: string, member: string, sessionKey: string, home?: string): { run: HistorySession | null; rateable: boolean; viaSuper?: true } {
  const contextRoot = contextRootOf(projectRoot);
  let before: string | null = null;
  for (;;) {
    const page = listAgentHistory(contextRoot, member, { audience: 'owner', runsOnly: true, before, maxSessions: 50, maxRows: Number.MAX_SAFE_INTEGER, home });
    const hit = page.sessions.find((s) => s.key === sessionKey);
    if (hit) return { run: named(member, hit), rateable: isRateableSession(contextRoot, hit) };
    if (!page.nextBefore) break;
    before = page.nextBefore;
  }
  const job = superJobSession(contextRoot, member, sessionKey, home);
  if (job) return { run: job, rateable: !!job.request, viaSuper: true };
  return { run: null, rateable: false };
}

/** W3 C9: how many of this member's runs ask to be rated right now ("N to rate"): every run whose
 *  run id falls in the last 4 days, judged by `askState` against the card. No count cap. */
export function openRequestCount(projectRoot: string, member: string, nowMs: number = Date.now(), home?: string): number {
  if (isSuperSubject(member)) return 0;
  const { card, scope } = readScorecard(projectRoot, member, home);
  return recentRunFacts(contextRootOf(projectRoot), member, nowMs, 4, home)
    .filter((r) => askState(r.facts, card.ratings[runKeyFor(scope, r.key)], nowMs) === 'open').length;
}

/** The newest rateable run that ended at or before `atMs` (no bound: now). */
export function lastRateableRun(projectRoot: string, member: string, atMs: number | null, home?: string): HistorySession | null {
  let before: string | null = null;
  for (;;) {
    const page = rateableRuns(projectRoot, member, { before, maxSessions: 50, home });
    const hit = page.runs.find((s) => atMs === null || Date.parse(s.lastAt) <= atMs);
    if (hit) return hit;
    if (!page.nextBefore) return null;
    before = page.nextBefore;
  }
}

export function projectRefOf(projectRoot: string, home?: string): ProjectRef {
  let vault = '';
  try { vault = vaultNameForContextRoot(contextRootOf(projectRoot), home) ?? ''; } catch { vault = ''; }
  return { key: projectKey(projectRoot), vault, name: vault || basename(projectRoot) };
}

// ─── Rate ──────────────────────────────────────────────────────────────────────

export interface RateInput {
  /** The history key `<source>::<runId>`, or a chat reply's or a general rating's key
   *  (`chat:<sessionId>#<ms>`, `general:<id>`); with `last`, resolved here. */
  run?: string;
  last?: boolean;
  /** A new rating of the member in general, tied to no job (plan serbest-puan). */
  general?: boolean;
  /** A reply of the member's chat, found by its text (the chat's own Rate button) or, with `ms`, its time. */
  chat?: { sessionId: string; text?: string; ms?: number };
  /** null clears the rating. */
  stars: number | null;
  /** Absent (undefined or null) keeps the run's stored note; '' clears it (his own edit only); text
   *  replaces it. A re-rate with stars only never erases his note or retires its lesson. */
  note?: string | null;
  by: RatedBy;
  /** The owner's words (an agent session must give them). */
  quote?: string;
  /** His Undo of a cleared rating whose note was the agent's reading: the words it read. */
  reading?: { quote?: string };
  /** W3 E12: the stars are the Super's reading of his words. Agent session, `--quote` and `--run` only. */
  judged?: boolean;
  /** Where his rating came from (W3 E5). */
  via?: 'mac' | 'telegram' | 'super';
  home?: string;
  now?: Date;
  env?: NodeJS.ProcessEnv;
  /** Turns to resolve a quote against (tests); default the owner-words ledger. */
  turns?: ReturnType<typeof readOwnerTurns>;
  /** The recording agent's account of what happened (plan puan-olay-satiri): never his words.
   *  Required from an agent that passes a note; a general rating also names its job(s). */
  incident?: IncidentInput;
}

export interface IncidentInput {
  text: string;
  jobs?: string[];
  /** The recorder: a member slug, or `super`. */
  by: string;
  byName: string;
}

/** The incident line as stored: one paragraph, bounded; null when it says nothing. */
export function cleanIncident(input: IncidentInput | undefined, at: string): Incident | null {
  if (!input) return null;
  const text = input.text.replace(/\s+/g, ' ').trim().slice(0, SCORECARD_LIMITS.incidentChars);
  if (!text) return null;
  const jobs = [...new Set((input.jobs ?? []).map((j) => j.replace(/\s+/g, ' ').trim().slice(0, SCORECARD_LIMITS.jobChars)).filter(Boolean))];
  const by = input.by.trim() || 'super';
  return { text, ...(jobs.length ? { jobs } : {}), by, byName: input.byName.trim() || by, at };
}

export interface RateResult {
  runKey: string;
  rating: Rating | null;
  /** A lesson draft is due for this run (the caller spawns it). */
  draft: boolean;
  /** The lesson slot the draft is for: absent = the note's, `c:<id>` = a correction's (W3 C17). */
  slot?: string;
  /** W3 E12: `--judged` on a run he rated himself kept his stars. */
  keptOwnerStars?: true;
}

function cleanNote(note: string | null | undefined): string {
  return typeof note === 'string' ? note.replace(/\r\n/g, '\n').trim().slice(0, SCORECARD_LIMITS.noteChars) : '';
}

/** Every lesson slot of a run (a cleared rating). */
export const ALL_SLOTS = null;

/** Retire the run's live lesson (active or held) in one slot (absent: the note's; `c:<id>`: a
 *  correction's), or in every slot with {@link ALL_SLOTS}: a cleared rating or note, or a newer lesson. */
export function retireRunLessons(card: MemberCard, runKey: string, slot: string | undefined | typeof ALL_SLOTS): void {
  for (const l of card.lessons) {
    if (l.run !== runKey || (slot !== ALL_SLOTS && l.slot !== slot)) continue;
    if (l.status === 'active' || l.status === 'held') l.status = 'replaced';
  }
}

/**
 * The answer fold (W3 C16): what "he said exactly that" means for a short answer. Lower case, the
 * hub's voice marker removed, every punctuation mark removed, spaces collapsed. Not `foldNote`,
 * which keeps punctuation.
 */
export function answerFold(text: string): string {
  return text.normalize('NFKC').toLocaleLowerCase('tr').replace(/🎙️?/gu, ' ').replace(/\p{P}/gu, ' ').replace(/\s+/g, ' ').trim();
}

type OwnerTurns = ReturnType<typeof readOwnerTurns>;

/**
 * The asked window (W3 C16): after the Super asked him about this run, his answer is the first
 * turn of THIS conversation at or after the ask that covers the quote or says exactly it (the
 * answer fold), skipping turns that already rated another run. Undefined: no ask is on record
 * (D16 applies). Null: an ask is on record and no turn of his answers it.
 */
function askedWindowTurn(
  contextRoot: string, sessionKey: string, quote: string, turns: OwnerTurns, keys: readonly string[],
  used: ReadonlySet<string>,
): OwnerTurns[number] | null | undefined {
  const parts = splitSessionKey(sessionKey);
  if (!parts) return undefined;
  const anchor = rateAskAnchor(contextRoot, parts.source, parts.runId);
  if (anchor === null) return undefined;
  if (keys.length === 0) return null;
  const want = answerFold(quote);
  const inWindow = turns
    .filter((t) => Date.parse(t.at) >= anchor && sameConversation(keys, t.keys) && !used.has(t.turn))
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  return inWindow.find((t) => quoteCovers(quote, t.own) || (want !== '' && answerFold(t.own) === want)) ?? null;
}

/** The fields that make up his note: kept together whenever an agent's write leaves it standing (E13). */
const HIS_NOTE_FIELDS = ['note', 'noteFold', 'noteBy', 'noteQuote', 'quote', 'quoteTurn', 'draft', 'gist', 'incident'] as const satisfies readonly (keyof Rating)[];

export function rateRun(projectRoot: string, member: string, input: RateInput): RateResult {
  const now = input.now ?? new Date();
  const stars = input.stars;
  const contextRoot = contextRootOf(projectRoot);
  if (stars !== null && (!Number.isInteger(stars) || stars < 1 || stars > 5)) throw new ScorecardRefused('invalid_args', 400, 'Stars are 1 to 5.');
  // The member first: an unknown one is `unknown_member`, never "no run".
  resolveScorecard(projectRoot, member, input.home);
  if (isSuperSubject(member)) {
    // D5: the Super never grades itself; his number or nothing. D2: its work reaches him as replies,
    // so a rating names a reply of its chat or the Super in general, never a run.
    if (input.judged) throw new ScorecardRefused('invalid_args', 400, 'The Super never grades itself: record only the number he gives (ask him for it).');
    if (input.last || (input.run && subjectOfKey(sessionKeyOf(input.run)) === 'run')) {
      throw new ScorecardRefused('invalid_args', 400, 'Rate one of the Super\'s replies (--chat this, or --chat <session>#<ms>) or the Super as a whole (--general).');
    }
  }
  const quote = input.quote ? input.quote.replace(/\s+/g, ' ').trim().slice(0, 500) : undefined;
  // E13: only he clears a rating (his stars, his note, every correction and its lesson); an agent
  // records his words, it never takes them away.
  if (stars === null && input.by !== 'owner') throw new ScorecardRefused('invalid_args', 400, 'Only the owner clears a rating: he clears it on the card.');
  if (input.judged) {
    if (input.by === 'owner') throw new ScorecardRefused('invalid_args', 400, '--judged is the Super\'s reading of his words: only from an agent session.');
    if (!quote) throw new ScorecardRefused('rate_needs_owner_words', 403, '--judged needs --quote "<a piece of his message, as typed>".');
    if (input.last || !input.run) throw new ScorecardRefused('invalid_args', 400, '--judged needs the run it grades (--run <key>), never --last.');
  }
  let sessionKey = '';
  let reply: ChatReply | null = null;
  if ([input.last, input.general, input.chat, input.run].filter(Boolean).length > 1) {
    throw new ScorecardRefused('invalid_args', 400, 'Name one thing to rate: a run, a chat reply, or the member in general.');
  }
  if (input.general) {
    sessionKey = `general:${randomBytes(4).toString('hex')}`;
  } else if (input.chat && (input.chat.ms !== undefined || input.chat.text)) {
    reply = findChatReply(projectRoot, member, input.chat, input.home);
    if (!reply) throw new ScorecardRefused('unknown_run', 404, 'That reply is not in this member\'s chat here.');
    sessionKey = reply.key;
  } else if (input.chat) {
    // "The reply he means" with no time or text: the answer that ended before he said the rating,
    // resolved below once his words' time is known (never a line the member wrote after them).
  } else if (!input.last) {
    sessionKey = sessionKeyOf(input.run ?? '');
    if (!subjectOfKey(sessionKey)) throw new ScorecardRefused('invalid_args', 400, 'Name the run (--run <source>::<runId>), a chat reply (--chat), --general, or use --last.');
  }
  const subject = input.last ? 'run' : input.chat && !sessionKey ? 'chat' : subjectOfKey(sessionKey)!;
  // The stored rating, read before the lock: a Super job's snapshot resolves it at any age, and the
  // asked window skips the turns this card already used. The lock re-checks what it writes.
  const peek = readScorecard(projectRoot, member, input.home);
  let peekPrev = sessionKey ? peek.card.ratings[runKeyFor(peek.scope, sessionKey)] : undefined;
  // An agent's rating carries his words, resolved to one of his turns (D16).
  let quoteTurn: string | undefined;
  let quoteAt: number | null = null;
  let quoteOwn = '';
  let windowed = false;
  if (input.by !== 'owner') {
    if (!quote) throw new ScorecardRefused('rate_needs_owner_words', 403, 'A rating from an agent needs --quote "<a piece of his message, as typed>" (the proof, never stored).');
    const since = new Date(now.getTime() - OWNER_WORDS_MAX_AGE_DAYS * 86_400_000).toISOString();
    const turns = (input.turns ?? readOwnerTurns({ home: input.home, since })).filter((t) => t.at >= since);
    const keys = conversationKeysFromEnv(input.env ?? process.env);
    const own = new Set([peekPrev?.quoteTurn, ...(peekPrev?.corrections ?? []).map((c) => c.quoteTurn)].filter((x): x is string => !!x));
    const used = new Set(peek.card.usedQuoteTurns.filter((t) => !own.has(t)));
    const asked = sessionKey ? askedWindowTurn(contextRoot, sessionKey, quote, turns, keys, used) : undefined;
    if (asked === null) throw new ScorecardRefused('rate_needs_owner_words', 403, 'Those words are not his answer to you after you asked about this job: quote what he said.');
    if (asked) {
      windowed = true;
      quoteTurn = asked.turn;
      quoteOwn = asked.own;
      quoteAt = Date.parse(asked.at);
    } else {
      const hit = findQuoteTurn(quote, turns, keys);
      if (!hit.turn) throw new ScorecardRefused('rate_needs_owner_words', 403, 'Those words are not one of the owner\'s messages: quote what he said.');
      // His words in THIS conversation, like `learn`'s active gate: a session never rates on words
      // he typed to another one (a child, or a member that read them somewhere).
      if (keys.length === 0 || !hit.here) throw new ScorecardRefused('rate_needs_owner_words', 403, 'Those words were said in another conversation: a rating needs his words to you here.');
      quoteTurn = hit.turn.turn;
      quoteOwn = hit.turn.own;
      quoteAt = Date.parse(hit.turn.at);
    }
  }
  if (input.chat && !sessionKey) {
    reply = findChatReply(projectRoot, member, { sessionId: input.chat.sessionId, before: quoteAt ?? now.getTime() }, input.home);
    if (!reply) throw new ScorecardRefused('unknown_run', 404, 'That chat has no finished reply of this member here.');
    sessionKey = reply.key;
    peekPrev = peek.card.ratings[runKeyFor(peek.scope, sessionKey)];
  }
  let session: { title: string; startedAt: string; status: string };
  let viaSuper = false;
  if (input.last) {
    // With his words, the run he meant ended before he spoke (a run that ends in between is not his).
    const last = lastRateableRun(projectRoot, member, quoteAt, input.home);
    if (!last) throw new ScorecardRefused('unknown_run', 404, 'This member has no finished run to rate.');
    sessionKey = last.key;
    session = { title: last.title, startedAt: last.startedAt, status: snapshotStatus(last) };
  } else if (subject === 'general') {
    // The member itself: no job to look up. A re-rate keeps the first one's time.
    if (!input.general && !peekPrev) throw new ScorecardRefused('unknown_run', 404, 'No such rating of this member.');
    session = { title: 'General', startedAt: peekPrev?.runAt ?? now.toISOString(), status: 'ok' };
  } else if (subject === 'chat') {
    if (!reply) {
      reply = findChatReply(projectRoot, member, chatQueryOf(sessionKey), input.home);
    }
    if (reply) session = { title: reply.title, startedAt: reply.at, status: 'ok' };
    else if (peekPrev) session = { title: peekPrev.title, startedAt: peekPrev.runAt, status: peekPrev.status };
    else throw new ScorecardRefused('unknown_run', 404, 'That reply is not in this member\'s chat here.');
  } else if (peekPrev?.viaSuper) {
    // A rated Super job: its snapshot, whatever the record or the thread still holds (E9).
    session = { title: peekPrev.title, startedAt: peekPrev.runAt, status: peekPrev.status };
    viaSuper = true;
  } else {
    const found = findRun(projectRoot, member, sessionKey, input.home);
    if (!found.run) throw new ScorecardRefused('unknown_run', 404, `No run ${sessionKey} of this member here.`);
    if (!found.rateable) throw new ScorecardRefused('run_not_rateable', 409, 'Only a finished run can be rated.');
    session = { title: found.run.title, startedAt: found.run.startedAt, status: snapshotStatus(found.run) };
    viaSuper = !!found.viaSuper;
  }
  let given = input.note === undefined || input.note === null ? null : cleanNote(input.note);
  // An agent never erases his words (E13): an empty note from it keeps the stored one.
  if (input.by !== 'owner' && given === '') given = null;
  // A note an agent passes is its own short reading of his rating (owner 2026-12-16: what happened
  // and why it earned those stars, so a later reader understands the reasoning); his words stay
  // the proof, in `quote`. Words he dictated as the note ("tam olarak şunu yaz") are his words:
  // whole words only, since a cut word can flip his meaning ("artırma" cut to "artır").
  let agentNote = false;
  if (input.by !== 'owner' && given) {
    const covered = windowed ? answerFold(given) !== '' && ` ${answerFold(quoteOwn)} `.includes(` ${answerFold(given)} `) : quoteCovers(given, quoteOwn);
    agentNote = !covered;
  }
  // The incident line is the recorder's (plan puan-olay-satiri): his note alone never says what
  // happened, so an agent that passes his words also says the job, what happened and what the
  // member did not do; a general rating has no job link, so it names the job(s) it means.
  const incident = cleanIncident(input.incident, now.toISOString());
  if (input.incident && input.by === 'owner') throw new ScorecardRefused('invalid_args', 400, 'The incident line is written by the agent that records his rating, not on his own card.');
  if (input.incident && !incident) throw new ScorecardRefused('rate_needs_incident', 400, '--incident is empty: write the job, what happened and what the member did not do.');
  // His words as the note never say what happened: the agent adds the incident. Its own reading
  // already says it, so there the incident is optional.
  if (input.by !== 'owner' && given && !agentNote && !incident) {
    throw new ScorecardRefused('rate_needs_incident', 400, 'His note needs the incident beside it: add --incident "<the job, what happened, what the member did not do>" (your words, shown as yours).');
  }
  if (incident && subject === 'general' && !incident.jobs?.length) {
    throw new ScorecardRefused('rate_needs_incident', 400, 'A general rating has no job link: name the job(s) it refers to with --job "<job>".');
  }
  const project = projectRefOf(projectRoot, input.home);
  return withScorecard(projectRoot, member, (card, scope) => {
    const runKey = runKeyFor(scope, sessionKey);
    const prev = card.ratings[runKey];
    const sameCorrection = quoteTurn ? prev?.corrections?.find((c) => c.quoteTurn === quoteTurn) : undefined;
    if (quoteTurn && card.usedQuoteTurns.includes(quoteTurn) && prev?.quoteTurn !== quoteTurn && !sameCorrection) {
      throw new ScorecardRefused('quote_used', 409, 'Those words already rated another run: one quote rates one run. Ask him for this one.');
    }
    if (quoteTurn && !card.usedQuoteTurns.includes(quoteTurn)) card.usedQuoteTurns.push(quoteTurn);
    if (stars === null) {
      delete card.ratings[runKey];
      retireRunLessons(card, runKey, ALL_SLOTS);
      return { runKey, rating: null, draft: false };
    }
    const at = now.toISOString();
    // E13: an agent's words never replace the note he already has. From another turn they become a
    // correction beside it (the same turn again: that correction, nothing new); from the note's own
    // turn they are the note itself. The rating keeps the note's quote and turn either way, so a
    // resend still finds both.
    // E13 keeps HIS words; an earlier reading is the agent's own, so a new reading replaces it.
    const ownReading = prev?.noteBy === 'agent';
    const keepsNote = input.by !== 'owner' && !!given && !!prev?.note && foldNote(given) !== prev.noteFold && !ownReading;
    const correcting = keepsNote && prev!.quoteTurn !== quoteTurn;
    let correction: Correction | undefined;
    if (correcting && !sameCorrection) {
      const fold = foldNote(given!);
      if (!prev!.corrections?.some((c) => c.noteFold === fold)) {
        // His words stay where he typed them (the ledger turn `quoteTurn` points at), never copied here (v3s7civbqy).
        correction = { id: newId('co'), note: given!, noteFold: fold, ...(agentNote ? { noteBy: 'agent' as const } : {}), quoteTurn: quoteTurn!, at, ...(incident ? { incident } : {}) };
      }
    }
    // His same words sent again with a new account: that correction's incident line is the new one.
    if (sameCorrection && incident) sameCorrection.incident = incident;
    const note = keepsNote ? prev!.note! : given ?? prev?.note ?? '';
    const fold = note ? foldNote(note) : '';
    // E12: a judged rating never replaces his own stars.
    const keepOwner = !!input.judged && !!prev && !prev.judged;
    const corrections = [...(prev?.corrections ?? []), ...(correction ? [correction] : [])];
    const keepQuote = given === null && !quote;
    const rating: Rating = keepOwner ? { ...prev! } : {
      stars,
      firstAt: prev?.firstAt ?? at,
      at,
      by: input.judged ? 'super' : input.by,
      ...(quoteTurn ? { quoteTurn } : keepQuote && prev?.quoteTurn ? { quoteTurn: prev.quoteTurn } : {}),
      title: session.title,
      runAt: session.startedAt,
      status: session.status,
      project,
      via: input.via ?? (input.by === 'owner' ? 'mac' : 'super'),
      ...(input.judged ? { judged: true as const } : {}),
      ...(viaSuper || prev?.viaSuper ? { viaSuper: true as const } : {}),
      ...(subject !== 'run' ? { subject } : {}),
    };
    delete rating.note; delete rating.noteFold; delete rating.noteBy; delete rating.noteQuote; delete rating.corrections;
    if (!keepOwner) delete rating.draft;
    if (note) {
      rating.note = note; rating.noteFold = fold;
      // A new note says whose it is and what words it read; a kept one keeps both. His own restore
      // of a cleared reading (the card's Undo) puts it back as the agent's, never as his words.
      const restored = input.by === 'owner' && given !== null && input.reading ? input.reading : null;
      // An agent sending the same note text again changes nothing about whose it is (E13: his note
      // never turns into a reading an agent may later replace).
      const unchanged = input.by !== 'owner' && given !== null && !!prev?.note && fold === prev.noteFold;
      const fresh = given !== null && !unchanged;
      // Whose the note is; his words it read stay in the ledger turn `quoteTurn` names (v3s7civbqy).
      const by = fresh ? (agentNote || restored ? 'agent' : undefined) : prev?.noteBy;
      if (by) rating.noteBy = by;
    }
    if (corrections.length) rating.corrections = corrections;
    // The note's incident line: a new one replaces it, a cleared note takes it away, else it stays.
    // Words that went to a correction leave the note's line as it is (HIS_NOTE_FIELDS below).
    delete rating.incident;
    const noteIncident = !keepsNote && !sameCorrection && incident ? incident : prev?.incident;
    if (noteIncident && given !== '') rating.incident = noteIncident;
    // The same words keep their short reading across a re-rate (a stars-only change, an agent's
    // re-rate): the draft carries over done, so nothing would write it again.
    if (note && !keepOwner && prev?.gist && prev.noteFold === fold) rating.gist = prev.gist;
    let draft = false;
    let slot: string | undefined;
    if (correction) {
      // A correction's own lesson; the note's stays as it is. Words he undid are never drafted again.
      const undone = card.lessons.some((l) => l.run === runKey && l.noteFold === correction!.noteFold && l.status === 'undone');
      if (!undone) {
        correction.draft = { state: 'running', attempts: 0, at, noteFold: correction.noteFold };
        draft = true;
        slot = `c:${correction.id}`;
      }
    } else if (!keepsNote) {
      if (!note) {
        retireRunLessons(card, runKey, undefined);
      } else if (prev?.noteFold === fold && prev.draft) {
        // The same note: its draft (done, running or failed) carries over.
        rating.draft = prev.draft;
      } else {
        // A new note: the old lesson stays until the new one commits (D5). An undone lesson of the
        // same words is never drafted again.
        const undone = card.lessons.some((l) => l.run === runKey && l.slot === undefined && l.noteFold === fold && l.status === 'undone');
        if (!undone) {
          // `running` with no pid yet: "starting" for a few seconds, until the drafter marks itself.
          rating.draft = { state: 'running', attempts: 0, at, noteFold: fold };
          draft = true;
        }
      }
    }
    // E13 in one place: when an agent's words leave his note standing, the note is kept WHOLE, as
    // one unit: its text, its fold, the quote and turn it came from, and its lesson draft (running,
    // failed or done). Only stars, the correction list and the rating's own fields move.
    if (keepsNote) {
      for (const k of HIS_NOTE_FIELDS) {
        if (prev![k] === undefined) delete rating[k];
        else (rating as unknown as Record<string, unknown>)[k] = prev![k];
      }
    }
    card.ratings[runKey] = rating;
    return { runKey, rating, draft, ...(slot ? { slot } : {}), ...(keepOwner ? { keptOwnerStars: true as const } : {}) };
  }, { home: input.home })!;
}

// ─── Move ───────────────────────────────────────────────────────────────────────

export interface MoveResult {
  from: string;
  to: string;
  rating: Rating;
}

/**
 * Move one rating to what it was really about (plan serbest-puan §1): a run, a chat reply or the
 * member in general. His stars, note, corrections and first time move as they are, and the lessons
 * his note became follow it (re-bound, never re-written). The old job is left unrated. The owner's
 * step only: an agent never moves his words.
 */
export function moveRating(projectRoot: string, member: string, fromIn: string, toIn: string, opts: { home?: string; now?: Date } = {}): MoveResult {
  const from = sessionKeyOf(fromIn);
  if (!subjectOfKey(from)) throw new ScorecardRefused('invalid_args', 400, 'Name the rating to move by its key.');
  const to = toIn === 'general' ? `general:${randomBytes(4).toString('hex')}` : sessionKeyOf(toIn);
  const subject = subjectOfKey(to);
  if (!subject) throw new ScorecardRefused('invalid_args', 400, 'Move it to general, a chat reply (chat:<session>#<ms>) or a run (<source>::<runId>).');
  if (to === from) throw new ScorecardRefused('invalid_args', 400, 'It is already there.');
  if (subject === 'run' && isSuperSubject(member)) throw new ScorecardRefused('invalid_args', 400, 'Move it to general or to one of the Super\'s replies.');
  const now = opts.now ?? new Date();
  // What the new place is, read before the lock (a run's history, a chat's transcript).
  let snap: { title: string; runAt: string; status: string; viaSuper?: true };
  if (subject === 'general') {
    snap = { title: 'General', runAt: now.toISOString(), status: 'ok' };
  } else if (subject === 'chat') {
    const reply = findChatReply(projectRoot, member, chatQueryOf(to), opts.home);
    if (!reply) throw new ScorecardRefused('unknown_run', 404, 'That reply is not in this member\'s chat here.');
    snap = { title: reply.title, runAt: reply.at, status: 'ok' };
  } else {
    const found = findRun(projectRoot, member, to, opts.home);
    if (!found.run) throw new ScorecardRefused('unknown_run', 404, `No run ${to} of this member here.`);
    if (!found.rateable) throw new ScorecardRefused('run_not_rateable', 409, 'Only a finished run can be rated.');
    snap = { title: found.run.title, runAt: found.run.startedAt, status: snapshotStatus(found.run), ...(found.viaSuper ? { viaSuper: true as const } : {}) };
  }
  return withScorecard(projectRoot, member, (card, scope) => {
    const fromKey = runKeyFor(scope, from);
    const toKey = runKeyFor(scope, to);
    const prev = card.ratings[fromKey];
    if (!prev) throw new ScorecardRefused('unknown_run', 404, 'That job has no rating to move.');
    if (card.ratings[toKey]) throw new ScorecardRefused('invalid_args', 409, 'That one already has your rating: change it there, or clear it first.');
    const rating: Rating = { ...prev, title: snap.title, runAt: snap.runAt, status: snap.status };
    delete rating.subject; delete rating.viaSuper;
    // A lesson draft in flight targets the old key and writes nothing: the moved row offers Try again.
    if (rating.draft?.state === 'running') rating.draft = { ...rating.draft, state: 'failed', lastError: 'moved while its lesson was being written' };
    if (subject !== 'run') rating.subject = subject;
    if (snap.viaSuper) rating.viaSuper = true;
    delete card.ratings[fromKey];
    card.ratings[toKey] = rating;
    for (const l of card.lessons) if (l.run === fromKey) l.run = toKey;
    return { from: fromKey, to: toKey, rating };
  }, { home: opts.home })!;
}

/** A chat key's session and time, as `findChatReply` takes them. */
export function chatQueryOf(key: string): { sessionId: string; ms: number } {
  const k = sessionKeyOf(key);
  return { sessionId: k.slice(5, k.indexOf('#')), ms: Number(k.slice(k.indexOf('#') + 1)) };
}

/** A rating's status snapshot: the run's first terminal entry, never a live `waiting` or `running`. */
function snapshotStatus(s: HistorySession): string {
  if (s.request) return s.request.status;
  return s.status && TERMINAL_RUN_STATUSES.has(s.status) ? s.status : 'ok';
}

// ─── Criteria, verdicts, lessons, goal ────────────────────────────────────────────

/**
 * Plan super-yildiz D8: the Super's card has ratings and lessons only. His lasting rules about the
 * Super already live in `dreamcontext learn`; "what good looks like" lines, checks, a goal or a
 * watch list there would be a second home for them.
 */
export function refuseSuperExtra(member: string, what: string): void {
  if (isSuperSubject(member)) throw new ScorecardRefused('invalid_args', 400, `The Super's scorecard has no ${what}: your lasting rules for it are \`dreamcontext learn\` rules.`);
}

export function addCriterion(projectRoot: string, member: string, text: string, home?: string, now: Date = new Date()): string {
  refuseSuperExtra(member, 'lines');
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) throw new ScorecardRefused('invalid_args', 400, 'Write the line.');
  if (clean.length > SCORECARD_LIMITS.criterionChars) throw new ScorecardRefused('invalid_args', 400, `A line is at most ${SCORECARD_LIMITS.criterionChars} characters.`);
  return withScorecard(projectRoot, member, (card) => {
    const id = newId('cr');
    card.criteria.push({ id, text: clean, at: now.toISOString() });
    return id;
  }, { home })!;
}

export function removeCriterion(projectRoot: string, member: string, id: string, home?: string, now: Date = new Date()): void {
  withScorecard(projectRoot, member, (card) => {
    const c = card.criteria.find((x) => x.id === id && !x.removedAt);
    if (!c) throw new ScorecardRefused('unknown_criterion', 404, `No line ${id}.`);
    c.removedAt = now.toISOString();
    return true;
  }, { home });
}

/** His verdict on one check line: met, not met, or unset (null). A later check never overwrites it. */
export function setVerdict(projectRoot: string, member: string, sessionKey: string, id: string, met: boolean | null, home?: string): void {
  refuseSuperExtra(member, 'checks');
  withScorecard(projectRoot, member, (card, scope) => {
    const runKey = runKeyFor(scope, sessionKeyOf(sessionKey));
    const check = card.checks[runKey];
    if (!check) throw new ScorecardRefused('unknown_run', 404, 'That run has no check.');
    const v = check.verdicts.find((x) => x.id === id);
    if (!v) throw new ScorecardRefused('unknown_criterion', 404, `No check line ${id}.`);
    v.met = met;
    v.by = 'owner';
    delete v.why;
    return true;
  }, { home });
}

export function undoLesson(projectRoot: string, member: string, id: string, home?: string, now: Date = new Date()): Lesson {
  return withScorecard(projectRoot, member, (card) => {
    const l = card.lessons.find((x) => x.id === id);
    if (!l) throw new ScorecardRefused('unknown_lesson', 404, `No lesson ${id}.`);
    if (l.status === 'active' || l.status === 'held') {
      l.status = 'undone';
      l.undoneAt = now.toISOString();
    }
    return { ...l };
  }, { home })!;
}

export function useLesson(projectRoot: string, member: string, id: string, home?: string): Lesson {
  return withScorecard(projectRoot, member, (card) => {
    const l = card.lessons.find((x) => x.id === id);
    if (!l) throw new ScorecardRefused('unknown_lesson', 404, `No lesson ${id}.`);
    if (l.status !== 'held') throw new ScorecardRefused('invalid_args', 409, 'Only a lesson that waits can be used.');
    l.status = 'active';
    return { ...l };
  }, { home })!;
}

export interface GoalInput {
  insight: string;
  baseline?: number | null;
  target: number;
}

/** The insight's binding series and latest value in this project, or null when it is gone or not numeric. */
export function goalSeries(projectRoot: string, insight: string): { title: string; latest: number; points: SeriesPoint[]; unit: string | null } | null {
  const contextRoot = contextRootOf(projectRoot);
  let manifest;
  try { manifest = listInsights(contextRoot).find((i) => i.slug === insight); } catch { manifest = undefined; }
  if (!manifest) return null;
  let cache;
  try { cache = readCache(contextRoot, insight); } catch { cache = null; }
  if (!cache || typeof cache.latest !== 'number' || !Number.isFinite(cache.latest)) return null;
  const series = bindingSeriesOf(Array.isArray(cache.series) ? cache.series : [], manifest.binding ?? null);
  const points = (series?.points ?? []).filter((p) => typeof p.v === 'number' && Number.isFinite(p.v));
  if (points.length === 0) return null;
  return { title: manifest.title, latest: cache.latest, points, unit: cache.unit ?? null };
}

export interface GoalCandidate {
  slug: string;
  title: string;
  /** Its cached latest number, or null (never synced, or no single number). */
  latest: number | null;
  unit: string | null;
  /** It can be the main goal: a numeric latest and a dated binding series (`goalSeries`). */
  numeric: boolean;
}

/** Every insight of this project, for the one picker (D16): `numeric` marks the ones a goal can
 *  link; the goal form keeps only those, "Watch" takes any. */
export function goalCandidates(projectRoot: string): GoalCandidate[] {
  const contextRoot = contextRootOf(projectRoot);
  let all: Array<{ slug: string; title: string; unit: string | null }> = [];
  try { all = listInsights(contextRoot); } catch { all = []; }
  const out: GoalCandidate[] = [];
  for (const i of all) {
    const g = goalSeries(projectRoot, i.slug);
    if (g) { out.push({ slug: i.slug, title: g.title, latest: g.latest, unit: g.unit, numeric: true }); continue; }
    let cache;
    try { cache = readCache(contextRoot, i.slug); } catch { cache = null; }
    const latest = cache && typeof cache.latest === 'number' && Number.isFinite(cache.latest) ? cache.latest : null;
    out.push({ slug: i.slug, title: i.title, latest, unit: cache?.unit ?? i.unit ?? null, numeric: false });
  }
  return out;
}

/** The title of an insight of THIS project, sanitised (D10), or '' when it is not here. */
function titleHere(projectRoot: string, insight: string): string {
  try { return safeLabel(listInsights(contextRootOf(projectRoot)).find((i) => i.slug === insight)?.title ?? ''); } catch { return ''; }
}

export function setGoal(projectRoot: string, member: string, input: GoalInput, home?: string, now: Date = new Date()): Goal {
  refuseSuperExtra(member, 'goal');
  const g = goalSeries(projectRoot, input.insight);
  if (!g) throw new ScorecardRefused('invalid_args', 400, 'That Lab card has no number to follow here.');
  const baseline = input.baseline ?? g.latest;
  const target = input.target;
  if (!Number.isFinite(baseline) || !Number.isFinite(target)) throw new ScorecardRefused('invalid_args', 400, 'The baseline and the target are numbers.');
  if (baseline === target) throw new ScorecardRefused('invalid_args', 400, 'The target must differ from the baseline.');
  const project = projectRefOf(projectRoot, home);
  const goal: Goal = { insight: input.insight, project, baseline, target, linkedAt: now.toISOString() };
  withScorecard(projectRoot, member, (card) => {
    // D3: the previous goal is not lost, it moves into what the member watches (the owner bound it).
    const prev = card.goal;
    if (prev && isWatchSlug(prev.insight) && prev.project && isProjectKey(prev.project.key) && watchKey(prev) !== watchKey(goal)
      && !card.watch.some((w) => watchKey(w) === watchKey(prev))) {
      const title = prev.project.key === project.key ? titleHere(projectRoot, prev.insight) : '';
      card.watch.push({ insight: prev.insight, project: prev.project, title, by: 'owner', at: now.toISOString() });
    }
    card.goal = goal;
    settleWatch(card);
    return true;
  }, { home });
  return goal;
}

// ─── What the member watches (plan uye-insight-izleme C2) ─────────────────────────

export interface WatchResult {
  watch: Watch | null;
  /** It is the main goal here: nothing was written. */
  alreadyGoal?: true;
  /** Nothing changed (it was already watched, by whoever). */
  unchanged?: true;
}

/**
 * Watch one of this project's insights. Idempotent: re-adding writes nothing, except the owner
 * re-adding a member-added entry, which makes it his (`by: 'owner'`), so the member can no longer
 * remove what he asked for. The insight's existence is checked before the lock; the goal and the
 * uniqueness inside it.
 */
export function watchInsight(projectRoot: string, member: string, insight: string, by: 'owner' | 'member', home?: string, now: Date = new Date()): WatchResult {
  refuseSuperExtra(member, 'watched insights');
  if (!isWatchSlug(insight)) throw new ScorecardRefused('invalid_args', 400, `"${insight}" is not an insight slug.`);
  let manifest: { title: string } | undefined;
  try { manifest = listInsights(contextRootOf(projectRoot)).find((i) => i.slug === insight); } catch { manifest = undefined; }
  if (!manifest) throw new ScorecardRefused('unknown_insight', 404, `No Lab insight "${insight}" in this project: create it with \`dreamcontext lab create\` first.`);
  const project = projectRefOf(projectRoot, home);
  const entry: Watch = { insight, project, title: safeLabel(manifest.title), by, at: now.toISOString() };
  const key = watchKey(entry);
  let out: WatchResult = { watch: null };
  withScorecard(projectRoot, member, (card) => {
    if (card.goal && card.goal.project?.key === project.key && card.goal.insight === insight) { out = { watch: null, alreadyGoal: true }; return NO_WRITE; }
    const have = card.watch.find((w) => watchKey(w) === key);
    if (have) {
      if (by === 'owner' && have.by === 'member') { have.by = 'owner'; out = { watch: { ...have } }; return true; }
      out = { watch: { ...have }, unchanged: true };
      return NO_WRITE;
    }
    card.watch.push(entry);
    settleWatch(card);
    out = { watch: entry };
    return true;
  }, { home });
  return out;
}

/**
 * Stop watching one binding, by its key (D15): no existence check of the insight or the project,
 * so a binding whose project moved or whose insight was deleted is always removable. Absent: a
 * no-op success. A member removes only what it added (`watch_not_yours` else).
 */
export function unwatchInsight(projectRoot: string, member: string, insight: string, actor: 'owner' | 'member', projectKeyIn?: string | null, home?: string): { removed: boolean } {
  if (!isWatchSlug(insight)) throw new ScorecardRefused('invalid_args', 400, `"${insight}" is not an insight slug.`);
  const pk = projectKeyIn ?? projectKey(projectRoot);
  if (!isProjectKey(pk)) throw new ScorecardRefused('invalid_args', 400, 'A project key is 16 hex characters.');
  const key = `${pk}/${insight}`;
  let removed = false;
  withScorecard(projectRoot, member, (card) => {
    const at = card.watch.findIndex((w) => watchKey(w) === key);
    if (at < 0) {
      if (actor === 'member' && card.goal && watchKey(card.goal) === key) {
        throw new ScorecardRefused('watch_not_yours', 403, 'That is your main goal: only the owner changes it, on your Overview.');
      }
      return NO_WRITE;
    }
    if (actor === 'member' && card.watch[at].by !== 'member') {
      throw new ScorecardRefused('watch_not_yours', 403, 'The owner added that one: only he removes it, on your Overview.');
    }
    card.watch.splice(at, 1);
    removed = true;
    return true;
  }, { home });
  return { removed };
}

/** One watched insight (or the goal) as surfaces show it, read from the Lab cache only (D4). */
export interface WatchFacts {
  here: true;
  /** No longer in this project's Lab. */
  gone: boolean;
  title: string;
  /** A single number to show (`latest` is it). */
  numeric: boolean;
  latest: number | null;
  unit: string | null;
  /** Last successful sync, or null (never synced). */
  fetchedAt: string | null;
  freshness: Freshness;
  ttlMinutes: number;
  /** The last failed sync's message and time, when it failed. */
  error: string | null;
  errorAt: string | null;
  /** The binding series (numeric only), for a small line. */
  points: SeriesPoint[];
}

export type WatchRow =
  | (Watch & WatchFacts)
  | (Watch & { here: false });

export type GoalRow =
  | (Goal & WatchFacts)
  | (Goal & { here: false; title: string });

/** The cached facts of one insight of this project (never a fetch). */
export function insightFacts(projectRoot: string, insight: string, fallbackTitle: string, now: number = Date.now()): WatchFacts {
  const contextRoot = contextRootOf(projectRoot);
  let manifest;
  try { manifest = listInsights(contextRoot).find((i) => i.slug === insight); } catch { manifest = undefined; }
  const none: WatchFacts = { here: true, gone: true, title: fallbackTitle, numeric: false, latest: null, unit: null, fetchedAt: null, freshness: 'never', ttlMinutes: 0, error: null, errorAt: null, points: [] };
  if (!manifest) return none;
  let cache;
  try { cache = readCache(contextRoot, insight); } catch { cache = null; }
  const ttl = Number.isFinite(manifest.refresh?.ttl_minutes) ? manifest.refresh.ttl_minutes : 0;
  const { freshness } = insightFreshness(cache, ttl, now);
  const latest = cache && typeof cache.latest === 'number' && Number.isFinite(cache.latest) ? cache.latest : null;
  let points: SeriesPoint[] = [];
  if (latest !== null) {
    const series = bindingSeriesOf(Array.isArray(cache?.series) ? cache!.series : [], manifest.binding ?? null);
    points = (series?.points ?? []).filter((p) => typeof p.v === 'number' && Number.isFinite(p.v));
  }
  return {
    here: true, gone: false, title: safeLabel(manifest.title) || fallbackTitle,
    numeric: latest !== null, latest, unit: cache?.unit ?? manifest.unit ?? null,
    fetchedAt: cache?.fetchedAt && Number.isFinite(Date.parse(cache.fetchedAt)) ? cache.fetchedAt : null,
    freshness, ttlMinutes: ttl,
    error: cache?.error ? String(cache.error) : null,
    errorAt: cache?.error && cache.errorAt ? cache.errorAt : null,
    points,
  };
}

/**
 * The goal row and the watch rows for the page and the prompt block. Only this project's are read
 * (D9): a binding of another project is named, never valued. Rows keep the order they were bound.
 */
export function watchView(projectRoot: string, card: Pick<MemberCard, 'goal' | 'watch'>, now: number = Date.now()): { goal: GoalRow | null; watch: WatchRow[] } {
  const here = projectKey(projectRoot);
  let goal: GoalRow | null = null;
  if (card.goal && isWatchSlug(card.goal.insight) && card.goal.project) {
    goal = card.goal.project.key === here
      ? { ...card.goal, ...insightFacts(projectRoot, card.goal.insight, card.goal.insight, now) }
      : { ...card.goal, here: false, title: '' };
  }
  const watch: WatchRow[] = (card.watch ?? []).map((w) => (w.project.key === here
    ? { ...w, ...insightFacts(projectRoot, w.insight, w.title || w.insight, now) }
    : { ...w, here: false as const }));
  return { goal, watch };
}

export function clearGoal(projectRoot: string, member: string, home?: string): void {
  withScorecard(projectRoot, member, (card) => {
    if (!card.goal) return NO_WRITE;
    card.goal = null;
    return true;
  }, { home });
}

// ─── Model work state (marks before a spawn; the judge writes the result) ────────

/** Refuse a check or draft another live process is running (the route's pre-check). */
export function assertNotRunning(card: MemberCard, runKey: string, what: 'check' | 'draft'): void {
  const s = what === 'check' ? card.checks[runKey] : card.ratings[runKey]?.draft;
  if (s && isLiveRunning(s as { state: string; pid?: number; pidStart?: string; at: string })) {
    throw new ScorecardRefused('check_running', 409, what === 'check' ? 'A check of this run is running.' : 'This note\'s lesson is being written.');
  }
}

// ─── Trend ─────────────────────────────────────────────────────────────────────

export interface Trend {
  /** Average of the last 10 rated runs, to one decimal; null with no rating. */
  average: number | null;
  /** The same over the last 10 runs first rated at least 14 days ago; null when there are none. */
  before: number | null;
  /** The last 10 rated runs' stars, oldest first. */
  bars: number[];
  count: number;
}

const round1 = (n: number): number => Math.round(n * 10) / 10;

export function trendOf(card: MemberCard, now: Date = new Date()): Trend {
  const rated = Object.values(card.ratings).filter((r) => r && Number.isInteger(r.stars));
  const byRun = [...rated].sort((a, b) => (a.runAt < b.runAt ? 1 : a.runAt > b.runAt ? -1 : 0));
  const last = byRun.slice(0, 10);
  const avg = (rs: Rating[]): number | null => (rs.length ? round1(rs.reduce((s, r) => s + r.stars, 0) / rs.length) : null);
  const cutoff = now.getTime() - 14 * 86_400_000;
  const old = byRun.filter((r) => Date.parse(r.firstAt) <= cutoff).slice(0, 10);
  return { average: avg(last), before: avg(old), bars: last.map((r) => r.stars).reverse(), count: rated.length };
}

/** The length of the block the member reads (D8's warning line). */
export function ownerBlockChars(card: MemberCard): number {
  const crit = activeCriteria(card).reduce((s, c) => s + c.text.length + 3, 0);
  const les = card.lessons.filter((l) => l.status === 'active').reduce((s, l) => s + l.text.length + 3, 0);
  return crit + les;
}

// ─── The lesson commit (shared by the drafter) ────────────────────────────────────

/** The incident line a lesson shows: its words' current one on the card (the note's, or its
 *  correction's), else the one it was written with. */
export function lessonIncident(card: Pick<MemberCard, 'ratings'>, l: Pick<Lesson, 'run' | 'slot' | 'incident'>): Incident | undefined {
  const r = card.ratings[l.run];
  const live = !r ? undefined : l.slot?.startsWith('c:') ? r.corrections?.find((c) => c.id === l.slot!.slice(2))?.incident : r.incident;
  return live ?? l.incident;
}

/** One line of an incident: the job(s), then what happened (its writer is labelled apart). */
export function incidentLine(i: Incident): string {
  return `${i.jobs?.length ? `${i.jobs.join(', ')} · ` : ''}${i.text}`;
}

/** D5 + D7 in one: the run's previous lesson replaced, the new one active or held. */
/**
 * `ruleFlags` (the Super's draft, plan super-yildiz D7): `rule:<id>` a lesson that contradicts or
 * narrows one of his rules, `dup:<id>` one that only repeats it. Either holds the lesson out of
 * the prompt, like a risk flag: it never touches the rule.
 */
export function commitLesson(card: MemberCard, runKey: string, text: string, noteFold: string, now: Date, slot?: string, incident?: Incident, ruleFlags: readonly string[] = []): Lesson {
  retireRunLessons(card, runKey, slot);
  const flags = [...ruleFlags, ...amendmentRisks('', text)];
  const lesson: Lesson = {
    id: newId('le'), text, run: runKey, noteFold, at: now.toISOString(),
    status: flags.length ? 'held' : 'active', ...(flags.length ? { flags } : {}), ...(slot ? { slot } : {}),
    ...(incident ? { incident } : {}),
  };
  card.lessons.push(lesson);
  return lesson;
}


// ─── The Telegram request (W3 C10) ─────────────────────────────────────────────

/**
 * Give this run's result message its stars: one `TgAsk` per run, with the run's own `endedAt`, so
 * every Telegram path reads the Mac's clock. Null (the message goes without stars, as before) when
 * the run asks nothing (E1), already has a request or a rating, its member is gone or not this
 * Mac's, or the card cannot be written. Never throws.
 */
export function attachTelegramAsk(
  projectRoot: string, member: string, sessionKey: string, to: { botId: number; chatId: number },
  opts: { home?: string; now?: Date } = {},
): { askId: string; runKey: string; endedAt: string } | null {
  try {
    const parts = splitSessionKey(sessionKey);
    if (!parts) return null;
    const facts = requestFacts(contextRootOf(projectRoot), parts.source, parts.runId, opts.home);
    if (!facts || !facts.eligible) return null;
    const at = (opts.now ?? new Date()).toISOString();
    return withScorecard(projectRoot, member, (card, scope) => {
      const runKey = runKeyFor(scope, sessionKey);
      if (card.telegramAsks[runKey] || card.ratings[runKey]) return NO_WRITE;
      const askId = randomBytes(8).toString('hex');
      card.telegramAsks[runKey] = { askId, botId: String(to.botId), chatId: String(to.chatId), endedAt: facts.endedAt, notePromptIds: [], at };
      return { askId, runKey, endedAt: facts.endedAt };
    }, { home: opts.home }) ?? null;
  } catch {
    return null;
  }
}

/** The sent message's id on its request; returns the run's stars when he rated it meanwhile (the
 *  sender redraws them), else null. Never throws. */
export function setTelegramMessage(projectRoot: string, member: string, runKey: string, messageId: number, home?: string): number | null {
  try {
    return withScorecard(projectRoot, member, (card) => {
      const ask = card.telegramAsks[runKey];
      if (!ask) return NO_WRITE;
      ask.messageId = messageId;
      return card.ratings[runKey]?.stars ?? null;
    }, { home }) ?? null;
  } catch {
    return null;
  }
}
