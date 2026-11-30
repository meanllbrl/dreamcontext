/**
 * `runHeadless` for Claude (C1 row 6, D8, D12): `claude -p` on our own CLI spawn, its argv
 * byte-identical to what the surface's launch site builds today (its builder, never an argv a
 * caller hands in), its session id pinned with
 * `--session-id` before the first turn so the receipt resolves at once.
 *
 * The spawn itself is the launcher's (`claude-launch.ts`, plan tahta-uyku-kopya D12): every start
 * of Claude is an entry of `CLAUDE_LAUNCH_SITES`, and the sweep test reds a launcher call that has
 * none. This file is not an entry in W1, so it never names the launcher: the executor is handed in
 * (`setClaudeHeadlessExec`) by a launch site that already is one (W2 wires the runner's
 * `executeClaudeDetached`). With none set, a run ends at once with that reason and starts nothing.
 */
import { randomUUID } from 'node:crypto';
import type { HeadlessChild, HeadlessRequest, HeadlessRun, NeutralResult, Outcome } from '../../contract.js';
import { stoppedText } from '../../contract.js';
import { assertNotAppChat } from '../../../apps/chat-store.js';
import { classifyClaude } from './outcome.js';
import { claudeSurfaceArgv } from './surface-argv.js';

export interface ClaudeExecResult { exitCode: number | null; stdout: string; stderrTail?: string; timedOut?: boolean }
/**
 * Runs `claude <argv>` in `cwd` through the launcher (kind `flag`, detached in its own process
 * group, as `executeClaudeDetached` does), and waits for it. P1: `onChild` is called with the
 * process the moment it exists; an abort on `signal` kills its whole group (SIGTERM, then SIGKILL
 * after the grace), and the promise still resolves.
 */
export type ClaudeHeadlessExec = (argv: string[], o: {
  cwd: string; env?: NodeJS.ProcessEnv; account?: string;
  onChild?: (c: HeadlessChild) => void; signal?: AbortSignal;
}) => Promise<ClaudeExecResult>;

let exec: ClaudeHeadlessExec | null = null;

/** Wires the executor (a `CLAUDE_LAUNCH_SITES` entry's spawn); `null` unwires it (tests). */
export function setClaudeHeadlessExec(fn: ClaudeHeadlessExec | null): void {
  exec = fn;
}

export const NO_CLAUDE_EXEC = 'Claude headless runs are not wired to a launch site yet (W2).';

const valueOf = (argv: readonly string[], flag: string): string | null => {
  const i = argv.indexOf(flag);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1]! : null;
};

/**
 * The argv one request runs: ALWAYS the surface's own builder (`claudeSurfaceArgv`), the same argv
 * `policyForSpec` computes the surface policy from, so what runs can never diverge from the policy
 * judged for it. No caller hands an argv in. Only flags that carry no permission (D18) are added
 * after it: `--model`, `--effort` and `--session-id`. A fork of a builder forks `req.resume`.
 * A request with neither a session flag nor a resume gets `--session-id <new>`, so the receipt is
 * known before the turn.
 */
export function claudeHeadlessArgv(req: HeadlessRequest, newId: () => string = randomUUID): { argv: string[]; sessionId: string } {
  const fresh = newId();
  // An app conversation runs only in its envelope: a headless resume or fork of one is refused
  // here, the one place every adapter-run Claude resume passes (runner, builders, verdicts).
  if (req.resume) assertNotAppChat(req.resume);
  const sessionId = req.fork || !req.resume ? fresh : req.resume;
  const spec = req.fork && req.resume ? { ...req.spec, extra: { ...(req.spec.extra ?? {}), forkFrom: req.resume } } : req.spec;
  const argv = claudeSurfaceArgv(spec, { prompt: req.prompt, sessionId });
  if (req.model && !argv.includes('--model')) argv.push('--model', req.model);
  if (req.effort && !argv.includes('--effort')) argv.push('--effort', req.effort);
  const pinned = valueOf(argv, '--session-id');
  if (pinned) return { argv, sessionId: pinned };
  const resumed = valueOf(argv, '--resume');
  if (resumed && !argv.includes('--fork-session')) return { argv, sessionId: resumed };
  return { argv: [...argv, '--session-id', fresh], sessionId: fresh };
}

