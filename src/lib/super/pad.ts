/**
 * The agenda notepad keeps itself true (owner 2026-10-27: "the agenda goes stale" — a job
 * finished before noon and its Now line stayed until he asked). Two structural rules, pure, run
 * on every write of the record (`writeSuper`) and when an event batch is written:
 *
 * - A line linked to a job (`for`: a child's session id) is NEVER closed by its job ending
 *   (2026-12-02, a teammate: "bu aradaki iş bitmedi daha aslında bitmiş gibi kapatıyo"; "put the
 *   pictures on this Mac" went to Done when its job ended, the pictures not there yet). A job
 *   ending is not the owner's outcome: the line stays in Now, marked (`by: 'auto'`, `why`), and
 *   the super is told to close it (`note done`) or keep it (`note keep`, which unlinks it:
 *   the work goes on past that job). Left alone, it folds stale like a jobless line. The mark
 *   goes when the job works again. ONE case closes by itself (2026-12-24, a teammate: "finished jobs
 *   stay under Up next"): the record shows that the job's result reached its place with nothing left
 *   unchecked AND that the owner was told it (`padToldAt`), so nobody has anything left to do. A
 *   marked line the super left alone is asked about again each new day, never only once; kept, it
 *   says what is left (`note keep --left`). A line the owner moved by hand (`by: 'owner'`) is never moved
 *   by the server again; a line the super moved itself (`note done`) is its own. A Done line
 *   closed by an older build (`section: 'done'`, `by: 'auto'`) still comes back with its job.
 * - A Now line with NO job behind it that has not changed for PAD_STALE_MS is stale: the card
 *   folds it (nothing is deleted, the owner closes it there), `super state` flags it and the super
 *   is told ONCE to keep or close it.
 * - A Waiting line of the Super's from an earlier day is UNCONFIRMED (owner 2026-11-26: "madem
 *   benden beklenen bir şey yok neden waiting on you 13 tane şey var"): it is not counted as
 *   waiting on him anywhere (`padAwaitsOwner`) until the Super confirms it today (`note keep`),
 *   and the super is asked about it once every new day, never once for good.
 * - A Waiting line about a running job (`then: 'waiting'`, owner 2026-11-27: "henüz bitmeyen iş
 *   waiting on you'da duruyor") is what he does once that job ends: it is a Now line about the job
 *   while the job runs (never waiting on him), and moves to Waiting by itself when it ends.
 * - A line about a job replaces its unlinked twin; an answered question closes the Waiting line
 *   about it (`padAbout`).
 * - A new day: a Done line from before today drops off by itself (owner 2026-10-28: yesterday's
 *   results still sat on the card as today's) into its day file (pad-archive.ts), his included.
 * - A line the owner wrote himself (`ownerLine`) is his: none of these rules acts on it.
 *
 * Every auto move and every stale line is told to the super once, in the next event batch
 * (`padNotice`), so it can reverse a wrong move (`note keep` / `note add`); the owner sees the
 * move on the card and can put it back with one press.
 */
import { MAX_PAD_REFS, MSG_REF_RE, PAD_STALE_MS, type PadAutoWhy, type PadRef, type PadStatus, type SuperPadItem, type SuperState } from './types.js';
import { padKeepLine, type EventForm } from './event-rules.js';
import { openDebts } from './owed.js';
import { reached, type WhereTarget } from './where.js';

const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/** A line the owner wrote himself: no automatic rule acts on it (never moved, twin-removed,
 *  answer-closed, folded stale, told about, or cleared by `note clear`). The Super's explicit
 *  note commands still change it. */
export function ownerLine(p: Pick<SuperPadItem, 'author'>): boolean {
  return p.author === 'owner';
}

/** A line's `refs` as stored: valid pairs only (a six-character ref, a finite non-negative
 *  time), oldest first, at most `max` (the oldest go). Undefined when none is left. */
export function cleanPadRefs(raw: unknown, max: number = MAX_PAD_REFS): PadRef[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: PadRef[] = [];
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue;
    const { ref, at } = r as Record<string, unknown>;
    if (typeof ref !== 'string' || !MSG_REF_RE.test(ref)) continue;
    if (typeof at !== 'number' || !Number.isFinite(at) || at < 0) continue;
    out.push({ ref, at });
  }
  out.sort((a, b) => a.at - b.at);
  const kept = out.length > max ? out.slice(out.length - max) : out;
  return kept.length ? kept : undefined;
}

