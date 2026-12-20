/**
 * Plan hafiza-v2-ayar C7 and D7: the settle task `memory-v2-settle` is due only when its `#work`
 * entry exists AND the brain is V2 AND this Mac made the press the report names. A teammate clone whose `state/`
 * synced (the sighting and the report came along) but who never pressed has nothing due; after
 * `migrations record` it is gone. The everyRun tagging step is clean on a V1 brain.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendLedger } from '../../../src/lib/migration-ledger.js';
import { writeMemoryV2Mark } from '../../../src/lib/memory-version.js';
import { MEMORY_V2_SETTLE_ID, activateMemoryV2 } from '../../../src/lib/memory-v2-activate.js';
import { agentTaskById, dueAgentTasks } from '../../../src/migrations/index.js';
import { MEMORY_V2_SETTLE_TITLE, MEMORY_V2_SETTLE_WORK_STEP, MEMORY_V2_VERSION, memoryV2SettleDue, runMemoryV2 } from '../../../src/migrations/0.50.4-memory-v2.js';
import { OWNER, backupsOf, brainOf, makeFixture, type Fixture } from './fixture.js';

let f: Fixture;
beforeEach(() => { f = makeFixture(); });
afterEach(() => { f.done(); });

const due = (): string[] => dueAgentTasks(f.root, '0.50.6').map((d) => d.id);
const sight = (): void => appendLedger(f.root, {
  version: MEMORY_V2_VERSION, step: MEMORY_V2_SETTLE_WORK_STEP, executor: 'detected', timestamp: new Date().toISOString(),
  filesTouched: [], summary: 'x', agentWorkFor: MEMORY_V2_SETTLE_ID,
});

describe('the settle task', () => {
  it('is registered with a short title, its dueWhen and an instruction that never offers a way back', () => {
    const t = agentTaskById(MEMORY_V2_SETTLE_ID);
    expect(t?.version).toBe(MEMORY_V2_VERSION);
    expect(t?.task.title).toBe(MEMORY_V2_SETTLE_TITLE);
    expect(t!.task.title.length).toBeLessThanOrEqual(80);
    expect(typeof t?.task.dueWhen).toBe('function');
    const text = t!.task.instruction;
    expect(text).toMatch(/memory v2 status/);
    expect(text).toMatch(/cannot be turned off/);
    expect(text).toMatch(/migrations record --version 0\.50\.4 --step memory-v2-settle/);
    expect(text).not.toContain('—');
  });

  it('a sighting on a V1 brain is not due', () => {
    sight();
    writeFileSync(join(f.root, 'state', '.brain-local.json'), JSON.stringify({ memoryV2PressedAt: '2026-12-17T10:00:00Z' }));
    expect(due()).not.toContain(MEMORY_V2_SETTLE_ID);
  });

  it('a teammate clone: V2 with the sighting synced, but no press on this Mac: not due', () => {
    sight();
    writeMemoryV2Mark(f.root, { by: OWNER });
    writeFileSync(join(f.root, 'state', '.brain-local.json'), JSON.stringify({ anchorPath: '/somewhere' }));
    expect(memoryV2SettleDue(f.root)).toBe(false);
    expect(due()).not.toContain(MEMORY_V2_SETTLE_ID);
  });

  it('the Mac that pressed: due, then gone after `migrations record`', async () => {
    const r = await activateMemoryV2(f.root, { by: OWNER, home: f.home, localHalf: async () => ({ installed: [], removed: [] }) });
    expect(r.ok).toBe(true);
    expect(due()).toContain(MEMORY_V2_SETTLE_ID);
    appendLedger(f.root, { version: MEMORY_V2_VERSION, step: MEMORY_V2_SETTLE_ID, executor: 'agent', timestamp: new Date().toISOString(), filesTouched: [], summary: 'told the owner' });
    expect(due()).not.toContain(MEMORY_V2_SETTLE_ID);
  });

  it('the press keeps every other field of .brain-local.json (through the typed writer)', async () => {
    // The press writes before the mark, so the V1 reader keeps the 8a99127b4 auto-sleep shape.
    const consent = { enabled: false, trigger: 'sleepy', approvedAt: '2026-12-01T00:00:00Z', approvedFingerprint: 'fp' };
    writeFileSync(join(f.root, 'state', '.brain-local.json'), JSON.stringify({ anchorPath: '/a', activePersonSlug: OWNER, autoSleep: consent }));
    await activateMemoryV2(f.root, { by: OWNER, home: f.home, localHalf: async () => ({ installed: [], removed: [] }) });
    const local = JSON.parse(readFileSync(join(f.root, 'state', '.brain-local.json'), 'utf-8')) as Record<string, unknown>;
    expect(local).toMatchObject({ anchorPath: '/a', activePersonSlug: OWNER, autoSleep: consent });
    expect(typeof local.memoryV2PressedAt).toBe('string');
  });

  it('a stale press of this Mac, overtaken by another Mac\'s press and report: not due here', async () => {
    const r = await activateMemoryV2(f.root, { by: OWNER, home: f.home, localHalf: async () => ({ installed: [], removed: [] }) });
    expect(r.ok).toBe(true);
    expect(memoryV2SettleDue(f.root)).toBe(true);
    // Another Mac's report syncs over this one (its press id): this Mac's press no longer matches.
    const report = JSON.parse(readFileSync(join(f.root, 'state', '.memory-v2-report.json'), 'utf-8')) as Record<string, unknown>;
    writeFileSync(join(f.root, 'state', '.memory-v2-report.json'), JSON.stringify({ ...report, press: 'pothermac1' }));
    expect(memoryV2SettleDue(f.root)).toBe(false);
    expect(due()).not.toContain(MEMORY_V2_SETTLE_ID);
  });

  it('a press time stored without its press id never counts as pressed here', () => {
    sight();
    writeMemoryV2Mark(f.root, { by: OWNER });
    writeFileSync(join(f.root, 'state', '.brain-local.json'), JSON.stringify({ memoryV2PressedAt: '2026-12-17T10:00:00Z' }));
    expect(memoryV2SettleDue(f.root)).toBe(false);
  });

  it('an unreadable .brain-local.json counts as not pressed here', () => {
    sight();
    writeMemoryV2Mark(f.root, { by: OWNER });
    writeFileSync(join(f.root, 'state', '.brain-local.json'), '{ not json');
    expect(memoryV2SettleDue(f.root)).toBe(false);
    expect(due()).not.toContain(MEMORY_V2_SETTLE_ID);
  });
});

describe('the everyRun tagging step (V1 guard)', () => {
  it('returns clean on a V1 brain and writes nothing, no backup', () => {
    const before = brainOf(f.root);
    const r = runMemoryV2(f.root, { home: f.home });
    expect(r.detected).toBe(true);
    expect(r.failedCount ?? 0).toBe(0);
    expect(r.summary).toMatch(/memory V1/);
    expect(brainOf(f.root)).toEqual(before);
    expect(backupsOf(f.home)).toEqual([]);
  });
});
