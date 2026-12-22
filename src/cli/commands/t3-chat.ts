import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Command } from 'commander';
import { nodeTooOldMessage } from '../../lib/t3-bridge/node-floor.js';
import type { SurfacePolicy, SurfaceSpec } from '../../lib/agent-runtime/contract.js';
import { runOnBridgeNode } from './t3-node-hop.js';

/**
 * The bridge lives in its own bundle beside this one (dist/t3-bridge.js), never inlined: a
 * non-literal import keeps the bundler out of it. From source (tests, dev) it is the module itself.
 */
async function loadBridge(tool: string): Promise<typeof import('../../lib/t3-bridge/main.js')> {
  const sibling = new URL(tool === 'claude' ? './t3-bridge-claude.js' : './t3-bridge.js', import.meta.url);
  if (existsSync(fileURLToPath(sibling))) return import(sibling.href);
  const source = ['../../lib/t3-bridge', tool === 'claude' ? 'main-claude.js' : 'main.js'].join('/');
  return import(/* @vite-ignore */ source);
}

/** `gemini` is the registry id of the tool the bridge calls `antigravity` (plan gemini-esitlik D2). */
export const bridgeToolOf = (tool: string): string => (tool === 'gemini' ? 'antigravity' : tool);

/**
 * The turn `--prompt-file` names, or why it cannot be read. A shell leaves `~` alone after `=`
 * (zsh: `--prompt-file=~/turn.txt` arrives with the tilde), so a leading `~` is the home here,
 * and a relative path is the working folder's. The reason names the path, never a bare "no turn".
 */
export function readPromptFile(path: string, o: { cwd?: string; home?: string } = {}): { prompt: string } | { error: string } {
  const home = o.home ?? homedir();
  const expanded = path === '~' ? home : path.startsWith('~/') ? join(home, path.slice(2)) : path;
  const abs = isAbsolute(expanded) ? expanded : resolve(o.cwd ?? process.cwd(), expanded);
  try {
    const prompt = readFileSync(abs, 'utf-8');
    return prompt.trim() ? { prompt } : { error: `t3-run: the turn file is empty (${abs})` };
  } catch (err) {
    const code = (err as { code?: unknown })?.code;
    return { error: `t3-run: cannot read the turn file ${abs}${typeof code === 'string' ? ` (${code})` : ''}` };
  }
}

/** `--prompt-file -`: the turn on stdin, so it is in no process list and has no length cap. */
async function readPromptStdin(): Promise<{ prompt: string } | { error: string }> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  const prompt = Buffer.concat(chunks).toString('utf-8');
  return prompt.trim() ? { prompt } : { error: 't3-run: the turn on stdin is empty' };
}

/**
 * The policy a bridge start runs under (plan gemini-esitlik D18), computed HERE from the spec its
 * starter passed (`--surface-spec`): never a policy from argv, never the inherited
 * DREAMCONTEXT_SURFACE (the bridge overwrites it). A spec that does not parse, or names another
 * folder than this process's, is null (the caller then runs the short policy, narrowest). A chat
 * spec derives through the chat server's own argv builders, which register when that module loads.
 */
export async function specSurfacePolicy(raw: string | undefined, cwd: string, o: { chat: boolean; log?: (line: string) => void }): Promise<SurfacePolicy | null> {
  const { decodeSurfaceSpec, policyForSpec } = await import('../../lib/agent-runtime/core/policy-for-spec.js');
  const { shortPolicy } = await import('../../lib/agent-runtime/core/surface-policy.js');
  const log = o.log ?? ((line: string) => { process.stderr.write(`${line}\n`); });
  const spec: SurfaceSpec | null = decodeSurfaceSpec(raw);
  const real = (p: string): string => { try { return realpathSync.native(p); } catch { return resolve(p); } };
  if (!spec) { if (raw) log('surface spec: not a valid spec, running under the short read-only policy'); return null; }
  if (real(spec.cwd) !== real(cwd)) { log('surface spec: it names another folder than this run, running under the short read-only policy'); return shortPolicy(spec.surface); }
  if (o.chat) {
    try {
      // Registers `chatChildArgs` / `chatPermissionParts` (agent-chat.ts `registerChatArgv`).
      await import('../../server/routes/agent-chat.js');
    } catch (err) {
      log(`surface spec: the chat argv builders did not load (${String((err as Error)?.message ?? err).slice(0, 200)}), running under the short read-only policy`);
      return shortPolicy(spec.surface);
    }
  }
  return policyForSpec(spec);
}

