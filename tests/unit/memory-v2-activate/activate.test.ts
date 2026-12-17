/**
 * Plan hafiza-v2-ayar criterion 2 (C4, D6): the press on a fixture copy. Backup first and one per
 * press, refusals before anything is written, every pre-mark write inert on a V1 brain (the synced
 * config byte-equal, no settle task due, no `dc:requires` line), the mark as the commit point, the
 * post-mark steps after it and healed by the next press. Fictional vault; a fake HOME per test.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { acquireFileLock, releaseFileLock } from '../../../src/lib/file-lock.js';
import { readLedger } from '../../../src/lib/migration-ledger.js';
import { MEMORY_V2_MIN_VERSION, memoryMarkPath, memoryV2LockPath, memoryVersion } from '../../../src/lib/memory-version.js';
import { REQUIRES_OPEN, hasRequiresNotice } from '../../../src/lib/requires-notice.js';
import {
  MEMORY_V2_SETTLE_ID, MEMORY_V2_SETTLE_WORK_STEP, activateMemoryV2, memoryV2PressedAt, readStoredReport, type ActivateResult,
} from '../../../src/lib/memory-v2-activate.js';
import { dueAgentTasks } from '../../../src/migrations/index.js';
import { backupBrain, backupRoot } from '../../../src/migrations/0.50.4-memory-v2.js';
import { autoSleepLockPath } from '../../../src/lib/auto-sleep-runner.js';
import { OWNER, backupsOf, brainOf, makeFixture, type Fixture } from './fixture.js';

let f: Fixture;
/** The brain as the fixture made it, before any press. */
let brainOfBefore: Map<string, string>;
beforeEach(() => { f = makeFixture(); brainOfBefore = brainOf(f.root); });
afterEach(() => { f.done(); });

const NOW = new Date('2026-12-17T10:00:00.000Z');
const CLI = '0.50.6';
const noLocalHalf = async () => ({ installed: [], removed: [] });
const press = (opts: Partial<Parameters<typeof activateMemoryV2>[1]> = {}): Promise<ActivateResult> =>
  activateMemoryV2(f.root, { by: OWNER, home: f.home, now: NOW, localHalf: noLocalHalf, ...opts });
const config = (): string => readFileSync(join(f.root, 'state', '.config.json'), 'utf-8');
const soul = (): string => readFileSync(join(f.root, 'core', '0.soul.md'), 'utf-8');
const settleDue = (): boolean => dueAgentTasks(f.root, CLI).some((d) => d.id === MEMORY_V2_SETTLE_ID);

