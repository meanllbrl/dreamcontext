import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProgram } from '../../src/cli/program.js';
import {
  __resetBrainAutoSync,
  AUTO_SYNC_ARGS,
  AUTO_SYNC_AFTER_MS,
  classifyOutcome,
  FAILED_RETRY_MS,
  noteSyncOutcome,
  parseOutcome,
  runBrainAutoSync,
  type AutoSyncOutcome,
  type BrainAutoSyncDeps,
} from '../../src/lib/brain-auto-sync.js';
import { readBrainLocal, writeBrainLocal } from '../../src/lib/setup-config.js';
import { closeInboxRows, listInboxRows, raiseInboxRow } from '../../src/lib/owner-inbox.js';
import { brainAutoSyncDisabledReason, startBrainAutoSyncJob } from '../../src/server/brain-auto-sync-job.js';
import type { Vault } from '../../src/lib/vaults.js';

const H = 60 * 60_000;
const T0 = Date.UTC(2026, 10, 13, 12, 0, 0);

let home: string;
let clock: number;
let root: string;
let outcome: AutoSyncOutcome;
const runSync = vi.fn(async (path: string) => {
  // The real `brain sync` stamps the engine's record when it lands.
  if (outcome.action === 'pushed' || (outcome.action === 'noop' && !outcome.note)) writeBrainLocal(path, { lastFullSyncAt: clock });
  return outcome;
});

function project(name: string): string {
  const path = join(home, name);
  mkdirSync(join(path, '_dream_context', 'state'), { recursive: true });
  return path;
}

const deps = (extra: BrainAutoSyncDeps = {}): BrainAutoSyncDeps => ({
  home,
  now: () => clock,
  vaults: () => [{ name: 'alpha', path: root } as Vault],
  eligible: () => true,
  busy: () => null,
  hasLocalChanges: () => true,
  runSync,
  ...extra,
});

const rows = () => listInboxRows(root, home, new Date(clock)).filter((r) => r.kind === 'brain-sync-paused');

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'brain-auto-sync-'));
  root = project('alpha');
  clock = T0;
  outcome = { action: 'pushed', note: null };
  runSync.mockClear();
  __resetBrainAutoSync();
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

describe('runBrainAutoSync: the 24-hour rule', () => {
  it('23 hours since the last full sync: nothing runs', async () => {
    writeBrainLocal(root, { lastFullSyncAt: T0 - 23 * H });
    const r = await runBrainAutoSync(deps());
    expect(runSync).not.toHaveBeenCalled();
    expect(r.synced).toEqual([]);
  });

  it('25 hours: the full sync runs and its time is recorded', async () => {
    writeBrainLocal(root, { lastFullSyncAt: T0 - 25 * H });
    const r = await runBrainAutoSync(deps());
    expect(runSync).toHaveBeenCalledTimes(1);
    expect(r.synced).toEqual(['alpha']);
    expect(readBrainLocal(root).lastFullSyncAt).toBe(T0);
    // The next check, ten minutes on, has nothing to do.
    clock += 10 * 60_000;
    await runBrainAutoSync(deps());
    expect(runSync).toHaveBeenCalledTimes(1);
  });

  it('never synced on this machine: it is due', async () => {
    await runBrainAutoSync(deps());
    expect(runSync).toHaveBeenCalledTimes(1);
  });

  it('a busy project waits for the next check, then runs once it is free', async () => {
    writeBrainLocal(root, { lastFullSyncAt: T0 - 25 * H });
    let busy: string | null = 'an agent session is working';
    const r = await runBrainAutoSync(deps({ busy: () => busy }));
    expect(runSync).not.toHaveBeenCalled();
    expect(r.waiting).toEqual(['alpha']);
    busy = null;
    clock += 10 * 60_000;
    await runBrainAutoSync(deps({ busy: () => busy }));
    expect(runSync).toHaveBeenCalledTimes(1);
  });

  it('due but nothing to send: skipped quietly, and it runs once a change appears', async () => {
    writeBrainLocal(root, { lastFullSyncAt: T0 - 30 * H });
    let changed = false;
    const r = await runBrainAutoSync(deps({ hasLocalChanges: () => changed }));
    expect(runSync).not.toHaveBeenCalled();
    expect(r).toEqual({ synced: [], waiting: [], paused: [] });
    expect(rows()).toEqual([]);
    changed = true;
    clock += 10 * 60_000;
    await runBrainAutoSync(deps({ hasLocalChanges: () => changed }));
    expect(runSync).toHaveBeenCalledTimes(1);
  });

  it('a project without cloud sync, full-repo and autoSync is never touched', async () => {
    await runBrainAutoSync(deps({ eligible: () => false }));
    expect(runSync).not.toHaveBeenCalled();
  });
});