/**
 * ajanda-filtre C1: the owner message `pair` moved the work of the line `note` (by id), or of
 * every line `for` the child `child`. Appended inside the caller's write; an identical pair
 * already on a line is skipped (a retried call), the same words in another turn are a new pair.
 */
export function linkLineRef(s: Pick<SuperState, 'pad'>, target: { note?: string; child?: string }, pair: PadRef): void {
  if (!s.pad || !MSG_REF_RE.test(pair.ref) || !Number.isFinite(pair.at)) return;
  const hit = (p: SuperPadItem) => (target.note !== undefined && p.id === target.note) || (target.child !== undefined && p.for === target.child);
  s.pad = s.pad.map((p) => {
    if (!hit(p)) return p;
    const have = p.refs ?? [];
    if (have.some((r) => r.ref === pair.ref && r.at === pair.at)) return p;
    return { ...p, refs: cleanPadRefs([...have, pair]) };
  });
}

/** A line's status, of five (types.ts PAD_STATUSES), from its stored section and stage. */
export function padStatus(p: Pick<SuperPadItem, 'section' | 'stage'>): PadStatus {
  if (p.section === 'done') return 'done';
  if (p.section === 'waiting') return 'waiting';
  return p.stage === 'todo' ? 'not-started' : p.stage === 'almost' ? 'almost-done' : 'in-progress';
}

/** `p` in `status`, stamped `now` (every change is an update, a stage-only one included). Pure:
 *  `by`, `why` and `toldAt` are the caller's. */
export function withPadStatus(p: SuperPadItem, status: PadStatus, now: number): SuperPadItem {
  const { stage: _s, ...rest } = p;
  const section = status === 'done' ? 'done' : status === 'waiting' ? 'waiting' : 'now';
  const stage = status === 'not-started' ? 'todo' as const : status === 'almost-done' ? 'almost' as const : undefined;
  return { ...rest, section, ...(stage ? { stage } : {}), at: now };
}

/** Why the job a line is about is over, or null while it still runs (or waits). */
export function padJobOver(s: Pick<SuperState, 'children'>, sid: string): PadAutoWhy | null {
  if (!own(s.children, sid)) return 'gone';
  const ch = s.children[sid];
  if (ch.endedAt !== undefined) return 'ended';
  if (ch.row === 'done') return 'done';
  if (ch.row === 'gone') return 'gone';
  return null;
}

/** The super keeps or restages a line whose job is over: the work goes on past that job, so the
 *  line is no longer tied to it (else the next write would mark it again and tell it again). Only
 *  a Now line: a Waiting or Done line is never marked. A line whose job still runs keeps its link. Pure. */
export function unlinkIfJobOver<T extends Pick<SuperPadItem, 'section' | 'for' | 'then'>>(s: Pick<SuperState, 'children'>, p: T): T {
  if (p.section !== 'now' || !p.for || !padJobOver(s, p.for)) return p;
  const { for: _f, then: _t, ...rest } = p;
  return rest as T;
}

type Settled = { told: number } | 'telling' | null;

/** What ONE job that ended shows about its own last finish. `told`: it reached `target`, named
 *  nothing unchecked, and the owner was told it then. `telling`: only the telling is missing (its
 *  debt is open). Null: the record does not show it. */
function finishProven(s: SuperState, sid: string, target: WhereTarget): Settled {
  const ch = s.children[sid];
  const end = ch.finishedAt;
  if (end === undefined || !padJobOver(s, sid)) return null;
  // Else it went back to work after that finish and never finished again (it died, or was closed).
  const lastFinish = (at: number) => at >= Math.max(end, ch.workingSince ?? 0);
  const open = openDebts(s).filter((d) => d.child === sid);
  const done = ch.outcome;
  // Something else of it is still owed, or a result newer (or older) than the one on record.
  if (open.some((d) => d.kind !== 'result' || d.item !== done?.item)) return null;
  let told: number | undefined;
  if (done) {
    if (!lastFinish(done.doneAt) || done.unchecked || !reached(target, done.at)) return null;
    if (open.length) return 'telling';
    told = done.told;
  } else {
    // A job that ended before `outcome` was kept: its target with no step debt was reached (a done
    // short of it always opened one), and the telling is the closed debt of a done still on record.
    const debts = (s.owed ?? []).filter((d) => d.child === sid);
    if (!ch.target || debts.some((d) => d.kind === 'step')) return null;
    told = debts.find((d) => d.kind === 'result' && d.closed?.by === 'mark' && d.closed.at >= end
      && s.queue.some((q) => q.id === d.item && q.kind === 'done' && !q.partial && lastFinish(q.createdAt)))?.closed?.at;
  }
  if (told === undefined || told < end || s.queue.some((q) => q.sessionId === sid && q.state !== 'done')) return null;
  return { told };
}

