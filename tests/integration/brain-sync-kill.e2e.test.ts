import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { tryHoldSync } from '../../src/lib/git-sync/sync-hold.js';
import { landingJournalPath } from '../../src/lib/git-sync/sync-run.js';
import { CODE, JSON_FILE, NOTE, QUIET, bothChanged, cleanUp, cli, code, ctx, fakeGit, git, has, heldNames, json, noNetwork, quiet, read, remote, sync, syncLog, twoMacs, write, type Macs } from '../setup/two-macs.js';

/**
 * The sync killed at every step (criterion 10): the real command line, ended from inside its own
 * git call. The folder is never left half done, and the next sync finishes.
 */

beforeAll(() => noNetwork(true));
afterAll(() => noNetwork(false));
afterEach(cleanUp);

/** Shell that is true inside the project's own folder (not in the side merge's). */
const here = (m: Macs): string => `[ "$(pwd -P)" = "$(cd "${m.b}" && pwd -P)" ]`;

const STAGES: [string, (m: Macs) => string][] = [
  ['the fetch', () => '[ "$sub" = fetch ]'],
  ['the checkpoint', (m) => `[ "$sub" = commit ] && ${here(m)}`],
  ['the side merge', () => '[ "$sub" = merge ]'],
  ['the landing, before the files are written', (m) => `[ "$sub" = read-tree ] && [ -e "${landingJournalPath(ctx(m.b))}" ]`],
  ['the landing, between the files and the branch', (m) => `[ "$sub" = update-ref ] && [ -e "${landingJournalPath(ctx(m.b))}" ]`],
  ['the push', () => '[ "$sub" = push ]'],
];

async function ready(): Promise<Macs> {
  const m = await twoMacs({ 'src/old.ts': 'old\n' });
  write(m.a, '_dream_context/knowledge/from-a.md', '# A\n');
  write(m.a, 'src/old.ts', 'old, changed by A\n');
  await bothChanged(m);
  write(m.b, '_dream_context/knowledge/from-b.md', '# B\n');
  write(m.b, '_dream_context/state/.sleep.json', '{"debt":7}\n');
  return m;
}

/** One sync, ended when `when` first holds. `act` runs in the git call that ends it. */
function killAt(m: Macs, when: string, act: string): void {
  const once = join(m.b, '..', 'killed');
  const fake = fakeGit(`if ${when} && [ ! -e "${once}" ]; then touch "${once}"; ${act}; fi`);
  const r = cli(m.b, ['brain', 'sync'], fake.env);
  expect(existsSync(once), r.out).toBe(true);
  expect(r.signal ?? r.status, r.out).not.toBe(0);
}

function everythingArrived(m: Macs): void {
  expect(quiet(m.b)).toEqual(QUIET);
  expect(read(m.b, NOTE)).toContain('20 (A)');
  expect(read(m.b, NOTE)).toContain('30 (B)');
  expect(remote(m, NOTE)).toBe(read(m.b, NOTE));
  expect(read(m.b, JSON_FILE)).toBe(json('30 (B)'));
  expect(read(m.b, CODE)).toBe(code('30 (B)'));
  expect(remote(m, JSON_FILE)).toBe(json('20 (A)'));
  expect(remote(m, CODE)).toBe(code('20 (A)'));
  expect(heldNames(m.b)).toEqual([JSON_FILE, CODE].sort());
  expect(read(m.b, '_dream_context/knowledge/from-a.md')).toBe('# A\n');
  expect(remote(m, '_dream_context/knowledge/from-b.md')).toBe('# B\n');
  expect(read(m.b, 'src/old.ts')).toBe('old, changed by A\n');
  expect(read(m.b, '_dream_context/state/.sleep.json')).toBe('{"debt":7}\n');
  // Nothing went missing: the only differences to the remote are the two held files.
  expect(git(m.b, 'diff', '--name-only', 'origin/main').split('\n').filter(Boolean).sort()).toEqual([JSON_FILE, CODE].sort());
  expect(git(m.bare, 'rev-parse', 'main')).toBe(git(m.b, 'rev-parse', 'HEAD'));
}