describe('runBrainAutoSync: a stop only the owner settles', () => {
  it('a prose conflict: told once, never retried in a loop, closed by the sync that lands', async () => {
    writeBrainLocal(root, { lastFullSyncAt: T0 - 25 * H });
    outcome = { action: 'awaiting-agent', note: null };
    const r = await runBrainAutoSync(deps());
    expect(r.paused).toEqual(['alpha']);
    expect(rows()).toHaveLength(1);
    expect(rows()[0].title).toContain('/dream-sync');
    const id = rows()[0].id;

    // Every check in the next day leaves it alone.
    for (let i = 0; i < 6; i++) {
      clock += 3 * H;
      await runBrainAutoSync(deps());
    }
    expect(runSync).toHaveBeenCalledTimes(1);

    // A day on, one more try stops at the same place: it is stuck, told once more as ONE line.
    clock = T0 + 24 * H + 60_000;
    outcome = { action: 'already-awaiting-agent', note: null };
    await runBrainAutoSync(deps());
    expect(runSync).toHaveBeenCalledTimes(2);
    expect(rows()).toHaveLength(1);
    expect(rows()[0].id).not.toBe(id);
    expect(rows()[0].title).toMatch(/same place every day since 2026-11-13\..*\/dream-sync/);
    expect(JSON.parse(rows()[0].detail ?? '{}')).toMatchObject({ reason: 'conflict', stuck: true });
    const stuckId = rows()[0].id;

    // The third day at the same place: never told again.
    clock = T0 + 48 * H + 2 * 60_000;
    await runBrainAutoSync(deps());
    expect(runSync).toHaveBeenCalledTimes(3);
    expect(rows().map((x) => x.id)).toEqual([stuckId]);

    // His /dream-sync lands (any sync stamps the record): the row closes on the next check.
    clock += H;
    writeBrainLocal(root, { lastFullSyncAt: clock });
    await runBrainAutoSync(deps());
    expect(rows()).toEqual([]);
  });

  it('a scrub block is told with its own line and not forced', async () => {
    writeBrainLocal(root, { lastFullSyncAt: T0 - 25 * H });
    outcome = { action: 'blocked-scrub', note: null };
    await runBrainAutoSync(deps());
    expect(rows()[0].title).toContain('key or password');
    expect(JSON.parse(rows()[0].detail ?? '{}').reason).toBe('scrub');
    // The row is not a one-day info row: it is still there two days on.
    clock += 47 * H;
    expect(rows()).toHaveLength(1);
  });

  it('a stop that moves to another place is not stuck: the day count starts again', async () => {
    writeBrainLocal(root, { lastFullSyncAt: T0 - 25 * H });
    outcome = { action: 'blocked-scrub', note: 'Stopped at knowledge/a.md:3 (generic-secret-assignment).' };
    await runBrainAutoSync(deps());
    clock = T0 + 24 * H + 60_000;
    outcome = { action: 'blocked-scrub', note: 'Stopped at knowledge/b.md:9 (generic-secret-assignment).' };
    await runBrainAutoSync(deps());
    expect(rows()).toHaveLength(1);
    expect(rows()[0].title).toContain('key or password');
    expect(JSON.parse(rows()[0].detail ?? '{}').stuck).toBeUndefined();
    // The next day at that same new place: stuck, and the line names the place.
    clock = T0 + 48 * H + 2 * 60_000;
    await runBrainAutoSync(deps());
    expect(rows()[0].title).toBe('Brain sync has stopped at the same place every day since 2026-11-14. Stopped at knowledge/b.md:9 (generic-secret-assignment). Open the project and run brain sync to see it.');
    const stuckId = rows()[0].id;
    // It moves again after being stuck: the stuck row named the old place, so it is replaced.
    clock = T0 + 72 * H + 3 * 60_000;
    outcome = { action: 'blocked-scrub', note: 'Stopped at knowledge/c.md:1 (generic-secret-assignment).' };
    await runBrainAutoSync(deps());
    expect(rows()).toHaveLength(1);
    expect(rows()[0].id).not.toBe(stuckId);
    expect(rows()[0].title).toContain('key or password');
  });

  it('a failure waits an hour, not a day; a later success closes its row', async () => {
    writeBrainLocal(root, { lastFullSyncAt: T0 - 25 * H });
    outcome = { action: 'error', note: 'network down' };
    await runBrainAutoSync(deps());
    clock += FAILED_RETRY_MS - 60_000;
    await runBrainAutoSync(deps());
    expect(runSync).toHaveBeenCalledTimes(1);
    clock += 2 * 60_000;
    outcome = { action: 'pushed', note: null };
    const r = await runBrainAutoSync(deps());
    expect(runSync).toHaveBeenCalledTimes(2);
    expect(r.synced).toEqual(['alpha']);
    expect(rows()).toEqual([]);
  });

  it('a project that stops qualifying (cloud sync off) drops its row', async () => {
    writeBrainLocal(root, { lastFullSyncAt: T0 - 25 * H });
    outcome = { action: 'blocked-scrub', note: null };
    await runBrainAutoSync(deps());
    expect(rows()).toHaveLength(1);
    clock += H;
    await runBrainAutoSync(deps({ eligible: () => false }));
    expect(rows()).toEqual([]);
  });

  it('a locked brain (another sync running) is neither a pause nor a row', async () => {
    writeBrainLocal(root, { lastFullSyncAt: T0 - 25 * H });
    outcome = { action: 'locked', note: null };
    await runBrainAutoSync(deps());
    expect(rows()).toEqual([]);
    clock += 10 * 60_000;
    await runBrainAutoSync(deps());
    expect(runSync).toHaveBeenCalledTimes(2);
  });

  it('a lock stuck for a day is told once, with who holds it (criterion 15)', async () => {
    writeBrainLocal(root, { lastFullSyncAt: T0 - 25 * H });
    outcome = { action: 'locked', note: 'A sync runs here (boards) (61 min), pid 4242.' };
    const stuck = deps({ lockStuck: () => true });
    await runBrainAutoSync(stuck);
    expect(rows()).toHaveLength(1);
    // The holder's age grows; it is still the same stop, told once.
    outcome = { action: 'locked', note: 'A sync runs here (boards) (125 min), pid 4242.' };
    clock += FAILED_RETRY_MS;
    await runBrainAutoSync(stuck);
    expect(rows()).toHaveLength(1);
    outcome = { action: 'pushed', note: null };
    clock += FAILED_RETRY_MS;
    await runBrainAutoSync(stuck);
    expect(rows()).toEqual([]);
  });

  it('the sync after a sleep tells its failure by the same row, only a day behind and with something waiting; held files alone never do', () => {
    const fail: AutoSyncOutcome = { action: 'error', note: 'git push timed out at push' };
    const told = (waits: boolean): void => noteSyncOutcome(root, fail, { home, now: clock, waits: () => waits });
    writeBrainLocal(root, { lastFullSyncAt: T0 - 2 * H });
    told(true);
    expect(rows()).toEqual([]);
    writeBrainLocal(root, { lastFullSyncAt: T0 - 25 * H });
    told(false); // only a held file is there: it waits for sleep, not for a sync
    expect(rows()).toEqual([]);
    told(true);
    told(true);
    expect(rows()).toHaveLength(1);
    noteSyncOutcome(root, { action: 'pushed', note: null }, { home, now: clock });
    expect(rows()).toEqual([]);
  });

  it('one project throwing never stops the next', async () => {
    const beta = project('beta');
    const r = await runBrainAutoSync(deps({
      vaults: () => [{ name: 'alpha', path: root } as Vault, { name: 'beta', path: beta } as Vault],
      runSync: async (p) => { if (p === root) throw new Error('boom'); return runSync(p); },
    }));
    expect(r.synced).toEqual(['beta']);
  });
});

