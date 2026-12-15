/**
 * Snapshot profile `child` (plan baslangic-baglami D4, C1, C4).
 *
 * The ladder runs on the FULL section set; only then do the Super's orientation sections (Active
 * Tasks, Bookmarks, Recent Changelog, Upcoming Versions / Latest Release, Objectives, Lab, Peer
 * mail) render as one pointer line each, even one the ladder emptied. Every other section, the
 * budget note and the over-budget banner are byte-identical to the full render of the same brain
 * at the same moment, under any budget. The profile applies only to the one session the server
 * bound it to, and only on Claude's hook.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

import { CHILD_POINTER_LINES, measureSnapshot } from '../../src/cli/commands/snapshot.js';
import { applyBudget, type BudgetSection } from '../../src/lib/snapshot-budget.js';
import { hookSnapshotProfile } from '../../src/lib/spawn-profile.js';
import { setHookTool } from '../../src/lib/hook-tool.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(HERE, '..', 'fixtures');
const PEOPLE = join(FIXTURES, 'snapshot-golden-people', 'vault', '_dream_context');
const FLOORS = join(FIXTURES, 'snapshot-golden-floors', 'vault', '_dream_context');

/** Headings of the sections a child sees as pointers. */
const D4_HEADINGS = ['## Active Tasks', '## Bookmarks', '## Recent Changelog', '## Upcoming Versions', '## Latest Release', '## Objectives', '## Lab', '## Peer mail'];
/** Headings a child must see exactly as the full render has them. */
const KEPT_HEADINGS = ['## Linked repos', '## Code lives outside the brain', '## Soul', '## Person', '## Task Format Override', '## Memory', '## Extended Core Files', '## Sleep', '## Automations', '## Features', '## Knowledge Index', '## Connected projects'];

const env: Record<string, string | undefined> = {};
const saveEnv = (k: string): void => { env[k] = process.env[k]; };
let home: string;

