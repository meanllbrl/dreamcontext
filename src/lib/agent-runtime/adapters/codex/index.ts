/**
 * The Codex adapter (plan gemini-esitlik D7): today's Codex behaviour relocated behind the
 * contract, with today's states and no upgrade. A headless turn is `dreamcontext t3-run` on the
 * T3 stdio bridge, exactly as the runners start it now (`codexRunArgs`); its surface envelope is
 * still `HEADLESS_ENVELOPES`' Codex column, which this adapter's `capabilities.json` holds.
 *
 * The adapter receives its surface policy from core and computes none (C1): `permissions.map`
 * only narrows a given policy to a Codex sandbox mode, or refuses it.
 */
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { listCodexAccounts } from '../../../codex-accounts.js';
import { codexModelOf, codexRunArgs, envelopeRefusal, type HeadlessSurface } from '../../../t3-bridge/headless-envelope.js';
import { bridgeNode } from '../../../t3-bridge/node-floor.js';
import { codexCachedModels } from '../../../t3-bridge/registry.js';
import type {
  AccountInfo, AgentAdapter, CapabilitiesFile, HeadlessChild, HeadlessRequest, HeadlessRun, ModelInfo, NeutralResult, Outcome, SurfacePolicy,
} from '../../contract.js';
import { STOP_GRACE_MS, stoppedText } from '../../contract.js';
import { isWholeRefusal } from '../../core/outcome.js';
import { encodeSurfaceSpec } from '../../core/policy-for-spec.js';
import capabilitiesJson from './capabilities.json' with { type: 'json' };
import { codexHistory } from './history.js';
import { CODEX_SUPER_ESCALATION_LINE, codexText } from './text.js';
import { codexModeFor, codexTakesPolicy } from './verbs.js';

const HEADLESS_SURFACES: readonly HeadlessSurface[] = [
  'automation', 'agent', 'light', 'verdict', 'sleep', 'super-child', 'board-agent', 'task-step',
  'approval-question', 'builder', 'peer', 'ask', 'ask-write', 'board-quick',
];

/** Codex's own limit sentence, as the whole reply ("You've hit your usage limit …"). */
export const CODEX_LIMIT_RE = /\s*(?:■\s*)?you'?ve hit your usage limit\b/i;
/** Signed out, as the whole reply or the failure text. */
export const CODEX_SIGNED_OUT_RE = /\s*(?:not (?:signed|logged) in\b|unauthorized\b|401\b|please (?:sign|log) in\b)/i;

export function classifyCodex(input: { text: string; exitCode?: number | null; stderr?: string; model?: string }): Outcome {
  const text = (input.text ?? '').trim();
  if (isWholeRefusal(text, CODEX_LIMIT_RE) || (input.exitCode && /\bhit your usage limit\b/i.test(input.stderr ?? '') && !text)) return { kind: 'limit', resetsAt: null };
  if (isWholeRefusal(text, CODEX_SIGNED_OUT_RE)) return { kind: 'signed-out' };
  if (input.exitCode !== undefined && input.exitCode !== null && input.exitCode !== 0) {
    return { kind: 'error', text: text || (input.stderr ?? '').trim() || `Codex exited with ${input.exitCode}.` };
  }
  return { kind: 'success' };
}

/** D3 (plan codex-her-yerde): the Codex mode of a policy start, or its refusal (`verbs.ts`). */
export { CODEX_SUPER_ESCALATION_LINE };
export { codexModeFor, codexTakesPolicy };

interface CodexRunDoc {
  result: string; isError: boolean; sessionId: string | null; dcLimit: { resetsAtMs?: number | null } | null;
  costUsd: number | null; denials: Array<{ tool: string; input: unknown }>; turns: number | null;
}

