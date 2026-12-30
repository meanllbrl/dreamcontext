/**
 * One job of one person in one thread (izin-varsayilan C6, C8, C9). Pure: what a job's yes opens,
 * when it is over, and how a press of his is written on it. The job IS the request that started it
 * (`RoomRequest.job`); only the runner writes it.
 *
 * Two directions are told apart. `message`: the person's own words going in to the agent that
 * already works on it. `answer`: what the agent says back, which is the one that lets data out.
 */
import { DOMAIN_IDS, covers, failedCheck, onceOf, reaches, stateOf, type Check, type DomainId, type GatePerson, type MessageDomain, type Yes } from './domains.js';

/** How long a job with nothing written in it stays one. */
export const JOB_KEEP_MS = 3 * 24 * 3_600_000;
/** The words of a job kept for the judge that names it. */
export const JOB_TEXT_MAX = 1_500;

export interface RoomJob {
  /** What the person asked for, and the agent's last answer in it that reached the thread. */
  asked: string;
  last?: string;
  /** The last message or answer in it. */
  touched: number;
  /** His Decline on something that continues it. */
  ended?: number;
  /** His press: when, and what the pressed cards named, each with the time of its press. */
  yes?: { at: number; open: Partial<Record<MessageDomain, number>> };
}

/** The request a job stands on, as the two readers need it. */
export interface JobRoot { job?: RoomJob; yes?: Yes; check?: Check }
export type JobPerson = GatePerson & { since: number | null };

export const cutText = (s: string): string => (s.length > JOB_TEXT_MAX ? `${s.slice(0, JOB_TEXT_MAX - 1)}…` : s);

/** Ordinary work information: Data, Work, Product, and what fits none of them. Revenue and spend
 *  are the domains his rule keeps apart, so they are never opened unless a card named them. */
const ORDINARY: readonly MessageDomain[] = ['data', 'work', 'product', 'other'];

const opensAny = (d: string): d is DomainId | 'other' => d === 'other' || (DOMAIN_IDS as readonly string[]).includes(d);

/** The ordinary list for this person: less every Never, and less the rows he set to Ask me, for
 *  them or (a row they follow, cut since `yesAt`) for the team. */
function ordinary(person: GatePerson, yesAt: number): MessageDomain[] {
  return ORDINARY.filter((d) => {
    const s = stateOf(person, d);
    if (s === 'refusal' || s === 'ask') return false;
    return s === 'grant' || d === 'other' || (person.cuts?.[d as DomainId] ?? -Infinity) <= yesAt;
  });
}

/**
 * THE reader of what a job opens (C8), read fresh each time. Null: nothing, because it is over
 * (declined, silent for three days, the person silenced, forgotten or no longer answered, a thing
 * its yes stood on taken back) or never had anything to stand on.
 *
 * - With his press: ordinary work information plus what the pressed cards named, both ways.
 * - Gone by a standing permission: for the person's words the ordinary list, while that permission
 *   stands; for answers null, his grants decide.
 */
export function jobOpens(root: JobRoot | undefined, person: JobPerson, dir: 'message' | 'answer', now: number): MessageDomain[] | null {
  const job = root?.job;
  if (!job || job.ended !== undefined || person.status !== 'allowed' || person.since === null || now - job.touched > JOB_KEEP_MS) return null;
  const cut = (row: DomainId | 'person' | 'all', at: number): boolean => (person.cuts?.[row] ?? -Infinity) > at;
  if (job.yes) {
    const { at, open } = job.yes;
    if (person.since > at || cut('person', at) || cut('all', at)) return null;
    const named = (Object.entries(open) as [string, number][]).filter((e): e is [DomainId | 'other', number] => opensAny(e[0]));
    if (named.some(([d, t]) => d !== 'other' && cut(d, t))) return null;
    return [...new Set<MessageDomain>([...ordinary(person, at), ...named.map(([d]) => d).filter((d) => stateOf(person, d) !== 'refusal')])];
  }
  const by = root.yes;
  if (dir === 'answer' || !by || (by.basis !== 'grant' && by.basis !== 'line')) return null;
  if (person.since > by.at || cut('person', by.at) || cut('all', by.at)) return null;
  const check = root.check ?? failedCheck();
  if (check.failed || check.refused || check.named.some((d) => stateOf(person, d) === 'refusal' || (opensAny(d) && d !== 'other' && cut(d, by.at)))) return null;
  const stands = by.basis === 'grant' ? covers(check, person)
    : (by.lines ?? []).every((id) => person.lines.some((l) => l.id === id && l.kind === 'grant'));
  return stands ? ordinary(person, by.at) : null;
}

