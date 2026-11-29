#!/usr/bin/env node
// W0 measurement (plan D8): can a sleeping Mac wake on a schedule, run node,
// reach the network, and go back to sleep cheaply enough to wait for a phone?
//
// No product code. Run:   sudo node scripts/spikes/sleep-wake/sleep-wake.mjs
// Report:                 node scripts/spikes/sleep-wake/sleep-wake.mjs --report
//
// It arms `pmset relative wake <every>` (root only), then ticks every 5 s.
// A gap between ticks means the Mac slept; the tick after the gap is a wake,
// logged with time, power source, lid state, network reach and battery. The
// seconds the Mac stayed awake are written when the next sleep is seen. After
// each wake it arms the next one, so a closed lid keeps waking every <every> s.

import { execFile } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { promisify } from 'node:util';

const run = promisify(execFile);
const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};

const LOG = opt('--log', '/tmp/dreamcontext-sleep-wake.jsonl');
const EVERY = Number(opt('--every', '600'));
const TICK_MS = 5_000;
const GAP_MS = 30_000; // a tick this late means the Mac was asleep

if (!Number.isInteger(EVERY) || EVERY < 60 || EVERY > 3600) {
  console.error('--every must be a whole number of seconds between 60 and 3600');
  process.exit(2);
}

async function sh(cmd, argv) {
  try {
    const { stdout } = await run(cmd, argv, { timeout: 8_000 });
    return stdout;
  } catch (e) {
    return `ERR ${e.code ?? ''} ${String(e.stderr ?? e.message).trim()}`;
  }
}

async function power() {
  const out = await sh('/usr/bin/pmset', ['-g', 'batt']);
  const source = /'AC Power'/.test(out) ? 'charger' : /'Battery Power'/.test(out) ? 'battery' : 'unknown';
  const m = out.match(/(\d+)%/);
  return { source, battery: m ? Number(m[1]) : null };
}

async function lid() {
  const out = await sh('/usr/sbin/ioreg', ['-r', '-k', 'AppleClamshellState', '-d', '4']);
  const m = out.match(/"AppleClamshellState" = (Yes|No)/);
  return m ? (m[1] === 'Yes' ? 'closed' : 'open') : 'unknown';
}

async function network() {
  const t0 = Date.now();
  try {
    const r = await fetch('https://1.1.1.1/cdn-cgi/trace', { signal: AbortSignal.timeout(8_000) });
    return { ok: r.ok, ms: Date.now() - t0 };
  } catch (e) {
    return { ok: false, ms: Date.now() - t0, error: String(e.cause?.code ?? e.name) };
  }
}

async function lastWakeReason() {
  const out = await sh('/usr/bin/pmset', ['-g', 'log']);
  const lines = out.split('\n').filter((l) => /\s(Wake|DarkWake)\s/.test(l));
  return lines.length ? lines[lines.length - 1].replace(/\s+/g, ' ').trim().slice(0, 240) : null;
}

async function blockers() {
  const out = await sh('/usr/bin/pmset', ['-g', 'assertions']);
  const on = (k) => new RegExp(`\\b${k}\\s+1\\b`).test(out);
  return { preventSystemSleep: on('PreventSystemSleep'), preventUserIdleSystemSleep: on('PreventUserIdleSystemSleep') };
}

async function arm() {
  const out = await sh('/usr/bin/pmset', ['relative', 'wake', String(EVERY)]);
  return out.startsWith('ERR') ? out : 'armed';
}

function write(entry) {
  const line = JSON.stringify({ at: new Date().toISOString(), ...entry });
  appendFileSync(LOG, line + '\n');
  console.log(line);
}

async function measure() {
  if (process.getuid && process.getuid() !== 0) {
    console.error('pmset relative wake needs root. Run: sudo node scripts/spikes/sleep-wake/sleep-wake.mjs');
    process.exit(2);
  }
  write({ kind: 'start', every: EVERY, ...(await power()), lid: await lid(), blockers: await blockers(), arm: await arm() });
  console.log(`Logging to ${LOG}. Close the lid now; open it after 30 min. Ctrl+C ends.`);

  let last = Date.now();
  let awakeSince = Date.now();
  let busy = false;
  setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      const now = Date.now();
      if (now - last > GAP_MS) {
        // The Mac slept between `last` and `now`.
        write({ kind: 'slept', awakeSeconds: Math.round((last - awakeSince) / 1000), asleepSeconds: Math.round((now - last) / 1000) });
        awakeSince = now;
        const [p, l, n, reason] = await Promise.all([power(), lid(), network(), lastWakeReason()]);
        write({ kind: 'wake', ...p, lid: l, nodeRan: true, network: n, reason, arm: await arm() });
      }
      last = Date.now();
    } finally {
      busy = false;
    }
  }, TICK_MS);

  process.on('SIGINT', async () => {
    write({ kind: 'stop', awakeSeconds: Math.round((Date.now() - awakeSince) / 1000), ...(await power()), lid: await lid() });
    process.exit(0);
  });
}

function report() {
  if (!existsSync(LOG)) {
    console.error(`No log at ${LOG}. Run the measurement first.`);
    process.exit(2);
  }
  const rows = readFileSync(LOG, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const wakes = rows.filter((r) => r.kind === 'wake');
  const slept = rows.filter((r) => r.kind === 'slept');
  const byPower = (src) => wakes.filter((w) => w.source === src && w.lid === 'closed');
  const summary = (src) => {
    const w = byPower(src);
    const net = w.filter((x) => x.network?.ok).length;
    return { wakesWithLidClosed: w.length, networkReached: net };
  };
  // Seconds awake per wake: the `slept` row after a wake carries how long it stayed up.
  const awake = [];
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].kind !== 'wake') continue;
    const next = rows.slice(i + 1).find((r) => r.kind === 'slept' || r.kind === 'stop');
    if (next) awake.push(next.awakeSeconds);
  }
  // Battery drain per hour across the stretch spent on battery.
  const onBattery = rows.filter((r) => r.source === 'battery' && typeof r.battery === 'number');
  let drainPerHour = null;
  if (onBattery.length >= 2) {
    const a = onBattery[0];
    const b = onBattery[onBattery.length - 1];
    const hours = (Date.parse(b.at) - Date.parse(a.at)) / 3_600_000;
    if (hours > 0.2) drainPerHour = Math.round(((a.battery - b.battery) / hours) * 100) / 100;
  }
  const charger = summary('charger');
  const battery = summary('battery');
  const works = (s) => s.wakesWithLidClosed > 0 && s.networkReached > 0;
  let outcome;
  if (works(battery) && drainPerHour !== null && drainPerHour <= 1) outcome = 'ON BY DEFAULT (works on battery at <= 1 % per hour)';
  else if (works(charger)) outcome = 'ON ONLY WHILE CHARGING';
  else outcome = 'OFF: the phone opens hands-free only while the Mac is awake';
  const out = {
    log: LOG,
    sleeps: slept.length,
    charger,
    battery,
    secondsAwakePerWake: awake,
    batteryDrainPercentPerHour: drainPerHour,
    outcome,
  };
  console.log(JSON.stringify(out, null, 2));
}

if (args.includes('--report')) report();
else await measure();