describe('outcome reading', () => {
  it('classifies every sync word', () => {
    expect(classifyOutcome({ action: 'pushed', note: null })).toBe('synced');
    expect(classifyOutcome({ action: 'noop', note: null })).toBe('synced');
    expect(classifyOutcome({ action: 'noop', note: 'Skipped the pull' })).toBe('failed');
    expect(classifyOutcome({ action: 'code-conflict', note: null })).toBe('code-conflict');
    expect(classifyOutcome({ action: 'session-files-held', note: 'x' })).toBe('held');
    expect(classifyOutcome({ action: 'disabled', note: null })).toBe('again');
    expect(classifyOutcome({ action: 'error', note: 'Push refused by GitHub: x is over 100 MB' })).toBe('held');
    expect(classifyOutcome({ action: 'error', note: 'Push rejected (non-fast-forward) twice — x' })).toBe('held');
    expect(classifyOutcome({ action: 'error', note: 'network down' })).toBe('failed');
  });

  it('parses the last JSON line and ignores the rest', () => {
    expect(parseOutcome('progress\n{"action":"pushed","note":null}\n')).toEqual({ action: 'pushed', note: null });
    expect(parseOutcome('no json here')).toBeNull();
  });
});

describe('the command the job runs', () => {
  it('is a real `brain sync` and every flag is one it accepts', () => {
    const brain = createProgram().commands.find((c) => c.name() === AUTO_SYNC_ARGS[0]);
    const sync = brain?.commands.find((c) => c.name() === AUTO_SYNC_ARGS[1]);
    expect(sync).toBeTruthy();
    const longs = new Set(sync!.options.map((o) => o.long));
    for (const flag of AUTO_SYNC_ARGS.slice(2)) expect(longs.has(flag), flag).toBe(true);
  });
});

