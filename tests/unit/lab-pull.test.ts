import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { syncAll, syncInsight, planSyncInsight } from '../../src/lib/lab/sync.js';
import { getInsight, parsePull, readCache } from '../../src/lib/lab/store.js';
import { PULL_ENV_FLAG } from '../../src/lib/lab/pull.js';

let base: string;
let root: string; // the brain (<project>/_dream_context)

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'dc-lab-pull-'));
  root = join(base, '_dream_context');
  for (const d of ['insights', 'scripts', 'pull', 'data']) mkdirSync(join(root, 'lab', d), { recursive: true });
  // The insight script: reads the local copy, refuses a stale one (like a connected project's pull script).
  writeFileSync(join(root, 'lab', 'scripts', 'reader.mjs'), [
    "import { readFileSync } from 'node:fs';",
    "export default async function () {",
    "  const snap = JSON.parse(readFileSync(new URL('../data/snap.json', import.meta.url), 'utf8'));",
    "  if (snap.stale) throw new Error('snapshot is stale, refresh the data');",
    "  return [{ name: 'default', points: [{ t: '2026-12-01', v: snap.v }] }];",
    '}',
  ].join('\n'));
  writeFileSync(join(root, 'lab', 'data', 'snap.json'), JSON.stringify({ stale: true, v: 1 }));
  // The pull: writes a fresh copy and counts its runs. cwd is the project root.
  writeFileSync(join(root, 'lab', 'pull', 'fresh.mjs'), [
    "import { appendFileSync, writeFileSync } from 'node:fs';",
    "writeFileSync('_dream_context/lab/data/snap.json', JSON.stringify({ stale: false, v: 42 }));",
    "appendFileSync('_dream_context/lab/data/runs.txt', 'x');",
  ].join('\n'));
  writeFileSync(join(root, 'lab', 'pull', 'broken.sh'), 'echo "upstream said no" >&2\nexit 3\n');
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
  delete process.env.DREAMCONTEXT_LAB_PULL_TIMEOUT_MS;
  delete process.env[PULL_ENV_FLAG];
});

function insight(slug: string, pull: string | null): void {
  writeFileSync(join(root, 'lab', 'insights', `${slug}.md`), [
    '---',
    `title: ${slug}`,
    'render: number',
    'source:',
    '  adapter: script',
    '  script:',
    '    file: scripts/reader.mjs',
    ...(pull === null ? [] : [`pull: ${pull}`]),
    '---',
    '## Meaning',
    'x',
    '',
  ].join('\n'));
}

const runs = () => (existsSync(join(root, 'lab', 'data', 'runs.txt')) ? readFileSync(join(root, 'lab', 'data', 'runs.txt'), 'utf8').length : 0);