/** Whether nobody has anything left to do on the job of a line: its own finish shows it, or the
 *  finish of the job that carried out its last step (`delegate --step`). Pure. */
function jobSettled(s: SuperState, sid: string): Settled {
  if (!own(s.children, sid) || !padJobOver(s, sid)) return null;
  const ch = s.children[sid];
  const steps = (s.owed ?? []).filter((d) => d.child === sid && d.kind === 'step');
  const carriers = Object.values(s.children).filter((o) => o.sessionId !== sid && steps.some((d) => d.id === o.step));
  // Another agent still works on its last step or on the same task; or something of it is owed.
  if (carriers.some((o) => !padJobOver(s, o.sessionId))) return null;
  if (ch.task && Object.values(s.children).some((o) => o.sessionId !== sid && o.task === ch.task && !padJobOver(s, o.sessionId))) return null;
  if (openDebts(s).some((d) => d.child === sid && d.kind !== 'result')) return null;
  // No target named: only a result he can already use (live, or seen on the device) is its end.
  const mine = finishProven(s, sid, ch.target ?? 'live');
  if (mine) return mine;
  if (s.queue.some((q) => q.sessionId === sid && q.state !== 'done')) return null;
  for (const d of steps) {
    if (d.closed?.by !== 'done') continue;
    for (const o of carriers) {
      const r = o.step === d.id ? finishProven(s, o.sessionId, d.target ?? 'live') : null;
      if (r) return r !== 'telling' && openDebts(s).some((x) => x.child === sid) ? 'telling' : r;
    }
  }
  return null;
}

/** When the owner was told the result of the job this line is about, and nothing is left of it:
 *  the line closes by itself, as of then. Undefined = the record does not show it. Pure. */
export function padToldAt(s: SuperState, p: Pick<SuperPadItem, 'for' | 'then'>): number | undefined {
  const r = p.for && p.then !== 'waiting' ? jobSettled(s, p.for) : null;
  return r && r !== 'telling' ? r.told : undefined;
}

/** The super may close this line (`note done`, `note status done`) only by saying what is now
 *  true for him (`--reached`): it is tied to a job, and a job ending, even a clean one, is not the
 *  owner's outcome (2026-12-03, Acme: a child reported "it cannot be done", the super closed its
 *  line with the job in one breath). A line already Done needs nothing. Pure. */
export function padDoneNeedsReached(p: Pick<SuperPadItem, 'section' | 'for'>): boolean {
  return p.section !== 'done' && !!p.for;
}

/** The start of `now`'s day, local time (the owner's day, on his machine). */
export function padDayStart(now: number): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** A Waiting line of the Super's not confirmed today: written, moved or kept (`note keep`) on an
 *  earlier day. What he was to do yesterday has often been done or replaced, so it waits on him
 *  only once the Super keeps it again today. His own lines are never this. */
export function padUnconfirmed(p: Pick<SuperPadItem, 'section' | 'at' | 'author'>, now: number): boolean {
  return !ownerLine(p) && p.section === 'waiting' && p.at < padDayStart(now);
}

/** Does this line wait on the owner right now? A Waiting line, his own or one the Super wrote or
 *  confirmed today. The ONE rule every count of "waiting on you" reads (the card, the phone,
 *  Telegram); mirrored in dashboard superHandover.ts `superNotepad`. */
export function padAwaitsOwner(p: Pick<SuperPadItem, 'section' | 'at' | 'author'>, now: number): boolean {
  return p.section === 'waiting' && !padUnconfirmed(p, now);
}

/** A line nobody has touched for PAD_STALE_MS and no job keeps true (one with no job, or one the
 *  owner put back by hand: the server no longer moves it, so only this flag can): a Now line. An
 *  unconfirmed Waiting line (`padUnconfirmed`) is stale from the day's start, job or not. */
export function padStale(p: SuperPadItem, now: number): boolean {
  if (padUnconfirmed(p, now)) return true;
  if (ownerLine(p)) return false;
  // A job keeps its line true only while it runs: once it ended (`by: 'auto'`) or the owner put
  // the line back, nothing moves it by itself.
  if (p.for && p.by !== 'owner' && p.by !== 'auto') return false;
  if (now - p.at < PAD_STALE_MS) return false;
  return p.section === 'now';
}

/** A Done line from an earlier day that the server drops: its day is over. His own lines and his
 *  moves too: the store keeps every dropped Done line whole in its day file (pad-archive.ts). */
