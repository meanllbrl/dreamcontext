/**
 * `super end` on a child that left background shells open (owner 2026-12-03, Acme e387893b:
 * "super end, arka planda kabuk kalmış bir çocukta reddetmek yerine o kabukları kapatıp
 * bitirsin; neyi kapattığını yazsın").
 *
 * The shells are found ONLY in that child's own process tree (the `claude` the server spawned
 * for it): a process whose command line carries the shell's command, under that pid. Nothing
 * outside the tree is ever signalled: not the app, not this server, not another session, not the
 * child's `claude` itself (its stop is `stopLiveChat`'s, after this). SIGTERM first, SIGKILL to
 * what is left after a short grace. Never throws.
 */
import { execFileSync } from 'node:child_process';
import { killPortable } from '../lib/proc.js';
import { parkBackgroundCount, type BackgroundShell, type ChatEntry } from '../lib/assistant/chat-registry.js';

/** A background roster entry of the child, as the registry knows it. */
export interface ShellToClose { id: string; command?: string; description?: string }
/** What `super end` reports for each one: the command and the pid it signalled (null: none of
 *  the child's processes ran it any more, or the platform has no `ps`; it ends with the child). */
export interface ClosedShell { id: string; command: string; pid: number | null }

export interface ProcRow { pid: number; ppid: number; args: string }

export interface CloseShellDeps {
  /** The process table (`ps -A -o pid=,ppid=,args=`); [] when it cannot be read. */
  table?: () => ProcRow[];
  kill?: (pid: number, sig: NodeJS.Signals | 0) => void;
  sleep?: (ms: number) => Promise<void>;
  graceMs?: number;
  /** The command line each target had when it was found: a pid whose line changed since (it
   *  exited and the pid was reused) is never signalled. */
  expect?: ReadonlyMap<number, string>;
}

const CLOSE_GRACE_MS = 1500;