describe('killed at each stage', () => {
  it.each(STAGES.flatMap(([n, w]) => (['KILL', 'TERM'] as const).map((sig) => [sig, n, w] as const)))('SIG%s at %s: no half merge, an edit made after it stays, the next sync completes', async (sig, _n, when) => {
    const m = await ready();
    killAt(m, when(m), `kill -${sig} $PPID; exit 1`);
    const after = quiet(m.b);
    expect(after.mergeHead).toBe(false);
    expect(after.unmerged).toBe('');
    write(m.b, 'src/after.ts', 'written after the kill\n');
    expect((await sync(m.b)).action).toBe('pushed');
    everythingArrived(m);
    expect(remote(m, 'src/after.ts')).toBe('written after the kill\n');
  });

  it('killed while the files were being written, one of them cut off and git\'s own lock left behind: finished, a later edit of another file kept', async () => {
    const m = await ready();
    const [note, old, lock] = [join(m.b, '_dream_context/knowledge/from-a.md'), join(m.b, 'src/old.ts'), join(m.b, '.git/index.lock')];
    killAt(m, STAGES[3][1](m), `printf '#' > "${note}"; printf 'old, changed by A\\n' > "${old}"; : > "${lock}"; kill -KILL $PPID; exit 1`);
    write(m.b, 'src/old.ts', 'edited by me after the kill\n');
    const r = await sync(m.b);
    expect(r.action).toBe('pushed');
    expect(quiet(m.b)).toEqual(QUIET);
    expect(read(m.b, '_dream_context/knowledge/from-a.md')).toBe('# A\n');
    expect(read(m.b, 'src/old.ts')).toBe('edited by me after the kill\n');
    expect(remote(m, 'src/old.ts')).toBe('old, changed by A\n');
    expect(heldNames(m.b)).toContain('src/old.ts');
  });

  it('only the node process dies and its git goes on writing: the sync started at once waits for it', async () => {
    const m = await ready();
    const done = join(m.b, '..', 'git-done');
    const [real] = [git(m.b, '--exec-path').trim()];
    const fake = fakeGit(`if ${STAGES[3][1](m)} && [ ! -e "${done}.started" ]; then touch "${done}.started"; kill -KILL $PPID; sleep 2; touch "${done}"; exec "${real}/git" "$@"; fi`);
    cli(m.b, ['brain', 'sync'], fake.env);
    expect(existsSync(`${done}.started`)).toBe(true);
    // The fake is a script named `git`: `ps` shows the shell running it, so the announcement alone proves it.
    const r = await sync(m.b);
    expect(r.action).toBe('pushed');
    everythingArrived(m);
  });

  it('a commit made after the kill: the landing is taken back, the commit stays, the merge is made again', async () => {
    const m = await ready();
    killAt(m, STAGES[4][1](m), 'kill -KILL $PPID; exit 1');
    write(m.b, 'src/mine.ts', 'mine\n');
    git(m.b, 'commit', '-qm', 'my commit', '--only', '--', ...(() => { git(m.b, 'add', '-N', 'src/mine.ts'); return ['src/mine.ts']; })());
    expect((await sync(m.b)).action).toBe('pushed');
    everythingArrived(m);
    expect(remote(m, 'src/mine.ts')).toBe('mine\n');
  });

  it('the desktop server\'s first holder of the brain (app data) finishes the landing before anything else', async () => {
    const m = await ready();
    killAt(m, STAGES[4][1](m), 'kill -KILL $PPID; exit 1');
    expect(existsSync(landingJournalPath(ctx(m.b)))).toBe(true);
    const seen = tryHoldSync(ctx(m.b), { kind: 'app data recovery' }, () => existsSync(landingJournalPath(ctx(m.b))));
    expect(seen).toEqual({ value: false });
    expect(git(m.b, 'log', '-1', '--format=%P').trim().split(' ')).toHaveLength(2);
    expect(quiet(m.b)).toEqual(QUIET);
  });
});

describe('the watchdog', () => {
  it('a sync over its whole limit ends itself and says where it stood', async () => {
    const m = await ready();
    const fake = fakeGit('[ "$sub" = merge ] && exec sleep 60');
    const t0 = Date.now();
    const r = cli(m.b, ['brain', 'sync'], { ...fake.env, DREAMCONTEXT_SYNC_TOTAL_MS: '6000' });
    expect(r.signal).toBe('SIGKILL');
    expect(Date.now() - t0).toBeLessThan(30_000);
    expect(syncLog(m.b)).toMatch(/watchdog: pid \d+ .* ended, over its whole limit at .*git merge/);
    expect((await sync(m.b)).action).toBe('pushed');
    everythingArrived(m);
  });
});
