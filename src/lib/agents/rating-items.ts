import type { Incident, Lesson, MemberCard, NoteGist, Rating } from './scorecard.js';

/** A draft older than this is no longer being written: `RUNNING_MAX_MS` of scorecard.ts (held equal
 *  by a test), kept here so the memory index and the hook never load the scorecard store. */
export const DRAFT_RUNNING_MAX_MS = 2 * 30_000 + 60_000;

/**
 * ONE reading of a card's ratings (plan puan-hafiza D2, D5, D6): every rated piece of words (a
 * rating's note, and each correction added beside it) as one item, with where its lesson stands.
 * The owner block, the memory's `example` records and the sleep packet all read their lines from
 * here, so the three never disagree about what a rating says. Pure: reads the card it is given.
 */

/** What the owner thought of it, from the stars alone: <=2 wrong, 3 mixed, >=4 right. */
export type Verdict = 'wrong' | 'mixed' | 'right';

export function verdictOf(stars: number): Verdict {
  return stars <= 2 ? 'wrong' : stars >= 4 ? 'right' : 'mixed';
}

/** The words an agent reads for a verdict. */
export const VERDICT_LABEL: Record<Verdict, string> = { wrong: 'not liked', mixed: 'mixed', right: 'liked' };

/**
 * Where the item's words stand:
 *  - `lesson`: an active lesson carries them (already in the block's lessons);
 *  - `dup`: the lesson was held because it only repeats a rule of his (`dup:<id>`): the broken rule;
 *  - `note`: words with no lesson (its draft failed, ended with none, or the words changed since);
 *  - `hidden`: nothing is shown: the lesson is being written, was undone by him, was held as
 *    contradicting a rule (`rule:<id>`, rules win) or for a risk.
 */
export type ItemState = 'lesson' | 'dup' | 'note' | 'hidden';

export interface RatedItem {
  /** The card's run key. */
  runKey: string;
  /** Absent: the rating's own note; `c:<id>`: a correction's. */
  slot?: string;
  stars: number;
  verdict: Verdict;
  /** The run's title (one line). */
  title: string;
  /** The day of the work it rates (YYYY-MM-DD). */
  day: string;
  /** When the words were written (ISO). */
  at: string;
  /** When the rating was first given (ISO). */
  firstAt: string;
  by: Rating['by'];
  /** The owner's own words, raw: his note, or his quote when the note is an agent's reading. Sleep
   *  and the scorecard read them; an agent's prompt never does (rule v3s7civbqy): it reads `gist`. */
  ownerWords: string;
  /** His note read short (one indirect sentence), when written for these very words; '' else. */
  gist: string;
  /** The recording agent's reading: its incident line and, when the note is its own, that note. */
  reading: string;
  /** The recorder's display name, when a reading has one. */
  readingBy: string;
  /** The note is an agent's reading (`noteBy: agent`): its words are never his. */
  noteByAgent: boolean;
  quoteTurn?: string;
  state: ItemState;
  /** Why a `hidden` item is hidden. */
  why?: 'drafting' | 'undone' | 'rule' | 'risk';
  /** The lesson's text (state `lesson` or `dup`). */
  lesson: string;
  /** The rule ids a `dup:`/`rule:` flag names. */
  rules: string[];
}

const dayOf = (iso: string | undefined): string => (typeof iso === 'string' && /^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : '');

function readingOf(incident: Incident | undefined, note: string, noteByAgent: boolean): { text: string; by: string } {
  const parts: string[] = [];
  if (incident?.text?.trim()) parts.push(`${incident.jobs?.length ? `${incident.jobs.join(', ')} · ` : ''}${incident.text.trim()}`);
  if (noteByAgent && note.trim() && !parts.some((p) => p.includes(note.trim()))) parts.push(note.trim());
  return { text: parts.join(' / '), by: incident?.byName?.trim() || incident?.by || '' };
}

