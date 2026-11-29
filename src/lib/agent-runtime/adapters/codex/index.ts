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
  AccountInfo, AgentAdapter, CapabilitiesFile, HeadlessRequest, HeadlessRun, ModelInfo, NeutralResult, Outcome, SurfacePolicy,
} from '../../contract.js';
import { isWholeRefusal } from '../../core/outcome.js';
import capabilitiesJson from './capabilities.json' with { type: 'json' };
import { codexHistory } from './history.js';
import { codexText } from './text.js';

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

/**
 * The narrowest Codex mode the given policy fits, or a refusal (D10, `crewToolRefusal`'s
 * pattern). Codex can deny no read by path, so a policy with read denies is refused; a policy
 * that writes nothing is Codex `default` (read-only); every other one is `auto` (workspace-write,
 * network off, approvals declined), never full access.
 */
export function codexModeFor(policy: SurfacePolicy): { mode: string } | { refused: string } {
  if (policy.readDeny) return { refused: 'Codex proved no read-denies (S3).' };
  if (policy.write.scope === 'none' && policy.write.allow.length === 0) return { mode: 'default' };
  return { mode: 'auto' };
}

/** The last JSON document a run printed (a login shell can print before it). */
export function readRunDocument(stdout: string): { result: string; isError: boolean; sessionId: string | null; dcLimit: { resetsAtMs?: number | null } | null } | null {
  const t = stdout.trim();
  for (let i = t.indexOf('{'); i !== -1; i = t.indexOf('{', i + 1)) {
    try {
      const d = JSON.parse(t.slice(i)) as { result?: unknown; is_error?: unknown; session_id?: unknown; dc_limit?: unknown };
      if (d && typeof d === 'object') {
        return {
          result: typeof d.result === 'string' ? d.result : '',
          isError: d.is_error === true,
          sessionId: typeof d.session_id === 'string' && d.session_id ? d.session_id : null,
          dcLimit: d.dc_limit && typeof d.dc_limit === 'object' ? d.dc_limit as { resetsAtMs?: number | null } : null,
        };
      }
    } catch { /* not the start of the document */ }
  }
  return null;
}

/** `dreamcontext t3-run` for one Codex turn: the runners' own spawn, through the adapter. */
export function runCodexHeadless(req: HeadlessRequest, o: { node?: string | null; cli?: string } = {}): HeadlessRun {
  let resolveReceipt!: (r: { sessionId: string }) => void;
  let rejectReceipt!: (e: Error) => void;
  const receipt = new Promise<{ sessionId: string }>((res, rej) => { resolveReceipt = res; rejectReceipt = rej; });
  receipt.catch(() => undefined);
  const settle = (r: NeutralResult): NeutralResult => {
    if (r.sessionId) resolveReceipt({ sessionId: r.sessionId });
    else rejectReceipt(new Error(r.outcome.kind === 'error' ? r.outcome.text : 'Codex gave no session id.'));
    return r;
  };
  const fail = (text: string): Promise<NeutralResult> => Promise.resolve(settle({ ok: false, sessionId: null, text: '', outcome: { kind: 'error', text } }));
  const surface = req.spec.surface as HeadlessSurface;
  if (!HEADLESS_SURFACES.includes(surface)) return { receipt, result: fail(`${req.spec.surface} is not a headless surface.`) };
  const refusal = envelopeRefusal(surface, 'codex');
  if (refusal) return { receipt, result: fail(refusal) };
  if (req.fork) return { receipt, result: fail('Codex fork is not wired: a fresh session starts instead (D7).') };
  const node = o.node === undefined ? bridgeNode() : o.node;
  const cli = o.cli ?? (process.env.DREAMCONTEXT_CLI || process.argv[1] || '');
  if (!node || !cli) return { receipt, result: fail('Codex needs Node 22.16 or newer on this Mac.') };
  const args = [cli, ...codexRunArgs({
    surface, prompt: req.prompt, model: codexModelOf(req.model), effort: req.effort ?? null,
    account: req.account ?? null, resume: req.resume ?? null, extraRoots: req.spec.addDirs ?? [],
  })];
  // S2: a headless run never carries the window's key.
  const env: NodeJS.ProcessEnv = { ...(req.env ?? process.env) };
  delete env.DREAMCONTEXT_WINDOW_TOKEN;
  delete env.DREAMCONTEXT_WINDOW_URL;
  const result = new Promise<NeutralResult>((resolve) => {
    const child = spawn(node, args, { cwd: req.cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout?.on('data', (d: Buffer) => { out += d.toString(); });
    child.stderr?.on('data', (d: Buffer) => { err += d.toString(); });
    child.on('error', (e) => resolve(settle({ ok: false, sessionId: null, text: '', outcome: { kind: 'error', text: String(e) } })));
    child.on('close', (code) => {
      const doc = readRunDocument(out);
      const text = doc?.result ?? '';
      const outcome: Outcome = doc?.dcLimit
        ? { kind: 'limit', resetsAt: typeof doc.dcLimit.resetsAtMs === 'number' ? doc.dcLimit.resetsAtMs : null }
        : classifyCodex({ text, exitCode: doc ? (doc.isError ? code || 1 : 0) : code, stderr: err.slice(-4000) });
      resolve(settle({ ok: outcome.kind === 'success', sessionId: doc?.sessionId ?? null, text, outcome, exitCode: code }));
    });
  });
  return { receipt, result };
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
  text: (s) => codexText(s),
};
