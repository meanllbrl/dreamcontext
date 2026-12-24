// Which development servers did a LIVE chat's agent start, and is anyone using them?
//
// The orphan sweep (orphan-processes.ts) reaps what a chat that is GONE left behind. A chat that
// is open but waits for its next message kept its `next dev` for hours (field 2026-12-24: four of
// them held ~12 GB on a 16 GB Mac, two at 0 % CPU). This is the read side for those; the sweeper
// that times and closes them is src/server/idle-dev-servers.ts, run from the orphan sweep's tick.
//
// Pure. Every doubt keeps the server.

import { basename } from 'node:path';
import type { ChatEntry } from './assistant/chat-registry.js';
import { isOwnerClaude, type EnvMarkers, type ProcRow, type Snapshot } from './orphan-processes.js';

// ─── What a process is ───────────────────────────────────────────────────────

/** Program → the first arguments that make it a dev server; `null` = any but the listed ones. */
const DEV_PROGRAMS: Record<string, { only?: readonly string[]; not?: readonly string[] }> = {
  next: { only: ['dev'] },
  vite: { not: ['build', 'optimize', 'preview'] },
  'vite.js': { not: ['build', 'optimize', 'preview'] },
  webpack: { only: ['serve', 'server'] },
  'webpack-dev-server': {},
  astro: { only: ['dev'] },
  nuxt: { only: ['dev'] },
  nuxi: { only: ['dev'] },
  remix: { only: ['dev', 'vite:dev'] },
  'react-router': { only: ['dev'] },
  'react-scripts': { only: ['start'] },
  ng: { only: ['serve'] },
  gatsby: { only: ['develop'] },
  expo: { only: ['start'] },
  storybook: { only: ['dev'] },
  'start-storybook': {},
};

const tokensOf = (args: string): string[] => args.trim().split(/\s+/);

/** Where the program's own name sits in `args`: argv0, or the script node/bun runs. -1 = none. */
function programAt(tokens: readonly string[]): number {
  if (!/^(?:node|bun)$/.test(basename(tokens[0] ?? ''))) return 0;
  return tokens.findIndex((t, i) => i > 0 && !t.startsWith('-'));
}

/** Is this row a development server (`next dev`, `vite`, …)? `next dev` retitles its worker `next-server (v…)`. */
export function isDevServer(row: Pick<ProcRow, 'args'>): boolean {
  const tokens = tokensOf(row.args);
  if (tokens[0] === 'next-server') return true;
  const at = programAt(tokens);
  if (at < 0) return false;
  const rule = Object.prototype.hasOwnProperty.call(DEV_PROGRAMS, basename(tokens[at])) ? DEV_PROGRAMS[basename(tokens[at])] : null;
  if (!rule) return false;
  const verb = tokens[at + 1] ?? '';
  if (rule.only) return rule.only.includes(verb);
  return !(rule.not ?? []).includes(verb) && !tokens.includes('--help') && !tokens.includes('--version');
}

