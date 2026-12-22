/**
 * Migration 0.50.4 memory-v2 (plan hafiza-uyum-goc D7-D10, C3; criteria 5, 10, 11): an old brain moves
 * into the new memory on its own, once, behind a backup, add-only, with one undo. Fictional vault and
 * ids; a fake HOME per test.
 *
 * Plan hafiza-v2-ayar (C4 V1 guard): the step tags only a brain turned on to V2, so every brain here
 * carries the `core/memory.json` mark, except the V1 case at the end.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { migrateVault, undoRun, UPDATE_NOTICE_LINE, type MigrateOpts } from '../../src/cli/commands/memory-tag.js';
import { keepUnseenMigrationNotices } from '../../src/cli/commands/sleep.js';
import { readLedger } from '../../src/lib/migration-ledger.js';
import { runMigrations } from '../../src/lib/migration-runner.js';
import { readMemoryTagsRaw } from '../../src/lib/memory-tags.js';
import { deriveRule, parseStore } from '../../src/lib/rules-store.js';
import {
  MEMORY_V2_DONE, backupBrain, backupRoot, hasTaggingTrace, markMemoryV2Done, memoryV2Marked, runMemoryV2,
} from '../../src/migrations/0.50.4-memory-v2.js';
import { clearMemoryVersionCache, writeMemoryV2Mark } from '../../src/lib/memory-version.js';

const OWNER = 'fixture-owner';

const SOUL = `---
name: soul
---

## Core Principles

- **Never push on Friday**: releases wait until Monday.
- Keep the screens calm and readable for every user.
`;

const MEMORY = `## Technical Decisions

- **Reports lead with the number** (2026-01-02)
- **Run the checks before a push**
`;

const KNOWLEDGE = `---
name: release-notes
---

Release notes: how we deploy and publish.
`;

function rule(id: string, headline: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id, scope: 'project',
    created: { at: '2026-01-01T00:00:00.000Z', by: 'owner', person: OWNER },
    events: [{
      eid: `${id}zz`, at: '2026-01-01T00:00:00.000Z', op: 'create', by: 'owner', conversation: '', status: 'active',
      headline, text: headline, quotes: [{ text: 'sonucu önce söyle', turn: '', via: 'chat', occasion: '' }], ...extra,
    }],
  };
}

const RULES = { version: 1, rules: [rule('aaaaaaaaaa', 'Run the checks before a push'), rule('bbbbbbbbbb', 'Answer him with the result first'), rule('cccccccccc', 'Use token colors on every screen')] };

let tmp: string;
let home: string;
let root: string;
const prevPerson = process.env.DREAMCONTEXT_PERSON;

function makeVault(): string {
  const r = join(tmp, 'lantern', '_dream_context');
  for (const d of ['core', 'knowledge', 'people', 'state']) mkdirSync(join(r, d), { recursive: true });
  writeFileSync(join(r, 'core', '0.soul.md'), SOUL);
  writeFileSync(join(r, 'core', '2.memory.md'), MEMORY);
  writeFileSync(join(r, 'core', 'RULES.json'), `${JSON.stringify(RULES, null, 2)}\n`);
  writeFileSync(join(r, 'core', 'CHANGELOG.json'), '[]\n');
  writeFileSync(join(r, 'knowledge', 'release-notes.md'), KNOWLEDGE);
  writeFileSync(join(r, 'people', 'people.json'), JSON.stringify({ version: 1, people: { [OWNER]: { name: 'Fixture Owner', emails: ['owner@example.test'], role: 'owner' } } }, null, 2));
  writeFileSync(join(r, 'state', '.config.json'), JSON.stringify({ setupVersion: '0.50.3' }));
  return r;
}

function tree(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (d: string): void => {
    if (!existsSync(d)) return;
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else out.set(relative(dir, p), readFileSync(p, 'utf-8'));
    }
  };
  walk(dir);
  return out;
}

const brain = (): Map<string, string> => new Map([...tree(root)].filter(([k]) => /^(core|knowledge|people)\//.test(k)));
const backups = (): string[] => (existsSync(backupRoot(home)) ? readdirSync(backupRoot(home)) : []);
const views = (): Map<string, { paths: string[]; audience: string[]; text: string; status: string }> => new Map(
  parseStore(readFileSync(join(root, 'core', 'RULES.json'), 'utf-8')).rules.map((r) => {
    const v = deriveRule(r);
    return [r.id, { paths: v.paths, audience: v.audience, text: v.text, status: v.status }];
  }),
);
const linesOf = (s: string): string[] => s.split('\n');

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'memory-v2-'));
  home = join(tmp, 'home');
  mkdirSync(join(home, '.dreamcontext', 'me'), { recursive: true });
  writeFileSync(join(home, '.dreamcontext', 'me', 'me.json'), JSON.stringify({ emails: ['owner@example.test'] }));
  process.env.DREAMCONTEXT_PERSON = OWNER;
  clearMemoryVersionCache();
  root = makeVault();
  writeMemoryV2Mark(root, { by: OWNER, now: new Date('2026-12-17T10:00:00.000Z') });
});

afterEach(() => {
  if (prevPerson === undefined) delete process.env.DREAMCONTEXT_PERSON; else process.env.DREAMCONTEXT_PERSON = prevPerson;
  rmSync(tmp, { recursive: true, force: true });
});

describe('memory-v2 migration: an old brain', () => {
  it('is tagged add-only behind a completed backup, marked done, and a second run changes nothing', () => {
    const before = brain();
    const rulesBefore = views();
    const r = runMemoryV2(root, { home });
    expect(r.failedCount ?? 0).toBe(0);
    expect(r.detected).toBe(false);
    expect(r.summary).toMatch(/^Memory moved to the new format: \d+ rules and notes tagged\. Nothing was removed\. Backup: .*Undo: dreamcontext memory undo migrate-/);
    expect(memoryV2Marked(root)).toBe(true);

    // The backup: one folder, completed, holding the brain as it was.
    const [folder] = backups();
    expect(backups()).toHaveLength(1);
    const dir = join(backupRoot(home), folder!);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf-8'))).toMatchObject({ completed: true });
    for (const rel of ['core/0.soul.md', 'core/2.memory.md', 'core/RULES.json']) expect(readFileSync(join(dir, 'brain', rel), 'utf-8')).toBe(before.get(rel));

    // Prose: every line kept in order, the only addition is the soul's notice; no frontmatter changed.
    const after = brain();
    for (const rel of ['core/2.memory.md', 'knowledge/release-notes.md']) expect(after.get(rel)).toBe(before.get(rel));
    const soul = after.get('core/0.soul.md')!;
    expect(soul).toContain(UPDATE_NOTICE_LINE);
    const kept = linesOf(soul);
    let i = 0;
    for (const l of linesOf(before.get('core/0.soul.md')!)) { i = kept.indexOf(l, i); expect(i).toBeGreaterThanOrEqual(0); i++; }

    // Rules: same ids, text, status; only paths/audience gained.
    const rulesAfter = views();
    expect([...rulesAfter.keys()]).toEqual([...rulesBefore.keys()]);
    for (const [id, b] of rulesBefore) expect({ text: rulesAfter.get(id)!.text, status: rulesAfter.get(id)!.status }).toEqual({ text: b.text, status: b.status });
    expect([...rulesAfter.values()].some((v) => v.paths.length > 0)).toBe(true);
    expect(readFileSync(join(root, 'core', '.gitattributes'), 'utf-8')).toContain('records.jsonl merge=union');

    // Second run: nothing under core/knowledge/people changes, no new backup.
    const snap = brain();
    const again = runMemoryV2(root, { home });
    expect(again.detected).toBe(true);
    expect(brain()).toEqual(snap);
    expect(backups()).toHaveLength(1);
  });

  it('through the runner: ledgered with its CHANGELOG line, then done for good', () => {
    const res = runMigrations(root, '0.50.4', '0.50.4');
    expect(res.failedSteps).toBe(0);
    expect(res.applied.some((e) => e.step === 'memory-v2/tag-pass' && e.executor === 'code')).toBe(true);
    expect(readLedger(root).some((e) => e.step === MEMORY_V2_DONE)).toBe(true);
    expect(readFileSync(join(root, 'core', 'CHANGELOG.json'), 'utf-8')).toContain('memory-v2/tag-pass');
    const again = runMigrations(root, '0.50.4', '0.50.4');
    expect(again.applied).toEqual([]);
  });

  it('undo returns every rule\'s derived view and every prose body to before', () => {
    const before = brain();
    const rulesBefore = views();
    const r = runMemoryV2(root, { home });
    const run = /undo (migrate-[a-z0-9-]+)/.exec(r.summary)![1]!;
    const u = undoRun(root, run, { home });
    expect(u.code).toBe(0);
    expect(views()).toEqual(rulesBefore);
    for (const rel of ['core/0.soul.md', 'core/2.memory.md', 'knowledge/release-notes.md']) expect(brain().get(rel)).toBe(before.get(rel));
    const side = readMemoryTagsRaw(root).entries;
    expect(Object.values(side).every((t) => t.removed || t.run === `undo-${run}`)).toBe(true);
    expect(readFileSync(join(root, 'core', '.gitattributes'), 'utf-8')).toContain('records.jsonl merge=union');
  });
});

describe('memory-v2 migration: the commit point', () => {
  it('a backup that cannot be written: nothing written, no marker, failedCount; the next run migrates', () => {
    const before = brain();
    const r = runMemoryV2(root, { home, backup: () => { throw new Error('read-only'); } });
    expect(r.failedCount).toBe(1);
    expect(r.filesTouched).toEqual([]);
    expect(brain()).toEqual(before);
    expect(memoryV2Marked(root)).toBe(false);
    const next = runMemoryV2(root, { home });
    expect(next.failedCount ?? 0).toBe(0);
    expect(memoryV2Marked(root)).toBe(true);
  });

  it('the completed backup exists before the first brain write', () => {
    const before = brain();
    let seen: Map<string, string> | null = null;
    let backupDone = false;
    const migrate = (r: string, o: MigrateOpts) => {
      if (!o.dryRun) { seen = brain(); expect(backupDone).toBe(true); }
      return migrateVault(r, o);
    };
    runMemoryV2(root, { home, migrate, backup: (r, run, h, now) => { const d = backupBrain(r, run, h, now); backupDone = true; return d; } });
    expect(seen).toEqual(before);
  });

  it('a failure after the first write: done, failedCount 0, the rest left for sleep', () => {
    const migrate = (r: string, o: MigrateOpts) => {
      const res = migrateVault(r, o);
      if (!o.dryRun) res.failed.push('cccccccccc: the store changed underneath');
      return res;
    };
    const r = runMemoryV2(root, { home, migrate });
    expect(r.failedCount ?? 0).toBe(0);
    expect(r.summary).toContain('1 left for the next sleep.');
    expect(memoryV2Marked(root)).toBe(true);
    const manifest = JSON.parse(readFileSync(join(backupRoot(home), backups()[0]!, 'manifest.json'), 'utf-8'));
    expect(manifest).toMatchObject({ completed: true, partial: 1 });
  });

  it('a pass that throws after its first write is a partial run, never a crash', () => {
    const migrate = (r: string, o: MigrateOpts) => {
      const res = migrateVault(r, o);
      if (!o.dryRun) throw new Error('killed');
      return res;
    };
    const r = runMemoryV2(root, { home, migrate });
    expect(r.failedCount ?? 0).toBe(0);
    expect(r.summary).toContain('left for the next sleep');
    expect(memoryV2Marked(root)).toBe(true);
  });

  it('a pass with no write and a failure never reached the commit point: retried', () => {
    const migrate = (r: string, o: MigrateOpts) => {
      const res = migrateVault(r, { ...o, dryRun: true });
      if (!o.dryRun) { res.tagged = []; res.audience = []; res.failed.push('stores unreadable'); }
      return res;
    };
    const r = runMemoryV2(root, { home, migrate });
    expect(r.failedCount).toBe(1);
    expect(memoryV2Marked(root)).toBe(false);
    // D9: the backup is never deleted; marked so no later run reads it as a move left halfway.
    expect(backups()).toHaveLength(1);
    const manifest = JSON.parse(readFileSync(join(backupRoot(home), backups()[0]!, 'manifest.json'), 'utf-8'));
    expect(manifest.aborted).toContain('nothing was written');
  });

  it('a store write whose run-log line failed still counts as written: done, not retried', () => {
    const migrate = (r: string, o: MigrateOpts) => {
      if (o.dryRun) return migrateVault(r, o);
      // The pass wrote the brain's stores under this run, but no run-log entry was kept for it.
      const res = migrateVault(r, { ...o, home: join(home, 'elsewhere') });
      res.failed.push('the run log could not be written');
      return res;
    };
    const r = runMemoryV2(root, { home, migrate });
    expect(r.failedCount ?? 0).toBe(0);
    expect(memoryV2Marked(root)).toBe(true);
    expect(backups()).toHaveLength(1);
  });

  it('a busy lock returns clean with no marker', () => {
    mkdirSync(join(root, 'state', '.locks'), { recursive: true });
    writeFileSync(join(root, 'state', '.locks', 'memory-v2.lock'), JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
    const r = runMemoryV2(root, { home });
    expect(r.failedCount ?? 0).toBe(0);
    expect(r.detected).toBe(true);
    expect(memoryV2Marked(root)).toBe(false);
  });
});

describe('memory-v2 migration: a done brain', () => {
  it('a migrate- trace in the sidecar: detected, marked, nothing changed, no backup', () => {
    writeFileSync(join(root, 'core', 'memory-tags.json'), JSON.stringify({ version: 1, entries: { 'b-x': { file: 'core/0.soul.md', paths: ['design/ui'], at: '2026-01-01T00:00:00.000Z', run: 'migrate-20260101-abcdef' } } }));
    expect(hasTaggingTrace(root)).toBe(true);
    const before = brain();
    const r = runMemoryV2(root, { home });
    expect(r.detected).toBe(true);
    expect(brain()).toEqual(before);
    expect(backups()).toEqual([]);
    expect(memoryV2Marked(root)).toBe(true);
  });

  it('a V1 sleep\'s tags (sleep- trace) are not the pass: the pass still tags the rest and keeps sleep\'s tag', () => {
    const sleepTag = { file: 'core/0.soul.md', paths: ['design/ui'], at: '2026-01-01T00:00:00.000Z', run: 'sleep-20260101-abcdef' };
    writeFileSync(join(root, 'core', 'memory-tags.json'), JSON.stringify({ version: 1, entries: { 'b-x': sleepTag } }));
    expect(hasTaggingTrace(root)).toBe(false);
    const r = runMemoryV2(root, { home });
    expect(r.failedCount ?? 0).toBe(0);
    expect(r.detected).toBe(false);
    expect(backups()).toHaveLength(1);
    const entries = readMemoryTagsRaw(root).entries;
    expect(entries['b-x']).toMatchObject({ paths: ['design/ui'], run: 'sleep-20260101-abcdef' });
    expect(Object.values(entries).some((e) => String(e.run).startsWith('migrate-'))
      || parseStore(readFileSync(join(root, 'core', 'RULES.json'), 'utf-8')).rules.some((x) => x.events.some((e) => String(e.run ?? '').startsWith('migrate-')))).toBe(true);
  });

  it('a manual tag or an undo is not a trace; his shared general store is never read for one', () => {
    writeFileSync(join(root, 'core', 'memory-tags.json'), JSON.stringify({ version: 1, entries: { 'b-x': { file: 'core/0.soul.md', paths: ['design/ui'], at: '2026-01-01T00:00:00.000Z', run: 'manual-20260101-abcdef' } } }));
    writeFileSync(join(home, '.dreamcontext', 'me', 'rules.json'), JSON.stringify({ version: 1, rules: [{ id: 'mmmmmmmmmm', scope: 'me', created: { at: '2026-01-01T00:00:00.000Z', by: 'owner', person: '' }, events: [{ eid: 'e1', at: '2026-01-01T00:00:00.000Z', op: 'create', by: 'owner', conversation: '', status: 'active', headline: 'Speak Turkish', text: 'Speak Turkish', run: 'migrate-20260101-abcdef' }] }] }));
    expect(hasTaggingTrace(root)).toBe(false);
  });

  it('a brain marked by init: no backup, nothing changes', () => {
    markMemoryV2Done(root, 'Born in the new memory format (init)');
    const before = brain();
    const r = runMemoryV2(root, { home });
    expect(r.detected).toBe(true);
    expect(brain()).toEqual(before);
    expect(backups()).toEqual([]);
  });

  it('a run killed after its first write finishes its bookkeeping on the next run', () => {
    const migrate = (r: string, o: MigrateOpts) => {
      const res = migrateVault(r, o);
      if (!o.dryRun) throw new Error('killed');
      return res;
    };
    // Simulate the kill: the pass wrote, then the process died before the marker and the manifest.
    const plan = migrateVault(root, { home, dryRun: true });
    expect(plan.tagged.length).toBeGreaterThan(0);
    const dir = backupBrain(root, 'migrate-20260101-killed', home, new Date());
    try { migrate(root, { home, run: 'migrate-20260101-killed', dedupe: false, move: false, files: false }); } catch { /* killed */ }
    expect(JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf-8')).completed).toBe(false);
    const r = runMemoryV2(root, { home });
    expect(r.detected).toBe(true);
    expect(r.summary).toContain('stopped halfway');
    expect(JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf-8')).completed).toBe(true);
    expect(readFileSync(join(root, 'core', '.gitattributes'), 'utf-8')).toContain('records.jsonl merge=union');
    expect(memoryV2Marked(root)).toBe(true);
  });
});

