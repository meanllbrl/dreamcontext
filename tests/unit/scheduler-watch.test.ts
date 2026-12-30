/**
 * The scheduler watch, against a pretend launchd that keeps one job per label as the real one
 * does. Nothing here reaches `launchctl`. The first case replays 24-26 Dec 2026: a trial install
 * took the label, its folder was deleted, and every routine stopped for 39 hours.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dispatcherPlistPath, inspectDispatcher, installDispatcher, uninstallDispatcher, type ExecRunner } from '../../src/lib/automations/launchd.js';
import { approveAutomation, recordTickStarted, registerProject } from '../../src/lib/automations/registry.js';
import { checkScheduler, missedDuring, newWatchMemory, watchFilePath, type Outage, type WatchMemory } from '../../src/lib/automations/scheduler-watch.js';
import { createAutomation, setAutomationEnabled } from '../../src/lib/automations/store.js';
import { outageText } from '../../src/server/scheduler-watch.js';

let dir: string; let home: string; let bin: string; let project: string;
let held: string | null; let running: boolean; let bootstrapOk: boolean; let calls: string[];
/** The running pass has a timed job inside it. */
let job = false;
let answers: boolean; let answersDisabled: boolean; let disabled: boolean;
let now: Date; let mem: WatchMemory; let back: Outage[]; let stuck: string[];

const runner: ExecRunner = async (file, args) => {
  if (args[0] === '-ilc') return { ok: true, stdout: `${bin}\n/usr/bin`, stderr: '', code: 0 };
  calls.push(args[0]);
  const no = { ok: false, stdout: '', stderr: 'no', code: 1 };
  const yes = { ok: true, stdout: '', stderr: '', code: 0 };
  if (args[0].startsWith('print') && !answers) return { ...no, code: null };
  if (args[0] === 'print-disabled' && !answersDisabled) return { ...no, code: null };
  if (args[0] === 'print-disabled') return { ...yes, stdout: `\t"com.dreamcontext.automations" => ${disabled ? 'disabled' : 'enabled'}\n` };
  if (args[0] === 'print') return held ? { ...yes, stdout: `x = {\n\tpath = ${held}\n${running ? '\tpid = 42\n' : ''}}` } : no;
  if (args[0] === '-P') return job ? yes : no;
  if (args[0] === 'bootout') { const had = held; held = null; return had ? yes : no; }
  if (args[0] === 'bootstrap') { if (!bootstrapOk) return no; held = args[2]; return yes; }
  return no;
};
const base = () => ({ home, runner, uid: 501, sleep: async () => {} });
const look = () => checkScheduler(mem, { ...base(), accountHome: home, platform: 'darwin', now: () => now, onBack: (o) => { back.push(o); }, onStuck: (f) => { stuck.push(f); } });
const pass = (min: number) => { now = new Date(now.getTime() + min * 60_000); };

const platform = process.platform;
beforeEach(async () => {
  Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
  dir = mkdtempSync(join(tmpdir(), 'dc-watch-'));
  home = join(dir, 'home'); project = join(dir, 'proj');
  mkdirSync(home); mkdirSync(join(project, '_dream_context'), { recursive: true });
  bin = join(dir, 'dreamcontext'); writeFileSync(bin, '#!/bin/sh\n'); chmodSync(bin, 0o755);
  held = null; running = false; job = false; answers = true; answersDisabled = true; disabled = false; bootstrapOk = true; calls = []; back = []; stuck = []; mem = newWatchMemory();
  now = new Date(2026, 11, 24, 22, 15);
  await installDispatcher({ ...base(), force: true, accountHome: home });
  recordTickStarted(now, home);
});
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });
  rmSync(dir, { recursive: true, force: true });
});

/** What an install from before this fix did from a trial home. */
const oldTrialTakesIt = () => { held = join(dir, 'trial', 'Library/LaunchAgents/com.dreamcontext.automations.plist'); };

