/**
 * A Super child waiting on a heavy step is at work (field 2026-12-24). Three children ended their
 * turn over a silent `builder heavy --wait` loop; after ten minutes the silence rule read each as
 * idle, the park closed it (one for memory, two as "done"), and when the step ended nobody was
 * there to wake. The step is read from the child's process tree, since one of the three waited
 * through a script of its own.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { BACKGROUND_SILENT_MS, HEAVY_SEEN_MS, _resetChatRegistry, getChat, heavyStepLeft, noteHeavyStep, openBackground, parkBackgroundCount, registerChat, type HeavyStep } from '../../src/lib/assistant/chat-registry.js';
import { heavyStepShells, heavyStepUnder, parseTable, workBesidesStep } from '../../src/server/child-shells.js';
import { _resetChatParkForTests, registerParkable, sweepOnce, type Parkable, type SweepDeps } from '../../src/server/chat-park.js';
import { noteSuperState, resetSuperIndex } from '../../src/lib/super/store.js';
import { emptySuperState } from '../../src/lib/super/types.js';
import type { CapacityFacts } from '../../src/lib/super/capacity.js';

const NODE = '/Users/x/.nvm/versions/node/v22/bin/node /Users/x/.nvm/versions/node/v22/bin/dreamcontext';
const RUNNER = `900 1 ${NODE} builder heavy --run-id hmy0o578bkiepae --max-wait 1500 -- npm run install:cut`;
/** The child's `claude` is 100. */
const LOOP = [
  '100 1 claude -p --output-format stream-json',
  '101 100 /bin/zsh -c eval \'while dreamcontext builder heavy --wait hmy0o578bkiepae 2>&1 | grep -q "still running"; do :; done\'',
  `102 101 ${NODE} builder heavy --wait hmy0o578bkiepae`,
  RUNNER,
].join('\n');

describe('heavyStepUnder', () => {
  it('a --wait loop: the detached step\'s id, and its command from the runner outside the tree', () => {
    expect(heavyStepUnder(parseTable(LOOP), 100)).toMatchObject({ id: 'hmy0o578bkiepae', what: 'npm run install:cut' });
  });
  it('a wait through the child\'s own script, and a foreground step', () => {
    const script = ['100 1 claude', '101 100 bash /tmp/x/wait.sh hmy0ku3xx5gnrc0 80', `102 101 ${NODE} builder heavy --wait hmy0ku3xx5gnrc0`].join('\n');
    expect(heavyStepUnder(parseTable(script), 100)).toEqual({ id: 'hmy0ku3xx5gnrc0' });
    const fg = ['100 1 claude', '101 100 bash /tmp/x/runs.sh', `102 101 ${NODE} builder heavy -- node scripts/verify/a.mjs`].join('\n');
    expect(heavyStepUnder(parseTable(fg), 100)).toMatchObject({ what: 'node scripts/verify/a.mjs' });
  });
  it('none: another child\'s step, a shell that only names one, a plain silent shell', () => {
    expect(heavyStepUnder(parseTable(LOOP), 555)).toBeNull();
    const named = ['100 1 claude', '101 100 /bin/zsh -c dreamcontext builder heavy -- npx tsc; sleep 9999', '102 101 sleep 9999'].join('\n');
    expect(heavyStepUnder(parseTable(named), 100)).toBeNull();
  });
});

describe('the work besides the step (what a critical park may not kill)', () => {
  const now = Date.parse('2026-12-24T00:45:00Z');
  const fresh = () => now - 5_000; // every shell prints: `--wait` says "still running" on each slice
  const loop = 'while dreamcontext builder heavy --wait hmy0o578bkiepae; do :; done';
  const table = [
    '100 1 claude', `101 100 /bin/zsh -c eval '${loop}'`, `102 101 ${NODE} builder heavy --wait hmy0o578bkiepae`,
    '110 100 /bin/zsh -c eval \'npm run build:site\'', '111 110 node build.js', RUNNER,
  ].join('\n');
  const shell = (id: string, command?: string) => ({ id, type: 'local_bash', ...(command ? { command } : {}), output: `/t/${id}`, since: new Date(now - 60_000).toISOString() });
  const entry = (shells: ReturnType<typeof shell>[], rows = table) => ({
    backgroundTasks: shells.length, backgroundShells: shells, heavyStep: { at: now, id: 'hmy0o578bkiepae', shells: heavyStepShells(parseTable(rows), 100) },
  }) as never;
  it('review: a wait that prints is the step itself, never other work', () => {
    expect(workBesidesStep(entry([shell('w', loop)]), 1, now, fresh)).toBe(0);
    // The roster named no command: the only open shell is the one the step hangs under.
    expect(workBesidesStep(entry([shell('w')]), 1, now, fresh)).toBe(0);
  });
  it('a real build beside it still counts, and so does a shell nothing can tell apart', () => {
    expect(workBesidesStep(entry([shell('w', loop), shell('b', 'npm run build:site')]), 2, now, fresh)).toBe(1);
    expect(workBesidesStep(entry([shell('w'), shell('b')]), 2, now, fresh)).toBe(2);
  });
  it('an agent beside it still counts', () => {
    expect(workBesidesStep(entry([shell('w', loop), { ...shell('a'), type: 'local_agent' }]), 2, now, fresh)).toBe(1);
  });
});

