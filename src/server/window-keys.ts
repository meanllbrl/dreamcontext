import { lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isDashboardLooking, parseEnvLines, type RunPs } from '../lib/orphan-processes.js';
import type { SuperId } from '../lib/super/types.js';
import { windowTokenId } from '../lib/window-hello.js';
import { WINDOW_TOKEN_HEADER, adoptWindowToken, channelFor, dropAdoptedToken, isAdoptedToken, tokensOfSession } from '../lib/window-control.js';
import { sendError } from './middleware.js';
import { patientPs, readTable } from './orphan-chats.js';

/**
 * The window tokens an earlier server minted, for the chat processes that outlived it.
 *
 * Tokens live in the memory of the server that minted them (lib/window-control.ts), so after a
 * crash the next server knew none, and a chat still working in its old process was told it is no
 * chat. Beside each token the server therefore keeps WHO it speaks for, under the token's hash:
 * `~/.dreamcontext/window-keys/<sha256>.json` (0600, directory 0700). The token is never written.
 *
 * An unknown token is taken over only when all of it holds, asked again on EVERY call:
 *  - its record exists, and the server that minted it is gone;
 *  - the process it was given to still runs, and that process's own environment carries this very
 *    token, that server's pid and that conversation (so a reused pid never passes);
 *  - no process of THIS server runs the conversation (the newer one speaks for it).
 * It then stands for exactly the chat, mode and super it was minted for, and every check of the
 * verb routes still applies. It has no window: verbs that need one answer `no_window`, and the
 * server never pushes to it.
 */

interface WindowKeyRecord {
  schema: 1;
  vault: string;
  contextRoot: string;
  sessionId: string;
  mode: string;
  superId?: SuperId;
  /** The chat process the token was given to. */
  pid: number;
  serverPid: number;
}

const FILE_RE = /^[0-9a-f]{64}\.json$/;
const dirOf = (home: string): string => join(home, '.dreamcontext', 'window-keys');

function gone(pid: number): boolean {
  try { process.kill(pid, 0); return false; } catch (err) { return (err as NodeJS.ErrnoException).code === 'ESRCH'; }
}

function readRecord(path: string): WindowKeyRecord | null {
  try {
    if (!lstatSync(path).isFile()) return null;
    const r = JSON.parse(readFileSync(path, 'utf-8')) as Partial<WindowKeyRecord> | null;
    if (!r || r.schema !== 1 || !Number.isInteger(r.pid) || r.pid! <= 1 || !Number.isInteger(r.serverPid) || r.serverPid! <= 1) return null;
    if (![r.vault, r.contextRoot, r.sessionId, r.mode].every((v) => typeof v === 'string' && v)) return null;
    if (r.superId !== undefined && typeof r.superId !== 'string') return null;
    return r as WindowKeyRecord;
  } catch { return null; }
}

/** Keep who `token` speaks for, for as long as its process runs. The returned call forgets it (the
 *  process's exit). Best effort: without it the chat only loses its verbs after a crash, as before. */
export function keepWindowKey(token: string, who: Omit<WindowKeyRecord, 'schema' | 'serverPid'>, home = homedir()): () => void {
  const dir = dirOf(home);
  const path = join(dir, `${windowTokenId(token)}.json`);
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!lstatSync(dir).isDirectory()) return () => { /* never written through a link */ };
    // What a killed server left for processes that have ended since.
    for (const f of readdirSync(dir)) {
      if (!FILE_RE.test(f)) continue;
      const r = readRecord(join(dir, f));
      if (!r || gone(r.pid)) rmSync(join(dir, f), { force: true });
    }
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ schema: 1, ...who, serverPid: process.pid } satisfies WindowKeyRecord), { mode: 0o600, flag: 'wx' });
    renameSync(tmp, path);
  } catch { /* best effort */ }
  return () => { try { rmSync(path, { force: true }); } catch { /* gone */ } };
}

export interface AdoptDeps { home?: string; runPs?: RunPs; selfPid?: number }

/** The record of an earlier server's token whose process still runs and still holds it, or null.
 *  Throws when `ps` did not answer (a Mac that is restoring every tab): that proves nothing. */
async function provenRecord(token: string, deps: AdoptDeps): Promise<WindowKeyRecord | null> {
  const r = readRecord(join(dirOf(deps.home ?? homedir()), `${windowTokenId(token)}.json`));
  if (!r || r.serverPid === (deps.selfPid ?? process.pid)) return null;
  const run = deps.runPs ?? patientPs;
  const rows = await readTable(run);
  if (!rows) throw new Error('the process table could not be read');
  const row = rows.get(r.pid);
  const server = rows.get(r.serverPid);
  if (!row || row.uid !== process.getuid?.() || (server && isDashboardLooking(server))) return null;
  // Exit 1 = it ended since the table was read.
  const out = await run(['-wwE', '-o', 'pid=,command=', '-p', String(r.pid)], [0, 1]);
  const env = parseEnvLines(out, rows).get(r.pid);
  if (!env?.readable || !env.serverPids.includes(r.serverPid) || !env.tabIds.includes(r.sessionId)) return null;
  return out.slice(out.indexOf(row.args) + row.args.length).split(/\s+/).includes(`DREAMCONTEXT_WINDOW_TOKEN=${token}`) ? r : null;
}

/**
 * The token a verb route may act on: one this server minted, or an earlier server's whose chat
 * still runs in its old process (above). Null for anything else. Throws when that could not be read.
 */
export async function liveWindowToken(raw: unknown, deps: AdoptDeps = {}): Promise<string | null> {
  const known = channelFor(raw);
  if (known && !isAdoptedToken(known)) return known;
  if (typeof raw !== 'string' || !/^[0-9a-f]{48}$/.test(raw) || process.platform === 'win32') return null;
  const r = await provenRecord(raw, deps);
  if (!r || tokensOfSession(r.sessionId).length) { dropAdoptedToken(raw); return null; }
  adoptWindowToken(raw, { vault: r.vault, contextRoot: r.contextRoot, sessionId: r.sessionId, mode: r.mode, ...(r.superId ? { superId: r.superId } : {}) });
  return raw;
}

/** The token of a verb route's caller. Null = refused, and the refusal is sent: 401 with `notAChat`,
 *  or 503 when nothing could be proven either way, so a living chat is told to try again. */
export async function callerToken(req: IncomingMessage, res: ServerResponse, notAChat: string, deps: AdoptDeps = {}): Promise<string | null> {
  try {
    const token = await liveWindowToken(req.headers[WINDOW_TOKEN_HEADER], deps);
    if (!token) sendError(res, 401, 'not_a_chat', notAChat);
    return token;
  } catch {
    sendError(res, 503, 'busy', 'the app could not check this chat right now, so nothing was done; try again in a minute');
    return null;
  }
}
