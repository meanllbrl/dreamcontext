import { perItem } from '../../../lib/perItem';
import { presentRowOf } from '../../../lib/presentRow';
import { classifyReference, isGuardedCommand } from './chatEntities';
import { isQuestOnlyCommand } from './toolAction';
import { teamDoneText } from './dreamCommand';
import type { ChatItem, ChatToolItem } from '../chatSession';

/**
 * What the transcript asks of each item on every render, answered once per item (`perItem`).
 * Only what the item alone decides lives here; what depends on the pane (the view, the mode, the
 * parties) stays in `ChatPane`.
 */

/** A Bash tool call's command: the text the bypass notice reports as having run. */
export function bashCommand(item: ChatToolItem): string | null {
  if (item.name !== 'Bash' || !item.input || typeof item.input !== 'object') return null;
  const cmd = (item.input as Record<string, unknown>).command;
  return typeof cmd === 'string' && cmd ? cmd : null;
}

/** The tool's primary path/file argument, if it has one: mirrors `ToolCard.tsx`'s private
 *  `primaryPath`, so the pane can tell a call that touched an Excalidraw board (drawn as a
 *  `BoardEmbed`) without duplicating ToolCard's own rendering. */
function primaryToolPath(input: unknown): string | null {
  if (!input || typeof input !== 'object') return null;
  const obj = input as Record<string, unknown>;
  for (const key of ['file_path', 'path', 'notebook_path']) {
    const v = obj[key];
    if (typeof v === 'string' && v) return v;
  }
  return null;
}

/** The board this call finished touching, or null. */
export const drawnBoardOf = perItem((item: ChatToolItem): string | null => {
  const path = primaryToolPath(item.input);
  return path && classifyReference(path).kind === 'board' && item.status !== 'running' ? path : null;
});

/** The command of a call bypass mode owes a receipt for, or null. */
export const guardedCommandOf = perItem((item: ChatToolItem): string | null => {
  const command = bashCommand(item);
  return command && isGuardedCommand(command) ? command : null;
});

/** Quest-map bookkeeping on its own (`dreamcontext goal-live …`). */
export const isQuestStep = perItem((item: ChatToolItem): boolean => isQuestOnlyCommand(bashCommand(item) ?? undefined));

/** A `dreamcontext present` call's row, or null. */
export const presentedBy = perItem((item: ChatToolItem) => presentRowOf(item));

/** A member's answer to Super (`super team done`), or null. */
export const teamDoneOf = perItem((item: ChatToolItem): string | null => teamDoneText(bashCommand(item) ?? undefined));

const questKeyOf = perItem((it: ChatItem): string => (
  it.kind === 'tool' || it.kind === 'compact' ? `${it.id}:${it.status}`
    : it.kind === 'user' ? it.id
      : `${it.id}:${it.done ? 1 : 0}${it.text ? 1 : 0}${it.kind === 'text' && it.replyTo ? it.replyTo.join() : ''}${
        it.kind === 'text' && it.replySections ? `/${it.replySections.map((s) => `${s.at}:${s.refs.join()}`).join(';')}` : ''}`
));

/** Do these live items read the same to the quest model? A streamed token replaces the items
 *  array but changes only an unfinished block's text, which the quest never reads (it reads which
 *  items exist, a call's status, and whether a block is finished and non-empty; the reply links
 *  also read a Super block's `replyTo` and `replySections`, which change only when a mark closes
 *  or a section gets its first words). */
export function sameQuestItems(a: readonly ChatItem[], b: readonly ChatItem[]): boolean {
  return a === b || (a.length === b.length && a.every((it, i) => it === b[i] || questKeyOf(it) === questKeyOf(b[i])));
}