describe('openBackground over a heavy step', () => {
  const now = Date.parse('2026-12-24T00:45:00Z');
  const old = new Date(now - 3 * BACKGROUND_SILENT_MS).toISOString();
  const entry = (heavyStep?: HeavyStep) => ({
    backgroundTasks: 1, lastTurn: { endedAt: old, interrupted: false, resultSeq: 1 }, ...(heavyStep ? { heavyStep } : {}),
    backgroundShells: [{ id: 'b', type: 'local_bash', command: 'bash wait.sh', output: '/t/b', since: old }],
  });
  const silent = () => now - 2 * BACKGROUND_SILENT_MS;
  it('a silent shell counts while the step was seen lately, and stops counting after', () => {
    expect(openBackground(entry(), now, silent)).toHaveLength(0);
    expect(openBackground(entry({ at: now - 60_000 }), now, silent)).toHaveLength(1);
    expect(parkBackgroundCount(entry({ at: now - 60_000 }), 1, now, silent)).toBe(1);
    expect(openBackground(entry({ at: now - HEAVY_SEEN_MS - 1 }), now, silent)).toHaveLength(0);
  });
});

describe('the step a park leaves behind', () => {
  const roster = (n: number) => ({ type: 'system', subtype: 'background_tasks_changed', tasks: Array.from({ length: n }, (_, i) => ({ task_id: `t${i}`, task_type: 'local_bash' })) });
  it('review: a step whose shell closed is over, so a finished child is never told as cut', () => {
    _resetChatRegistry();
    const h = registerChat({ sessionId: 'k', conversationId: null, vault: 'acme', mode: 'basic' });
    h.observe(roster(1));
    noteHeavyStep('k', { at: Date.now(), id: 'hmy0o578bkiepae' });
    expect(heavyStepLeft(getChat('k'))).toMatchObject({ id: 'hmy0o578bkiepae' });
    // A look that read no table keeps the name it had.
    noteHeavyStep('k', { at: Date.now() });
    expect(heavyStepLeft(getChat('k'))).toMatchObject({ id: 'hmy0o578bkiepae' });
    h.observe(roster(0));
    expect(heavyStepLeft(getChat('k'))).toBeNull();
    // Unknown (no table was ever read) keeps a child, and names no step.
    h.observe(roster(1));
    noteHeavyStep('k', { at: Date.now() });
    expect(heavyStepLeft(getChat('k'))).toBeNull();
    _resetChatRegistry();
  });
});

describe('another task ending beside the step', () => {
  const task = (id: string, type = 'local_bash', command?: string) => ({ task_id: id, task_type: type, ...(command ? { command } : {}) });
  const frame = (...tasks: unknown[]) => ({ type: 'system', subtype: 'background_tasks_changed', tasks });
  const LINE = 'dreamcontext builder heavy --wait hmy0o578bkiepae';
  const shells = [[`${NODE} builder heavy --wait hmy0o578bkiepae`, `/bin/zsh -c eval '${LINE}'`]];
  const kid = () => { _resetChatRegistry(); return registerChat({ sessionId: 'k', conversationId: null, vault: 'acme', mode: 'basic' }); };
  const quietLater = () => openBackground(getChat('k')!, Date.now() + HEAVY_SEEN_MS - 1000, () => 0);
  afterEach(() => _resetChatRegistry());

  it('review: an agent or another shell ends: the step is still seen, and its silent shell still counts', () => {
    const h = kid();
    h.observe(frame(task('w', 'local_bash', LINE), task('a', 'local_agent'), task('b', 'local_bash', 'npm run build:site')));
    noteHeavyStep('k', { at: Date.now(), id: 'hmy0o578bkiepae', shells });
    h.observe(frame(task('w', 'local_bash', LINE), task('b', 'local_bash', 'npm run build:site')));
    h.observe(frame(task('w', 'local_bash', LINE)));
    expect(getChat('k')?.heavyStep?.id).toBe('hmy0o578bkiepae');
    expect(quietLater()).toHaveLength(1);
  });
  it('the step\'s own shell ends beside another: the step is over', () => {
    const h = kid();
    h.observe(frame(task('w', 'local_bash', LINE), task('b', 'local_bash', 'npm run build:site')));
    noteHeavyStep('k', { at: Date.now(), id: 'hmy0o578bkiepae', shells });
    h.observe(frame(task('b', 'local_bash', 'npm run build:site')));
    expect(getChat('k')?.heavyStep).toBeUndefined();
  });
});

