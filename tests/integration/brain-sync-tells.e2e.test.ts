import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createProgram } from '../../src/cli/program.js';
import { waitingFiles } from '../../src/lib/git-sync/sync-health.js';
import { AUTO_SYNC_ARGS, noteSyncOutcome, parseOutcome } from '../../src/lib/brain-auto-sync.js';
import { listInboxRows } from '../../src/lib/owner-inbox.js';
import { CODE, JSON_FILE, bothChanged, cleanUp, code, git, has, json, noNetwork, read, remote, sync, temp, twoMacs, write } from '../setup/two-macs.js';

/** What a sync tells, and what it leaves on this Mac. */

beforeAll(() => noNetwork(true));
afterAll(() => noNetwork(false));
afterEach(cleanUp);

describe('a file that waits is named', () => {
  it('in the JSON line the app reads, and in the list that keeps the notice true', async () => {
    const m = await twoMacs();
    await bothChanged(m, [JSON_FILE, CODE]);
    let printed = '';
    const log = vi.spyOn(console, 'log').mockImplementation((s: unknown) => { printed += `${String(s)}\n`; });
    const cwd = vi.spyOn(process, 'cwd').mockReturnValue(m.b);
    try { await createProgram().parseAsync(['node', 'dreamcontext', ...AUTO_SYNC_ARGS]); } finally { log.mockRestore(); cwd.mockRestore(); }
    const out = parseOutcome(printed);
    expect(out).toMatchObject({ action: 'pushed' });
    const names = [JSON_FILE, CODE].sort();
    expect(out!.held?.map((h) => h.path).sort()).toEqual(names);
    expect(waitingFiles(m.b)!.map((h) => h.path).sort()).toEqual(names);
    expect(waitingFiles(m.a)).toEqual([]);
  });
});

describe('a held file that comes to hold a secret', () => {
  // The second one always had a line that only looks like a key: it is no reason to keep the file waiting.
  it.each([['plain', JSON_FILE, ''], ['with an ordinary `secret:` line', CODE, "const say = { secret: 'A password is not written here.' };\n"]])('is told of it, and no longer once the secret is gone: %s', async (_, file, line) => {
    const m = await twoMacs();
    const home = temp('dc-tells-home-');
    const tell = () => { noteSyncOutcome(m.b, { action: 'pushed', note: null, held: waitingFiles(m.b)! }, { home }); return listInboxRows(m.b, home).map((r) => [r.ref, JSON.parse(r.detail!).note]); };
    const text = (v: string) => (file === CODE ? code(v) : json(v)) + line;
    await bothChanged(m, [file]);
    write(m.b, file, text('30 (B)'));
    await sync(m.b);
    expect(waitingFiles(m.b)).toEqual([{ path: file, reason: 'both-changed' }]);
    expect(tell()).toEqual([]);
    write(m.b, file, text(`ghp_${'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'}`));
    await sync(m.b);
    expect(waitingFiles(m.b)).toEqual([{ path: file, reason: 'kept-out' }]);
    expect(tell()).toEqual([['kept-out', file.replace('_dream_context/', '')]]);
    write(m.b, file, text('30 (B)'));
    await sync(m.b);
    expect(waitingFiles(m.b)).toEqual([{ path: file, reason: 'both-changed' }]);
    expect(tell()).toEqual([]);
  });
});

describe('scratch stays on this Mac', () => {
  it('a sync sends nothing new under tmp/; what was shared before stays shared on both sides', async () => {
    const m = await twoMacs();
    // Shared while an older version still sent it.
    write(m.a, 'tmp/shared/report.md', '# Shared\n');
    git(m.a, 'add', '-f', 'tmp/shared/report.md');
    git(m.a, 'commit', '-qm', 'a report');
    write(m.a, 'tmp/trial/run.log', 'scratch\n');
    write(m.a, 'src/tmp/keep.ts', 'export {};\n');
    expect((await sync(m.a)).action).toBe('pushed');
    expect(remote(m, 'tmp/trial/run.log')).toBeNull();
    expect(remote(m, 'src/tmp/keep.ts')).toBe('export {};\n');
    expect(has(m.a, 'tmp/trial/run.log')).toBe(true);
    await sync(m.b);
    expect(read(m.b, 'tmp/shared/report.md')).toBe('# Shared\n');
    // A later edit of the shared one still travels.
    write(m.b, 'tmp/shared/report.md', '# Shared, second\n');
    await sync(m.b);
    await sync(m.a);
    expect(read(m.a, 'tmp/shared/report.md')).toBe('# Shared, second\n');
  });

  it('a project that lets a folder of tmp/ through keeps its own rule', async () => {
    const m = await twoMacs({ '.gitignore': 'tmp/*\n!tmp/reports/\n' });
    write(m.a, 'tmp/reports/a.md', 'a\n');
    write(m.a, 'tmp/x.log', 'x\n');
    await sync(m.a);
    expect(remote(m, 'tmp/reports/a.md')).toBe('a\n');
    expect(remote(m, 'tmp/x.log')).toBeNull();
    expect(readFileSync(join(m.a, '.gitignore'), 'utf-8')).not.toMatch(/^\/tmp\/\*$/m);
  });
});