/** The last JSON document a run printed (a login shell can print before it). */
export function readRunDocument(stdout: string): CodexRunDoc | null {
  const t = stdout.trim();
  for (let i = t.indexOf('{'); i !== -1; i = t.indexOf('{', i + 1)) {
    try {
      const d = JSON.parse(t.slice(i)) as { result?: unknown; is_error?: unknown; session_id?: unknown; dc_limit?: unknown; total_cost_usd?: unknown; permission_denials?: unknown; num_turns?: unknown };
      if (d && typeof d === 'object') {
        const denials: Array<{ tool: string; input: unknown }> = [];
        if (Array.isArray(d.permission_denials)) {
          for (const x of d.permission_denials as unknown[]) {
            if (x && typeof x === 'object' && typeof (x as { tool_name?: unknown }).tool_name === 'string') {
              denials.push({ tool: (x as { tool_name: string }).tool_name, input: (x as { tool_input?: unknown }).tool_input ?? {} });
            }
          }
        }
        return {
          result: typeof d.result === 'string' ? d.result : '',
          isError: d.is_error === true,
          sessionId: typeof d.session_id === 'string' && d.session_id ? d.session_id : null,
          dcLimit: d.dc_limit && typeof d.dc_limit === 'object' ? d.dc_limit as { resetsAtMs?: number | null } : null,
          // An estimate at list prices (run.ts `estimateGptCostUsd`): what the runner records as the run's cost.
          costUsd: typeof d.total_cost_usd === 'number' && Number.isFinite(d.total_cost_usd) ? d.total_cost_usd : null,
          denials,
          turns: typeof d.num_turns === 'number' && Number.isFinite(d.num_turns) ? d.num_turns : null,
        };
      }
    } catch { /* not the start of the document */ }
  }
  return null;
}

/** POSIX: the run leads its own process group, so one signal reaches every process it started. */
const DETACHED = process.platform !== 'win32';

function signalGroup(pid: number, signal: NodeJS.Signals, kill: (pid: number, signal: NodeJS.Signals) => void): void {
  if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) return;
  try { kill(DETACHED ? -pid : pid, signal); } catch { /* ESRCH: already gone */ }
}

export interface CodexRunDeps {
  node?: string | null;
  cli?: string;
  /** Tests: stands in for `child_process.spawn`. */
  spawnImpl?: typeof spawn;
  /** Tests: stands in for the group signal. */
  kill?: (pid: number, signal: NodeJS.Signals) => void;
}

/**
 * The `t3-run` argv of a Codex run. A surface that takes the policy (D1: a task step, a builder)
 * names its whole spec (`--surface-spec`), so `t3-run` runs THIS launch's policy (a review step's,
 * a member's level); every other surface's argv is exactly as before. `--extra-root` stays last.
 */
export function codexHeadlessArgs(req: HeadlessRequest, surface: HeadlessSurface): string[] {
  const roots = req.spec.addDirs ?? [];
  const args = codexRunArgs({
    surface, prompt: req.prompt, model: codexModelOf(req.model), effort: req.effort ?? null,
    account: req.account ?? null, resume: req.resume ?? null, extraRoots: codexTakesPolicy({ surface }) ? [] : roots,
  });
  if (!codexTakesPolicy({ surface })) return args;
  args.push('--surface-spec', encodeSurfaceSpec(req.spec));
  if (roots.length) args.push('--extra-root', ...roots);
  return args;
}

