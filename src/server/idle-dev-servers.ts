// Close the dev server an OPEN chat left unused, when the Mac is short of memory. Run from the
// orphan sweep's tick on the same process snapshot (orphan-sweep.ts); what belongs to which chat
// is src/lib/idle-dev-servers.ts. Without memory pressure nothing is ever closed.

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { listChats, type ChatEntry } from '../lib/assistant/chat-registry.js';
import { recordClosedServer } from '../lib/closed-servers.js';
import {
  chatAtRest, chatDevServers, devCommand, parseCpuTimes, parseLsofTcp, parseTopMem, serverUse, type ChatDevServer,
} from '../lib/idle-dev-servers.js';
import type { ProcRow, Snapshot } from '../lib/orphan-processes.js';
import { readCapacityFactsFresh, type CapacityFacts } from '../lib/super/capacity.js';
import { parkPressure, type ParkPressure } from './chat-park.js';
import { findChildShells } from './child-shells.js';
import { panelTabPorts } from './panel-browser.js';
import { noteDevServerClosed } from './super-signals.js';
import { webSessionPorts } from './web-session-proxy.js';

/** The chat idle this long, and the server seen unused for as long. */
export const IDLE_SERVER_MS = 10 * 60_000;
/** Below this share of one core a server only keeps itself alive. */
export const IDLE_CPU_SHARE = 0.03;

const execFileAsync = promisify(execFile);
export type RunTool = (cmd: string, args: readonly string[]) => Promise<string>;

