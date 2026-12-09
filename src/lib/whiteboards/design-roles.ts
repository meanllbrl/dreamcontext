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
import { rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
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
import type { Whiteboard } from './format.js';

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
  // A Studio asset (C1 studio) has a role but is never a Design board.
  return listWhiteboards(root).filter((b) => !!b.role && b.role !== 'asset');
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
 * is refused when another board already is one in writing (an inferred one is replaced); `flow` takes its theme from the system when there
 * is one. Both mark the board a design board. Under the vault lock.
 */
export async function setBoardRole(root: string, slug: string, role: 'system' | 'flow'): Promise<{ changed: boolean; themeFrom: string | null }> {
  return withDesignVaultLock(root, async () => {
    const others = systemBoards(root).filter((b) => b.slug !== slug);
    // Only a WRITTEN system refuses a second one: an inferred system is a guess (the board most
    // named by `theme-from`), and the role given here in writing replaces it.
    const written = others.find((b) => !b.roleInferred);
    if (role === 'system' && written) throw new DesignError('second-system', `this project already has a design system: '${written.name}' (${written.slug}). One project has one system; make '${slug}' a flow (\`dreamcontext design role ${slug} flow\`) or move its parts into ${written.slug}`);
    const system = role === 'flow' ? ((written ?? others[0])?.slug ?? null) : null;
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
 * Creates a role board and fills it in one step: everything refusable (the folder) is checked
 * before the board exists, and a fill that throws removes the board it just made, so a failed
 * create never leaves an orphan behind (a retry would pile up `name-2`, `name-3`).
 */
async function createRoleBoard(root: string, title: string, description: string, group: string | null, fill: (board: Whiteboard, slug: string) => void): Promise<string> {
  const { slug, path } = createWhiteboard(root, title, description, { design: true, by: group ? 'owner' : 'agent', ...(group ? { group } : {}) });
  try {
    await mutateWhiteboard(root, slug, (board) => fill(board, slug));
  } catch (err) {
    // The folder was made by this call (mkdir without recursion) and holds only the new file.
    try { rmSync(dirname(path), { recursive: true, force: true }); } catch { /* the error below is the one to see */ }
    throw err;
  }
  return slug;
}

/**
 * `design system init`: the project's ONE system board, with the starter themes and atoms. A
 * second init finds the one there and writes nothing.
 */
export async function initSystem(root: string, opts: { name?: string; lang?: 'en' | 'tr'; preset?: 'starter' | 'none' } = {}): Promise<{ slug: string; created: boolean; cards: number }> {
  return withDesignVaultLock(root, async () => {
    const have = systemBoard(root);
    if (have) return { slug: have, created: false, cards: 0 };
    let cards = 0;
    const slug = await createRoleBoard(root, opts.name?.trim() || 'Design system', 'The project\'s design system: its theme and every reusable part', null, (board) => {
      board.frontmatter = { ...board.frontmatter, [DESIGN_ROLE_KEY]: 'system' };
      cards = initDesign(board, { preset: opts.preset ?? 'starter', lang: opts.lang ?? 'en' }).created.length;
    });
    return { slug, created: true, cards };
  });
}

/**
 * `design flow create <name>`: a flow board drawing in the system's theme (frontmatter
 * `theme-from: <system>`, no theme section; a system without themes of its own leaves the flow
 * without any, never presets a flow may not hold). Refused without a system. `folder` is the
 * sidebar folder, checked before the board is made.
 */
export async function createFlow(root: string, name: string, opts: { lang?: 'en' | 'tr'; folder?: string | null } = {}): Promise<{ slug: string; system: string }> {
  const system = requireSystem(root);
  const library = loadLibrary(root, system);
  const folder = opts.folder?.trim() || null;
  const slug = await createRoleBoard(root, name, '', folder, (board, made) => {
    markDesign(board);
    board.frontmatter = { ...board.frontmatter, [DESIGN_ROLE_KEY]: 'flow' };
    if (library.state === 'ok' && library.design.themes.size > 0) {
      setThemeSource(board, themeSourcePlan(board, made, system, library));
      initDesign(board, { preset: 'none', lang: opts.lang ?? 'en' });
    }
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

/** One board `design repair` wrote (or would write) a role on. */
export interface RoleRepair { slug: string; role: 'system' | 'flow' }

/**
 * Blocker 12: write down the role a design board is read as (`kind: design` without `design-role`,
 * see `inferDesignRoles`): a board that lost the key in a copy, a move or a sync gets it back.
 * Only adds the one frontmatter key; never deletes, never touches a board that has a role.
 * `dry`: report only.
 */
export async function repairDesignRoles(root: string, opts: { dry?: boolean } = {}): Promise<RoleRepair[]> {
  return withDesignVaultLock(root, async () => {
    const todo: RoleRepair[] = listWhiteboards(root)
      .filter((b) => b.roleInferred && (b.role === 'system' || b.role === 'flow'))
      .map((b) => ({ slug: b.slug, role: b.role as 'system' | 'flow' }));
    if (opts.dry) return todo;
    const done: RoleRepair[] = [];
    for (const r of todo) {
      let wrote = false;
      await mutateWhiteboard(root, r.slug, (board: Whiteboard) => {
        // Re-read under the board's lock: a role written meanwhile wins.
        if (boardDesignRole(board.frontmatter)) return;
        board.frontmatter = { ...board.frontmatter, [DESIGN_ROLE_KEY]: r.role };
        wrote = true;
      });
      if (wrote) done.push(r);
    }
    return done;
  });
}
