import { toolResultText } from '../chat/chatEntities';
import { actionText, toolAction } from '../chat/toolAction';
import { describeDreamAction, dreamActionPhrase, dreamOutcome, parseDreamActions } from '../chat/dreamCommand';
import { perItem, sameItems } from '../../../lib/perItem';
import type { ChatToolItem } from '../chatSession';

/** The pure half of `SuperStepsLine`: what a step is called, whether it failed, how long a turn took. */

/** A step failed: the tool said so, or a dreamcontext call printed its `✗` (DreamActionCard's rule). */
export const stepFailed = perItem((item: ChatToolItem): boolean => {
  if (item.status === 'error') return true;
  if (item.name !== 'Bash' || item.result === undefined) return false;
  const command = (item.input as { command?: unknown } | null)?.command;
  const actions = parseDreamActions(typeof command === 'string' ? command : undefined);
  if (!actions.length) return false;
  return dreamOutcome(toolResultText(item.result), actions[0].domain)?.tone === 'error';
});

/**
 * One step in plain words, in the tense of its status, with no raw command in it. `generic`: the
 * words name only the tool's kind ("Running a command…", "Reading a file…"): no dreamcontext
 * action, no subject left once the raw command is stripped, no description of its own. Such a
 * phrase never stands as a job's line (owner 26 Nov: "ne oluyor ne bitiyor").
 */
export const stepPhrase = perItem((item: ChatToolItem): { text: string; quiet: boolean; generic: boolean } => {
  const command = item.name === 'Bash' ? (item.input as { command?: unknown } | null)?.command : undefined;
  const dream = parseDreamActions(typeof command === 'string' ? command : undefined);
  const action = toolAction(item.name, item.input, item.status);
  if (dream.length && !action.quiet) {
    const phrase = dreamActionPhrase(describeDreamAction(dream[0]), item.status);
    return { text: item.status === 'running' ? `${phrase.verb}…` : phrase.verb, quiet: false, generic: false };
  }
  const subject = action.subject?.kind === 'prose' ? null : action.subject;
  const described = typeof (item.input as { description?: unknown } | null)?.description === 'string'
    && ((item.input as { description: string }).description).trim() !== '';
  return { text: actionText({ ...action, subject }), quiet: action.quiet, generic: !subject && !described };
});

/** What one landed step changed in the brain, each write by its label (see `stepChanges`). */
const changesOf = perItem((item: ChatToolItem): readonly string[] => {
  if (item.name !== 'Bash' || item.status !== 'done' || stepFailed(item) || stepPhrase(item).quiet) return [];
  const command = (item.input as { command?: unknown } | null)?.command;
  return parseDreamActions(typeof command === 'string' ? command : undefined).flatMap((action) => {
    const view = describeDreamAction(action);
    if (view.tone === 'read') return [];
    // A status (or any verb that is a question bare and an order with a value) reads with its new value.
    return [view.verbKey === 'status' && action.args.length >= 2
      ? `${view.label} → ${action.args[action.args.length - 1]}`
      : view.label];
  });
});

/**
 * What a landed stretch CHANGED in the brain, by name, in order: "Task created", "Task status →
 * in_review", "2× Task logged". The 08-01 rule gave every dreamcontext call its own card so a
 * write was never hidden in a fold; folded into one line, the write keeps its name on the chip
 * instead. Ruled by kind, never by count: a call that only reads (recall, list, show) is not
 * named, every call that writes or deletes is. A step that failed or still runs changed nothing
 * yet, and quest-map bookkeeping is never news.
 */
export function stepChanges(items: readonly ChatToolItem[]): string[] {
  const order: string[] = [];
  const seen = new Map<string, number>();
  for (const item of items) {
    for (const label of changesOf(item)) {
      if (!seen.has(label)) order.push(label);
      seen.set(label, (seen.get(label) ?? 0) + 1);
    }
  }
  return order.map((label) => (seen.get(label)! > 1 ? `${seen.get(label)}× ${label}` : label));
}

/** The step in hand: the latest one still running, else the latest one. Bookkeeping never leads. */
export function nowStep(items: readonly ChatToolItem[]): string {
  const visible = items.filter((i) => !stepPhrase(i).quiet);
  const current = [...visible].reverse().find((i) => i.status === 'running') ?? visible[visible.length - 1];
  return current ? stepPhrase(current).text : '';
}

/** "61 s", "2 min 5 s": seconds up to 99 (the owner's "61 sn"), then minutes. */
export function stepsDuration(ms: number, t: (key: string) => string): string {
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 100) return t('super.steps.seconds').replace('{n}', String(s));
  const m = Math.floor(s / 60);
  const rest = s % 60;
  const min = t('super.steps.minutes').replace('{n}', String(m));
  return rest ? `${min} ${t('super.steps.seconds').replace('{n}', String(rest))}` : min;
}

/**
 * What the live line says (owner 2026-11-07): waiting on the owner, the step in hand, or
 * "Thinking" in the gap between steps, where the plain Chat used to pop a separate Working pill.
 */
export function liveLabel(items: readonly ChatToolItem[], waiting: boolean, t: (key: string) => string): string {
  if (waiting) return t('super.steps.waiting');
  if (!items.some((i) => i.status === 'running')) return t('super.steps.thinking');
  return nowStep(items) || t('super.steps.working');
}

/** The turn's running clock on the live line: "0 s", "28 s", then minutes as `stepsDuration`. */
export function turnClock(ms: number, t: (key: string) => string): string {
  return ms < 1000 ? t('super.steps.seconds').replace('{n}', '0') : stepsDuration(ms, t);
}

/** What `SuperStepsLine` is drawn from. */
interface LineProps {
  items: readonly object[]; stillAccruing: boolean; waiting?: boolean; hidden?: boolean;
  startedAt?: number; replyGroup?: string; onOpenFile: (path: string) => void;
}

/** The pane folds its steps into fresh lists on every token, around the same step objects: a line
 *  whose steps are the ones it drew stays as it is. */
export function sameLine(a: LineProps, b: LineProps): boolean {
  return a.startedAt === b.startedAt && a.hidden === b.hidden && a.stillAccruing === b.stillAccruing
    && a.waiting === b.waiting && a.onOpenFile === b.onOpenFile && a.replyGroup === b.replyGroup
    && sameItems(a.items, b.items);
}
