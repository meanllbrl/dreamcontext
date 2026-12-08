/**
 * The project's design system (C1, Design tab): every vault has at most ONE `system` board (the
 * theme and every reusable part) and any number of `flow` boards (one flow's screens each, drawing
 * in the system's theme). Roles live in the board's frontmatter (`design-role: system | flow`;
 * `archive-of` marks an archive), so comments, sharing, sync, locks and the trash work unchanged.
 *
 * Invariant: no write makes a second `system`. `system init` and `role` check and write under one
 * vault-wide lock. Two made by hand (a sync, an edit): the first by slug is used, and
 * `design status` and the Design tab say so; nothing locks.
 */
import { join } from 'node:path';
import { acquireFileLockWithin, releaseFileLock } from '../file-lock.js';
import {
  DESIGN_ROLE_KEY,
  boardDesignRole,
  isReusableLevel,
  normalizeLevel,
  type BoardDesignRole,
} from './design.js';
import { initDesign, markDesign, setThemeSource, themeSourcePlan } from './design-ops.js';
import { loadLibrary } from './design-libraries.js';
import { DesignError } from './errors.js';
import { createWhiteboard, ensureWhiteboardsDir, listWhiteboards, mutateWhiteboard, type WhiteboardSummary } from './store.js';

export { boardDesignRole, isReusableLevel, normalizeLevel, type BoardDesignRole };

// A leading dot: never a board slug, so it can never be a board's own lock file (`.locks/<slug>.lock`).
const VAULT_LOCK = '.design-vault.lock';
const LOCK_WAIT_MS = 10_000;
const LOCK_STALE_MS = 60_000;

/** Run `fn` under the vault's design lock (one system check + write at a time). */
export async function withDesignVaultLock<T>(root: string, fn: () => Promise<T> | T): Promise<T> {
  const lockPath = join(ensureWhiteboardsDir(root), '.locks', VAULT_LOCK);
  const held = await acquireFileLockWithin(lockPath, { waitMs: LOCK_WAIT_MS, staleMs: LOCK_STALE_MS, verifyPidLiveness: true });
  if (!held) throw new DesignError('busy', 'another design write holds the project\'s design lock; try again in a moment');
  try {
    return await fn();
  } finally {
    releaseFileLock(lockPath);
  }
}

/** Every board with a design role, from the list's cached rows. */
export function roleBoards(root: string): WhiteboardSummary[] {
  return listWhiteboards(root).filter((b) => !!b.role);
}

/** The system boards, by slug (normally one; two only by hand). */
export function systemBoards(root: string): WhiteboardSummary[] {
  return listWhiteboards(root).filter((b) => b.role === 'system');
}

/** The project's design system (its slug), or null. Two by hand: the first by slug. */
export function systemBoard(root: string): string | null {
  return systemBoards(root)[0]?.slug ?? null;
}

export const NO_SYSTEM_HINT = 'this project has no design system yet: run `dreamcontext design system init` (or open the Design tab and press Start empty)';

/** The system's slug, or a refusal naming `design system init`. */
export function requireSystem(root: string): string {
  const s = systemBoard(root);
  if (!s) throw new DesignError('no-system', NO_SYSTEM_HINT);
  return s;
}

/**
 * Give a board a design role (Claude wiring the owner's existing boards into the system). `system`
 * is refused when another board already is one; `flow` takes its theme from the system when there
 * is one. Both mark the board a design board. Under the vault lock.
 */
export async function setBoardRole(root: string, slug: string, role: 'system' | 'flow'): Promise<{ changed: boolean; themeFrom: string | null }> {
  return withDesignVaultLock(root, async () => {
    const other = systemBoards(root).find((b) => b.slug !== slug);
    if (role === 'system' && other) throw new DesignError('second-system', `this project already has a design system: '${other.name}' (${other.slug}). One project has one system; make '${slug}' a flow (\`dreamcontext design role ${slug} flow\`) or move its parts into ${other.slug}`);
    const system = role === 'flow' ? (other?.slug ?? null) : null;
    const library = system ? loadLibrary(root, system) : null;
    let themeFrom: string | null = null;
    const res = await mutateWhiteboard(root, slug, (board) => {
      markDesign(board);
      if (board.frontmatter[DESIGN_ROLE_KEY] !== role) board.frontmatter = { ...board.frontmatter, [DESIGN_ROLE_KEY]: role };
      if (system && library && library.state === 'ok' && library.design.themes.size > 0) {
        setThemeSource(board, themeSourcePlan(board, slug, system, library));
        themeFrom = system;
      }
    });
    return { changed: res.changed, themeFrom };
  });
}

/**
 * `design system init`: the project's ONE system board, with the starter themes and atoms. A
 * second init finds the one there and writes nothing.
 */
export async function initSystem(root: string, opts: { name?: string; lang?: 'en' | 'tr'; preset?: 'starter' | 'none' } = {}): Promise<{ slug: string; created: boolean; cards: number }> {
  return withDesignVaultLock(root, async () => {
    const have = systemBoard(root);
    if (have) return { slug: have, created: false, cards: 0 };
    const { slug } = createWhiteboard(root, opts.name?.trim() || 'Design system', 'The project\'s design system: its theme and every reusable part', { design: true, by: 'agent' });
    let cards = 0;
    await mutateWhiteboard(root, slug, (board) => {
      board.frontmatter = { ...board.frontmatter, [DESIGN_ROLE_KEY]: 'system' };
      cards = initDesign(board, { preset: opts.preset ?? 'starter', lang: opts.lang ?? 'en' }).created.length;
    });
    return { slug, created: true, cards };
  });
}

/**
 * `design flow create <name>`: a flow board drawing in the system's theme (frontmatter
 * `theme-from: <system>`, no theme section). Refused without a system.
 */
export async function createFlow(root: string, name: string, opts: { lang?: 'en' | 'tr' } = {}): Promise<{ slug: string; system: string }> {
  const system = requireSystem(root);
  const library = loadLibrary(root, system);
  const { slug } = createWhiteboard(root, name, '', { design: true, by: 'agent' });
  await mutateWhiteboard(root, slug, (board) => {
    markDesign(board);
    board.frontmatter = { ...board.frontmatter, [DESIGN_ROLE_KEY]: 'flow' };
    if (library.state === 'ok' && library.design.themes.size > 0) setThemeSource(board, themeSourcePlan(board, slug, system, library));
    initDesign(board, { preset: 'none', lang: opts.lang ?? 'en' });
  });
  return { slug, system };
}

/**
 * Decision 7: the repeat check of a master written on a role board looks across the WHOLE
 * project's design (the system and every flow), as libraries of the board's design.
 */
export function withRoleBoards(root: string, design: import('./design.js').BoardDesign, self: string): import('./design.js').BoardDesign {
  const libraries = new Map(design.libraries);
  for (const b of roleBoards(root)) {
    if (b.slug === self || b.role === 'archive' || libraries.has(b.slug)) continue;
    libraries.set(b.slug, loadLibrary(root, b.slug));
  }
  return { ...design, libraries };
}
