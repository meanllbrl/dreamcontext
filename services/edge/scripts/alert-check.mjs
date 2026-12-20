#!/usr/bin/env node
/**
 * The hourly alert check for dc-edge (D11), run as the owner's dreamcontext automation
 * condition: exit 0 = something is wrong (the agent wakes and reads stdout), exit 1 = all quiet
 * (no model turn, no cost), anything else = the check itself failed.
 *
 * Reads GET /v1/admin/stats with the read-only STATS_KEY (from the environment, never printed).
 * Counters are per UTC day, so the check keeps the last counts it saw in a small state file and
 * alerts on what grew since then.
 *
 *   STATS_KEY=... node services/edge/scripts/alert-check.mjs [--state <file>] [--edge <url>]
 */
import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Fixed thresholds (D11). `grew` = alert when the day's counter grew by more than this since the last check. */
export const THRESHOLDS = {
  park_connected: 0,
  cf_auth: 0,
  edge_full: 0,
  edge_closed: 0,
  cf_error: 20,
  hosts_full_apps: 0,
  hosts_full_base: 0,
  liveLeases: 130,
  appHosts: 35,
};

const LINES = {
  park_connected: 'Someone connected to the park tunnel: delete the park tunnel and the * record, then rerun setup-park.',
  cf_auth: 'Cloudflare refused the edge token: check the token in the dreamcontext.app account.',
  edge_full: 'The edge answered edge_full: a record pool is full (see the pool lines below); new starts fall back to quick tunnels.',
  edge_closed: 'The registration breaker answered edge_closed (300 registrations today).',
  cf_error: 'More than 20 Cloudflare API failures in the last hour.',
  hosts_full_apps: 'App pool full (40 App host records): shares open as quick links and Telefonda aç answers "dolu". On a normal day this is the paid trigger (Pro, D11).',
  hosts_full_base: 'Base pool full (150 hands-free records): new hands-free starts fall back to quick tunnels.',
  liveLeases: 'More than 130 live leases: the base pool (150 records) nears full (Pro is the next step).',
  appHosts: 'More than 35 App host records: the App pool (40) nears full.',
};

/**
 * Pure: the alerts for these stats given the previous check's counters (null = first run).
 * A new UTC day starts the comparison from zero.
 */
export function alertsFor(stats, prev) {
  const counters = stats && typeof stats.counters === 'object' && stats.counters ? stats.counters : {};
  const base = prev && prev.day === stats.day ? prev.counters ?? {} : {};
  const out = [];
  for (const code of ['park_connected', 'cf_auth', 'edge_full', 'edge_closed', 'cf_error', 'hosts_full_apps', 'hosts_full_base']) {
    const grew = Math.max(0, (Number(counters[code]) || 0) - (Number(base[code]) || 0));
    if (grew > THRESHOLDS[code]) out.push({ code, n: grew, line: LINES[code] });
  }
  const live = Number(stats.liveLeases) || 0;
  if (live > THRESHOLDS.liveLeases) out.push({ code: 'liveLeases', n: live, line: LINES.liveLeases });
  // Records held per pool (stats.hosts, app-sabit-pwa D11); an older edge sends none.
  const apps = Number(stats?.hosts?.apps) || 0;
  if (apps > THRESHOLDS.appHosts) out.push({ code: 'appHosts', n: apps, line: LINES.appHosts });
  return out;
}

function readState(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
}

function writeState(file, value) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
  renameSync(tmp, file);
}

export async function main(argv = process.argv.slice(2), { env = process.env, fetchImpl = fetch, out = (s) => process.stdout.write(s) } = {}) {
  const arg = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  const edge = (arg('--edge') ?? env.DC_EDGE_URL ?? 'https://edge.dreamcontext.app').replace(/\/+$/, '');
  const stateFile = arg('--state') ?? join(homedir(), '.dreamcontext', 'edge-alert-state.json');
  const key = env.STATS_KEY;
  if (!key) { out('STATS_KEY is not set\n'); return 2; }
  let stats;
  try {
    const res = await fetchImpl(`${edge}/v1/admin/stats`, { headers: { Authorization: `Bearer ${key}` } });
    if (!res.ok) { out(`stats answered ${res.status}\n`); return 2; }
    stats = await res.json();
  } catch {
    out('the edge did not answer\n');
    return 2;
  }
  const alerts = alertsFor(stats, readState(stateFile));
  writeState(stateFile, { day: stats.day, counters: stats.counters ?? {} });
  if (alerts.length === 0) return 1;
  for (const a of alerts) out(`- ${a.line} (${a.code}: ${a.n})\n`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().then((code) => process.exit(code), () => process.exit(2));
}
