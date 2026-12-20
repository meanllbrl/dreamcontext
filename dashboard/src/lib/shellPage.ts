/**
 * The page names a project's Shell knows, apart from the Shell itself (telefon-kucuk-paket C2):
 * the phone's first screen checks a landing's page without loading the page shell.
 */
import type { Page } from '../components/layout/Sidebar';

export const VALID_PAGES: readonly Page[] = ['tasks', 'roadmap', 'hypotheses', 'lab', 'automations', 'agents', 'core', 'knowledge', 'sleep', 'brain', 'council', 'settings', 'whiteboards', 'design', 'relations', 'stats', 'apps'];

/** A page name this shell knows (a window landing's page is checked against it). */
export function isShellPage(p: unknown): p is Page {
  return typeof p === 'string' && (VALID_PAGES as readonly string[]).includes(p);
}