describe('migration notices survive a sleep before his next session', () => {
  it('kept until a human session start showed them after they were queued', () => {
    const base = { pendingMigrationNotices: ['0.50.4 memory-v2/tag-pass: Memory moved'], pendingMigrationNoticesAt: '2026-01-02T00:00:00.000Z' };
    // Never shown, or shown before they were queued: kept (a session that only stopped later is no proof).
    expect(keepUnseenMigrationNotices(base)).toEqual(base.pendingMigrationNotices);
    expect(keepUnseenMigrationNotices({ ...base, pendingMigrationNoticesShownAt: '2026-01-01T00:00:00.000Z' })).toEqual(base.pendingMigrationNotices);
    expect(keepUnseenMigrationNotices({ ...base, pendingMigrationNoticesShownAt: '2026-01-03T00:00:00.000Z' })).toEqual([]);
    expect(keepUnseenMigrationNotices({ pendingMigrationNotices: ['old'] })).toEqual([]);
  });

  it('the SessionStart stamp lands only while notices are pending', async () => {
    const { markMigrationNoticesShown, readSleepState, writeSleepState } = await import('../../src/cli/commands/sleep.js');
    mkdirSync(join(root, 'state'), { recursive: true });
    markMigrationNoticesShown(root, '2026-01-03T00:00:00.000Z');
    expect(readSleepState(root).pendingMigrationNoticesShownAt).toBeUndefined();
    const s = readSleepState(root);
    s.pendingMigrationNotices = ['0.50.4 memory-v2/tag-pass: Memory moved'];
    s.pendingMigrationNoticesAt = '2026-01-02T00:00:00.000Z';
    writeSleepState(root, s);
    markMigrationNoticesShown(root, '2026-01-03T00:00:00.000Z');
    expect(keepUnseenMigrationNotices(readSleepState(root))).toEqual([]);
  });
});

describe('memory-v2 migration: a V1 brain (plan hafiza-v2-ayar C4)', () => {
  it('returns clean and writes nothing: no tags, no backup, no marker', () => {
    rmSync(join(root, 'core', 'memory.json'));
    clearMemoryVersionCache();
    const before = brain();
    const r = runMemoryV2(root, { home });
    expect(r.detected).toBe(true);
    expect(r.failedCount ?? 0).toBe(0);
    expect(brain()).toEqual(before);
    expect(backups()).toEqual([]);
    expect(memoryV2Marked(root)).toBe(false);
  });

  it('through the runner: nothing applied, nothing pinned', () => {
    rmSync(join(root, 'core', 'memory.json'));
    clearMemoryVersionCache();
    const res = runMigrations(root, '0.50.4', '0.50.4');
    expect(res.failedSteps).toBe(0);
    expect(res.applied.some((e) => e.step === 'memory-v2/tag-pass' && e.executor === 'code')).toBe(false);
    expect(readLedger(root).some((e) => e.step === MEMORY_V2_DONE)).toBe(false);
  });
});
