import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { isDelegatedSuperChild } from '../lib/super/store.js';
import { readMemoryCritical } from '../lib/heat.js';
import { heavyStepShells, heavyStepUnder, parseTable } from './child-shells.js';
import {
  SOFT_AVAIL_MEM_GB, SOFT_DISK_GB, SOFT_SWAP_SHARE,
  machineRoom, readCapacityFactsFresh, type CapacityFacts, type MachineLimit, type MachineRoom,
} from '../lib/super/capacity.js';

/**
 * Idle chats are parked when the machine is under load (task idle-chats-are-parked-…, design
 * §P P-D1..D6) — and the PARK PRIMITIVE the orchestration task's `super end` and its 10-min
 * backstop reuse (plan r5 D13).
 *
 * A PARKABLE is one live Claude process the app runs for a tab: a Chat tab (agent-chat.ts) or
 * a Claude terminal tab (agent-terminal.ts). It registers here for its lifetime and tells the
 * sweep what only it knows (turn state, background tasks, the last focus frame, who holds its
 * socket). Parking it sends a `park` frame DOWN THAT TAB'S OWN SOCKET (never a window verb, so
 * no agent can park another tab by naming it); the window re-checks what only it knows (the
 * tab focused or typed in, an unsent draft, a turn running), refuses or closes the process the
 * way the owner's close does, and turns the tab dormant: Resume reopens the same conversation.
 * A chat with no socket (window closed, phone gone) is drained directly.
 *
 * THE SWEEP: one 60 s timer, armed only while a parkable lives. It reads the machine
 * ({@link machineRoom}); no memory/swap/disk pressure parks nothing. Soft pressure parks chats
 * idle >= 10 min, hard pressure (swap >= 90 % or disk < 8 GB) idle >= 3 min, longest idle
 * first, as many as the shortfall needs ({@link PARK_FREES_GB} each), then one notice.
 */

export type ParkKind = 'chat' | 'terminal';

/** What a caller asks beyond a plain park. `end` (`super end`): the window CLOSES the tab
 *  instead of keeping it dormant, so it is gone from the roster and no relaunch restores it;
 *  the transcript stays on disk. `force` (only when the owner asked): a turn, a question or
 *  background work does not keep the tab; the Assistant, the Super Agent and the phone still do.
 *  `overShells` (critical memory, a child that only waits on a heavy step): the window counts every
 *  running shell as work and would refuse; its other guards (a turn, a question, an agent, a
 *  queued message, a draft, focus) stay. */
export interface ParkOptions { end?: boolean; force?: boolean; overShells?: boolean }

/** Why a parkable is never parked, whatever the load. */
export type ParkExempt = 'assistant' | 'super' | 'phone';

/** What a park attempt did. Only `parked` and `drained` freed a process. */
export type ParkOutcome =
  | 'parked' | 'drained' | 'already'
  | 'busy' | 'asking' | 'background' | 'queued' | 'focused' | 'exempt' | 'refused' | 'no_answer'
  | 'owner';

/**
 * Who is parking, as the keep policy needs it (sahip-karti-yerinde K3). An open owner card keeps
 * its process EXCEPT under hard memory pressure (D1: the wait and its receipt are durable, so the
 * park is lossless) or when the Super ends the child (`super end`, succession, retire pass
 * `end: true`; the end event names the card). The done-child backstop passes `'none'`, the
 * pressure sweep its level.
 */
export interface ParkContext {
  pressure: 'none' | 'soft' | 'hard'; end?: boolean;
  /** macOS itself calls memory critical and no other chat was left to park: a child waiting on a
   *  heavy step may go too ({@link HeavyWait}). */
  critical?: boolean;
}
/** What `super end`, succession and retire pass (lane A's callers in routes/super.ts). */
export const END_PARK_CONTEXT: ParkContext = Object.freeze({ pressure: 'none', end: true }) as ParkContext;
/** What the done-child backstop and any other un-forced caller passes. */
export const NO_PRESSURE_CONTEXT: ParkContext = Object.freeze({ pressure: 'none' }) as ParkContext;

/** A Super child's heavy step (`builder heavy`), for the sweep: it looks for one in the child's
 *  process tree and notes it, and the child then counts as working while it runs or waits. */