function stateOf(lessons: Lesson[], noteFold: string, drafting: boolean): { state: ItemState; lesson: string; rules: string[]; why?: RatedItem['why'] } {
  if (drafting) return { state: 'hidden', lesson: '', rules: [], why: 'drafting' };
  const latest = lessons.reduce<Lesson | null>((a, l) => (!a || l.at > a.at ? l : a), null);
  if (!latest) return { state: 'note', lesson: '', rules: [] };
  const flags = latest.flags ?? [];
  const rules = flags.filter((f) => /^(dup|rule):/.test(f)).map((f) => f.slice(f.indexOf(':') + 1));
  if (latest.status === 'active') return { state: 'lesson', lesson: latest.text.trim(), rules };
  if (latest.status === 'held') {
    // Only a lesson that does nothing but repeat a rule is shown, as the rule it broke; a
    // contradiction (rules win) or a risk flag keeps it out until the owner says Use.
    const dupOnly = flags.length > 0 && flags.every((f) => f.startsWith('dup:'));
    if (dupOnly) return { state: 'dup', lesson: latest.text.trim(), rules };
    return { state: 'hidden', lesson: '', rules, why: flags.some((f) => f.startsWith('rule:')) ? 'rule' : 'risk' };
  }
  // Undone by him: those words never come back. Words changed since (a new note whose draft gave
  // nothing) are new words and show.
  if (latest.status === 'undone' && latest.noteFold === noteFold) return { state: 'hidden', lesson: '', rules: [], why: 'undone' };
  return { state: 'note', lesson: '', rules: [] };
}

/** The label a rated piece of work shows to an agent and in a memory record. A chat rating's title
 *  is the owner's message it replied to, so it never shows (rule v3s7civbqy): a neutral label does. */
export const CHAT_TITLE = 'a chat with him';
export function shownTitle(runKey: string, r: Pick<Rating, 'title' | 'subject'>): string {
  if (r.subject === 'chat' || /(^|\/)chat:/.test(runKey)) return CHAT_TITLE;
  return typeof r.title === 'string' ? r.title.trim() : '';
}

function drafting(d: { state: string; at: string } | undefined, nowMs: number): boolean {
  if (!d || d.state !== 'running') return false;
  const at = Date.parse(d.at);
  return Number.isFinite(at) && nowMs - at <= DRAFT_RUNNING_MAX_MS;
}

/** Every rated item of the card, newest words first. Stars-only ratings (no words, no reading)
 *  are left out: there is nothing to learn from them but the stars, which the job block carries. */
export function ratedItems(card: MemberCard | null, nowMs: number = Date.now(), keep: (runKey: string) => boolean = () => true): RatedItem[] {
  if (!card) return [];
  const out: RatedItem[] = [];
  for (const [runKey, r] of Object.entries(card.ratings)) {
    if (!r || typeof r !== 'object' || !Number.isFinite(r.stars) || !keep(runKey)) continue;
    const base = {
      runKey, stars: r.stars, verdict: verdictOf(r.stars), title: shownTitle(runKey, r),
      day: dayOf(r.runAt) || dayOf(r.at), firstAt: r.firstAt || r.at, by: r.by,
    };
    const slots: Array<{ slot?: string; note: string; noteFold: string; noteBy?: 'agent'; noteQuote?: string; incident?: Incident; at: string; quoteTurn?: string; draft?: { state: string; at: string }; gist?: NoteGist }> = [
      { note: r.note ?? '', noteFold: r.noteFold ?? '', noteBy: r.noteBy, noteQuote: r.noteQuote, incident: r.incident, at: r.at, quoteTurn: r.quoteTurn, draft: r.draft, gist: r.gist },
      ...(r.corrections ?? []).map((c) => ({ slot: `c:${c.id}`, note: c.note, noteFold: c.noteFold, noteBy: c.noteBy, noteQuote: c.noteQuote, incident: c.incident, at: c.at, quoteTurn: c.quoteTurn, draft: c.draft, gist: c.gist })),
    ];
    for (const s of slots) {
      const noteByAgent = s.noteBy === 'agent';
      const ownerWords = (noteByAgent ? s.noteQuote ?? '' : s.note).trim();
      const reading = readingOf(s.incident, s.note, noteByAgent);
      if (!ownerWords && !reading.text) continue;
      const lessons = card.lessons.filter((l) => l.run === runKey && l.slot === s.slot);
      const st = stateOf(lessons, s.noteFold, drafting(s.draft, nowMs));
      out.push({
        ...base, ...(s.slot ? { slot: s.slot } : {}), at: s.at || r.at, ownerWords, reading: reading.text, readingBy: reading.by,
        gist: s.gist && s.gist.noteFold === s.noteFold && typeof s.gist.text === 'string' ? s.gist.text.trim() : '',
        noteByAgent, ...(s.quoteTurn ? { quoteTurn: s.quoteTurn } : {}), ...st,
      });
    }
  }
  return out.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}

/** One line of data: control characters, frame-marker lookalikes (`---`) and block tags removed,
 *  cut to `max` characters. Every rating text an agent reads goes through it. */
export function dataLine(v: string, max: number): string {
  const flat = v.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/-{3,}|[\u2014\u2015\u2500]{2,}/g, ' ')
    .replace(/<\s*\/?\s*(owner-block|watch-block|ratings-block)/gi, '$1')
    .replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}
