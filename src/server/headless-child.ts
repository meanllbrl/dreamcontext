/**
 * A Super's child started by the server when no window is there (plan sirket-yavaslik D12).
 *
 * Measured 2026-11-21 on the company Mac: with the app's window closed, `delegate` and `resume`
 * answered `no_window`, AI Team jobs waited 30+ minutes in the queue and stopped children never
 * woke. The Super itself already starts headless (headless-super.ts); its children did not.
 *
 * Contract C6: only THIS Super's own job (the caller passed the cap and every check `delegate` or
 * `resume` makes), with the same fields the window's delegate frame carries (mode, model, effort,
 * its `--mcp` names, a member's crew tie decided here directly, no ticket minted), under the vault's
 * permission switch read the way the window reads it (`rosterPermissionMode`: auto is never
 * bypass). The project's first read stays what the window makes it (`firstReadUpgrade`): never
 * bypass and no user MCP server, whether it starts here or is resumed here (end review r1, owner
 * 2026-11-26: every other child gets the project's whole MCP set). A permission the child asks for goes to the Super's queue like any detached child's:
 * nothing answers it here. A job this path cannot run (another tool than Claude) is refused, so
 * the caller keeps today's `no_window`; never a wider child.
 *
 * The socket belongs to nobody (headless-super.ts HeadlessSocket): the window adopts the child
 * when it opens (`reattach=passive`) and shows its card.
 */
import { randomUUID } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { appendOpenLog } from '../lib/window-open-log.js';
import { HEADLESS_START_MS, HeadlessSocket, OPEN_FAILED } from './headless-super.js';
import { findLiveChat } from './routes/agent-chat-live.js';
import { awaitTwinsGone } from './orphan-chats.js';
import { rosterPermissionMode } from './routes/agent-sessions.js';
import { isFirstReadChild } from '../lib/super/store.js';

export interface HeadlessChildOpts {
  contextRoot: string;
  vault?: string;
  /** A new child: its first prompt. A resume: none (the conversation goes on). */
  prompt?: string;
  /** Resume this recorded child's conversation instead of a new one. */
  resumeId?: string;
  /** A new child's conversation id (the one its delegate named, start-claim.ts); else a fresh one. */
  sessionId?: string;
  mode: string;
  model?: string;
  effort?: string;
  /** The MCP names the job depends on (`--mcp`); they never narrow it (lean-mcp.ts `childMcpNarrowed`). */
  mcp: string[];
  /** The project's first read (`delegateJob`'s `extra.firstRead`). A resumed one is known from its record. */
  firstRead?: boolean;
  /** A `delegate --job sleep` child (the job's, or its record's on a resume). */
  sleep?: boolean;
  tool?: string;
  /** The member whose Super's child this is (tied exactly); null = main's. */
  member: string | null;
  home?: string;
  waitMs?: number;
}

export type HeadlessChildStart = { ok: true; sessionId: string } | { ok: false; why: string };

type StartFn = (ws: import('ws').WebSocket, projectRoot: string, opts: Parameters<typeof import('./routes/agent-chat.js').startChatSession>[2]) => void;
let startOverride: StartFn | null = null;
/** Test seam. */
export function _setHeadlessChildStartForTests(fn: StartFn | null): void { startOverride = fn; }

const MODES = new Set(['basic', 'plan', 'develop']);

/** Wait until the child's process is live (it registered with the chat registry), at most `ms`. */
async function liveWithin(sessionId: string, ms: number): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (findLiveChat(sessionId)) return true;
    await new Promise((r) => { const t = setTimeout(r, 250); t.unref?.(); });
  }
  return !!findLiveChat(sessionId);
}

/** How long the server's own resume of a child waits for a copy an earlier server left running. */
const HEADLESS_TWIN_WAIT_MS = 2 * 60_000;

export async function startChildHeadless(o: HeadlessChildOpts): Promise<HeadlessChildStart> {
  if (o.tool) return { ok: false, why: `a ${o.tool} child is started only by a window` };
  if (!MODES.has(o.mode)) return { ok: false, why: 'unknown mode' };
  if (!o.resumeId && !o.prompt) return { ok: false, why: 'no first prompt' };
  const contextRoot = resolve(o.contextRoot);
  const projectRoot = dirname(contextRoot);
  const sessionId = o.resumeId ?? o.sessionId ?? randomUUID();
  if (o.resumeId && findLiveChat(o.resumeId)) return { ok: true, sessionId };
  if (o.resumeId) {
    // A copy an earlier server left running this conversation is waited for (ended only when its
    // turn is over), as a window's resume does (orphan-chats.ts): one conversation never has two writers.
    if (!(await awaitTwinsGone(contextRoot, o.resumeId, '', HEADLESS_TWIN_WAIT_MS))) {
      appendOpenLog('child_headless_failed', { session: o.resumeId.slice(0, 8), refusal: 'earlier_copy_running' }, o.home);
      return { ok: false, why: 'an earlier copy of it is still running' };
    }
    if (findLiveChat(o.resumeId)) return { ok: true, sessionId };
  }
  const { startChatSession } = await import('./routes/agent-chat.js');
  const sock = new HeadlessSocket();
  const short = sessionId.slice(0, 8);
  const asked = Date.now();
  // A first read, new or resumed: auto and no user MCP, as the window's upgrade decides it.
  const firstRead = o.firstRead === true || (!!o.resumeId && isFirstReadChild(o.resumeId));
  appendOpenLog('child_headless_start', { session: short, member: o.member ?? 'main', resumed: !!o.resumeId, ...(firstRead ? { firstRead: true } : {}) }, o.home);
  try {
    (startOverride ?? startChatSession)(sock as unknown as import('ws').WebSocket, projectRoot, {
      // The vault's switch as the window reads it: only `bypass` is bypass, auto never is.
      bypass: !firstRead && rosterPermissionMode(contextRoot) === 'bypass', serverStarted: true,
      sessionId: o.resumeId ? '' : sessionId, resumeId: o.resumeId ?? '',
      model: o.model ?? '', effort: o.effort ?? '', mode: o.mode as 'basic',
      account: '', initialPrompt: o.prompt ?? '', deferPrompt: false, vault: o.vault,
      leanMcp: firstRead ? [] : o.mcp,
      ...(firstRead ? { firstRead: true } : {}),
      ...(o.sleep ? { sleep: true } : {}),
      ...(o.member ? { memberCrew: o.member, memberCrewCap: [o.member] } : {}),
    });
    if (sock.refusal === OPEN_FAILED) throw new Error(OPEN_FAILED);
  } catch (err) {
    appendOpenLog('child_headless_failed', { session: short, error: String((err as Error)?.message ?? err).slice(0, 120) }, o.home);
    sock.close();
    return { ok: false, why: 'the start failed' };
  }
  const up = await liveWithin(sessionId, o.waitMs ?? HEADLESS_START_MS);
  if (!up || sock.refusal) {
    appendOpenLog('child_headless_failed', { session: short, ms: Date.now() - asked, ...(sock.refusal ? { refusal: sock.refusal } : {}) }, o.home);
    sock.close();
    return { ok: false, why: sock.refusal ? `refused (${sock.refusal})` : 'it did not come up in time' };
  }
  appendOpenLog('child_headless_up', { session: short, ms: Date.now() - asked }, o.home);
  // Detached from here on, as a closed window leaves it: the window adopts it when it opens.
  const t = setTimeout(() => sock.close(), 0);
  t.unref?.();
  return { ok: true, sessionId };
}