export interface HeavyWait {
  /** Everything the CLI lists running in the background, silent shells included. */
  open: () => number;
  /** A heavy step was seen under it lately. */
  waiting: () => boolean;
  note: (step: { at: number; id?: string; what?: string; shells?: string[][] }) => void;
  /** Its background work when the heavy step is left out (what a critical park may not kill). */
  besides: () => number;
}

export interface Parkable {
  /** The tab's pinned conversation id (the roster id Resume uses). */
  id: string;
  kind: ParkKind;
  projectRoot: string;
  /** The process leading the tab's group (for the terminal's shell-descendant check). */
  pid?: number;
  exempt: () => ParkExempt | null;
  /** A turn is running (or the process is still starting). */
  busy: () => boolean;
  /** A question or permission card waits for the owner. */
  asking: () => boolean;
  /** An owner CARD (run, secret, checklist, mcp) waits on the owner (the registry's open card
   *  waits, K3). Absent = none (a terminal, a plain chat). */
  ownerWait?: () => boolean;
  /** Background shells and agents the CLI reports running (chat only; a terminal reports 0
   *  and is checked through its process tree and transcripts instead). */
  backgroundTasks: () => number;
  /** Of those, the background AGENTS (a sub-agent the CLI runs): an end never closes them for the
   *  owner's child, it waits for them. Absent = none known. */
  backgroundAgents?: () => number;
  /** A Super child's heavy step. Absent = never looked for (the owner's own chat keeps the CLI's
   *  raw roster, so a quiet long job of it is kept anyway). */
  heavy?: HeavyWait;
  /** The last sign of the owner or the agent (a turn edge, terminal IO, the spawn). */
  idleSince: () => number;
  /** The last `focus` frame from the window (0 = never). */
  focusedAt: () => number;
  /** The tab's transcript, for the last guard: a transcript or sub-agent transcript written
   *  inside the idle window means something is still working. Null = unknown. */
  transcriptPath?: () => string | null;
  /** Terminal only: when its last turn started (the hook's `working`). A TUI's background
   *  sub-agent runs inside the process with no roster and no shell, and can sit in one long
   *  model or tool call writing nothing, so ANY sub-agent transcript written since then keeps
   *  the tab until a later turn. */
  lastTurnStartedAt?: () => number;
  /** Its conversation has no transcript yet (its first turn never got that far): the sweep and
   *  the done-child backstop never park it. Absent = always started (a terminal, a bridged
   *  Codex or Antigravity pane). */
  unstarted?: () => boolean;
  /** Send the park frame (or drain when there is no socket). Idempotent. */
  park: (reason: string, opts?: ParkOptions) => Promise<ParkOutcome>;
}

/** Every parkable minimum the window and the policy agree on. */
export const PARK_SWEEP_MS = 60_000;
export const SOFT_IDLE_MS = 10 * 60_000;
export const HARD_IDLE_MS = 3 * 60_000;
/** A tab focused or typed in this recently is the owner's. The window sends `focus` at most
 *  once per {@link FOCUS_FRAME_THROTTLE_MS}, so the gap is always inside this. */
export const FOCUS_GRACE_MS = 2 * 60_000;
export const FOCUS_FRAME_THROTTLE_MS = 30_000;
/** What one parked Claude frees, measured on the owner's Mac (2026-10-20: 27 `claude` at
 *  130-320 MB footprint, median ~230 MB incl. compressed), MCP children not counted. */
export const PARK_FREES_GB = 0.23;
/** How long the window has to answer a park frame. */
export const PARK_ANSWER_MS = 15_000;

/** A positive-integer env override, read per call. ONLY a scratch verify run sets these
 *  (scripts/verify/chat-park.mjs), so it can prove the minutes-long behaviour in seconds. */
function envMs(name: string): number | null {
  const v = Number(process.env[name]);
  return Number.isInteger(v) && v > 0 ? v : null;
}
export function parkSweepMs(): number { return envMs('DREAMCONTEXT_PARK_SWEEP_MS') ?? PARK_SWEEP_MS; }
/** The focus grace the server applies and hands the window in every park frame. */
export function parkFocusGraceMs(): number { return envMs('DREAMCONTEXT_PARK_FOCUS_MS') ?? FOCUS_GRACE_MS; }
function parkIdleOverrideMs(): number | null { return envMs('DREAMCONTEXT_PARK_IDLE_MS'); }
/** Verify only: pretend the machine is under this pressure (the real reading is used otherwise). */
function forcedPressure(): 'soft' | 'hard' | null {
  const v = process.env.DREAMCONTEXT_PARK_PRESSURE;
  return v === 'soft' || v === 'hard' ? v : null;
}