describe('a press on an untagged V1 brain', () => {
  it('tags, backs up once, marks V2 with 0.50.6, then maps the pins, writes the line and is due here', async () => {
    const t0 = performance.now();
    const r = await press();
    const ms = Math.round(performance.now() - t0);
    console.log(`[memory-v2-activate] one press on the fixture took ${ms} ms`);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.wroteMark).toBe(true);
    expect(r.alreadyOn).toBe(false);
    expect(r.report.tagged).toBeGreaterThan(0);
    expect(backupsOf(f.home)).toHaveLength(1);
    expect(r.report.backupDir.startsWith(backupRoot(f.home))).toBe(true);
    expect(r.report.backupBytes).toBeGreaterThan(0);

    const info = memoryVersion(f.root);
    expect(info).toMatchObject({ version: 2, by: OWNER, requires: MEMORY_V2_MIN_VERSION, since: NOW.toISOString() });

    // After the mark: the Sleep line takes the strongest pin; the pins stay for older CLIs (D10).
    const cfg = JSON.parse(config()) as { sleep: { model?: string; effort?: string; specialists: Record<string, unknown> } };
    expect(cfg.sleep.model).toBe('claude-opus-4-1');
    expect(cfg.sleep.effort).toBe('high');
    expect(Object.keys(cfg.sleep.specialists)).toEqual(['sleep-tasks', 'sleep-state']);
    expect(hasRequiresNotice(soul())).toBe(true);

    // The report, the settle sighting and this Mac's press.
    expect(readStoredReport(f.root)).toMatchObject({ press: r.report.press, tagged: r.report.tagged, by: OWNER });
    expect(readLedger(f.root).some((e) => e.step === MEMORY_V2_SETTLE_WORK_STEP && e.agentWorkFor === MEMORY_V2_SETTLE_ID)).toBe(true);
    expect(memoryV2PressedAt(f.root)).toBe(NOW.toISOString());
    expect(readFileSync(join(f.root, 'core', '.gitattributes'), 'utf-8')).toContain('records.jsonl merge=union');
    expect(settleDue()).toBe(true);
    expect(ms).toBeLessThan(60_000);
  });

  it('the backup folder is complete before the first brain write, and holds the project half too', async () => {
    mkdirSync(join(f.project, '.claude', 'agents'), { recursive: true });
    writeFileSync(join(f.project, '.claude', 'agents', 'sleep-tasks.md'), '---\nname: sleep-tasks\n---\n');
    writeFileSync(join(f.project, 'CLAUDE.md'), '# Project\n');
    const before = brainOf(f.root);
    const cfgBefore = config();
    let seenAtBackup: Map<string, string> | null = null;
    const r = await press({
      backup: (root, run, home, now) => {
        seenAtBackup = brainOf(root);
        expect(existsSync(memoryMarkPath(root))).toBe(false);
        expect(readStoredReport(root)).toBeNull();
        expect(config()).toBe(cfgBefore);
        return backupBrain(root, run, home, now);
      },
    });
    expect(r.ok).toBe(true);
    expect(seenAtBackup).toEqual(before);
    const [folder] = backupsOf(f.home);
    const dir = join(backupRoot(f.home), folder!);
    expect(readFileSync(join(dir, 'brain', 'core', '0.soul.md'), 'utf-8')).toBe(before.get('core/0.soul.md'));
    expect(readFileSync(join(dir, 'project', '.claude', 'agents', 'sleep-tasks.md'), 'utf-8')).toContain('sleep-tasks');
    expect(readFileSync(join(dir, 'project', 'CLAUDE.md'), 'utf-8')).toBe('# Project\n');
    expect(JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf-8'))).toMatchObject({ completed: true });
  });

  it('a second press is ok with the same report and makes no second backup', async () => {
    const first = await press();
    const again = await press({ now: new Date(NOW.getTime() + 60_000) });
    expect(again.ok && first.ok).toBe(true);
    if (!again.ok || !first.ok) return;
    expect(again.alreadyOn).toBe(true);
    expect(again.wroteMark).toBe(false);
    expect(again.healed).toEqual([]);
    expect(again.report).toEqual(first.report);
    expect(backupsOf(f.home)).toHaveLength(1);
  });
});

