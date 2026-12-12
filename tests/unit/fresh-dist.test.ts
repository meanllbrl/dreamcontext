/**
 * No test run starts on a stale dist/ (tests/setup/fresh-dist.ts), however the run was started.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { DIST_INPUT_DIRS, DIST_INPUT_FILES, distInputsHash, distStaleReason, writeDistInputsStamp } from '../../scripts/dist-inputs.mjs';
import { ensureFreshDist } from '../setup/fresh-dist.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function put(root: string, rel: string, text: string): void {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
}

function checkout(): string {
  const root = mkdtempSync(join(tmpdir(), 'dc-fresh-dist-'));
  dirs.push(root);
  put(root, 'package.json', '{}');
  put(root, 'src/cli.ts', 'export const a = 1;\n');
  return root;
}

/** What `build:cli` leaves behind, as far as the check reads it. */
function build(root: string): void {
  const hash = distInputsHash(root);
  put(root, 'dist/index.js', '');
  writeDistInputsStamp(join(root, 'dist'), hash);
}

describe('distStaleReason', () => {
  it('reads a missing, an unstamped and an outdated dist/ as stale', () => {
    const root = checkout();
    expect(distStaleReason(root)).toBe('there is no dist/index.js');
    put(root, 'dist/index.js', '');
    expect(distStaleReason(root)).toBe('dist/ does not say which sources built it');
    build(root);
    expect(distStaleReason(root)).toBeNull();
    put(root, 'src/lib/new.ts', 'export const b = 2;\n');
    expect(distStaleReason(root)).toBe('the sources changed since dist/ was built');
  });

  it('stays fresh when only tests or docs changed', () => {
    const root = checkout();
    build(root);
    put(root, 'tests/unit/a.test.ts', '');
    put(root, 'README.md', 'x');
    // Regenerated example boards are not copied into dist/.
    put(root, 'skill-draw/examples/Chart Kit.excalidraw.md', 'x');
    expect(distStaleReason(root)).toBeNull();
  });
});

describe('ensureFreshDist', () => {
  it('builds once when stale and not at all when fresh', async () => {
    const root = checkout();
    let builds = 0;
    const o = { root, build: (r: string) => { builds += 1; build(r); } };
    expect((await ensureFreshDist(o)).state).toBe('built');
    expect((await ensureFreshDist(o)).state).toBe('fresh');
    expect(builds).toBe(1);
  });

  it('two runs at once build once', async () => {
    const root = checkout();
    let builds = 0;
    const o = { root, build: (r: string) => { builds += 1; build(r); }, pollMs: 5 };
    const got = await Promise.all([ensureFreshDist(o), ensureFreshDist(o)]);
    expect(got.map((g) => g.state).sort()).toEqual(['built', 'fresh']);
    expect(builds).toBe(1);
  });

  it('stops the run when the build fails or leaves dist/ stale', async () => {
    const root = checkout();
    await expect(ensureFreshDist({ root, build: () => { throw new Error('boom'); } })).rejects.toThrow(/NO TEST RAN[\s\S]*boom/);
    await expect(ensureFreshDist({ root, build: () => {} })).rejects.toThrow(/NO TEST RAN/);
    // The lock is released either way: the next run builds.
    expect((await ensureFreshDist({ root, build })).state).toBe('built');
  });

  it('never rebuilds under another live run, and does once that run ended', async () => {
    const root = checkout();
    // The parent process stands for the other run: a pid that is alive and is not ours.
    const first = await ensureFreshDist({ root, build, hold: true, pid: process.ppid });
    put(root, 'src/cli.ts', 'export const a = 2;\n');
    await expect(ensureFreshDist({ root, build })).rejects.toThrow(/NO TEST RAN[\s\S]*another test run/);
    first.done();
    expect((await ensureFreshDist({ root, build })).state).toBe('built');
  });
});

describe('the wiring', () => {
  const repo = (rel: string) => readFileSync(join(__dirname, '..', '..', rel), 'utf-8');

  it('vitest runs the check before any test, and the build writes the stamp it reads', () => {
    expect(repo('vitest.config.ts')).toContain("globalSetup: ['tests/setup/run-tmp.ts', 'tests/setup/fresh-dist.ts']");
    expect(repo('tsup.config.ts')).toContain("writeDistInputsStamp('dist', distInputs)");
  });

  it('every build script tsup.config.ts imports counts as a build input', () => {
    const imported = [...repo('tsup.config.ts').matchAll(/from '\.\/(scripts\/[^']+)'/g)].map((m) => m[1]);
    for (const f of imported) expect(DIST_INPUT_FILES).toContain(f);
  });

  it('every file src/ imports from outside the hashed folders counts as a build input', () => {
    const top = join(__dirname, '..', '..');
    const outside: string[] = [];
    const walk = (dir: string): void => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, e.name);
        if (e.isDirectory()) { walk(path); continue; }
        if (!/\.[cm]?tsx?$/.test(e.name)) continue;
        // Type-only imports are erased from the bundle.
        const text = readFileSync(path, 'utf-8');
        for (const m of text.matchAll(/^\s*(?:import|export)(?!\s+type\b)[^'"\n]*?(?:from\s+)?['"](\.\.?\/[^'"]+)['"]/gm)) {
          const rel = relative(top, resolve(dir, m[1])).split(sep).join('/');
          if (!DIST_INPUT_DIRS.includes(rel.split('/')[0])) outside.push(rel);
        }
      }
    };
    walk(join(top, 'src'));
    expect(outside.length).toBeGreaterThan(0);
    for (const f of outside) expect(DIST_INPUT_FILES).toContain(f);
  });
});