// ── Policy (pure) ──────────────────────────────────────────────────────────────────

export interface ParkPressure {
  level: 'none' | 'soft' | 'hard';
  /** How far over the soft line the machine is, in GB (the largest of swap, memory, disk). */
  deficitGb: number;
  limits: MachineLimit[];
}

const PRESSURE_LIMITS: readonly MachineLimit[] = ['swap', 'availMem', 'disk'];

/** Parking answers memory, swap and disk only: a session count or light mode never parks. */
export function parkPressure(facts: CapacityFacts, room: MachineRoom = machineRoom(facts)): ParkPressure {
  const reasons = room.reasons.filter((r) => PRESSURE_LIMITS.includes(r.limit));
  if (!reasons.length) return { level: 'none', deficitGb: 0, limits: [] };
  let deficitGb = 0;
  for (const r of reasons) {
    if (r.limit === 'swap' && typeof facts.swapUsedGb === 'number' && typeof facts.swapTotalGb === 'number') {
      deficitGb = Math.max(deficitGb, facts.swapUsedGb - SOFT_SWAP_SHARE * facts.swapTotalGb);
    }
    if (r.limit === 'availMem') deficitGb = Math.max(deficitGb, SOFT_AVAIL_MEM_GB - facts.availMemGb);
    if (r.limit === 'disk' && typeof facts.diskFreeGb === 'number') deficitGb = Math.max(deficitGb, SOFT_DISK_GB - facts.diskFreeGb);
  }
  return {
    level: reasons.some((r) => r.hard) ? 'hard' : 'soft',
    deficitGb: Math.max(0, deficitGb),
    limits: reasons.map((r) => r.limit),
  };
}

/** One parkable as the policy sees it at one instant. */
export interface ParkCandidate {
  id: string;
  exempt: ParkExempt | null;
  busy: boolean;
  asking: boolean;
  /** An open owner card waits on the owner (K3). */
  ownerWait: boolean;
  backgroundTasks: number;
  /** Of those, background agents (absent = 0). */
  backgroundAgents?: number;
  /** It waits on a heavy step: its other background work (absent = it waits on none). */
  besidesHeavy?: number;
  idleSince: number;
  focusedAt: number;
}

/** The minimum idle time a pressure level parks at. */
export function minIdleFor(level: ParkPressure['level']): number {
  return level === 'hard' ? HARD_IDLE_MS : SOFT_IDLE_MS;
}

/** Why the policy keeps one candidate, or null when it may be parked now. An open owner card
 *  keeps it (`owner`) unless the pressure is hard or the Super ends it (K3). */
export function keepReason(
  c: ParkCandidate, minIdleMs: number, now: number, focusGraceMs = FOCUS_GRACE_MS,
  ctx: ParkContext = NO_PRESSURE_CONTEXT,
): ParkOutcome | null {
  if (c.exempt) return 'exempt';
  if (c.busy) return 'busy';
  if (c.asking) return 'asking';
  // An END (`super end`, succession, retire) closes the child's background SHELLS itself
  // (owner 2026-12-03) and lists them; a background AGENT still refuses it.
  const background = ctx.end ? c.backgroundAgents ?? 0 : ctx.critical ? c.besidesHeavy ?? c.backgroundTasks : c.backgroundTasks;
  if (background > 0) return 'background';
  if (c.ownerWait && ctx.pressure !== 'hard' && !ctx.end) return 'owner';
  if (c.focusedAt > 0 && now - c.focusedAt < focusGraceMs) return 'focused';
  if (now - c.idleSince < minIdleMs) return 'busy';
  return null;
}

/**
 * Which chats to park under this pressure, longest idle first, as many as the shortfall needs
 * (at least one; every eligible one when the shortfall is larger than they free). No pressure
 * parks nothing.
 */
