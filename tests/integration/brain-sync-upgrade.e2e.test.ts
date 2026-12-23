import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { uptime } from 'node:os';
import { join } from 'node:path';
import { readBrainLocal, writeBrainLocal } from '../../src/lib/setup-config.js';
import { readSyncHealth, syncProblems } from '../../src/lib/git-sync/sync-health.js';
import { syncLockPath } from '../../src/lib/git-sync/sync-run.js';
import { CODE, JSON_FILE, NOTE, QUIET, bothChanged, cleanUp, code, ctx, deadPid, fakeGit, git, has, heldNames, json, keptTexts, noNetwork, openOldMerge, quiet, read, remote, sync, syncLog, twoMacs, write, type Macs } from '../setup/two-macs.js';

/** The first sync after the update, on a Mac an older version left stuck (criterion 16). */

beforeAll(() => noNetwork(true));
afterAll(() => noNetwork(false));
afterEach(() => { delete process.env.DREAMCONTEXT_SYNC_LIMIT_MS; cleanUp(); });

async function stuck(hours = 72, which?: readonly string[]): Promise<Macs> {
  const m = await twoMacs();
  await bothChanged(m, which);
  openOldMerge(m.b, { hours });
  return m;
}

describe('an older version\'s open merge', () => {
  it('days old, with an old lock of a dead process: shown first, then finished: the note joined, the rest held, sent', async () => {
    const m = await stuck();
    writeFileSync(syncLockPath(ctx(m.b)), JSON.stringify({ pid: deadPid(), at: Date.now() - 7 * 24 * 60 * 60_000 }));
    const h = readSyncHealth(m.b);
    expect(h).toMatchObject({ oldMerge: true, unmerged: 3 });
    expect(syncProblems(h).map((p) => p.code)).toContain('old-merge');

    expect((await sync(m.b)).action).toBe('pushed');
    expect(quiet(m.b)).toEqual(QUIET);
    expect(readBrainLocal(m.b).pendingAgentMerge).toBeFalsy();
    expect(remote(m, NOTE)).toContain('20 (A)');
    expect(remote(m, NOTE)).toContain('30 (B)');
    expect(heldNames(m.b)).toEqual([JSON_FILE, CODE].sort());
    expect(read(m.b, JSON_FILE)).toBe(json('30 (B)')); // mine, never a text with markers
    expect(read(m.b, CODE)).toBe(code('30 (B)'));
    expect(remote(m, CODE)).toBe(code('20 (A)'));
    // Its report files moved away, and the log says what was carried over.
    expect(readdirSync(join(ctx(m.b), 'state', '.brain-merge')).filter((n) => /report\.json|\.(base|ours|theirs)\.md$/.test(n))).toEqual([]);
    expect(syncLog(m.b)).toMatch(/old merge/);
    expect(syncProblems(readSyncHealth(m.b))).toEqual([]);
  });

  it('a file settled by hand stays as written; a marked file somebody wrote into keeps every line', async () => {
    const m = await stuck();
    write(m.b, CODE, code('25, by hand'));
    const marked = read(m.b, NOTE).replace('- Nothing yet.', '- Written later by a sleep.');
    write(m.b, NOTE, marked);
    write(m.b, JSON_FILE, `${read(m.b, JSON_FILE)}\n`);
    const markedJson = read(m.b, JSON_FILE);
    expect((await sync(m.b)).action).toBe('pushed');
    expect(remote(m, CODE)).toBe(code('25, by hand'));
    for (const t of ['Written later by a sleep.', '20 (A)', '30 (B)']) expect(remote(m, NOTE)).toContain(t);
    expect(remote(m, NOTE)).not.toMatch(/^(<{7}|>{7}|={7})/m);
    expect(read(m.b, JSON_FILE)).toBe(json('30 (B)'));
    expect(keptTexts(m.b)).toContain(markedJson);
  });

  it('one opened an hour ago is somebody\'s live work: left as it is', async () => {
    const m = await stuck(1, [NOTE]);
    const before = read(m.b, NOTE);
    expect((await sync(m.b)).action).toBe('already-awaiting-agent');
    expect(read(m.b, NOTE)).toBe(before);
    expect(quiet(m.b).mergeHead).toBe(true);
  });

  it('a merge the older version backed out (only the flag is left): the next sync simply merges', async () => {
    const m = await twoMacs();
    await bothChanged(m, [NOTE]);
    writeBrainLocal(m.b, { pendingAgentMerge: true });
    expect((await sync(m.b)).action).toBe('pushed');
    expect(readBrainLocal(m.b).pendingAgentMerge).toBeFalsy();
    expect(remote(m, NOTE)).toContain('30 (B)');
  });
});

describe('an older app\'s lock', () => {
  // Process 1 has run since the Mac started: a living program that is no sync, older than the lock.
  it.skipIf(uptime() < 3 * 3600)('held for over an hour by a living process that is no sync: not taken, the answer says to restart the app', async () => {
    const m = await twoMacs();
    await sync(m.b); // makes the folder the lock lives in
    writeFileSync(syncLockPath(ctx(m.b)), JSON.stringify({ pid: 1, at: Date.now() - 2 * 60 * 60_000 }));
    write(m.b, 'src/x.ts', 'x\n');
    const r = await sync(m.b);
    expect(r.action).toBe('locked');
    expect(r.note).toMatch(/older version of the app \(pid 1\)\. Restart the app/);
    expect(syncProblems(readSyncHealth(m.b)).map((p) => [p.code, p.fix])).toContainEqual(['lock', 'Restart the dreamcontext app']);
    expect(remote(m, 'src/x.ts')).toBeNull();
  });
});

describe('the boards beside an old merge that still waits (criterion 8, hash-object)', () => {
  it('a git that never answers there fails the exchange alone: the lock goes, the log names it', async () => {
    const BOARD = '_dream_context/whiteboards/plan/board.excalidraw.md';
    const m = await twoMacs({ [BOARD]: '# board\n' });
    await bothChanged(m, [NOTE]);
    openOldMerge(m.b, { hours: 1 });
    write(m.b, BOARD, '# board, mine\n');
    const before = git(m.bare, 'rev-parse', 'main');
    const fake = fakeGit('[ "$sub" = hash-object ] && exec sleep 60');
    process.env.DREAMCONTEXT_SYNC_LIMIT_MS = '1500';
    fake.on();
    let r;
    try { r = await sync(m.b); } finally { fake.off(); delete process.env.DREAMCONTEXT_SYNC_LIMIT_MS; }
    expect(r.action).toBe('already-awaiting-agent');
    expect(r.boards?.error).toMatch(/timed out/);
    expect(syncLog(m.b)).toMatch(/TIMEOUT at boards: git hash-object/);
    expect(has(m.b, '_dream_context/state/.brain-merge/.lock')).toBe(false);
    expect(git(m.bare, 'rev-parse', 'main')).toBe(before);
    expect(existsSync(join(m.b, '.git/MERGE_HEAD'))).toBe(true);
    expect(readFileSync(join(m.b, BOARD), 'utf-8')).toBe('# board, mine\n');
  });
});
