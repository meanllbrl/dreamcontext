/**
 * The agent adapter contract (plan gemini-esitlik D1, C1, D18, C5): the one tool-neutral shape
 * every feature talks to. Claude Code, Gemini (the Antigravity agent) and Codex are adapters of
 * it; a new tool is one adapter file set and its tests, with no feature change.
 *
 * Rules this file keeps:
 *  - It imports nothing from `t3-bridge` or the adapters, and names no tool: a tool id is data.
 *  - Types only, plus the D18 short-surface policy, the surface env name and the C5 frame name.
 *  - Feature code imports it through `agent-runtime/index.ts`, never directly.
 */
import { homedir } from 'node:os';
import { join } from 'node:path';
import { realPath } from '../real-path.js';

// ─── Identity and capabilities (C1 rows 1-2) ─────────────────────────────────────

/** A registry id. Data, never a union: feature code holds it and asks the registry. */
export type ToolId = string;

/** One capability's state on one adapter (C1 row 2). `no` and `partial` carry the reason shown to the owner. */
export type CapState =
  | { state: 'yes' }
  | { state: 'partial'; why: string }
  | { state: 'emulated'; how: string }
  | { state: 'no'; why: string };

/** A headless surface's cell: its state plus the native mode it runs in, when it runs. */
export type SurfaceCap = CapState & { mode?: string };

/** The shape of every `adapters/<id>/capabilities.json`. */
export interface CapabilitiesFile {
  capabilities: Record<string, CapState>;
  surfaces: Record<string, SurfaceCap>;
}

export const CAP_STATES = ['yes', 'partial', 'emulated', 'no'] as const;

/** True when `v` is a well-formed {@link CapState} (the reason field present and non-empty where one is due). */
export function isCapState(v: unknown): v is CapState {
  if (!v || typeof v !== 'object') return false;
  const c = v as Record<string, unknown>;
  switch (c.state) {
    case 'yes': return true;
    case 'partial': case 'no': return typeof c.why === 'string' && c.why.trim().length > 0;
    case 'emulated': return typeof c.how === 'string' && c.how.trim().length > 0;
    default: return false;
  }
}

/** True when `v` is a well-formed {@link CapabilitiesFile}. */
export function isCapabilitiesFile(v: unknown): v is CapabilitiesFile {
  if (!v || typeof v !== 'object') return false;
  const f = v as Record<string, unknown>;
  const map = (m: unknown, extra: (x: Record<string, unknown>) => boolean): boolean =>
    !!m && typeof m === 'object' && !Array.isArray(m)
    && Object.values(m as Record<string, unknown>).every((x) => isCapState(x) && extra(x as unknown as Record<string, unknown>));
  return map(f.capabilities, () => true)
    && map(f.surfaces, (x) => x.mode === undefined || (typeof x.mode === 'string' && x.mode.length > 0));
}

/** A capability's state, `no` with a reason when the file does not list it. */
export function capState(file: CapabilitiesFile, name: string): CapState {
  return file.capabilities[name] ?? file.surfaces[name] ?? { state: 'no', why: `${name} is not declared by this tool.` };
}

/** Whether a state lets the capability run at all (`partial` and `emulated` run, with their note). */
export const capRuns = (c: CapState): boolean => c.state !== 'no';

// ─── Surface policy (D18) ─────────────────────────────────────────────────────────

/** Who is there to answer what the policy leaves to `unlisted` (D18 run-kind table). */
export type RunKind = 'interactive' | 'supervised' | 'headless';

/** Credential reads denied by path: whole home folders, single home files, patterns anywhere. Absolute paths. */
export interface ReadDeny { homeDirs: string[]; homeFiles: string[]; anywhere: string[] }

export type DeniedKind = 'write' | 'shell' | 'network' | 'mcp' | 'subagents';

