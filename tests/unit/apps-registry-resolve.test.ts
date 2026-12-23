/**
 * The Mac-wide app address (apps-tek-yer C1, D3, D10; criterion 1):
 *  - `resolveApp` finds an app by a unique slug and by the project hint, and returns `ambiguous`
 *    with both candidates for a duplicate pair;
 *  - `projectOfRecord` names the project as the vault registry names it NOW (a remove + re-add
 *    under another name) and is null for an orphan;
 *  - a new slug another project holds is refused (`SlugTakenError`);
 *  - `appHash(` is computed only where a record is created (and by `removeStrayBundle`);
 *  - the app assistant's bash gate takes the hash it was given, never a recomputed one.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { addVault, removeVault } from '../../src/lib/vaults.js';
import {
  APP_ID_RE, callerProjectRoot, getAppById, isResolved, projectOfRecord, registerApp, registryPath, resolveApp, SlugTakenError,
} from '../../src/lib/apps/registry.js';
import { gatePullHeld } from '../../src/lib/apps/bash-gate.js';
import { pullRecordPath } from '../../src/lib/apps/data-conflicts.js';
import * as mac from '../helpers/mac-apps.js';

let home: string;
const proj = (n: string) => join(home, n);
const makeProject = (name: string) => mac.makeProject(home, name);
const makeApp = (project: string, vault: string, slug: string) => mac.makeApp(home, project, vault, slug);
const addDuplicate = mac.addDuplicate;

beforeEach(() => { home = realpathSync(mkdtempSync(join(tmpdir(), 'dc-apps-resolve-'))); });
afterEach(() => rmSync(home, { recursive: true, force: true }));

describe('resolveApp (C1)', () => {
  it('a unique slug resolves from anywhere; a duplicate by the hint, else ambiguous with both', () => {
    const a = makeProject('alpha');
    const b = makeProject('beta');
    const c = makeProject('gamma');
    const yuk = makeApp(a, 'alpha', 'yuk');
    const rakip = makeApp(b, 'beta', 'rakip');
    // Unique: whichever project asks, or none.
    expect(resolveApp(home, { slug: 'rakip' })).toEqual(rakip);
    expect(resolveApp(home, { slug: 'rakip', projectRoot: c })).toEqual(rakip);
    const dup = addDuplicate(home, yuk, b, 'beta');
    expect(resolveApp(home, { slug: 'yuk', projectRoot: a })).toMatchObject({ hash: yuk.hash });
    expect(resolveApp(home, { slug: 'yuk', projectRoot: b })).toMatchObject({ hash: dup.hash });
    const amb = resolveApp(home, { slug: 'yuk', projectRoot: c });
    expect(isResolved(amb)).toBe(false);
    expect(amb).toEqual({ error: 'ambiguous', candidates: [
      { slug: 'yuk', vault: 'alpha', projectName: 'alpha' },
      { slug: 'yuk', vault: 'beta', projectName: 'beta' },
    ] });
    expect(resolveApp(home, { slug: 'nope' })).toEqual({ error: 'not_found', candidates: [] });
  });

  it('getAppById takes only the 16-hex address', () => {
    const a = makeProject('alpha');
    const yuk = makeApp(a, 'alpha', 'yuk');
    expect(APP_ID_RE.test(yuk.hash)).toBe(true);
    expect(getAppById(home, yuk.hash)).toEqual(yuk);
    expect(getAppById(home, yuk.hash.toUpperCase())).toBeNull();
    expect(getAppById(home, `${yuk.hash}0`)).toBeNull();
    expect(getAppById(home, '../../etc')).toBeNull();
  });

  it('a new slug another project holds is refused before any record is written (D3)', () => {
    const a = makeProject('alpha');
    const b = makeProject('beta');
    makeApp(a, 'alpha', 'yuk');
    let err: unknown;
    try { makeApp(b, 'beta', 'yuk'); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(SlugTakenError);
    expect((err as SlugTakenError).message).toContain('project alpha');
    expect(JSON.parse(readFileSync(registryPath(home), 'utf-8')).apps).toHaveLength(1);
    // The same project re-registering its own app is not a new slug.
    expect(() => registerApp(home, { projectRoot: a, vault: 'alpha', slug: 'yuk', name: 'YUK', root: join(`${a}-apps`, 'yuk') })).not.toThrow();
  });
});

describe('projectOfRecord (D10)', () => {
  it('names the project as registered now; null for an orphan', () => {
    const a = makeProject('alpha');
    const yuk = makeApp(a, 'alpha', 'yuk');
    expect(projectOfRecord(home, yuk)).toEqual({ vault: 'alpha', projectName: 'alpha' });
    // Removed and added again under another name: the record follows the folder, not its stored name.
    removeVault('alpha', home);
    expect(projectOfRecord(home, yuk)).toBeNull();
    addVault('alpha-two', a, home);
    expect(projectOfRecord(home, yuk)).toEqual({ vault: 'alpha-two', projectName: 'alpha-two' });
    // A new project taking the old name elsewhere is not this app's project.
    const other = proj('elsewhere');
    mkdirSync(join(other, '_dream_context'), { recursive: true });
    addVault('alpha', other, home);
    expect(projectOfRecord(home, yuk)?.vault).toBe('alpha-two');
  });

  it('a code repo whose _dream_context links to a brain calls as that brain', async () => {
    const { symlinkSync } = await import('node:fs');
    const brain = makeProject('brain');
    const code = proj('code-repo');
    mkdirSync(code, { recursive: true });
    symlinkSync(join(brain, '_dream_context'), join(code, '_dream_context'));
    expect(callerProjectRoot(join(code, '_dream_context'))).toBe(brain);
    expect(callerProjectRoot(join(brain, '_dream_context'))).toBe(brain);
  });
});

describe('appHash( only where a record is created (C1)', () => {
  const ALLOWED: Record<string, number> = {
    'src/lib/apps/bundle.ts': 1, // the definition
    'src/lib/apps/registry.ts': 2, // registerApp, registerInstalledApp
    'src/lib/apps/share/install.ts': 1, // the install's own key, before its record exists
    'src/server/routes/apps.ts': 1, // removeStrayBundle: the old, wrong bundle name
  };
  it('no other code computes an app address', () => {
    const found: Record<string, number> = {};
    const walk = (dir: string): void => {
      for (const n of readdirSync(dir)) {
        const p = join(dir, n);
        if (statSync(p).isDirectory()) { if (n !== 'node_modules') walk(p); continue; }
        if (!/\.(ts|tsx)$/.test(n)) continue;
        const code = readFileSync(p, 'utf-8').split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l));
        const hits = code.filter((l) => l.includes('appHash(')).length;
        if (hits) found[relative(process.cwd(), p).split(sep).join('/')] = hits;
      }
    };
    walk(join(process.cwd(), 'src'));
    walk(join(process.cwd(), 'dashboard', 'src'));
    expect(found).toEqual(ALLOWED);
  });
});

describe('the bash gate takes its record from the passed hash (C6)', () => {
  it('a duplicate in another project never lends its hash', () => {
    const a = makeProject('alpha');
    const b = makeProject('beta');
    const yuk = makeApp(a, 'alpha', 'yuk');
    const dup = addDuplicate(home, yuk, b, 'beta');
    // A team pull lands the DUPLICATE's data: only a chat holding that hash is held.
    const rec = pullRecordPath(home, dup.hash);
    mkdirSync(dirname(rec), { recursive: true });
    writeFileSync(rec, '{}');
    const ctx = { slug: 'yuk', appRoot: yuk.root, dataDir: join(a, '_dream_context', 'apps', 'yuk'), actions: [], projectRoot: a, home };
    expect(gatePullHeld({ ...ctx, hash: yuk.hash })).toBe(false);
    expect(gatePullHeld({ ...ctx, hash: dup.hash, projectRoot: b })).toBe(true);
    // Without a hash (an old gate file): its own project's record, never the other copy.
    expect(gatePullHeld(ctx)).toBe(false);
    expect(gatePullHeld({ ...ctx, projectRoot: b })).toBe(true);
  });
});
