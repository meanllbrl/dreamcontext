import { describe, it, expect, afterEach } from 'vitest';
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { outwardSyncBlocked, adoptBrainAnchor, setOutwardGateHomesForTests } from '../../src/lib/outward-sync-gate.js';
import { readBrainLocal, updateSetupConfig, type SetupConfig } from '../../src/lib/setup-config.js';
import { GitHubTaskBackend, ClickUpTaskBackend } from '../../src/lib/task-backend/index.js';
import { ApiAdapter } from '../../src/lib/task-backend/api-adapter.js';
import { makeFakeGitHub } from './github-fake.js';
import { makeFakeClickUp } from './clickup-fake.js';
import { runBrainSync } from '../../src/lib/git-sync/sync-engine.js';
import { hardRefreshTasks } from '../../src/lib/task-backend/hard-refresh.js';

/**
 * A copied brain (Doc's measurement copy of a project, 2026-12-14) carried the
 * project's GitHub config and key and wrote into the REAL issues. Every outward
 * sync now passes one gate: off by env, off in a sleep eval, off in a copy; a real
 * brain keeps syncing exactly as before.
 */

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
  setOutwardGateHomesForTests([mkdtempSync(join(tmpdir(), 'dc-gate-empty-home-'))]);
});

/** A home whose vaults.json registers these projects; the gate reads only it. */
function makeHome(...paths: string[]): string {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'dc-gate-home-')));
  roots.push(home);
  mkdirSync(join(home, '.dreamcontext'), { recursive: true });
  writeFileSync(join(home, '.dreamcontext', 'vaults.json'), JSON.stringify({ vaults: paths.map((p, i) => ({ name: `v${i}`, path: p })) }));
  return home;
}
function registerHome(...paths: string[]): void {
  setOutwardGateHomesForTests([makeHome(...paths)]);
}

