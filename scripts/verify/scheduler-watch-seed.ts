/**
 * The fixture of scripts/verify/scheduler-watch.mjs: the 24-26 Dec 2026 stop, replayed in a scratch
 * HOME. launchd is a pretend one (one job per label, as the real one); what it starts is the REAL
 * `dreamcontext automations tick --all`. The Mac's own scheduler is never asked anything.
 *   tsx scheduler-watch-seed.ts <proj> <cli>
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { dispatcherPlistPath, dispatcherWrapperPath, inspectDispatcher, installDispatcher, type ExecRunner } from '../../src/lib/automations/launchd.js';
import { approveAutomation, readDispatcherHeartbeat, recordTickStarted, registerProject } from '../../src/lib/automations/registry.js';
import { checkScheduler, newWatchMemory } from '../../src/lib/automations/scheduler-watch.js';
import { createAutomation } from '../../src/lib/automations/store.js';
import { superRecordPath } from '../../src/lib/super/store.js';
import { writeChannel } from '../../src/lib/threads/channels.js';
import { tellOutage } from '../../src/server/scheduler-watch.js';

const [proj, cli] = process.argv.slice(2) as [string, string];
const home = homedir();
if (!existsSync(join(home, '.local/bin/claude'))) throw new Error('no stand-in claude in the scratch home');
const root = join(proj, '_dream_context');
const HOUR = 3_600_000;
const start = Date.now();
const hh = (h: number) => { const d = new Date(start - h * HOUR); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
registerProject(proj, home);
// Fired 2 h ago (late, still inside its window), and 9 and 14 h ago (gone, and once the day before).
for (const [slug, title, h] of [['morning', 'Sabah raporu', 9], ['night', 'Gece kontrolü', 14], ['noon', 'Sipariş özeti', 2]] as const) {
  approveAutomation(proj, createAutomation(root, { slug, title, days: 'daily', at: hh(h), prompt: 'Say hello.' }), new Date(0), home);
}
// The post speaks the owner's language: Turkish here.
const record = superRecordPath(root, 'main');
if (!existsSync(record)) { mkdirSync(dirname(record), { recursive: true }); writeFileSync(record, JSON.stringify({ ownerLanguage: 'Turkish' })); }
writeChannel('create', { name: 'teams', purpose: 'Members and routines' });

let held: string | null = null;
const runner: ExecRunner = async (file, args) => {
  const yes = { ok: true, stdout: '', stderr: '', code: 0 }; const no = { ...yes, ok: false, code: 1 };
  if (args[0] === '-ilc') return { ...yes, stdout: `${cli}\n/usr/bin:/bin` };
  if (args[0] === 'print') return held ? { ...yes, stdout: `\tpath = ${held}\n` } : no;
  if (args[0] === 'bootout') { held = null; return yes; }
  if (args[0] === 'bootstrap') {
    held = args[2];
    if (ticks) spawnSync(process.execPath, [cli, 'automations', 'tick', '--all'], { env: { ...process.env, PATH: `${home}/.local/bin:${dirname(process.execPath)}:/usr/bin:/bin` }, stdio: 'ignore', timeout: 60_000 });
    return yes;
  }
  return no;
};
let ticks = false;
const o = { home, runner, uid: 501, accountHome: home, sleep: async () => {} };
await installDispatcher({ ...o, force: true });
recordTickStarted(new Date(start - 39 * HOUR), home);
const trial = join(home, 'trial/Library/LaunchAgents/com.dreamcontext.automations.plist');
mkdirSync(dirname(trial), { recursive: true }); writeFileSync(trial, '');
held = trial;
const seen = (await inspectDispatcher(o)).bootstrapped;
ticks = true;
const mem = newWatchMemory();
const look = () => checkScheduler(mem, { ...o, onBack: (x) => tellOutage(x, home), onStuck: () => {} });
const first = await look();
const second = await look();
process.stdout.write(`${JSON.stringify({ seenAsOn: seen, first, second, ours: held === dispatcherPlistPath(home), wrapper: existsSync(dispatcherWrapperPath(home)), beat: Date.parse(readDispatcherHeartbeat(home).lastTickStartedAt ?? '') >= start })}\n`);
process.exit(0);