beforeEach(() => {
  for (const k of ['HOME', 'DREAMCONTEXT_DRIFT_CHECK', 'DREAMCONTEXT_SNAPSHOT_BUDGET', 'DREAMCONTEXT_PERSON']) saveEnv(k);
  home = mkdtempSync(join(tmpdir(), 'dc-child-profile-home-'));
  process.env.HOME = home;
  process.env.DREAMCONTEXT_DRIFT_CHECK = '0';
  process.env.DREAMCONTEXT_PERSON = 'ada-fixture';
  delete process.env.DREAMCONTEXT_SNAPSHOT_BUDGET;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-07-28T12:00:00.000Z'));
  setHookTool(null);
});
afterEach(() => {
  vi.useRealTimers();
  setHookTool(null);
  for (const [k, v] of Object.entries(env)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  rmSync(home, { recursive: true, force: true });
});

/**
 * The full render with every D4 section cut out: each `## ` heading starts a segment that runs to
 * the next `## ` heading; a segment whose heading is a D4 one goes. Blank lines are ignored on
 * both sides (a pointer line has no blank around it).
 */
function withoutD4(full: string): string[] {
  const out: string[] = [];
  let dropping = false;
  for (const line of full.split('\n')) {
    if (line.startsWith('## ')) dropping = D4_HEADINGS.some((h) => line.startsWith(h));
    if (!dropping && line.trim() !== '') out.push(line);
  }
  return out;
}

function expectChildOf(full: string, child: string): void {
  const pointers = new Set(Object.values(CHILD_POINTER_LINES).map((l) => l.trimEnd()));
  const childLines = child.split('\n').filter((l) => l.trim() !== '');
  // Every other line, in order, byte for byte.
  expect(childLines.filter((l) => !pointers.has(l))).toEqual(withoutD4(full));
  for (const h of D4_HEADINGS) expect(childLines.some((l) => l.startsWith(h))).toBe(false);
  for (const h of KEPT_HEADINGS) {
    expect(childLines.filter((l) => l.startsWith(h)).length).toBe(full.split('\n').filter((l) => l.startsWith(h)).length);
  }
}

describe('applyBudget overrides (pure)', () => {
  const sections = (): BudgetSection[] => [
    { id: 'head', text: '# H', neverEvict: true },
    { id: 'tasks', text: '## Active Tasks\n' + 'x'.repeat(9000), demotions: ['## Active Tasks\nfew', ''] },
    { id: 'soul', text: '## Soul\n' + 's'.repeat(9000), neverEvict: true },
  ];
  it('under budget: the override replaces only its section; fullText is the plain render', () => {
    const plain = applyBudget(sections(), null);
    const child = applyBudget(sections(), null, {}, { overrides: new Map([['tasks', 'PTR']]) });
    expect(child.fullText).toBe(plain.text);
    expect(child.text).toBe(`# H\nPTR\n## Soul\n${'s'.repeat(9000)}`);
  });
  it('a section the ladder emptied still gets its pointer; verdict and footer are the full set\'s', () => {
    const plain = applyBudget(sections(), 2000);
    const child = applyBudget(sections(), 2000, {}, { overrides: new Map([['tasks', 'PTR']]) });
    expect(plain.overBudget).toBe(true);
    expect(child.overBudget).toBe(plain.overBudget);
    expect(child.demoted).toEqual(plain.demoted);
    expect(child.fullText).toBe(plain.text);
    const footer = plain.text.slice(plain.text.indexOf('\n\n---'));
    expect(footer.length).toBeGreaterThan(10);
    expect(child.text.endsWith(footer)).toBe(true);
    expect(child.text.startsWith('# H\nPTR\n## Soul\n')).toBe(true);
  });
  it('no override named in the set: identical to the plain result', () => {
    const plain = applyBudget(sections(), 2000);
    const child = applyBudget(sections(), 2000, {}, { overrides: new Map([['lab', 'PTR']]) });
    expect(child.text).toBe(plain.text);
  });
});

describe('measureSnapshot profile child on real fixtures', () => {
  it.each([
    ['under budget (people fixture)', PEOPLE, undefined],
    ['over budget, ladder exhausted (people fixture, 2000 tok)', PEOPLE, '2000'],
    ['floors fixture', FLOORS, undefined],
    ['floors fixture, 2000 tok', FLOORS, '2000'],
  ])('%s: the child is the full render with the D4 sections as pointers', (_label, root, budget) => {
    if (budget) process.env.DREAMCONTEXT_SNAPSHOT_BUDGET = budget;
    const full = measureSnapshot(root, { fireTriggers: false });
    const child = measureSnapshot(root, { fireTriggers: false, profile: 'child' });
    expect(child.budget.fullText).toBe(full.budget.text);
    expect(child.budget.overBudget).toBe(full.budget.overBudget);
    expect(child.budget.demoted).toEqual(full.budget.demoted);
    expect(child.text.length).toBeLessThan(full.text.length);
    expectChildOf(full.text, child.text);
    // The sections the fixture has get their pointer.
    for (const [id, heading] of [['tasks', '## Active Tasks'], ['bookmarks', '## Bookmarks'], ['changelog', '## Recent Changelog'], ['lab', '## Lab']] as const) {
      if (full.text.includes(heading)) expect(child.text).toContain(CHILD_POINTER_LINES[id]!.trimEnd());
    }
    if (budget) expect(full.budget.overBudget || full.budget.demoted.length > 0).toBe(true);
  });

  it('the over-budget banner (if any) is the full render\'s, byte for byte', () => {
    process.env.DREAMCONTEXT_SNAPSHOT_BUDGET = '2000';
    const full = measureSnapshot(PEOPLE, { fireTriggers: false, singleHook: true });
    const child = measureSnapshot(PEOPLE, { fireTriggers: false, singleHook: true, profile: 'child' });
    const banner = (t: string): string => { const m = /\n\n(> [^\n]*\n(?:>[^\n]*\n)*)/.exec(t); return m ? m[1]! : ''; };
    expect(banner(child.text)).toBe(banner(full.text));
  });

  it('a non-Claude hook (codex, antigravity) keeps the full text', () => {
    for (const t of ['codex', 'antigravity'] as const) {
      setHookTool(t);
      const full = measureSnapshot(PEOPLE, { fireTriggers: false });
      const child = measureSnapshot(PEOPLE, { fireTriggers: false, profile: 'child' });
      expect(child.text).toBe(full.text);
    }
  });

  it('profile full or absent: today\'s text', () => {
    const plain = measureSnapshot(PEOPLE, { fireTriggers: false });
    expect(measureSnapshot(PEOPLE, { fireTriggers: false, profile: 'full' }).text).toBe(plain.text);
    expect(plain.budget.fullText).toBeUndefined();
  });
});

describe('hookSnapshotProfile (C1 binding)', () => {
  const SID = 'aaaa-1111';
  const child = { DREAMCONTEXT_SPAWN_PROFILE: 'child', DREAMCONTEXT_SPAWN_SESSION: SID };
  it('the bound session on Claude is `child`', () => {
    expect(hookSnapshotProfile(child, SID, true)).toBe('child');
  });
  it.each([
    ['env absent', {}, SID, true],
    ['garbage profile', { DREAMCONTEXT_SPAWN_PROFILE: 'CHILD', DREAMCONTEXT_SPAWN_SESSION: SID }, SID, true],
    ['profile child, no bound session', { DREAMCONTEXT_SPAWN_PROFILE: 'child' }, SID, true],
    ['profile child, a different session (auto-sleep, automation run, peer, builder from a child env)', child, 'bbbb-2222', true],
    ['profile child, the hook has no session_id', child, '', true],
    ['two empty values', { DREAMCONTEXT_SPAWN_PROFILE: 'child', DREAMCONTEXT_SPAWN_SESSION: '' }, '', true],
    ['a non-Claude hook', child, SID, false],
  ])('%s = full', (_why, e, sid, claude) => {
    expect(hookSnapshotProfile(e as Record<string, string>, sid as string, claude as boolean)).toBe('full');
  });
});
