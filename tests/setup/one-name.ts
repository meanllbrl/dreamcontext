/** What the two brain-sync-one-name test files share. */
import { expect } from 'vitest';
import { renameSync } from 'node:fs';
import { join } from 'node:path';
import { prepareHeld, settleHeld } from '../../src/lib/git-sync/held-settle.js';
import { CODE, code, ctx, git, held, heldNames, read, sync, twoMacs, write, type Macs } from './two-macs.js';

export const [Z, Y] = ['src/z.ts', 'src/y.ts'];
export const NEW = 'export const fresh = "a new file of the team";\nexport const more = 1;\n';
export const long = (v: string, more = ''): string => `${code(v)}${Array.from({ length: 10 }, (_, i) => `const x${i} = ${i};`).join('\n')}\n${more}`;
export const T5 = long('25 (A)', '// T5\n');
export const on = (m: Macs, rel: string, branch = 'main'): string | null => { try { return git(m.bare, 'show', `${branch}:${rel}`); } catch { return null; } };
export const later = new Date(Date.now() + 3 * 3600_000);
export const syncs = async (m: Macs, n = 2): Promise<void> => { for (let i = 0; i < n; i++) await sync(m.b); };
export const mv = (repo: string, from: string, to: string): void => renameSync(join(repo, from), join(repo, to));
/** A takes in what is there, then changes something and sends it. */
export const team = async (m: Macs, change: () => void): Promise<void> => { await sync(m.a); change(); expect((await sync(m.a)).action).toBe('pushed'); };
/** Sleep takes these sides as they are, then two syncs: nothing may wait any more. */
export const sleep = async (m: Macs, sides: Record<string, 'mine' | 'team'>): Promise<void> => {
  await prepareHeld(ctx(m.b), { now: later });
  for (const h of held(m.b)) expect(await settleHeld(ctx(m.b), h.id, { take: sides[h.path]!, how: 'x', now: later })).toEqual({ ok: true, state: 'applied' });
  await syncs(m);
  expect(held(m.b)).toEqual([]);
};
/** The team moved `app.ts` to `z.ts` and changed it there; I changed `app.ts`. */
export const open = async (): Promise<Macs> => {
  const m = await twoMacs({ [CODE]: long('10') });
  git(m.a, 'mv', CODE, Z); write(m.a, Z, long('20 (A)')); await sync(m.a);
  write(m.b, CODE, long('30 (B)')); await sync(m.b);
  expect([on(m, CODE), on(m, Z), read(m.b, CODE), read(m.b, Z)]).toEqual([null, long('20 (A)'), long('30 (B)'), long('20 (A)')]);
  expect(heldNames(m.b)).toEqual([CODE]);
  return m;
};
/** Then the team made another file under the old name. */
export const withNew = async (): Promise<Macs> => {
  const m = await open();
  await team(m, () => write(m.a, CODE, NEW));
  await sync(m.b);
  expect([on(m, CODE), read(m.b, CODE)]).toEqual([NEW, long('30 (B)')]);
  return m;
};
