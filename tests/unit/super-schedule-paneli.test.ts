/**
 * onay-paneli (server lane): one job is one schedule with every time it runs at, its own short
 * name, copies refused, a waiting routine renamed or re-timed without a stamp, and the once-told
 * tidy note for schedules made before `--name`.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAutomation, getAutomation, listAutomations, recordRun } from '../../src/lib/automations/store.js';
import { approveAutomation, checkApproval } from '../../src/lib/automations/registry.js';
import { listScheduleItems, writeScheduleItem } from '../../src/lib/super/schedule-queue.js';
import { scheduleTidy, scheduleTwins, unnamedSchedule } from '../../src/lib/super/schedule-job.js';
import { scopeOfContextRoot } from '../../src/lib/telegram/config.js';
import { scheduleVerb, sweepProject, type ScheduleDeps } from '../../src/server/super-schedule.js';
import { handleAutomationsList } from '../../src/server/routes/automations.js';
import { setLiveOwnerLanguage } from '../../src/lib/super/owner-lang.js';

setLiveOwnerLanguage(() => 'Turkish'); // the owner these lines speak to

let projectRoot: string;
let contextRoot: string;
let home: string;
const FIRE = new Date('2026-11-10T06:00:00.000Z');

interface Sink { said: string[]; enqueued: Array<{ slug: string; tidy: boolean; lines?: readonly string[] }>; injected: string[] }
const sink = (): Sink => ({ said: [], enqueued: [], injected: [] });

function deps(s: Sink, over: Partial<ScheduleDeps> & { bound?: boolean } = {}): ScheduleDeps {
  const ab = { disabled: false } as never;
  return {
    home,
    now: () => FIRE.getTime() + 60_000,
    banner: (_t, b) => { s.said.push(b); },
    superState: async () => ({ enabled: true, session: 'sess-super' }),
    enqueue: async (_root, slug, _fire, _data, tidy) => { s.enqueued.push({ slug, tidy: !!tidy?.length, ...(tidy?.length ? { lines: tidy } : {}) }); return true; },
    hub: () => (over.bound ? {
      superBindingOfVault: () => ab,
      ownerAway: () => true,
      syntheticUpdateId: () => -1,
      injectText: async (_ab: unknown, _u: number, text: string) => { s.injected.push(text); return 'ref001'; },
      notice: async (_ab: unknown, _k: unknown, line: string) => { s.said.push(line); },
    } as never : null),
    ...over,
  };
}

const idOf = (r: unknown) => (r as { result: { id: string } }).result.id;

beforeEach(() => {
  projectRoot = mkdtempSync(join(tmpdir(), 'dc-paneli-'));
  contextRoot = join(projectRoot, '_dream_context');
  mkdirSync(contextRoot, { recursive: true });
  home = mkdtempSync(join(tmpdir(), 'dc-paneli-home-'));
});
afterEach(() => {
  rmSync(projectRoot, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

describe('criterion 1: every four hours is one schedule', () => {
  it('six times make one routine with six slots; the echo and list name all six', async () => {
    const s = sink();
    const r = await scheduleVerb(contextRoot, { op: 'add', job: 'Kuyruğu kontrol et', name: 'Kuyruk kontrolü', at: '20:00,00:00,04:00,08:00,12:00,16:00' }, deps(s));
    expect(r.ok).toBe(true);
    const id = idOf(r);
    expect(id).toMatch(/^super-is-0000-[0-9a-f]{6}$/);
    const m = getAutomation(contextRoot, id, home)!;
    expect(m.schedule?.slots.map((x) => (x.kind === 'weekly' ? x.at : '?'))).toEqual(['00:00', '04:00', '08:00', '12:00', '16:00', '20:00']);
    expect(listAutomations(contextRoot)).toHaveLength(1);
    expect(s.said[0]).toContain('her gün 00:00, 04:00, 08:00, 12:00, 16:00, 20:00');
    const list = await scheduleVerb(contextRoot, { op: 'list' }, deps(s));
    const row = (list as { result: { schedules: Array<Record<string, unknown>> } }).result.schedules[0];
    expect(row.when).toBe('her gün 00:00, 04:00, 08:00, 12:00, 16:00, 20:00');
    expect(row.name).toBe('Kuyruk kontrolü');
    expect(row.unnamed).toBeUndefined();
  });

  it('change --days keeps every time', async () => {
    const s = sink();
    const id = idOf(await scheduleVerb(contextRoot, { op: 'add', job: 'Kontrol et', name: 'Kontrol', at: '08:00,12:00,16:00' }, deps(s)));
    expect((await scheduleVerb(contextRoot, { op: 'change', id, days: 'mon-fri' }, deps(s))).ok).toBe(true);
    const m = getAutomation(contextRoot, id, home)!;
    expect(m.schedule?.slots).toEqual(['08:00', '12:00', '16:00'].map((at) => ({ kind: 'weekly', days: ['mon', 'tue', 'wed', 'thu', 'fri'], at })));
  });

  it('a second identical recurring add is refused with the existing id; a one-off of the same job is not', async () => {
    const s = sink();
    const id = idOf(await scheduleVerb(contextRoot, { op: 'add', job: 'Kuyruğu  kontrol et', name: 'Kuyruk', at: '00:00' }, deps(s)));
    const twin = await scheduleVerb(contextRoot, { op: 'add', job: 'kuyruğu kontrol et ', name: 'Kuyruk 2', at: '04:00' }, deps(s));
    expect(twin).toMatchObject({ ok: false, status: 409, error: 'duplicate_job', existing: id });
    expect((twin as { message: string }).message).toContain(`change ${id} --at 00:00,04:00`);
    const once = await scheduleVerb(contextRoot, { op: 'add', job: 'Kuyruğu kontrol et', name: 'Bir kez', at: '04:00', once: true }, deps(s));
    expect(once.ok).toBe(true);
    // Another condition is another job.
    const cond = await scheduleVerb(contextRoot, { op: 'add', job: 'Kuyruğu kontrol et', name: 'Koşullu', at: '04:00', condition: 'test -s q.json' }, deps(s));
    expect(cond.ok).toBe(true);
  });

  it('a one-off takes one time', async () => {
    const s = sink();
    expect(await scheduleVerb(contextRoot, { op: 'add', job: 'x', at: '08:00,09:00', once: true }, deps(s))).toMatchObject({ ok: false, error: 'invalid_args' });
    expect(await scheduleVerb(contextRoot, { op: 'add', job: 'x', at: '08:00,9:00' }, deps(s))).toMatchObject({ ok: false, error: 'invalid_args' });
  });
});

describe('criterion 2: a waiting routine can be named and re-timed, never stamped', () => {
  it('--name and --at go through on a waiting routine; --job is still refused', async () => {
    const s = sink();
    const r = await scheduleVerb(contextRoot, { op: 'add', job: 'Yeni sipariş varsa özetle', at: '09:00', condition: 'test -s orders.csv' }, deps(s));
    const id = idOf(r);
    const before = getAutomation(contextRoot, id, home)!;
    expect(checkApproval(projectRoot, before, home, 'run').approved).toBe(false);
    const named = await scheduleVerb(contextRoot, { op: 'change', id, name: 'Sipariş özeti' }, deps(s));
    expect(named).toMatchObject({ ok: true, result: { name: 'Sipariş özeti', echoed: false, approval: 'waits' } });
    expect(s.said).toHaveLength(1); // a name alone is no news to him
    const timed = await scheduleVerb(contextRoot, { op: 'change', id, at: '09:00,15:00' }, deps(s));
    expect(timed).toMatchObject({ ok: true, result: { approval: 'waits' } });
    expect(s.said).toHaveLength(2);
    const after = getAutomation(contextRoot, id, home)!;
    expect(after.title).toBe('Sipariş özeti');
    expect(checkApproval(projectRoot, after, home, 'run').approved).toBe(false);
    expect(await scheduleVerb(contextRoot, { op: 'change', id, job: 'Başka bir şey' }, deps(s))).toMatchObject({ ok: false, error: 'changed_elsewhere' });
  });

  it('an approved routine renamed stays approved; a hashed change still re-stamps', async () => {
    const s = sink();
    const id = idOf(await scheduleVerb(contextRoot, { op: 'add', job: 'Özetle', name: 'Özet', at: '09:00' }, deps(s)));
    await scheduleVerb(contextRoot, { op: 'change', id, name: 'Sabah özeti' }, deps(s));
    expect(checkApproval(projectRoot, getAutomation(contextRoot, id, home)!, home, 'run').approved).toBe(true);
    expect((await scheduleVerb(contextRoot, { op: 'change', id, reply: 'mac' }, deps(s))).ok).toBe(true);
    expect(checkApproval(projectRoot, getAutomation(contextRoot, id, home)!, home, 'run').approved).toBe(true);
  });

  it('an empty or over-long --name is refused', async () => {
    const s = sink();
    expect(await scheduleVerb(contextRoot, { op: 'add', job: 'x', at: '09:00', name: '  ' }, deps(s))).toMatchObject({ ok: false, error: 'invalid_args' });
    expect(await scheduleVerb(contextRoot, { op: 'add', job: 'x', at: '09:00', name: 'a'.repeat(61) }, deps(s))).toMatchObject({ ok: false, error: 'invalid_args' });
  });
});

describe('criterion 3: the title is its name, never the job', () => {
  it('a named add titles it by name; without one the old prefix stays (and reads unnamed)', async () => {
    const s = sink();
    const named = getAutomation(contextRoot, idOf(await scheduleVerb(contextRoot, { op: 'add', job: 'Her sabah haberleri özetle ve bana yaz', name: 'Haber özeti', at: '09:00' }, deps(s))), home)!;
    expect(named.title).toBe('Haber özeti');
    expect(unnamedSchedule(named)).toBe(false);
    const bare = getAutomation(contextRoot, idOf(await scheduleVerb(contextRoot, { op: 'add', job: 'Akşam raporu yaz', at: '18:00' }, deps(s))), home)!;
    expect(bare.title).toBe('Akşam raporu yaz');
    expect(unnamedSchedule(bare)).toBe(true);
  });

  it('the prompt, the CLI help and the error no longer ask for his words', () => {
    const cli = readFileSync(join(process.cwd(), 'src/cli/commands/super.ts'), 'utf-8');
    const verb = readFileSync(join(process.cwd(), 'src/server/super-schedule.ts'), 'utf-8');
    expect(cli).not.toMatch(/in the owner's own words/);
    expect(verb).not.toMatch(/--job is the owner's job, what he asked/);
    const prompt = readFileSync(join(process.cwd(), 'src/server/chat-modes.ts'), 'utf-8');
    expect(prompt).not.toMatch(/what he asked, in plain words/);
    expect(prompt).toContain('super schedule add --name');
  });
});

describe('one meaning of copy: folding loses nothing', () => {
  function sched(slug: string, at: string, extra: Record<string, unknown> = {}): void {
    createAutomation(contextRoot, { slug, title: 'Kuyruk', days: 'daily', at, prompt: 'Kuyruğu kontrol et', target: 'super', ...extra } as never);
  }
  it('other days, a condition, another reply or a few-times job are not copies; the add refusal agrees', async () => {
    sched('super-is-0900-aaaaaa', '09:00');
    sched('super-is-1100-bbbbbb', '11:00', { days: ['sat', 'sun'] });
    sched('super-is-1200-cccccc', '12:00', { condition: 'test -f x' });
    sched('super-is-1300-dddddd', '13:00', { reply: 'telegram' });
    expect(scheduleTwins(listAutomations(contextRoot)).size).toBe(0);
    const s = sink();
    const weekend = await scheduleVerb(contextRoot, { op: 'add', job: 'Kuyruğu kontrol et', name: 'Hafta sonu', at: '10:00', days: 'sat,sun', reply: 'telegram' }, deps(s));
    expect(weekend.ok).toBe(true);
    const few = await scheduleVerb(contextRoot, { op: 'add', job: 'Kuyruğu kontrol et', name: 'Üç sabah', at: '07:00', times: '3' }, deps(s));
    expect(few.ok).toBe(true);
  });
});

describe('criterion 4: unnamed schedules and copies are told once', () => {
  function legacy(slug: string, at: string, job = 'Kuyruğu kontrol et'): void {
    const m = createAutomation(contextRoot, { slug, title: job, days: 'daily', at, prompt: job, target: 'super' });
    approveAutomation(projectRoot, m, FIRE, home, 'super-verb');
  }
  function due(slug: string): void {
    const iso = FIRE.toISOString();
    recordRun(contextRoot, slug, { firedAt: iso, startedAt: iso, finishedAt: iso, status: 'ok', durationMs: 0, outputPath: null, error: null, exitCode: null, sessionId: null, costUsd: null, numTurns: null, permissionDenials: 0 }, { advanceWatermark: true });
    writeScheduleItem(contextRoot, { slug, fireIso: iso }, home);
  }

  it('groups copies by job text and names the unnamed', () => {
    legacy('super-is-0245-aaaaaa', '02:45');
    legacy('super-is-0430-bbbbbb', '04:30');
    legacy('super-is-0615-cccccc', '06:15', 'Başka iş');
    const twins = scheduleTwins(listAutomations(contextRoot));
    expect([...twins.entries()]).toEqual([['super-is-0245-aaaaaa', 'super-is-0245-aaaaaa'], ['super-is-0430-bbbbbb', 'super-is-0245-aaaaaa']]);
    const tidy = scheduleTidy(listAutomations(contextRoot))!;
    expect(tidy.lines.join('\n')).toContain('copies of one job: super-is-0245-aaaaaa, super-is-0430-bbbbbb');
    expect(tidy.lines.join('\n')).toContain('no short name');
  });

  it('the Mac door carries it on one turn, never the next; the Telegram door too', async () => {
    legacy('super-is-0245-aaaaaa', '02:45');
    legacy('super-is-0430-bbbbbb', '04:30');
    const s = sink();
    due('super-is-0245-aaaaaa');
    await sweepProject(contextRoot, deps(s));
    due('super-is-0430-bbbbbb');
    await sweepProject(contextRoot, deps(s));
    expect(s.enqueued.map((e) => [e.slug, e.tidy])).toEqual([['super-is-0245-aaaaaa', true], ['super-is-0430-bbbbbb', false]]);
    expect(s.enqueued[0].lines?.join('\n')).toContain('copies of one job: super-is-0245-aaaaaa, super-is-0430-bbbbbb');
    expect(listScheduleItems(scopeOfContextRoot(contextRoot), home)).toHaveLength(0);
  });

  it('on Telegram the turn text holds the lines once', async () => {
    legacy('super-is-0245-aaaaaa', '02:45');
    const s = sink();
    due('super-is-0245-aaaaaa');
    await sweepProject(contextRoot, deps(s, { bound: true }));
    expect(s.injected[0]).toContain('tidy (told once)');
    // Renamed by the Super: tidy now, nothing more to tell.
    expect((await scheduleVerb(contextRoot, { op: 'change', id: 'super-is-0245-aaaaaa', name: 'Kuyruk' }, deps(s))).ok).toBe(true);
    expect(scheduleTidy(listAutomations(contextRoot))).toBeNull();
  });

  it('named after the note, the copies question is never asked again; nor when another unnamed one comes', async () => {
    legacy('super-is-0245-aaaaaa', '02:45');
    legacy('super-is-0430-bbbbbb', '04:30');
    const s = sink();
    due('super-is-0245-aaaaaa');
    await sweepProject(contextRoot, deps(s));
    expect(s.enqueued[0].lines?.join('\n')).toMatch(/no short name[\s\S]*copies of one job/);
    for (const id of ['super-is-0245-aaaaaa', 'super-is-0430-bbbbbb']) expect((await scheduleVerb(contextRoot, { op: 'change', id, name: 'Kuyruk' }, deps(s))).ok).toBe(true);
    legacy('super-is-0900-dddddd', '09:00', 'Yeni iş');
    due('super-is-0430-bbbbbb');
    await sweepProject(contextRoot, deps(s));
    const second = s.enqueued[1].lines?.join('\n') ?? '';
    expect(second).toContain('no short name (the owner sees the job\'s first words): super-is-0900-dddddd.');
    expect(second).not.toContain('copies of one job');
  });

  it('a smaller part of a told set is not news', () => {
    legacy('super-is-0245-aaaaaa', '02:45');
    legacy('super-is-0430-bbbbbb', '04:30');
    expect(scheduleTidy(listAutomations(contextRoot), ['copies:super-is-0245-aaaaaa,super-is-0430-bbbbbb,super-is-0615-cccccc', 'unnamed:super-is-0245-aaaaaa', 'unnamed:super-is-0430-bbbbbb'])).toBeNull();
  });
});

describe('C2: the automations list says what waits and which are copies', () => {
  it('twinGroup on every copy, null on a lone routine; pendingChange only while a change waits', async () => {
    vi.stubEnv('HOME', home);
    try {
      for (const [slug, at] of [['super-is-0245-aaaaaa', '02:45'], ['super-is-0430-bbbbbb', '04:30']] as const) {
        const m = createAutomation(contextRoot, { slug, title: 'Kuyruk', days: 'daily', at, prompt: 'Kuyruğu kontrol et', target: 'super' });
        approveAutomation(projectRoot, m, FIRE, home, 'super-verb');
      }
      const lone = createAutomation(contextRoot, { slug: 'super-is-0900-cccccc', title: 'Özet', days: 'daily', at: '09:00', prompt: 'Özetle', target: 'super' });
      approveAutomation(projectRoot, lone, FIRE, home, 'super-verb');
      // A change waits on one copy: its newer job text is not approved yet.
      const copy = getAutomation(contextRoot, 'super-is-0430-bbbbbb', home)!;
      writeFileSync(copy.path, readFileSync(copy.path, 'utf-8').replace('Kuyruğu kontrol et', 'Kuyruğu kontrol et ve yaz'));
      let body: { automations: Array<{ slug: string; twinGroup: string | null; pendingChange: unknown }> } | null = null;
      const res = { writeHead() {}, setHeader() {}, end(d: string) { body = JSON.parse(d); } } as unknown as ServerResponse;
      await handleAutomationsList({ socket: null } as unknown as IncomingMessage, res, {}, contextRoot);
      const by = Object.fromEntries(body!.automations.map((a) => [a.slug, a]));
      // The copy's job text moved, so it is no longer the same job: only an equal text groups.
      expect(by['super-is-0245-aaaaaa'].twinGroup).toBeNull();
      expect(by['super-is-0900-cccccc'].twinGroup).toBeNull();
      expect(by['super-is-0900-cccccc'].pendingChange).toBeNull();
      expect(by['super-is-0430-bbbbbb'].pendingChange).toMatchObject({ member: 'super-is-0430-bbbbbb' });
      // Back to the same text: grouped again.
      writeFileSync(copy.path, readFileSync(copy.path, 'utf-8').replace('Kuyruğu kontrol et ve yaz', 'Kuyruğu kontrol et'));
      await handleAutomationsList({ socket: null } as unknown as IncomingMessage, res, {}, contextRoot);
      const again = Object.fromEntries(body!.automations.map((a) => [a.slug, a]));
      expect(again['super-is-0245-aaaaaa'].twinGroup).toBe('super-is-0245-aaaaaa');
      expect(again['super-is-0430-bbbbbb'].twinGroup).toBe('super-is-0245-aaaaaa');
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
