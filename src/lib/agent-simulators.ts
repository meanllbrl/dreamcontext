// iOS Simulators an agent booted, shut down once that agent is gone.
//
// THE LEAK (2026-12-15): an agent ran `xcrun simctl boot "iPhone 17"`, finished, and the
// simulator stayed booted for 6+ hours (~185 processes, ~7.5 GB) on a 16 GB Mac. A booted
// simulator is not a child of the agent (CoreSimulatorService runs it), so the process-group
// sweep never sees it.
//
// So ownership is RECORDED when the boot happens: the PreToolUse hook notes every `simctl boot`
// (and `simctl bootstatus … -b`) a chat tab's agent runs (noteSimulatorBoot). The sweeper pins
// the record to the device whose `lastBootedAt` falls right after it, and shuts that device down
// once the agent is gone (the same owner rule as a leftover dev server) and the grace ran out.
// A simulator nobody recorded (the owner's own, opened from Simulator.app or a terminal) is
// never touched; a record that does not match exactly one boot is dropped, never guessed.

import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, mkdirSync, promises as fsp, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { TabLiveness } from './orphan-processes.js';

/** The boot must show up this long after the command at most (a cold boot takes ~1 min). */
export const SIM_BOOT_WINDOW_MS = 10 * 60_000;
/** Clock slack before the command (the hook runs just before the boot itself). */
const EARLY_SLACK_MS = 15_000;
export const SIM_GRACE_MS = 30 * 60_000;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RECORD_NAME_RE = /^\d{10,16}-[0-9a-f]{8}\.json$/;

export function simulatorRecordDir(home: string = homedir()): string {
  return join(home, '.dreamcontext', 'agent-simulators');
}

// ─── Hook side ───────────────────────────────────────────────────────────────

const TARGET = String.raw`("[^"\n]{1,80}"|'[^'\n]{1,80}'|[^\s;&|'"()]+)`;
const BOOT_RE = new RegExp(String.raw`\bsimctl\s+boot\s+${TARGET}`, 'g');
const BOOTSTATUS_RE = new RegExp(String.raw`\bsimctl\s+bootstatus\s+${TARGET}([^;&|\n]*)`, 'g');

