// A cut gate is never silent (5 Dec 2026). When the PreToolUse gate passes its timeout, Claude
// Code stops it and runs the call anyway, with no check. It writes a `hook_cancelled` attachment
// (`timedOut: true`) into the transcript, and that is the only trace. The next gate that does run
// reads the transcript's tail for those records, finds each cut call's own tool_use block, judges
// it now with the safety checks it skipped, and tells the agent about a call that would have been
// refused, so the agent can look at what it did. It explains; it never blocks the current call.
//
// Cheap on the hot path: one bounded tail read and a substring test; JSON is parsed only when a
// cut record is in the tail.
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { firstGateCutInSession } from './hook-delivery.js';
import { directHeavy, heavySuggestion } from './run-budget.js';
import { shellWipeRefusal } from './shell-wipe-guard.js';
import { hostAppQuitRefusal } from './host-app-quit-guard.js';
import { isMarketingEnvPath } from './marketing/path-guards.js';
import { memberFileRefusal, memberFileWriteTarget, ownerStoreRefusal, ownerStoreWriteTarget, shareEdgeRefusal, shareEdgeTarget } from './agents/member-file-guard.js';

/** How far back a cut is looked for: the next gate usually runs a few records after it. */
export const GATE_CUT_TAIL_BYTES = 256 * 1024;

/** A gate call the harness stopped at its timeout, with the call it let through. */
export interface CutCall {
  toolUseId: string;
  toolName: string;
  toolInput: Record<string, unknown>;
  /** The folder the call ran in (its record's `cwd`), when the record has one. */
  cwd?: string;
}

/** Our gate's command, in every form an installer wrote (`… dreamcontext hook pre-tool-use …`). */
const OUR_GATE = /\bdreamcontext"? hook pre-tool-use\b/;

function readTail(path: string, bytes: number): string {
  let fd: number | null = null;
  try {
    fd = openSync(path, 'r');
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - bytes);
    const len = size - start;
    if (len <= 0) return '';
    const buf = Buffer.allocUnsafe(len);
    readSync(fd, buf, 0, len, start);
    const text = buf.toString('utf-8');
    // The first line of a mid-file read is torn.
    return start > 0 ? text.slice(text.indexOf('\n') + 1) : text;
  } catch {
    return '';
  } finally {
    if (fd !== null) { try { closeSync(fd); } catch { /* already gone */ } }
  }
}

/**
 * The calls in this transcript tail whose dreamcontext gate was cut by its timeout, oldest first,
 * each with the tool name and input it ran with. A cut whose call is no longer in the tail is left
 * out: nothing can be judged without it. `mainChain`: only calls the main agent made (a sub-agent's
 * lines in the main file, `isSidechain: true`, are its own to hear about, never the parent's).
 */
export function cutGateCallsIn(text: string, opts: { mainChain?: boolean } = {}): CutCall[] {
  if (!text.includes('"hook_cancelled"')) return [];
  const lines = text.split('\n');
  const ids: string[] = [];
  for (const line of lines) {
    if (!line.includes('"hook_cancelled"')) continue;
    try {
      const a = (JSON.parse(line) as { attachment?: Record<string, unknown> }).attachment;
      if (!a || a.type !== 'hook_cancelled' || a.hookEvent !== 'PreToolUse' || a.timedOut !== true) continue;
      if (typeof a.command !== 'string' || !OUR_GATE.test(a.command)) continue;
      if (typeof a.toolUseID === 'string' && a.toolUseID && !ids.includes(a.toolUseID)) ids.push(a.toolUseID);
    } catch { /* torn or not a record */ }
  }
  if (!ids.length) return [];
  const calls = new Map<string, CutCall>();
  for (const line of lines) {
    if (!line.includes('"tool_use"') || !ids.some((id) => line.includes(id))) continue;
    try {
      const rec = JSON.parse(line) as { isSidechain?: unknown; cwd?: unknown; message?: { content?: unknown } };
      if (opts.mainChain && rec.isSidechain === true) continue;
      const content = rec.message?.content;
      if (!Array.isArray(content)) continue;
      for (const b of content as Array<Record<string, unknown>>) {
        if (b?.type !== 'tool_use' || typeof b.id !== 'string' || !ids.includes(b.id) || typeof b.name !== 'string') continue;
        const toolInput = b.input && typeof b.input === 'object' && !Array.isArray(b.input) ? b.input as Record<string, unknown> : {};
        calls.set(b.id, { toolUseId: b.id, toolName: b.name, toolInput, ...(typeof rec.cwd === 'string' && rec.cwd ? { cwd: rec.cwd } : {}) });
      }
    } catch { /* torn or not a record */ }
  }
  return ids.flatMap((id) => calls.get(id) ?? []);
}

/**
 * The transcript that holds THIS chain's calls, and whether it is the main one. A sub-agent's hook
 * gets its parent's `transcript_path` and `session_id` (context-watch.ts `isMainChainHookInput`)
 * and an `agent_id`; its own lines live in `<session>/subagents/agent-<id>.jsonl` beside the main
 * file. Null when that file cannot be named: a note is never given to a chain that did not make
 * the call.
 */