describe('the job gate', () => {
  const app = { DREAMCONTEXT_DESKTOP: '1', DREAMCONTEXT_PARENT_PID: '42', DREAMCONTEXT_CLI: '/x/cli.js' };
  it('runs only in the app-owned desktop server, and DREAMCONTEXT_BRAIN_SYNC=0 turns it off', () => {
    expect(brainAutoSyncDisabledReason({ ...app }, 42)).toBeNull();
    expect(brainAutoSyncDisabledReason({ ...app, DREAMCONTEXT_BRAIN_SYNC: '0' }, 42)).toBe('DREAMCONTEXT_BRAIN_SYNC=0');
    expect(brainAutoSyncDisabledReason({ ...app }, 7)).toBe('not the app-owned server');
    expect(brainAutoSyncDisabledReason({ DREAMCONTEXT_CLI: '/x/cli.js' }, 42)).toBe('not the desktop app');
    expect(brainAutoSyncDisabledReason({ ...app, VITEST: 'true' }, 42)).toBe('test run');
  });

  it('a gated-off server starts nothing', () => {
    expect(startBrainAutoSyncJob({ env: { VITEST: 'true' } })).toBeUndefined();
  });
});

describe('where a scrub stop sits (the note the job keeps)', () => {
  it('names the first stopping hit by file, line and rule, never a home path or the text', async () => {
    const { scrubStopPlace } = await import('../../src/cli/commands/brain.js');
    const warn = (file: string, rule: string) => ({ file, line: 4, rule, severity: 'warn' as const, excerpt: `${rule}: [REDACTED]` });
    expect(scrubStopPlace({ blocks: [], warns: [warn('knowledge/a.md', 'home-path')] })).toBeNull();
    expect(scrubStopPlace({ blocks: [], warns: [warn('knowledge/a.md', 'home-path'), warn('core/b.md', 'generic-secret-assignment')] })).toBe('core/b.md:4 (generic-secret-assignment)');
    expect(scrubStopPlace({ blocks: [{ file: '.env', line: 1, rule: 'github-pat', severity: 'block', excerpt: 'x' }], warns: [] })).toBe('.env:1 (github-pat)');
  });
});

