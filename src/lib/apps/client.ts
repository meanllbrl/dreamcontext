/**
 * How `dreamcontext apps …` reaches the desktop server (dreamcontext-apps plan r19, W2).
 *
 * - `node:http`, not `fetch`: undici's 5-minute header limit races an `apps do` that runs that
 *   long.
 * - The port comes from `~/.dreamcontext/desktop-server.json`; the vault NAME is resolved from
 *   the project (`x-dreamcontext-vault`, or the server refuses with `no_vault`).
 * - The project: the registered app whose root holds the cwd first (an agent works INSIDE
 *   `<project>-apps/<slug>/`, and a stray `_dream_context` up the tree must not win), else the
 *   nearest `_dream_context`. Neither → `project_not_found` (never "run dreamcontext init").
 * - dreamcontext not running: start it in the background (`open -g -b <shell id> --args
 *   --background`, only when the shell itself is not running) and wait up to 20 s.
 * - Shell liveness in Node is `lsappinfo find bundleid=<id>` (empty output = not running).
 */

import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { APP_SLUG_RE, bundleRunState } from './bundle.js';
import { resolveContextRoot } from '../context-path.js';
import { vaultNameForContextRoot } from '../app-link.js';
import { readDesktopServerFile, shellBundleId } from '../../server/desktop-server-file.js';
import { appContaining, callerProjectRoot, isResolved, projectOfRecord, readRegistry, real, resolveApp, type AppRecord } from './registry.js';
import { listVaults } from '../vaults.js';
import { callClaim, encodeClaim, RUN_HEADER } from './call-claim.js';
import { agentSessionId } from '../session-id.js';

export class AppsClientError extends Error {
  constructor(readonly code: string, message: string, readonly status = 0) {
    super(message);
    this.name = 'AppsClientError';
  }
}

export interface ProjectRef {
  projectRoot: string;
  contextRoot: string;
  vault: string;
  /** Set when the cwd is inside a registered app. */
  app: AppRecord | null;
}

/**
 * The caller's project (apps-tek-yer D10): the app whose root holds the cwd (its project, named as
 * the vault registry names it now), else the nearest `_dream_context` resolved by realpath, so a
 * code repo whose `_dream_context` is a symlink to a brain calls as that brain's project.
 */
export function resolveProject(cwd: string = process.cwd(), home: string = homedir()): ProjectRef {
  const app = appContaining(home, cwd);
  if (app) {
    const vault = projectOfRecord(home, app)?.vault;
    if (!vault) throw new AppsClientError('project_not_registered', `${app.projectRoot} (the project of ${app.slug}) is not a registered project on this Mac.`);
    return { projectRoot: app.projectRoot, contextRoot: join(app.projectRoot, '_dream_context'), vault, app };
  }
  const found = resolveContextRoot(cwd);
  if (!found) throw new AppsClientError('project_not_found', 'No dreamcontext project here: run this inside a project or one of its apps.');
  const projectRoot = callerProjectRoot(found);
  const vault = vaultNameForContextRoot(projectRoot, home);
  if (!vault) throw new AppsClientError('project_not_registered', `${projectRoot} is not a registered project: open it once in the dreamcontext app.`);
  return { projectRoot, contextRoot: join(projectRoot, '_dream_context'), vault, app: null };
}

/** An app the caller named, with the project ref its acting requests carry (D5a). */
export interface AppTarget {
  rec: AppRecord;
  /** The app's own project: acting on the app is a request made from there. */
  ref: ProjectRef;
}

/**
 * Which app `<slug>` names, from anywhere on this Mac (C5): `--project <vault>` picks that
 * project's app; else the app whose folder holds the cwd; else the slug, the caller's project
 * winning a duplicate. Two candidates and no way to pick: `ambiguous`, each named with its project.
 */
