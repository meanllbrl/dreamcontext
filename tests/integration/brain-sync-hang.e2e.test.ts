import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { JSON_FILE, NOTE, QUIET, bothChanged, cleanUp, fakeGit, git, has, json, noNetwork, quiet, read, remote, sync, syncLog, twoMacs, write } from '../setup/two-macs.js';

/** A git that never answers (2026-12-23: a sync held the brain lock for 8 days): the sync ends, and nothing half done leaves. */

beforeAll(() => noNetwork(true));
afterAll(() => noNetwork(false));
afterEach(() => { delete process.env.DREAMCONTEXT_SYNC_LIMIT_MS; cleanUp(); });

describe('criterion 8: a git that never answers', () => {
  it.each(['merge', 'read-tree', 'commit', 'show'])('git %s hangs: nothing is pushed, nothing is lost, the next healthy sync completes', async (sub) => {
    const m = await twoMacs();
    await bothChanged(m);
    write(m.b, '_dream_context/knowledge/from-b.md', '# B\n');
    write(m.b, '_dream_context/state/.sleep.json', '{"debt":7}\n');
    const before = git(m.bare, 'rev-parse', 'main');
    const fake = fakeGit(`[ "$sub" = ${sub} ] && exec sleep 60`);
    process.env.DREAMCONTEXT_SYNC_LIMIT_MS = '1500';
    fake.on();
    let failed: unknown = null;
    try { await sync(m.b).catch((e) => { failed = e; }); } finally { fake.off(); delete process.env.DREAMCONTEXT_SYNC_LIMIT_MS; }
    expect(String(failed)).toMatch(/timed out/);
    expect(git(m.bare, 'rev-parse', 'main')).toBe(before);
    expect(has(m.b, '_dream_context/state/.brain-merge/.lock')).toBe(false);
    expect(syncLog(m.b)).toMatch(new RegExp(`TIMEOUT at .*git ${sub}`));
    expect(read(m.b, JSON_FILE)).toBe(json('30 (B)'));
    expect(read(m.b, '_dream_context/state/.sleep.json')).toBe('{"debt":7}\n');

    const r = await sync(m.b);
    expect(r.action).toBe('pushed');
    expect(quiet(m.b)).toEqual(QUIET);
    expect(remote(m, NOTE)).toContain('30 (B)');
    expect(remote(m, '_dream_context/knowledge/from-b.md')).toBe('# B\n');
    expect(remote(m, JSON_FILE)).toBe(json('20 (A)'));
  });
});
