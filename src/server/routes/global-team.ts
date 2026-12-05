import type { IncomingMessage, ServerResponse } from 'node:http';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { sendError, sendJson } from '../middleware.js';
import { isDesktop } from '../desktop.js';
import { isLoopback, isLoopbackHostHeader } from './agent-spawn-shared.js';
import { carriesOwnOrigin } from '../owner-page.js';
import { isPhoneSocket } from '../phone-origin.js';
import { PRE_TOOL_USE_ENTRIES } from '../../cli/commands/install-skill.js';
import {
  ensureGlobalHomeDir, globalHomeReady, globalTeamContextRoot, globalTeamProjectRoot, isGlobalHomePath, writeGlobalHomeMarker,
} from '../../lib/global-team/home.js';
import { globalAgentExists } from '../../lib/agents/scope.js';
import { memberCallState } from '../../lib/agents/team-roster.js';

/**
 * THE GLOBAL TEAM'S HOME, server side (plan ekip-penceresi-v2 C5, SECURITY GATE). The home itself
 * (paths, marker, readiness) is `lib/global-team/home.ts`; this module holds the doors:
 *
 * - G3 `globalTeamRequestRefusal`: on `__global__` a GET is served against the home's own brain (a
 *   GET writes only under the home's root: `handleSuperStateGet` settles the home's agenda card
 *   and approval queue, never a project's), and every other method is refused with 404 unless its
 *   path is in {@link GLOBAL_TEAM_WRITES}.
 * - G4 `handleGlobalTeamOpen`: the one repair door. Runs `init` when the home has no brain and
 *   `setup` whenever it is not ready, then writes the marker; one run per home at a time.
 * - G1 `globalHomeAdmits`: who may start a chat whose cwd is the home (called first in
 *   `startChatSession`).
 */

/** G4 with the shipped hook table: the readiness every door asks. */
export function globalHomeIsReady(home: string = homedir()): boolean {
  return globalHomeReady(home, PRE_TOOL_USE_ENTRIES);
}

// ─── G3: what the home serves ────────────────────────────────────────────────────────

/** Exact non-GET paths the member stage writes on `__global__` (its own chat, its Super record,
 *  its read marks, the team draft). Everything else that writes is refused there. */
const GLOBAL_TEAM_WRITE_PATHS: ReadonlySet<string> = new Set([
  '/api/super/member', '/api/super/open', '/api/super/fresh', '/api/super/layout', '/api/super/owner-answer',
  '/api/super/pad', '/api/super/pad/add', '/api/super/pad/remove', '/api/super/seen', '/api/super/end',
  '/api/super/owed/drop', '/api/super/activity',
  '/api/agent/super-answer', '/api/agent/super-permission', '/api/agent/super-read',
  '/api/agent/super-stage/layout', '/api/agent/super-stage/seen', '/api/agent/super-stage/pad',
  '/api/agent/drop', '/api/agent/drop-path', '/api/agent/voice/stt',
  '/api/team-draft',
  // The window's open chats (its roster, `<home>/_dream_context/state/.agent-sessions.json`), so
  // a relaunch brings the general chats back.
  '/api/agent/sessions',
  // "New global member" in the Global team window; the create handler refuses a project scope
  // in the home (only a global member is born there).
  '/api/agents',
  // "Allow" on a file a member names outside the home: records that one path in the home's own
  // grant list (the member's file card in its general chat).
  '/api/agent/grant',
]);

/** The owner's Undo / Keep / Drop / Geri al of one change on a LEARNED card a member posts in its general chat, and Undo /
 *  Edit on a rule in the member panel's Learned tab. The rule stores it reaches from the home are
 *  the home's own, his personal ones and the member's. */
const LEARNED_TAP_RE = /^\/api\/learned\/[A-Za-z0-9_-]{1,64}\/(?:undo|keep|drop|edit|revert\/[a-z2-7]{12})$/;

/** A global member's own manifest writes (`/api/agents/<slug>/<verb>`), for a GLOBAL slug only.
 *  Never place, board scope, bring-here or permissions: those are a project's. */
const GLOBAL_MEMBER_VERBS: ReadonlySet<string> = new Set(['update', 'enabled', 'approve', 'delete', 'photo', 'summary']);
const MEMBER_WRITE_RE = /^\/api\/agents\/([a-z0-9][a-z0-9-]{0,63})\/(?:(update|enabled|approve|delete|photo|summary)|amendments\/[A-Za-z0-9_-]{1,64}\/revert|scorecard\/(?:rate|criteria|verdict|goal|check|draft|fresh|lessons\/[A-Za-z0-9_-]{1,64}\/(?:undo|use)))$/;

/** Whether a non-GET `pathname` may run on `__global__`. */
export function isGlobalTeamWrite(pathname: string, home: string = homedir()): boolean {
  if (GLOBAL_TEAM_WRITE_PATHS.has(pathname) || LEARNED_TAP_RE.test(pathname)) return true;
  const m = MEMBER_WRITE_RE.exec(pathname);
  if (!m) return false;
  if (m[2] && !GLOBAL_MEMBER_VERBS.has(m[2])) return false;
  return globalAgentExists(m[1], home);
}

/**
 * G3, by method. Null = serve it (against the home's own brain); else the refusal to send. Only
 * called for a request that named `__global__` and passed the reserved-vault check.
 */