export interface SurfacePolicy {
  surface: string;
  run: RunKind;
  read: 'anywhere' | 'cwd';
  readDeny: ReadDeny | null;
  write: { scope: 'none' | 'roots' | 'any'; allow: string[] };
  extraRoots: string[];
  shell: { base: 'none' | 'reads' | 'all'; allow: string[] };
  network: boolean;
  mcp: boolean;
  subagents: boolean;
  denied: DeniedKind[];
  unlisted: 'deny' | 'ask' | 'allow';
}

/** The env var that carries one surface's policy JSON to the agent's gate (C5). Set only by the bridge and `t3-run`, always overwritten. */
export const SURFACE_ENV = 'DREAMCONTEXT_SURFACE';

/**
 * The bridge's mark of a policy start on a sandboxed tool (plan codex-her-yerde D7): only with it does
 * that tool's Mac-wide gate read {@link SURFACE_ENV}. Set by the bridge next to it, never inherited
 * by a pane the server spawns (`AGENT_SESSION_VARS`).
 */
export const POLICY_GATE_ENV = 'DREAMCONTEXT_POLICY_GATE';

/** The four short read-only surfaces: never derived from Claude's argv, always {@link SHORT_READ_POLICY} (owner's pick). */
export const SHORT_SURFACES = ['ask', 'board-quick', 'approval-question', 'light'] as const;
export type ShortSurface = (typeof SHORT_SURFACES)[number];

/**
 * Mirror of `automations/board-scope.ts` `CREDENTIAL_HOME_DIRS` / `credentialHomeDirs`,
 * `CREDENTIAL_HOME_FILES` and `CREDENTIAL_ANYWHERE` (that module pulls the automation registry,
 * so the contract cannot import it). A drift test in `agent-runtime-history.test.ts` holds the
 * two equal, and `credentialReadDeny` equal to `credentialReadDenies` sorted by shape.
 */
export const CREDENTIAL_HOME_DIRS_MIRROR = [
  '.ssh', '.aws', '.claude', '.dreamcontext', '.config/gh', '.config/gcloud', '.docker', '.gnupg', '.kube', '.azure',
] as const;
export const CREDENTIAL_HOME_DIRS_WIN32_EXTRA = ['AppData/Roaming/GitHub CLI', 'AppData/Roaming/gcloud'] as const;
export const CREDENTIAL_HOME_FILES_MIRROR = ['.claude.json', '.npmrc', '.netrc', '.git-credentials', '.pypirc'] as const;
export const CREDENTIAL_ANYWHERE_MIRROR = ['**/.env*', '**/*.pem', '**/*.key', '**/id_rsa*', '**/id_ed25519*'] as const;

function realHome(home: string): string {
  try { return realPath(home); } catch { return home; }
}

/** Claude's credential read denies for `home`, sorted into the three {@link ReadDeny} lists. */
export function credentialReadDeny(home: string = homedir(), platform: NodeJS.Platform = process.platform): ReadDeny {
  const h = realHome(home);
  const dirs = platform === 'win32' ? [...CREDENTIAL_HOME_DIRS_MIRROR, ...CREDENTIAL_HOME_DIRS_WIN32_EXTRA] : [...CREDENTIAL_HOME_DIRS_MIRROR];
  return {
    homeDirs: dirs.map((d) => join(h, d)),
    homeFiles: CREDENTIAL_HOME_FILES_MIRROR.map((f) => join(h, f)),
    anywhere: [...CREDENTIAL_ANYWHERE_MIRROR],
  };
}

/** D18 source one, for `home`: read the working folder only, minus credentials; nothing else. */
export function shortReadPolicy(home: string = homedir(), surface = 'ask'): SurfacePolicy {
  return {
    surface,
    run: 'headless',
    read: 'cwd',
    readDeny: credentialReadDeny(home),
    write: { scope: 'none', allow: [] },
    extraRoots: [],
    shell: { base: 'none', allow: [] },
    network: false,
    mcp: false,
    subagents: false,
    denied: [],
    unlisted: 'deny',
  };
}

