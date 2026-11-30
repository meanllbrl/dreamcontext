/**
 * The Gemini adapter (plan gemini-esitlik C1): the Antigravity agent behind the contract. Its
 * registry id is `gemini`; stored data keeps `antigravity`, mapped once here (`storedIds`, D2).
 *
 * - accounts / models: the existing account register and the runtime's own model catalogue
 *   (`antigravity-models.ts`, per account, D14), with live capacity marks merged in (C5).
 * - runHeadless: `dreamcontext t3-run --tool antigravity` on the T3 stdio bridge (`toolRunArgs`),
 *   with the start receipt read from the run's stderr (`{"dc_receipt": "<thread>"}`) as soon as the
 *   thread is known. A capacity refusal that ran no tool climbs the D6 ladder (core) on the same
 *   account; one that ran a tool stops and says what ran.
 * - permissions.map: the policy is handed in by core; Gemini runs in its native mode in which the
 *   agent asks the bridge for every edit and command (D10), so only a full Bypass policy maps to
 *   `bypassPermissions` and everything else to `default`. It never computes a policy.
 */
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { readAntigravityCatalog } from '../../../antigravity-models.js';
import { INSTANCE_PRIMARY_ID, listInstanceAccounts } from '../../../instance-accounts.js';
import { toolModelOf, toolRunArgs, type HeadlessSurface } from '../../../t3-bridge/headless-envelope.js';
import { bridgeNode } from '../../../t3-bridge/node-floor.js';
import type {
  AccountInfo, AgentAdapter, CapabilitiesFile, FallbackFrame, HeadlessChild, HeadlessRequest, HeadlessRun, ModelInfo, NeutralResult, Outcome, SurfacePolicy,
} from '../../contract.js';
import { STOP_GRACE_MS, stoppedText } from '../../contract.js';
import { encodeSurfaceSpec } from '../../core/policy-for-spec.js';
import { liveCapacityMarks } from '../../core/capacity.js';
import { capacityStep, defaultSentId } from '../../core/fallback.js';
import capabilitiesJson from './capabilities.json' with { type: 'json' };
import { geminiHistory } from './history.js';
import { classifyGemini } from './outcome.js';
import { geminiText } from './text.js';

export const GEMINI_ID = 'gemini';
/** The id stored data and the bridge use for this tool. */
export const GEMINI_STORED_ID = 'antigravity';

/** D6: Google's own families, first tried first. Any other model the agent lists is never a fallback. */
export const GEMINI_FAMILY_ORDER = ['hydrogen', 'flash'];

const EFFORT_ORDER = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const EFFORT_SUFFIX = new RegExp(`^(.+)-(${EFFORT_ORDER.join('|')})$`);

/** `gemini-4-hydrogen-high` → `{ base: 'gemini-4-hydrogen', effort: 'high' }`; no suffix = no effort. */
export function splitGeminiModel(id: string): { base: string; effort: string | null } {
  const m = EFFORT_SUFFIX.exec(id);
  return m ? { base: m[1]!, effort: m[2]! } : { base: id, effort: null };
}

/** A model's ladder family. Only `gemini-*` ids are Google's own; another vendor's id gets its own name. */
export function geminiFamilyOf(base: string): string {
  const id = base.toLowerCase();
  if (!id.startsWith('gemini-')) return `other:${id.split(/[-_.]/)[0] || 'model'}`;
  if (id.includes('hydrogen')) return 'hydrogen';
  if (id.includes('flash')) return 'flash';
  if (id.includes('pro')) return 'pro';
  return 'gemini';
}