describe('refusals before anything is written', () => {
  it('a backup that cannot be saved: backup_failed, the brain and config untouched, nothing due', async () => {
    const before = brainOf(f.root);
    const cfg = config();
    const r = await press({ backup: () => { throw new Error('read-only'); } });
    expect(r).toMatchObject({ ok: false, code: 'backup_failed' });
    expect(brainOf(f.root)).toEqual(before);
    expect(config()).toBe(cfg);
    expect(readStoredReport(f.root)).toBeNull();
    expect(memoryV2PressedAt(f.root)).toBeNull();
    expect(readLedger(f.root)).toEqual([]);
    expect(memoryVersion(f.root).version).toBe(1);
  });

  it('a live sleep epoch refuses `sleeping`; a stale one does not', async () => {
    writeFileSync(join(f.root, 'state', '.sleep.json'), JSON.stringify({ sleep_started_at: new Date(NOW.getTime() - 60_000).toISOString() }));
    expect(await press()).toMatchObject({ ok: false, code: 'sleeping' });
    expect(backupsOf(f.home)).toEqual([]);
    writeFileSync(join(f.root, 'state', '.sleep.json'), JSON.stringify({ sleep_started_at: new Date(NOW.getTime() - 2 * 60 * 60_000).toISOString() }));
    expect((await press()).ok).toBe(true);
  });

  it('the auto-sleep runner\'s lock held by a live pid refuses `sleeping`', async () => {
    mkdirSync(join(f.root, 'state'), { recursive: true });
    writeFileSync(autoSleepLockPath(f.root), `${JSON.stringify({ pid: process.ppid, at: Date.now() })}\n`);
    expect(await press()).toMatchObject({ ok: false, code: 'sleeping' });
    expect(backupsOf(f.home)).toEqual([]);
  });

  it('a symlinked mark refuses `mark_blocked` before any backup', async () => {
    const elsewhere = join(f.tmp, 'elsewhere.json');
    writeFileSync(elsewhere, JSON.stringify({ version: 2 }));
    symlinkSync(elsewhere, memoryMarkPath(f.root));
    expect(await press()).toMatchObject({ ok: false, code: 'mark_blocked' });
    expect(backupsOf(f.home)).toEqual([]);
    expect(readStoredReport(f.root)).toBeNull();
  });

  it('a press already holding the lock refuses `busy`', async () => {
    mkdirSync(join(f.root, 'state', '.locks'), { recursive: true });
    expect(acquireFileLock(memoryV2LockPath(f.root), Date.now(), 60_000, { verifyPidLiveness: true })).toBe(true);
    try {
      expect(await press()).toMatchObject({ ok: false, code: 'busy' });
      expect(backupsOf(f.home)).toEqual([]);
    } finally {
      releaseFileLock(memoryV2LockPath(f.root));
    }
  });
});