export function pickChatsToPark(
  cands: readonly ParkCandidate[], pressure: ParkPressure, now: number,
  opts: { minIdleMs?: number; focusGraceMs?: number; critical?: boolean } = {},
): string[] {
  if (pressure.level === 'none') return [];
  const minIdle = opts.minIdleMs ?? minIdleFor(pressure.level);
  const ctx: ParkContext = { pressure: pressure.level, ...(opts.critical ? { critical: true } : {}) };
  const eligible = cands.filter((c) => keepReason(c, minIdle, now, opts.focusGraceMs, ctx) === null).sort((a, b) => a.idleSince - b.idleSince);
  const budget = Math.max(1, Math.ceil(pressure.deficitGb / PARK_FREES_GB));
  return eligible.slice(0, budget).map((c) => c.id);
}

// ── Process tree + transcripts (the terminal's background check) ──────────────────

const SHELLS = new Set(['sh', 'bash', 'zsh', 'fish', 'dash', 'ksh', 'tcsh', 'csh']);

/** pids from `ps -axo pid=,ppid=,comm=` whose process has a SHELL descendant: a background
 *  command (Bash `run_in_background`, a dev server) the park would kill. An MCP server started
 *  through a shell reads as one too, which only ever keeps a tab alive (the safe direction). */
export function pidsWithShellDescendant(psOut: string, roots: readonly number[]): Set<number> {
  const children = new Map<number, Array<{ pid: number; comm: string }>>();
  for (const line of psOut.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line);
    if (!m) continue;
    const pid = Number(m[1]); const ppid = Number(m[2]); const comm = m[3];
    const list = children.get(ppid) ?? [];
    list.push({ pid, comm: comm.slice(comm.lastIndexOf('/') + 1).replace(/^-/, '') });
    children.set(ppid, list);
  }
  const out = new Set<number>();
  for (const root of roots) {
    const stack = [...(children.get(root) ?? [])];
    const seen = new Set<number>();
    while (stack.length) {
      const p = stack.pop()!;
      if (seen.has(p.pid)) continue;
      seen.add(p.pid);
      if (SHELLS.has(p.comm)) { out.add(root); break; }
      stack.push(...(children.get(p.pid) ?? []));
    }
  }
  return out;
}

export interface TranscriptActivity {
  /** The transcript could be read at all. */
  readable: boolean;
  /** The newest write to the transcript or any sub-agent transcript (epoch ms). */
  at: number;
  /** The newest write to a sub-agent transcript (epoch ms), 0 when there is none. */
  subagentAt: number;
}

/** Writes to a transcript and its sub-agent transcripts. `<id>.jsonl` sits beside the
 *  `<id>/subagents/` directory. */
