/**
 * A running job's progress as Today's row draws it (Yön 2): the ring fills as its own to-do list
 * does, the grey line under its name is the step in hand, and its steps open under the row (done
 * struck, running spinning, next empty), the Claude Code to-do list. Read from the job's own chat
 * (its latest TodoWrite), never invented: a job with no list has no fill (`progress` null) and
 * its line is the step its tools are on. Pure.
 */
import type { ChatItem, ChatToolItem } from '../chatSession';
import { stepPhrase } from './superSteps';

export type JobStepState = 'done' | 'now' | 'next';
export interface JobStep { text: string; state: JobStepState }
export interface JobProgress {
  /** Its to-do list, in order (empty when it wrote none). */
  steps: JobStep[];
  /** Done / all of the list, 0..1; null = no list (the ring spins, it does not fill). */
  progress: number | null;
  /** The step in hand, in its own words ('' = none known); never a generic tool phrase. */
  now: string;
  /** "Step n of m": the step in hand's place in the list (1-based) and the list's length; null = no list. */
  step: { n: number; of: number } | null;
}

interface Todo { content?: unknown; activeForm?: unknown; status?: unknown }

/** The to-do list in a TodoWrite call's input, or null when it holds none. */
export function todosOf(input: unknown): JobStep[] | null {
  const list = (input as { todos?: unknown } | null)?.todos;
  if (!Array.isArray(list)) return null;
  const steps: JobStep[] = [];
  for (const raw of list as Todo[]) {
    const content = typeof raw?.content === 'string' ? raw.content.trim() : '';
    if (!content) continue;
    const st = raw.status === 'completed' ? 'done' : raw.status === 'in_progress' ? 'now' : 'next';
    const active = typeof raw.activeForm === 'string' && raw.activeForm.trim() ? raw.activeForm.trim() : content;
    steps.push({ text: st === 'now' ? active : content, state: st });
  }
  return steps.length ? steps : null;
}

/** The job's progress from its chat items (its latest to-do list, its latest tool steps). */
export function jobProgress(items: readonly ChatItem[]): JobProgress {
  let steps: JobStep[] = [];
  const tools: ChatToolItem[] = [];
  for (const it of items) {
    if (it.kind === 'text' && it.text?.trim()) { tools.length = 0; continue; }
    if (it.kind !== 'tool') continue;
    if (it.name === 'TodoWrite') {
      const list = todosOf(it.input);
      if (list) steps = list;
      continue;
    }
    tools.push(it);
  }
  const done = steps.filter((s) => s.state === 'done').length;
  const inHandAt = steps.findIndex((s) => s.state === 'now');
  const inHand = inHandAt >= 0 ? steps[inHandAt].text : '';
  const said = tools.map((t) => ({ t, p: stepPhrase(t) })).filter((x) => !x.p.quiet && !x.p.generic);
  const running = [...said].reverse().find((x) => x.t.status === 'running');
  const latest = said[said.length - 1];
  return {
    steps,
    progress: steps.length ? done / steps.length : null,
    // A running tool that says what it does wins (a test count); then the list's step in hand;
    // then the latest step that said something. A generic phrase is never the line (D13).
    now: running?.p.text || inHand || latest?.p.text || '',
    step: steps.length ? { n: inHandAt >= 0 ? inHandAt + 1 : Math.min(steps.length, done + 1), of: steps.length } : null,
  };
}

/** Would `jobProgress` read these two lists the same? A streamed token only lengthens a text. */
export function sameProgressItems(a: readonly ChatItem[], b: readonly ChatItem[]): boolean {
  return a === b || (a.length === b.length && a.every((it, i) => {
    const other = b[i];
    if (it === other) return true;
    if (it.kind === 'tool' || it.kind !== other.kind) return false;
    return it.kind !== 'text' || other.kind !== 'text' || !it.text?.trim() === !other.text?.trim();
  }));
}
