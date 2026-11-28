import { IMAGE_EXT_RE, PDF_EXT_RE, VIDEO_EXT_RE } from './super/owner-file.js';
import { BOARD_EXT_RE } from './super/board-ref.js';

/**
 * What a `dreamcontext present` ref is, from its spelling alone (no file system, no server):
 * shared by the CLI (which Super kind it maps to) and the chat panel's server stage.
 */

/** A presentation's card kinds: what the shared reader (DocumentReader) draws. */
export type PanelCardKind = 'image' | 'pdf' | 'video' | 'html' | 'md' | 'board';

/** The kind a project file is drawn as, from its name; null = not something the panel draws. */
export function panelKindOf(path: string): PanelCardKind | null {
  if (BOARD_EXT_RE.test(path)) return 'board';
  if (IMAGE_EXT_RE.test(path)) return 'image';
  if (PDF_EXT_RE.test(path)) return 'pdf';
  if (VIDEO_EXT_RE.test(path)) return 'video';
  if (/\.html?$/i.test(path)) return 'html';
  if (/\.(md|markdown|txt)$/i.test(path)) return 'md';
  return null;
}

/** A ref is a web address (it goes to the Browser tab) when it names a scheme, or localhost. */
export function isWebRef(ref: string): boolean {
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(ref) || /^localhost(:\d+)?(\/|$)/i.test(ref);
}