/** What a press on a card opens for this person: the ordinary list and what the card named. */
function pressOpens(root: JobRoot | undefined, check: Check, person: JobPerson, now: number): MessageDomain[] {
  const live = root?.job?.yes ? jobOpens(root, person, 'answer', now) : null;
  return [...new Set([...(live ?? ordinary(person, Infinity)), ...onceOf(check)])];
}

/**
 * What still asks inside the job once he presses the card with `check` on it: the "… still ask" of
 * a card, from here and nowhere else. A Never is not listed: it is never asked.
 */
export function jobAsks(root: JobRoot | undefined, check: Check, person: JobPerson, now: number): DomainId[] {
  const open = pressOpens(root, check, person, now);
  return DOMAIN_IDS.filter((d) => !open.includes(d) && !reaches(person, d) && stateOf(person, d) !== 'refusal');
}

/** What a card's check names that the job does not open yet: an answer worth its own "for this job". */
export function jobAdds(root: JobRoot, check: Check, person: JobPerson, now: number): DomainId[] {
  const open = jobOpens(root, person, 'answer', now) ?? [];
  return onceOf(check).filter((d): d is DomainId => d !== 'other' && opensAny(d) && !open.includes(d) && !reaches(person, d) && stateOf(person, d) !== 'refusal');
}

/**
 * THE writer of a job's yes (C9): his press on a card that said so. It adds what that card named
 * (never personal data, a key, a file or a Never), and starts anew when the job has no yes or the
 * old one is over. Nothing for somebody silenced or forgotten: a yes never lifts "Stop answering".
 */
export function withJobYes(root: JobRoot, check: Check, person: JobPerson, at: number): RoomJob | undefined {
  if (!root.job || person.status !== 'allowed' || person.since === null) return root.job;
  const live = root.job.yes && jobOpens(root, person, 'answer', at) ? root.job.yes : undefined;
  const open = { ...live?.open };
  for (const d of onceOf(check)) if (stateOf(person, d) !== 'refusal') open[d] = at;
  const { ended: _ended, ...job } = root.job;
  return { ...job, touched: Math.max(job.touched, at), yes: { at: live?.at ?? at, open } };
}

/** THE reader of a stored job. Out of shape: none, and what it held is asked again. */
export function readJob(v: unknown): RoomJob | undefined {
  const j = v as Record<string, unknown> | null | undefined;
  if (!j || typeof j !== 'object' || typeof j.asked !== 'string' || typeof j.touched !== 'number') return undefined;
  if ((j.last !== undefined && typeof j.last !== 'string') || (j.ended !== undefined && typeof j.ended !== 'number')) return undefined;
  let yes: RoomJob['yes'];
  if (j.yes !== undefined) {
    const y = j.yes as Record<string, unknown> | null;
    if (!y || typeof y !== 'object' || typeof y.at !== 'number' || !y.open || typeof y.open !== 'object' || Array.isArray(y.open)) return undefined;
    const open = Object.entries(y.open as Record<string, unknown>);
    if (!open.every(([d, t]) => opensAny(d) && typeof t === 'number')) return undefined;
    yes = { at: y.at, open: Object.fromEntries(open) as Partial<Record<MessageDomain, number>> };
  }
  return { asked: cutText(j.asked), ...(typeof j.last === 'string' ? { last: cutText(j.last) } : {}), touched: j.touched, ...(typeof j.ended === 'number' ? { ended: j.ended } : {}), ...(yes ? { yes } : {}) };
}