export function resolveAppTarget(caller: ProjectRef, slug: string, opts: { project?: string; home?: string } = {}): AppTarget {
  const home = opts.home ?? homedir();
  if (!APP_SLUG_RE.test(slug)) throw new AppsClientError('bad_slug', `"${slug}" is not an app name.`);
  let rec: AppRecord | null = null;
  if (opts.project !== undefined) {
    const v = listVaults(home).find((x) => x.name === opts.project);
    if (!v) throw new AppsClientError('project_not_found', `No project named "${opts.project}" on this Mac.`);
    const root = real(v.path);
    rec = readRegistry(home).find((a) => a.slug === slug && a.projectRoot === root) ?? null;
    if (!rec) throw new AppsClientError('app_not_found', `No app "${slug}" in project ${opts.project} (dreamcontext apps list).`);
  } else if (caller.app?.slug === slug) {
    rec = caller.app;
  } else {
    const r = resolveApp(home, { slug, projectRoot: caller.projectRoot });
    if (!isResolved(r)) {
      if (r.error === 'ambiguous') {
        throw new AppsClientError('ambiguous', `"${slug}" is an app in more than one project: ${r.candidates.map((c) => `${c.slug} (${c.projectName})`).join(', ')}. Name one: --project <project>.`);
      }
      throw new AppsClientError('app_not_found', `No app "${slug}" on this Mac (dreamcontext apps list).`);
    }
    rec = r;
  }
  const vault = projectOfRecord(home, rec)?.vault;
  if (!vault) throw new AppsClientError('project_gone', `${rec.name}'s project is not on this Mac any more (${rec.projectRoot}), so it cannot run.`);
  return { rec, ref: { projectRoot: rec.projectRoot, contextRoot: join(rec.projectRoot, '_dream_context'), vault, app: rec } };
}

/** Is an app with this bundle id running? (`lsappinfo` exits 0 either way; empty = no.) */
export function bundleRunning(bundleId: string): boolean {
  return bundleRunState(bundleId) === true;
}

export interface Answer {
  status: number;
  body: unknown;
}

function request(port: number, method: string, path: string, vault: string | null, body: unknown, timeoutMs: number, extra: Record<string, string> = {}): Promise<Answer> {
  const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf-8');
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port, method, path, agent: false, timeout: timeoutMs,
      headers: {
        host: `127.0.0.1:${port}`,
        accept: 'application/json',
        ...(vault ? { 'x-dreamcontext-vault': vault } : {}),
        ...extra,
        ...(payload ? { 'content-type': 'application/json', 'content-length': String(payload.length) } : {}),
      },
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf-8');
        let parsed: unknown = text;
        try { parsed = JSON.parse(text); } catch { /* text */ }
        resolve({ status: res.statusCode ?? 0, body: parsed });
      });
      res.on('error', reject);
    });
    req.on('timeout', () => { req.destroy(new AppsClientError('timeout', `dreamcontext did not answer within ${Math.round(timeoutMs / 1000)} s`)); });
    req.on('error', reject);
    if (payload) req.end(payload); else req.end();
  });
}

async function serverPort(opts: { launch: boolean; home: string }): Promise<number> {
  const probe = async (): Promise<number | null> => {
    const f = readDesktopServerFile(opts.home);
    if (!f) return null;
    try {
      const r = await request(f.port, 'GET', '/api/health', null, undefined, 3000);
      return r.status === 200 ? f.port : null;
    } catch {
      return null;
    }
  };
  const first = await probe();
  if (first) return first;
  if (!opts.launch || process.platform !== 'darwin') {
    throw new AppsClientError('dreamcontext_not_running', 'The dreamcontext desktop app is not running. Open it, then retry.');
  }
  const shell = shellBundleId();
  if (!bundleRunning(shell)) {
    try {
      execFileSync('/usr/bin/open', ['-g', '-b', shell, '--args', '--background'], { timeout: 10_000, stdio: 'ignore' });
    } catch {
      throw new AppsClientError('dreamcontext_not_installed', 'Could not start the dreamcontext desktop app. Is it installed?');
    }
  }
  const until = Date.now() + 20_000;
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, 500));
    const p = await probe();
    if (p) return p;
  }
  throw new AppsClientError('dreamcontext_not_running', 'dreamcontext did not come up within 20 s. Open it, then retry.');
}

/** One call to the desktop server for this project. Throws AppsClientError on a refusal. */
export async function appsApi(
  project: ProjectRef,
  method: string,
  path: string,
  body?: unknown,
  opts: { timeoutMs?: number; launch?: boolean; home?: string; headers?: Record<string, string> } = {},
): Promise<Record<string, unknown>> {
  const home = opts.home ?? homedir();
  const port = await serverPort({ launch: opts.launch ?? true, home });
  const r = await request(port, method, path, project.vault, body, opts.timeoutMs ?? 30_000, opts.headers);
  const b = (r.body && typeof r.body === 'object' ? r.body : { message: String(r.body) }) as Record<string, unknown>;
  if (r.status >= 400) {
    throw new AppsClientError(String(b.error ?? `http_${r.status}`), String(b.message ?? `HTTP ${r.status}`), r.status);
  }
  return b;
}

