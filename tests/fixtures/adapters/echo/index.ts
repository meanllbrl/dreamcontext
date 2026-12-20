/**
 * The echo adapter (plan gemini-esitlik C3): a third tool that exists only in the TEST registry,
 * injected in-process with `setTestAdapters`. No file under `src/` names it, so every feature that
 * runs it proves the contract alone is enough.
 *
 * It is an adapter like the Gemini one, cut to the bone:
 *  - `runHeadless` builds an argv the way the Gemini adapter builds `t3-run`'s (the spec rides as
 *    `--surface-spec <encodeSurfaceSpec(spec)>`), and hands it to {@link echoProcess}, which plays
 *    the run's process in-process: it decodes the spec, asks CORE for the policy
 *    (`policyForSpec`), maps it with the adapter's own `permissions.map`, echoes the prompt, and
 *    writes the turn as a neutral transcript into its history source.
 *  - It computes no policy itself: nothing here reads a mode, a level or an argv flag.
 *  - Its classifier uses core's anchor rule (`isWholeRefusal`).
 *  - `stop` (P1) settles the run as stopped when it comes before the turn ends; there is no OS
 *    process, so `child` is null.
 *  - `startChat` (W4 pin P4) hands the chat server a process, `chat.mjs`, that speaks the chat's
 *    stream-json like `t3-chat` does. The policy it gets is core's (`policyForSpec`), passed in by
 *    the chat server; the adapter only forwards it.
 */
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  capRuns, capState, decodeSurfaceSpec, encodeSurfaceSpec, isWholeRefusal, policyForSpec, projectSlug, stoppedText,
  type AccountInfo, type AgentAdapter, type CapabilitiesFile, type ChatProcess, type HeadlessRequest, type HeadlessRun, type ModelInfo,
  type NeutralResult, type Outcome, type SurfacePolicy, type SurfaceSpec,
} from '../../../../src/lib/agent-runtime/index.js';
import capabilitiesJson from './capabilities.json' with { type: 'json' };

export const ECHO_ID = 'echo';
export const ECHO_CAPABILITIES = capabilitiesJson as unknown as CapabilitiesFile;

/** The echo tool's refusal replies (D5 fixtures): a reply that IS one of these, whole and short. */
export const ECHO_CAPACITY_RE = /ECHO NO CAPACITY FOR ([A-Za-z0-9._-]+)\.?$/;
export const ECHO_LIMIT_RE = /ECHO LIMIT REACHED\.?$/;

/** What one run saw: the spec it was handed, the argv it built, the policy core gave its process. */
export interface EchoSeen {
  req: HeadlessRequest;
  argv: string[];
  spec: SurfaceSpec | null;
  policy: SurfacePolicy | null;
  mode: string | null;
  sessionId: string | null;
}

export interface EchoOptions {
  /** The home its transcripts live under (default: the process's home, read at call time). */
  home?: () => string;
  /** The reply a turn gives (default: an echo of the prompt). A test sets a refusal here. */
  reply?: (prompt: string) => string;
}

export interface EchoHandle {
  adapter: AgentAdapter;
  seen: EchoSeen[];
  /** Every chat pane the chat server opened on it: the spec and what came with it. */
  chats: EchoChat[];
}

/** One `startChat` call. */
export interface EchoChat {
  spec: SurfaceSpec;
  o: { cwd: string; policy: SurfacePolicy; model?: string; effort?: string; resume?: string; account?: string };
  process: ChatProcess;
}

/** The chat process, by absolute path (P4). */
export const ECHO_CHAT_MJS = fileURLToPath(new URL('./chat.mjs', import.meta.url));

const sourceOf = (home: string): string => join(home, '.echo', 'sessions');

/** A neutral transcript line (D4): the Claude-JSONL subset every reader reads. */
function line(o: { type: 'user' | 'assistant'; id: string; cwd: string; content: unknown }): string {
  return JSON.stringify({
    type: o.type, sessionId: o.id, uuid: randomUUID(), timestamp: new Date().toISOString(), cwd: o.cwd, tool: ECHO_ID,
    message: { role: o.type, content: o.content },
  });
}