describe('held files: only one that holds a secret has a row (owner 2026-12-23)', () => {
  const F = (path: string, reason = 'both-changed') => ({ path, reason }) as never;
  const refs = () => rows().map((r) => r.ref).sort();

  it('a file the next sleep joins raises nothing, and the row an earlier build raised for it closes by itself', async () => {
    expect(parseOutcome('{"action":"pushed","note":null,"held":[{"path":"a.md","reason":"both-changed"}]}')).toEqual({ action: 'pushed', note: null, held: [F('a.md')] });
    raiseInboxRow(root, { kind: 'brain-sync-paused', ref: 'waiting-files', agent: null, title: '1 file waits for the next sleep', detail: '{"reason":"waiting-files","files":["a.md"],"onOwner":false}', actions: ['dismiss'], dedupeKey: 'brain-sync-paused:waiting-files' }, home, new Date(clock));
    outcome = { action: 'pushed', note: null, held: [F('b.md'), F('a.md', 'busy')] };
    await runBrainAutoSync(deps({ heldFiles: () => null }));
    expect(runSync).toHaveBeenCalledTimes(1);
    expect(rows()).toEqual([]);
    await runBrainAutoSync(deps({ heldFiles: () => [F('a.md')] }));
    expect(rows()).toEqual([]);
  });

  it('a closed notice comes back when a held file is later kept out for a secret, once, and goes with the secret', async () => {
    writeBrainLocal(root, { lastFullSyncAt: T0 });
    let now = [F('_dream_context/a.json')];
    const check = () => runBrainAutoSync(deps({ heldFiles: () => now }));
    const dismiss = () => closeInboxRows(root, (r) => r.kind === 'brain-sync-paused', home);
    await check();
    dismiss();
    now = [F('_dream_context/a.json', 'kept-out')];
    await check();
    expect(refs()).toEqual(['kept-out']);
    expect(JSON.parse(rows()[0].detail!)).toEqual({ reason: 'kept-out', note: 'a.json' });
    dismiss();
    await check();
    expect(rows()).toEqual([]);
    // The secret went, and later came back.
    now = [F('_dream_context/a.json')];
    await check();
    now = [F('_dream_context/a.json', 'kept-out')];
    await check();
    expect(refs()).toEqual(['kept-out']);
    now = [];
    await check();
    expect(rows()).toEqual([]);
  });

  it('a stop has its own row beside it, and each closes alone', async () => {
    writeBrainLocal(root, { lastFullSyncAt: T0 });
    const held = () => [F('key.json', 'kept-out')];
    clock += 25 * H;
    outcome = { action: 'blocked-scrub', note: 'x' };
    await runBrainAutoSync(deps({ heldFiles: held }));
    expect(refs()).toEqual(['kept-out', 'scrub']);
    clock += 25 * H;
    outcome = { action: 'pushed', note: null };
    await runBrainAutoSync(deps({ heldFiles: held }));
    expect(refs()).toEqual(['kept-out']);
  });
});