function readTable(): ProcRow[] {
  if (process.platform === 'win32') return [];
  let out: string;
  try { out = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,args='], { encoding: 'utf-8', timeout: 5_000, maxBuffer: 16 * 1024 * 1024 }); }
  catch { return []; }
  return parseTable(out);
}

/** `ps -A -o pid=,ppid=,args=` as rows. */
export function parseTable(out: string): ProcRow[] {
  const rows: ProcRow[] = [];
  for (const line of out.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (m) rows.push({ pid: Number(m[1]), ppid: Number(m[2]), args: m[3] });
  }
  return rows;
}

/** The part of a command that survives the shell's quoting in `ps`: up to its first quote or
 *  line break, spaces collapsed. Too short to tell one process from another = no key. */
export function commandKey(command: string): string | null {
  const head = command.split(/['"\n\\]/)[0].replace(/\s+/g, ' ').trim();
  return head.length >= 6 ? head : null;
}

/** Every process under `root` (not `root` itself), by pid. */
export function descendants(rows: readonly ProcRow[], root: number): Map<number, ProcRow> {
  const kids = new Map<number, ProcRow[]>();
  for (const r of rows) { const l = kids.get(r.ppid) ?? []; l.push(r); kids.set(r.ppid, l); }
  const out = new Map<number, ProcRow>();
  const queue = [root];
  while (queue.length) {
    for (const k of kids.get(queue.shift() as number) ?? []) {
      if (k.pid === root || out.has(k.pid)) continue;
      out.set(k.pid, k);
      queue.push(k.pid);
    }
  }
  return out;
}

const HEAVY_CALL = /\bdreamcontext\S*\s+builder\s+(?:heavy|test)(?=\s|$)/;
const SHELL_PROGRAM = /^-?(?:\S*\/)?(?:sh|bash|zsh|fish|dash|ksh)(?=\s|$)/;
const MAX_HEAVY_WHAT = 160;

/**
 * The heavy step running or waiting in line under `root`, or null. Read from the process tree,
 * never from the shell's own command: a child often waits through a script of its own (`bash
 * wait.sh`), and that names no step. A shell's own line is skipped (its text may name a step that
 * is long over). A `--wait <id>` names a detached runner, which is outside the tree on purpose (it
 * outlives the child): its command is read from the runner's own row.
 */
export function heavyStepUnder(rows: readonly ProcRow[], root: number): { id?: string; what?: string } | null {
  for (const p of descendants(rows, root).values()) {
    if (SHELL_PROGRAM.test(p.args) || !HEAVY_CALL.test(p.args)) continue;
    const id = /\s--wait[ =](h[0-9a-z]{6,24})(?=\s|$)/.exec(p.args)?.[1];
    const row = id ? rows.find((r) => HEAVY_CALL.test(r.args) && new RegExp(`\\s--run-id[ =]${id}(?=\\s|$)`).test(r.args)) : p;
    const cut = row ? row.args.indexOf(' -- ') : -1;
    // No ` -- `: `builder test <slug>` is its own name.
    const named = cut >= 0 ? row!.args.slice(cut + 4) : !id && row ? row.args.slice(row.args.search(/\bbuilder\s/)) : '';
    const what = named.replace(/\s+/g, ' ').trim().slice(0, MAX_HEAVY_WHAT);
    return { ...(id ? { id } : {}), ...(what ? { what } : {}) };
  }
  return null;
}

/** The command lines every heavy step under `root` hangs under (its own and its parents' up to
 *  `root`), one list per topmost process: which of the child's shells carry a step. */
export function heavyStepShells(rows: readonly ProcRow[], root: number): string[][] {
  const tree = descendants(rows, root);
  const byTop = new Map<number, string[]>();
  for (const p of tree.values()) {
    if (SHELL_PROGRAM.test(p.args) || !HEAVY_CALL.test(p.args)) continue;
    const line = [p.args];
    let top = p;
    for (let up = tree.get(top.ppid); up; up = tree.get(top.ppid)) { line.push(up.args); top = up; }
    byTop.set(top.pid, [...(byTop.get(top.pid) ?? []), ...line]);
  }
  return [...byTop.values()];
}

/** The roster without the shells that carry a heavy step. One is left out only when it is the one
 *  shell that fits, or when every open shell carries a step: in doubt it stays, and counts. */
export function withoutStepShells(shells: readonly BackgroundShell[], steps: readonly string[][] | undefined): BackgroundShell[] {
  if (!steps?.length) return [...shells];
  const open = shells.filter((b) => !b.stopped && !/agent/i.test(b.type ?? ''));
  const drop = new Set<BackgroundShell>(open.length === steps.length ? open : []);
  if (!drop.size) {
    for (const lines of steps) {
      const hits = open.filter((b) => { const key = b.command ? commandKey(b.command) : null; return !!key && lines.some((l) => l.includes(key)); });
      if (hits.length === 1) drop.add(hits[0]);
    }
  }
  return shells.filter((b) => !drop.has(b));
}

/** A child's background work besides its heavy step (what a park under critical memory may not
 *  kill). The step's own shell is left out even when it prints: a `--wait` says "still running" on
 *  every slice, so the silence rule alone would hold such a child for as long as the step runs. */
export function workBesidesStep(e: ChatEntry | null | undefined, raw: number, now = Date.now(), mtime?: (path: string) => number): number {
  if (!e?.backgroundShells) return raw;
  return parkBackgroundCount({ ...e, heavyStep: undefined, backgroundShells: withoutStepShells(e.backgroundShells, e.heavyStep?.shells) }, raw, now, mtime);
}

/** The shells found in the child's tree, and the pids to signal for them. */
export interface FoundShells { closed: ClosedShell[]; targets: number[]; args?: Map<number, string> }

/**
 * Find the child's open background shells in its process tree. `root` = the child's `claude`
 * pid. Each shell is matched to the TOPMOST process under `root` whose command line carries its
 * command; that process and everything under it are its targets. Read BEFORE the child is parked:
 * once its `claude` exits, an orphaned shell is no longer under it.
 */
export function findChildShells(root: number | undefined, shells: readonly ShellToClose[], deps: Pick<CloseShellDeps, 'table'> = {}): FoundShells {
  if (!shells.length) return { closed: [], targets: [] };
  const label = (s: ShellToClose): string => (s.command || s.description || s.id).replace(/\s+/g, ' ').trim().slice(0, 200);
  const valid = typeof root === 'number' && Number.isSafeInteger(root) && root > 1 && root !== process.pid;
  const tree = valid ? descendants((deps.table ?? readTable)(), root) : new Map<number, ProcRow>();
  tree.delete(process.pid);
  const taken = new Set<number>();
  const closed: ClosedShell[] = [];
  for (const s of shells) {
    const key = s.command ? commandKey(s.command) : null;
    let pid: number | null = null;
    if (key) {
      const hits = [...tree.values()].filter((p) => p.args.includes(key) && !taken.has(p.pid));
      // The topmost: its parent is no hit (the wrapper shell, not the program under it).
      const hitPids = new Set(hits.map((h) => h.pid));
      const top = hits.find((h) => !hitPids.has(h.ppid));
      if (top) {
        pid = top.pid;
        for (const d of [top.pid, ...descendants([...tree.values()], top.pid).keys()]) taken.add(d);
      }
    }
    closed.push({ id: s.id, command: label(s), pid });
  }
  return { closed, targets: [...taken], args: new Map([...taken].map((pid) => [pid, tree.get(pid)?.args ?? ''])) };
}

/** SIGTERM the found targets, SIGKILL what is left after the grace. Never throws. Returns the
 *  pids it signalled (a target skipped as no longer the same process is not among them). */
export async function signalShells(targets: readonly number[], deps: CloseShellDeps = {}): Promise<Set<number>> {
  let list = targets.filter((p) => Number.isSafeInteger(p) && p > 1 && p !== process.pid);
  if (!list.length) return new Set();
  // Read again just before the signal (the park ran in between): only a pid still running the
  // same command line is signalled, never a process that took a freed pid.
  if (deps.expect) {
    const now = new Map((deps.table ?? readTable)().map((r) => [r.pid, r.args]));
    list = list.filter((p) => deps.expect!.has(p) && now.get(p) === deps.expect!.get(p));
    if (!list.length) return new Set();
  }
  const kill = deps.kill ?? ((pid: number, sig: NodeJS.Signals | 0) => killPortable(pid, sig));
  const signal = (sig: NodeJS.Signals): void => { for (const p of list) { try { kill(p, sig); } catch { /* gone */ } } };
  const alive = (p: number): boolean => { try { kill(p, 0); return true; } catch { return false; } };
  signal('SIGTERM');
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const until = Date.now() + (deps.graceMs ?? CLOSE_GRACE_MS);
  while (list.some(alive) && Date.now() < until) await sleep(50);
  if (list.some(alive)) signal('SIGKILL');
  return new Set(list);
}