function makeBrain(): string {
  const raw = join(tmpdir(), `dc-gate-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  mkdirSync(join(raw, '_dream_context', 'state'), { recursive: true });
  const root = realpathSync(raw);
  roots.push(root);
  return root;
}

function copyOf(src: string): string {
  const dst = `${src}-copy`;
  cpSync(src, dst, { recursive: true });
  roots.push(dst);
  return dst;
}

const CLEAN_ENV = {} as NodeJS.ProcessEnv;

const BASE: SetupConfig = { platforms: [], packs: [], multiProduct: false, setupVersion: '0.0.0', disableNativeMemory: true };

function github(projectRoot: string) {
  const fake = makeFakeGitHub();
  let calls = 0;
  const fetchImpl: typeof fetch = (async (...args: Parameters<typeof fetch>) => { calls++; return fake.fetchImpl(...args); }) as typeof fetch;
  let clock = 1000;
  const adapter = new ApiAdapter({ baseUrl: 'https://api.github.com', authHeaders: () => ({ Authorization: 'Bearer ghp_test' }), fetchImpl, now: () => (clock += 7), sleep: async () => { clock += 1; } });
  const config: SetupConfig = { ...BASE, taskBackend: 'github', cloudTaskManagement: true, github: { owner: 'o', repo: 'r', changelogTarget: 'comments' } };
  const backend = new GitHubTaskBackend(join(projectRoot, '_dream_context'), config, { adapter, now: () => (clock += 7), sleep: async () => { clock += 1; } });
  return { backend, calls: () => calls };
}

function clickup(projectRoot: string) {
  const fake = makeFakeClickUp();
  let calls = 0;
  const fetchImpl: typeof fetch = (async (...args: Parameters<typeof fetch>) => { calls++; return fake.fetchImpl(...args); }) as typeof fetch;
  let clock = 1000;
  const adapter = new ApiAdapter({ baseUrl: 'https://api.clickup.com/api/v2', authHeaders: () => ({ Authorization: 'pk_test' }), fetchImpl, now: () => (clock += 7), sleep: async () => { clock += 1; } });
  const config: SetupConfig = { ...BASE, taskBackend: 'clickup', cloudTaskManagement: true, clickup: { teamId: 't1', spaceId: 's1', listId: 'l1', changelogTarget: 'comments' } };
  const backend = new ClickUpTaskBackend(join(projectRoot, '_dream_context'), config, { adapter, now: () => (clock += 7), sleep: async () => { clock += 1; } });
  return { backend, calls: () => calls };
}

describe('outward sync gate', () => {
  it('DREAMCONTEXT_BRAIN_SYNC=0 and the sleep-eval flag hold every outward sync', () => {
    const root = makeBrain();
    expect(outwardSyncBlocked(root, { DREAMCONTEXT_BRAIN_SYNC: '0' })).toMatch(/DREAMCONTEXT_BRAIN_SYNC=0/);
    expect(outwardSyncBlocked(root, { DREAMCONTEXT_SLEEP_EVAL: '1' })).toMatch(/sleep eval/);
  });

  it('a real brain records its home once and keeps syncing', () => {
    const root = makeBrain();
    expect(outwardSyncBlocked(root, CLEAN_ENV)).toBeNull();
    expect(readBrainLocal(root).anchorPath).toBe(root);
    expect(outwardSyncBlocked(root, CLEAN_ENV)).toBeNull();
  });

  it('a folder copy of a brain is held, naming the original; adopt makes it a home', () => {
    const root = makeBrain();
    outwardSyncBlocked(root, CLEAN_ENV);
    const copy = copyOf(root);
    expect(outwardSyncBlocked(copy, CLEAN_ENV)).toMatch(new RegExp(`copy of ${root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    // The original is untouched by its copy.
    expect(outwardSyncBlocked(root, CLEAN_ENV)).toBeNull();
    expect(adoptBrainAnchor(copy)).toBe(realpathSync(copy));
    expect(outwardSyncBlocked(copy, CLEAN_ENV)).toBeNull();
  });

  it('a brain MOVED on purpose (its old home gone) records its new home by itself and syncs', () => {
    const root = makeBrain();
    outwardSyncBlocked(root, CLEAN_ENV);
    const moved = copyOf(root);
    rmSync(root, { recursive: true, force: true });
    expect(outwardSyncBlocked(moved, CLEAN_ENV)).toBeNull();
    expect(readBrainLocal(moved).anchorPath).toBe(realpathSync(moved));
  });

  it('a copy made BEFORE the original recorded its home is still held when the original is registered', () => {
    const root = makeBrain();
    updateSetupConfig(root, { taskBackend: 'github', github: { owner: 'Acme', repo: 'Board', changelogTarget: 'comments' } } as never);
    const copy = copyOf(root); // neither has an anchor yet
    registerHome(root);
    expect(outwardSyncBlocked(copy, CLEAN_ENV)).toMatch(/copy of/);
    expect(readBrainLocal(copy).anchorPath).toBeUndefined();
    // The registered original is never a copy, and records its home.
    expect(outwardSyncBlocked(root, CLEAN_ENV)).toBeNull();
    expect(readBrainLocal(root).anchorPath).toBe(root);
  });

  it('a copy registered only in a fake HOME does not vouch for itself', () => {
    const root = makeBrain();
    updateSetupConfig(root, { taskBackend: 'github', github: { owner: 'acme', repo: 'board', changelogTarget: 'comments' } } as never);
    const copy = copyOf(root);
    // Real home registers the original; the measurement's fake home registers the copy.
    setOutwardGateHomesForTests([makeHome(root), makeHome(copy)]);
    expect(outwardSyncBlocked(copy, CLEAN_ENV)).toMatch(/copy of/);
  });

  it('two REGISTERED projects sharing one board both keep syncing', () => {
    const a = makeBrain();
    const b = makeBrain();
    for (const r of [a, b]) updateSetupConfig(r, { taskBackend: 'clickup', clickup: { teamId: 't', spaceId: 's', listId: 'L9', changelogTarget: 'comments' } } as never);
    registerHome(a, b);
    expect(outwardSyncBlocked(a, CLEAN_ENV)).toBeNull();
    expect(outwardSyncBlocked(b, CLEAN_ENV)).toBeNull();
  });

  it('an unregistered brain whose target no registered project shares records its home and syncs', () => {
    const other = makeBrain();
    updateSetupConfig(other, { taskBackend: 'github', github: { owner: 'x', repo: 'y', changelogTarget: 'comments' } } as never);
    const root = makeBrain();
    updateSetupConfig(root, { taskBackend: 'github', github: { owner: 'acme', repo: 'board', changelogTarget: 'comments' } } as never);
    registerHome(other);
    expect(outwardSyncBlocked(root, CLEAN_ENV)).toBeNull();
    expect(readBrainLocal(root).anchorPath).toBe(root);
  });

  it('GitHub and ClickUp task sync in a copy make no network call; the real brain still calls out', async () => {
    for (const make of [github, clickup]) {
      const root = makeBrain();
      outwardSyncBlocked(root);
      const copy = copyOf(root);

      const held = make(copy);
      await held.backend.create({ name: 'leak probe', description: 'x' } as never);
      const report = await held.backend.sync('both');
      expect(report.skipped).toBe('held');
      expect(report.heldReason).toMatch(/copy of/);
      expect(held.calls()).toBe(0);

      const prov = await held.backend.provisionRemote!();
      expect(prov.errors.join(' ')).toMatch(/copy of/);
      expect(held.calls()).toBe(0);

      const real = make(root);
      const realReport = await real.backend.sync('both');
      expect(realReport.skipped).toBeUndefined();
      expect(real.calls()).toBeGreaterThan(0);
    }
  });

  it('hard refresh refuses in a copy before it wipes anything', async () => {
    const root = makeBrain();
    outwardSyncBlocked(root);
    const copy = copyOf(root);
    const { backend } = github(copy);
    await expect(hardRefreshTasks(backend, join(copy, '_dream_context'))).rejects.toThrow(/copy of/);
  });

  it('brain repo sync in a copy is skipped with one line, before any git call', async () => {
    const root = makeBrain();
    outwardSyncBlocked(root);
    const copy = copyOf(root);
    updateSetupConfig(copy, { brainRepo: { enabled: true } } as never);
    let gitTouched = false;
    const touch = () => { gitTouched = true; return false; };
    const result = await runBrainSync(
      { cwd: join(copy, '_dream_context'), mode: 'auto', headless: true },
      { git: new Proxy({}, { get: () => touch }) as never },
    );
    expect(result.action).toBe('disabled');
    expect(result.note).toMatch(/Brain sync: skipped, this brain is a copy of/);
    expect(gitTouched).toBe(false);
  });
});