const unquote = (s: string): string => s.replace(/^(['"])(.*)\1$/, '$2').trim();

/** The devices (udid or name) a shell command boots: `simctl boot <d>`, `simctl bootstatus <d> -b`. */
export function simBootTargets(command: string): string[] {
  if (!command.includes('simctl')) return [];
  const out: string[] = [];
  for (const m of command.matchAll(BOOT_RE)) out.push(unquote(m[1]));
  for (const m of command.matchAll(BOOTSTATUS_RE)) if (/(?:^|\s)-b(?=\s|$)/.test(m[2])) out.push(unquote(m[1]));
  return [...new Set(out.filter((t) => t && !t.startsWith('-') && t !== 'booted'))];
}

export interface SimRecord {
  target: string;
  tabId: string;
  sessionId: string | null;
  /** Epoch ms of the boot command. */
  at: number;
  /** Pinned by the sweeper once the boot is seen. */
  udid?: string;
  bootedAt?: number;
}

/**
 * PreToolUse side: note the simulators this command boots, for the chat tab that runs it. Only
 * a dreamcontext chat tab's agent (DREAMCONTEXT_TAB_SESSION) is recorded: anything else is the
 * owner's and is never swept. `claude` = the caller is Claude Code: only then is a session id
 * recorded, because only a Claude session id is one the sweep's liveness can see (a Codex
 * thread id would read as "another conversation" and shut down a live agent's simulator); an
 * unknown session keeps while the tab lives. Never throws.
 */
export function noteSimulatorBoot(
  command: string,
  env: NodeJS.ProcessEnv,
  sessionId: string | null,
  claude: boolean,
  home: string = homedir(),
  now: number = Date.now(),
): number {
  try {
    const targets = simBootTargets(command);
    if (targets.length === 0) return 0;
    const tabId = (env.DREAMCONTEXT_TAB_SESSION ?? '').trim();
    if (!UUID_RE.test(tabId)) return 0;
    const sid = !claude ? null
      : sessionId && UUID_RE.test(sessionId) ? sessionId
        : UUID_RE.test(env.CLAUDE_CODE_SESSION_ID ?? '') ? env.CLAUDE_CODE_SESSION_ID! : null;
    const dir = simulatorRecordDir(home);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    for (const target of targets) {
      const rec: SimRecord = { target, tabId, sessionId: sid, at: now };
      writeFileSync(join(dir, `${now}-${randomBytes(4).toString('hex')}.json`), JSON.stringify(rec), { mode: 0o600, flag: 'wx' });
    }
    return targets.length;
  } catch {
    return 0;
  }
}

// ─── Sweeper side ────────────────────────────────────────────────────────────

export interface BootedSim {
  udid: string;
  name: string;
  /** Epoch ms of `lastBootedAt`. */
  bootedAt: number;
}

/** `xcrun simctl list devices booted -j` → booted devices; null when it does not parse. */
export function parseBootedSims(out: string): BootedSim[] | null {
  let j: unknown;
  try { j = JSON.parse(out); } catch { return null; }
  const devices = (j as { devices?: unknown } | null)?.devices;
  if (!devices || typeof devices !== 'object') return null;
  const sims: BootedSim[] = [];
  for (const list of Object.values(devices as Record<string, unknown>)) {
    if (!Array.isArray(list)) continue;
    for (const d of list as Array<Record<string, unknown>>) {
      if (d?.state !== 'Booted' || typeof d.udid !== 'string' || !UUID_RE.test(d.udid)) continue;
      const bootedAt = typeof d.lastBootedAt === 'string' ? Date.parse(d.lastBootedAt) : Number.NaN;
      sims.push({ udid: d.udid, name: typeof d.name === 'string' ? d.name : '', bootedAt });
    }
  }
  return sims;
}

function xcrun(args: string[], timeout: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('xcrun', args, { encoding: 'utf8', timeout, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
      if (err) reject(new Error('xcrun failed')); else resolve(String(stdout));
    });
  });
}

async function listBootedNow(): Promise<BootedSim[] | null> {
  try { return parseBootedSims(await xcrun(['simctl', 'list', 'devices', 'booted', '-j'], 15_000)); } catch { return null; }
}
async function shutdownNow(udid: string): Promise<void> { await xcrun(['simctl', 'shutdown', udid], 60_000); }

/**
 * Shut down the simulators `command` booted itself since `since` (`builder heavy`, when the step
 * that used them ends, killed or not). One that was already open is left alone: it is someone
 * else's. Returns the names it shut down; never throws.
 */
export async function shutdownBootedBy(command: string, since: number, deps: Pick<SimulatorSweepDeps, 'listBooted' | 'shutdown'> = {}): Promise<string[]> {
  const targets = simBootTargets(command);
  if (targets.length === 0) return [];
  const names: string[] = [];
  try {
    for (const d of await (deps.listBooted ?? listBootedNow)() ?? []) {
      // `lastBootedAt` has whole seconds: a boot in the step's first second reads up to 1 s early.
      if (!(d.bootedAt >= since - 1000) || !targets.some((t) => t === d.name || t.toLowerCase() === d.udid.toLowerCase())) continue;
      try { await (deps.shutdown ?? shutdownNow)(d.udid); names.push(d.name || d.udid); } catch { /* the sweep's record still stands */ }
    }
  } catch { /* the sweep's record still stands */ }
  return names;
}

export interface SimulatorSweepDeps {
  home?: string;
  /** Booted devices, or null when they cannot be read (the tick then changes nothing). */
  listBooted?: () => Promise<BootedSim[] | null>;
  shutdown?: (udid: string) => Promise<void>;
  /** Wall clock (epoch ms): records and `lastBootedAt` are wall times. */
  wallNow?: () => number;
}

export interface SimulatorSweeper {
  /** One pass. `observedMs` = awake time since the last successful sweep tick (0 = grace restarts). */
  tick(liveness: TabLiveness, observedMs: number): Promise<void>;
  /** Forget every grace count (the sweep saw a gap). */
  clear(): void;
}

interface Loaded { file: string; rec: SimRecord }

function validRecord(v: unknown): v is SimRecord {
  const r = v as SimRecord | null;
  return !!r && typeof r.target === 'string' && r.target.length > 0 && r.target.length <= 80
    && typeof r.tabId === 'string' && UUID_RE.test(r.tabId)
    && (r.sessionId === null || (typeof r.sessionId === 'string' && UUID_RE.test(r.sessionId)))
    && typeof r.at === 'number' && Number.isFinite(r.at)
    && (r.udid === undefined || (typeof r.udid === 'string' && UUID_RE.test(r.udid)))
    && (r.bootedAt === undefined || (typeof r.bootedAt === 'number' && Number.isFinite(r.bootedAt)));
}

export function createSimulatorSweeper(deps: SimulatorSweepDeps = {}): SimulatorSweeper {
  const home = deps.home ?? homedir();
  const dir = simulatorRecordDir(home);
  const listBooted = deps.listBooted ?? listBootedNow;
  const shutdown = deps.shutdown ?? shutdownNow;
  const wallNow = deps.wallNow ?? Date.now;
  /** udid → awake ms its owners have been gone. */
  let grace = new Map<string, number>();

  async function load(): Promise<Loaded[]> {
    let names: string[];
    try { names = await fsp.readdir(dir); } catch { return []; }
    const out: Loaded[] = [];
    for (const name of names) {
      if (!RECORD_NAME_RE.test(name)) continue;
      const file = join(dir, name);
      try {
        const st = await fsp.lstat(file);
        if (!st.isFile()) continue; // never follow a link
        const rec = JSON.parse(await fsp.readFile(file, 'utf8')) as unknown;
        if (validRecord(rec)) out.push({ file, rec }); else await drop(file);
      } catch { /* unreadable now: next tick */ }
    }
    return out;
  }

  async function drop(file: string): Promise<void> {
    try { await fsp.unlink(file); } catch { /* already gone */ }
  }

  function ledger(sim: BootedSim, owners: SimRecord[]): boolean {
    const line = {
      at: new Date(wallNow()).toISOString(),
      action: 'simulator-shutdown',
      udid: sim.udid,
      name: sim.name.replace(/[^A-Za-z0-9 ._()-]/g, '').slice(0, 60),
      owners: owners.map((o) => ({ tabId: o.tabId, sessionId: o.sessionId })),
    };
    try {
      mkdirSync(join(home, '.dreamcontext'), { recursive: true, mode: 0o700 });
      appendFileSync(join(home, '.dreamcontext', 'orphan-sweep.log'), JSON.stringify(line) + '\n', { mode: 0o600 });
      return true;
    } catch {
      return false;
    }
  }

  return {
    clear() { grace = new Map(); },
    async tick(liveness, observedMs) {
      const records = await load();
      if (records.length === 0) { grace = new Map(); return; }
      const booted = await listBooted();
      if (!booted) return; // fail closed: nothing advances, nothing is dropped
      const now = wallNow();

      // Pin each record to the ONE boot that followed it; drop what never booted or was rebooted.
      const byUdid = new Map<string, { sim: BootedSim; recs: Loaded[] }>();
      for (const l of records) {
        const { rec } = l;
        if (!rec.udid) {
          const hits = booted.filter((d) => (d.udid.toLowerCase() === rec.target.toLowerCase() || d.name === rec.target)
            && Number.isFinite(d.bootedAt) && d.bootedAt >= rec.at - EARLY_SLACK_MS && d.bootedAt <= rec.at + SIM_BOOT_WINDOW_MS);
          if (hits.length === 1) {
            rec.udid = hits[0].udid;
            rec.bootedAt = hits[0].bootedAt;
            try { await fsp.writeFile(l.file, JSON.stringify(rec), { mode: 0o600 }); } catch { continue; }
          } else {
            if (now > rec.at + SIM_BOOT_WINDOW_MS || now < rec.at - SIM_BOOT_WINDOW_MS) await drop(l.file);
            continue;
          }
        }
        const sim = booted.find((d) => d.udid === rec.udid);
        if (!sim || sim.bootedAt !== rec.bootedAt) { await drop(l.file); continue; } // shut down, or booted again by someone
        const entry = byUdid.get(sim.udid);
        if (entry) entry.recs.push(l); else byUdid.set(sim.udid, { sim, recs: [l] });
      }

      const next = new Map<string, number>();
      for (const [udid, { sim, recs }] of byUdid) {
        // Every agent that booted this very boot must be gone.
        if (!recs.every(({ rec }) => liveness.ownerGone(rec.tabId, rec.sessionId, rec.at))) continue;
        const gone = (grace.get(udid) ?? 0) + observedMs;
        if (gone < SIM_GRACE_MS) { next.set(udid, gone); continue; }
        if (!ledger(sim, recs.map((r) => r.rec))) { next.set(udid, gone); continue; }
        try { await shutdown(udid); } catch { /* a refused shutdown is not retried every tick */ }
        for (const r of recs) await drop(r.file);
      }
      grace = next;
    },
  };
}