describe('the sweep and a child waiting on a heavy step', () => {
  const NOW = 10_000_000;
  const MIN = 60_000;
  const calm: CapacityFacts = { availMemGb: 6, diskFreeGb: 80, load1: 1, totalMemGb: 16, swapUsedGb: 1, swapTotalGb: 4, claudeSessions: 3 };
  const hard: CapacityFacts = { ...calm, swapUsedGb: 18.4, swapTotalGb: 19 };

  function chat(id: string, pid: number, idleMin: number, opts: { shells?: number; besides?: number; refuses?: boolean; busy?: boolean } = {}) {
    const parked: string[] = [];
    let step: { at: number } | null = null;
    const p: Parkable = {
      id, kind: 'chat', projectRoot: '/p', pid, exempt: () => null, busy: () => !!opts.busy, asking: () => false,
      backgroundTasks: () => (step ? opts.shells ?? 0 : opts.besides ?? 0),
      heavy: { open: () => opts.shells ?? 0, waiting: () => step !== null, note: (s) => { step = s; }, besides: () => opts.besides ?? 0 },
      idleSince: () => NOW - idleMin * MIN, focusedAt: () => 0,
      park: async (reason) => { if (opts.refuses) return 'focused'; parked.push(reason); off(); return 'drained'; },
    };
    const off = registerParkable(p);
    return Object.assign(parked, { seen: () => step !== null });
  }
  const deps = (facts: CapacityFacts, over: Partial<SweepDeps> = {}): SweepDeps => ({
    now: () => NOW, enabled: () => true, readFacts: async () => facts, ps: async () => '', psArgs: async () => LOOP,
    critical: async () => false, activity: () => ({ readable: true, at: 0, subagentAt: 0 }), notice: () => undefined, ...over,
  });

  beforeEach(() => {
    _resetChatParkForTests();
    resetSuperIndex();
    const kid = (sessionId: string) => ({ sessionId, brief: '', adopted: false, startedAt: 1 });
    noteSuperState('/vault/_dream_context', { ...emptySuperState(), session: 'sup', enabled: true, children: { waiter: kid('waiter'), done: kid('done') } });
  });
  afterEach(() => { _resetChatParkForTests(); resetSuperIndex(); });

  it('neither the done-child rule nor hard pressure parks it; the finished one beside it goes', async () => {
    const waiter = chat('waiter', 100, 40, { shells: 1 });
    const done = chat('done', 200, 40, { shells: 1 });
    await sweepOnce(deps(calm));
    expect([...done]).toEqual(['super-done']);
    await sweepOnce(deps(hard));
    expect([...waiter]).toEqual([]);
  });

  it('review: a busy child is looked at too, so a long turn never ends over a step nobody saw', async () => {
    const waiter = chat('waiter', 100, 0, { shells: 1, busy: true });
    await sweepOnce(deps(calm));
    expect(waiter.seen()).toBe(true);
  });

  it('a process table that cannot be read keeps it: unknown is not idle', async () => {
    const waiter = chat('waiter', 100, 40, { shells: 1 });
    const unread = { psArgs: async () => { throw new Error('ps timed out'); } };
    await sweepOnce(deps(hard, unread));
    expect([...waiter]).toEqual([]);
    // Nor under critical memory: only a step really seen makes it a waiter.
    await sweepOnce(deps(hard, { ...unread, critical: async () => true }));
    expect([...waiter]).toEqual([]);
  });

  it('critical memory: every other idle chat first, then the waiter; never one with other work open', async () => {
    const critical = { critical: async () => true };
    const waiter = chat('waiter', 100, 40, { shells: 1 });
    const other = chat('owner-chat', 300, 15);
    await sweepOnce(deps(hard, critical));
    expect([...other]).toEqual(['machine-hard']);
    expect([...waiter]).toEqual([]);
    await sweepOnce(deps(hard, critical));
    expect([...waiter]).toEqual(['memory-critical']);
    const working = chat('waiter', 100, 40, { shells: 2, besides: 1 });
    await sweepOnce(deps(hard, critical));
    expect([...working]).toEqual([]);
  });

  it('review: a waiter whose window refuses (a draft) is passed over; still only one goes a sweep', async () => {
    const table = [LOOP, `200 1 claude`, `201 200 ${NODE} builder heavy --wait hmy0o578bkiepae`, `300 1 claude`, `301 300 ${NODE} builder heavy --wait hmy0o578bkiepae`].join('\n');
    const over = { critical: async () => true, psArgs: async () => table };
    const drafting = chat('waiter', 100, 40, { shells: 1, refuses: true });
    const second = chat('second', 200, 30, { shells: 1 });
    const third = chat('third', 300, 20, { shells: 1 });
    await sweepOnce(deps(hard, over));
    expect([drafting, second, third].map((x) => [...x])).toEqual([[], ['memory-critical'], []]);
    await sweepOnce(deps(hard, over));
    expect([...third]).toEqual(['memory-critical']);
  });
});