export function transcriptActivity(transcript: string | null): TranscriptActivity {
  if (!transcript) return { readable: false, at: 0, subagentAt: 0 };
  let at = 0;
  let readable = false;
  try { at = statSync(transcript).mtimeMs; readable = true; } catch { /* gone */ }
  let subagentAt = 0;
  const dir = join(dirname(transcript), transcript.replace(/^.*\//, '').replace(/\.jsonl$/, ''), 'subagents');
  try {
    for (const f of readdirSync(dir)) {
      if (!f.endsWith('.jsonl')) continue;
      try { subagentAt = Math.max(subagentAt, statSync(join(dir, f)).mtimeMs); } catch { /* raced */ }
    }
  } catch { /* no sub-agents */ }
  return { readable, at: Math.max(at, subagentAt), subagentAt };
}

// ── Registry + sweep ───────────────────────────────────────────────────────────────

const parkables = new Map<string, Parkable>();

export interface SweepDeps {
  now: () => number;
  enabled: () => boolean;
  readFacts: () => Promise<CapacityFacts>;
  /** `ps -axo pid=,ppid=,comm=`, read only when a terminal is a candidate. */
  ps: () => Promise<string>;
  /** `ps -A -o pid=,ppid=,args=`, read only when a Super child has background work open.
   *  Null = no such table here (Windows). */
  psArgs?: () => Promise<string | null>;
  /** Does macOS call memory critical now? Asked only when a sweep under pressure freed nothing. */
  critical?: () => Promise<boolean>;
  activity: (p: Parkable) => TranscriptActivity;
  notice: (parked: number, pressure: ParkPressure) => void;
}

const run = promisify(execFile);

/** Settings → Chat "Park idle chats under load": ON unless `agent-ui.json` says `false`. */
export function parkIdleChatsEnabled(home: string = homedir()): boolean {
  try {
    const raw = JSON.parse(readFileSync(join(home, '.dreamcontext', 'agent-ui.json'), 'utf-8')) as Record<string, unknown>;
    return raw.parkIdleChats !== false;
  } catch {
    return true;
  }
}

function systemTurkish(): boolean {
  try { return /^tr\b/i.test(Intl.DateTimeFormat().resolvedOptions().locale) || /^tr/i.test(process.env.LANG ?? ''); } catch { return false; }
}

/** The one line a sweep that parked something leaves: "3 sohbet park edildi: bellek baskısı". */
export function parkNoticeText(parked: number, pressure: ParkPressure, turkish = systemTurkish()): { title: string; body: string } {
  const what = pressure.limits.includes('disk') && !pressure.limits.some((l) => l !== 'disk')
    ? (turkish ? 'disk baskısı' : 'low disk')
    : (turkish ? 'bellek baskısı' : 'memory pressure');
  return turkish
    ? { title: 'Sohbetler park edildi', body: `${parked} sohbet park edildi: ${what}` }
    : { title: 'Chats parked', body: `${parked} idle ${parked === 1 ? 'chat' : 'chats'} parked: ${what}` };
}

const defaultSweepDeps = (): SweepDeps => ({
  now: () => Date.now(),
  enabled: () => parkIdleChatsEnabled(),
  readFacts: () => readCapacityFactsFresh(),
  ps: async () => (await run('ps', ['-axo', 'pid=,ppid=,comm='], { timeout: 5_000, maxBuffer: 8 * 1024 * 1024 })).stdout,
  psArgs: async () => (process.platform === 'win32' ? null
    : (await run('ps', ['-A', '-o', 'pid=,ppid=,args='], { timeout: 15_000, maxBuffer: 16 * 1024 * 1024 })).stdout),
  critical: () => readMemoryCritical(),
  activity: (p) => transcriptActivity(p.transcriptPath?.() ?? null),
  // Parking is never shown to the owner (2026-11-03: a parked chat looks like any chat), so it
  // leaves a log line, not a notification.
  notice: (parked, pressure) => { console.log(`[chat-park] ${parkNoticeText(parked, pressure, false).body}`); },
});

let sweepDeps: SweepDeps | null = null;
let sweepTimer: ReturnType<typeof setInterval> | null = null;
let sweeping = false;

function armSweep(): void {
  if (sweepTimer || parkables.size === 0) return;
  sweepTimer = setInterval(() => { void sweepOnce(); }, parkSweepMs());
  sweepTimer.unref?.();
}

function disarmSweep(): void {
  if (sweepTimer && parkables.size === 0) { clearInterval(sweepTimer); sweepTimer = null; }
}

/** Register a live tab's process; returns the unregister to run when it exits. */
export function registerParkable(p: Parkable): () => void {
  if (!p.id) return () => { /* nothing registered */ };
  parkables.set(p.id, p);
  if (parkedMap().delete(p.id)) saveParked();
  armSweep();
  return () => {
    if (parkables.get(p.id) === p) parkables.delete(p.id);
    disarmSweep();
  };
}

/** A Claude terminal counts as working only with a sign of life this recent: its TUI redraws
 *  (PTY output) the whole time a turn runs, and a sub-agent writes its transcript. */
export const TERMINAL_WORKING_RECENT_MS = 60_000;

/**
 * How many live tabs are doing work a whole-app relaunch would cut off: a turn running, a
 * question waiting for the owner, or background shells/agents. Read from each process (the
 * same answers the park sweep trusts), never from a flag the window keeps — the update
 * banner asks before a Relaunch click on this (UpgradeRelaunchBanner.tsx). A chat probe that throws
 * counts as working: an unknown chat is not one we may kill.
 *
 * A TERMINAL's hook state alone cannot hold it: it reads "not ready" before the first prompt,
 * after an Esc (no Stop hook fires) and in a hook-less vault, forever. So it also needs a
 * recent sign of life — PTY output, or a write to its (sub-agent) transcript.
 */
export function countWorkingAgents(
  list: Iterable<Parkable> = parkables.values(),
  now: number = Date.now(),
  activity: (p: Parkable) => TranscriptActivity = (p) => transcriptActivity(p.transcriptPath?.() ?? null),
): number {
  let n = 0;
  for (const p of list) {
    try {
      if (p.kind === 'terminal') {
        if (!p.busy()) continue;
        const last = Math.max(p.idleSince(), activity(p).at);
        if (now - last < TERMINAL_WORKING_RECENT_MS) n++;
        continue;
      }
      if (p.busy() || p.asking() || p.backgroundTasks() > 0) n++;
    } catch {
      n++;
    }
  }
  return n;
}

/** Tabs parked (dormant, not ended) since their process last registered: `super state` says
 *  `parked` for them instead of `gone`, and a relaunch does not resume a parked super child
 *  (lib/super/restore.ts). Mirrored to `~/.dreamcontext/parked-tabs.json` so a restart keeps it. */
let parkedAt: Map<string, number> | null = null;
const MAX_PARKED_KEPT = 200;
/** Null in tests (memory only, never the developer's home); see {@link _resetChatParkForTests}. */
let parkedFileOverride: string | null | undefined;
const parkedFile = (): string | null => (parkedFileOverride !== undefined ? parkedFileOverride : join(homedir(), '.dreamcontext', 'parked-tabs.json'));

function parkedMap(): Map<string, number> {
  if (parkedAt) return parkedAt;
  parkedAt = new Map();
  const file = parkedFile();
  if (!file) return parkedAt;
  try {
    const raw = JSON.parse(readFileSync(file, 'utf-8')) as Record<string, unknown>;
    for (const [id, at] of Object.entries(raw)) if (typeof at === 'number' && Number.isFinite(at)) parkedAt.set(id, at);
  } catch { /* none yet */ }
  return parkedAt;
}

function saveParked(): void {
  const m = parkedMap();
  const file = parkedFile();
  if (!file) return;
  const keep = [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, MAX_PARKED_KEPT);
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(Object.fromEntries(keep)), { mode: 0o600 });
  } catch { /* best effort: memory still knows */ }
}