/**
 * The echo tool's "process": what `t3-run` is to the Gemini adapter. It trusts nothing but the
 * encoded spec it is given, and takes the policy from core.
 */
export function echoProcess(argv: readonly string[], adapter: AgentAdapter, o: { home: string; reply: (p: string) => string }): { doc: Record<string, unknown>; spec: SurfaceSpec | null; policy: SurfacePolicy | null; mode: string | null } {
  const at = argv.indexOf('--surface-spec');
  const spec = at >= 0 ? decodeSurfaceSpec(argv[at + 1]) : null;
  const prompt = (argv.find((a) => a.startsWith('--prompt=')) ?? '--prompt=').slice('--prompt='.length);
  const resume = (() => { const i = argv.indexOf('--resume'); return i >= 0 ? argv[i + 1] ?? '' : ''; })();
  // C1 row 10: the policy comes from core; the adapter only maps it.
  const policy = policyForSpec(spec);
  const mapped = adapter.permissions.map(policy);
  if ('refused' in mapped) return { doc: { type: 'result', is_error: true, result: mapped.refused, session_id: null }, spec, policy, mode: null };
  const cwd = spec?.cwd ?? '';
  const id = resume || `echo-${randomUUID()}`;
  const text = o.reply(prompt);
  const dir = join(sourceOf(o.home), projectSlug(cwd));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, `${id}.jsonl`);
  const lines = [
    line({ type: 'user', id, cwd, content: prompt }),
    line({ type: 'assistant', id, cwd, content: [{ type: 'text', text }] }),
  ].join('\n') + '\n';
  if (resume) appendFileSync(file, lines, { mode: 0o600 });
  else writeFileSync(file, lines, { mode: 0o600 });
  return { doc: { type: 'result', is_error: false, result: text, session_id: id }, spec, policy, mode: mapped.mode };
}

export function classifyEcho(input: { text: string; exitCode?: number | null; stderr?: string }): Outcome {
  if (isWholeRefusal(input.text, ECHO_LIMIT_RE)) return { kind: 'limit', resetsAt: null };
  if (isWholeRefusal(input.text, ECHO_CAPACITY_RE)) {
    const m = ECHO_CAPACITY_RE.exec(input.text.trim());
    return { kind: 'capacity', model: m?.[1] ?? '' };
  }
  if (input.exitCode && input.exitCode !== 0) return { kind: 'error', text: input.stderr || input.text || `exit ${input.exitCode}` };
  return { kind: 'success' };
}

const MODELS: ModelInfo[] = [
  { id: 'echo-big', label: 'Echo Big', family: 'big', efforts: [{ id: 'low' }, { id: 'high' }] },
  { id: 'echo-small', label: 'Echo Small', family: 'small', efforts: [{ id: 'low' }] },
];
const ACCOUNTS: AccountInfo[] = [{ id: 'main', label: 'Main', current: true, signedIn: true }];