/** `lsof` and `ps` exit 1 when a listed pid is gone or has nothing to show: what they printed still counts. */
const runTool: RunTool = async (cmd, args) => {
  try {
    return (await execFileAsync(cmd, [...args], { env: { ...process.env, LC_ALL: 'C' }, timeout: 20_000, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' })).stdout;
  } catch (err) {
    const e = err as { code?: unknown; stdout?: unknown };
    if (e.code === 1 && typeof e.stdout === 'string' && e.stdout.trim()) return e.stdout;
    throw new Error(`${cmd} failed`);
  }
};

export interface ClosingLine {
  signal: NodeJS.Signals;
  what: string;
  ports: number[];
  /** The chat: its tab id and its name. */
  tabId: string;
  chat: string | null;
  memMb: number | null;
  pids: number[];
}

export interface IdleServerDeps {
  run?: RunTool;
  chats?: (ids: readonly string[]) => ChatEntry[];
  facts?: () => Promise<CapacityFacts>;
  /** Ports of pages open in the app right now (the panel's tabs, a card's page). */
  openPages?: () => ReadonlySet<number>;
  /** The stage card of a Super's child goes with its server. */
  onClosed?: (ids: readonly string[]) => void;
  wallNow?: () => number;
}

export interface IdleServerHost {
  home: string;
  kill: (pid: number, sig: NodeJS.Signals) => void;
  /** Written before every signal; false = not written, nothing is signalled. */
  ledger: (line: ClosingLine) => boolean;
  stopped: () => boolean;
}

interface Watch { cpu: number; at: number; quietMs: number; termAt?: number }

const keyOf = (r: ProcRow): string => `${r.pid}:${r.lstart}`;

const chatsOf = (ids: readonly string[]): ChatEntry[] => listChats().filter((e) => ids.includes(e.sessionId) || (!!e.conversationId && ids.includes(e.conversationId)));

export interface IdleServerSweeper {
  /** `now`: the orphan sweep's monotonic clock; `maxGapMs`: the most one tick may add. */
  tick(snapshot: Snapshot, opts: { selfPid: number; now: number; maxGapMs: number; skipPgids: ReadonlySet<number> }): Promise<void>;
  clear(): void;
}

export function createIdleServerSweeper(host: IdleServerHost, deps: IdleServerDeps = {}): IdleServerSweeper {
  const run = deps.run ?? runTool;
  const chats = deps.chats ?? chatsOf;
  const facts = deps.facts ?? (() => readCapacityFactsFresh());
  const openPages = deps.openPages ?? (() => new Set([...panelTabPorts(), ...webSessionPorts()]));
  const onClosed = deps.onClosed ?? ((ids) => { for (const id of ids) noteDevServerClosed(id); });
  const wallNow = deps.wallNow ?? (() => Date.now());
  let watches = new Map<string, Watch>();

  const atRest = (s: ChatDevServer, rows: ReadonlyMap<number, ProcRow>, hard: boolean): boolean => {
    const table = [...rows.values()];
    const shellPid = (b: { id: string; command?: string }): number | null =>
      (s.claudePid === null ? null : findChildShells(s.claudePid, [b], { table: () => table }).closed[0]?.pid ?? null);
    return chatAtRest(chats(s.ids), s, shellPid, { now: wallNow(), idleMs: IDLE_SERVER_MS, hard });
  };

  const tcp = async (servers: readonly ChatDevServer[]) =>
    parseLsofTcp(await run('lsof', ['-nP', '-a', '-p', servers.flatMap((s) => s.members.map((r) => r.pid)).join(','), '-iTCP', '-FpnT']));

  /** Memory pressure only (a full disk is not helped by closing a server). */
  const pressureNow = async (): Promise<ParkPressure> => parkPressure({ ...await facts(), diskFreeGb: null });

  const cwdOf = async (pid: number): Promise<string | null> => {
    try { return /^n(\/.*)$/m.exec(await run('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn']))?.[1] ?? null; } catch { return null; }
  };

  /** The signals, ledger first. True when at least one process took it. */
  function signal(s: ChatDevServer, sig: NodeJS.Signals, ports: number[], memMb: number | null): boolean {
    const chat = chats(s.ids)[0]?.title ?? null;
    if (host.stopped() || !host.ledger({ signal: sig, what: devCommand(s.top.args), ports, tabId: s.ids[0], chat, memMb, pids: s.members.map((r) => r.pid) })) return false;
    let sent = false;
    for (const r of s.members) { try { host.kill(r.pid, sig); sent = true; } catch { /* gone, or its parent took it down */ } }
    return sent;
  }

  return {
    clear() { watches = new Map(); },

    async tick(snapshot, { selfPid, now, maxGapMs, skipPgids }) {
      const servers = chatDevServers(snapshot, selfPid).filter((s) => !s.members.some((r) => skipPgids.has(r.pgid)));
      const known = new Set(servers.map((s) => keyOf(s.top)));
      for (const k of [...watches.keys()]) if (!known.has(k)) watches.delete(k);
      if (!servers.length) return;

      // 1. Who was used since the last look. A tool that failed leaves every watch as it was.
      const pids = servers.flatMap((s) => s.members.map((r) => r.pid));
      const cpu = parseCpuTimes(await run('ps', ['-o', 'pid=,time=', '-p', pids.join(',')]));
      const uses = await tcp(servers);
      const pages = openPages();
      const ripe: ChatDevServer[] = [];
      for (const s of servers) {
        const key = keyOf(s.top);
        const use = serverUse(uses, s.members);
        const total = s.members.reduce((sum, r) => sum + (cpu.get(r.pid) ?? 0), 0);
        const prev = watches.get(key);
        const gap = prev ? now - prev.at : 0;
        const busy = !!prev && gap > 0 && (total - prev.cpu) / (gap / 1000) >= IDLE_CPU_SHARE;
        const quiet = !!use && cpu.has(s.top.pid) && !use.connected && !use.ports.some((p) => pages.has(p)) && !busy && atRest(s, snapshot.rows, true);
        const w: Watch = { cpu: total, at: now, quietMs: quiet && prev ? prev.quietMs + Math.min(gap, maxGapMs) : 0, ...(quiet && prev?.termAt !== undefined ? { termAt: prev.termAt } : {}) };
        watches.set(key, w);
        if (!quiet) continue;
        // Told to stop on an earlier tick, still here and still unused.
        if (w.termAt !== undefined) { signal(s, 'SIGKILL', use!.ports, null); watches.delete(key); continue; }
        if (w.quietMs >= IDLE_SERVER_MS) ripe.push(s);
      }
      if (!ripe.length) return;

      // 2. Only while memory is short, the largest first, and no more than what is missing.
      const pressure = await pressureNow();
      if (pressure.level === 'none') return;
      const mem = parseTopMem(await run('top', ['-l', '1', '-stats', 'pid,mem']));
      const sized = ripe
        .filter((s) => mem.has(s.top.pid))
        .map((s) => ({ s, memMb: Math.round(s.members.reduce((sum, r) => sum + (mem.get(r.pid) ?? 0), 0)) }))
        .sort((a, b) => b.memMb - a.memMb);
      let freedMb = 0;
      for (const { s, memMb } of sized) {
        if (freedMb > 0 && freedMb >= pressure.deficitGb * 1024) break;
        // 3. Looked at again right before the signal: the reads above take seconds on a loaded Mac.
        const cwd = await cwdOf(s.top.pid);
        const use = serverUse(await tcp([s]), s.members);
        const same = new Set((await run('ps', ['-o', 'pid=,lstart=', '-p', s.members.map((r) => r.pid).join(',')])).split('\n').map((l) => l.trim().replace(/^(\d+)\s+/, '$1:')));
        if (!use || use.connected || use.ports.some((p) => openPages().has(p)) || !s.members.every((r) => same.has(keyOf(r)))) continue;
        if (!atRest(s, snapshot.rows, pressure.level === 'hard') || !signal(s, 'SIGTERM', use.ports, memMb)) continue;
        freedMb += memMb;
        const w = watches.get(keyOf(s.top));
        if (w) w.termAt = now;
        const ids = [...new Set([...s.ids, ...chats(s.ids).flatMap((e) => [e.sessionId, e.conversationId]).filter((x): x is string => !!x)])];
        recordClosedServer({ ids, command: devCommand(s.top.args), cwd, ports: use.ports, memMb, at: wallNow() }, host.home);
        onClosed(ids);
      }
    },
  };
}