export function globalTeamRequestRefusal(method: string | undefined, pathname: string, home: string = homedir()): { status: number; error: string; message: string } | null {
  const m = (method || 'GET').toUpperCase();
  if (m === 'GET' || m === 'HEAD') return null;
  if (isGlobalTeamWrite(pathname, home)) return null;
  return { status: 404, error: 'not_in_global_team', message: 'This is a project\'s, not the Global team\'s. Open it in that project.' };
}

// ─── G1: who may start a chat in the home ──────────────────────────────────────────────

/** The parts of a spawn G1 reads. */
export interface GlobalAdmitOpts {
  mode?: string;
  cause?: 'wake';
  card?: unknown;
  /** The member a `super`-mode chat is the Super of (`superIdOfMember(agent)`); absent = main's. */
  agent?: string;
  leanMcp?: unknown;
  memberCrew?: unknown;
  tool?: unknown;
  firstRead?: boolean;
}

/**
 * G1: whether a chat may start with the home as its cwd. Admitted: an approved, enabled GLOBAL
 * member's own chat as its member Super (and that chat's respawns, which carry the same opts).
 * Refused: everything else (a project member, a crew child, the main Super, a plain chat, a card
 * or app chat, a bridge-tool chat, a headless wake).
 */
export function globalHomeAdmits(opts: GlobalAdmitOpts, home: string = homedir()): { ok: true } | { ok: false; reason: string } {
  if (opts.cause === 'wake') return { ok: false, reason: 'a headless wake never runs in the Global team' };
  if (opts.mode !== 'super') return { ok: false, reason: 'only a global member\'s own chat runs in the Global team' };
  if (opts.card || opts.tool || opts.firstRead) return { ok: false, reason: 'only a global member\'s own chat runs in the Global team' };
  if (opts.leanMcp || opts.memberCrew) return { ok: false, reason: 'no helpers run in the Global team' };
  const slug = typeof opts.agent === 'string' && opts.agent ? opts.agent : null;
  if (!slug) return { ok: false, reason: 'the main Super Agent has no Global team chat' };
  if (!globalAgentExists(slug, home)) return { ok: false, reason: `"${slug}" is not a global member` };
  let state: string;
  try { state = memberCallState(globalTeamContextRoot(home), slug, home).state; } catch { return { ok: false, reason: `"${slug}" cannot be read` }; }
  if (state !== 'ready') return { ok: false, reason: `"${slug}" is ${state === 'off' ? 'turned off' : state === 'needs-approval' ? 'waiting for its approval' : 'not available'}` };
  return { ok: true };
}

/** Whether `projectRoot` is the Global team's home (realpath compare). */
export function isGlobalHomeRoot(projectRoot: string, home: string = homedir()): boolean {
  return isGlobalHomePath(projectRoot, home);
}

// ─── G4: the open / repair door ───────────────────────────────────────────────────────

export type GlobalHomeRunner = (args: string[], cwd: string) => Promise<void>;
const execFileAsync = promisify(execFile);
const defaultRunner: GlobalHomeRunner = async (args, cwd) => {
  const cliEntry = process.env.DREAMCONTEXT_CLI || process.argv[1];
  if (!cliEntry) throw new Error('Could not locate the dreamcontext CLI entry.');
  await execFileAsync(process.execPath, [cliEntry, ...args], { cwd, timeout: 120_000, env: { ...process.env, DREAMCONTEXT_SETUP_INTERNAL: '1' } });
};

const opening = new Map<string, Promise<void>>();

/**
 * Make the home ready: `init` when it has no brain, `setup` whenever it is not ready, then the
 * marker. One run per home at a time; a failure leaves it not ready (no marker), so the next open
 * repairs it.
 */
export async function prepareGlobalHome(home: string = homedir(), runner: GlobalHomeRunner = defaultRunner): Promise<void> {
  if (globalHomeIsReady(home)) return;
  const key = globalTeamProjectRoot(home);
  const running = opening.get(key);
  if (running) return running;
  const run = (async () => {
    if (!ensureGlobalHomeDir(home)) throw new Error('the Global team folder is not a private folder of this user');
    const root = globalTeamProjectRoot(home);
    if (!existsSync(join(root, '_dream_context'))) {
      await runner(['init', '--yes', '--platforms', 'claude', '--name', 'Global team', '--description', 'Where the owner talks to his global members without a project'], root);
    }
    await runner(['setup', '--defaults', '--platforms', 'claude'], root);
    writeGlobalHomeMarker(home);
    if (!globalHomeIsReady(home)) throw new Error('the Global team was set up but its safety hooks are missing');
  })();
  opening.set(key, run);
  try { await run; } finally { opening.delete(key); }
}

/** POST /api/global-team/open: the desktop app's own page, on this Mac, never a phone. */
export async function handleGlobalTeamOpen(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (isPhoneSocket(req) || !isDesktop() || !isLoopback(req) || !isLoopbackHostHeader(req) || !carriesOwnOrigin(req)) {
    sendError(res, 403, 'forbidden', 'The Global team opens only in the desktop app on this computer.');
    return;
  }
  try {
    await prepareGlobalHome();
  } catch (err) {
    // A failed setup run carries its whole command line and stderr: the server log keeps them,
    // the window gets one short reason.
    const e = err as Error & { cmd?: string };
    if (e.cmd !== undefined) console.warn('[global-team] setup failed:', e.message);
    const why = e.cmd !== undefined ? 'its setup step failed' : e.message;
    sendError(res, 500, 'global_team_unready', `The Global team could not be prepared: ${why}`);
    return;
  }
  sendJson(res, 200, { ready: true });
}