export function padRolledOff(p: SuperPadItem, now: number): boolean {
  return p.section === 'done' && p.at < padDayStart(now);
}

/** The job is plainly running again: a row that is only cleared for a moment (a gone child
 *  starting again) is not, so a closed line never flips back and forth. */
const WORKS = new Set(['working', 'asking', 'waiting', 'stuck']);

/** The line of a job that is over, closed by the server: its result was told and nothing is left.
 *  Stamped when he was told, so an old one goes to that day, never to today's Done. */
function closedAsTold(p: SuperPadItem, told: number): SuperPadItem {
  const { toldAt: _t, askedAt: _a, stage: _s, left: _l, ...rest } = p;
  return { ...rest, section: 'done', at: Math.max(told, p.bornAt ?? 0), by: 'auto', why: 'told' };
}

/** Close linked lines whose result was told with nothing left, mark the others whose job ended
 *  (they stay where they are), move Waiting-after-the-job lines,
 *  and drop an earlier day's Done lines. Mutates `s`; true
 *  when the pad changed. */
export function settlePad(s: SuperState, now = Date.now()): boolean {
  const pad = s.pad;
  if (!pad?.length) return false;
  const stay: SuperPadItem[] = [];
  const moved: SuperPadItem[] = [];
  let dropped = false;
  let marked = false;
  for (const p of pad) {
    if (padRolledOff(p, now)) { dropped = true; continue; }
    if (!p.for || p.by === 'owner' || ownerLine(p)) { stay.push(p); continue; }
    const over = padJobOver(s, p.for);
    const told = p.section === 'now' && over ? padToldAt(s, p) : undefined;
    if (told !== undefined) {
      moved.push(closedAsTold(p, told));
    } else if (p.section === 'now' && over && p.then === 'waiting') {
      // What he does once the job ends is his now: Waiting, stamped now (so it counts today).
      const { toldAt: _t, askedAt: _a, stage: _s, ...rest } = p;
      moved.push({ ...rest, section: 'waiting', at: now, by: 'auto', why: over });
    } else if (p.section === 'waiting' && p.then === 'waiting' && p.by === 'auto' && !over && WORKS.has(s.children[p.for]?.row ?? '')) {
      // Its job works again: the line waits on the job again, not on him.
      const { by: _b, why: _w, toldAt: _t, askedAt: _a, ...rest } = p;
      moved.push({ ...rest, section: 'now', at: now });
    } else if (p.section === 'now' && over && p.by !== 'auto') {
      // Its job ended: the line STAYS in Now, marked, stamped now (its stale clock starts here).
      // Only the super, who knows whether the owner's outcome is reached, closes it.
      const { toldAt: _t, askedAt: _a, ...rest } = p;
      stay.push({ ...rest, at: now, by: 'auto', why: over });
      marked = true;
    } else if (p.section === 'now' && p.by === 'auto' && !over && WORKS.has(s.children[p.for]?.row ?? '')) {
      // Its job works again: the mark goes, the line is the job's again.
      const { by: _b, why: _w, toldAt: _t, askedAt: _a, ...rest } = p;
      stay.push({ ...rest, at: now });
      marked = true;
    } else if (p.section === 'done' && p.by === 'auto' && !over && WORKS.has(s.children[p.for]?.row ?? '')) {
      // Its job works again (the super sent it more): the line is true in Now again.
      const { by: _b, why: _w, toldAt: _t, askedAt: _a, ...rest } = p;
      moved.push({ ...rest, section: 'now', at: now });
    } else {
      stay.push(p);
    }
  }
  if (!moved.length && !dropped && !marked) return false;
  s.pad = [...stay, ...moved];
  return true;
}

/** What the super must hear about its pad in the next event batch: each auto move and each stale
 *  line not yet told. Once: a stale line it left alone rests folded on the card. An unconfirmed
 *  Waiting line, and a line whose job ended, is asked about once per DAY until it is settled.
 *  Empty = nothing. */