/** The catalogue's flat ids grouped into models with efforts (lowest first), capacity marks merged. */
export function geminiModelsFrom(list: ReadonlyArray<{ id: string; label: string }>, marks: Record<string, number> = {}): ModelInfo[] {
  const out: ModelInfo[] = [];
  for (const m of list) {
    const { base, effort } = splitGeminiModel(m.id);
    let row = out.find((x) => x.id === base);
    if (!row) {
      row = { id: base, label: (effort ? m.label.replace(/\s*\((?:minimal|low|medium|high|xhigh|max)\)\s*$/i, '') : m.label) || base, family: geminiFamilyOf(base), efforts: [] };
      out.push(row);
    }
    if (effort && !row.efforts.some((e) => e.id === effort)) row.efforts.push({ id: effort });
  }
  for (const row of out) {
    row.efforts.sort((a, b) => EFFORT_ORDER.indexOf(a.id) - EFFORT_ORDER.indexOf(b.id));
    for (const e of row.efforts) {
      const until = marks[defaultSentId(row.id, e.id)];
      if (until) e.capacityUntil = until;
    }
  }
  return out;
}

/** Table A's Bypass row with nothing taken away: no read denies, no `denied`, no `write.allow`. */
export function isFullBypass(policy: SurfacePolicy): boolean {
  return policy.read === 'anywhere' && policy.write.scope === 'any' && policy.write.allow.length === 0 && policy.shell.base === 'all'
    && policy.network && policy.mcp && policy.subagents && policy.unlisted === 'allow' && !policy.readDeny && policy.denied.length === 0;
}

/** D10: the equal-or-narrower native mode for a handed-in policy. */
export function geminiModeFor(policy: SurfacePolicy): { mode: string } | { refused: string } {
  return { mode: isFullBypass(policy) ? 'bypassPermissions' : 'default' };
}

/** The S1 exception: an interactive run whose policy is Table A's Bypass row with nothing taken away. */
export function isPlainInteractiveBypass(policy: SurfacePolicy): boolean {
  return policy.run === 'interactive' && isFullBypass(policy);
}

interface RunDoc {
  result: string; isError: boolean; sessionId: string | null; limit: { resetsAtMs?: number | null } | null; capacity: { model?: string } | null; ranTools: string[];
  denials: Array<{ tool: string; input: unknown }>;
}

/** `permission_denials` as the contract's shape (`{ tool_name, tool_input }` on the wire). */
function denialsOf(v: unknown): Array<{ tool: string; input: unknown }> {
  if (!Array.isArray(v)) return [];
  const out: Array<{ tool: string; input: unknown }> = [];
  for (const d of v) {
    if (d && typeof d === 'object' && typeof (d as { tool_name?: unknown }).tool_name === 'string') {
      out.push({ tool: (d as { tool_name: string }).tool_name, input: (d as { tool_input?: unknown }).tool_input ?? {} });
    }
  }
  return out;
}

/** The last JSON document a run printed (a login shell can print before it). */
export function readGeminiRunDocument(stdout: string): RunDoc | null {
  const t = stdout.trim();
  for (let i = t.indexOf('{'); i !== -1; i = t.indexOf('{', i + 1)) {
    try {
      const d = JSON.parse(t.slice(i)) as Record<string, unknown>;
      if (!d || typeof d !== 'object') continue;
      return {
        result: typeof d.result === 'string' ? d.result : '',
        isError: d.is_error === true,
        sessionId: typeof d.session_id === 'string' && d.session_id ? d.session_id : null,
        limit: d.dc_limit && typeof d.dc_limit === 'object' ? d.dc_limit as { resetsAtMs?: number | null } : null,
        capacity: d.dc_capacity && typeof d.dc_capacity === 'object' ? d.dc_capacity as { model?: string } : null,
        ranTools: Array.isArray(d.dc_ran_tools) ? (d.dc_ran_tools as unknown[]).filter((x): x is string => typeof x === 'string') : [],
        denials: denialsOf(d.permission_denials),
      };
    } catch { /* not the start of the document */ }
  }
  return null;
}

/** The thread id a run announced on stderr, as soon as it knew it. */
export function receiptFrom(stderr: string): string | null {
  for (const line of stderr.split('\n')) {
    const t = line.trim();
    if (!t.startsWith('{"dc_receipt"')) continue;
    try {
      const v = (JSON.parse(t) as { dc_receipt?: unknown }).dc_receipt;
      if (typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(v)) return v;
    } catch { /* a torn line */ }
  }
  return null;
}