describe('lab pull step', () => {
  it('parses the short and the long form, and keeps a malformed one visible', () => {
    expect(parsePull('pull/a.mjs')).toEqual({ file: 'pull/a.mjs', timeout_seconds: 300 });
    expect(parsePull({ file: 'pull/a.sh', timeout_seconds: 99999 })).toEqual({ file: 'pull/a.sh', timeout_seconds: 1800 });
    expect(parsePull({ nope: 1 })).toEqual({ file: '', timeout_seconds: 300 });
    insight('none', null);
    expect(getInsight(root, 'none')?.pull).toBeUndefined();
  });

  it('a forced sync runs the pull first, then fetches the fresh copy', async () => {
    insight('mrr', 'pull/fresh.mjs');
    const r = await syncInsight(root, 'mrr', { force: 'user' });
    expect(r.status).toBe('ok');
    expect(r.latest).toBe(42);
    expect(runs()).toBe(1);
    expect(planSyncInsight(root, 'mrr', { force: 'user' }).detail).toMatch(/^data pull pull\/fresh\.mjs first/);
  });

  it('without a pull the stale copy still fails (the old behaviour)', async () => {
    insight('mrr', null);
    const r = await syncInsight(root, 'mrr', { force: 'user' });
    expect(r.status).toBe('failed');
  });

  it('a failed pull fails the sync, keeps the last good data and says so', async () => {
    insight('mrr', 'pull/fresh.mjs');
    await syncInsight(root, 'mrr', { force: 'user' });
    const good = readCache(root, 'mrr')!;
    insight('mrr', 'pull/broken.sh');
    const r = await syncInsight(root, 'mrr', { force: 'user' });
    expect(r.status).toBe('failed');
    expect(r.error).toMatch(/Data pull pull\/broken\.sh failed \(exit 3\): upstream said no/);
    expect(r.error).toContain(good.fetchedAt);
    const after = readCache(root, 'mrr')!;
    expect(after.fetchedAt).toBe(good.fetchedAt);
    expect(after.latest).toBe(42);
    expect(after.error).toBe(r.error);
  });

  it('refuses a path outside the brain and a symlink', async () => {
    writeFileSync(join(base, 'outside.mjs'), 'process.exit(0)');
    insight('out', '../../outside.mjs');
    expect((await syncInsight(root, 'out', { force: 'user' })).error).toMatch(/escapes the brain/);
    symlinkSync(join(base, 'outside.mjs'), join(root, 'lab', 'pull', 'link.mjs'));
    insight('lnk', 'pull/link.mjs');
    expect((await syncInsight(root, 'lnk', { force: 'user' })).error).toMatch(/symlink/);
    symlinkSync(base, join(root, 'lab', 'pull', 'dir'));
    insight('dir', 'pull/dir/outside.mjs');
    expect((await syncInsight(root, 'dir', { force: 'user' })).error).toMatch(/symlink/);
    insight('ext', 'scripts/reader.txt');
    writeFileSync(join(root, 'lab', 'scripts', 'reader.txt'), '');
    expect((await syncInsight(root, 'ext', { force: 'user' })).error).toMatch(/\.mjs, \.js, \.cjs or \.sh/);
  });

  it('syncAll pulls a shared script once for every insight that uses it', async () => {
    insight('a', 'pull/fresh.mjs');
    insight('b', 'pull/fresh.mjs');
    insight('c', 'pull/fresh.mjs');
    const { results, failed } = await syncAll(root, { force: 'user' });
    expect(failed).toEqual([]);
    expect(results.map((r) => r.latest)).toEqual([42, 42, 42]);
    expect(runs()).toBe(1);
  });

  it('an automatic run that is fresh by TTL does not pull', async () => {
    insight('a', 'pull/fresh.mjs');
    await syncInsight(root, 'a', { force: 'user' });
    await syncAll(root, {});
    expect(runs()).toBe(1);
  });

  it('a pull that hangs times out and fails the sync', async () => {
    writeFileSync(join(root, 'lab', 'pull', 'hang.mjs'), 'setInterval(() => {}, 1000);');
    insight('a', 'pull/hang.mjs');
    process.env.DREAMCONTEXT_LAB_PULL_TIMEOUT_MS = '300';
    const r = await syncInsight(root, 'a', { force: 'user' });
    expect(r.status).toBe('failed');
    expect(r.error).toMatch(/timed out/);
  });

  it('a pull whose escaped child keeps the pipes open still settles on its own exit', async () => {
    writeFileSync(join(root, 'lab', 'pull', 'escape.mjs'), [
      "import { spawn } from 'node:child_process';",
      "import { writeFileSync } from 'node:fs';",
      "spawn(process.execPath, ['-e', 'setTimeout(() => {}, 4000)'], { detached: true, stdio: 'inherit' }).unref();",
      "writeFileSync('_dream_context/lab/data/snap.json', JSON.stringify({ stale: false, v: 7 }));",
    ].join('\n'));
    insight('a', 'pull/escape.mjs');
    const t0 = Date.now();
    const r = await syncInsight(root, 'a', { force: 'user' });
    expect(r.status).toBe('ok');
    expect(r.latest).toBe(7);
    expect(Date.now() - t0).toBeLessThan(3000);
  });

  it('inside a pull (a pull that calls lab sync) the pull is not started again', async () => {
    insight('a', 'pull/fresh.mjs');
    process.env[PULL_ENV_FLAG] = '1';
    await syncInsight(root, 'a', { force: 'user' });
    expect(runs()).toBe(0);
  });
});
