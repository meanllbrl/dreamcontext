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
export function pageOf(c: Container): 'tasks' | 'knowledge' | 'whiteboards' | 'design' | null {
  if (c.kind === 'task') return 'tasks';
  if (c.kind === 'studio') return 'design';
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

/** The project file behind a card's ref, else null: a URL (any scheme) and an empty ref have none.
 *  A drive letter is one character before its colon, so it is no scheme. */
export function fileRefOf(ref: string): string | null {
  return ref && !/^[a-z][a-z0-9+.-]+:/i.test(ref) ? ref : null;
}

/** The kinds opened from a project file by their ref (a whiteboard's ref is its slug: its host
 *  builds the path). A task or a note is read as its own page, never as a file. */
export function cardFileOf(c: Pick<Container, 'kind' | 'ref'>): string | null {
  return c.kind === 'image' || c.kind === 'web' || c.kind === 'pdf' || c.kind === 'video' || c.kind === 'board' ? fileRefOf(c.ref) : null;
}

/** The i18n key of "show this file in the OS file manager" on this machine. */
export function revealKey(): 'super.card.reveal' | 'super.card.revealExplorer' {
  return typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent) ? 'super.card.revealExplorer' : 'super.card.reveal';
}
