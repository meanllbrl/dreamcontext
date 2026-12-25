import { eventTells, isAttentionState, isAutomationTurn, plainJobName, superGroupJobs, type EventJobState, type SuperEventGroup } from './superHandover';

/**
 * The words of an event turn (owner 2026-12-24, drawing A; the phone and the Mac alike): ONE short
 * line, whatever number of jobs it carries. The names wait behind a tap, each on its own row. Pure.
 */

/** `name` is the short one, `title` all the Super calls it (a progress note after its colon). */
export interface EventJob { id: string; name: string | null; title: string | null; state: EventJobState }
/** An i18n key, with what fills it. */
export interface EventPhrase { key: string; fill: { name?: string; n?: number } }
export interface EventWords extends EventPhrase {
  icon: 'back' | 'still' | 'alert';
  /** Said after the line's own words, in this order: what among several jobs needs a look. */
  notes: EventPhrase[];
  jobs: EventJob[];
}

/** The digest cuts a name here (server `DIGEST_MAX_NAME`), often in the middle of a word. */
const NAME_CUT = 80;

/** A job's name without the progress note behind its colon ("Widgets: tests pass · next…"), and
 *  never ending in half a word. Null when no name is known (the title is the id's head). */
export function eventJobName(title: string, id: string): string | null {
  const whole = title.trim();
  if (!whole || whole === id.slice(0, 8)) return null;
  const head = /^(.{3,}?):\s/.exec(whole)?.[1];
  if (head) return head.trim();
  const plain = plainJobName(whole);
  return whole.length >= NAME_CUT && plain === whole ? `${whole.replace(/\s+\S*$/, '')}…` : plain;
}

/** Null: the turn has nothing to tell the owner, so nothing is drawn. `done` only says a job's
 *  turn ended and it wrote to the Super, so it reads "reported", never "finished". */
export function eventWords(group: Pick<SuperEventGroup, 'kind' | 'items' | 'teams'>, titleFor: (child: string) => string): EventWords | null {
  const still = (key: string): EventWords => ({ icon: 'still', key, fill: {}, notes: [], jobs: [] });
  if (group.kind === 'fresh') return still('super.line.fresh');
  if (group.kind === 'handover') return still('super.line.handover');
  if (!eventTells(group)) return null;
  if (isAutomationTurn(group)) return still('super.line.automation');
  // One row per job, with the last thing that happened to it; what he must not miss (stuck,
  // asked, waiting on him) is never painted over by a later "reported" of the same line.
  const byJob = new Map<string, EventJob>();
  for (const { id, state, nameless } of superGroupJobs(group)) {
    const prev = byJob.get(id);
    if (prev && isAttentionState(prev.state) && !isAttentionState(state)) continue;
    const title = nameless ? '' : titleFor(id);
    const name = nameless ? null : eventJobName(title, id);
    byJob.set(id, { id, name, title: name ? title.trim() : null, state });
  }
  const jobs = [...byJob.values()];
  const count = (s: EventJobState) => jobs.filter((j) => j.state === s).length;
  const icon = count('stuck') || count('failed') ? 'alert' : count('closed') === jobs.length ? 'still' : 'back';
  if (jobs.length === 1) {
    const [one] = jobs;
    return { icon, key: `super.line.${one.name ? 'one' : 'unnamed'}.${one.state}`, fill: one.name ? { name: one.name } : {}, notes: [], jobs };
  }
  const notes = (['stuck', 'failed', 'asked', 'waits'] as const).filter((s) => count(s) > 0)
    .map((s) => ({ key: `super.line.note.${s}${count(s) > 1 ? 'Many' : ''}`, fill: { n: count(s) } }));
  return { icon, key: icon === 'still' ? 'super.line.many.closed' : 'super.line.many.reported', fill: { n: jobs.length }, notes, jobs };
}