/** When this tab was parked, or null when it was not (or has run again since). */
export function parkedSince(id: string): number | null {
  return parkedMap().get(id) ?? null;
}

export function findParkable(id: string): Parkable | null {
  return parkables.get(id) ?? null;
}

/**
 * THE PRIMITIVE: park one tab now (what `super end` and its backstop call). The server-side
 * never-park list is checked here too, so no caller can park a busy, asking, background or
 * exempt chat; the window then re-checks focus, typing and its draft. Idempotent: a tab already
 * parked (no longer registered) answers `already`. The terminal-only guards (shell descendants,
 * sub-agent transcripts) live in the sweep: a future caller that parks a TERMINAL by id (super
 * end only targets chats) must run them too.
 */
export async function parkChat(id: string, reason: string, opts: ParkOptions = {}, ctx: ParkContext = NO_PRESSURE_CONTEXT): Promise<ParkOutcome> {
  const p = parkables.get(id);
  if (!p) return 'already';
  if (opts.force) {
    if (p.exempt()) return 'exempt';
    return noteParked(id, await p.park(reason, opts), opts);
  }
  // `opts.end` (the window closes the tab) is always an end for the keep policy too.
  const keep = keepReason(candidateOf(p), 0, Date.now(), FOCUS_GRACE_MS, opts.end ? { ...ctx, end: true } : ctx);
  if (keep && keep !== 'focused') return keep;
  return noteParked(id, await p.park(reason, opts), opts);
}

function noteParked(id: string, outcome: ParkOutcome, opts: ParkOptions): ParkOutcome {
  if ((outcome === 'parked' || outcome === 'drained') && !opts.end) { parkedMap().set(id, Date.now()); saveParked(); }
  return outcome;
}

function candidateOf(p: Parkable): ParkCandidate {
  return {
    id: p.id,
    exempt: p.exempt(),
    busy: p.busy(),
    asking: p.asking(),
    ownerWait: !!p.ownerWait?.(),
    backgroundTasks: p.backgroundTasks(),
    backgroundAgents: p.backgroundAgents?.() ?? 0,
    ...(p.heavy?.waiting() ? { besidesHeavy: p.heavy.besides() } : {}),
    idleSince: p.idleSince(),
    focusedAt: p.focusedAt(),
  };
}

/*
 * Never park an UNSTARTED Super child (2026-12-10, super-sonuc-kaybi): a delegated child whose conversation has no
 * transcript yet ({@link Parkable.unstarted}) is kept by the pressure sweep and the done-child
 * backstop. On a Mac at load 70 with 150 MB free, two new Super children sat ~3 min with
 * `turns:0` and no transcript; their idle clock was only their spawn, the park ended them, and
 * with no transcript nothing could resume or send to them (`no_transcript`): the job was lost
 * while the Super read the child as finished. `super end` (an explicit end) is not held by it.
 */