/** The `claude -p --output-format json` document: the last JSON object on stdout. */
export function readClaudeDocument(stdout: string): { result: string; isError: boolean; sessionId: string | null; costUsd?: number | null } | null {
  const t = stdout.trim();
  for (let i = t.indexOf('{'); i !== -1; i = t.indexOf('{', i + 1)) {
    try {
      const d = JSON.parse(t.slice(i)) as { result?: unknown; is_error?: unknown; session_id?: unknown; total_cost_usd?: unknown };
      if (d && typeof d === 'object') {
        return {
          result: typeof d.result === 'string' ? d.result : '', isError: d.is_error === true, sessionId: typeof d.session_id === 'string' && d.session_id ? d.session_id : null,
          ...(typeof d.total_cost_usd === 'number' ? { costUsd: d.total_cost_usd } : {}),
        };
      }
    } catch { /* not the start of the document */ }
  }
  return null;
}

export function runClaudeHeadless(req: HeadlessRequest, o: { exec?: ClaudeHeadlessExec | null; newId?: () => string } = {}): HeadlessRun {
  const run = o.exec !== undefined ? o.exec : exec;
  let resolveChild!: (c: HeadlessChild | null) => void;
  const child = new Promise<HeadlessChild | null>((res) => { resolveChild = res; });
  const abort = new AbortController();
  let stopped: string | null = null;
  // P1: the exec kills the group on abort; before a process exists, nothing starts.
  const stop = (reason?: string): void => {
    if (stopped !== null) return;
    stopped = reason || 'stopped';
    abort.abort(stopped);
  };
  let planned: { argv: string[]; sessionId: string };
  try {
    planned = claudeHeadlessArgv(req, o.newId);
  } catch (e) {
    const text = e instanceof Error ? e.message : String(e);
    const receipt = Promise.reject(new Error(text));
    receipt.catch(() => undefined);
    resolveChild(null);
    return { receipt, child, stop, result: Promise.resolve({ ok: false, sessionId: null, text: '', outcome: { kind: 'error', text } }) };
  }
  // Claude pins the id before the turn: the receipt is known now.
  const receipt = Promise.resolve({ sessionId: planned.sessionId });
  if (!run) {
    resolveChild(null);
    return { receipt, child, stop, result: Promise.resolve({ ok: false, sessionId: planned.sessionId, text: '', outcome: { kind: 'error', text: NO_CLAUDE_EXEC } }) };
  }
  // S2: a headless run never carries the window's key.
  const env: NodeJS.ProcessEnv = { ...(req.env ?? process.env) };
  delete env.DREAMCONTEXT_WINDOW_TOKEN;
  delete env.DREAMCONTEXT_WINDOW_URL;
  const stoppedResult = (): NeutralResult => ({ ok: false, sessionId: planned.sessionId, text: '', outcome: { kind: 'error', text: stoppedText(stopped ?? undefined) } });
  const result = run(planned.argv, {
    cwd: req.cwd, env, ...(req.account ? { account: req.account } : {}),
    onChild: (c) => resolveChild(c), signal: abort.signal,
  }).then((r): NeutralResult => {
    resolveChild(null);
    if (stopped !== null) return stoppedResult();
    const doc = readClaudeDocument(r.stdout);
    const text = doc?.result ?? '';
    const outcome: Outcome = r.timedOut
      ? { kind: 'error', text: 'Claude did not finish in time.' }
      : classifyClaude({ text, exitCode: doc ? (doc.isError ? r.exitCode || 1 : 0) : r.exitCode, ...(r.stderrTail ? { stderr: r.stderrTail } : {}), ...(req.model ? { model: req.model } : {}) });
    return { ok: outcome.kind === 'success', sessionId: doc?.sessionId ?? planned.sessionId, text, outcome, exitCode: r.exitCode, ...(doc?.costUsd != null ? { costUsd: doc.costUsd } : {}) };
  }, (e: unknown): NeutralResult => {
    resolveChild(null);
    return stopped !== null ? stoppedResult() : { ok: false, sessionId: planned.sessionId, text: '', outcome: { kind: 'error', text: e instanceof Error ? e.message : String(e) } };
  });
  return { receipt, child, stop, result };
}
