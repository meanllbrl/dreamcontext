import type { SuperContainer as Container } from '../../../lib/superTypes';

/**
 * A card hosted in the page's panel has ONE header: its tab (task super-sag-panel, C13, D15). The
 * actions its floating frame drew in its lights and its head move to the right of the tab row.
 * Which ones a kind gets is decided here, once, from the same rules the card head used. Pure:
 * tests/dashboard/panel-chrome.test.ts.
 */
export type PanelMenuKey = 'toOthers' | 'openPage' | 'endSession' | 'openStage';

export interface PanelActions {
  /** Ask the Super about it: always. */
  ask: true;
  /** Full screen, when the kind has one (a page from a server only once its frame was allowed). */
  full: boolean;
  /** The ⋯ menu's items, in order. */
  menu: PanelMenuKey[];
  /** A job's chat is read-only here: a small tag in the tab says so. */
  readOnly: boolean;
}

/** The page a card opens in, for the kinds that have one. */
export function pageOf(c: Container): 'tasks' | 'knowledge' | 'whiteboards' | null {
  if (c.kind === 'task') return 'tasks';
  if (c.kind === 'knowledge') return 'knowledge';
  if (c.kind === 'whiteboard') return 'whiteboards';
  return null;
}

export function panelActionsOf(c: Container, opts: { remote: boolean; canFull: boolean; team?: boolean }): PanelActions {
  const menu: PanelMenuKey[] = [];
  // The agenda and a member's own card never go to Others from here (their floating frames do not
  // offer it either); everything else does, except from the phone.
  if (!opts.remote && c.kind !== 'agenda' && c.kind !== 'member') menu.push('toOthers');
  if (pageOf(c)) menu.push('openPage');
  if (c.kind === 'chat' && !opts.remote) menu.push('endSession');
  if (c.kind === 'team' && opts.team && !opts.remote) menu.push('openStage');
  return { ask: true, full: opts.canFull, menu, readOnly: c.kind === 'chat' };
}