describe('the one registration', () => {
  it('a label another home holds is not "installed", and installing again takes it back', async () => {
    oldTrialTakesIt();
    expect((await inspectDispatcher(base())).bootstrapped).toBe(false);
    const r = await installDispatcher({ ...base(), force: false, accountHome: home });
    // The running CLI here is vitest, so a plain install stops at the mismatch; --force goes on.
    if (!r.bootstrapped) await installDispatcher({ ...base(), force: true, accountHome: home });
    expect(held).toBe(dispatcherPlistPath(home));
    expect((await inspectDispatcher(base())).bootstrapped).toBe(true);
  });

  it('installing again never ends a pass with a timed job inside it', async () => {
    running = true; job = true; calls = [];
    await expect(installDispatcher({ ...base(), force: true, accountHome: home })).rejects.toThrow(/timed job is running/);
    expect(calls).not.toContain('bootout');
    job = false;
    expect((await installDispatcher({ ...base(), force: true, accountHome: home })).bootstrapped).toBe(true);
  });

  it('a trial home cannot take a live scheduler, even with force, and cannot stop it', async () => {
    const trial = join(dir, 'trial'); mkdirSync(trial);
    await expect(installDispatcher({ ...base(), home: trial, force: true, accountHome: home })).rejects.toThrow(/cannot take it over/);
    expect(existsSync(dispatcherPlistPath(trial))).toBe(false);
    expect((await uninstallDispatcher({ ...base(), home: trial })).bootedOut).toBe(false);
    expect(held).toBe(dispatcherPlistPath(home));
  });
});

describe('the watch', () => {
  it('a launchctl that does not answer proves nothing: no repair, no trial install, no trial stop', async () => {
    answers = false; const n = calls.filter((c) => c.startsWith('boot')).length;
    for (let i = 0; i < 9; i++) { pass(1); expect(await look()).toBe('suspect'); }
    const trial = join(dir, 'trial'); mkdirSync(trial);
    await expect(installDispatcher({ ...base(), home: trial, force: true, accountHome: home })).rejects.toThrow(/did not answer/);
    await uninstallDispatcher({ ...base(), home: trial });
    expect(calls.filter((c) => c.startsWith('boot'))).toHaveLength(n);
    expect(back).toHaveLength(0);
  });

  it('a scheduler switched off in macOS stays off, a repair in progress included', async () => {
    disabled = true; held = null;
    pass(1); expect(await look()).toBe('suspect');
    pass(1); expect(await look()).toBe('off');
    answersDisabled = false;
    for (let i = 0; i < 9; i++) { pass(1); expect(await look()).toBe('suspect'); }
    answersDisabled = true;
    pass(1); expect(await look()).toBe('off');
    expect(held).toBeNull();
    disabled = false;
    pass(1); await look(); pass(1); expect(await look()).toBe('repaired');
    disabled = true; held = null; pass(1); await look();
    pass(6); expect(await look()).toBe('off');
    expect(existsSync(watchFilePath(home))).toBe(false);
    expect(stuck).toHaveLength(0);
  });

  it('a takeover is put back at the first look and told once the next pass starts', async () => {
    const root = join(project, '_dream_context');
    const m = createAutomation(root, { slug: 'sabah', title: 'Sabah raporu', days: 'daily', at: '08:30', prompt: 'x' });
    registerProject(project, home); approveAutomation(project, m, new Date(0), home);
    oldTrialTakesIt(); pass(1);
    expect(await look()).toBe('repaired');
    expect(held).toBe(dispatcherPlistPath(home));
    pass(1); expect(await look()).toBe('waiting');
    recordTickStarted(now, home); pass(1);
    expect(await look()).toBe('back');
    expect(back).toHaveLength(1);
    expect(existsSync(watchFilePath(home))).toBe(false);
    pass(1); expect(await look()).toBe('ok');
  });

  it('no pass started: five awake looks in a row, then a repair', async () => {
    pass(6);
    for (let i = 0; i < 4; i++) { expect(await look()).toBe('suspect'); pass(1); }
    expect(await look()).toBe('repaired');
  });

  it('a long pass, a sleeping Mac and a scheduler turned off are left alone', async () => {
    const before = calls.filter((c) => c === 'bootout').length;
    running = true;
    for (let i = 0; i < 90; i++) { pass(1); expect(await look()).toBe('ok'); }
    running = false;
    for (let i = 0; i < 12; i++) { pass(60); expect(await look()).toBe('suspect'); }
    await uninstallDispatcher(base()); held = null;
    for (let i = 0; i < 9; i++) { pass(1); expect(await look()).toBe('off'); }
    expect(calls.filter((c) => c === 'bootout').length).toBe(before + 1); // the turn-off itself
  });

  it('a trial app on a copied home, its own plist included, never touches the label', async () => {
    const real = join(dir, 'real'); mkdirSync(real);
    held = dispatcherPlistPath(real); const n = calls.length;
    for (let i = 0; i < 9; i++) {
      pass(1);
      expect(await checkScheduler(mem, { ...base(), accountHome: real, platform: 'darwin', now: () => now, onBack: () => {}, onStuck: () => {} })).toBe('off');
    }
    expect(calls.length).toBe(n);
  });

  it('an update that takes the label out for a moment is no outage', async () => {
    const h = held; held = null; pass(1);
    expect(await look()).toBe('suspect');
    held = h; pass(1); expect(await look()).toBe('ok');
  });

  it('two repairs that do not help are told once', async () => {
    oldTrialTakesIt(); bootstrapOk = false;
    for (let i = 0; i < 180; i++) { pass(1); await look(); }
    expect(stuck).toHaveLength(1);
    bootstrapOk = true;
    for (let i = 0; i < 61; i++) { pass(1); await look(); }
    expect(held).toBe(dispatcherPlistPath(home));
    recordTickStarted(now, home); await look();
    expect(back).toHaveLength(1);
    expect(back[0].from).toBe(new Date(2026, 11, 24, 22, 15).toISOString());
  });
});