/**
 * Any chat idle this long is parked whatever the load (2026-12-20). Parked only under memory
 * pressure, a finished chat kept its Claude and every MCP server it started (a headless Playwright
 * browser server, Codex) alive for good: 5 chats idle 14-19 h, each with its Playwright MCP, on a
 * Mac with no pressure reading. A parked chat resumes on its next message, so this frees what an
 * idle chat holds and loses nothing; the keep rules (busy, asking, background, an owner card,
 * focus, exempt) hold as for every park.
 */
export const LONG_IDLE_MS = 2 * 60 * 60_000;

/** A delegated Super Agent child idle this long after its turn ended is parked (D13). */
export const DONE_CHILD_IDLE_MS = 10 * 60_000;

async function parkDoneChildren(now: number, activity: SweepDeps['activity']): Promise<string[]> {
  const out: string[] = [];
  for (const p of [...parkables.values()]) {
    if (p.kind !== 'chat' || !isDelegatedSuperChild(p.id)) continue;
    if (keepReason(candidateOf(p), DONE_CHILD_IDLE_MS, now, parkFocusGraceMs(), NO_PRESSURE_CONTEXT)) continue;
    // The same last guards as the pressure path: not started yet (see the note above), or a
    // transcript (or a sub-agent's) written inside the idle window.
    if (p.unstarted?.()) continue;
    if (now - activity(p).at < DONE_CHILD_IDLE_MS) continue;
    const outcome = await parkChat(p.id, 'super-done', {}, NO_PRESSURE_CONTEXT).catch((): ParkOutcome => 'refused');
    if (outcome === 'parked' || outcome === 'drained') out.push(p.id);
  }
  return out;
}

/**
 * Look for a heavy step under every Super child with background work open, and note it: a busy one
 * too, or a turn longer than the sighting holds would end over a step nobody saw. A
 * table that could not be read (a loaded Mac, exactly when this matters) keeps those children:
 * unknown is not idle, as for a terminal. Returns the children a step was really seen under in
 * this look: only those may go under critical memory, never one that is merely unknown.
 */
async function noteHeavySteps(deps: SweepDeps): Promise<Set<string>> {
  const seen = new Set<string>();
  if (!deps.psArgs) return seen;
  const waiting = [...parkables.values()].filter((p) => p.heavy && p.pid && p.heavy.open() > 0);
  if (!waiting.length) return seen;
  let table: string | null;
  try { table = await deps.psArgs(); } catch {
    for (const p of waiting) p.heavy!.note({ at: deps.now() });
    return seen;
  }
  if (table === null) return seen;
  const rows = parseTable(table);
  for (const p of waiting) {
    const step = heavyStepUnder(rows, p.pid!);
    if (step) { p.heavy!.note({ at: deps.now(), ...step, shells: heavyStepShells(rows, p.pid!) }); seen.add(p.id); }
  }
  return seen;
}