/** D18 source one: the four short surfaces and an unset, malformed or out-of-schema value. */
export const SHORT_READ_POLICY: SurfacePolicy = shortReadPolicy();

// ─── Outcome and the neutral wire (D3, D5, C5) ───────────────────────────────────

/** One adapter classifier's verdict on a turn (D5). */
export type Outcome =
  | { kind: 'success' }
  | { kind: 'limit'; resetsAt: number | null }
  | { kind: 'capacity'; model: string }
  | { kind: 'signed-out' }
  | { kind: 'error'; text: string };

/** The neutral turn wire: today's chat wire (Claude's stream-json shape), one frame. */
export type WireFrame = Record<string, unknown>;

/** The C5 fallback frame. `to: null` = the ladder stopped. */
export interface FallbackFrame {
  type: 'system';
  subtype: 'dc_fallback';
  reason: 'capacity' | 'limit';
  from: { model: string; effort: string | null; account: string | null };
  to: { model: string; effort: string | null; account: string | null } | null;
  ranTools: string[];
}

export const FALLBACK_SUBTYPE = 'dc_fallback';

// ─── Specs, runs, models, accounts ────────────────────────────────────────────────

/** Everything a launch knows about where it runs (D10): the policy is computed from this, never passed in by a caller. */
export interface SurfaceSpec {
  surface: string;
  mode?: string;
  step?: 'work' | 'rework' | 'review';
  level?: string;
  cardLevel?: string;
  boardForm?: 'unattended' | 'conversation';
  isSuper?: boolean;
  superChild?: boolean;
  paneBypass?: boolean;
  cwd: string;
  projectRoot: string;
  addDirs?: string[];
  extra?: Record<string, unknown>;
}

export interface ModelInfo {
  id: string;
  label: string;
  /** The D6 ladder family (`familyOrder`). A model whose family is not in the order is never a fallback. */
  family: string;
  /** Ordered lowest effort first. `capacityUntil` = a live capacity mark (ms), merged in by `models()`. */
  efforts: { id: string; capacityUntil?: number }[];
}

export interface AccountInfo { id: string; label: string; current: boolean; signedIn: boolean }

export interface HeadlessRequest {
  spec: SurfaceSpec;
  prompt: string;
  cwd: string;
  model?: string;
  effort?: string;
  account?: string;
  resume?: string;
  fork?: boolean;
  env?: NodeJS.ProcessEnv;
}

export interface NeutralResult {
  ok: boolean;
  sessionId: string | null;
  text: string;
  outcome: Outcome;
  fallback?: FallbackFrame;
  exitCode?: number | null;
  /** The tools the turn ran, read off the wire by the adapter (D6: such a turn is never retried). */
  ranTools?: string[];
  /** What the turn cost, when the adapter knows (an estimate at list prices on a plan login). */
  costUsd?: number | null;
  /** The calls the run refused (its `permission_denials`), when the adapter saw them. */
  denials?: Array<{ tool: string; input: unknown }>;
  /** The model replies the run wrote, when the adapter knows: more than one means it did work. */
  turns?: number | null;
}

/** The headless run's own process: its pid, and its process group when it leads one. */
export interface HeadlessChild { pid: number; pgid: number | null }

/**
 * D12: the receipt resolves as soon as the session id is known; the registry records on it.
 * P1 (class adapter-run-outlives-its-timeout-and-stop): the adapter starts its process detached in
 * its own process group; `child` resolves once that process exists (null if it never started), and
 * `stop()` kills the whole group (SIGTERM, then SIGKILL after {@link STOP_GRACE_MS}). `stop` is
 * idempotent; after it, `result` resolves with `ok: false` and `outcome: error{'stopped: <reason>'}`.
 */
export interface HeadlessRun {
  receipt: Promise<{ sessionId: string }>;
  result: Promise<NeutralResult>;
  child: Promise<HeadlessChild | null>;
  stop(reason?: string): void;
}