export function chainTranscript(input: Record<string, unknown>): { path: string; main: boolean } | null {
  const path = typeof input.transcript_path === 'string' ? input.transcript_path : '';
  if (!path) return null;
  const agent = typeof input.agent_id === 'string' ? input.agent_id : '';
  const sub = agent || (typeof input.agent_type === 'string' && input.agent_type) || path.includes('/subagents/');
  if (!sub) return { path, main: true };
  if (path.includes('/subagents/')) return { path, main: false };
  if (!/^[\w-]{1,128}$/.test(agent) || !path.endsWith('.jsonl')) return null;
  return { path: join(path.slice(0, -'.jsonl'.length), 'subagents', `agent-${agent}.jsonl`), main: false };
}

/** {@link cutGateCallsIn} over the last {@link GATE_CUT_TAIL_BYTES} of this chain's transcript. */
export function cutGateCalls(input: Record<string, unknown>): CutCall[] {
  const chain = chainTranscript(input);
  return chain ? cutGateCallsIn(readTail(chain.path, GATE_CUT_TAIL_BYTES), { mainChain: chain.main }) : [];
}

/** Why a cut call would have been refused. `heavy`: its only harm was running outside the lock. */
export interface CutRefusal { reason: string; heavy: boolean }

/**
 * Why the gate would have refused this call, judged now with the safety checks a cut skips (the
 * home-folder wipe guard, the app-quit guard, the protected files and the heavy-step lock), or
 * null when it would have passed them. The same functions the live gate calls, in its order.
 */
export function cutCallRefusal(toolName: string, toolInput: Record<string, unknown>, cwd: string): CutRefusal | null {
  const harm = (reason: string): CutRefusal => ({ reason, heavy: false });
  const command = toolName === 'Bash' && typeof toolInput.command === 'string' ? toolInput.command : '';
  if (command) {
    const wipe = shellWipeRefusal(command);
    if (wipe) return harm(wipe);
    const quit = hostAppQuitRefusal(command);
    if (quit) return harm(quit);
  }
  if ((toolName === 'Edit' || toolName === 'Write' || toolName === 'MultiEdit')
    && isMarketingEnvPath(typeof toolInput.file_path === 'string' ? toolInput.file_path : '')) {
    return harm('it wrote _dream_context/marketing/.env, which holds Meta access tokens and is never written by an agent.');
  }
  const member = memberFileWriteTarget(toolName, toolInput, cwd);
  if (member) return harm(memberFileRefusal(member));
  if (shareEdgeTarget(toolName, toolInput)) return harm(shareEdgeRefusal());
  const owner = ownerStoreWriteTarget(toolName, toolInput, cwd);
  if (owner) return harm(ownerStoreRefusal(owner));
  if (command && directHeavy(command, cwd)) {
    return { reason: `it is a heavy step (a check, build or browser run), so it ran outside the heavy-step lock and its repeat limit. Do not run it raw again; the next run is: ${heavySuggestion(command)}`, heavy: true };
  }
  return null;
}

/** The note for one cut call the gate would have refused. */
export function gateCutNote(call: CutCall, refusal: CutRefusal): string {
  const what = typeof call.toolInput.command === 'string'
    ? `\`${call.toolInput.command.length > 200 ? `${call.toolInput.command.slice(0, 200)}…` : call.toolInput.command}\``
    : typeof call.toolInput.file_path === 'string' ? `${call.toolName} on ${call.toolInput.file_path}` : call.toolName;
  return [
    `dreamcontext safety gate: an earlier ${call.toolName} call in this session ran UNCHECKED: ${what}.`,
    'Claude Code stopped the gate at its time limit (the machine was busy) and let the call through.',
    `Checked now, the gate would have refused it: ${refusal.reason}`,
    refusal.heavy
      ? 'Nothing to undo; use its result if it finished.'
      : 'Look at what that call did, undo anything it should not have done, and say so in your reply.',
  ].join(' ');
}

/**
 * The notes this gate run owes the agent: every cut call of THIS chain (main agent or sub-agent,
 * {@link chainTranscript}) in its transcript tail that would have been refused and was not
 * reported yet, oldest first; null when there are none. Each is reported once (hook-delivery.ts
 * `firstGateCutInSession`, keyed by the call's own tool_use id).
 */
export function pendingGateCutNotes(input: Record<string, unknown>, home: string = homedir()): string | null {
  const sessionId = typeof input.session_id === 'string' ? input.session_id : '';
  const cwd = typeof input.cwd === 'string' && input.cwd ? input.cwd : process.cwd();
  const notes: string[] = [];
  for (const call of cutGateCalls(input)) {
    const refusal = cutCallRefusal(call.toolName, call.toolInput, call.cwd ?? cwd);
    if (refusal && firstGateCutInSession(sessionId, call.toolUseId, home)) notes.push(gateCutNote(call, refusal));
  }
  return notes.length ? notes.join('\n\n') : null;
}