export type SyncPauseResult = 'stopped' | 'not_running' | 'no_server' | 'unknown';
export const SYNC_PAUSE_TIMEOUT_MS = 15_000;

/**
 * Before a team pull lands app data (app-veri-ortak K7): ask the server to stop this app's
 * running backend (`POST /api/apps/:slug/sync-pause`, never launching dreamcontext). `stopped`:
 * stopped without `stoppedByOwner`; `not_running`: no backend; `no_server`: dreamcontext is not
 * running, so no backend either; `unknown` (timeout, refusal, any error): the caller skips the
 * pull for this app. The pull record is written BEFORE this call, so the backend cannot restart.
 */
export async function pauseForSync(
  slug: string,
  opts: { project?: ProjectRef; cwd?: string; home?: string; timeoutMs?: number } = {},
): Promise<SyncPauseResult> {
  if (!APP_SLUG_RE.test(slug)) return 'unknown';
  try {
    const project = opts.project ?? resolveProject(opts.cwd ?? process.cwd(), opts.home ?? homedir());
    const b = await appsApi(project, 'POST', `/api/apps/${encodeURIComponent(slug)}/sync-pause`, {}, {
      launch: false, timeoutMs: opts.timeoutMs ?? SYNC_PAUSE_TIMEOUT_MS, ...(opts.home ? { home: opts.home } : {}),
    });
    const state = b.state ?? b.status;
    return state === 'stopped' || state === 'not_running' ? state : 'unknown';
  } catch (e) {
    return e instanceof AppsClientError && e.code === 'dreamcontext_not_running' ? 'no_server' : 'unknown';
  }
}

/** After the pull: let the backend come back (`DELETE` the same route). Best effort, never throws. */
export async function resumeAfterSync(
  slug: string,
  opts: { project?: ProjectRef; cwd?: string; home?: string; timeoutMs?: number } = {},
): Promise<boolean> {
  if (!APP_SLUG_RE.test(slug)) return false;
  try {
    const project = opts.project ?? resolveProject(opts.cwd ?? process.cwd(), opts.home ?? homedir());
    await appsApi(project, 'DELETE', `/api/apps/${encodeURIComponent(slug)}/sync-pause`, undefined, {
      launch: false, timeoutMs: opts.timeoutMs ?? SYNC_PAUSE_TIMEOUT_MS, ...(opts.home ? { home: opts.home } : {}),
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * The `x-dc-run` header of an app tool call (app-araclari plan r3 §4.2): the most restricted
 * class this process's env names, plus its conversation ids so the server can tell a Super
 * child that kept an older mark. The server only ever narrows rights by it.
 */
export function runHeader(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const c = callClaim(env);
  const sessions = [env.DREAMCONTEXT_TAB_SESSION, env.CLAUDE_CODE_SESSION_ID].map((x) => (x ?? '').trim()).filter((x) => /^[0-9a-fA-F-]{8,64}$/.test(x));
  const value = JSON.parse(encodeClaim(c)) as Record<string, unknown>;
  if (sessions.length) value.sessions = sessions;
  // An app's own conversation (`DREAMCONTEXT_AGENT_CHAT=app-<slug>`): the server narrows an app
  // request to that app (app-onay-karti D15, D16). Narrowing only, like the class.
  const chat = (env.DREAMCONTEXT_AGENT_CHAT ?? '').trim();
  if (/^app-[a-z0-9][a-z0-9-]{0,79}$/.test(chat)) value.app = chat.slice(4);
  return { [RUN_HEADER]: JSON.stringify(value) };
}

/**
 * The headers of an app request (`--ask`, `apps grant`): the claim, and which chat asked, so the
 * owner's Onayla can drop its "[app onayı]" line there (delivery only, never authority). Same on
 * Claude, Codex and Antigravity: the session id comes from `agentSessionId()`.
 */
export function requestHeaders(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const out = runHeader(env);
  const agent = agentSessionId(env);
  if (agent) out['x-dc-agent-session'] = agent;
  const tab = (env.DREAMCONTEXT_TAB_SESSION ?? '').trim();
  if (/^[A-Za-z0-9._-]{1,128}$/.test(tab)) out['x-dc-tab-session'] = tab;
  return out;
}
