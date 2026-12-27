/** What the two brain-sync-question-follows test files share. */
import { expect } from 'vitest';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { CODE, code, git, has, held, sync, twoMacs, write, type Macs } from './two-macs.js';

/** Enough lines around the price for an edit elsewhere in the file to be one of its own. */
export const long = (v: string, more = ''): string => `${code(v)}${Array.from({ length: 8 }, (_, i) => `const x${i} = ${i};`).join('\n')}\n${more}`;
export const on = (m: Macs, branch: string, rel = CODE): string | null => { try { return git(m.bare, 'show', `${branch}:${rel}`); } catch { return null; } };
export const holds = (repo: string): string[] => held(repo).map((h) => `${h.branch} ${h.path}`).sort();

/** `feature`: A sent 20, B's 30 is held there. `main` is as before. */
export async function heldOnFeature(mine: string | null = long('30 (B)')): Promise<Macs> {
  const m = await twoMacs({ [CODE]: long('10') });
  git(m.a, 'switch', '-q', '-c', 'feature'); await sync(m.a);
  git(m.b, 'fetch', '-q'); git(m.b, 'switch', '-q', 'feature');
  write(m.a, CODE, long('20 (A)')); await sync(m.a);
  if (mine === null) rmSync(join(m.b, CODE)); else write(m.b, CODE, mine);
  await sync(m.b);
  expect(holds(m.b)).toEqual([`feature ${CODE}`]);
  return m;
}
/** `feature` is merged into the remote's `main`; B has that `main`, not checked out yet. */
export function merged(m: Macs): void {
  git(m.a, 'switch', '-q', 'main'); git(m.a, 'merge', '-q', '--no-edit', 'feature'); git(m.a, 'push', '-q', 'origin', 'main');
  git(m.b, 'fetch', '-q'); git(m.b, 'branch', '-qf', 'main', 'origin/main');
}
export const commitAll = (repo: string, msg = 'agent work'): void => { git(repo, 'add', '-A'); git(repo, 'commit', '-qm', msg); };