/** A finished run's outcome: the run's own marks first, then the classifier. */
export function outcomeOfDoc(doc: RunDoc | null, code: number | null, stderr: string, model: string): Outcome {
  if (doc?.capacity) return { kind: 'capacity', model: doc.capacity.model || model };
  if (doc?.limit) return { kind: 'limit', resetsAt: typeof doc.limit.resetsAtMs === 'number' ? doc.limit.resetsAtMs : null };
  return classifyGemini({ text: doc?.result ?? '', exitCode: doc ? (doc.isError ? code || 1 : 0) : code, stderr: stderr.slice(-4000), model });
}

export interface GeminiRunDeps {
  node?: string | null;
  cli?: string;
  /** Tests: stands in for one `t3-run` child. `onSpawn` reports its pid (absent = no process to stop). */
  runOnce?: (args: string[], o: { cwd: string; env: NodeJS.ProcessEnv; onStderr: (s: string) => void; onSpawn?: (pid: number) => void }) => Promise<{ stdout: string; stderr: string; code: number | null }>;
  models?: (account: string) => Promise<ModelInfo[]>;
  home?: string;
  /** Tests: stands in for the group signal (`process.kill(-pgid, sig)`). */
  kill?: (pid: number, signal: NodeJS.Signals) => void;
}

const MAX_RUNGS = 6;

/** POSIX: the run leads its own process group, so one signal reaches every process it started. */
const DETACHED = process.platform !== 'win32';

/** Signal a run's whole group (its pid on Windows, which has no groups). Never throws. */
export function signalRunGroup(pid: number, signal: NodeJS.Signals, kill: (pid: number, signal: NodeJS.Signals) => void = (p, sg) => { process.kill(p, sg); }): void {
  if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) return;
  try { kill(DETACHED ? -pid : pid, signal); } catch { /* ESRCH: already gone */ }
}

function spawnOnce(node: string, args: string[], o: { cwd: string; env: NodeJS.ProcessEnv; onStderr: (s: string) => void; onSpawn?: (pid: number) => void }): Promise<{ stdout: string; stderr: string; code: number | null }> {
  return new Promise((resolve) => {
    const child = spawn(node, args, { cwd: o.cwd, env: o.env, stdio: ['ignore', 'pipe', 'pipe'], detached: DETACHED });
    if (typeof child.pid === 'number') o.onSpawn?.(child.pid);
    let out = '';
    let err = '';
    child.stdout?.on('data', (d: Buffer) => { out += d.toString(); });
    child.stderr?.on('data', (d: Buffer) => { err += d.toString(); o.onStderr(err); });
    child.on('error', (e) => resolve({ stdout: out, stderr: `${err}\n${String(e)}`, code: 1 }));
    child.on('close', (code) => resolve({ stdout: out, stderr: err, code }));
  });
}

/**
 * The `t3-run` argv of one rung: the surface's flags, then `--surface-spec` (P2: the run's whole
 * spec, so `t3-run` derives the policy of THIS launch, a review step's or a board agent's, never
 * the surface's work row), then `--extra-root` last, since it takes every value after it.
 */
export function geminiRunArgs(req: HeadlessRequest, o: { model: string; resume: string | null }): string[] {
  const args = toolRunArgs({
    surface: req.spec.surface as HeadlessSurface, prompt: req.prompt, tool: 'antigravity', model: o.model || null, effort: req.effort ?? null,
    account: req.account ?? null, resume: o.resume,
  });
  args.push('--surface-spec', encodeSurfaceSpec(req.spec));
  const roots = req.spec.addDirs ?? [];
  if (roots.length) args.push('--extra-root', ...roots);
  return args;
}