describe('what the stop cost', () => {
  it('counts what never ran apart from what runs late; off and unapproved routines owe nothing', () => {
    const root = join(project, '_dream_context');
    registerProject(project, home);
    const real = Date.now();
    const at = (h: number) => new Date(real + h * 3_600_000);
    const hh = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    const add = (slug: string, when: Date, ok = true) => {
      const m = createAutomation(root, { slug, title: slug, days: 'daily', at: hh(when), prompt: 'x' });
      if (ok) approveAutomation(project, m, new Date(0), home);
      return m;
    };
    add('erken', at(10)); add('yeni', at(39)); add('onaysiz', at(10), false); add('kapali', at(10));
    setAutomationEnabled(root, 'kapali', false);
    const got = missedDuring(new Date(real), at(40), home).map((m) => [m.slug, m.lost, m.late]).sort();
    expect(got).toEqual([['erken', 2, false], ['yeni', 1, true]]);
  });

  it('names every routine, and counts per project past a post\'s length', () => {
    const o = (n: number): Outage => ({
      from: '2026-12-24T19:15:00.000Z', to: '2026-12-26T10:36:00.000Z',
      missed: Array.from({ length: n }, (_, i) => ({ projectRoot: '/p', slug: `r${i}`, title: `Rutin ${i}`, lost: 2, late: i === 0 })),
    });
    expect(outageText(o(2), 'tr', () => 'proje').body).toContain('- proje · Rutin 1: 2 kez');
    const long = outageText(o(300), 'tr', () => 'proje').body;
    expect(long.length).toBeLessThan(2000);
    expect(long).toContain('- proje: **300** rutin');
    expect(outageText(o(0), 'en', () => 'p').body).toContain('Nothing was missed.');
  });
});