/** A chat's policy: {@link specSurfacePolicy}, the short policy when the spec is missing or bad. */
export async function chatSurfacePolicy(raw: string | undefined, cwd: string, log?: (line: string) => void): Promise<SurfacePolicy> {
  const got = await specSurfacePolicy(raw, cwd, { chat: true, ...(log ? { log } : {}) });
  if (got) return got;
  const { shortPolicy } = await import('../../lib/agent-runtime/core/surface-policy.js');
  return shortPolicy('chat');
}

/**
 * `dreamcontext t3-chat` — the bridge child the chat server spawns for a non-Claude tool
 * (plan r5 §3). It speaks Claude's stream-json on stdin/stdout, so the chat server relays it
 * exactly like a `claude` child; inside, T3's provider adapter drives the tool. Hidden: only the
 * server runs it. The bridge (and Effect) is loaded only when this command runs.
 */
export function registerT3ChatCommand(program: Command): void {
  program
    .command('t3-chat', { hidden: true })
    .description('Run one chat on a T3 provider adapter over stream-json stdio (used by the chat server)')
    .requiredOption('--tool <tool>', 'the tool to drive (codex, gemini or its alias antigravity, or claude through T3\'s driver)')
    .option('--cwd <path>', 'the project folder (default: the current folder)')
    .option('--model <model>', 'model id (default: the Codex account\'s own)')
    .option('--effort <effort>', 'reasoning effort')
    .option('--mode <mode>', 'permission mode', 'auto')
    .option('--pane <id>', "the pane's stable id")
    .option('--resume <threadId>', 'a native thread to resume')
    .option('--briefing-file <path>', 'chat-surface briefing, sent as developer instructions')
    .option('--extra-root <path...>', 'another folder the sandboxed tool may write (a linked repo)')
    .option('--account <id>', 'a Codex account other than #0 (its own home under ~/.dreamcontext/codex-accounts)')
    .option('--carry <threadId>', 'an earlier thread whose end a fresh thread carries')
    .option('--mcp-config <path>', 'a lean MCP subset ({ mcpServers }) a Super child may use')
    .option('--strict-mcp', 'nothing from the Codex config: no MCP servers, no web search')
    .option('--store-mcp', "the owner's MCP servers from the app's stores")
    .option('--unattended', 'nobody is watching this run: no card, and no write gate means no run')
    .option('--surface-spec <spec>', "the chat's surface spec (base64url JSON); the policy is computed from it here")
    .option('--mcp-probe', 'no chat: open a live session, print what it reports for each tool server, and leave')
    .action(async (o: {
      tool: string; cwd?: string; model?: string; effort?: string; mode: string; pane?: string;
      resume?: string; briefingFile?: string; extraRoot?: string[]; account?: string; carry?: string; mcpConfig?: string; strictMcp?: boolean; storeMcp?: boolean; unattended?: boolean; mcpProbe?: boolean;
      surfaceSpec?: string;
    }) => {
      o.tool = bridgeToolOf(o.tool);
      if (o.tool !== 'codex' && o.tool !== 'claude' && o.tool !== 'antigravity') {
        process.stderr.write(`t3-chat: unknown tool ${o.tool}\n`);
        process.exit(2);
      }
      const label = o.tool === 'antigravity' ? 'Antigravity' : o.tool === 'claude' ? 'The T3 Claude engine' : 'Codex';
      const hop = await runOnBridgeNode();
      if (typeof hop === 'number') process.exit(hop);
      if (hop === 'none') {
        process.stdout.write(JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, result: nodeTooOldMessage(label), num_turns: 0, total_cost_usd: 0, usage: {}, dc_tool: o.tool }) + '\n');
        process.exit(1);
      }
      let bridge: Awaited<ReturnType<typeof loadBridge>>;
      try {
        bridge = await loadBridge(o.tool);
      } catch (err) {
        // The Claude engine's Agent SDK is a real npm package: a packaged app without a global
        // CLI does not have it. The pane says so instead of ending silently.
        const why = o.tool === 'claude' ? 'The T3 Claude engine needs a global dreamcontext install. Switch Claude engine back to dreamcontext in Settings.' : `${o.tool === 'antigravity' ? 'Antigravity' : 'Codex'} could not load: ${String(err).slice(0, 300)}`;
        process.stdout.write(JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, result: why, num_turns: 0, total_cost_usd: 0, usage: {}, dc_tool: o.tool }) + '\n');
        process.exit(1);
      }
      if (o.mcpProbe) process.exit(await bridge.runAntigravityMcpProbe({ cwd: o.cwd ?? process.cwd(), ...(o.account ? { account: o.account } : {}) }));
      const cwd = o.cwd ?? process.cwd();
      // Only a tool whose agent asks the bridge for everything takes the policy (Gemini, D10), and
      // Codex on the surfaces that name their spec (plan codex-her-yerde D1, S-C5): a spec that
      // does not parse is the short policy, never "no policy".
      const surface = o.tool === 'antigravity' || (o.tool === 'codex' && o.surfaceSpec !== undefined) ? await chatSurfacePolicy(o.surfaceSpec, cwd) : undefined;
      const { surfaceSpec: _spec, ...rest } = o;
      process.exit(await bridge.runT3Chat({ ...rest, tool: o.tool, cwd, ...(surface ? { surface } : {}) }));
    });

  // One unattended turn on Codex or Antigravity (plan r5 §6, W4): the runner reads its stdout as `claude -p`'s.
  program
    .command('t3-run', { hidden: true })
    .description('Run one headless turn on Codex or Antigravity; prints one JSON document (used by automations, sleep, AI Team)')
    .requiredOption('--surface <surface>', 'which headless surface this is (headless-envelope.ts)')
    .option('--prompt <text>', 'the turn')
    .option('--prompt-file <path>', 'the turn, read from a file (past the command-line cap)')
    .option('--tool <tool>', 'codex (default), gemini or its alias antigravity', 'codex')
    .option('--model <model>', 'model id')
    .option('--effort <effort>', 'reasoning effort')
    .option('--account <id>', 'a Codex account other than #0')
    .option('--ephemeral', 'leave no stored session behind (never with --resume)')
    .option('--resume <threadId>', 'a native thread to continue')
    .option('--surface-spec <spec>', "the run's surface spec (base64url JSON); the policy is computed from it here")
    .option('--extra-root <path...>', 'another folder the sandboxed run may write (a linked repo)')
    .action(async (o: { surface: string; prompt?: string; promptFile?: string; tool: string; model?: string; effort?: string; account?: string; ephemeral?: boolean; resume?: string; extraRoot?: string[]; surfaceSpec?: string }) => {
      o.tool = bridgeToolOf(o.tool);
      let prompt = o.prompt;
      if (o.promptFile) {
        const read = o.promptFile === '-' ? await readPromptStdin() : readPromptFile(o.promptFile);
        if ('error' in read) {
          process.stdout.write(JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, result: read.error, num_turns: 0, total_cost_usd: 0 }) + '\n');
          process.exit(2);
        }
        prompt = read.prompt;
      }
      if (!prompt) {
        process.stdout.write(JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 't3-run: no turn (--prompt or a readable --prompt-file)', num_turns: 0, total_cost_usd: 0 }) + '\n');
        process.exit(2);
      }
      if (o.tool !== 'codex' && o.tool !== 'antigravity') {
        process.stdout.write(JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, result: `t3-run: unknown tool ${String(o.tool).slice(0, 40)}`, num_turns: 0, total_cost_usd: 0 }) + '\n');
        process.exit(2);
      }
      const label = o.tool === 'antigravity' ? 'Antigravity' : 'Codex';
      const hop = await runOnBridgeNode();
      if (typeof hop === 'number') process.exit(hop);
      if (hop === 'none') {
        process.stdout.write(JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, result: nodeTooOldMessage(label), num_turns: 0, total_cost_usd: 0, dc_tool: o.tool }) + '\n');
        process.exit(1);
      }
      let bridge: Awaited<ReturnType<typeof loadBridge>>;
      try {
        bridge = await loadBridge(o.tool);
      } catch (err) {
        process.stdout.write(JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, result: `${label} could not load: ${String(err).slice(0, 300)}`, num_turns: 0, total_cost_usd: 0, dc_tool: o.tool }) + '\n');
        process.exit(1);
      }
      // The surface policy is t3-run's own to compute from these flags (run.ts `runPolicy`): an
      // inherited DREAMCONTEXT_SURFACE is never read here, and the bridge overwrites it.
      // P2: a run that names its spec runs under the policy computed from it here; without one,
      // `runPolicy` derives it from the flags as before. Never widened by run.ts.
      const cwd = process.cwd();
      const policy = o.surfaceSpec ? await specSurfacePolicy(o.surfaceSpec, cwd, { chat: false }) : null;
      const { surfaceSpec: _spec, ...runFlags } = o;
      const { shortPolicy } = await import('../../lib/agent-runtime/core/surface-policy.js');
      process.exit(await bridge.runT3Headless({
        ...runFlags, prompt, tool: o.tool, surface: o.surface as never, cwd,
        // A spec that was given but did not parse is never "no spec": the short policy, narrowest.
        ...(o.surfaceSpec ? { policy: policy ?? shortPolicy(o.surface) } : {}),
      }));
    });

  // The account jobs that need T3's own code (plan r5 §4b, W2): a shadow home laid out before a
  // sign-in, and a limits probe with no model call. Only the server runs it.
  program
    .command('t3-account', { hidden: true })
    .description('Prepare an account, sign it in or read its limits, through T3 (used by the server)')
    .argument('<action>', 'prepare | probe | seed | install | signin')
    .option('--account <id>', 'the account (default: #0)')
    .option('--tool <tool>', 'the tool (default: codex)')
    .option('--in <path>', 'seed: the raw messages the route wrote')
    .option('--out <path>', 'seed: where the rendered text goes')
    .action(async (action: string, o: { account?: string; tool?: string; in?: string; out?: string }) => {
      if (action !== 'prepare' && action !== 'probe' && action !== 'seed' && action !== 'install' && action !== 'signin') {
        process.stderr.write(`t3-account: unknown action ${action}\n`);
        process.exit(2);
      }
      const hop = await runOnBridgeNode();
      if (typeof hop === 'number') process.exit(hop);
      if (hop === 'none') {
        process.stdout.write(JSON.stringify({ ok: false, signedIn: false, error: nodeTooOldMessage(o.tool === 'antigravity' ? 'Antigravity' : 'Codex') }) + '\n');
        process.exit(1);
      }
      let bridge: Awaited<ReturnType<typeof loadBridge>>;
      try {
        bridge = await loadBridge('codex');
      } catch (err) {
        process.stdout.write(JSON.stringify({ ok: false, signedIn: false, error: `Codex could not load: ${String(err).slice(0, 300)}` }) + '\n');
        process.exit(1);
      }
      process.exit(await bridge.runT3Account({ action, ...(o.tool ? { tool: o.tool } : {}), ...(o.account ? { account: o.account } : {}), ...(o.in ? { in: o.in } : {}), ...(o.out ? { out: o.out } : {}) }));
    });
}