/** `dreamcontext t3-run` for one Codex turn: the runners' own spawn, through the adapter. */
export function runCodexHeadless(req: HeadlessRequest, o: CodexRunDeps = {}): HeadlessRun {
  let resolveReceipt!: (r: { sessionId: string }) => void;
  let rejectReceipt!: (e: Error) => void;
  const receipt = new Promise<{ sessionId: string }>((res, rej) => { resolveReceipt = res; rejectReceipt = rej; });
  receipt.catch(() => undefined);
  let resolveChild!: (c: HeadlessChild | null) => void;
  const child = new Promise<HeadlessChild | null>((res) => { resolveChild = res; });
  let pid: number | null = null;
  let stopped: string | null = null;
  const kill = o.kill ?? ((p: number, sg: NodeJS.Signals) => { process.kill(p, sg); });
  // P1: stop the run's whole group, SIGTERM then SIGKILL after the grace; idempotent.
  const stop = (reason?: string): void => {
    if (stopped !== null) return;
    stopped = reason || 'stopped';
    if (pid === null) return;
    const target = pid;
    signalGroup(target, 'SIGTERM', kill);
    setTimeout(() => { signalGroup(target, 'SIGKILL', kill); }, STOP_GRACE_MS).unref?.();
  };
  const settle = (r: NeutralResult): NeutralResult => {
    resolveChild(null);
    if (r.sessionId) resolveReceipt({ sessionId: r.sessionId });
    else rejectReceipt(new Error(r.outcome.kind === 'error' ? r.outcome.text : 'Codex gave no session id.'));
    return r;
  };
  const fail = (text: string): Promise<NeutralResult> => Promise.resolve(settle({ ok: false, sessionId: null, text: '', outcome: { kind: 'error', text } }));
  const refuse = (text: string): HeadlessRun => ({ receipt, child, stop, result: fail(text) });
  const surface = req.spec.surface as HeadlessSurface;
  if (!HEADLESS_SURFACES.includes(surface)) return refuse(`${req.spec.surface} is not a headless surface.`);
  const refusal = envelopeRefusal(surface, 'codex');
  if (refusal) return refuse(refusal);
  if (req.fork) return refuse('Codex fork is not wired: a fresh session starts instead (D7).');
  const node = o.node === undefined ? bridgeNode() : o.node;
  const cli = o.cli ?? (process.env.DREAMCONTEXT_CLI || process.argv[1] || '');
  if (!node || !cli) return refuse('Codex needs Node 22.16 or newer on this Mac.');
  const args = [cli, ...codexHeadlessArgs(req, surface)];
  // S2: a headless run never carries the window's key.
  const env: NodeJS.ProcessEnv = { ...(req.env ?? process.env) };
  delete env.DREAMCONTEXT_WINDOW_TOKEN;
  delete env.DREAMCONTEXT_WINDOW_URL;
  const result = new Promise<NeutralResult>((resolve) => {
    if (stopped !== null) { resolve(settle({ ok: false, sessionId: null, text: '', outcome: { kind: 'error', text: stoppedText(stopped) } })); return; }
    const proc = (o.spawnImpl ?? spawn)(node, args, { cwd: req.cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: DETACHED });
    if (typeof proc.pid === 'number') {
      pid = proc.pid;
      resolveChild({ pid: proc.pid, pgid: DETACHED ? proc.pid : null });
    }
    let out = '';
    let err = '';
    proc.stdout?.on('data', (d: Buffer) => { out += d.toString(); });
    proc.stderr?.on('data', (d: Buffer) => { err += d.toString(); });
    proc.on('error', (e) => resolve(settle({ ok: false, sessionId: null, text: '', outcome: { kind: 'error', text: stopped !== null ? stoppedText(stopped) : String(e) } })));
    proc.on('close', (code) => {
      const doc = readRunDocument(out);
      if (stopped !== null) {
        resolve(settle({ ok: false, sessionId: doc?.sessionId ?? null, text: '', outcome: { kind: 'error', text: stoppedText(stopped) }, exitCode: code }));
        return;
      }
      const text = doc?.result ?? '';
      const outcome: Outcome = doc?.dcLimit
        ? { kind: 'limit', resetsAt: typeof doc.dcLimit.resetsAtMs === 'number' ? doc.dcLimit.resetsAtMs : null }
        : classifyCodex({ text, exitCode: doc ? (doc.isError ? code || 1 : 0) : code, stderr: err.slice(-4000) });
      resolve(settle({
        ok: outcome.kind === 'success', sessionId: doc?.sessionId ?? null, text, outcome, exitCode: code,
        costUsd: doc?.costUsd ?? null, denials: doc?.denials ?? [], turns: doc?.turns ?? null,
      }));
    });
  });
  return { receipt, result, child, stop };
}

export const codexAdapter: AgentAdapter = {
  id: 'codex',
  label: 'Codex',
  vendor: 'OpenAI',
  storedIds: [],
  capabilities: capabilitiesJson as unknown as CapabilitiesFile,
  async accounts(): Promise<AccountInfo[]> {
    let list: ReturnType<typeof listCodexAccounts> = [];
    try { list = listCodexAccounts(homedir()); } catch { return []; }
    // No emails on the wire (C5): the id is the label.
    return list.map((a) => ({ id: a.id, label: a.primary ? 'Ana hesap' : a.id, current: a.preferred, signedIn: a.signedIn }));
  },
  async models(): Promise<ModelInfo[]> {
    let list: ReturnType<typeof codexCachedModels> = [];
    try { list = codexCachedModels(); } catch { return []; }
    return list.map((m) => ({ id: m.id, label: m.label, family: 'gpt', efforts: m.efforts.map((id) => ({ id })) }));
  },
  familyOrder: ['gpt'],
  runHeadless: (req) => runCodexHeadless(req),
  classify: (input) => classifyCodex(input),
  history: codexHistory,
  permissions: { map: (policy) => codexModeFor(policy) },
  takesPolicy: (open) => codexTakesPolicy(open),
  text: (s) => codexText(s),
};