/** One headless Gemini turn, with the D6 capacity ladder on the same account. */
export function runGeminiHeadless(req: HeadlessRequest, deps: GeminiRunDeps = {}): HeadlessRun {
  let resolveReceipt!: (r: { sessionId: string }) => void;
  let rejectReceipt!: (e: Error) => void;
  let received = false;
  /** The session the receipt named: the one the caller records and resumes (D12). */
  let receiptId: string | null = null;
  const receipt = new Promise<{ sessionId: string }>((res, rej) => { resolveReceipt = res; rejectReceipt = rej; });
  receipt.catch(() => undefined);
  const receive = (id: string | null): void => { if (id && !received) { received = true; receiptId = id; resolveReceipt({ sessionId: id }); } };
  // P1: the first rung's process is the run's `child`; `stop` reaches whichever rung is running.
  let resolveChild!: (c: HeadlessChild | null) => void;
  const child = new Promise<HeadlessChild | null>((res) => { resolveChild = res; });
  let current: number | null = null;
  let stopped: string | null = null;
  let killTimer: ReturnType<typeof setTimeout> | null = null;
  const kill = deps.kill;
  const onSpawn = (pid: number): void => {
    current = pid;
    resolveChild({ pid, pgid: DETACHED ? pid : null });
    // A stop that landed between rungs reaches the next rung the moment it exists.
    if (stopped !== null) signalRunGroup(pid, 'SIGKILL', kill);
  };
  const stop = (reason?: string): void => {
    if (stopped !== null) return;
    stopped = reason || 'stopped';
    const pid = current;
    if (pid === null) return;
    signalRunGroup(pid, 'SIGTERM', kill);
    killTimer = setTimeout(() => { signalRunGroup(pid, 'SIGKILL', kill); }, STOP_GRACE_MS);
    killTimer.unref?.();
  };
  const settle = (r: NeutralResult): NeutralResult => {
    resolveChild(null);
    receive(r.sessionId);
    if (!received) rejectReceipt(new Error(r.outcome.kind === 'error' ? r.outcome.text : 'Gemini gave no session id.'));
    return r;
  };
  const stoppedResult = (sessionId: string | null): NeutralResult => settle({ ok: false, sessionId, text: '', outcome: { kind: 'error', text: stoppedText(stopped ?? undefined) } });
  const fail = (text: string): HeadlessRun => ({ receipt, child, stop, result: Promise.resolve(settle({ ok: false, sessionId: null, text: '', outcome: { kind: 'error', text } })) });
  const surface = req.spec.surface;
  const cell = (capabilitiesJson as unknown as CapabilitiesFile).surfaces[surface];
  if (!cell || !('mode' in cell) || !cell.mode) return fail(cell && cell.state === 'no' ? cell.why : `${surface} is not a headless surface on Gemini.`);
  if (req.fork) return fail('prompt cache yok; taze builder');
  const node = deps.node === undefined ? bridgeNode() : deps.node;
  const cli = deps.cli ?? (process.env.DREAMCONTEXT_CLI || process.argv[1] || '');
  if (!deps.runOnce && (!node || !cli)) return fail('Gemini needs Node 22.16 or newer on this Mac.');
  const account = req.account || INSTANCE_PRIMARY_ID;
  // S2: a headless run never carries the window's key; the surface policy is t3-run's own to set.
  const env: NodeJS.ProcessEnv = { ...(req.env ?? process.env) };
  delete env.DREAMCONTEXT_WINDOW_TOKEN;
  delete env.DREAMCONTEXT_WINDOW_URL;
  const run = deps.runOnce ?? ((args, o) => spawnOnce(node!, [cli, ...args], o));
  const modelsOf = deps.models ?? ((acct: string) => geminiAdapter.models(acct));

  const result = (async (): Promise<NeutralResult> => {
    let model = toolModelOf(req.model) ?? '';
    let resume = req.resume ?? null;
    const tried = new Set<string>();
    let fallback: FallbackFrame | undefined;
    const ranTools: string[] = [];
    const denials: Array<{ tool: string; input: unknown }> = [];
    {
      for (let rung = 0; rung < MAX_RUNGS; rung += 1) {
        if (stopped !== null) return stoppedResult(receiptId);
        tried.add(model);
        const args = geminiRunArgs(req, { model, resume });
        const r = await run(args, { cwd: req.cwd, env, onStderr: (s) => receive(receiptFrom(s)), onSpawn });
        current = null;
        const doc = readGeminiRunDocument(r.stdout);
        receive(receiptFrom(r.stderr) ?? doc?.sessionId ?? null);
        for (const t of doc?.ranTools ?? []) if (!ranTools.includes(t)) ranTools.push(t);
        denials.push(...(doc?.denials ?? []));
        if (stopped !== null) return stoppedResult(doc?.sessionId ?? receiptId);
        const outcome = outcomeOfDoc(doc, r.code, r.stderr, model);
        const done = (): NeutralResult => settle({
          ok: outcome.kind === 'success', sessionId: doc?.sessionId ?? null, text: doc?.result ?? '', outcome, exitCode: r.code,
          ranTools: [...ranTools], costUsd: null, denials: [...denials], ...(fallback ? { fallback } : {}),
        });
        if (outcome.kind !== 'capacity') return done();
        // D6: the refused model at its effort, then the core ladder over this account's list.
        const refused = splitGeminiModel(outcome.model || model);
        tried.add(outcome.model || model);
        // A rung this run already tried counts as marked, whether or not the mark reached the file.
        const listed = await modelsOf(account).catch(() => [] as ModelInfo[]);
        const models = listed.map((m) => ({ ...m, efforts: m.efforts.map((e) => (tried.has(defaultSentId(m.id, e.id)) ? { ...e, capacityUntil: Number.MAX_SAFE_INTEGER } : e)) }));
        const step = capacityStep({
          tool: GEMINI_ID, account, model: refused.base, effort: refused.effort, models,
          familyOrder: GEMINI_FAMILY_ORDER, ranTools: doc?.ranTools ?? [], ...(deps.home ? { home: deps.home } : {}),
        });
        fallback = step.frame;
        const next = step.next ? defaultSentId(step.next.model, step.next.effort) : null;
        if (!next || tried.has(next)) return done();
        // A retry is the same turn again in the SAME thread, on the next rung: the refused turn ran
        // no tool, so the thread holds no work, and the session the receipt named is the one that
        // answers (receipt and result agree). No thread known yet = the caller's own resume, if any.
        model = next;
        resume = receiptId ?? doc?.sessionId ?? req.resume ?? null;
      }
      return settle({ ok: false, sessionId: null, text: '', outcome: { kind: 'capacity', model }, ranTools: [...ranTools], ...(fallback ? { fallback } : {}) });
    }
  })();
  return { receipt, result, child, stop };
}