export function padNotice(s: Pick<SuperState, 'pad'> & Partial<SuperState>, now = Date.now(), form: EventForm = 'full'): { lines: string[]; ids: string[] } {
  const lines: string[] = [];
  const ids: string[] = [];
  for (const p of s.pad ?? []) {
    if (ownerLine(p) || (p.section === 'done' && p.why === 'told')) continue;
    // Its line closes by itself once he is told the result (its own debt sees to that).
    if (p.by === 'auto' && p.section === 'now' && p.for && s.children && s.queue && jobSettled(s as SuperState, p.for) === 'telling') continue;
    const told = p.toldAt !== undefined && p.toldAt >= p.at && (!(padUnconfirmed(p, now) || (p.by === 'auto' && p.section === 'now')) || p.toldAt >= padDayStart(now));
    if (p.by === 'auto' && p.section === 'waiting' && p.then === 'waiting' && !padUnconfirmed(p, now) && !told) {
      lines.push(`- note=${p.id} moved Now -> Waiting by itself: its job (child=${p.for}) is ${p.why}, so it now waits on him. Line: "${p.text}"`);
      ids.push(p.id);
    } else if (p.by === 'auto' && p.section === 'now' && !told) {
      lines.push(`- note=${p.id}: its job (child=${p.for}) is ${p.why}, and the line stays in Now: a job ending is not his outcome. Reached what the line says, checked where he would see it (e.g. the files really on his Mac)? \`dreamcontext super note done ${p.id} --reached "<what is true for him now>"\`. Something left? \`dreamcontext super note keep ${p.id} --left "<what is left, who does it>"\` (he reads it under the line; no longer tied to that job). Line: "${p.text}"`);
      ids.push(p.id);
    } else if (p.by === 'auto' && p.section === 'done' && !told) {
      lines.push(p.why === 'answered'
        ? `- note=${p.id} moved Waiting -> Done by itself: he answered the question it is about. Line: "${p.text}"`
        : `- note=${p.id} moved Now -> Done by itself: its job (child=${p.for}) is ${p.why}. Line: "${p.text}"`);
      ids.push(p.id);
    } else if (padUnconfirmed(p, now) && !told) {
      lines.push(`- note=${p.id} has stood in Waiting since an earlier day and no longer counts as waiting on him until you confirm it today. Line: "${p.text}"`);
      ids.push(p.id);
    } else if (padStale(p, now) && !told) {
      lines.push(`- note=${p.id} has stood in ${p.section === 'now' ? 'Now' : 'Waiting'} unchanged for ${Math.floor((now - p.at) / 60_000)} min and nothing moves it by itself. Line: "${p.text}"`);
      ids.push(p.id);
    }
  }
  if (!lines.length) return { lines, ids };
  return {
    lines: [
      '[agenda] The owner reads these lines on his agenda card:',
      ...lines,
      padKeepLine(form),
    ],
    ids,
  };
}

/** The words that carry a line's meaning: no digits, no short fillers. */
function padWords(text: string): Set<string> {
  return new Set(text.toLocaleLowerCase('tr').split(/[^\p{L}]+/u).filter((w) => w.length >= 4));
}

/** Do these two say the same thing? At least 3 shared words, 60 % of the shorter one's. */
export function padAbout(a: string, b: string): boolean {
  const x = padWords(a);
  const y = padWords(b);
  const shared = [...x].filter((w) => y.has(w)).length;
  return shared >= 3 && shared >= 0.6 * Math.min(x.size, y.size);
}

/** A line the super wrote freehand and nothing else keeps true. */
const unlinked = (p: SuperPadItem) => !p.for && p.by !== 'owner' && !ownerLine(p);

/** A job's line arrives: its older unlinked twin in Now goes, the new line says the same. A
 *  Waiting line is his and a stale one rests folded: neither is deleted on a likeness. Pure. */
export function withoutTwins(pad: readonly SuperPadItem[], text: string, now = Date.now()): SuperPadItem[] {
  return pad.filter((p) => ownerLine(p) || !(unlinked(p) && p.section === 'now' && !padStale(p, now) && padAbout(p.text, text)));
}

/** He answered this question: the Waiting line about it moves to Done (seen on the card, told to
 *  the super, reversible). Mutates `s`. */
export function closeAnswered(s: SuperState, question: string, now = Date.now()): void {
  if (!s.pad || !question) return;
  s.pad = s.pad.map((p) => (unlinked(p) && p.section === 'waiting' && padAbout(p.text, question)
    ? { ...p, section: 'done' as const, at: now, by: 'auto' as const, why: 'answered' as const } : p));
}

/** Stamp the lines a delivered batch told the super about. Mutates `s`. */
export function markPadTold(s: SuperState, ids: readonly string[], now = Date.now()): void {
  if (!ids.length || !s.pad) return;
  const set = new Set(ids);
  const since = (p: SuperPadItem) => [p.askedAt, p.toldAt].find((x) => x !== undefined && x >= p.at);
  s.pad = s.pad.map((p) => (set.has(p.id) ? { ...p, toldAt: Math.max(now, p.at), askedAt: since(p) ?? Math.max(now, p.at) } : p));
}