/** The command as its author would type it: `node /a/node_modules/.bin/next dev -p 3071` → `next dev -p 3071`. */
export function devCommand(args: string): string {
  const tokens = tokensOf(args);
  const at = Math.max(0, programAt(tokens));
  return [basename(tokens[at]).replace(/\.js$/, ''), ...tokens.slice(at + 1)].join(' ').replace(/[\x00-\x1f\x7f`]/g, '').slice(0, 200);
}

const SHELL_RE = /^-?(?:sh|bash|zsh|fish|dash|ksh)$/;
const RUNNER_RE = /^(?:npm|npx|pnpm|pnpx|yarn|bunx)$/;
const FILTER_RE = /^(?:tee|tail|head|grep|cat|sed|awk)$/;

const program = (row: Pick<ProcRow, 'args'>): string => {
  const tokens = tokensOf(row.args);
  return basename(tokens[Math.max(0, programAt(tokens))] ?? '');
};
const isShell = (r: ProcRow): boolean => SHELL_RE.test(basename(tokensOf(r.args)[0] ?? ''));
/** `tail -f`: somebody waits for what it prints. */
const isFollow = (r: ProcRow): boolean => /\s(?:-\w*[fF]\w*|--follow\S*)(?=\s|$)/.test(r.args) && program(r) === 'tail';
const isRunner = (r: ProcRow): boolean => RUNNER_RE.test(program(r).replace(/(?:-cli)?\.c?js$/, '')) || RUNNER_RE.test(tokensOf(r.args)[0] ?? '');

const HEAVY_RE = /\bdreamcontext\S*\s+builder\s+(?:heavy|test)(?=\s|$)/;
/** A `builder heavy` / `builder test` process (running, waiting in line, or its `--wait`). A shell whose text names one is not. */
export function isHeavyStep(row: ProcRow): boolean {
  return !isShell(row) && HEAVY_RE.test(row.args);
}

// ─── Whose it is ─────────────────────────────────────────────────────────────

/** One dev server a live chat's agent started, as one snapshot shows it. */
export interface ChatDevServer {
  /** The topmost server process: its identity across ticks is `pid:lstart`. */
  top: ProcRow;
  /** `top` and everything under it, parents first: what is closed. */
  members: ProcRow[];
  /** The shells and package runners above it, up to (not including) the chat's claude. */
  chain: ProcRow[];
  /** The chat: its tab id first, then every session id seen for it. */
  ids: string[];
  /** The claude it runs under; null when the shell that started it is gone. */
  claudePid: number | null;
  /** How many shells right under that claude hold a dev server and nothing else. */
  serverShells: number;
  /** Its command holds something else too: a second server, or a process that left the shell but
   *  not its group. Stopping the command (`stop_task`) ends the whole group. */
  sharedCommand: boolean;
}

function childrenOf(rows: ReadonlyMap<number, ProcRow>): Map<number, ProcRow[]> {
  const kids = new Map<number, ProcRow[]>();
  for (const r of rows.values()) { const l = kids.get(r.ppid); if (l) l.push(r); else kids.set(r.ppid, [r]); }
  return kids;
}

function under(kids: ReadonlyMap<number, ProcRow[]>, root: ProcRow): ProcRow[] {
  const out = [root];
  const seen = new Set([root.pid]);
  for (let i = 0; i < out.length; i++) {
    for (const k of kids.get(out[i].pid) ?? []) if (!seen.has(k.pid)) { seen.add(k.pid); out.push(k); }
  }
  return out;
}

/**
 * The dev servers a shell holds, or null when anything else runs in it too: a job, a wait, a
 * followed log, a package runner with no dev server under it (`npm install`). Read from the
 * process tree, never from the command's text, which names a server and a test alike.
 */
function serversOnly(kids: ReadonlyMap<number, ProcRow[]>, root: ProcRow, seen: Set<number> = new Set()): number | null {
  if (isDevServer(root)) return 1;
  if (seen.has(root.pid)) return null;
  seen.add(root.pid);
  const runner = isRunner(root);
  if (!runner && !isShell(root) && (!FILTER_RE.test(program(root)) || isFollow(root))) return null;
  let n = 0;
  for (const k of kids.get(root.pid) ?? []) {
    const under = serversOnly(kids, k, seen);
    if (under === null) return null;
    n += under;
  }
  return runner && n === 0 ? null : n;
}

/** The one chat these markers name, or null (none, several, or another app server's chat). */
function chatOf(markers: readonly EnvMarkers[], selfPid: number, needSession: boolean): string[] | null {
  const readable = markers.filter((m) => m.readable);
  const tabs = new Set(readable.flatMap((m) => m.tabIds));
  const servers = new Set(readable.flatMap((m) => m.serverPids));
  const sessions = new Set(readable.flatMap((m) => m.sessionIds));
  if (tabs.size !== 1 || servers.size !== 1 || !servers.has(selfPid)) return null;
  if (needSession && sessions.size === 0) return null;
  return [...new Set([...tabs, ...sessions])];
}

/**
 * The dev servers chats of THIS app server started. One belongs to a chat only when
 *  - it runs under the claude this app server spawned for that chat, with nothing but shells and
 *    package runners between (a server a test script, `builder heavy` or any other program holds is
 *    that program's; a claude something else started, a job agent's or a `claude -p`, inherits the
 *    chat's env but is not the chat), or
 *  - its shell is gone (launchd holds it) and its env still names the chat AND the claude session
 *    that ran the command. What the owner starts himself (a terminal, a `run` card, an app window)
 *    has no claude above it and no session id.
 * A shell that also runs something else keeps its server. A chat with a heavy step running or in
 * line keeps all of its servers: the check may be the one that opens the page; a heavy step whose
 * owner cannot be read keeps everyone's.
 */
export function chatDevServers(snapshot: Snapshot, selfPid: number): ChatDevServer[] {
  const { rows, env, uid } = snapshot;
  const kids = childrenOf(rows);
  const claudeAbove = (r: ProcRow): ProcRow | null => {
    const seen = new Set<number>();
    for (let cur = rows.get(r.ppid); cur && !seen.has(cur.pid); cur = rows.get(cur.ppid)) {
      if (isOwnerClaude(cur)) return cur;
      seen.add(cur.pid);
    }
    return null;
  };

  const spawnedHere = (claude: ProcRow): boolean => {
    const seen = new Set<number>();
    for (let pid = claude.ppid; !seen.has(pid); ) {
      if (pid === selfPid) return true;
      seen.add(pid);
      const r = rows.get(pid);
      if (!r || !isShell(r)) return false;
      pid = r.ppid;
    }
    return false;
  };

  const heavyIds = new Set<string>();
  for (const r of rows.values()) {
    if (r.uid !== uid || !isHeavyStep(r)) continue;
    const markers = env.get((claudeAbove(r) ?? r).pid);
    if (!markers) continue; // it ended between the table and the env read
    if (!markers.readable) return [];
    for (const id of [...markers.tabIds, ...markers.sessionIds]) heavyIds.add(id);
  }

  const out: ChatDevServer[] = [];
  const taken = new Set<number>();
  for (const row of rows.values()) {
    if (row.uid !== uid || !isDevServer(row)) continue;
    let top = row;
    let chain: ProcRow[] = [];
    let claude: ProcRow | null = null;
    let held = false;
    const seen = new Set<number>([row.pid]);
    for (let cur = rows.get(row.ppid); cur && cur.pid > 1; cur = rows.get(cur.ppid)) {
      if (seen.has(cur.pid)) { held = true; break; }
      seen.add(cur.pid);
      if (isOwnerClaude(cur)) { claude = cur; break; }
      if (isDevServer(cur)) { top = cur; chain = []; continue; }
      if (!isShell(cur) && !isRunner(cur)) { held = true; break; }
      chain.push(cur);
    }
    if (held || taken.has(top.pid) || (claude && !spawnedHere(claude))) continue;
    taken.add(top.pid);

    const members = under(kids, top);
    if (members.some((r) => r.uid !== uid || r.pid === selfPid || isOwnerClaude(r) || isHeavyStep(r))) continue;
    // Its shell runs something besides the server: closing the server would break that.
    const outer = chain[chain.length - 1];
    const inShell = outer ? serversOnly(kids, outer) : 1;
    if (!inShell) continue;
    const tree = new Set(under(kids, outer ?? top).map((r) => r.pid));
    const sharedCommand = inShell > 1 || [...rows.values()].some((r) => r.pgid === (outer ?? top).pgid && !tree.has(r.pid));

    const markers = (claude ? [claude] : [...members, ...chain]).map((r) => env.get(r.pid)).filter((m): m is EnvMarkers => !!m);
    const ids = chatOf(markers, selfPid, !claude);
    if (!ids || ids.some((id) => heavyIds.has(id))) continue;
    const serverShells = claude ? (kids.get(claude.pid) ?? []).filter((r) => isShell(r) && !!serversOnly(kids, r)).length : 0;
    out.push({ top, members, chain, ids, claudePid: claude?.pid ?? null, serverShells, sharedCommand });
  }
  return out;
}

// ─── Is the chat at rest? ────────────────────────────────────────────────────

/**
 * Does this chat leave its server unused? Every live entry of it must be idle, its last turn over
 * for `idleMs`, no turn owed, and nothing running in the background but dev servers: every entry of
 * its roster (one just stopped too) must be answered by a shell that holds only those, so a test, an
 * install, a wait or a sub-agent keeps the server whatever its command says. A server whose shell is
 * gone must name a session of this chat. An open owner card (`Open localhost:3071 and tell me`)
 * keeps the server until the pressure is hard, as it keeps the chat itself from being parked.
 */
export function chatAtRest(entries: readonly ChatEntry[], server: ChatDevServer, opts: { now: number; idleMs: number; hard: boolean }): boolean {
  const live = entries.filter((e) => e.status !== 'gone');
  if (!live.length) return false;
  if (server.claudePid === null && !server.ids.every((id) => live.some((e) => e.sessionId === id || e.conversationId === id))) return false;
  return live.every((e) => {
    if (e.status !== 'idle' || e.toolsInFlight > 0 || e.pendingQuestion || e.wakeOwedAt) return false;
    const ended = e.lastTurn ? Date.parse(e.lastTurn.endedAt) : Number.NaN;
    if (!(opts.now - ended >= opts.idleMs)) return false;
    if (e.ownerWaits?.length && !opts.hard) return false;
    if (!e.backgroundShells) return !e.backgroundTasks; // counted, but of an unknown kind
    if (e.backgroundShells.some((b) => /agent|monitor/i.test(b.type ?? ''))) return false;
    return Math.max(e.backgroundTasks ?? 0, e.backgroundShells.length) <= server.serverShells;
  });
}

/**
 * The CLI's background task a shell belongs to, from `lsof -d 1 -Fn` of that shell: the CLI points
 * its output at `…/tasks/<task id>.output`. Null = the shell writes somewhere else.
 */
export function taskOfOutput(out: string): string | null {
  return /^n\/.*\/tasks\/([A-Za-z0-9_-]{1,64})\.output$/m.exec(out)?.[1] ?? null;
}

// ─── What the tools print ────────────────────────────────────────────────────

/** `ps -o pid=,time=` → CPU seconds used so far (`1:10.12`, `2:03:04`, `1-02:03:04`). */
export function parseCpuTimes(out: string): Map<number, number> {
  const cpu = new Map<number, number>();
  for (const line of out.split('\n')) {
    const m = /^\s*(\d+)\s+(?:(\d+)-)?([\d:.]+)\s*$/.exec(line);
    if (!m) continue;
    const s = m[3].split(':').reduce((acc, part) => acc * 60 + Number(part), 0) + Number(m[2] ?? 0) * 86_400;
    if (Number.isFinite(s)) cpu.set(Number(m[1]), s);
  }
  return cpu;
}

/** `top -l 1 -stats pid,mem` → MB per pid, compressed pages included (RSS leaves them out). */
export function parseTopMem(out: string): Map<number, number> {
  const mem = new Map<number, number>();
  const scale: Record<string, number> = { B: 1 / (1024 * 1024), K: 1 / 1024, M: 1, G: 1024 };
  for (const line of out.split('\n')) {
    const m = /^\s*(\d+)\s+([\d.]+)([BKMG])[+-]?\s*$/.exec(line);
    if (m) mem.set(Number(m[1]), Number(m[2]) * scale[m[3]]);
  }
  return mem;
}

export interface TcpUse { listening: Set<number>; open: Set<number> }
/** The other side is gone in these: nobody is looking at the page any more. */
const CLOSED_STATES = new Set(['CLOSED', 'CLOSE_WAIT', 'TIME_WAIT', 'LAST_ACK', 'CLOSING', 'FIN_WAIT_1', 'FIN_WAIT_2']);
const portOf = (addr: string): number => Number(/:(\d+)$/.exec(addr)?.[1] ?? Number.NaN);

/** `lsof -iTCP -FpnT` → per pid, the ports it listens on and the LOCAL ports of its open connections. */
export function parseLsofTcp(out: string): Map<number, TcpUse> {
  const uses = new Map<number, TcpUse>();
  let use: TcpUse | null = null;
  let name = '';
  for (const line of out.split('\n')) {
    const rest = line.slice(1);
    if (line[0] === 'p') { use = { listening: new Set(), open: new Set() }; uses.set(Number(rest), use); name = ''; }
    else if (line[0] === 'f') name = '';
    else if (line[0] === 'n') name = rest;
    else if (use && line.startsWith('TST=') && name) {
      const state = line.slice(4);
      const port = portOf(name.split('->')[0]);
      if (!Number.isInteger(port)) continue;
      if (state === 'LISTEN') use.listening.add(port);
      else if (!CLOSED_STATES.has(state)) use.open.add(port);
    }
  }
  return uses;
}

/** What `members` serve, and whether someone is connected to it. No listening port = unknown (null). */
export function serverUse(uses: ReadonlyMap<number, TcpUse>, members: readonly ProcRow[]): { ports: number[]; connected: boolean } | null {
  const mine = members.map((r) => uses.get(r.pid)).filter((u): u is TcpUse => !!u);
  const ports = [...new Set(mine.flatMap((u) => [...u.listening]))].sort((a, b) => a - b);
  if (!ports.length) return null;
  return { ports, connected: mine.some((u) => [...u.open].some((p) => ports.includes(p))) };
}