/** P1: how long a stopped run's group has between SIGTERM and SIGKILL. */
export const STOP_GRACE_MS = 3_000;

/** P1: the outcome text of a stopped run. */
export const stoppedText = (reason?: string): string => `stopped: ${reason || 'stopped'}`;

/** Where an adapter's transcripts live, in the neutral history shape (D4). */
export interface HistoryApi {
  /**
   * Folders holding this tool's neutral-JSONL transcripts. A folder may hold `<id>.jsonl` files
   * itself, or one sub-folder per project holding them (Claude's `projects/<slug>/`).
   */
  sources(home: string): string[];
  /** A transcript that records no `cwd`: the folder it ran in (Gemini: the thread registry), or null. */
  cwdOf?(sessionId: string, file: string, home: string): string | null;
  /** A transcript stored in another shape: its neutral JSONL, translated at read time (Codex). */
  translate?(raw: string, file: string): string;
  /**
   * A layout core cannot walk (Codex: `sessions/YYYY/MM/DD/rollout-<ts>-<id>.jsonl`): the
   * transcripts of one source, each with its session id. Core still checks every id and path (S3).
   */
  list?(source: string): Array<{ id: string; path: string }>;
  /** Transcripts a capped listing left out, as one note for `history list` (Codex), or null. */
  dropped?(): string | null;
}

/**
 * A process that speaks the chat's stream-json exactly like `dreamcontext t3-chat` does: user
 * frames in on stdin, system/assistant/result frames out on stdout (P4).
 */
export interface ChatProcess { command: string; args: string[]; env?: Record<string, string> }

/** C1: what a new adapter implements. Rows 5, 9, 11-14, 16-17 are optional members here; their STATE lives in `capabilities.json`. */
export interface AgentAdapter {
  id: ToolId;
  label: string;
  vendor: string;
  /** Other ids stored data may hold for this tool (D2). */
  storedIds: string[];
  capabilities: CapabilitiesFile;
  accounts(): Promise<AccountInfo[]>;
  models(account?: string): Promise<ModelInfo[]>;
  /** D6 ladder: model families, first tried first. */
  familyOrder: string[];
  runHeadless(req: HeadlessRequest): HeadlessRun;
  classify(input: { text: string; exitCode?: number | null; stderr?: string; model?: string }): Outcome;
  history: HistoryApi;
  /** D10: the policy is handed in, computed by core; the adapter maps it to an equal-or-narrower native mode or refuses. */
  permissions: { map(policy: SurfacePolicy): { mode: string } | { refused: string } };
  /** Plan codex-her-yerde D1: a sandboxed tool that takes the surface policy only on some opens says which (absent: never). */
  takesPolicy?(open: { surface: string; memberTab?: boolean; agentCard?: boolean }): boolean;
  /** C1 row 15: tool words in our text, and the D6 notice wording. */
  text(s: string): string;
  /** C1 row 18, the Claude adapter only: the argv its launch site's builder produces for this spec. */
  surfaceArgv?(spec: SurfaceSpec): string[];
  // Optional members wired in later waves.
  /**
   * C1 row 5 (P4): the chat pane's child for this tool. A tool with its own `surfaceArgv` (Claude)
   * or a bridge tool the chat route already starts (`t3-chat`) is never asked. The policy is
   * core's (`policyForSpec`), handed in; the adapter computes none.
   */
  startChat?(spec: SurfaceSpec, o: { cwd: string; policy: SurfacePolicy; model?: string; effort?: string; resume?: string; account?: string }): ChatProcess;
  guards?: unknown;
  cards?: unknown;
  subagents?: unknown;
  skills?: unknown;
  context?: unknown;
  usage?(account?: string): Promise<unknown>;
  price?(model: string, usage: unknown): number | null;
  effort?: unknown;
  compact?: unknown;
}