/** One sweep. Exported for tests (with injected deps) and the verify route. */
export async function sweepOnce(deps: SweepDeps = sweepDeps ?? defaultSweepDeps()): Promise<{ parked: string[]; pressure: ParkPressure | null }> {
  if (sweeping || parkables.size === 0) return { parked: [], pressure: null };
  sweeping = true;
  try {
    // First, for every rule below: who waits on a heavy step (field 2026-12-24).
    const onStep = await noteHeavySteps(deps);
    // The done-child backstop (orchestration plan r5 D13): a Super Agent's DELEGATED child idle
    // this long has handed in its result; it is parked whatever the load, by the same primitive
    // (so this, the pressure policy and `super end` never fight). Not behind the load switch:
    // it is the super's own housekeeping, not the owner's "park under load" setting.
    await parkDoneChildren(deps.now(), deps.activity);
    if (!deps.enabled()) return { parked: [], pressure: null };
    const facts = await deps.readFacts();
    const forced = forcedPressure();
    const pressure = forced ? { level: forced, deficitGb: Infinity, limits: ['swap' as const] } : parkPressure(facts);
    // No pressure: only chats idle past LONG_IDLE_MS, and never a terminal (it can hold a shell job).
    const longIdle = pressure.level === 'none';
    const now = deps.now();
    const minIdle = longIdle ? LONG_IDLE_MS : parkIdleOverrideMs() ?? minIdleFor(pressure.level);
    const pick = { minIdleMs: minIdle, focusGraceMs: parkFocusGraceMs() };
    const all = [...parkables.values()].filter((p) => !longIdle || p.kind === 'chat');
    const policy: ParkPressure = longIdle ? { level: 'soft', deficitGb: Infinity, limits: [] } : pressure;
    // The last guards, read only for the ones the policy would pick: a transcript (or a
    // sub-agent's) written inside the idle window, and a terminal with a shell descendant.
    const picked = pickChatsToPark(all.map(candidateOf), { ...policy, deficitGb: Infinity }, now, pick);
    const terminalPids = picked.map((id) => parkables.get(id)).filter((p): p is Parkable => p?.kind === 'terminal' && !!p.pid).map((p) => p.pid!);
    let shellBusy = new Set<number>();
    if (terminalPids.length) {
      try { shellBusy = pidsWithShellDescendant(await deps.ps(), terminalPids); } catch { shellBusy = new Set(terminalPids); }
    }
    const quietEnough = (id: string): boolean => {
      const p = parkables.get(id);
      if (!p) return false;
      // Not started yet: kept (the never-park-unstarted note above parkDoneChildren).
      // A Super's child only: an empty tab the owner opened and never typed in loses nothing.
      if (isDelegatedSuperChild(p.id) && p.unstarted?.()) return false;
      const act = deps.activity(p);
      if (p.kind === 'terminal') {
        // A terminal has no roster: unknown is kept, and so is a sub-agent touched since the
        // last turn started (it may still be running in the background).
        if (!p.pid || shellBusy.has(p.pid) || !act.readable) return false;
        if (act.subagentAt > 0 && act.subagentAt >= (p.lastTurnStartedAt?.() ?? 0)) return false;
      }
      return now - act.at >= minIdle;
    };
    const clear = new Set(picked.filter(quietEnough));
    const order = pickChatsToPark(all.filter((p) => clear.has(p.id)).map(candidateOf), policy, now, pick);
    const diskOnly = pressure.limits.length > 0 && pressure.limits.every((l) => l === 'disk');
    const reason = longIdle ? 'long-idle' : diskOnly ? 'machine-disk' : pressure.level === 'hard' ? 'machine-hard' : 'machine';
    const parked: string[] = [];
    for (const id of order) {
      const outcome = await parkChat(id, reason, {}, longIdle ? NO_PRESSURE_CONTEXT : { pressure: pressure.level }).catch((): ParkOutcome => 'refused');
      if (outcome === 'parked' || outcome === 'drained') parked.push(id);
    }
    // Nothing else left to free and macOS itself calls memory critical: the longest-waiting child
    // on a heavy step goes, one a sweep (one whose window refuses, a draft say, is passed over). Its step may go on without it; its Super hears both.
    if (!parked.length && !longIdle && deps.critical && await deps.critical().catch(() => false)) {
      const waiters = pickChatsToPark(all.filter((p) => onStep.has(p.id) && p.heavy?.waiting()).map(candidateOf), { ...policy, deficitGb: Infinity }, now, { ...pick, critical: true });
      for (const id of waiters.filter(quietEnough)) {
        const outcome = await parkChat(id, 'memory-critical', { overShells: true }, { pressure: pressure.level, critical: true }).catch((): ParkOutcome => 'refused');
        if (outcome === 'parked' || outcome === 'drained') { parked.push(id); break; }
      }
    }
    if (parked.length && longIdle) console.log(`[chat-park] ${parked.length} chat(s) idle ${LONG_IDLE_MS / 3_600_000} h+ parked (their MCP servers end with them)`);
    else if (parked.length) deps.notice(parked.length, pressure);
    return { parked, pressure };
  } finally {
    sweeping = false;
  }
}

/** Tests only. The parked-tabs mirror is memory only unless a test names a file. */
export function _resetChatParkForTests(deps: SweepDeps | null = null, opts: { parkedFile?: string } = {}): void {
  parkables.clear();
  parkedAt = null;
  parkedFileOverride = opts.parkedFile ?? null;
  if (sweepTimer) { clearInterval(sweepTimer); sweepTimer = null; }
  sweepDeps = deps;
  sweeping = false;
}

/** Tests only: is the sweep timer armed? */
export function _sweepArmedForTests(): boolean {
  return sweepTimer !== null;
}