export const geminiAdapter: AgentAdapter = {
  id: GEMINI_ID,
  label: 'Gemini',
  vendor: 'Google',
  storedIds: [GEMINI_STORED_ID],
  capabilities: capabilitiesJson as unknown as CapabilitiesFile,
  async accounts(): Promise<AccountInfo[]> {
    let list: ReturnType<typeof listInstanceAccounts> = [];
    try { list = listInstanceAccounts('antigravity', homedir()); } catch { return []; }
    // No emails on the wire (C5): the id is the label.
    return list.map((a) => ({ id: a.id, label: a.primary ? 'Ana hesap' : a.id, current: a.preferred, signedIn: a.signedIn }));
  },
  async models(account?: string): Promise<ModelInfo[]> {
    const home = homedir();
    let listed: ReadonlyArray<{ id: string; label: string }> = [];
    try { listed = readAntigravityCatalog(home)?.models ?? []; } catch { listed = []; }
    let acct = account;
    if (!acct) {
      try { acct = listInstanceAccounts('antigravity', home).find((a) => a.preferred)?.id; } catch { acct = undefined; }
    }
    let marks: Record<string, number> = {};
    try { marks = liveCapacityMarks(GEMINI_ID, acct || INSTANCE_PRIMARY_ID, { home }); } catch { marks = {}; }
    return geminiModelsFrom(listed, marks);
  },
  familyOrder: GEMINI_FAMILY_ORDER,
  runHeadless: (req) => runGeminiHeadless(req),
  classify: (input) => classifyGemini(input),
  history: geminiHistory,
  permissions: { map: (policy) => geminiModeFor(policy) },
  text: (s) => geminiText(s),
};