export function createEchoAdapter(o: EchoOptions = {}): EchoHandle {
  const seen: EchoSeen[] = [];
  const chats: EchoChat[] = [];
  const homeOf = o.home ?? (() => homedir());
  // A scheduled fire asks for its verdict line (runner RESULT_LINE_CONTRACT): echo follows it like a real agent.
  const reply = o.reply ?? ((p: string) => `# Echo\n\nDone: ${p.split('\n')[0]!.slice(0, 80)}${p.includes('RESULT LINE:') ? '\n\nRUN OK' : ''}`);

  const adapter: AgentAdapter = {
    id: ECHO_ID,
    label: 'Echo',
    vendor: 'Echo Labs',
    storedIds: ['echo-old'],
    capabilities: ECHO_CAPABILITIES,
    accounts: async () => ACCOUNTS.map((a) => ({ ...a })),
    models: async () => MODELS.map((m) => ({ ...m, efforts: m.efforts.map((e) => ({ ...e })) })),
    familyOrder: ['big', 'small'],
    classify: classifyEcho,
    history: { sources: (home: string) => [sourceOf(home)] },
    // The policy is handed in; a mode name per run kind, read-only when it carries read denies.
    permissions: {
      map: (policy: SurfacePolicy) => (policy.readDeny ? { mode: 'echo-read' } : { mode: `echo-${policy.run}` }),
    },
    text: (s: string) => s.replace(/\bthe Agent tool\b/g, 'echo_agent'),

    startChat(spec: SurfaceSpec, o: EchoChat['o']): ChatProcess {
      const proc: ChatProcess = {
        command: process.execPath,
        args: [ECHO_CHAT_MJS, '--policy', JSON.stringify(o.policy), ...(o.resume ? ['--resume', o.resume] : [])],
      };
      chats.push({ spec, o, process: proc });
      return proc;
    },

    runHeadless(req: HeadlessRequest): HeadlessRun {
      const entry: EchoSeen = { req, argv: [], spec: null, policy: null, mode: null, sessionId: null };
      seen.push(entry);
      let settle!: (r: NeutralResult) => void;
      const result = new Promise<NeutralResult>((res) => { settle = res; });
      let gotId!: (r: { sessionId: string }) => void;
      let noId!: (e: Error) => void;
      const receipt = new Promise<{ sessionId: string }>((res, rej) => { gotId = res; noId = rej; });
      receipt.catch(() => undefined);
      let done = false;
      const finish = (r: NeutralResult): void => {
        if (done) return;
        done = true;
        if (r.sessionId) gotId({ sessionId: r.sessionId }); else noId(new Error(r.outcome.kind === 'error' ? r.outcome.text : 'no session'));
        settle(r);
      };
      const refuse = (text: string): HeadlessRun => {
        finish({ ok: false, sessionId: null, text, outcome: { kind: 'error', text } });
        return { receipt, result, child: Promise.resolve(null), stop: () => undefined };
      };
      const cap = capState(adapter.capabilities, req.spec?.surface ?? '');
      if (!capRuns(cap)) return refuse(cap.state === 'no' ? cap.why : 'refused');
      if (req.fork) return refuse('Echo bir test adaptörü: oturum çatallamaz.');
      // The argv the Gemini adapter gives t3-run, with the spec, never a policy.
      const argv = ['echo-run', '--surface-spec', encodeSurfaceSpec(req.spec), `--prompt=${req.prompt}`,
        ...(req.model ? ['--model', req.model] : []), ...(req.resume ? ['--resume', req.resume] : [])];
      entry.argv = argv;
      setImmediate(() => {
        if (done) return;
        try {
          const out = echoProcess(argv, adapter, { home: homeOf(), reply });
          entry.spec = out.spec;
          entry.policy = out.policy;
          entry.mode = out.mode;
          const text = String(out.doc.result ?? '');
          const sessionId = typeof out.doc.session_id === 'string' ? out.doc.session_id : null;
          entry.sessionId = sessionId;
          const outcome = out.doc.is_error ? { kind: 'error' as const, text } : classifyEcho({ text, exitCode: 0 });
          finish({ ok: outcome.kind === 'success', sessionId, text, outcome, exitCode: out.doc.is_error ? 1 : 0, ranTools: [], costUsd: null, denials: [], turns: 1 });
        } catch (e) {
          const text = e instanceof Error ? e.message : String(e);
          finish({ ok: false, sessionId: null, text, outcome: { kind: 'error', text }, exitCode: 1 });
        }
      });
      return {
        receipt,
        result,
        child: Promise.resolve(null),
        stop: (reason?: string) => { finish({ ok: false, sessionId: null, text: '', outcome: { kind: 'error', text: stoppedText(reason) } }); },
      };
    },
  };
  return { adapter, seen, chats };
}
