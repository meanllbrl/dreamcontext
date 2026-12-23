/**
 * Finished super work gives the disk back (task biten-super-isi-diski-geri-verir-…):
 *  - `super clean` lists by default; `--apply` removes an ended child's merged, clean worktree
 *    (branch kept) and this repo's own test temp folders older than a day (the full sweep:
 *    super-worktree-sweep.test.ts);
 *  - `super state` machine shows the 5 largest leftovers, Chrome copies measured, never removed;
 *  - test temp is told from the product's by the suite's MARKED run root (`dc-tr-*` holding
 *    TEST_RUN_MARKER); an older folder counts as a test's only when no product code makes that name
 *    (product list kept whole by a drift scan of src/ and the desktop's Rust).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { PassThrough } from 'node:stream';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import {
  forgetLeftovers, isOurTestLeftover, isOurTestTmp, legacyTestTmp, measureLeftovers, memoDiskUsage, oldTestTmp, scanTestTmp, shapeOf,
  SIZE_TRUST_MS, TEST_RUN_MARKER, TEST_RUN_PREFIX, testTmpKind,
} from '../../src/lib/super/disk-leftovers.js';
import { PRODUCT_MKDTEMP_PREFIXES, PRODUCT_TMP_FAMILIES, productCouldOwn } from '../../src/lib/super/product-tmp-prefixes.js';
import { LEGACY_TEST_TMP_PREFIXES } from '../../src/lib/super/test-tmp-prefixes.js';
import { linkedReposFilePath } from '../../src/lib/linked-repos.js';
import { canonicalRemote } from '../../src/lib/git-sync/origin-setup.js';
import { createChildWorktree } from '../../src/lib/super/worktrees.js';

// ── which temp folders are a test's ──────────────────────────────────────────────────

/** Every name head the product makes under the temp folder, read from its sources. */
function productTmpHeads(): { mkdtemp: string[]; other: string[] } {
  const mkdtemp = new Set<string>();
  const other = new Set<string>();
  const TMP = String.raw`(?:(?:os\.)?tmpdir\(\)|realPath\((?:os\.)?tmpdir\(\)\))`;
  const scanTs = (s: string) => {
    // mkdtemp(join(tmpdir(), 'x-')): exactly `x-` + 6 characters.
    for (const m of s.matchAll(new RegExp(String.raw`mkdtemp(?:Sync)?\(\s*join\(\s*${TMP}\s*,\s*'([^']+)'`, 'g'))) mkdtemp.add(m[1]);
    // join(tmpdir(), `x-${...}`) or join(tmpdir(), 'x'): x and anything after it.
    for (const m of s.matchAll(new RegExp(String.raw`join\(\s*${TMP}\s*,\s*\x60([^\x60$]*)`, 'g'))) other.add(m[1]);
    for (const m of s.matchAll(new RegExp(String.raw`(?<!mkdtemp(?:Sync)?\(\s*)join\(\s*${TMP}\s*,\s*'([^']+)'`, 'g'))) other.add(m[1]);
    // A prefix handed over in a constant or a field (PROBE_PREFIX, the model probes' `prefix:`).
    if (/tmpdir\(\)/.test(s) || /prefix: '/.test(s)) {
      for (const m of s.matchAll(/(?:const [A-Z_]*(?:PREFIX|DIR) = |prefix: )'((?:dc|dreamcontext)-[^']*)'/g)) mkdtemp.add(m[1]);
    }
  };
  const scanRs = (s: string) => {
    // A Rust test module's folders are the tests', not the product's.
    s = s.split(/#\[cfg\(test\)\]\s*mod /)[0];
    for (const m of s.matchAll(/temp_dir\(\)\s*\.join\(\s*format!\(\s*"([^"{]*)/g)) other.add(m[1]);
    for (const m of s.matchAll(/temp_dir\(\)\s*\.join\(\s*"([^"]+)"/g)) other.add(m[1]);
  };
  const walk = (d: string) => {
    if (!existsSync(d)) return;
    for (const f of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, f.name);
      if (f.isDirectory()) { if (f.name !== 'vendor' && f.name !== 'node_modules' && f.name !== 'target') walk(p); continue; }
      if (/\.(ts|tsx|mjs)$/.test(f.name)) scanTs(readFileSync(p, 'utf-8'));
      else if (f.name.endsWith('.rs')) scanRs(readFileSync(p, 'utf-8'));
    }
  };
  walk(resolve(__dirname, '../../src'));
  walk(resolve(__dirname, '../../desktop/src-tauri/src'));
  // The suite's own run-root prefix is the TESTS', not the product's.
  return { mkdtemp: [...mkdtemp].filter((h) => h && h !== TEST_RUN_PREFIX).sort(), other: [...other].filter((h) => h && !h.startsWith('/')).sort() };
}

describe('the temp folders super clean may call a test\'s', () => {
  it('the product list names every temp folder the product makes (drift scan of src/ and the desktop\'s Rust)', () => {
    const { mkdtemp, other } = productTmpHeads();
    expect(mkdtemp.length).toBeGreaterThan(10);
    // A fixed mkdtemp prefix: listed (or under a family).
    expect(mkdtemp.filter((h) => !productCouldOwn(h))).toEqual([]);
    // Any other name the product builds: some family must cover its head.
    expect(other.filter((h) => !PRODUCT_TMP_FAMILIES.some((f) => h.startsWith(f)))).toEqual([]);
    for (const p of [...PRODUCT_MKDTEMP_PREFIXES, ...PRODUCT_TMP_FAMILIES]) expect(p).toMatch(/-$/);
  });

  it.each([
    ['super-end-home-Ab12Cd', 'test'], ['dc-ctx-watch-zz99ZZ', 'test'], ['dc-board-chats-Ab12Cd', 'test'],
    // The prefixes tests AND the product both use: never claimed.
    ['dc-media-Ab12Cd', 'unsure'], ['dc-agy-probe-Ab12Cd', 'unsure'], ['dc-agy-models-Ab12Cd', 'unsure'], ['dc-design-core-Ab12Cd', 'unsure'],
    ['super-end-home-', null], ['super-end-home-Ab12C', null], ['push-Ab12Cd', null],
    ['com.google.Chrome.chrome_x_Ab12Cd', null], ['someone-elses-Ab12Cd', null], ['dc-board-Ab12Cd', 'unsure'],
  ] as const)('%s: %s', (name, want) => {
    expect(legacyTestTmp(name)).toBe(want);
    expect(isOurTestTmp(name)).toBe(want === 'test');
  });

  it('every legacy prefix the product could also make is unsure, whatever else matches', () => {
    for (const stem of LEGACY_TEST_TMP_PREFIXES) {
      if (productCouldOwn(stem)) expect(legacyTestTmp(`${stem}Ab12Cd`)).not.toBe('test');
    }
  });

  it('this run\'s own temp folder is the marked root the global setup made', () => {
    const root = tmpdir();
    expect(basename(root).startsWith(TEST_RUN_PREFIX)).toBe(true);
    expect(existsSync(join(root, TEST_RUN_MARKER))).toBe(true);
    // A test's folder lands inside it, whatever its prefix (a product one too).
    const d = mkdtempSync(join(tmpdir(), 'dc-media-'));
    expect(dirname(d)).toBe(root);
    rmSync(d, { recursive: true, force: true });
  });

  describe('scanTestTmp', () => {
    let tmp: string;
    beforeEach(() => { tmp = mkdtempSync(join(tmpdir(), 'scan-test-tmp-')); });
    afterEach(() => rmSync(tmp, { recursive: true, force: true }));
    const old = (p: string) => { const t = (Date.now() - 3 * 86_400_000) / 1000; utimesSync(p, t, t); };
    const dir = (name: string, marker = false) => {
      const p = join(tmp, name); mkdirSync(p);
      if (marker) writeFileSync(join(p, TEST_RUN_MARKER), 'x');
      writeFileSync(join(p, 'f'), 'x');
      old(p);
      return p;
    };

    it('removes marked run roots and test-only legacy names; keeps product names as unsure and everything else untouched', async () => {
      const run = dir(`${TEST_RUN_PREFIX}Ab12Cd`, true);
      const unmarked = dir(`${TEST_RUN_PREFIX}Zz99Zz`);
      const legacy = dir('super-end-home-Qq11Ww');
      const media = dir('dc-media-Ab12Cd');
      const probe = dir('dc-agy-probe-Ab12Cd');
      const board = dir('dc-board-Ab12Cd');
      dir('someone-elses-Ab12Cd');
      const fresh = join(tmp, `${TEST_RUN_PREFIX}Fr35hh`); mkdirSync(fresh); writeFileSync(join(fresh, TEST_RUN_MARKER), 'x');
      // A symlink named like a run root, pointing at a marked folder elsewhere: never ours.
      const elsewhere = dir('elsewhere', true);
      symlinkSync(elsewhere, join(tmp, `${TEST_RUN_PREFIX}Ln1kkk`));
      // A marker that is a symlink is no marker.
      const fakeMark = join(tmp, `${TEST_RUN_PREFIX}Fk1mrk`); mkdirSync(fakeMark);
      symlinkSync(join(elsewhere, TEST_RUN_MARKER), join(fakeMark, TEST_RUN_MARKER)); old(fakeMark);

      const got = await scanTestTmp(tmp);
      expect(got.remove.sort()).toEqual([run, legacy].sort());
      expect(got.unsure.sort()).toEqual([media, probe, board].sort());
      expect(await oldTestTmp(tmp)).toEqual(got.remove);
      expect(got.remove).not.toContain(unmarked);
    });
  });

  it.each([
    ['super-end-home-Ab12Cd', true], ['dc-tok-0fq2jn', true], ['dc-t3-todo_list-AVEvpb', true],
    ['dreamcontext-verify-onboarding', true], ['dreamcontext-verify-super-agent-18582', true],
    ['dc-verify-studio-14717-after', true], ['dreamcontext-ios-sim-20565', true],
    ['ac-asset-drift-cache-1795286965667-d8nrqj63ma6', true],
    ['pantry-03wZum', false], ['zzq-home-0PhnkS', false], ['someone-1795286965667-d8nrqj', false],
    ['another-app-lanes-10255', false], ['playwright-artifacts-0GPydi', false],
    ['com.google.Chrome.0HiKxg', false], ['dreamcontext-chat-surface', false],
    ['dc-design-calendar-design', false], ['shots-1795286965667', false], ['trav-1795286965667-d8nrqj', false], ['dc-claude-models-Ab12Cd', false], ['dc-codex-Ab12Cd', false], ['dc-quick-Ab12Cd', false], ['dc-heavy-1a2b3c.lock', false],
  ] as const)('%s is a leftover by name: %s', (name, want) => {
    expect(isOurTestLeftover(name)).toBe(want);
  });

  it('claims a likely-ours name only when its content proves it', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'super-disk-base-'));
    try {
      const make = (name: string, inside: string | null) => {
        const dir = join(tmp, name);
        mkdirSync(dir);
        if (inside) writeFileSync(join(dir, inside), 'x');
        const t = (Date.now() - 2 * 86_400_000) / 1000;
        utimesSync(dir, t, t);
        return dir;
      };
      const ours = [
        make('pantry-Ab12Cd', null),
        make('olr-Ab12Cd', '.dreamcontext'),
        make('zzq-home-Ab12Cd', '_dream_context'),
      ];
      make('pp-Ab12Cd', 'notes.txt');
      make('zzq-home-Zz98Yy', 'notes.txt');
      make('backup-Ab12Cd', null);
      expect((await oldTestTmp(tmp)).sort()).toEqual(ours.sort());
      // The re-check right before removal answers the same for each of them.
      for (const d of ours) expect(await testTmpKind(d)).toBe('test');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

// ── measuring ────────────────────────────────────────────────────────────────────────

describe('measureLeftovers', () => {
  let base: string;
  beforeEach(() => { base = mkdtempSync(join(tmpdir(), 'super-disk-base-')); });
  afterEach(() => rmSync(base, { recursive: true, force: true }));

  const fill = (dir: string, kb: number) => { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'blob'), Buffer.alloc(kb * 1024, 1)); };
  const age = (dir: string, days: number) => { const t = (Date.now() - days * 86_400_000) / 1000; utimesSync(dir, t, t); };

  it('ranks worktrees, Rust targets, Chrome copies, old test temp and run logs; only ours is removable', async () => {
    const wts = join(base, 'worktrees');
    const tmp = join(base, 'tmp');
    const proj = join(base, 'proj');
    fill(join(wts, 'app-super-a', 'src'), 200);
    writeFileSync(join(wts, 'app-super-a', 'desktop-Cargo.txt'), '');
    mkdirSync(join(wts, 'app-super-a', 'desktop'), { recursive: true });
    writeFileSync(join(wts, 'app-super-a', 'desktop', 'Cargo.toml'), '');
    fill(join(wts, 'app-super-a', 'desktop', 'target'), 600);
    fill(join(wts, 'app-super-b'), 50);
    fill(join(tmp, 'com.google.Chrome.chrome_url_fetcher_.Ab12Cd'), 300);
    const oldOne = join(tmp, 'super-end-home-Zx98Yw');
    fill(oldOne, 100); age(oldOne, 2);
    const fresh = join(tmp, 'super-end-home-Qq11Ww');
    fill(fresh, 100);
    fill(join(tmp, 'someone-elses-Ab12Cd'), 400); age(join(tmp, 'someone-elses-Ab12Cd'), 5);
    fill(join(proj, 'tmp', 'develop', 'task-a'), 20);

    const rows = await measureLeftovers({ worktrees: wts, tmp, projects: [proj], removableWorktrees: new Set([join(wts, 'app-super-b')]) });
    const kinds = rows.map((r) => r.kind);
    expect(kinds).toContain('rust-target');
    expect(rows.find((r) => r.kind === 'chrome-copy')).toMatchObject({ count: 1, removable: false });
    expect(rows.find((r) => r.kind === 'test-tmp')).toMatchObject({ count: 1, removable: true });
    expect(rows.find((r) => r.kind === 'develop-logs')).toBeTruthy();
    expect(rows.find((r) => r.path === join(wts, 'app-super-b'))?.removable).toBe(true);
    expect(rows.find((r) => r.path === join(wts, 'app-super-a'))?.removable).toBe(false);
    // Largest first; the fresh test folder and someone else's are not leftovers of ours.
    expect(rows.map((r) => r.bytes)).toEqual([...rows.map((r) => r.bytes)].sort((a, b) => b - a));
    expect(await oldTestTmp(tmp)).toEqual([oldOne]);
  });

  it('re-measures only a folder whose shape moved, and every folder once its size is older than SIZE_TRUST_MS', async () => {
    forgetLeftovers();
    const a = join(base, 'wt-a');
    const b = join(base, 'wt-b');
    fill(join(a, 'src'), 100);
    fill(join(b, 'src'), 100);
    const t0 = 1_000_000;
    const first = await memoDiskUsage([a, b], t0);
    expect(first.get(a)).toBeGreaterThan(90 * 1024);
    // Growth deep inside moves no top-level mtime: trusted until SIZE_TRUST_MS.
    writeFileSync(join(a, 'src', 'blob'), Buffer.alloc(400 * 1024, 1));
    expect((await memoDiskUsage([a, b], t0 + 1)).get(a)).toBe(first.get(a));
    expect((await memoDiskUsage([a, b], t0 + SIZE_TRUST_MS)).get(a)).toBeGreaterThan(390 * 1024);
    // A new top-level entry (a `node_modules` appearing) is measured at once; the other is not.
    fill(join(b, 'node_modules'), 300);
    const third = await memoDiskUsage([a, b], t0 + SIZE_TRUST_MS + 1);
    expect(third.get(b)).toBeGreaterThan(390 * 1024);
    // A folder that is gone is not reported.
    rmSync(b, { recursive: true, force: true });
    expect((await memoDiskUsage([a, b], t0 + SIZE_TRUST_MS + 2)).has(b)).toBe(false);
    forgetLeftovers();
  });

  it('a fresh-measured inner path (a Tauri target built deep in a worktree) re-measures the worktree too', async () => {
    forgetLeftovers();
    const wt = join(base, 'wt');
    fill(join(wt, 'desktop', 'src-tauri'), 10);
    const t0 = 2_000_000;
    const deep = (Date.now() - 120_000) / 1000;
    utimesSync(join(wt, 'desktop'), deep, deep);
    const before = await memoDiskUsage([wt], t0);
    const shape = await shapeOf(wt);
    // The build: only src-tauri's mtime moves, the worktree's direct entries do not.
    fill(join(wt, 'desktop', 'src-tauri', 'target'), 500);
    utimesSync(join(wt, 'desktop'), deep, deep);
    expect(await shapeOf(wt)).toBe(shape);
    const target = join(wt, 'desktop', 'src-tauri', 'target');
    const after = await memoDiskUsage([wt, target], t0 + 1);
    expect(after.get(target)).toBeGreaterThan(490 * 1024);
    expect(after.get(wt)).toBeGreaterThan((before.get(wt) ?? 0) + 490 * 1024);
    forgetLeftovers();
  });

  it('the shape of a folder moves with its direct entries and not with deep files', async () => {
    const d = join(base, 'shape');
    fill(join(d, 'src'), 1);
    const s1 = await shapeOf(d);
    writeFileSync(join(d, 'src', 'deep'), 'x');
    const t = (Date.now() - 60_000) / 1000;
    utimesSync(join(d, 'src'), t, t);
    const s2 = await shapeOf(d);
    expect(s2).not.toBe(s1); // src's own mtime moved (a file was added in it)
    mkdirSync(join(d, 'src', 'nested', 'deeper'), { recursive: true });
    utimesSync(join(d, 'src'), t, t);
    writeFileSync(join(d, 'src', 'nested', 'deeper', 'f'), 'y');
    expect(await shapeOf(d)).toBe(s2);
    expect(await shapeOf(join(base, 'absent'))).toBeNull();
  });
});

// ── super clean, through the route, on a real repo ─────────────────────────────────────

describe('super clean', () => {
  const URL_ = 'https://github.com/acme/product.git';
  let home: string;
  let repo: string;
  let project: string;
  let fakeTmp: string;
  const savedEnv = { ...process.env };
  const g = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf-8' }).trim();

  beforeEach(() => {
    Object.assign(process.env, { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.test', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.test' });
    home = mkdtempSync(join(tmpdir(), 'super-clean-home-'));
    repo = join(home, 'code', 'product');
    mkdirSync(repo, { recursive: true });
    g(repo, 'init', '-q', '-b', 'main');
    writeFileSync(join(repo, 'README.md'), 'one\n');
    g(repo, 'add', '.'); g(repo, 'commit', '-q', '-m', 'init');
    mkdirSync(join(home, '.dreamcontext'), { recursive: true });
    writeFileSync(linkedReposFilePath(home), JSON.stringify({ repos: { [canonicalRemote(URL_) ?? URL_]: repo } }));
    project = mkdtempSync(join(tmpdir(), 'super-clean-proj-'));
    mkdirSync(join(project, '_dream_context', 'state'), { recursive: true });
    writeFileSync(join(project, '_dream_context', 'state', '.config.json'), JSON.stringify({ platforms: [], packs: [], setupVersion: '1', linkedRepos: [{ name: 'product', gitRemoteUrl: URL_ }] }));
    fakeTmp = mkdtempSync(join(tmpdir(), 'super-clean-tmp-'));
  });
  afterEach(() => {
    for (const k of Object.keys(process.env)) if (!(k in savedEnv)) delete process.env[k];
    Object.assign(process.env, savedEnv);
    for (const d of [home, project, fakeTmp]) rmSync(d, { recursive: true, force: true });
  });

  it('dry run lists, a real run removes only ended children\'s clean worktrees on a branch (merged or not: D13, the branch keeps the work) and our old test temp', { timeout: 60_000 }, async () => {
    const merged = await createChildWorktree({ projectRoot: project, repo: 'product', slug: 'done-one', home });
    const unmerged = await createChildWorktree({ projectRoot: project, repo: 'product', slug: 'open-one', home });
    writeFileSync(join(unmerged.path, 'work.txt'), 'x\n'); g(unmerged.path, 'add', '.'); g(unmerged.path, 'commit', '-q', '-m', 'work');
    const live = await createChildWorktree({ projectRoot: project, repo: 'product', slug: 'live-one', home });
    const ours = join(fakeTmp, 'super-end-home-Zx98Yw');
    mkdirSync(ours); writeFileSync(join(ours, 'f'), 'x');
    const t = (Date.now() - 3 * 86_400_000) / 1000; utimesSync(ours, t, t);
    // A marked run root of an old, killed test run: ours.
    const runRoot = join(fakeTmp, `${TEST_RUN_PREFIX}Rn01dd`);
    mkdirSync(runRoot); writeFileSync(join(runRoot, TEST_RUN_MARKER), 'x'); utimesSync(runRoot, t, t);
    // The product's caption folder: a test prefix too, so never removed, however old.
    const product = join(fakeTmp, 'dc-media-Pr0dct');
    mkdirSync(product); writeFileSync(join(product, 'f'), 'x'); utimesSync(product, t, t);
    const chrome = join(fakeTmp, 'com.google.Chrome.chrome_url_fetcher_.Ab12Cd');
    mkdirSync(chrome);

    process.env.HOME = home;
    process.env.TMPDIR = fakeTmp;
    const { handleSuperVerb } = await import('../../src/server/routes/super.js');
    const auto = await import('../../src/lib/super/auto-clean.js');
    const wc = await import('../../src/lib/window-control.js');
    const store = await import('../../src/lib/super/store.js');
    wc.resetWindowControl(); store.resetSuperIndex();
    const root = join(project, '_dream_context');
    const kid = (sid: string, w: { path: string; branch: string }, ended: boolean) => ({ sessionId: sid, brief: sid, adopted: false, startedAt: 1, worktree: w.path, branch: w.branch, ...(ended ? { endedAt: 2 } : {}) });
    writeFileSync(join(root, store.SUPER_STATE_REL), JSON.stringify({
      v: 1, session: 'sup-1', enabled: true, containers: [], queue: [], notes: {}, away: { since: null, events: 0 },
      children: {
        a: kid('a', merged, true), b: kid('b', unmerged, true), c: kid('c', live, false),
        // Ended and merged, but its successor works in the same tree: in use, kept.
        d: kid('d', live, true),
      },
    }));
    const token = wc.mintWindowToken({ send: () => true, vault: 'product', contextRoot: root, sessionId: 'sup-1', mode: 'super' }).token;
    const call = async (body: unknown) => {
      const r = new PassThrough() as unknown as import('node:http').IncomingMessage & PassThrough;
      Object.assign(r, { headers: { host: '127.0.0.1:4173', 'x-dreamcontext-window-token': token }, socket: { remoteAddress: '127.0.0.1' }, method: 'POST', url: '/' });
      setImmediate(() => (r as unknown as PassThrough).end(JSON.stringify(body)));
      const out = { status: 0, json: {} as Record<string, unknown> } as import('node:http').ServerResponse & { status: number; json: Record<string, unknown> };
      (out as unknown as { writeHead: (s: number) => void }).writeHead = (s) => { out.status = s; };
      (out as unknown as { end: (b?: string) => void }).end = (b) => { out.json = b ? JSON.parse(b) : {}; };
      await handleSuperVerb(r, out, { verb: 'clean' });
      // A background job (field 2026-12-20: the sweep outlived the request): it answers at once,
      // the result lands in ~/.dreamcontext/super-clean.json.
      expect(out.status).toBe(200);
      expect((out.json.result as { started: boolean }).started).toBe(true);
      await auto._cleanJobSettled();
      const job = await auto.readCleanJob(home);
      expect(job?.state).toBe('done');
      return { status: out.status, json: { result: job!.result } as Record<string, unknown> };
    };

    // The sweep plans in the worktree root's real spelling (lsof reports real paths).
    const R = (p: string) => realpathSync(p);
    const mergedReal = R(merged.path);
    const unmergedReal = R(unmerged.path);
    // No flag is a dry run (an older CLI sent `dryRun: false`: still only a list).
    for (const body of [{}, { dryRun: false }, { dryRun: true }]) {
      const dry = await call(body);
      expect(dry.status).toBe(200);
      const plan = dry.json.result as { dryRun: boolean; items: Array<{ path: string; category: string }>; kept: Array<{ path: string; reason: string; count?: number }>; keptTotals: Record<string, { count: number }> };
      expect(plan.dryRun).toBe(true);
      // Our old test temp is ONE row for all its folders (thousands on a real machine).
      expect(plan.items.map((i) => i.path).sort()).toEqual([R(merged.path), R(unmerged.path), fakeTmp].sort());
      expect(plan.items.find((i) => i.category === 'test-tmp')).toMatchObject({ count: 2 });
      // The product-named one is counted apart: not sure, not deleted.
      expect(plan.kept.find((k) => k.reason === 'test-tmp-unsure')).toMatchObject({ path: fakeTmp, count: 1 });
      expect(plan.keptTotals['test-tmp-unsure']).toMatchObject({ count: 1 });
      expect(plan.items.find((i) => i.category === 'test-tmp')).not.toHaveProperty('remove');
      expect(plan.items.find((i) => i.path === R(merged.path))?.category).toBe('child-worktree');
      expect(plan.items.find((i) => i.path === R(unmerged.path))?.category).toBe('child-worktree');
      expect(plan.kept.find((k) => k.path === R(live.path))?.reason).toBe('live-child');
      expect(existsSync(merged.path)).toBe(true);
      expect(existsSync(ours)).toBe(true);
    }

    const real = await call({ apply: true });
    // --apply is one automatic round: its one line, also in super state machine.autoClean.
    expect((real.json.result as { line: string }).line).toMatch(/2 worktrees removed, 0 build outputs stripped, 2 temp folders/);
    expect((await auto.lastAutoClean(home))?.trigger).toBe('manual');
    void mergedReal; void unmergedReal;
    expect(existsSync(merged.path)).toBe(false);
    expect(existsSync(ours)).toBe(false);
    expect(existsSync(runRoot)).toBe(false);
    expect(existsSync(product)).toBe(true);
    // Kept: both branches (the unmerged one with its commit), a live child's worktree, Chrome's folder.
    expect(g(repo, 'branch', '--list', merged.branch)).toContain(merged.branch);
    expect(g(repo, 'log', '-1', '--format=%s', unmerged.branch)).toBe('work');
    for (const p of [live.path, chrome]) expect(existsSync(p)).toBe(true);
    expect(existsSync(unmerged.path)).toBe(false);
    const s = await store.readSuperState(root);
    expect(s.children.a.worktree).toBeUndefined();
    expect(s.children.b.worktree).toBeUndefined();
    // K5: a removal deletes the worktree from the record, never the branch.
    expect(s.children.a.branch).toBe(merged.branch);
    expect(s.children.b.branch).toBe(unmerged.branch);
  });
});

describe('super state fences leftover paths (D10)', () => {
  it('a folder name a child chose reaches the super agent fenced', () => {
    const src = readFileSync(resolve(__dirname, '../../src/server/routes/super.ts'), 'utf-8');
    expect(src).toContain('const leftovers = left.top.map((r) => ({ ...r, path: wrapUntrusted(vault, r.path) }));');
    expect(src).not.toContain('leftovers: left.top,');
  });
});