describe('the commit point', () => {
  it('a press stopped between the report and the mark: V1 still, nothing due, no line, config byte-equal; the next press commits', async () => {
    const cfg = config();
    const stopped = await press({ onStep: (s) => { if (s === 'mark') throw new Error('killed'); } });
    expect(stopped.ok).toBe(false);
    expect(memoryVersion(f.root).version).toBe(1);
    expect(readStoredReport(f.root)).not.toBeNull();
    expect(memoryV2PressedAt(f.root)).not.toBeNull();
    // No `## Migration waiting` and no Super event: both read dueAgentTasks.
    expect(settleDue()).toBe(false);
    expect(soul()).not.toContain(REQUIRES_OPEN);
    expect(config()).toBe(cfg);
    expect(backupsOf(f.home)).toHaveLength(1);

    const next = await press({ now: new Date(NOW.getTime() + 60_000) });
    expect(next.ok).toBe(true);
    if (!next.ok) return;
    expect(next.wroteMark).toBe(true);
    expect(memoryVersion(f.root).version).toBe(2);
    expect(settleDue()).toBe(true);
    // One backup folder per press.
    expect(backupsOf(f.home)).toHaveLength(2);
  });

  it('a second press after a stop names the first backup (from before any tag) and the first run', async () => {
    const stopped = await press({ onStep: (s) => { if (s === 'mark') throw new Error('killed'); } });
    expect(stopped.ok).toBe(false);
    const first = readStoredReport(f.root)!;
    expect(first.run).toMatch(/^migrate-/);
    expect(first.tagged).toBeGreaterThan(0);

    const next = await press({ now: new Date(NOW.getTime() + 60_000) });
    expect(next.ok).toBe(true);
    if (!next.ok) return;
    const stored = readStoredReport(f.root)!;
    for (const r of [next.report, stored]) {
      expect(r.backupDir).toBe(first.backupDir);
      expect(r.run).toBe(first.run);
      expect(r.tagged).toBe(first.tagged);
    }
    expect(stored.backups?.[0]).toBe(first.backupDir);
    expect(stored.backups).toHaveLength(2);
    // The copy it names was taken before any tag: its soul is the brain's soul before the first press.
    expect(readFileSync(join(first.backupDir, 'brain', 'core', '0.soul.md'), 'utf-8')).toBe(brainOfBefore.get('core/0.soul.md'));
  });

  it('a press stopped during tagging: the next press names that run (not the press id) and its backup', async () => {
    const stopped = await press({ onStep: (s) => { if (s === 'report') throw new Error('killed'); } });
    expect(stopped.ok).toBe(false);
    const provisional = readStoredReport(f.root)!;
    expect(provisional.run).toBeUndefined();
    const manifestFile = join(provisional.backupDir, 'manifest.json');
    const m = JSON.parse(readFileSync(manifestFile, 'utf-8')) as { run: string; completed: boolean };
    expect(m.run).toMatch(/^migrate-/);
    // What a kill mid-pass leaves: the folder's manifest open, naming the real run.
    writeFileSync(manifestFile, JSON.stringify({ ...m, completed: false }));

    const next = await press({ now: new Date(NOW.getTime() + 60_000) });
    expect(next.ok).toBe(true);
    if (!next.ok) return;
    expect(next.report.backupDir).toBe(provisional.backupDir);
    expect(next.report.run).toBe(m.run);
    expect(next.report.tagged).toBeGreaterThan(0);
  });

  it('an unreadable .brain-local.json is refused before any backup, naming the file', async () => {
    writeFileSync(join(f.root, 'state', '.brain-local.json'), '{ not json');
    const r = await press();
    expect(r).toMatchObject({ ok: false, code: 'failed' });
    if (!r.ok) expect(r.message).toContain('.brain-local.json');
    expect(backupsOf(f.home)).toEqual([]);
    expect(readStoredReport(f.root)).toBeNull();
  });

  it('a press killed right after the mark is finished by the next press', async () => {
    const cfg = config();
    const killed = await press({ onStep: (s) => { if (s === 'post-mark') throw new Error('killed'); } });
    expect(killed.ok).toBe(false);
    expect(memoryVersion(f.root).version).toBe(2);
    expect(soul()).not.toContain(REQUIRES_OPEN);
    expect(config()).toBe(cfg);

    const healed = await press({ now: new Date(NOW.getTime() + 60_000) });
    expect(healed.ok).toBe(true);
    if (!healed.ok) return;
    expect(healed.alreadyOn).toBe(true);
    expect(healed.healed).toEqual(expect.arrayContaining(['sleep-config', 'requires-notice']));
    expect(hasRequiresNotice(soul())).toBe(true);
    expect(JSON.parse(config()).sleep.model).toBe('claude-opus-4-1');
    expect(backupsOf(f.home)).toHaveLength(1);
  });

  it('a post-mark step that fails is ok with a warning (the brain is V2 already)', async () => {
    const r = await press({ localHalf: async () => { throw new Error('disk full'); } });
    expect(r.ok).toBe(true);
    // The fixture has no skill installed, so the local half is never repaired: no warning from it.
    if (r.ok) expect(r.report.warnings ?? []).toEqual([]);
    mkdirSync(join(f.project, '.claude', 'skills', 'dreamcontext'), { recursive: true });
    writeFileSync(join(f.project, '.claude', 'skills', 'dreamcontext', 'SKILL.md'), '---\nname: dreamcontext\n---\nV1 text\n');
    const again = await press({ localHalf: async () => { throw new Error('disk full'); } });
    expect(again.ok).toBe(true);
    if (again.ok) expect((again.report.warnings ?? []).join(' ')).toMatch(/skills and agents/);
  });

  it('no press writes a version below 2', async () => {
    await press();
    const mark = JSON.parse(readFileSync(memoryMarkPath(f.root), 'utf-8')) as { version: number };
    expect(mark.version).toBe(2);
    await press();
    expect((JSON.parse(readFileSync(memoryMarkPath(f.root), 'utf-8')) as { version: number }).version).toBe(2);
  });
});
